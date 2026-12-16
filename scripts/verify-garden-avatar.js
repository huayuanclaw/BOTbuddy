#!/usr/bin/env node
/**
 * verify-garden-avatar.js —— 花园头像「使用绑定用户真实头像」守卫。
 *
 * 断言：
 *   A. 后端真源：safeAvatar 白名单（https 放行 / http 升级 / data·javascript 拒绝）
 *   B. 候选与绑定读头像：candidatePeers 从 c2c_history + user_profiles 取头像；normalizeBind 带 avatar
 *   C. state 透出：gardenGame/state 的 profile.avatar/ownerName/bound 来自绑定用户
 *   D. 前端渲染：顶部花园头像与绑定候选都用 <Avatar src> 真头像，后端字段驱动，失败回退 emoji
 *   E. 变异翻红：抹掉头像读取/安全校验/前端渲染后对应断言翻红（防假绿）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const BE = path.join(ROOT, 'server', 'src', 'actions', 'gardenGame.js')
const TSX = path.join(ROOT, 'desktop', 'src', 'pages', 'garden', 'GardenGame.tsx')
const CSS = path.join(ROOT, 'desktop', 'src', 'pages', 'garden', 'garden.css')
const UI = path.join(ROOT, 'desktop', 'src', 'pages', 'garden', 'gardenUI.ts')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const be = fs.readFileSync(BE, 'utf8')
const tsx = fs.readFileSync(TSX, 'utf8')
const css = fs.readFileSync(CSS, 'utf8')
const ui = fs.readFileSync(UI, 'utf8')

function memDb() {
  const store = new Map()
  const coll = (name) => {
    if (!store.has(name)) store.set(name, [])
    const rows = store.get(name)
    return {
      findOne: async (q) => rows.find(r => Object.keys(q).every(k => String(r[k]) === String(q[k]))) || null,
      updateOne: async (q, u, opts) => {
        let r = rows.find(x => Object.keys(q).every(k => String(x[k]) === String(q[k])))
        if (r) Object.assign(r, u.$set || {})
        else if (opts && opts.upsert) { r = Object.assign({}, q, u.$set || {}); rows.push(r) }
        return { matchedCount: r ? 1 : 0 }
      },
      find: (q) => ({ toArray: async () => rows.filter(r => !q || Object.keys(q).every(k => String(r[k]) === String(q[k]))) }),
      deleteOne: async (q) => {
        const i = rows.findIndex(x => Object.keys(q).every(k => String(x[k]) === String(q[k])))
        if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }
      },
      insertOne: async (r) => { rows.push(r); return { insertedId: r._id } }
    }
  }
  return { coll, store }
}

function loadAction(srcText, lr, contentStore) {
  const module = { exports: {} }
  const handlers = {}
  const reg = (name, fn) => { handlers[name] = fn }
  const sandbox = {
    module, exports: module.exports, reg,
    require: (name) => {
      if (name === './_common') return {
        guard: (u) => (u && u.uid) ? null : { ok: false, code: 401, message: '请先登录后再操作' },
        ok: (data, message) => ({ ok: true, code: 0, data: data === undefined ? null : data, message: message || 'ok' }),
        fail: (message, code) => ({ ok: false, code: code || 400, message: message || '操作失败' })
      }
      if (name === '../localRuntime') return lr
      if (name === '../contentStore') return contentStore || { overridesFor: async () => null }
      throw new Error('unexpected require: ' + name)
    },
    Date, Math, JSON, Number, String, Array, Object, parseInt, isFinite, RegExp
  }
  vm.runInNewContext(srcText, sandbox, { filename: 'gardenGame.js' })
  module.exports.regAll(reg)
  return { handlers, api: module.exports }
}

function loadLR() {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'src', 'localRuntime.js'), 'utf8')
  const module = { exports: {} }
  const sandbox = {
    module, exports: module.exports,
    require: (name) => {
      if (name === 'fs') return fs
      if (name === 'path') return path
      if (name === './serviceKeys') return { GARDEN_SVC_KEY: '' }
      throw new Error('unexpected require: ' + name)
    },
    __dirname: path.join(ROOT, 'server', 'src'), Date, Math, JSON, Number, String, Array, Object, Map,
    isFinite, parseInt, parseFloat, setTimeout, console
  }
  vm.runInNewContext(src, sandbox, { filename: 'localRuntime.js' })
  return module.exports
}

;(async () => {
  section('A. 后端 safeAvatar 白名单（源码契约 + VM 真跑）')
  ok('A1 safeAvatar 只放行 http(s)，拒绝 data:/javascript:',
    /if \(\/\^https:\\\/\\\/\//.test(be) && /if \(\/\^http:\\\/\\\/\//.test(be) && /return ''\s*\n\}/.test(be))
  const lr = loadLR()
  const { handlers, api } = loadAction(be, lr)
  // 通过 candidatePeers 真跑验证头像白名单（它内部调用 safeAvatar）
  {
    const db = memDb()
    db.store.set('c2c_history', [
      { ownerUserId: 'u1', botAppId: 'B1', targetOpenid: 'a'.repeat(32), nickname: 'A', avatar: 'https://thirdqq.qlogo.cn/bqqthird/A' },
      { ownerUserId: 'u1', botAppId: 'B1', targetOpenid: 'b'.repeat(32), nickname: 'B', avatar: 'data:image/png;base64,xxxx' },
      { ownerUserId: 'u1', botAppId: 'B1', targetOpenid: 'c'.repeat(32), nickname: 'C', avatar: 'http://qlogo.cn/C' },
      { ownerUserId: 'u1', botAppId: 'B1', targetOpenid: 'd'.repeat(32), nickname: 'D', avatar: "javascript:alert('x')" }
    ])
    const user = { uid: 'u1', botAppId: 'B1' }
    const list = await api.candidatePeers(db.coll, user)
    const byOid = Object.fromEntries(list.map(p => [p.openid[0], p]))
    ok('A2 https 官方头像原样保留', byOid['a'].avatar === 'https://thirdqq.qlogo.cn/bqqthird/A', JSON.stringify(byOid['a']))
    ok('A3 data: 头像被丢弃（不编造）', byOid['b'].avatar === '')
    ok('A4 http 头像升级为 https', byOid['c'].avatar === 'https://qlogo.cn/C')
    ok('A5 javascript: 头像被丢弃', byOid['d'].avatar === '')
  }

  section('B. 候选与绑定读头像（VM 真跑）')
  {
    const db = memDb()
    db.store.set('c2c_history', [
      { ownerUserId: 'u2', botAppId: 'B2', targetOpenid: 'e'.repeat(32), nickname: '历史真名', avatar: '' }
    ])
    db.store.set('user_profiles', [
      { botAppId: 'B2', openid: 'e'.repeat(32), username: '官方昵称', avatar: 'https://thirdqq.qlogo.cn/bqqthird/E' }
    ])
    const user = { uid: 'u2', botAppId: 'B2' }
    const list = await api.candidatePeers(db.coll, user)
    ok('B1 官方资料缓存补头像（历史头像为空时）',
      list.length === 1 && list[0].avatar === 'https://thirdqq.qlogo.cn/bqqthird/E', JSON.stringify(list))
    ok('B2 官方昵称优先于兜底名', list[0].nick === '官方昵称')
    const nb = api.normalizeBind({ openid: 'e'.repeat(32), nick: '官方昵称', avatar: 'https://thirdqq.qlogo.cn/bqqthird/E', boundAt: 123 })
    ok('B3 normalizeBind 携带 avatar', nb && nb.avatar === 'https://thirdqq.qlogo.cn/bqqthird/E')
    const nbBad = api.normalizeBind({ openid: 'e'.repeat(32), avatar: 'javascript:x' })
    ok('B4 normalizeBind 同样过滤非 http(s) 头像', nbBad && nbBad.avatar === '')
  }

  section('C. state 透出绑定用户头像（VM 真跑 handler）')
  {
    const db = memDb()
    const OID = 'f'.repeat(32)
    db.store.set(api.BIND_COLL, [{
      botAppId: 'B3', uid: 'u3', key: 'B3|u3', openid: OID,
      nick: '绑定QQ', avatar: 'https://thirdqq.qlogo.cn/bqqthird/F', boundAt: 999
    }])
    const user = { uid: 'u3', botAppId: 'B3', nick: '桌面用户' }
    const ctx = { user, coll: db.coll, payload: {} }
    const r = await handlers['gardenGame/state'](ctx)
    ok('C1 state 读成功', r && r.ok, JSON.stringify(r && r.message))
    const p = r && r.data && r.data.profile
    ok('C2 profile.avatar = 绑定用户官方头像', p && p.avatar === 'https://thirdqq.qlogo.cn/bqqthird/F', JSON.stringify(p))
    ok('C3 profile.ownerName = 绑定用户昵称', p && p.ownerName === '绑定QQ')
    ok('C4 profile.bound = true', p && p.bound === true)
    // 历史绑定无头像 → 从 user_profiles 兜底
    {
      const db2 = memDb()
      db2.store.set(api.BIND_COLL, [{ botAppId: 'B4', uid: 'u4', key: 'B4|u4', openid: 'f'.repeat(32), nick: 'X', boundAt: 1 }])
      db2.store.set('user_profiles', [{ botAppId: 'B4', openid: 'f'.repeat(32), avatar: 'https://thirdqq.qlogo.cn/bqqthird/G' }])
      const r2 = await handlers['gardenGame/state']({ user: { uid: 'u4', botAppId: 'B4' }, coll: db2.coll, payload: {} })
      ok('C5 历史无头像绑定从资料缓存兜底', r2.data.profile.avatar === 'https://thirdqq.qlogo.cn/bqqthird/G', JSON.stringify(r2.data.profile))
    }
    // 未绑定 → 头像为空、bound=false（前端回退 emoji）
    {
      const db3 = memDb()
      const r3 = await handlers['gardenGame/state']({ user: { uid: 'u5', botAppId: 'B5' }, coll: db3.coll, payload: {} })
      ok('C6 未绑定时头像空、bound=false（回退 emoji）', r3.data.profile.avatar === '' && r3.data.profile.bound === false)
    }
  }

  section('D. 前端渲染契约')
  ok('D1 Avatar 组件存在且带 onError 回退', /function Avatar\(/.test(tsx) && /onError=\{\(\) => setBroken\(true\)\}/.test(tsx))
  ok('D2 顶部花园头像由 view.profile.avatar 驱动', /<Avatar src=\{view\.profile\.avatar\}/.test(tsx))
  ok('D3 顶部头像失败回退 🧑‍🌾', /className="garden-avatar" fallback="🧑‍🌾"/.test(tsx))
  ok('D4 绑定候选头像由 p.avatar 驱动', /<Avatar src=\{p\.avatar\}/.test(tsx))
  ok('D5 当前绑定头像由 binding.avatar 驱动', /<Avatar src=\{bindView\.binding\.avatar\}/.test(tsx))
  ok('D6 前端头像白名单与后端同口径（http 升级 + 拒绝 data:）',
    /function safeAvatarUrl\(/.test(tsx) && /\^https:\\\/\\\//.test(tsx) && /\^http:\\\/\\\//.test(tsx))
  ok('D7 gardenUI profile 类型含 avatar/ownerName/bound', /avatar\?: string; ownerName\?: string; bound\?: boolean/.test(ui))
  ok('D8 头像 CSS 圆形裁剪 object-fit: cover', /\.garden-avatar \{[\s\S]*?object-fit: cover/.test(css) && /\.garden-bind-avatar \{[\s\S]*?object-fit: cover/.test(css))

  section('E. 变异翻红')
  // 后端：抹掉 safeAvatar 的 http 升级分支 → A4 应失败
  {
    const mutant = be.replace("if (/^http:\\/\\//i.test(s)) return 'https://' + s.slice(7)", "if (/^http:\\/\\//i.test(s)) return s")
    const { api: ma } = loadAction(mutant, lr)
    const db = memDb()
    db.store.set('c2c_history', [{ ownerUserId: 'z', botAppId: 'Z', targetOpenid: 'a'.repeat(32), avatar: 'http://qlogo.cn/X' }])
    const list = await ma.candidatePeers(db.coll, { uid: 'z', botAppId: 'Z' })
    ok('E1 抹掉 http 升级后不再返回 https（翻红）', list[0].avatar === 'http://qlogo.cn/X' && list[0].avatar !== 'https://qlogo.cn/X')
  }
  // 后端：候选不读 user_profiles 头像 → B1 应失败
  {
    const mutant = be.replace("if (offAvatar) cur.avatar = offAvatar", "/* removed */")
    const { api: ma } = loadAction(mutant, lr)
    const db = memDb()
    db.store.set('c2c_history', [{ ownerUserId: 'z', botAppId: 'Z', targetOpenid: 'e'.repeat(32), avatar: '' }])
    db.store.set('user_profiles', [{ botAppId: 'Z', openid: 'e'.repeat(32), avatar: 'https://thirdqq.qlogo.cn/X' }])
    const list = await ma.candidatePeers(db.coll, { uid: 'z', botAppId: 'Z' })
    ok('E2 抹掉资料兜底后头像为空（翻红）', list[0].avatar === '')
  }
  // 后端：state 不透出头像 → C2 应失败
  {
    const mutant = be.replace(/avatar: \(owner && owner\.avatar\) \|\| '',/, "avatar: '',")
    const { handlers: mh } = loadAction(mutant, lr)
    const db = memDb()
    const OID = 'f'.repeat(32)
    db.store.set('garden_openid_bind', [{ botAppId: 'B', uid: 'u', key: 'B|u', openid: OID, avatar: 'https://thirdqq.qlogo.cn/X' }])
    const r = await mh['gardenGame/state']({ user: { uid: 'u', botAppId: 'B' }, coll: db.coll, payload: {} })
    ok('E3 抹掉 state 头像透出后 profile.avatar 空（翻红）', r.data.profile.avatar === '')
  }
  // 前端：抹掉顶部真头像 → D2 应失败
  {
    const mutant = tsx.replace('<Avatar src={view.profile.avatar}', '<Avatar src={undefined}')
    ok('E4 抹掉前端顶部真头像后断言翻红', !/<Avatar src=\{view\.profile\.avatar\}/.test(mutant))
  }
  // 前端：抹掉 onError 回退 → D1 应失败
  {
    const mutant = tsx.replace('onError={() => setBroken(true)}', '/* no fallback */')
    ok('E5 抹掉 onError 回退后断言翻红', !/onError=\{\(\) => setBroken\(true\)\}/.test(mutant))
  }

  console.log('\n==================================================')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
