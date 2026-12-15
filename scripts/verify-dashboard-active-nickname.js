// 守卫：仪表盘「活跃用户」列表必须显示真实昵称，不能把 32 位 openid 当名字。
//
// 背景（2026-11-16 实测）：活跃用户弹窗三行全是 openid，但 webhook_events 里
// 明明存着平台给的 author.username（如「捍卫周末」）。根因有两层：
//   ① 写入侧 qqGateway 把 nick 硬编码成 ''，c2c_messages / c2c_history 都没存昵称；
//   ② 读取侧 dashboard/active_list 直接 name: m.openid，从不查已有真值。
// 本脚本 vm 真跑 dashboard/active_list，钉死「真名优先级 + 中性兜底 + 不跨机器人」，
// 并对写入侧做剥注释后的锚点断言（新消息必须把平台真名落库）。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const DASH_P = path.join(ROOT, 'server', 'src', 'actions', 'dashboard.js')
const GW_P = path.join(ROOT, 'server', 'src', 'qqGateway.js')
const PAGE_P = path.join(ROOT, 'desktop', 'src', 'pages', 'dashboard', 'Dashboard.page.tsx')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + String(extra).slice(0, 260) : '')) }
}
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '')

function getPath(o, p) { return String(p).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o) }
function matchCond(v, c) {
  if (c && typeof c === 'object' && !Array.isArray(c)) {
    if (Object.prototype.hasOwnProperty.call(c, '$in')) return c.$in.indexOf(v) >= 0
    if (Object.prototype.hasOwnProperty.call(c, '$ne')) return v !== c.$ne
  }
  return v === c
}
function matchDoc(row, q) {
  if (!q) return true
  for (const k of Object.keys(q)) {
    if (k === '$or') {
      if (!q.$or.some((sub) => matchDoc(row, sub))) return false
      continue
    }
    if (!matchCond(getPath(row, k), q[k])) return false
  }
  return true
}
// 只实现 handler 用到的链式读接口，避免碰真实库（守卫必须可重复跑）
function fakeColl(data) {
  return function (name) {
    const rows = () => (data[name] || []).slice()
    return {
      find: (q) => ({ toArray: async () => rows().filter((r) => matchDoc(r, q || {})) }),
      findOne: async (q) => rows().find((r) => matchDoc(r, q || {})) || null,
      insertOne: async (r) => r,
      updateOne: async () => ({}),
    }
  }
}

async function main() {
  const dash = require(DASH_P)
  const dashRaw = stripComments(read(DASH_P))
  const gwRaw = stripComments(read(GW_P))
  const pageRaw = read(PAGE_P)

  console.log('=== A. dashboard/active_list 真跑：昵称优先级与兜底 ===')
  const now = Date.now()
  const at = (ms) => new Date(now - ms).toISOString()
  const data = {
    c2c_messages: [
      { botAppId: 'B1', appId: 'B1', openid: 'U1', createdAt: at(1000) },
      { botAppId: 'B1', appId: 'B1', openid: 'U2', createdAt: at(2000), nickname: '消息里的名' },
      { botAppId: 'B1', appId: 'B1', openid: 'U3', createdAt: at(3000) },
      { botAppId: 'B1', appId: 'B1', openid: 'U4', createdAt: at(4000) },
    ],
    c2c_history: [
      { ownerUserId: 'u1', botAppId: 'B1', fromOpenid: 'U1', nickname: '单聊页学的名' },
      { ownerUserId: 'u1', botAppId: 'B1', fromOpenid: 'U3', nickname: '' },
      { ownerUserId: 'u2', botAppId: 'B1', fromOpenid: 'U4', nickname: '别的用户的名' },
    ],
    webhook_events: [
      { botAppId: 'B1', d: { author: { id: 'U1', username: '平台原文名' } } },
      { botAppId: 'B1', d: { author: { id: 'U3', username: '平台真名' } } },
      { botAppId: 'B2', d: { author: { id: 'U4', username: '别的机器人的名' } } },
    ],
  }
  const hs = {}
  dash.regAll((name, fn) => { hs[name] = fn })
  const r = await hs['dashboard/active_list']({
    user: { uid: 'u1', botAppId: 'B1' },
    payload: { type: 'users', page: 1, size: 50 },
    coll: fakeColl(data),
  })
  ok('A0 handler 真跑成功，四条单聊消息归成四个用户',
    r.ok === true && r.data && r.data.total === 4, JSON.stringify(r).slice(0, 240))
  const by = {}
  for (const it of ((r.data && r.data.list) || [])) by[it.id] = it.name
  ok('A1 消息自身 nickname 最优先（新入库的平台真名）', by.U2 === '消息里的名', JSON.stringify(by))
  ok('A2 单聊页学到的名优先于 webhook 平台原文', by.U1 === '单聊页学的名', JSON.stringify(by))
  ok('A3 c2c_history 名为空时用 webhook_events 的 author.username', by.U3 === '平台真名', JSON.stringify(by))
  ok('A4 全都没有时中性兜底，不裸露长 openid、不编造名字',
    by.U4 === 'QQ用户·U4' && by.U4 !== 'U4' && by.U4 !== '别的机器人的名', JSON.stringify(by))
  ok('A5 兜底不跨机器人 / 跨用户取名字（严格按 ownerUserId+botAppId 隔离）',
    by.U4.indexOf('别的用户的名') < 0 && by.U4.indexOf('别的机器人的名') < 0, JSON.stringify(by))
  ok('A6 id 字段仍保留真实 openid，便于核对身份',
    (r.data.list || []).every((it) => /^U[1-4]$/.test(it.id)))

  console.log('\n=== B. 写入侧：平台真名必须落库（新消息）===')
  ok('B1 入站事件从平台真名解析（11-16 起含群内昵称 member_nickname，仍绝不拿 openid 编造）',
    /const profile = eventFields\.authorProfileFrom\(d\)/.test(gwRaw) &&
    /const authorName = profile\.nickname/.test(gwRaw))
  ok('B2 消息入库写 nickname（c2c_messages / group_messages 同一处）',
    (gwRaw.match(/nickname: authorName/g) || []).length >= 2)
  ok('B3 单聊历史镜像把真名带到 c2c_history（昵称沿用链不断）',
    /srcId: msgId, nickname: authorName/.test(gwRaw))
  ok('B4 读取侧从 c2c_history + webhook_events 两处补历史昵称',
    /coll\('c2c_history'\)\.find/.test(dashRaw) && /coll\('webhook_events'\)\.find/.test(dashRaw) &&
    /d\.author\.id/.test(dashRaw) && /a\.username \|\| a\.nickname \|\| a\.nick/.test(dashRaw))

  console.log('\n=== C. 前端：主行显示昵称，openid 退为副行 ===')
  ok('C1 弹窗主行绑定 it.name、副行绑定 it.id（不再把 id 当名字）',
    /<div className="active-item-name">\{it\.name\}<\/div>/.test(pageRaw) &&
    /<div className="active-item-id">\{it\.id\}<\/div>/.test(pageRaw))

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
