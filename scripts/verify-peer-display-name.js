/**
 * 守卫：单聊对象的「昵称」展示（列表 / 会话头 / 气泡）
 * ------------------------------------------------------------------
 * 用户实测反馈：消息页好友列表和会话头全是「QQ用户·B2F7」，可气泡里明明是 Helen。
 *
 * 根因（真库证据：13 个 peer 的最新一条 100% 是 direction='out'、nickname 全空）：
 *   出站记录是**我们自己发的**，本来就不带对方昵称；而取名只看了「最新一条」，
 *   于是最近一次是我们发的，就把历史里的真名盖成了兜底名。
 *
 * 铁律：
 *   ① 昵称取「整段往来里最近的真名」，不是「最新一条的昵称」；
 *   ② 真名回填必须在**切片之前**算 —— 真名常落在 limit 窗口之外（同一个人早先的入站消息）；
 *   ③ 兜底形态「QQ用户·XXXX」不算真名，否则回填等于没回填（自我覆盖）；
 *   ④ 整段往来确实没有真名 ⇒ 继续兜底，绝不编造；
 *   ⑤ 只改展示字段（_name / avatar），nickname 原值一个字都不动（审计原始记录）。
 *
 * 手法：stub require 后 vm 真跑 c2c.js，调 regAll 抓到 c2c/history 的**真 handler**，
 * 配 fake coll 跑端到端断言；再做 4 处变异翻红。纯函数自判一律不算数。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
const SRC_PATH = 'server/src/actions/c2c.js'
const CHAT_PATH = 'desktop/src/pages/c2c/Chat.page.tsx'
const src = fs.readFileSync(path.join(ROOT, SRC_PATH), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 用 stub require 把 c2c.js 跑起来，抓 c2c/history 的真 handler ──
function loadHandlers(code) {
  const sandbox = {
    module: { exports: {} }, exports: {}, console, Date, Math, JSON, Number, String, Array, Object, Map, Set,
    // qqClient 的依赖一律不碰：这个文件在测试路径上只用 displayName / 纯聚合逻辑
    require: () => new Proxy({}, { get: () => async () => ({ ok: false, error: 'stub' }) })
  }
  sandbox.exports = sandbox.module.exports
  try {
    vm.runInNewContext(code, sandbox, { timeout: 5000 })
  } catch (e) {
    console.log('    vm 运行失败：' + e.message)
    return null
  }
  const regAll = sandbox.module.exports && sandbox.module.exports.regAll
  if (typeof regAll !== 'function') return null
  const handlers = {}
  regAll((name, fn) => { handlers[name] = fn })
  return handlers
}

// ── fake coll：只实现 c2c/history 用到的 find().toArray() ──
function matchQ(doc, q) {
  for (const k of Object.keys(q || {})) if (String(doc[k]) !== String(q[k])) return false
  return true
}
function makeColl(docs) {
  return (name) => ({
    find: (q) => ({ toArray: async () => docs.filter(d => matchQ(d, q)) }),
    findOne: async (q) => docs.find(d => matchQ(d, q)) || null,
    updateOne: async () => ({ modifiedCount: 1 }),
    insertOne: async () => ({ insertedId: 'x' })
  })
}

const OWNER = 'u_test'
const BOT = 'bot_test'
const T0 = Date.parse('2026-12-01T00:00:00Z')
function row(o) {
  const i = o.i
  const base = {
    _id: 'h' + o.i + '_' + (o.oid || ''),
    ownerUserId: OWNER, botAppId: BOT,
    direction: o.direction, nickname: o.nickname || '', avatar: o.avatar || '',
    content: o.content || ('m' + i),
    _createTime: new Date(T0 + i * 60000)
  }
  if (o.direction === 'in') { base.fromOpenid = o.oid; base.receiveTime = base._createTime.toISOString() }
  else { base.targetOpenid = o.oid; base.sendTime = base._createTime.toISOString() }
  return base
}

// 场景：A 的真名在 100 条窗口之外；B 从未有真名；C 的「昵称」就是兜底形态；D 名字与头像分离
const OID_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1'
const OID_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2'
const OID_C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC3'
const OID_D = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD4'
const docs = []
docs.push(row({ i: 1, oid: OID_A, direction: 'in', nickname: 'Helen' }))          // 唯一真名，最早
for (let i = 2; i <= 260; i++) docs.push(row({ i, oid: OID_A, direction: 'out' })) // 之后全是出站、无昵称
docs.push(row({ i: 300, oid: OID_B, direction: 'out' }))
docs.push(row({ i: 301, oid: OID_B, direction: 'out' }))
docs.push(row({ i: 310, oid: OID_C, direction: 'in', nickname: 'QQ用户·ABCD' }))
docs.push(row({ i: 311, oid: OID_C, direction: 'out' }))
docs.push(row({ i: 320, oid: OID_D, direction: 'in', nickname: '', avatar: 'https://x/a.png' }))
docs.push(row({ i: 321, oid: OID_D, direction: 'in', nickname: '北鸽' }))
docs.push(row({ i: 322, oid: OID_D, direction: 'out' }))

const H = loadHandlers(src)
section('A. 真跑与装载')
ok('A0 c2c.js 在 vm 中真跑并注册 c2c/history', !!H && typeof H['c2c/history'] === 'function',
  H ? '未注册 c2c/history' : 'vm 装载失败')
if (!H) { console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败'); process.exit(1) }

async function run(code, payload) {
  const hh = code === src ? H : loadHandlers(code)
  if (!hh) return null
  const coll = makeColl(JSON.parse(JSON.stringify(docs)))
  const r = await hh['c2c/history']({ user: { uid: OWNER, botAppId: BOT }, payload, coll })
  return r
}

async function main() {
  const r = await run(src, { limit: 100, direction: 'all' })
  const list = (r && r.data) || []
  const byPeer = {}
  for (const x of list) (byPeer[x._peerOpenid] = byPeer[x._peerOpenid] || []).push(x)

  section('B. 昵称取「整段往来里最近的真名」')
  ok('B1 最新一条是出站、真名在 260 条之外 → 仍显示 Helen', (() => {
    const rows = byPeer[OID_A] || []
    return rows.length > 0 && rows.every(x => x._name === 'Helen')
  })(), JSON.stringify((byPeer[OID_A] || [])[0] && byPeer[OID_A][0]._name))
  ok('B2 回填发生在切片之前（窗口内条数 < 该 peer 总数，仍拿到窗口外的真名）', (() => {
    const rows = byPeer[OID_A] || []
    return rows.length > 0 && rows.length < 260
  })(), '窗口条数=' + (byPeer[OID_A] || []).length + ' / 总数 260')

  section('C. 兜底形态不算真名 / 无真名继续兜底')
  ok('C1 兜底形态的昵称不被当成真名回填（出站行仍按 openid 兜底，入站行保留原始值）', (() => {
    const rows = byPeer[OID_C] || []
    const want = 'QQ用户·' + OID_C.slice(-4).toUpperCase()
    const out = rows.find(x => x.direction === 'out')
    const inn = rows.find(x => x.direction === 'in')
    return !!out && out._name === want && !!inn && inn._name === 'QQ用户·ABCD'
  })(), JSON.stringify((byPeer[OID_C] || []).map(x => x.direction + ':' + x._name)))
  ok('C2 整段往来从无真名 → 继续兜底，绝不编造', (() => {
    const rows = byPeer[OID_B] || []
    const want = 'QQ用户·' + OID_B.slice(-4).toUpperCase()
    return rows.length === 2 && rows.every(x => x._name === want)
  })(), JSON.stringify((byPeer[OID_B] || [])[0] && byPeer[OID_B][0]._name))

  section('D. 头像回填与原始字段')
  ok('D1 无昵称但有头像的那条也能拿到同 peer 的真名「北鸽」', (() => {
    const rows = byPeer[OID_D] || []
    return rows.length === 3 && rows.every(x => x._name === '北鸽')
  })(), JSON.stringify((byPeer[OID_D] || []).map(x => x._name)))
  ok('D2 头像回填到同 peer 所有行（出站那条原本没有 avatar）', (() => {
    const rows = byPeer[OID_D] || []
    return rows.every(x => String(x.avatar || '') === 'https://x/a.png')
  })())
  ok('D3 nickname 原值一个字不动（出站仍为空、入站仍是原值）', (() => {
    const out = list.filter(x => x.direction === 'out')
    const c = (byPeer[OID_C] || []).find(x => x.direction === 'in')
    return out.every(x => String(x.nickname || '') === '') && c && c.nickname === 'QQ用户·ABCD'
  })())

  section('E. 单会话精筛同样带真名')
  const one = await run(src, { limit: 100, direction: 'all', peerOpenid: OID_A })
  ok('E1 peerOpenid 精筛 100 条且每条都是 Helen', (() => {
    const rows = (one && one.data) || []
    return rows.length === 100 && rows.every(x => x._name === 'Helen' && x._peerOpenid === OID_A)
  })(), ((one && one.data) || []).length + ' 条')
  const none = await run(src, { limit: 100, direction: 'all', peerOpenid: 'ZZZZ' })
  ok('E2 不存在的 peer 返回空，不回落全量', ((none && none.data) || []).length === 0)

  section('F. 前端不再自己反推好友（真名回填已上移到 c2c/peers）')
  // 旧版这里测的是前端 realNameOf / realAvatarOf；好友列表改由服务端 c2c/peers 全量聚合后，
  // 前端这两个函数已删除 —— 同名规则只允许存在一处，否则两处口径必然漂移。
  const chatSrc = fs.readFileSync(path.join(ROOT, CHAT_PATH), 'utf8')
  ok('F1 前端已删除 realNameOf / realAvatarOf（真名回填唯一真源在 c2c/peers）',
    !/function realNameOf/.test(chatSrc) && !/function realAvatarOf/.test(chatSrc))
  // c2c/history 仍要用于「单会话消息」（必须带 peerOpenid 精筛），
  // 但绝不能再用来反推好友列表（那种调用一定没有 peerOpenid）。
  const histCalls = (chatSrc.match(/call\('c2c\/history', \{[^}]*\}/g) || [])
  ok('F2 好友列表改用服务端 c2c/peers；c2c/history 只用于单会话（每条都带 peerOpenid）',
    /call\('c2c\/peers'/.test(chatSrc) &&
    histCalls.length > 0 && histCalls.every(c => /peerOpenid/.test(c)),
    'c2c/history 调用 ' + histCalls.length + ' 处：' + JSON.stringify(histCalls))
  ok('F3 官方资料同步入口存在（c2c/refresh_profiles + 手动按钮）',
    /c2c\/refresh_profiles/.test(chatSrc) && /onSyncProfiles/.test(chatSrc))

  // 兜底名规则仍在前端：nameOf + tailOf 必须继续给「QQ用户·尾4位」，绝不裸 openid
  let FE = null
  if (ts) {
    const sf = ts.createSourceFile(CHAT_PATH, chatSrc, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TSX)
    const parts = []
    const want = new Set(['nameOf', 'tailOf'])
    sf.statements.forEach(st => {
      const nm = st.name && st.name.text
      if (nm && want.has(nm)) parts.push(st.getText(sf))
    })
    if (parts.length === 2) {
      const code = parts.join('\n') + '\nmodule.exports = { nameOf, tailOf }\n'
      const js = ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
      }).outputText
      const sb = { exports: {}, module: { exports: {} }, console, RegExp, String }
      sb.exports = sb.module.exports
      try { vm.runInNewContext(js, sb, { timeout: 3000 }); FE = sb.module.exports } catch (e) { FE = null }
    }
  }
  ok('F4 前端兜底名仍是「QQ用户·尾4位」（AST 提取真跑）',
    !!FE && FE.nameOf({ openid: 'ABCDEF1234567890' }) === 'QQ用户·7890',
    FE ? String(FE.nameOf({ openid: 'ABCDEF1234567890' })) : '提取失败')
  ok('F5 有真名时优先真名，不被兜底盖掉', !!FE && FE.nameOf({ name: 'Helen', openid: 'X' }) === 'Helen')

  section('G. 变异翻红（把真值改坏，断言必须红）')
  async function mutate(label, from, to, probe) {
    if (src.indexOf(from) < 0) { ok(label + '：变异点未找到', false, from.slice(0, 60)); return }
    const bad = src.replace(from, to)
    const red = await probe(bad)
    ok(label + ' → 断言翻红', red === true)
  }
  // G1：兜底形态被当成真名
  await mutate('G1 「isRealName」改成只看非空', 'if (isRealName(r.nickname)) cur.name', 'if (r.nickname) cur.name',
    async (bad) => {
      const rr = await run(bad, { limit: 100, direction: 'all' })
      const rows = ((rr && rr.data) || []).filter(x => x._peerOpenid === OID_C)
      const want = 'QQ用户·' + OID_C.slice(-4).toUpperCase()
      return rows.length > 0 && rows.some(x => x._name !== want)
    })
  // G2：先切片再算真名
  await mutate('G2 「known 在切片前算」改成切片后算',
    'const known = knownPeerNames(scoped)\n    const limit = Math.min(Number(payload.limit) || 30, 100)\n    const list = withKnownNames(scoped.sort(byTimeDesc).slice(0, limit).map(norm), known)',
    'const limit = Math.min(Number(payload.limit) || 30, 100)\n    const sliced = scoped.sort(byTimeDesc).slice(0, limit).map(norm)\n    const known = knownPeerNames(sliced)\n    const list = withKnownNames(sliced, known)',
    async (bad) => {
      const rr = await run(bad, { limit: 100, direction: 'all' })
      const rows = ((rr && rr.data) || []).filter(x => x._peerOpenid === OID_A)
      return rows.length > 0 && rows.some(x => x._name !== 'Helen')
    })
  // G3：回填整个失效
  await mutate('G3 「withKnownNames 回填 _name」整段失效',
    'if (k.name) r._name = k.name', 'if (false) r._name = k.name',
    async (bad) => {
      const rr = await run(bad, { limit: 100, direction: 'all' })
      const rows = ((rr && rr.data) || []).filter(x => x._peerOpenid === OID_A)
      return rows.length > 0 && rows.every(x => x._name !== 'Helen')
    })
  // G4：头像回填不看空判据 → 覆盖已有头像
  await mutate('G4 「头像只补空」去掉空判据',
    "if (k.avatar && !String(r.avatar || '').trim()) r.avatar = k.avatar",
    'if (k.avatar) r.avatar = k.avatar',
    async (bad) => {
      const extra = JSON.parse(JSON.stringify(docs))
      extra.push(row({ i: 330, oid: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE5', direction: 'in', nickname: '甲', avatar: 'https://x/own.png' }))
      extra.push(row({ i: 331, oid: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE5', direction: 'in', nickname: '', avatar: 'https://x/later.png' }))
      const hh = loadHandlers(bad)
      const rr = await hh['c2c/history']({
        user: { uid: OWNER, botAppId: BOT }, payload: { limit: 100, direction: 'all' }, coll: makeColl(extra)
      })
      const r330 = ((rr && rr.data) || []).find(x => x._peerOpenid === 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE5' && String(x.nickname || '') === '甲')
      // 正常实现：自己那条头像保留 own.png；改坏后被统一刷成更晚的 later.png（错误行为存在 ⇒ 翻红）
      return !!r330 && String(r330.avatar || '') !== 'https://x/own.png'
    })

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error('ERR', e && e.stack || e); process.exit(1) })
