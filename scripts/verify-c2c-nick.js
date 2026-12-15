// 定点断言：C2C（单聊）昵称解析链 —— 「显示用户昵称，而不是数字 openID 号」的回归守卫。
//
// 用法：node scripts/verify-c2c-nick.js
//
// 为什么必须自动化：
//   ① 昵称解析跨了 4 个函数（_nickLooksLikeId / _resolveC2cNicknames / _backfillC2cNicknames /
//      _attachC2cNicknames）且互相调用，改一处很容易破坏另一处的语义（比如把 id 占位当真名）；
//   ② 前端兜底文案（miniprogram/pages/c2c/c2c.js#displayName）的契约是「绝不裸露 openid 前缀」，
//      只能靠源码断言守住，人工 review 会漏。
// 本脚本**从真实源码里提取函数体执行**（不是复制一份来测），并用内存假 DB 驱动。
//
// 背景（2026-09-27 线上核查）：
//   - 官方 User 对象含 username，但本项目 C2C 私聊事件落库的 c2c_history.nickname 长期为空
//     （群消息事件同字段有真值：group_events.nickname = 「捍卫周末」）；
//   - 实测同一机器人下 group_members.memberOpenid 与 C2C user_openid 同值
//     （bot 1903406947：15E9DEEC51752B45B6EEC695F9F63FBF ↔ 昵称「捍卫周末」）→ 可据此反查；
//   - community_points(openid, nickname) 是第二兜底源。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const API = 'cloudfunctions/qq-bot-api/index.js'
const PAGE = 'miniprogram/pages/c2c/c2c.js'

const OID_A = '15E9DEEC51752B45B6EEC695F9F63FBF'   // 群名册 + 积分表都有
const OID_B = '6E2E187E32912FF185B06F977D3751B5'   // 只有积分表有
const OID_C = 'AABBCCDDEEFF00112233445566778899'   // 两处都没有（纯私聊用户）

function extractFn(src, name) {
  const re = new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}', 'm')
  const m = src.match(re)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  return m[0]
}

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}

// ── 内存假 DB ──
function makeEnv(seed) {
  const state = {
    group_members: seed.members || [],
    community_points: seed.points || [],
    writes: [],
    queries: [],
  }
  const match = (row, where) => Object.keys(where).every((k) => {
    const want = where[k]
    const got = row[k]
    if (want && typeof want === 'object' && want.__in) return want.__in.indexOf(got) >= 0
    return got === want
  })
  const db = {
    command: { in: (arr) => ({ __in: arr }) },
    collection: (name) => ({
      where: (where) => ({
        limit: () => ({
          get: async () => {
            state.queries.push(name)
            return { data: (state[name] || []).filter(r => match(r, where)).map(r => Object.assign({}, r)) }
          }
        })
      }),
      doc: (id) => ({
        update: async ({ data }) => {
          state.writes.push({ col: name, id, data })
          const row = (state[name] || []).find(r => r._id === id)
          if (!row) throw new Error('doc not found: ' + id)
          Object.assign(row, data)
          return { stats: { updated: 1 } }
        }
      })
    })
  }
  return { db, state }
}

const src = fs.readFileSync(path.join(ROOT, API), 'utf8')
const bundle = [
  extractFn(src, '_nickLooksLikeId'),
  extractFn(src, '_resolveC2cNicknames'),
  extractFn(src, '_resolveOneC2cNickname'),
  extractFn(src, '_backfillC2cNicknames'),
  extractFn(src, '_attachC2cNicknamesInner'),
  extractFn(src, '_attachC2cNicknames'),
].join('\n')

function buildApi(env) {
  const factory = new Function('db', 'COL_MEMBERS', 'COL_COMMUNITY_POINTS', 'COL_C2C_HISTORY', '_', 'console',
    bundle + '\nreturn { _nickLooksLikeId, _resolveC2cNicknames, _resolveOneC2cNickname, _backfillC2cNicknames, _attachC2cNicknames }')
  // eslint-disable-next-line no-new-func
  return factory(env.db, 'group_members', 'community_points', 'c2c_history', env.db.command,
    { log() {}, warn() {}, error() {} })
}

