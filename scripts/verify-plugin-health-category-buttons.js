#!/usr/bin/env node
'use strict'
// 守卫：健康知识「12 个类目直接做成可点菜单按钮」（2026-11-16）
//
// 需求（主人原话）：按类目 ID 配置多个菜单按钮，点某个按钮就直接回该类目的健康知识，
// 并明确「类目 id ↔ 按钮」映射、内容来源与展示格式。
//
// 本守卫锁死这几条铁律：
//   1. 按钮文字 = 上游 /90-86 真实类目名，逐字不改写、不加编号不加 emoji；
//   2. 按钮 data = 「健康栏目 <类目 id>」——与手打口令逐字一致，点击等价于手打，
//      **不允许**另造第二套分派逻辑（不新增 mode、不改 parseIntent 的 tid 正则）；
//   3. 类目 id 一律来自上游返回，源码里不许内置类目名 / 类目 id 对照表；
//   4. 12 个类目排 4 行 × 3 钮（QQ 上限 5 行 × 3 钮，留出分页导航空间）；
//   5. 点击后只发 /90-87 的 tid + page，不发 key（不多烧额度）；
//   6. 内容 100% 来自上游 contentlist，0 条即 fail-closed，绝不补占位条目；
//   7. 类目结果页带「🔙 返回健康分类」闭环，关键词检索结果不带这颗钮；
//   8. 正文不落接口编号 / 英文字段 / 反引号代码 / 24 位条目 id。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-health-category-buttons.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ENTRY_FILE = path.join(ROOT, 'server/plugins/health-showapi/index.js')
const MANIFEST_FILE = path.join(ROOT, 'server/plugins/health-showapi/manifest.json')
const SRC = fs.readFileSync(ENTRY_FILE, 'utf8').replace(/\r\n/g, '\n')
const ENTRY = require(ENTRY_FILE)
const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'))

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function loadVariant(code) {
  const mod = { exports: {} }
  const req = id => { if (id === 'fs') return fs; if (id === 'path') return path; return require(id) }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code)
  fn(req, mod, mod.exports, ENTRY_FILE, path.dirname(ENTRY_FILE))
  return mod.exports
}

// /90-86 真实返回的 12 个类目（2026-11-15 探测逐字记录，顺序即上游顺序）。
const CATS = [
  { id: 103, name: '综合资讯' }, { id: 101, name: '疾病科普' }, { id: 104, name: '关注' },
  { id: 105, name: '饮食' }, { id: 106, name: '医美' }, { id: 107, name: '基因' },
  { id: 100, name: '养生保健' }, { id: 108, name: '心理' }, { id: 109, name: '健身' },
  { id: 110, name: '疾病' }, { id: 111, name: '家居' }, { id: 112, name: '慢病预防' }
]
// /90-87 真实条目片段（标题 / 来源 / 时间逐字取自上游探测结果）。
const ARTICLES = [
  { id: '6a1439d6794af016658e1d66', title: '专家澄清蔬果替代误区：蔬菜水果不能相互代替', tname: '综合资讯', media_name: '中国网财经', tid: '103', ctime: '2026-05-25 19:48:56', intro: '蔬菜和水果不能相互代替', url: 'https://www.sohu.com/a/1027472090_436021' },
  { id: '6a1439c4794af016658e1bbd', title: '肝硬化身上出现这3个信号，腹水要来了吗？', tname: '综合资讯', media_name: '大众生活说', tid: '103', ctime: '2026-05-25 19:59:11', intro: '医肝病医院是经批准成立的省级重点肝病专科医院', url: 'https://www.sohu.com/a/1027473399_122731193' }
]

