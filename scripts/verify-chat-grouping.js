/**
 * 守卫：QQ 式「消息」页的好友分组 / 会话纯函数（desktop/src/lib/chatGroups.ts）
 * ------------------------------------------------------------------
 * 铁律：
 *   · 纯函数不拿副本自判 —— TypeScript transpileModule 后在 vm 里**真跑**；
 *   · 分组只是展示层：删分组绝不能把好友弄丢（回落到默认分组）；
 *   · 默认分组永远存在且排第一（未归组好友必须有落点）；
 *   · 关键断言做变异翻红（把源码真值改坏，断言必须红）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
const SRC_PATH = 'desktop/src/lib/chatGroups.ts'
const src = fs.readFileSync(path.join(ROOT, SRC_PATH), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function load(code) {
  if (!ts) return null
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const sandbox = { exports: {}, module: { exports: {} }, console, Date, Math, JSON }
  sandbox.exports = sandbox.module.exports
  try {
    vm.runInNewContext(js + '\n;globalThis.__X = module.exports', sandbox, { timeout: 3000 })
    return sandbox.__X
  } catch (e) {
    console.log('    编译/运行失败：' + e.message)
    return null
  }
}

const X = load(src)
section('A. 转译与真跑')
ok('A0 chatGroups.ts 成功转译并在 vm 真跑', !!X, ts ? '转译失败' : '未安装 typescript')
if (!X) { console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败'); process.exit(1) }

const G = X.DEFAULT_GROUP_ID
const GN = X.DEFAULT_GROUP_NAME

section('B. normalizeStore 反序列化')
ok('B1 非法 JSON → 空结构且不抛', (() => {
  const s = X.normalizeStore('{oops')
  return s.groups.length === 0 && Object.keys(s.assign).length === 0
})())
ok('B2 丢弃 default 分组 / 重复 id / 无名分组', (() => {
  const s = X.normalizeStore({
    groups: [{ id: 'default', name: 'x' }, { id: 'g1', name: '同学' }, { id: 'g1', name: '重复' }, { id: 'g2', name: '  ' }],
    assign: {}
  })
  return s.groups.length === 1 && s.groups[0].id === 'g1' && s.groups[0].name === '同学'
})())
ok('B3 assign 指向未知分组一律丢弃（回落默认）', (() => {
  const s = X.normalizeStore({ groups: [{ id: 'g1', name: 'A' }], assign: { o1: 'g1', o2: 'ghost' } })
  return s.assign.o1 === 'g1' && !('o2' in s.assign)
})())
ok('B4 非对象入参 → 空结构', X.normalizeStore(null).groups.length === 0 && X.normalizeStore(42).groups.length === 0)

section('C. addGroup / renameGroup')
ok('C1 addGroup 生成 g_ 前缀 id 且不改入参', (() => {
  const base = X.emptyStore()
  const next = X.addGroup(base, '特别关心')
  return next && next.groups.length === 1 && /^g_/.test(next.groups[0].id) && base.groups.length === 0
})())
ok('C2 addGroup 空名 / 与默认名同名 / 重名 → null', (() => {
  const one = X.addGroup(X.emptyStore(), '同学')
  return X.addGroup(X.emptyStore(), '   ') === null &&
    X.addGroup(X.emptyStore(), GN) === null &&
    X.addGroup(one, '同学') === null
})())
ok('C3 renameGroup 默认分组不可改名', X.renameGroup(X.emptyStore(), G, '新名') === null)
ok('C4 renameGroup 正常改名 / 重名拒绝', (() => {
  const one = X.addGroup(X.emptyStore(), '同学')
  const id = one.groups[0].id
  const two = X.addGroup(one, '同事')
  const renamed = X.renameGroup(two, id, '老同学')
  return renamed && renamed.groups.find(g => g.id === id).name === '老同学' &&
    X.renameGroup(two, id, '同事') === null
})())

section('D. removeGroup 删组不丢好友')
ok('D1 删组后组内好友回落到默认分组', (() => {
  const s0 = X.addGroup(X.emptyStore(), '同学')
  const gid = s0.groups[0].id
  const s1 = X.movePeer(s0, 'u1', gid)
  const s2 = X.removeGroup(s1, gid)
  return s2.groups.length === 0 && !('u1' in s2.assign)
})())
ok('D2 删默认分组无效（默认组由代码派生，永远存在）', (() => {
  const s = X.removeGroup(X.emptyStore(), G)
  const sections = X.buildSections([], s)
  return sections.length === 1 && sections[0].id === G
})())

section('E. movePeer')
ok('E1 移到自定义分组生效', (() => {
  const s0 = X.addGroup(X.emptyStore(), '同学')
  const gid = s0.groups[0].id
  const s1 = X.movePeer(s0, 'u1', gid)
  return s1.assign.u1 === gid
})())
ok('E2 移到未知分组 / 默认分组 → 删除归属（回落默认）', (() => {
  const s0 = X.addGroup(X.emptyStore(), '同学')
  const gid = s0.groups[0].id
  const s1 = X.movePeer(X.movePeer(s0, 'u1', gid), 'u1', 'ghost')
  const s2 = X.movePeer(X.movePeer(s0, 'u2', gid), 'u2', G)
  return !('u1' in s1.assign) && !('u2' in s2.assign)
})())
ok('E3 空 openid 不改动', (() => {
  const s0 = X.addGroup(X.emptyStore(), '同学')
  const s1 = X.movePeer(s0, '', s0.groups[0].id)
  return Object.keys(s1.assign).length === 0
})())

section('F. buildSections 分组投影')
const P = (oid, name, t) => ({ openid: oid, name, lastTime: t })
ok('F1 默认分组永远第一，且空组也渲染', (() => {
  const secs = X.buildSections([], X.emptyStore())
  return secs.length === 1 && secs[0].id === G && secs[0].name === GN && secs[0].peers.length === 0
})())
ok('F2 未归组进默认、已归组进对应组', (() => {
  const s0 = X.addGroup(X.emptyStore(), '同学')
  const gid = s0.groups[0].id
  const s1 = X.movePeer(s0, 'u2', gid)
  const secs = X.buildSections([P('u1', '甲', '2026-12-01T00:00:00Z'), P('u2', '乙', '2026-12-02T00:00:00Z')], s1)
  return secs[0].peers.length === 1 && secs[0].peers[0].openid === 'u1' &&
    secs[1].peers.length === 1 && secs[1].peers[0].openid === 'u2'
})())
ok('F3 组内按最近互动倒序', (() => {
  const secs = X.buildSections([
    P('a', 'A', '2026-12-01T00:00:00Z'),
    P('b', 'B', '2026-12-03T00:00:00Z'),
    P('c', 'C', '2026-12-02T00:00:00Z')
  ], X.emptyStore())
  return secs[0].peers.map(p => p.openid).join(',') === 'b,c,a'
})())
ok('F4 脏归属（指向已删组）回落默认，不丢人', (() => {
  const secs = X.buildSections([P('u9', '壬', '2026-12-01T00:00:00Z')], { groups: [], assign: { u9: 'gone' } })
  return secs[0].peers.length === 1
})())
ok('F5 无 openid 的行被剔除（不产生幽灵行）', (() => {
  const secs = X.buildSections([{ name: '无 openid' }, P('ok', '有', '2026-12-01T00:00:00Z')], X.emptyStore())
  return secs[0].peers.length === 1 && secs[0].peers[0].openid === 'ok'
})())

section('G. filterPeers 搜索')
ok('G1 空关键词返回全部且不是同一引用', (() => {
  const list = [P('u1', '甲'), P('u2', '乙')]
  const out = X.filterPeers(list, '  ')
  return out.length === 2 && out !== list
})())
ok('G2 按昵称 / openid 尾号命中', (() => {
  const list = [P('ABC87E3', '小明'), P('ZZZ1111', '小红')]
  return X.filterPeers(list, '小明').length === 1 &&
    X.filterPeers(list, '87e3').length === 1 &&
    X.filterPeers(list, 'zzz').length === 1 &&
    X.filterPeers(list, 'nope').length === 0
})())

section('H. unreadOf 未读数')
ok('H1 最后一条是出站 → 0', X.unreadOf([{ direction: 'in' }, { direction: 'out' }]) === 0)
ok('H2 尾部连续入站计数', X.unreadOf([{ direction: 'out' }, { direction: 'in' }, { direction: 'in' }]) === 2)
ok('H3 全入站 → 全部未读', X.unreadOf([{ direction: 'in' }, { direction: 'in' }]) === 2)
ok('H4 空 / 非数组 → 0', X.unreadOf([]) === 0 && X.unreadOf(null) === 0)

section('I. needTimeDivider 时间分隔')
ok('I1 首条插时间', X.needTimeDivider(null, { time: '2026-12-01T10:00:00Z' }) === true)
ok('I2 5 分钟内不插、超过才插', (() => {
  const a = { time: '2026-12-01T10:00:00Z' }
  return X.needTimeDivider(a, { time: '2026-12-01T10:04:00Z' }) === false &&
    X.needTimeDivider(a, { time: '2026-12-01T10:06:00Z' }) === true
})())
ok('I3 当前无时间 → 不插', X.needTimeDivider({ time: '2026-12-01T10:00:00Z' }, {}) === false)

section('J. passiveCandidate 被动回复窗口')
ok('J1 窗口内取最后一条入站 msgId', (() => {
  const now = new Date('2026-12-01T10:10:00Z').getTime()
  const msgs = [
    { direction: 'in', srcMsgId: 'm1', time: '2026-12-01T10:09:00Z' },
    { direction: 'out', content: 'hi', time: '2026-12-01T10:09:30Z' },
    { direction: 'in', srcMsgId: 'm2', time: '2026-12-01T10:09:50Z' }
  ]
  const hit = X.passiveCandidate(msgs, 60 * 60 * 1000, now)
  return hit && hit.srcMsgId === 'm2'
})())
ok('J2 超出窗口 → null（降级主动消息）', (() => {
  const now = new Date('2026-12-01T12:00:00Z').getTime()
  const msgs = [{ direction: 'in', srcMsgId: 'm1', time: '2026-12-01T10:00:00Z' }]
  return X.passiveCandidate(msgs, 5 * 60 * 1000, now) === null
})())
ok('J3 无 msgId 的入站不算候选', (() => {
  const now = Date.now()
  return X.passiveCandidate([{ direction: 'in', time: new Date(now - 1000).toISOString() }], 60 * 60 * 1000, now) === null
})())

section('K. previewOf / shortClock')
ok('K1 图片消息 → [图片] 前缀', X.previewOf({ imageUrl: 'https://x/y.png', content: '' }).indexOf('[图片]') === 0)
ok('K2 卡片 / 输入中 / 流式各有中文占位', (() => {
  return X.previewOf({ msgType: 'card', content: '标题' }).indexOf('[图文卡片]') === 0 &&
    X.previewOf({ msgType: 'input' }) === '[输入中]' &&
    X.previewOf({ msgType: 'stream', content: 'abc' }) === 'abc'
})())
ok('K3 shortClock 今天 HH:mm、跨年 MM-DD', (() => {
  const now = new Date('2026-12-09T12:00:00').getTime()
  const today = new Date('2026-12-09T08:05:00').getTime()
  const old = new Date('2025-03-04T08:05:00').getTime()
  return X.shortClock(today, now) === '08:05' && X.shortClock(old, now) === '03-04'
})())

// ── 变异翻红：把真值改坏，断言必须红 ──
section('L. 变异翻红（源码真值改坏 → 断言必须失败）')
function mutate(from, to, check) {
  if (src.indexOf(from) < 0) return { skipped: true }
  const bad = src.split(from).join(to)
  const M = load(bad)
  if (!M) return { compiled: false }
  return { red: check(M) === false }
}

const m1 = mutate(
  'const key = gid && buckets[gid] ? gid : DEFAULT_GROUP_ID',
  'const key = DEFAULT_GROUP_ID',
  M => {
    const s0 = M.addGroup(M.emptyStore(), '同学')
    const gid = s0.groups[0].id
    const s1 = M.movePeer(s0, 'u2', gid)
    const secs = M.buildSections([{ openid: 'u2', name: '乙', lastTime: '2026-12-01T00:00:00Z' }], s1)
    return secs[1].peers.length === 1
  }
)
ok('L1 变异「全部塞进默认分组」→ F2 断言翻红', m1.red === true, JSON.stringify(m1))

const m2 = mutate(
  "    if (m.direction === 'out') break",
  "    if (m.direction === 'out') continue",
  M => M.unreadOf([{ direction: 'in' }, { direction: 'out' }]) === 0
)
ok('L2 变异「出站不截断」→ H1 断言翻红', m2.red === true, JSON.stringify(m2))

const m3 = mutate(
  "if (!oid || !gid || !seen[gid]) continue",
  "if (!oid || !gid) continue",
  M => {
    const s = M.normalizeStore({ groups: [{ id: 'g1', name: 'A' }], assign: { o2: 'ghost' } })
    return !('o2' in s.assign)
  }
)
ok('L3 变异「保留脏归属」→ B3 断言翻红', m3.red === true, JSON.stringify(m3))

const m4 = mutate(
  "const out: PeerSection[] = [{ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME, peers: sortPeers(buckets[DEFAULT_GROUP_ID]) }]",
  "const out: PeerSection[] = []",
  M => {
    const secs = M.buildSections([], M.emptyStore())
    return secs.length === 1 && secs[0].id === 'default'
  }
)
ok('L4 变异「不再派生默认分组」→ D2/F1 断言翻红', m4.red === true, JSON.stringify(m4))

console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
