// 守卫：群号自助绑定（群内「绑定群号 123456789」）
//
// 为什么需要它：官方任何接口都不返回群号（群资料 7 字段无头像/群号；群 @ 事件里
// group_id 就是 32 位 openid）。群头像只能按群号拼 p.qlogo.cn，所以「平台怎么知道群号」
// 只有一个诚实答案：由群里知道群号的人告诉它一次。本守卫守住这条链的三件事：
//   A 口令边界（整串正则，绝不劫持自然语言）
//   B 权限（只有群主/管理员；取不到身份 fail-closed 并给桌面端兜底路径）
//   C/D 真跑 resolve（vm 加载真模块 + stub dispatch）：落库走既有 action、失败如实回错误码
//   E 变异翻红（放宽正则 / 摘权限 / 失败当成功）
//   F 网关接线（在 ② 群工具之前、复用 actions.dispatch）
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC_PATH = path.join(ROOT, 'server/src/groupNumberBind.js')
const GW_PATH = path.join(ROOT, 'server/src/qqGateway.js')
const SRC = fs.readFileSync(SRC_PATH, 'utf8')
const GW = fs.readFileSync(GW_PATH, 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  →  ' + detail : '')) }
}

// vm 加载（模块零依赖，直接跑真源码；变异用同一入口，保证测的是同一份逻辑）
function load(src) {
  const sb = {
    module: { exports: {} }, exports: {},
    require, console, Date, String, Number, Boolean, RegExp, Array, Object, JSON, Math, Error
  }
  vm.runInNewContext(src, sb, { filename: 'groupNumberBind.js' })
  return sb.module.exports
}

const M = load(SRC)

// ── A 口令边界 ─────────────────────────────────────────────────────
console.log('\nA 口令边界（整串正则）')
ok('A1 「绑定群号 123456789」命中', (M.parseBindCommand('绑定群号 123456789') || {}).groupNumber === '123456789')
ok('A2 「群号123456789」无空格也命中', (M.parseBindCommand('群号123456789') || {}).groupNumber === '123456789')
ok('A3 「/绑定群号：123456789」带斜杠与全角冒号命中', (M.parseBindCommand('/绑定群号：123456789') || {}).groupNumber === '123456789')
ok('A4 「我的群号是123456789」不命中（自然语言绝不劫持）', M.parseBindCommand('我的群号是123456789') === null)
ok('A5 「群号 123456789 帮我改一下」不命中（尾部带话不劫持）', M.parseBindCommand('群号 123456789 帮我改一下') === null)
ok('A6 裸词「群号」不命中', M.parseBindCommand('群号') === null)
ok('A7 位数边界：5 位命中 / 4 位不命中 / 13 位不命中',
  !!M.parseBindCommand('群号 12345') && !M.parseBindCommand('群号 1234') && !M.parseBindCommand('群号 1234567890123'))
ok('A8 全角数字不命中（只认 ASCII 数字）', M.parseBindCommand('群号 １２３４５６') === null)
ok('A9 「清除群号」「群号 清除」命中，带数字的清除不命中',
  M.isClearCommand('清除群号') && M.isClearCommand('群号 清除') && !M.isClearCommand('清除群号 123456789'))
ok('A10 口令正则锚定首尾（源码 ^...$）', /BIND_RE = \/\^[\s\S]{0,120}\$\/\n/.test(SRC))

// ── B 权限 ─────────────────────────────────────────────────────────
console.log('\nB 权限（群主/管理员）')
ok('B1 owner / admin / OWNER 允许', M.canBind('owner') && M.canBind('admin') && M.canBind('OWNER'))
ok('B2 member / 空身份 拒绝', M.canBind('member') === false && M.canBind('') === false)
ok('B3 roleOf 读 author.member_role（真实事件字段）', M.roleOf({ member_role: 'Admin' }) === 'admin')
ok('B4 拒绝文案：说明身份 + 给桌面端兜底路径',
  /群主或管理员/.test(M.denyText('member')) && /普通成员/.test(M.denyText('member')) && /设置群资料/.test(M.denyText('member')))

