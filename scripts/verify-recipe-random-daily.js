// 守卫：早报「在线·菜谱」必须随机给一道**具体家常菜**（不是分类词空壳）+ 变异翻红
// node scripts/verify-recipe-random-daily.js
//
// 现场问题（2026-12-10）：早报勾「在线·菜谱」，推送正文是
//   【🍜 在线·菜谱】家常菜 /（上游未提供菜品简介）/ 食材 胡萝卜 / 步骤 上游未提供制作步骤
// 根因：把分类词「家常菜」当菜名发 1164-4，上游返回的是「合集式」条目（cpName=家常菜、1 条原料、0 步骤），
//      而 daily 渲染只取前 8 行 ⇒ 用户看到的既不是具体菜，也没有做法。
// 口径：分类词只当检索词，从候选里随机挑一道真实菜；缺步骤按 id 走 1164-1 补全；
//      早报场景用紧凑正文（菜名 + 简介 + 食材 + 前 3 步，≤8 行）；0 结果 / 全空壳 ⇒ 如实失败，不编造。
// 全程桩掉 HTTP，不真发消息、不消耗 AppKey。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const SRV = path.join(ROOT, 'server', 'src')
const PLUGIN = path.join(ROOT, 'server', 'plugins', 'recipe-showapi', 'index.js')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
function ok(n, c, x) {
  if (c) { pass++; console.log('  ok  ' + n) }
  else { fail++; console.log('  NG  ' + n + (x ? ' -> ' + x : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 插件是自包含的（无 require），用 vm 加载以便做变异
function loadPlugin(src) {
  const code = src || fs.readFileSync(PLUGIN, 'utf8')
  const box = {
    module: { exports: {} }, exports: {}, console,
    Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Error, Promise, isNaN, parseInt
  }
  box.exports = box.module.exports
  vm.runInNewContext(code, box, { timeout: 8000, filename: 'recipe-showapi/index.js' })
  return box.module.exports
}

// 上游信封：showapi_res_code=0 → body.ret_code=0 + datas
function envOf(datas, extra) {
  return {
    ok: true,
    data: {
      showapi_res_code: 0,
      showapi_res_body: Object.assign({ ret_code: 0, allNum: 60, allPage: 3, datas }, extra || {})
    }
  }
}

// 现场真实形态：分类词条目（cpName=家常菜）+ 几道有做法的真实家常菜
const SHELL = { id: 'shell1', cpName: '家常菜', des: '', yl: [{ ylName: '胡萝卜', ylUnit: '' }], steps: [] }
const REAL = [
  { id: 'r1', cpName: '红烧肉', des: '肥而不腻，入口即化。',
    yl: [{ ylName: '五花肉', ylUnit: '500g' }, { ylName: '冰糖', ylUnit: '20g' }],
    steps: [{ orderNum: 2, content: '小火慢炖 40 分钟' }, { orderNum: 1, content: '五花肉切块焯水' }] },
  { id: 'r2', cpName: '番茄炒蛋', des: '酸甜下饭的国民家常菜。',
    yl: [{ ylName: '番茄', ylUnit: '2个' }, { ylName: '鸡蛋', ylUnit: '3个' }],
    steps: [{ orderNum: 1, content: '鸡蛋打散炒熟盛出' }, { orderNum: 2, content: '番茄炒出汁后回锅' }] },
  { id: 'r3', cpName: '青椒土豆丝', des: '清脆爽口。',
    yl: [{ ylName: '土豆', ylUnit: '2个' }, { ylName: '青椒', ylUnit: '1个' }],
    steps: [{ orderNum: 1, content: '土豆切丝泡水' }, { orderNum: 2, content: '大火快炒 2 分钟' }] }
]

function ctxOf(handler) {
  const calls = []
  return {
    calls,
    ctx: {
      requestJson: async (req) => { calls.push(req); return handler(req) },
      log: () => {}
    }
  }
}

async function main() {
  section('A. 随机模式真跑（桩掉上游）')
  const P = loadPlugin()
  ok('A0 插件导出随机模式', typeof P.runRandom === 'function' && typeof P.replyTextCompact === 'function')

  // A1~A3：常规一页候选（含分类词空壳）
  const h1 = ctxOf(() => envOf([SHELL].concat(REAL)))
  const r1 = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 7 }, h1.ctx)
  ok('A1 随机模式返回成功', r1 && r1.ok === true, JSON.stringify(r1 && r1.error))
  const d1 = (r1 && r1.data) || {}
  ok('A2 选中的是具体菜名，不是分类词「家常菜」', !!d1.dish && d1.dish !== '家常菜' && REAL.some(x => x.cpName === d1.dish), String(d1.dish))
  ok('A3 选中条目带真实食材与步骤', (d1.ingredients || []).length >= 2 && (d1.steps || []).length >= 2,
    JSON.stringify({ ing: (d1.ingredients || []).length, steps: (d1.steps || []).length }))
  const lines = String(d1.replyText || '').split('\n')
  ok('A4 早报紧凑正文 ≤8 行（daily 只取前 8 行）', lines.length > 0 && lines.length <= 8, String(lines.length))
  ok('A5 紧凑正文含菜名 / 食材 / 步骤三要素',
    String(d1.replyText).indexOf(d1.dish) >= 0 &&
    String(d1.replyText).indexOf('**食材**') >= 0 &&
    String(d1.replyText).indexOf('**步骤**') >= 0 &&
    String(d1.replyText).indexOf('上游未提供制作步骤') < 0, String(d1.replyText))
  ok('A6 查询用的是分类词 + 大候选量（maxResults>5）',
    h1.calls.length === 1 && h1.calls[0].form.cpName === '家常菜' && Number(h1.calls[0].form.maxResults) > 5,
    JSON.stringify(h1.calls[0] && h1.calls[0].form))
  ok('A7 回执带 pick 溯源（分类/页码/候选数）',
    d1.pick && d1.pick.category === '家常菜' && d1.pick.candidates === REAL.length && d1.pick.page >= 1,
    JSON.stringify(d1.pick))
  ok('A8 非 compact 时回完整版（含来源声明）',
    String((await P.run({ dish: '家常菜', mode: 'random', seed: 7 }, ctxOf(() => envOf([SHELL].concat(REAL))).ctx)).data.replyText)
      .indexOf('内容来源于网络') >= 0)

  // A9：同一 seed 复现
  const again = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 7 }, ctxOf(() => envOf([SHELL].concat(REAL))).ctx)
  ok('A9 同一 seed 复现同一道菜（可验证）', again.data.dish === d1.dish, again.data.dish + ' vs ' + d1.dish)

  // A10：不同 seed 会换菜（随机真的在随机）
  const seen = {}
  for (let s = 1; s <= 24; s++) {
    const r = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: s }, ctxOf(() => envOf([SHELL].concat(REAL))).ctx)
    if (r.ok) seen[r.data.dish] = 1
  }
  ok('A10 多个 seed 能取到不同菜（随机非固定）', Object.keys(seen).length >= 2, Object.keys(seen).join('/'))

  // A11：缺步骤但有 id ⇒ 走 1164-1 补详情
  const thin = { id: 't1', cpName: '糖醋里脊', des: '', yl: [{ ylName: '里脊肉', ylUnit: '300g' }], steps: [] }
  const h2 = ctxOf((req) => {
    if (req.path === '/1164-1') {
      return envOf([{ id: 't1', cpName: '糖醋里脊', des: '外酥里嫩。',
        yl: [{ ylName: '里脊肉', ylUnit: '300g' }, { ylName: '番茄酱', ylUnit: '2勺' }],
        steps: [{ orderNum: 1, content: '里脊切条腌制' }, { orderNum: 2, content: '炸至金黄后裹汁' }] }])
    }
    return envOf([thin])
  })
  const r2 = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 3 }, h2.ctx)
  ok('A11 缺步骤时按 id 调 1164-1 补全详情',
    r2.ok && h2.calls.some(c => c.path === '/1164-1') && (r2.data.steps || []).length >= 2,
    JSON.stringify(h2.calls.map(c => c.path)))
  ok('A12 补全后正文有真实步骤，不写「上游未提供制作步骤」',
    String(r2.data.replyText).indexOf('里脊切条腌制') >= 0 && String(r2.data.replyText).indexOf('上游未提供制作步骤') < 0,
    String(r2.data.replyText))

  // A13：随机页越界 ⇒ 回落第 1 页（不能把翻过头当没菜）
  const h3 = ctxOf((req) => (String(req.form.page) !== '1' ? envOf([]) : envOf([SHELL].concat(REAL))))
  let ok3 = false
  for (let s = 1; s <= 12 && !ok3; s++) {
    const r = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: s }, h3.ctx)
    if (r.ok && r.data.pick.page === 1) ok3 = true
  }
  ok('A13 随机页返回 0 条时回落到第 1 页', ok3, JSON.stringify(h3.calls.map(c => c.form.page)))

  // A14：上游 0 条 ⇒ 如实失败
  const r4 = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 1 }, ctxOf(() => envOf([])).ctx)
  ok('A14 上游 0 条时如实失败（不编菜谱）',
    r4.ok === false && /0 条/.test(String(r4.error.message)) && !(r4.data || {}).dish, JSON.stringify(r4.error))

  // A15：全是分类词空壳 ⇒ 失败，绝不把「家常菜」当菜名发出去
  const r5 = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 1 }, ctxOf(() => envOf([SHELL])).ctx)
  ok('A15 只有分类词空壳时失败，不回「家常菜 + 上游未提供」',
    r5.ok === false && String(r5.error.message).indexOf('家常菜') >= 0, JSON.stringify(r5.error))

  // A16：候选有原料但全无步骤且详情也取不到 ⇒ 失败（不拿空壳充数）
  const r6 = await P.run({ dish: '家常菜', mode: 'random', compact: true, seed: 1 },
    ctxOf((req) => (req.path === '/1164-1' ? envOf([]) : envOf([{ id: 'x1', cpName: '凉拌黄瓜', yl: [], steps: [] }]))).ctx)
  ok('A16 空壳候选 + 详情取不到时失败', r6.ok === false, JSON.stringify(r6.error))

  // A17：上游错误码如实透出
  const r7 = await P.run({ dish: '家常菜', mode: 'random', seed: 1 },
    ctxOf(() => ({ ok: true, data: { showapi_res_code: -7, showapi_res_error: '调用量已用完' } })).ctx)
  ok('A17 上游额度错误如实透出（-7）', r7.ok === false && String(r7.error.message).indexOf('-7') >= 0, JSON.stringify(r7.error))

  // A18：没有 HTTP 通道 ⇒ 拒绝，不假装成功
  const r8 = await P.runRandom({ dish: '家常菜', mode: 'random' }, {})
  ok('A18 无受控 HTTP 通道时拒绝', r8.ok === false && /HTTP/.test(String(r8.error.code)), JSON.stringify(r8.error))

  // A19：口令入口「菜谱随机 家常菜」也走随机模式
  ok('A19 QQ 口令「菜谱随机 家常菜」分派到随机模式', P.modeOf({ text: '菜谱随机 家常菜' }).mode === 'random')
  ok('A20 随机口令的分类词解析', P.randomCategoryOf({ text: '菜谱随机 川菜' }) === '川菜',
    P.randomCategoryOf({ text: '菜谱随机 川菜' }))
  ok('A21 普通菜名仍走原检索模式（不被随机劫持）', P.modeOf({ text: '红烧肉' }).mode === 'dish')

  section('B. 早报接线（真跑 daily.buildModules）')
  const sa = require(path.join(SRV, 'showapiDaily.js'))
  const daily = require(path.join(SRV, 'daily.js'))
  const recipeMeta = sa.BY_KEY['sa_recipeOnline'] || {}
  ok('B1 菜谱模块声明随机 + 紧凑入参',
    recipeMeta.extra && recipeMeta.extra.mode === 'random' && recipeMeta.extra.compact === true &&
    recipeMeta.extra.category === '家常菜', JSON.stringify(recipeMeta.extra))
  const seenReq = []
  const built = await daily.buildModules({
    modules: ['sa_recipeOnline'],
    pluginQuery: async (req) => {
      seenReq.push(req)
      const r = await P.run(Object.assign({}, req.extra, { [req.param]: req.query }), ctxOf(() => envOf([SHELL].concat(REAL))).ctx)
      return r.ok ? { ok: true, result: r.data } : { ok: false, error: r.error.message }
    }
  })
  ok('B2 daily 把 extra 透传给插件查询', seenReq.length === 1 && seenReq[0].extra && seenReq[0].extra.mode === 'random',
    JSON.stringify(seenReq[0] && seenReq[0].extra))
  const row = (built._showapi || [])[0] || {}
  const firstLine = String(row.text || '').split('\n')[0]
  ok('B3 早报正文首行是具体菜名（不是「**家常菜**」空壳）',
    !!row.text && firstLine !== '**家常菜**' && REAL.some(x => firstLine === '**' + x.cpName + '**'), String(firstLine))
  ok('B4 早报正文带食材与步骤', row.text.indexOf('**食材**') >= 0 && row.text.indexOf('**步骤**') >= 0, String(row.text))
  const sec = daily.toSections(built).filter(s => s.label.indexOf('菜谱') >= 0)[0] || { lines: [] }
  ok('B5 早报渲染不丢菜名（≤8 行切片后仍在）', sec.lines.length > 0 && sec.lines.length <= 8 &&
    REAL.some(x => String(sec.lines[0]).indexOf(x.cpName) >= 0), JSON.stringify(sec.lines))
  const bad = await daily.buildModules({ modules: ['sa_recipeOnline'], pluginQuery: async () => ({ ok: false, error: 'NO_KEY：未配置 AppKey' }) })
  ok('B6 失败如实写失败行，不拿本地菜谱顶替',
    String(((bad._showapi || [])[0] || {}).error).indexOf('NO_KEY') >= 0 && !((bad._showapi || [])[0] || {}).text)

  section('C. 接线约束（源码）')
  const taskSrc = read('server/src/actions/tasks.js')
  const dailySrc = read('server/src/daily.js')
  ok('C1 tasks 把 extra 合并进插件 input', /Object\.assign\(extra,\s*\{\s*\[String\(req\.param/.test(taskSrc))
  ok('C2 daily 调用时带 extra: m.extra', /moduleKey:\s*k,\s*extra:\s*m\.extra/.test(dailySrc))
  ok('C3 插件不自行联网（仍走 requestJson 通道）', /requestJson/.test(fs.readFileSync(PLUGIN, 'utf8')) &&
    !/https?:\/\/route\.showapi\.com/.test(fs.readFileSync(PLUGIN, 'utf8')))

  section('D. 变异翻红')
  const muts = [
    ['D1 去掉「菜名=分类词」过滤 ⇒ A15 翻红', fs.readFileSync(PLUGIN, 'utf8')
      .replace("const named = list.filter(x => x && x.cpName && keyOf(x.cpName) !== keyOf(category))",
        "const named = list.filter(x => x && x.cpName)")],
    ['D2 去掉按 id 补详情 ⇒ A11 翻红', fs.readFileSync(PLUGIN, 'utf8')
      .replace('const d = await detailById(c, String(cur.id))', 'const d = null')],
    ['D3 紧凑正文改成完整版 ⇒ A4 行数翻红', fs.readFileSync(PLUGIN, 'utf8')
      .replace('result.replyText = replyTextCompact(result)', 'result.replyText = replyTextOf(result)')],
    ['D4 候选顺序固定（不随机）⇒ A10 翻红', fs.readFileSync(PLUGIN, 'utf8')
      .replace('const order = shuffleFrom(cands, Math.floor(rnd() * cands.length)).slice(0, RANDOM_MAX_TRIES)',
        'const order = cands.slice(0, RANDOM_MAX_TRIES)')]
  ]
  for (const [name, src] of muts) {
    const MP = loadPlugin(src)
    const r = await MP.run({ dish: '家常菜', mode: 'random', compact: true, seed: 7 }, ctxOf(() => envOf([SHELL].concat(REAL))).ctx)
    let caught = false
    if (name.indexOf('A15') >= 0) {
      const r5m = await MP.run({ dish: '家常菜', mode: 'random', compact: true, seed: 1 }, ctxOf(() => envOf([SHELL])).ctx)
      caught = r5m.ok === true && String(r5m.data.dish) === '家常菜'
    } else if (name.indexOf('A11') >= 0) {
      const hm = ctxOf((req) => (req.path === '/1164-1' ? envOf([{ id: 't1', cpName: '糖醋里脊', yl: [{ ylName: '里脊肉', ylUnit: '300g' }], steps: [{ orderNum: 1, content: '里脊切条腌制' }] }]) : envOf([{ id: 't1', cpName: '糖醋里脊', yl: [{ ylName: '里脊肉', ylUnit: '300g' }], steps: [] }])))
      const rm = await MP.run({ dish: '家常菜', mode: 'random', compact: true, seed: 3 }, hm.ctx)
      caught = !hm.calls.some(c => c.path === '/1164-1') && !(rm.ok && (rm.data.steps || []).length)
    } else if (name.indexOf('A4') >= 0) {
      caught = r.ok === true && String(r.data.replyText).split('\n').length > 8
    } else if (name.indexOf('A10') >= 0) {
      const seenM = {}
      for (let s = 1; s <= 24; s++) {
        const rm = await MP.run({ dish: '家常菜', mode: 'random', compact: true, seed: s }, ctxOf(() => envOf([SHELL].concat(REAL))).ctx)
        if (rm.ok) seenM[rm.data.dish] = 1
      }
      caught = Object.keys(seenM).length < 2
    } else {
      caught = r.ok === false || !(r.data.steps || []).length
    }
    ok(name, caught)
  }
  const saMut = fs.readFileSync(path.join(SRV, 'showapiDaily.js'), 'utf8')
    .replace("extra: { mode: 'random', compact: true, category: '家常菜' }", '')
  ok('D5 模块不声明随机入参 ⇒ B1 翻红', !/extra:\s*\{\s*mode:\s*'random'/.test(saMut))

  console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