// ── 1. 「像 ID」判定 ──
// 整个用例体包在 async main 里：顶层 await 会触发 Node 的 ESM 探测，导致 require 不可用。
async function main() {
console.log('\n=== 1. _nickLooksLikeId（id 占位不能当真名）===')
{
  const api = buildApi(makeEnv({}))
  check(api._nickLooksLikeId(OID_A, OID_A) === true, 'openid 全文 → 判为 id')
  check(api._nickLooksLikeId(OID_A.slice(0, 8), OID_A) === true, 'openid 前缀 → 判为 id')
  check(api._nickLooksLikeId('', OID_A) === true, '空串 → 判为无效')
  check(api._nickLooksLikeId('   ', OID_A) === true, '空白 → 判为无效')
  check(api._nickLooksLikeId('捍卫周末', OID_A) === false, '中文昵称 → 有效')
  check(api._nickLooksLikeId('OwnerTest', OID_A) === false, '英文昵称 → 有效')
  check(api._nickLooksLikeId('A1B2C3D4E5F60718293A4B5C6D7E8F90', OID_C) === true, '32 位纯 hex（长得就像 openid）→ 判为 id，不显示')
  check(api._nickLooksLikeId('88888888', OID_A) === false, '8 位数字昵称 → 有效（不误伤纯数字网名）')
  check(api._nickLooksLikeId('✨5²', OID_A) === false, 'emoji 昵称 → 有效')
}

// ── 2. 反查链：名册优先、命中即不再查积分表（省 DB 往返）──
console.log('\n=== 2. _resolveC2cNicknames（名册 → 积分表，命中即短路）===')
{
  const env = makeEnv({
    members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '捍卫周末' }],
    points: [
      { botAppId: 'b1', openid: OID_B, nickname: '聚禾成' },
      { botAppId: 'b1', openid: OID_A, nickname: '不该被用到（名册已命中）' },
    ],
  })
  const api = buildApi(env)
  const map = await api._resolveC2cNicknames('b1', [OID_A, OID_B, OID_C], {})
  check(map[OID_A] === '捍卫周末', '① 名册命中 → 取名册真名')
  check(map[OID_B] === '聚禾成', '② 名册没有 → 回落到积分表')
  check(!map[OID_C] === true, '③ 两处都没有 → 不返回该键（前端走中性兜底）')
  check(env.state.queries.filter(q => q === 'group_members').length === 1, '名册只查 1 次')
  check(env.state.queries.filter(q => q === 'community_points').length === 1, '积分表只查 1 次（且只查仍缺的）')
  check(env.state.writes.length === 0, '反查阶段不写库（写库只在回填阶段）')
}
{
  // 全部被名册覆盖 → 不应再查积分表
  const env = makeEnv({
    members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '捍卫周末' }],
    points: [{ botAppId: 'b1', openid: OID_A, nickname: 'X' }],
  })
  const api = buildApi(env)
  await api._resolveC2cNicknames('b1', [OID_A], {})
  check(env.state.queries.indexOf('community_points') < 0, '名册已全覆盖 → 完全跳过积分表查询（省往返）')
}
{
  // 已知真名（来自记录自身）不应被覆盖
  const env = makeEnv({ members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '名册名' }] })
  const api = buildApi(env)
  const map = await api._resolveC2cNicknames('b1', [OID_A], { [OID_A]: '记录自带的真名' })
  check(map[OID_A] === '记录自带的真名', '记录里已有真名 → 不被名册覆盖（尊重原始记录）')
  check(env.state.queries.length === 0, '无需查询（known 已覆盖）')
}
{
  // 名册里是 id 占位 → 不能采纳
  const env = makeEnv({ members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: OID_A }] })
  const api = buildApi(env)
  const map = await api._resolveC2cNicknames('b1', [OID_A], {})
  check(!map[OID_A], '名册里存的是 openid 占位 → 不采纳（不把 ID 当昵称显示）')
}

