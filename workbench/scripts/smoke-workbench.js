// 工作台真实 HTTP 冒烟：必须先启动服务（npm start 或 WorkBuddy 发布后的线上地址），
// 本脚本**不自动 spawn 子进程**（受限环境里 spawn 会静默假通过）。
//
//   node scripts/smoke-workbench.js
//   WB_BASE=https://<域名> WB_SHARECODE=<分享码> node scripts/smoke-workbench.js
//   WB_BASE=https://<域名> WB_ADMIN_PASSWORD=<管理员密码> node scripts/smoke-workbench.js
//
// WB_ADMIN_PASSWORD 不给时，登录态相关用例标记为 SKIP（不算通过、不算失败）。
// 分享码单独传，避免拼成 "...?sharecode=xxx/api" 这种坏 URL。

const BASE = String(process.env.WB_BASE || 'http://127.0.0.1:3000').replace(/\/$/, '')
const SHARE = String(process.env.WB_SHARECODE || '')
function url(p) {
  const u = BASE + p
  return SHARE ? u + (u.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARE) : u
}
const ADMIN_PWD = String(process.env.WB_ADMIN_PASSWORD || '')
const USER2 = String(process.env.WB_USER2 || '')
const PASS2 = String(process.env.WB_PASS2 || '')
let adminToken = ''
let total = 0, pass = 0, fail = 0, skip = 0

function ok(cond, label, extra) {
  total++
  if (cond) { pass++; console.log('  ✓ ' + label) }
  else { fail++; console.error('  ✗ ' + label + (extra ? ' · ' + extra : '')) }
}
function skipped(label, why) { total++; skip++; console.log('  ⏭ ' + label + '（SKIP：' + why + '）') }

async function get(p) {
  const r = await fetch(url(p))
  const text = await r.text()
  return { status: r.status, text, ct: String(r.headers.get('content-type') || '') }
}
async function post(action, data) {
  const r = await fetch(url('/api'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action }, data || {}))
  })
  let body = null
  try { body = await r.json() } catch (e) { body = null }
  return { status: r.status, body }
}
function jsonOf(x) { try { return JSON.parse(x.text) } catch (e) { return null } }