function envOf(body) {
  return {
    showapi_res_code: 0, showapi_res_error: '', showapi_res_id: '6af93dacfb638c13ebb404a4', showapi_fee_num: 1,
    showapi_res_body: body
  }
}
function catsBody(list) { return { ret_code: '0', remark: '查询成功！', list } }
function searchBody(articles, opts) {
  const o = opts || {}
  return {
    ret_code: '0', remark: '查询成功！',
    pagebean: {
      // allNum / allPages 是上游固定假值，类目浏览不采信（这里只用于证明不展示成命中数）。
      allNum: 1000, allPages: o.allPages == null ? 1 : o.allPages, currentPage: o.page || 1, maxResult: 20,
      contentlist: articles
    }
  }
}
// 一个按 path 分派的上下游桩：分类页返回真实 12 类目，检索页按请求的 tid 回真实条目。
function makeCtx(opts) {
  const o = opts || {}
  const calls = []
  return {
    calls,
    log: () => {},
    requestJson: async spec => {
      calls.push({ path: spec.path, form: spec.form || {} })
      if (spec.path === '/90-86') return { ok: true, data: envOf(catsBody(o.cats || CATS)), statusCode: 200, bytes: 100, ms: 10 }
      const arts = (o.articles || ARTICLES).map(a => Object.assign({}, a, { tid: String((spec.form || {}).tid || a.tid) }))
      return { ok: true, data: envOf(searchBody(arts, { allPages: o.allPages, page: Number((spec.form || {}).page) || 1 })), statusCode: 200, bytes: 100, ms: 10 }
    }
  }
}
const flat = kb => (Array.isArray(kb) ? kb : []).reduce((a, r) => a.concat(Array.isArray(r) ? r : []), [])
const DIRTY = ['90-86', '90-87', '90-88', 'appKey', 'showapi', 'key=', 'tid=', 'page=', 'route.showapi.com',
  '（上游未分类）', '已省略', '原文较长']
