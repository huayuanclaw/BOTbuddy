#!/usr/bin/env node
/**
 * verify-garden-buy-seed.js —— 「购买花卉种子」修复守卫。
 *
 * 背景：桌面花园商店里所有种子都「持有 0」，前端播种弹窗错误地用
 *   noStock = owned <= 0 当作禁用条件，导致用户点不了、无法购买。
 * 后端 opPlant 真源规则其实是：等级够 + 水滴够即可买并播种；
 *   inventory 只是「有则优先抵扣 1 粒」，为 0 也照买。
 *
 * 断言：
 *   A. 后端真源（VM 真跑 opPlant）：库存 0 + 水滴够 → 购买成功并扣水滴；水滴不足 → 拒绝
 *   B. 前端契约：不存在 noStock / 「背包无种子」错误门槛；禁用条件只有 locked/noWater/busy
 *   C. 变异翻红：给后端加回库存门槛、给前端加回 noStock → 对应断言翻红
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const LR = path.join(ROOT, 'server', 'src', 'localRuntime.js')
const TSX = path.join(ROOT, 'desktop', 'src', 'pages', 'garden', 'GardenGame.tsx')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const tsx = fs.readFileSync(TSX, 'utf8')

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
      deleteOne: async (q) => { const i = rows.findIndex(x => Object.keys(q).every(k => String(x[k]) === String(q[k]))); if (i >= 0) rows.splice(i, 1); return {} },
      insertOne: async (r) => { rows.push(r); return { insertedId: r._id } }
    }
  }
  return { coll, store }
}

function loadLR(srcText) {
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
  vm.runInNewContext(srcText || fs.readFileSync(LR, 'utf8'), sandbox, { filename: 'localRuntime.js' })
  return module.exports
}

;(async () => {
  const lr = loadLR()

  section('A. 后端真源 opPlant：库存 0 也能买（VM 真跑）')
  {
    const db = memDb()
    const ctx = { botAppId: 'B1', openid: 'u: BuyUser', content: null, _db: { collection: db.coll } }
    // 新档默认 inventory 雏菊=1，手动清零模拟「商店持有 0」
    const s0 = await lr.loadState({ collection: db.coll }, ctx)
    s0.inventory['雏菊'] = 0
    s0.wallet.droplet = 10   // 雏菊 price=8，水滴够
    await lr.saveState({ collection: db.coll }, ctx, s0)

    const r = await lr.opPlant({ collection: db.coll }, ctx, 1, '雏菊')
    ok('A1 库存 0 + 水滴够 → 购买播种成功', r.ok === true, JSON.stringify(r.text))
    const s1 = await lr.loadState({ collection: db.coll }, ctx)
    ok('A2 成功扣水滴 8（10→2）', s1.wallet.droplet === 2, 'droplet=' + s1.wallet.droplet)
    ok('A3 第 1 块地已种雏菊', s1.plots[0].seed === '雏菊')
  }
  {
    const db = memDb()
    const ctx = { botAppId: 'B2', openid: 'u: PoorUser', content: null, _db: { collection: db.coll } }
    const s0 = await lr.loadState({ collection: db.coll }, ctx)
    s0.inventory['玫瑰'] = 0
    s0.wallet.droplet = 3    // 玫瑰 price=15，水滴不足
    await lr.saveState({ collection: db.coll }, ctx, s0)
    const r = await lr.opPlant({ collection: db.coll }, ctx, 1, '玫瑰')
    ok('A4 库存 0 + 水滴不足 → 正确拒绝（提示水滴不足）', r.ok === false && /水滴不足/.test(r.text), JSON.stringify(r.text))
  }
  {
    // 反向证明：后端源码里扣库存是「有则扣」而非「必须要有」
    const src = fs.readFileSync(LR, 'utf8')
    ok('A5 后端扣库存是条件式（>0 才扣），非硬门槛',
      /num\(s\.inventory\[seed\.name\], 0\) > 0\) s\.inventory\[seed\.name\] -= 1/.test(src))
  }

  section('B. 前端契约：不再用「持有 0」禁用购买')
  ok('B1 前端无 noStock 错误门槛', !/noStock\s*=/.test(tsx))
  ok('B2 前端无「背包无种子」误导提示', !/背包无种子/.test(tsx))
  ok('B3 禁用条件只含 locked / noWater / busy（与后端等级+水滴一致）',
    /const dis = locked \|\| noWater \|\| !!busy/.test(tsx))
  ok('B4 水滴不足判断保留（后端真门槛）', /const noWater = view\.wallet\.droplet < s\.price/.test(tsx))
  ok('B5 持有 0 时显示「购买并播种」而非禁用', /' · 购买并播种'/.test(tsx))
  ok('B6 库存>0 时标注「优先抵扣」（与后端有则扣一致）', /优先抵扣/.test(tsx))

  section('C. 变异翻红')
  // 后端：把「有则扣库存」改成「库存为0也拒绝」→ A1 应失败
  {
    const mutant = fs.readFileSync(LR, 'utf8').replace(
      'if (seed.generated !== true && num(s.inventory[seed.name], 0) > 0) s.inventory[seed.name] -= 1',
      "if (num(s.inventory[seed.name], 0) <= 0) return { ok: false, text: '背包无种子' }")
    const mlr = loadLR(mutant)
    const db = memDb()
    const ctx = { botAppId: 'B3', openid: 'u: M', content: null, _db: { collection: db.coll } }
    const s0 = await mlr.loadState({ collection: db.coll }, ctx)
    s0.inventory['雏菊'] = 0
    s0.wallet.droplet = 10
    await mlr.saveState({ collection: db.coll }, ctx, s0)
    const r = await mlr.opPlant({ collection: db.coll }, ctx, 1, '雏菊')
    ok('C1 后端加回库存硬门槛后购买失败（翻红）', r.ok === false, JSON.stringify(r.text))
  }
  // 前端：加回 noStock 门槛 → B1 应失败
  {
    const mutant = tsx.replace('const dis = locked || noWater || !!busy', 'const dis = locked || noWater || s.owned <= 0 || !!busy')
    ok('C2 前端加回 noStock 后断言翻红', /s\.owned <= 0/.test(mutant) && !/const dis = locked \|\| noWater \|\| !!busy/.test(mutant))
  }

  console.log('\n==================================================')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