// ── C/D 真跑 resolve ───────────────────────────────────────────────
function fakeColl() {
  const calls = []
  const coll = (name) => ({
    updateOne: async (where, upd) => { calls.push({ name, where, upd }); return { matchedCount: 1 } }
  })
  coll.calls = calls
  return coll
}
const SCOPE = { ownerUserId: 'u_test', botAppId: '1903406947' }
function deps(res, coll) {
  const seen = []
  return {
    seen,
    dispatch: async (action, ctx) => { seen.push({ action, ctx }); return res },
    coll: coll || fakeColl()
  }
}

;(async () => {
  console.log('\nC 真跑 resolve（落库走既有 action）')
  {
    const coll = fakeColl()
    const d = deps({ ok: true, code: 0, data: { avatar: 'https://p.qlogo.cn/gh/123456789/123456789/100' } }, coll)
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '绑定群号 123456789', author: { member_role: 'owner' }, openid: 'O1' })
    const c = d.seen[0] || {}
    ok('C1 走 group/avatar_set，payload 带 groupOpenid + groupNumber',
      c.action === 'group/avatar_set' && c.ctx.payload.groupOpenid === 'GID1' && c.ctx.payload.groupNumber === '123456789')
    ok('C2 user 用 scope 的三键归属（不自己猜 owner）',
      c.ctx.user && c.ctx.user.uid === 'u_test' && c.ctx.user.botAppId === '1903406947')
    ok('C3 回复含群号与 CDN 头像地址', /123456789/.test(r.content) && /p\.qlogo\.cn\/gh\/123456789/.test(r.content))
    ok('C4 回复带「填错了怎么办」的自纠提示', /填错|重新发/.test(r.content))
    ok('C5 审计留痕写 known_groups（含操作人 openid）',
      coll.calls.length === 1 && coll.calls[0].name === 'known_groups' &&
      coll.calls[0].upd.$set.avatarBoundBy === 'O1')
  }
  {
    const d = deps({ ok: true, code: 0, data: {} })
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '清除群号', author: { member_role: 'admin' }, openid: 'O1' })
    ok('C6 「清除群号」→ payload.clear=true', d.seen[0].ctx.payload.clear === true && d.seen[0].ctx.payload.groupNumber === undefined)
    ok('C7 清除后审计不写（没有群号可留痕）', d.coll.calls.length === 0 && /已清除/.test(r.content))
  }
  {
    const d = deps({ ok: true, code: 0, data: {} })
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '群号 123456789', author: { member_role: 'member' }, openid: 'O1' })
    ok('C8 普通成员：一次 dispatch 都不发，如实拒绝', d.seen.length === 0 && /只有/.test(r.content))
  }
  {
    const d = deps({ ok: true, code: 0, data: {} })
    const r = await M.resolve(d, { scope: null, groupOpenid: 'GID1', content: '群号 123456789', author: { member_role: 'owner' } })
    ok('C9 无归属：不落库，如实说找不到归属', d.seen.length === 0 && /归属/.test(r.content))
  }
  {
    const d = deps({ ok: true, code: 0, data: {} })
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: '', content: '群号 123456789', author: { member_role: 'owner' } })
    ok('C10 事件里没群标识：不落库', d.seen.length === 0 && /没有群标识/.test(r.content))
  }
  {
    const d = deps({ ok: true, code: 0, data: {} })
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '帮助', author: { member_role: 'owner' } })
    ok('C11 不命中口令 → 返回 null（交回原优先级链）', r === null && d.seen.length === 0)
  }

  console.log('\nD 失败如实（绝不假装已绑定）')
  {
    const d = deps({ ok: false, code: 404, message: '群不存在' })
    const r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '群号 123456789', author: { member_role: 'owner' } })
    ok('D1 失败文案含官方错误与 code，且不含成功标记',
      /群不存在/.test(r.content) && /404/.test(r.content) && r.content.indexOf('✅') < 0)
    ok('D2 失败时审计不写', d.coll.calls.length === 0)
  }
  {
    const d = { dispatch: async () => { throw new Error('boom') }, coll: fakeColl() }
    let threw = false
    let r = null
    try { r = await M.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '群号 123456789', author: { member_role: 'owner' } }) }
    catch (e) { threw = true }
    ok('D3 dispatch 抛异常也不外溢（回复里如实带原因）', !threw && !!r && /boom/.test(r.content))
  }

  // ── E 变异翻红 ───────────────────────────────────────────────────
  console.log('\nE 变异（每处都必须让对应断言翻红）')
  {
    const bad = SRC.replace(
      'const BIND_RE = /^\\/?\\s*(?:绑定群号|设置群号|群号)\\s*[:：]?\\s*(\\d{5,12})\\s*$/',
      'const BIND_RE = /(?:绑定群号|设置群号|群号)\\s*[:：]?\\s*(\\d{5,12})/'
    )
    const B = load(bad)
    // 去掉 ^ 与 $ 后：前缀带话、尾部带话都会被当成口令 —— 这正是 A4/A5 要防的事。
    // （注意「我的群号是123」即使无锚定也不命中：群号与数字之间夹着「是」，这是另一层保护。）
    const tailHit = B.parseBindCommand('群号 123456789 帮我改一下') !== null
    const headHit = B.parseBindCommand('帮我绑定群号 123456789') !== null
    ok('E1 变异「去掉首尾锚定」→ 前缀/尾部带话被劫持（A5 翻红）', tailHit && headHit, 'tail=' + tailHit + ' head=' + headHit)
  }
  {
    const bad = SRC.replace('function canBind(role) {\n  return ROLE_OK[String(role || \'\').toLowerCase()] === true\n}', 'function canBind(role) {\n  return true\n}')
    const B = load(bad)
    ok('E2 变异「摘掉权限门」→ member 也能绑（B2 翻红）', B.canBind('member') === true, '函数未被替换？')
  }
  {
    const bad = SRC.replace('if (!res || !res.ok) return { content: failText(res), source }', 'if (!res) return { content: failText(res), source }')
    const B = load(bad)
    const d = deps({ ok: false, code: 404, message: '群不存在' })
    const r = await B.resolve(d, { scope: SCOPE, groupOpenid: 'GID1', content: '群号 123456789', author: { member_role: 'owner' } })
    ok('E3 变异「失败当成功」→ 报错仍回 ✅（D1 翻红）', /✅/.test(r.content), '判断点未被替换？')
  }

  // ── F 网关接线 ───────────────────────────────────────────────────
  console.log('\nF 网关接线')
  ok('F1 qqGateway 引入 groupNumberBind', GW.indexOf("require('./groupNumberBind')") >= 0)
  ok('F2 命中判定用 parseBindCommand / isClearCommand',
    GW.indexOf('groupNumberBind.parseBindCommand(content)') >= 0 && GW.indexOf('groupNumberBind.isClearCommand(content)') >= 0)
  {
    const iBind = GW.indexOf('groupNumberBind.parseBindCommand(content)')
    const iTools = GW.indexOf('②a 「历史上的今天」专属真数据链')
    ok('F3 接线在 ② 群工具之前（否则被群工具别名劫持）', iBind > 0 && iTools > 0 && iBind < iTools, 'bind=' + iBind + ' tools=' + iTools)
  }
  ok('F4 复用 actions.dispatch + db.collection（不自己写库、不新造集合）',
    GW.indexOf('dispatch: actions.dispatch') >= 0 && GW.indexOf('coll: (n) => db.collection(n)') >= 0)
  ok('F5 只在群消息里触发（isGroup && groupOpenid 前置）',
    /if \(!reply && isGroup && groupOpenid &&\s*\n\s*\(groupNumberBind\.parseBindCommand/.test(GW))

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1) })