function dirtyHits(text) {
  const s = String(text || '')
  const hits = DIRTY.filter(k => s.indexOf(k) >= 0)
  if (/`[^`]*`/.test(s)) hits.push('反引号代码')
  if (/[0-9a-f]{20,}/i.test(s)) hits.push('24位条目编号')
  return hits
}

;(async () => {
  /* ═══════════ A. 源码契约 ═══════════ */
  section('A. 源码契约：映射规则 / 不内置对照表 / 不另造分派')
  ok('A1 按钮 data 逐字拼「健康栏目 <类目 id>」（点击等价于手打，唯一真源）',
    SRC.indexOf("data: '健康栏目 ' + c.id") >= 0)
  ok('A2 排布每行 3 钮且最多 5 行（QQ 键盘上限内，留出分页导航）',
    SRC.indexOf('i += 3') >= 0 && SRC.indexOf('return rows.slice(0, 5)') >= 0)
  ok('A3 按钮只用上游 name 原样当 label（不改写、不加编号 / emoji）',
    SRC.indexOf("label: String(c.name).trim()") >= 0)
  ok('A4 分类页真的把按钮挂到结果上（keyboard: categoriesKeyboard(items)）',
    SRC.indexOf('keyboard: categoriesKeyboard(items)') >= 0)
  ok('A5 分类页正文提示改成「点下方按钮直接查看该类目下的健康知识」',
    SRC.indexOf('点下方按钮直接查看该类目下的健康知识') >= 0)
  ok('A6 返回钮 data 常量为「健康分类」，且只在有 categoryId 时才给',
    SRC.indexOf("const CMD_CATEGORIES = '健康分类'") >= 0 &&
    /function categoryBrowseKeyboard\(categoryId\) \{\s*\n\s*if \(!categoryId\) return null/.test(SRC))
  ok('A7 类目检索结果页挂返回钮（keyboard: categoryBrowseKeyboard(meta.categoryId)）',
    SRC.indexOf('keyboard: categoryBrowseKeyboard(meta.categoryId)') >= 0)
  ok('A8 不另造分派：仍是「健康栏目 <id>」→ search 模式 + categoryId（tid 正则逐字不变）',
    SRC.indexOf('/(?:健康栏目|健康类目|按类目)\\s*(\\d+)/') >= 0 &&
    SRC.indexOf("return { mode: 'search', articleId: '', keyword: '', categoryId: tidMatch[1]") >= 0)
  // 「疾病 / 健身 / 心理」这类词本身就是 HEALTH_WORDS 的通用健康词，不能当「内置对照表」判据；
  // 只挑上游独有、不该出现在插件源码里的类目名，并要求源码里没有任何 id→名字 的配对字面量。
  const UNIQUE_NAMES = ['综合资讯', '疾病科普', '慢病预防', '养生保健', '医美', '基因', '家居']
  const noNameTable = src => UNIQUE_NAMES.every(n => src.indexOf("'" + n + "'") < 0 && src.indexOf('"' + n + '"') < 0)
  const noIdPairs = src => !/['"]?(?:10[0-9]|11[0-2])['"]?\s*:\s*['"][\u4e00-\u9fa5]{2,}['"]/.test(src) &&
    !/\[\s*['"](?:10[0-9]|11[0-2])['"]\s*,\s*['"][\u4e00-\u9fa5]{2,}['"]\s*\]/.test(src)
  ok('A9 源码不内置类目名 / 类目 id 对照表（上游独有类目名与 id→名 配对字面量一个都不许有）',
    noNameTable(SRC) && noIdPairs(SRC))
  ok('A10 类目名还原只用上游真值缓存（rememberCategories / CATEGORY_NAMES），失效时回退「类目 <id>」',
    SRC.indexOf('const CATEGORY_NAMES = new Map()') >= 0 &&
    SRC.indexOf('rememberCategories(items)') >= 0 &&
    SRC.indexOf("'类目 ' + pm.categoryId") >= 0)
  ok('A11 manifest 版本 / 能力 / 映射说明都已登记',
    MANIFEST.version === '1.3.0' &&
    MANIFEST.capabilities.indexOf('category-menu-buttons') >= 0 &&
    String(MANIFEST.config.categoryButtons || '').indexOf('健康栏目 <类目 id>') >= 0 &&
    String(MANIFEST.config.categoryResult || '').indexOf('返回健康分类') >= 0)

  /* ═══════════ B. 真跑（假上游桩，真实插件代码） ═══════════ */
  section('B. 真跑：12 个类目 → 12 颗按钮 → 点按钮真带 tid')
  const c1 = makeCtx()
  const r1 = await ENTRY.run({ text: '健康分类' }, c1)
  const kb1 = r1.ok ? r1.data.keyboard : null
  const btns1 = flat(kb1)
  ok('B1 分类页走 /90-86 单次真查，模式与总数如实', r1.ok === true &&
    r1.data.mode === 'categories' && r1.data.total === 12 && c1.calls.length === 1 && c1.calls[0].path === '/90-86',
    r1.ok ? r1.data.mode : r1.error)
  ok('B2 12 个类目 → 4 行 12 钮（每行 ≤3，总行数 ≤5）',
    Array.isArray(kb1) && kb1.length === 4 && btns1.length === 12 && kb1.every(r => r.length > 0 && r.length <= 3),
    Array.isArray(kb1) ? kb1.map(r => r.length) : kb1)
  ok('B3 按钮文字按上游顺序逐字 = 类目名（不排序、不改写）',
    btns1.map(b => b.label).join(',') === CATS.map(c => c.name).join(','),
    btns1.map(b => b.label))
  ok('B4 按钮 data 与类目 id 一一对应（健康栏目 <id>）',
    btns1.every((b, i) => b.data === '健康栏目 ' + CATS[i].id),
    btns1.map(b => b.data))
  ok('B5 12 颗按钮的 data 全被插件认领（点得动，不会被别的插件抢走）',
    btns1.every(b => ENTRY.claim(b.data) === true))

  let clickOk = 0, idOk = 0, keyLeak = 0, realTitle = 0, backOk = 0
  const clickDetail = []
  for (const b of btns1) {
    const c = makeCtx()
    const r = await ENTRY.run({ text: b.data }, c)
    const call = c.calls[0] || { path: '', form: {} }
    const expectId = String(b.data).replace('健康栏目 ', '')
    if (call.path === '/90-87') clickOk++
    if (String(call.form.tid) === expectId) idOk++
    if (call.form.key !== undefined) keyLeak++
    if (r.ok && r.data.items.length === 2 && r.data.items[0].title === ARTICLES[0].title) realTitle++
    if (r.ok && flat(r.data.keyboard).some(x => x.data === '健康分类')) backOk++
    clickDetail.push({ data: b.data, path: call.path, tid: call.form.tid, key: call.form.key })
  }
  ok('B6 点任一按钮都只发 /90-87（不换接口、不额外调用）', clickOk === 12, clickDetail.slice(0, 3))
  ok('B7 点任一按钮都把该类目 id 真带进 tid（12/12 对齐）', idOk === 12, clickDetail.slice(0, 3))
  ok('B8 类目浏览不发 key（不把类目名当关键词，不多烧额度）', keyLeak === 0)
  ok('B9 返回条目 100% 是上游真实内容（标题逐字一致，12/12）', realTitle === 12)
  ok('B10 类目结果页 12/12 都带「返回健康分类」闭环钮', backOk === 12)

  const c2 = makeCtx()
  const r2 = await ENTRY.run({ text: '健康栏目 105' }, c2)
  ok('B11 类目页标题用上游真名（「饮食」），不是冷冰冰的「类目 105」',
    r2.ok === true && r2.data.replyText.split('\n')[0].indexOf('「饮食」类目的健康知识') >= 0,
    r2.ok ? r2.data.replyText.split('\n')[0] : r2.error)
  ok('B12 类目页首条 = 上游 title + 分类 ｜ 时间 ｜ 来源（逐字展示格式）',
    r2.ok === true && r2.data.replyText.indexOf(ARTICLES[0].title) >= 0 &&
    r2.data.replyText.indexOf('综合资讯 ｜ 2026-05-25 19:48:56 ｜ 中国网财经') >= 0)
  ok('B13 类目页每条给「详情：健康详情 <id>」入口，正文可继续下钻',
    r2.ok === true && r2.data.replyText.indexOf('详情：健康详情 ' + ARTICLES[0].id) >= 0)
  // 「详情：健康详情 <24 位 id>」是下钻入口、属必需信息，先归一化再查其它脏字段。
  const cleanForCheck = s => String(s || '').replace(/健康详情 [0-9a-f]{20,}/gi, '健康详情 <id>')
  ok('B14 类目页正文净化：无接口编号 / 英文字段 / 反引号 / 裸 24 位 id',
    r2.ok === true && dirtyHits(cleanForCheck(r2.data.replyText)).length === 0,
    r2.ok && dirtyHits(cleanForCheck(r2.data.replyText)))
  ok('B15 返回钮 data = 健康分类，且该口令被认领、点回分类页仍 12 钮（闭环不死链）',
    r2.ok === true && flat(r2.data.keyboard).length === 1 &&
    ENTRY.claim('健康分类') === true)
  const c3 = makeCtx()
  const r3 = await ENTRY.run({ text: '健康分类' }, c3)
  ok('B16 点返回钮 → 再次真查 /90-86 且仍是 4 行 12 钮', r3.ok === true &&
    c3.calls[0].path === '/90-86' && flat(r3.data.keyboard).length === 12)

  const c4 = makeCtx()
  const r4 = await ENTRY.run({ text: '健康 感冒' }, c4)
  ok('B17 关键词检索结果不带「返回健康分类」（只有类目浏览才给）',
    r4.ok === true && !r4.data.keyboard && c4.calls[0].form.key === '感冒')

  const c5 = makeCtx({ allPages: 3 })
  const r5 = await ENTRY.run({ text: '健康栏目 105 第2页' }, c5)
  ok('B18 类目翻页口令逐字可用：page=2 + tid=105，提示的下一句口令可直接再打',
    r5.ok === true && String(c5.calls[0].form.page) === '2' && String(c5.calls[0].form.tid) === '105' &&
    /健康栏目 105 第3页/.test(r5.data.replyText) &&
    ENTRY.claim('健康栏目 105 第3页') === true,
    { form: c5.calls[0].form, tail: r5.ok && r5.data.replyText.split('\n').filter(l => /页/.test(l)) })

  const c6 = makeCtx({ articles: [] })
  const r6 = await ENTRY.run({ text: '健康栏目 105' }, c6)
  ok('B19 该类目上游 0 条 → fail-closed（不补占位条目、不换关键词顶替）',
    r6.ok === false && r6.error && r6.error.code === 'HEALTH_NOT_FOUND' && c6.calls.length === 1, r6.error)

  const c7 = makeCtx({ cats: [{ id: 103, name: '综合资讯' }, { id: 104, name: '' }, { id: '', name: '关注' }, { id: 105, name: '饮食' }] })
  const r7 = await ENTRY.run({ text: '健康分类' }, c7)
  ok('B20 上游缺 name / 缺 id 的类目被剔除，只给能点的真类目',
    r7.ok === true && flat(r7.data.keyboard).length === 2, r7.ok && flat(r7.data.keyboard).map(b => b.label))

  const many = []
  for (let i = 0; i < 18; i++) many.push({ id: 200 + i, name: 'C' + i })
  const c8 = makeCtx({ cats: many })
  const r8 = await ENTRY.run({ text: '健康分类' }, c8)
  ok('B21 类目超过 15 个时按 5 行上限截断（不越 QQ 键盘 5 行硬限）',
    r8.ok === true && r8.data.keyboard.length === 5 && flat(r8.data.keyboard).length === 15,
    r8.ok && r8.data.keyboard.length)

  // 真正下发给 QQ 的是 keyboard.toOfficial() 转出来的官方结构，必须过一次平台校验。
  const KB = require(path.join(ROOT, 'server/src/keyboard'))
  const off1 = KB.toOfficial(kb1)
  const v1 = KB.validate(off1)
  const off2 = KB.toOfficial(r2.data.keyboard)
  const v2b = KB.validate(off2)
  ok('B22 12 钮键盘转 QQ 官方结构后过平台校验（5 行 × 3 钮上限内）',
    v1 && v1.ok === true && v1.rows === 4 && v1.buttons === 12, v1)
  ok('B23 类目页返回钮转官方结构后也过校验（1 行 1 钮）',
    v2b && v2b.ok === true && v2b.rows === 1 && v2b.buttons === 1, v2b)
  ok('B24 按钮 label / data 都被 QQ 官方结构原样保留（点击口令不丢字）',
    off1.content.rows[0].buttons[0].render_data.label === CATS[0].name &&
    String(off1.content.rows[0].buttons[0].action.data).indexOf('健康栏目 103') >= 0,
    off1.content.rows[0].buttons[0])

  /* ═══════════ C. 变异：改坏一处必须翻红 ═══════════ */
  section('C. 变异测试（每项都必须翻红）')
  {
    // M1 data 用类目名当参数（而不是类目 id）⇒ 点击后拿不到 tid
    const v1 = loadVariant(replaceOnce(SRC, "data: '健康栏目 ' + c.id", "data: '健康栏目 ' + c.name", 'M1 data 传类目名'))
    const c = makeCtx()
    const r = await v1.run({ text: '健康分类' }, c)
    const bs = flat(r.data.keyboard)
    ok('M1 按钮 data 改成「健康栏目 饮食」（传名字不传 id）→ 点击不带 tid，翻红',
      bs.length === 12 && bs.every(b => b.data.indexOf('健康栏目 ') === 0 && !/^健康栏目 \d+$/.test(b.data)),
      bs.slice(0, 2).map(b => b.data)); m++

    // M2 分类页不再挂键盘
    const v2 = loadVariant(replaceOnce(SRC, '    keyboard: categoriesKeyboard(items),\n', '', 'M2 去掉按钮键盘'))
    const r2b = await v2.run({ text: '健康分类' }, makeCtx())
    ok('M2 分类页不挂按钮（退化成纯文字列表）→ 翻红',
      r2b.ok === true && !r2b.data.keyboard); m++

    // M3 步进改成 4 但切片仍取 3 ⇒ 按钮被吞、12 颗掉到 9 颗
    const v3 = loadVariant(replaceOnce(SRC, 'for (let i = 0; i < btns.length; i += 3)', 'for (let i = 0; i < btns.length; i += 4)', 'M3 步进改 4'))
    const r3b = await v3.run({ text: '健康分类' }, makeCtx())
    const kb3 = r3b.data.keyboard || []
    ok('M3 每行步进改成 4（按钮被吞、12 颗变 9 颗）→ 翻红',
      flat(kb3).length !== 12, { rows: kb3.length, btns: flat(kb3).length }); m++

    // M4 类目结果页不再挂返回钮 ⇒ 回不到分类页
    const v4 = loadVariant(replaceOnce(SRC, '    keyboard: categoryBrowseKeyboard(meta.categoryId),\n', '', 'M4 去掉返回钮'))
    const r4b = await v4.run({ text: '健康栏目 105' }, makeCtx())
    ok('M4 类目结果页丢掉「返回健康分类」→ 闭环断裂，翻红',
      r4b.ok === true && flat(r4b.data.keyboard).length === 0); m++

    // M5 关键词检索也挂返回钮 ⇒ 按钮来源混淆
    const v5 = loadVariant(replaceOnce(SRC, 'keyboard: categoryBrowseKeyboard(meta.categoryId),', 'keyboard: categoryBrowseKeyboard(meta.categoryId || "103"),', 'M5 关键词也挂返回钮'))
    const r5b = await v5.run({ text: '健康 感冒' }, makeCtx())
    ok('M5 关键词检索也挂「返回健康分类」→ 翻红',
      r5b.ok === true && flat(r5b.data.keyboard).length === 1); m++

    // M6 把上游类目名写死进源码 ⇒ A9 的「不内置对照表」判据必须翻红
    const mutatedSrc = replaceOnce(SRC, 'const CATEGORY_NAMES = new Map()',
      "const CATEGORY_NAMES = new Map([['105', '饮食'], ['103', '综合资讯']])", 'M6 内置对照表')
    ok('M6 源码内置类目名对照表 → A9 判据翻红',
      !(noNameTable(mutatedSrc) && noIdPairs(mutatedSrc))); m++
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / ' + m + ' 组变异 ===')
  if (fail) { console.log('失败项：' + bad.join('；')); process.exit(1) }
  console.log('✅ 健康知识 12 类目按钮守卫全部通过')
  process.exit(0)
})().catch(e => { console.error('FATAL', e); process.exit(1) })