// ── 3. 读侧入口：补齐 + 回填 ──
console.log('\n=== 3. _attachC2cNicknames（内存补齐 + 回填缓存）===')
{
  const env = makeEnv({
    members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '捍卫周末' }],
    points: [{ botAppId: 'b1', openid: OID_B, nickname: '聚禾成' }],
  })
  const api = buildApi(env)
  const rows = [
    { _id: 'h1', targetOpenid: OID_A, nickname: '' },
    { _id: 'h2', targetOpenid: OID_A, nickname: '' },
    { _id: 'h3', targetOpenid: OID_B, nickname: '', direction: 'in' },
    { _id: 'h4', targetOpenid: OID_C, nickname: '' },
    { _id: 'h6', fromOpenid: OID_B, nickname: '' },
  ]
  const out = await api._attachC2cNicknames(rows, 'b1')
  check(out[0].nickname === '捍卫周末' && out[1].nickname === '捍卫周末', '空昵称 → 补成真名（同 openid 多条都补）')
  check(out[2].nickname === '聚禾成', '积分表兜底也生效')
  check(out[3].nickname === '', '查不到 → 保持空（前端兜底显示「QQ用户·尾4位」）')
  check(out[4].nickname === '聚禾成', 'fromOpenid（收件场景）同样参与解析')
  check(env.state.writes.length === 4, '回填 4 条（h4 无解不写）')
  check(env.state.writes.every(w => w.col === 'c2c_history'), '回填目标集合 = c2c_history')
  check(env.state.writes[0].data.nickname === '捍卫周末', '回填内容 = 解析到的真名')
}
{
  // 同一 openid 在一批记录里已有真名 → 该 openid 的空记录直接复用，且不再反查（省 DB 往返）
  const env = makeEnv({ members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '名册名' }] })
  const api = buildApi(env)
  const rows = [
    { _id: 'p1', targetOpenid: OID_A, nickname: '记录自带的真名' },
    { _id: 'p2', targetOpenid: OID_A, nickname: '' },
  ]
  const out = await api._attachC2cNicknames(rows, 'b1')
  check(out[0].nickname === '记录自带的真名', '已有真名 → 原样保留')
  check(out[1].nickname === '记录自带的真名', '同 openid 的空记录 → 复用批内真名（同一人同一名）')
  check(env.state.queries.length === 0, '批内已覆盖 → 完全跳过反查')
  check(env.state.writes.length === 1, '只回填空的那一条')
}
{
  // 回填有上限（防一次页面加载打爆写入）
  const members = []
  const rows = []
  for (let i = 0; i < 40; i++) {
    const oid = ('00000000000000000000000000000' + i).slice(-32).toUpperCase()
    members.push({ botAppId: 'b1', memberOpenid: oid, nickname: '用户' + i })
    rows.push({ _id: 'r' + i, targetOpenid: oid, nickname: '' })
  }
  const env = makeEnv({ members })
  const api = buildApi(env)
  const out = await api._attachC2cNicknames(rows, 'b1')
  check(out.length === 40, '返回条数不变')
  check(out.every(r => !!r.nickname), '全部记录都在内存里补齐了（不受写入上限影响）')
  check(env.state.writes.length === 10, '回填写库封顶 10 条')
}
{
  // 记录自带的是 id 占位 → 必须被真名替换
  const env = makeEnv({ members: [{ botAppId: 'b1', memberOpenid: OID_A, nickname: '捍卫周末' }] })
  const api = buildApi(env)
  const rows = [{ _id: 'x1', targetOpenid: OID_A, nickname: OID_A }]
  const out = await api._attachC2cNicknames(rows, 'b1')
  check(out[0].nickname === '捍卫周末', '历史遗留的「昵称=openid」占位 → 被真名纠正')
  check(env.state.writes.length === 1, '并落库纠正')
}
{
  // 空输入 / 无 botAppId 不应炸
  const env = makeEnv({})
  const api = buildApi(env)
  check((await api._attachC2cNicknames([], 'b1')).length === 0, '空数组 → 原样返回')
  check((await api._attachC2cNicknames(null, 'b1')).length === 0, 'null → 原样返回（不抛错）')
  const m = await api._resolveC2cNicknames('', [OID_A], {})
  check(Object.keys(m).length === 0, 'botAppId 为空 → 不解锁任何查询')
  check((await api._resolveOneC2cNickname('b1', OID_C)) === '', '单条解析不到 → 返回空串')
}
{
  // DB 抛错时必须降级而不是冒泡
  const api = (() => {
    const broken = { command: { in: (a) => ({ __in: a }) }, collection: () => ({ where: () => ({ limit: () => ({ get: async () => { throw new Error('boom') } }) }) }) }
    const factory = new Function('db', 'COL_MEMBERS', 'COL_COMMUNITY_POINTS', 'COL_C2C_HISTORY', '_', 'console',
      bundle + '\nreturn { _resolveC2cNicknames, _attachC2cNicknames }')
    return factory(broken, 'group_members', 'community_points', 'c2c_history', broken.command, { log() {}, warn() {}, error() {} })
  })()
  let threw = false
  let map = null
  try { map = await api._resolveC2cNicknames('b1', [OID_A], {}) } catch (e) { threw = true }
  check(!threw, '反查查询报错 → 不抛错（昵称不是关键路径）')
  check(Object.keys(map || {}).length === 0, '报错时降级为「无昵称」')
  let threw2 = false
  try { await api._attachC2cNicknames([{ _id: 'b', targetOpenid: OID_A, nickname: '' }], 'b1') } catch (e) { threw2 = true }
  check(!threw2, '读侧入口在 DB 异常下仍不抛错（列表照常返回）')
}