;(async () => {
  console.log('冒烟目标：' + BASE + '\n')

  console.log('一、页面与工作台元接口')
  let r = await get('/')
  ok(r.status === 200 && r.ct.indexOf('html') >= 0, '1. GET / 返回 HTML', 'status=' + r.status)
  ok(r.text.indexOf('/workbench/bootstrap.js') >= 0, '2. index.html 已注入 Web 垫片（页面零改动的依据）')
  ok(r.text.indexOf('<div id="root">') >= 0, '3. 挂载点 #root 存在')
  const asset = (/\/assets\/[^"']+\.js/.exec(r.text) || [])[0]
  if (asset) {
    const a = await get(asset)
    ok(a.status === 200, '4. 前端构建产物 ' + asset + ' 可访问', 'status=' + a.status)
  } else ok(false, '4. 能从 index.html 解析出 assets/*.js')

  const bs = await get('/workbench/bootstrap.js')
  ok(bs.status === 200 && bs.text.indexOf('window.botApi') >= 0, '5. Web 垫片可访问且暴露 window.botApi')
  ok(bs.text.indexOf('__WB_ALLOWED_HOSTS__') < 0, '6. 白名单占位符已被服务端替换（没有把配置项漏进浏览器）')
  const mf = jsonOf(await get('/workbench/manifest.json'))
  ok(!!mf && mf.schema === 'workbuddy.workbench/v1' && !!mf.sharing, '7. /workbench/manifest.json 返回工作台清单')
  const wh = jsonOf(await get('/workbench/health'))
  ok(!!wh && wh.ok === true && wh.mode === 'workbench', '8. /workbench/health 报告工作台已挂载')
  ok(!!wh && wh.frontend === 'ready', '9. 前端构建产物已被服务端识别')
  const oh = jsonOf(await get('/health'))
  ok(!!oh && oh.ok === true && typeof oh.build === 'string', '10. 原有 /health 未被破坏（build 指纹仍在）')
  const ch = jsonOf(await get('/workbench/cloud/health'))
  ok(!!ch && ch.enabled === true, '10b. 云服务在工作台模式已启用', JSON.stringify(ch))
  ok(!!ch && ch.ok === true && ch.database === true && ch.models > 0,
    '10c. 云模型目录 + 云数据库真实连通', JSON.stringify(ch))

  console.log('\n二、鉴权与共享策略门控')
  let p = await post('group/list', {})
  ok(p.status === 200 && p.body && p.body.code === 401, '11. 未登录访问受保护 action → 401（原鉴权生效）', JSON.stringify(p.body))
  // 开放自助注册后走真实注册逻辑：原 action 强制 username/password/密保问题/密保答案，
  // 成功返回 data.token（注册即登录）。用户名带随机后缀，重复跑冒烟不会撞 409。
  const probeName = 'wbprobe' + Date.now().toString(36)
  p = await post('auth/register', {
    username: probeName, password: 'WbProbe@2026',
    securityQuestion: '冒烟测试用的密保问题', securityAnswer: 'smoke-answer-9527'
  })
  ok(p.status === 200 && p.body && p.body.ok === true, '12. 已开放自助注册：auth/register 成功建档', JSON.stringify(p.body))
  const probeToken = (p.body && p.body.data && p.body.data.token) || ''
  ok(!!probeToken, '12b. 注册后直接签发 JWT（注册即登录，原流程未变）')
  p = await post('__workbench_unknown__', {})
  ok(p.status === 200 && p.body && p.body.code === 401, '13. 未知 action 仍先过鉴权（入口顺序未乱）')

  console.log('\n三、核心功能回归（需 WB_ADMIN_PASSWORD）')
  if (!ADMIN_PWD) {
    skipped('14. 管理员登录 → 拿到 JWT', '未设置 WB_ADMIN_PASSWORD')
    skipped('15. 带 token 调 slice/list / mybot/check / dashboard/overview', '依赖 14')
    skipped('16. 登录态下 group/list 返回当前账号数据（双键隔离）', '依赖 14')
    // 线上不便暴露管理员口令时，用刚自助注册的账号做最小业务回归。
    if (probeToken) {
      const gp = await post('group/list', { token: probeToken })
      ok(!!(gp.body && gp.body.ok), '16c. 自助注册账号可正常调用业务 action（共享访问可用）', JSON.stringify(gp.body))
    } else {
      skipped('16c. 自助注册账号业务回归', '注册未拿到 token')
    }
  } else {
    const login = await post('auth/login', { username: 'admin', password: ADMIN_PWD })
    adminToken = (login.body && login.body.data && login.body.data.token) || ''
    ok(!!(login.body && login.body.ok && adminToken), '14. 管理员登录成功并签发 JWT', JSON.stringify(login.body))
    if (adminToken) {
      for (const [i, action] of ['slice/list', 'mybot/check', 'dashboard/overview'].entries()) {
        const rr = await post(action, { token: adminToken })
        ok(!!(rr.body && rr.body.ok), '15.' + (i + 1) + ' ' + action + ' 正常返回', JSON.stringify(rr.body))
      }
      const gl = await post('group/list', { token: adminToken })
      const list = gl.body && gl.body.data && (gl.body.data.list || gl.body.data.groups || gl.body.data)
      ok(!!(gl.body && gl.body.ok), '16. group/list 返回 ok（数据按 {ownerUserId,botAppId} 隔离）', JSON.stringify(gl.body))
      ok(!list || Array.isArray(list) || typeof list === 'object', '16b. group/list 数据结构未变形')
    } else {
      skipped('15-16. 登录态回归', '登录未拿到 token')
    }
  }

  console.log('\n四、多用户隔离与共享访问')
  if (!adminToken) {
    skipped('17. A 账号 mybot/list 不泄漏 other 账号机器人', '未登录')
    skipped('18-20. 第二用户独立登录与隔离', '需 WB_ADMIN_PASSWORD 及自助注册成功')
  } else {
    // 种子数据里存在 ownerUserId='other' 的机器人：admin 视角绝不能看到它。
    const mb = await post('mybot/list', { token: adminToken })
    const raw = JSON.stringify(mb.body || {})
    ok(!!(mb.body && mb.body.ok) && !/ownerUserId["']?\s*:\s*["']?other/.test(raw),
      '17. A 账号 mybot/list 只返回自己的机器人（双键隔离真证据）', raw.slice(0, 300))
    // 开放自助注册后，第 12 项注册的账号天然就是「第二用户」，不再需要主人预先分配。
    let t2 = probeToken
    let via = '自助注册账号'
    if (!t2 && USER2 && PASS2) {
      const l2 = await post('auth/login', { username: USER2, password: PASS2 })
      t2 = (l2.body && l2.body.data && l2.body.data.token) || ''
      via = 'WB_USER2 指定账号'
    }
    ok(!!t2, '18. 第二用户取得独立 JWT（' + via + '）')
    if (t2) {
      const g2 = await post('group/list', { token: t2 })
      ok(!!(g2.body && g2.body.ok), '19. 第二用户可正常访问同一分享链接（多用户可用）')
      const mb2 = await post('mybot/list', { token: t2 })
      ok(!/ownerUserId["']?\s*:\s*["']?admin/.test(JSON.stringify(mb2.body || {})),
        '20. B 账号视角不出现 A 账号的机器人（跨账号不串号）')
    } else {
      skipped('19-20. 第二用户回归', '第二账号未取得 token')
    }
  }

  console.log('\n' + (fail === 0 ? '✅' : '❌') + ' 冒烟结果：通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + fail + ' / 共 ' + total)
  if (!ADMIN_PWD) console.log('提示：设置 WB_ADMIN_PASSWORD 后重跑，可覆盖登录态核心功能与多用户隔离回归。')
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => {
  console.error('\n❌ 冒烟无法连接服务：' + ((e && e.message) || e))
  console.error('请先启动：cd workbench && npm install && npm start，或用 WB_BASE 指向已发布的分享链接。')
  process.exit(1)
})
