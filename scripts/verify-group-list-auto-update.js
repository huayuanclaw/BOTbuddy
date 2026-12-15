#!/usr/bin/env node
/* eslint-disable */
/**
 * 守卫：群列表「机器人已不在群内」自动更新（2026-12-09）
 *
 * 背景：打开群列表会调 group/official_list 全量核验官方资料。官方对机器人已退群 /
 * 群已注销返回 `HTTP 400 请求的资源不存在(用户/群已注销)`（真机实测 11 群中 2 群命中）。
 * 旧实现只把该错误拿来展示，没有回写 alive=false ⇒ 群仍显示、状态「活跃」，
 * 用户要的「不在群内自动更新」不成立。
 *
 * 锁住的缺陷：
 *   ① 退群识别正则不认「资源不存在 / 群已注销」文案 ⇒ 纠偏永远不触发；
 *   ② official_list 核验到 botLeft 却不回写 alive=false ⇒ 打开页面不会自动更新；
 *   ③ 回写跨归属（不按 ownerUserId+botAppId+groupOpenid 三键）⇒ 误伤别人同名群；
 *   ④ 「裸资源不存在 / 11253」被当退群 ⇒ 应用级权限与频道资源被误伤；
 *   ⑤ learnGroup 更新分支把 lastActive 写死 true ⇒ alive:false 却显示「活跃」。
 *
 * 运行：node scripts/verify-group-list-auto-update.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = {
  groups: 'server/src/actions/groups.js',
  official: 'server/src/actions/officialInfo.js',
  registry: 'server/src/groupRegistry.js'
}
const SRC = {}
Object.keys(P).forEach(k => { SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n').replace(/\0/g, '') })

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++ } else { fails.push(name + (extra ? '\n       → ' + extra : '')) }
}

console.log('=========== 群列表自动更新守卫 ===========')

// ── A. 源码契约 ──
console.log('\n[A] 源码契约')
ok('A1 退群识别正则覆盖「用户/群已注销 / 群已注销」',
  /用户\\?\/\\?群已注销|用户\/群已注销/.test(SRC.groups) && /群已注销/.test(SRC.groups))
ok('A2 isBotNotInGroupError 对「请求的资源不存在」另设「带注销括注才判退群」闸门',
  /if \(\/请求的资源不存在\/\.test\(s\)\) return/.test(SRC.groups))
ok('A3 仍排除 11253/11254/610009（应用级权限绝不误伤）',
  /11253\|11254\|610009/.test(SRC.groups) && /未向本应用开放/.test(SRC.groups))
ok('A4 official_list 引入 groups.js 单一真源（不重复造正则）',
  /require\('\.\/groups'\)/.test(SRC.official) && /groupActions\.isBotNotInGroupError/.test(SRC.official))
ok('A5 enrichGroupIds 标记 botLeft 且不在此写库',
  /botLeft:\s*!has && groupActions\.isBotNotInGroupError/.test(SRC.official))
ok('A6 official_list 按三键回写 alive=false（复用 markLeftIfNotMember）',
  /groupActions\.markLeftIfNotMember\(\s*coll,\s*user,\s*row\.groupOpenid/.test(SRC.official))
ok('A7 只有真正写库（__leftMarked===true）才计数 note',
  /__leftMarked === true/.test(SRC.official) && /已自动更新/.test(SRC.official))
ok('A8 markLeftIfNotMember 成功写库后打非枚举标记（引用不变）',
  /Object\.defineProperty\(result, '__leftMarked'/.test(SRC.groups) && /enumerable:\s*false/.test(SRC.groups))
ok('A9 learnGroup 更新分支 lastActive 与 alive 同口径（不再写死 true）',
  /lastActive:\s*o\.alive !== false,\s*\n\s*alive:\s*o\.alive !== false/.test(SRC.registry))

// ── B. 退群识别真跑 ──
console.log('\n[B] 退群识别真跑')
const gmod = require(path.join(ROOT, P.groups))
const isNot = gmod.isBotNotInGroupError
const cases = [
  ['QQ API /v2/groups/X/info → HTTP 400 请求的资源不存在(用户/群已注销)', true, '真机实测文案'],
  ['HTTP 400 请求的资源不存在(群已注销)', true, '群已注销'],
  ['HTTP 400 非群成员', true, '旧文案 still works'],
  ['QQ API ... bot is not in the group', true, '英文文案'],
  ['平台未向本应用开放该接口（11253）', false, '11253 应用级权限'],
  ['请求的资源不存在(11253)', false, '资源不存在+11253 必须排除'],
  ['请求的资源不存在', false, '裸资源不存在不当退群'],
  ['QQ API /v2/guilds/xxx → 404 请求的资源不存在(用户已注销)', true, '带用户已注销括注'],
  ['', false, '空串']
]
for (const [s, exp, label] of cases) {
  ok('B:' + label, isNot({ message: s }) === exp, '输入=' + s.slice(0, 60))
}

// ── C. official_list 自动回写真跑（含归属隔离 / 11253 防误伤）──
console.log('\n[C] official_list 自动回写真跑')
function compileOfficial(qqStub, srcOverride) {
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = id => {
    if (id === '../qqClient') return qqStub
    return id.charAt(0) === '.' ? require(path.resolve(baseDir, id)) : require(id)
  }
  const m = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', srcOverride || SRC.official)(
    req, m, m.exports, path.join(baseDir, 'officialInfo.js'), baseDir)
  const H = {}
  m.exports.regAll((n, f) => { H[n] = f })
  return H
}
const qqStub = {
  getGroupInfo: async id => {
    if (id === 'GONE') return { ok: false, configured: true, error: 'QQ API /v2/groups/GONE/info → HTTP 400 请求的资源不存在(用户/群已注销)' }
    if (id === 'N11253') return { ok: false, configured: true, error: 'QQ API /v2/groups/N11253/info → HTTP 400 平台未向本应用开放(11253)' }
    return { ok: true, configured: true, data: { group_openid: id, group_name: '正常群', group_member_num: 10, group_tags: [] } }
  }
}
function mkStore() {
  return [
    { ownerUserId: 'u1', botAppId: 'b1', groupOpenid: 'GONE', alive: true, lastActive: true },
    { ownerUserId: 'u1', botAppId: 'b1', groupOpenid: 'N11253', alive: true, lastActive: true },
    { ownerUserId: 'u1', botAppId: 'b1', groupOpenid: 'OK1', alive: true, lastActive: true },
    { ownerUserId: 'u2', botAppId: 'b1', groupOpenid: 'GONE', alive: true, lastActive: true }
  ]
}
function mkColl(store) {
  return name => ({
    find: q => ({ toArray: async () => store.filter(r => r.alive !== false) }),
    findOne: async w => store.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k]))) || null,
    updateOne: async (w, u) => {
      const d = store.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k])))
      if (d) Object.assign(d, u.$set || {})
      return { matchedCount: d ? 1 : 0 }
    }
  })
}
;(async () => {
  const store = mkStore()
  const H = compileOfficial(qqStub)
  const res = await H['group/official_list']({ user: { uid: 'u1', botAppId: 'b1' }, payload: { groupOpenids: ['GONE', 'N11253', 'OK1'] }, coll: mkColl(store) })
  const gone = store.find(r => r.ownerUserId === 'u1' && r.groupOpenid === 'GONE')
  const n11253 = store.find(r => r.groupOpenid === 'N11253')
  const ok1 = store.find(r => r.groupOpenid === 'OK1')
  const other = store.find(r => r.ownerUserId === 'u2')
  const row = res.data.list.find(x => x.groupOpenid === 'GONE')

  ok('C1 GONE 行 botLeft 标记=true', row && row.botLeft === true)
  ok('C2 GONE 群 alive 回写 false', gone.alive === false)
  ok('C3 GONE 群 lastActive 回写 false', gone.lastActive === false)
  ok('C4 leftReason=bot-not-in-group', gone.leftReason === 'bot-not-in-group')
  ok('C5 11253 群不误伤（alive 仍 true）', n11253.alive === true)
  ok('C6 正常群不变', ok1.alive === true)
  ok('C7 跨用户同名群不受影响', other.alive === true)
  ok('C8 note 告知自动更新数', /自动更新 1 个/.test(res.data.note))

  // ── D. learnGroup 退群登记 lastActive 同口径 ──
  console.log('\n[D] learnGroup 退群登记')
  const reg = require(path.join(ROOT, P.registry))
  const gstore = [{ ownerUserId: 'u1', botAppId: 'b1', groupOpenid: 'G1', alive: true, lastActive: true }]
  const gdb = { collection: () => ({
    findOne: async w => gstore.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k]))) || null,
    updateOne: async (w, u) => { const d = gstore.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k]))); if (d) Object.assign(d, u.$set); return {} }
  }) }
  await reg.learnGroup(gdb, { group_openid: 'G1', group_name: '群' }, { ownerUserId: 'u1', botAppId: 'b1' }, 'b1', { alive: false, now: new Date() })
  ok('D1 退群登记后 alive=false 且 lastActive=false', gstore[0].alive === false && gstore[0].lastActive === false)

  // ── E. 变异翻红 ──
  console.log('\n[E] 变异翻红（证明守卫非假绿）')
  // E1: 把 A2 闸门的「括注要求」去掉（改成见「资源不存在」即判退群）→ 裸文案被误判翻红。
  //      真实产品里这层闸门 + 正则双重保险；变异掉它证明 B7（裸文案不判退群）不是假绿。
  const gateLine = SRC.groups.split('\n').find(l => /^\s*if \(\/请求的资源不存在\//.test(l))
  const mutantGate = gateLine ? SRC.groups.replace(gateLine, '  if (/请求的资源不存在/.test(s)) return true') : SRC.groups
  const mutantApplied = !!gateLine && mutantGate !== SRC.groups
  const isNotMutant = s => {
    const reSrc = /const NOT_IN_GROUP_RE = [^\n]+/.exec(mutantGate)
    const fnSrc = /function isBotNotInGroupError\s*\([\s\S]*?\n\}/.exec(mutantGate)
    const vm = require('vm')
    const sb = { module: { exports: {} }, exports: {}, console }; vm.createContext(sb)
    vm.runInContext(reSrc[0] + '\n' + fnSrc[0] + '\nthis.__f=isBotNotInGroupError;', sb)
    return sb.__f({ message: s })
  }
  ok('E1 变异掉括注闸门后「裸资源不存在」被误判翻红',
    mutantApplied && isNotMutant('请求的资源不存在') === true && isNot('请求的资源不存在') === false,
    'applied=' + mutantApplied + ' mutant=' + isNotMutant('请求的资源不存在') + ' real=' + isNot('请求的资源不存在'))

  // E2: 把 official_list 的回写调用去掉 → C2 应翻红
  const noWrite = SRC.official.replace(/groupActions\.markLeftIfNotMember\(\s*coll,\s*user,\s*row\.groupOpenid,[^)]*\)/, 'null')
  const H2 = compileOfficial(qqStub, noWrite)
  const store2 = mkStore()
  await H2['group/official_list']({ user: { uid: 'u1', botAppId: 'b1' }, payload: { groupOpenids: ['GONE'] }, coll: mkColl(store2) })
  const gone2 = store2.find(r => r.ownerUserId === 'u1' && r.groupOpenid === 'GONE')
  ok('E2 去掉回写后 GONE 群 alive 卡 true（翻红）', gone2.alive === true)

  // E3: lastActive 写死 true → D1 翻红
  const ldMutant = SRC.registry.replace(/lastActive:\s*o\.alive !== false,\s*\n\s*alive:\s*o\.alive !== false/, 'lastActive: true,\n        alive: o.alive !== false')
  const vm = require('vm')
  const regMut = { exports: {} }
  const reqR = id => id.charAt(0) === '.' ? require(path.resolve(ROOT, 'server/src', id)) : require(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', ldMutant)(reqR, regMut, regMut.exports, path.join(ROOT, 'server/src/groupRegistry.js'), path.join(ROOT, 'server/src'))
  const gs2 = [{ ownerUserId: 'u1', botAppId: 'b1', groupOpenid: 'G1', alive: true, lastActive: true }]
  const gdb2 = { collection: () => ({
    findOne: async w => gs2.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k]))) || null,
    updateOne: async (w, u) => { const d = gs2.find(r => Object.keys(w).every(k => String(r[k]) === String(w[k]))); if (d) Object.assign(d, u.$set); return {} }
  }) }
  await regMut.exports.learnGroup(gdb2, { group_openid: 'G1' }, { ownerUserId: 'u1', botAppId: 'b1' }, 'b1', { alive: false, now: new Date() })
  ok('E3 lastActive 写死 true 后翻红（alive:false/lastActive:true）', gs2[0].alive === false && gs2[0].lastActive === true)

  console.log('\n================================================')
  console.log('PASS ' + pass + ' / ' + (pass + fails.length))
  if (fails.length) {
    console.log('\nFAILS:')
    fails.forEach(f => console.log('  ✗ ' + f))
    process.exit(1)
  }
  console.log('ALL GREEN ✅')
})().catch(e => { console.error('守卫崩溃:', e); process.exit(1) })