// ── 4. 前端兜底文案契约 ──
console.log('\n=== 4. c2c.js#displayName（绝不裸露 openid 前缀）===')
{
  const pageSrc = fs.readFileSync(path.join(ROOT, PAGE), 'utf8')
  const fnSrc = extractFn(pageSrc, 'displayName')
  // eslint-disable-next-line no-new-func
  const displayName = new Function(fnSrc + '\nreturn displayName')()
  check(displayName('捍卫周末', OID_A) === '捍卫周末', '有昵称 → 直接显示')
  check(displayName('  捍卫周末  ', OID_A) === '捍卫周末', '昵称首尾空白 → 去空格')
  const fb = displayName('', OID_A)
  check(fb === 'QQ用户·' + OID_A.slice(-4).toUpperCase(), '无昵称 → 「QQ用户·尾4位」(' + fb + ')')
  check(fb.indexOf(OID_A) < 0, '兜底文案不含完整 openid')
  check(!/\b[0-9A-F]{8,}\b/i.test(fb.replace(OID_A.slice(-4).toUpperCase(), '')), '兜底文案里没有长 hex 串（除 4 位尾码）')
  check(displayName('', '') === '未知用户', '连 openid 都没有 → 「未知用户」')
  check(displayName(undefined, OID_B) === 'QQ用户·' + OID_B.slice(-4).toUpperCase(), 'undefined 昵称 → 中性兜底')
}

console.log('\n=== 5. 源码级防漂移（前端不许再拼 openid 前缀）===')
{
  const pageSrc = fs.readFileSync(path.join(ROOT, PAGE), 'utf8')
  check(pageSrc.indexOf('targetOpenid.slice(0, 10)') < 0, 'c2c.js 不再用 targetOpenid.slice(0,10) 当显示名')
  check(pageSrc.indexOf('oid.slice(0, 12)') < 0, 'c2c.js 的 picker label 不再用 openid 前缀')
  check(pageSrc.indexOf('displayName(') >= 0, 'c2c.js 统一走 displayName()')
  const apiSrc = fs.readFileSync(path.join(ROOT, API), 'utf8')
  // ⚠️ 窗口只保证「在该函数体内就近调用」：handleC2cHistory 加了 _createTime 排序的说明注释后
  //    行距变大（实测 1015 字符）⇒ 窗口从 900 放宽到 1200。仍远小于到 handleC2cInbox 调用的
  //    距离（≈1900），不会误把下一个函数的调用算进来。
  check(/handleC2cHistory[\s\S]{0,1200}?_attachC2cNicknames\(/.test(apiSrc), 'handleC2cHistory 已接入昵称补齐')
  check(/handleC2cInbox[\s\S]{0,900}?_attachC2cNicknames\(/.test(apiSrc), 'handleC2cInbox 已接入昵称补齐')
  check(/handleC2cSend[\s\S]{0,1500}?_resolveOneC2cNickname\(/.test(apiSrc), 'handleC2cSend 落库前解析目标昵称')
  check(apiSrc.indexOf('nickname: targetNickname') >= 0, 'c2c_history 发送记录写入 nickname 字段')
  // md/targets 的 C2C 目标已改走「共用实现」_collectC2CTargets（与定时任务私聊目标同源），
  // 昵称反查发生在该 helper 内部 ⇒ 两种形态都算合规，但必须真的有反查。
  check(/handleMdTargets[\s\S]{0,3000}?(?:_resolveC2cNicknames|_collectC2CTargets)\(/.test(apiSrc), 'md/targets 目标下拉反查昵称（直连或复用 _collectC2CTargets）')
  const c2cTargets = /async\s+function\s+_collectC2CTargets[\s\S]{0,4000}?\n\}/.exec(apiSrc)
  check(!!c2cTargets && /_resolveC2cNicknames\(/.test(c2cTargets[0]), '_collectC2CTargets 内部按 openid 反查真名')
  check(!!c2cTargets && /QQ用户·/.test(c2cTargets[0]), '_collectC2CTargets 未知昵称走「QQ用户·尾4位」兜底')
  check(apiSrc.indexOf('name: uid') < 0, 'md/targets 不再把裸 openid 当显示名')
}

console.log('\n' + (failures === 0 ? '✅ 全部通过' : '❌ 失败 ' + failures + ' 项'))
process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => { console.error('脚本自身异常：', e); process.exit(2) })
