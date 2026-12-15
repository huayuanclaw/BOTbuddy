#!/usr/bin/env node
/**
 * 统一内容维护守卫（2026-11-07 · P9）
 * ------------------------------------------------------------------
 * 钉住主人这次的要求不是「多了个页面」，而是「内容不必再靠 WorkBuddy 改源码」：
 *   ① 页面覆盖 我的花园 / 花园游戏 / 同城助手，含「爱花卉」「同城内容」两组；
 *   ② 9 个内容项能在 BOTbuddy 内编辑、保存、恢复默认、预览；
 *   ③ 保存后 QQ 回复真的变了（用 localRuntime.renderReply 真跑验证文本）；
 *   ④ 不持久化时如实标注，不拿示意文案冒充预览，commandDefs 一字不改。
 *
 * 守卫自身铁律：
 *   · 先断言提取数 > 0；vm 真跑模块，不靠正则猜行为；
 *   · 变异测试每组必须翻红（把源码改坏后对应判据变假 / 真跑结果变化）；
 *   · 否定断言只用在无注释歧义的短字符串上，不做「整文件找注释」的假绿。
 *
 * 运行：node scripts/verify-content-maintain.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function section(t) { console.log('\n-- ' + t) }

const FILES = {
  store: 'server/src/contentStore.js',
  runtime: 'server/src/localRuntime.js',
  gateway: 'server/src/qqGateway.js',
  plant: 'server/src/gardenPlant.js',
  action: 'server/src/actions/content.js',
  index: 'server/src/actions/index.js',
  defs: 'server/src/data/commandDefs.js',
  page: 'desktop/src/pages/content/Content.page.tsx',
  main: 'desktop/src/main.tsx',
  slices: 'desktop/src/lib/slices.ts',
  css: 'desktop/src/global.css'
}
const S = {}
for (const k of Object.keys(FILES)) S[k] = read(P(FILES[k]))

// ── vm 真跑：注入真 localRuntime / 真 _common，避免「守卫里的桩」自证 ──
const rt = require(P('server/src/localRuntime'))
const common = require(P('server/src/actions/_common'))
function runVm(code, filename, id) {
  const sandbox = {
    module: { exports: {} }, exports: {},
    require: function (name) {
      if (name === './localRuntime') return rt
      if (name === './_common') return common
      // 内建模块（fs / path）不能按相对路径解析，否则变异版 localRuntime 加载即炸。
      if (name.charAt(0) !== '.') {
        try { return require(name) } catch (e) { /* 落到相对解析 */ }
      }
      return require(path.resolve(path.dirname(P(filename)), name))
    },
    console: console, Date: Date, Math: Math, JSON: JSON,
    Object: Object, Array: Array, String: String, Number: Number,
    Boolean: Boolean, Promise: Promise, Map: Map, Set: Set, Error: Error,
    RegExp: RegExp, setTimeout: setTimeout, clearTimeout: clearTimeout,
    Buffer: Buffer, process: process,
    // vm 不注入 CommonJS 包装变量，localRuntime 顶层要用 __dirname 定位内容池。
    __dirname: path.dirname(P(filename)), __filename: P(filename)
  }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(code, sandbox, { filename: filename })
  return sandbox.module.exports
}
const store = runVm(S.store, FILES.store, 'store')
const actionMod = runVm(S.action, FILES.action, 'action')

// ── 假 DB：真支持 find/findOne/insertOne/updateOne，可注入故障 ──
function makeDb() {
  const rows = new Map()
  let seq = 0
  let broken = false
  function match(r, q) {
    for (const k of Object.keys(q || {})) if (String(r[k]) !== String(q[k])) return false
    return true
  }
  const col = {
    find(q) {
      if (broken) return Promise.reject(new Error('DB_DOWN'))
      return { toArray: async () => Array.from(rows.values()).filter(r => match(r, q)) }
    },
    findOne(q) {
      if (broken) return Promise.reject(new Error('DB_DOWN'))
      return Promise.resolve(Array.from(rows.values()).find(r => match(r, q)) || null)
    },
    insertOne(doc) {
      if (broken) return Promise.reject(new Error('DB_DOWN'))
      const d = Object.assign({}, doc)
      if (!d._id) d._id = 'row_' + (++seq)
      rows.set(d._id, d)
      return Promise.resolve({ insertedId: d._id })
    },
    updateOne(q, patch) {
      if (broken) return Promise.reject(new Error('DB_DOWN'))
      const r = Array.from(rows.values()).find(x => match(x, q))
      if (r && patch && patch.$set) Object.assign(r, patch.$set)
      return Promise.resolve({ modifiedCount: r ? 1 : 0 })
    },
    deleteOne(q) {
      if (broken) return Promise.reject(new Error('DB_DOWN'))
      const r = Array.from(rows.values()).find(x => match(x, q))
      if (r) rows.delete(r._id)
      return Promise.resolve({ deletedCount: r ? 1 : 0 })
    }
  }
  return {
    collection: () => col,
    _rows: rows,
    breakDb: () => { broken = true },
    heal: () => { broken = false }
  }
}
const BOT = '1903408001'
const OTHER = '1903408002'
const ctxA = { uid: 'u_a', botAppId: BOT }
const ctxB = { uid: 'u_b', botAppId: BOT }
const ctxOther = { uid: 'u_c', botAppId: OTHER }

const CUSTOM = {
  flower_wiki: JSON.stringify([{ name: '雪绒花', meaning: '珍贵的回忆', water: '少浇水', care: '避雨', tip: '高山植物' }]),
  care_tips: '自定义养护贴士甲\n自定义养护贴士乙',
  care_guides: JSON.stringify({ 浇水: { content: '自定义浇水正文', notes: '自定义注意事项', related: ['相关知识一', '相关知识二'] } }),
  garden_notice: '本周末花园开放日',
  seed_catalog: JSON.stringify([{ name: '星空兰', icon: 'X', price: 99, levelRequired: 3, minutes: 45 }]),
  game_notice: '新赛季开始啦',
  city_climate: JSON.stringify({ 上海: { base: 5, amp: 1, hum: 33, wind: '北风' } }),
  city_notice: '祝桥本地便民热线 12345',
  city_feeds: '社区花市周六开市\n旧书交换周日起'
}

/** 用 localRuntime 真渲染链生成 QQ 实际回复文本。 */
async function replyText(matched, arg, ov, source) {
  const r = await rt.renderReply(makeDb(), '{tip_of_day}', {
    botAppId: BOT, openid: 'tester', groupOpenid: '', nick: '花友', msgId: 'm1',
    matched: matched, arg: arg, module: '', source: source || 'command_defs',
    content: ov || {}
  })
  return r.text
}

// ═══════════════════════════════════════════════════════════════
section('A. 源码契约：覆盖范围 / 三模块 / 两组 / 保存后呈现链路')
// ═══════════════════════════════════════════════════════════════
ok('A1 前置：11 个目标源码全部读到（提取数 > 0）',
  Object.keys(S).length === 11 && Object.keys(S).every(k => S[k].length > 200))

ok('A2 contentStore 集合是 bot_content，且按 bot 查询（不放 ownerUserId 进 query）',
  /const COLLECTION = 'bot_content'/.test(S.store) &&
  /function scopeQuery\(ctx\)[\s\S]{0,180}return \{ botAppId:/.test(S.store) &&
  S.store.indexOf('q.ownerUserId') < 0)

ok('A3 三模块声明逐字覆盖：我的花园 / 花园游戏 / 同城助手',
  /key: 'plant_care', label: '我的花园'/.test(S.store) &&
  /key: 'garden_game', label: '花园游戏'/.test(S.store) &&
  /key: 'community', label: '同城助手'/.test(S.store))

ok('A4 内容组「爱花卉」属于我的花园、「同城内容」属于同城助手',
  /key: 'flower_wiki', module: 'plant_care', group: '爱花卉'/.test(S.store) &&
  /key: 'city_feeds', module: 'community', group: '同城内容'/.test(S.store))

const EXPECTED_KEYS = ['flower_wiki', 'care_tips', 'care_guides', 'garden_notice',
  'seed_catalog', 'game_notice', 'city_climate', 'city_notice', 'city_feeds']
ok('A5 9 个内容项全部声明（每项带 hint / commands / preview）',
  store.ITEMS.length === 9 &&
  EXPECTED_KEYS.every(k => !!store.BY_KEY[k]) &&
  store.ITEMS.every(it => it.hint && it.commands.length > 0 && it.preview && it.preview.matched))

ok('A6 默认真值由 localRuntime 独家提供（不复制第二份内置池）',
  /require\('\.\/localRuntime'\)/.test(S.store) &&
  /rt\.MIN_FLOWERS/.test(S.store) && /rt\.MIN_CARETIPS/.test(S.store) &&
  /rt\.CARE_GUIDES/.test(S.store) && /rt\.CITY_CLIMATE/.test(S.store) &&
  /rt\.VERIFIED_SEEDS/.test(S.store))

ok('A7 严格白名单 + 结构校验：parseValue 拒绝坏值而不是静默入库',
  /if \(!item\) return \{ error: '未知内容项：'/.test(S.store) &&
  /JSON\.parse\(text\)/.test(S.store) &&
  /if \(!out\.length\) return/.test(S.store))

ok('A8 DB 故障降级内存且 persisted=false 如实标注',
  /persisted = false/.test(S.store) &&
  /MEMORY\.set\(memKey\(ctx, key\)/.test(S.store) &&
  /persisted: w\.persisted/.test(S.store))

ok('A9 预览走 localRuntime.renderReply 真渲染链，不是示意文案',
  /rt\.renderReply\(previewDb\(\), pv\.text, fakeCtx\)/.test(S.store) &&
  /note: '由本机真实回复渲染链生成/.test(S.store))

ok('A10 四个 action 齐备并注册进调度器',
  ['content/list', 'content/save', 'content/reset', 'content/preview']
    .every(a => S.action.indexOf("reg('" + a + "'") >= 0) &&
  /require\('\.\/content'\)\.regAll\(reg\)/.test(S.index))

ok('A11 保存后回传 item + preview，且预览失败如实回空',
  /item: r\.item/.test(S.action) && /preview: pv\.error \? null : pv/.test(S.action) &&
  /previewError: pv\.error/.test(S.action))

ok('A12 网关每条消息按 bot 实时读覆盖，注入 localCtx 与 renderReply',
  /contentStore\.overridesFor\(db, \{ botAppId: cred\.appId \}\)/.test(S.gateway) &&
  /content: contentOverrides\s*\n\s*\}/.test(S.gateway) &&
  /source: replySource,\s*\n\s*content: contentOverrides/.test(S.gateway))

ok('A13 localRuntime 在渲染层消费 ctx.content，不写模块级全局、不跨 bot 串',
  /const ov = \(c\.content && typeof c\.content === 'object'\) \? c\.content : null/.test(S.runtime) &&
  /dynamicContent\(c, view, d, ov\)/.test(S.runtime) &&
  /buildVars\(rc, view, d, ov\)/.test(S.runtime) &&
  /out = applyContent\(out, c, ov\)/.test(S.runtime))

ok('A14 公告 / 资讯只在 command_defs / menu_category 追加，且只认真实命令主名',
  /if \(src !== 'command_defs' && src !== 'menu_category'\) return out/.test(S.runtime) &&
  /const CITY_FEED_CMDS = \[/.test(S.runtime) &&
  S.runtime.indexOf("'同城助手'") >= 0 &&
  S.runtime.indexOf("name === '同城'") < 0)

// 预览 / 生效命令必须与真实命令库对齐：否则会出现「页面预览有内容，QQ 里发不出来」。
const DEFS = require(P(FILES.defs)).COMMAND_DEFS
const allCmdNames = new Set()
for (const d of DEFS) {
  allCmdNames.add(String(d.n || ''))
  for (const a of (d.a || [])) allCmdNames.add(String(a))
}
function cmdExists(x) { return allCmdNames.has(String(x || '').trim().split(/\s+/)[0]) }
ok('A21 前置：命令库真提取到 221 条命令（提取数 > 0）', DEFS.length === 221 && allCmdNames.size > 221)
ok('A22 9 项 preview 命令 + 生效命令全部是命令库真实主名/别名',
  store.ITEMS.every(it => cmdExists(it.preview.matched) && it.commands.every(cmdExists)))

ok('A15 种子目录覆盖同时进种子商城与选花卡片',
  /const pool = seedsOf\(ov\)/.test(S.runtime) &&
  /const seeds = \(ov && Array\.isArray\(ov\.seeds\)/.test(S.plant) &&
  /findSeed\(name, ctx && ctx\.content\)/.test(S.runtime))

ok('A16 commandDefs.js 一字不改：不含覆盖层字样，原模板/别名仍在',
  S.defs.indexOf('contentStore') < 0 && S.defs.indexOf('overridesFor') < 0 &&
  S.defs.indexOf('养护指南') >= 0 && S.defs.indexOf('花园游戏') >= 0)

ok('A17 前端 /content 路由 + 侧栏常开项（primary + locked）',
  /registerRoute\('\/content', ContentPage\)/.test(S.main) &&
  /content:\s*\{[^\n]*path: '\/content'[^\n]*tier: 'primary'[^\n]*locked: true/.test(S.slices))

ok('A18 页面三模块 Tab + 两个内容组 + 保存/恢复/预览 + 保存后效果区',
  /content\/list/.test(S.page) && /content\/save/.test(S.page) &&
  /content\/reset/.test(S.page) && /content\/preview/.test(S.page) &&
  /d\.modules \|\| \[\]\)\.map/.test(S.page) &&
  /groupNames/.test(S.page) && /保存后呈现效果/.test(S.page) &&
  /已保存并生效/.test(S.page) && /已自定义/.test(S.page))

ok('A19 页面源码无彩色 emoji 图标位，图标全走线性 Icon',
  !/[🌸🌿📢📰🌻💧🪙⭐📊🎛️📡📺🎬💬🤖💡🔀⏰🛡️📋🛠️📜🔧🧩👤⚙️📝]/.test(S.page) &&
  /<Icon name="edit"/.test(S.page) && /<Icon name="layers"/.test(S.page))

ok('A20 纸语样式 .ct-* 落地，且全部用主题变量',
  /\.page-content \.ct-card/.test(S.css) && /\.page-content \.ct-preview-text/.test(S.css) &&
  /\.page-content \.ct-editor/.test(S.css) &&
  (S.css.match(/var\(--/g) || []).length > 10)

// ═══════════════════════════════════════════════════════════════
section('B. vm 真跑 contentStore：编辑 / 保存 / 恢复 / 隔离 / 降级')
// ═══════════════════════════════════════════════════════════════
;(async function () {
  const db = makeDb()
  const l0 = await store.list(db, ctxA)
  ok('B1 list 真回 9 项 / 3 模块 / 两组（提取数 > 0）',
    l0.items.length === 9 && l0.modules.length === 3 && l0.items.length > 0)
  ok('B2 未编辑时 isCustom=false，value 等于 defaultValue',
    l0.items.every(it => !it.isCustom && it.value === it.defaultValue))
  ok('B3 groups 含「爱花卉」「花园内容」「同城内容」',
    l0.groups.plant_care.indexOf('爱花卉') >= 0 &&
    l0.groups.garden_game.indexOf('花园内容') >= 0 &&
    l0.groups.community.indexOf('同城内容') >= 0)
  ok('B4 list 如实标注保存后行为（无需重启 / 可恢复默认）',
    l0.note.indexOf('无需改源码') >= 0 && l0.note.indexOf('恢复默认') >= 0 && l0.persisted === true)

  const bad1 = await store.save(db, ctxA, 'not_a_key', 'x')
  ok('B5 未知 key 被拒（严格白名单）', !!bad1.error && bad1.error.indexOf('未知内容项') >= 0)
  const bad2 = await store.save(db, ctxA, 'care_guides', '{oops')
  ok('B6 坏 JSON 被拒，不入库', !!bad2.error && bad2.error.indexOf('JSON 格式错误') >= 0)
  const bad3 = await store.save(db, ctxA, 'flower_wiki', '[]')
  ok('B7 空数组 / 无 name 条目被拒', !!bad3.error)
  const bad4 = await store.save(db, ctxA, 'care_guides', JSON.stringify({ 浇水: { notes: '没有正文' } }))
  ok('B8 主题缺 content 被拒（不存永远渲染不出来的内容）', !!bad4.error)
  const l0b = await store.list(db, ctxA)
  ok('B9 四次坏保存零写入', l0b.items.every(it => !it.isCustom))

  const sv = await store.save(db, ctxA, 'care_tips', CUSTOM.care_tips)
  ok('B10 合法保存成功：persisted=true / isCustom=true / 有更新时间 / 编译出 tips',
    !sv.error && sv.persisted === true && sv.item.isCustom === true &&
    !!sv.item.updatedAt && Array.isArray(sv.overrides.tips) && sv.overrides.tips.length === 2)
  const l1 = await store.list(db, ctxA)
  const tipItem = l1.items.filter(x => x.key === 'care_tips')[0]
  ok('B11 回读显示新值，其余项仍是内置默认',
    tipItem.value === CUSTOM.care_tips &&
    l1.items.filter(x => x.key !== 'care_tips').every(x => !x.isCustom))

  const ov1 = await store.overridesFor(db, ctxA)
  ok('B12 overridesFor 按 bot 实时编译（tips 生效，其它键缺席）',
    Array.isArray(ov1.tips) && ov1.tips[0].indexOf('自定义养护贴士') >= 0 && !ov1.flowers)

  const ovOther = await store.overridesFor(db, ctxOther)
  ok('B13 另一个机器人读不到这台机器人的内容（按 bot 隔离）',
    Object.keys(ovOther).length === 0)
  const ovB = await store.overridesFor(db, ctxB)
  ok('B14 同 bot 的不同管理员共享同一份内容（uid 仅审计）',
    Array.isArray(ovB.tips) && ovB.tips.length === 2)

  const rs = await store.reset(db, ctxA, 'care_tips')
  ok('B15 恢复默认：isCustom=false 且覆盖消失',
    !rs.error && rs.item.isCustom === false && rs.item.value === rs.item.defaultValue)
  const ov2 = await store.overridesFor(db, ctxA)
  ok('B16 恢复后 overridesFor 不再含 tips', !ov2.tips)

  const wf = await store.save(db, ctxA, 'flower_wiki', CUSTOM.flower_wiki)
  ok('B17 花卉百科条目编译成可用对象（缺字段自动补齐中性值，不残留 undefined）',
    !wf.error && wf.overrides.flowers.length === 1 &&
    wf.overrides.flowers[0].name === '雪绒花' &&
    wf.overrides.flowers[0].meaning === '珍贵的回忆' &&
    wf.overrides.flowers[0].family === '本机维护')
  const wc = await store.save(db, ctxA, 'city_climate', CUSTOM.city_climate)
  ok('B18 城市气候编译成数值基线（不编造未填城市）',
    !wc.error && wc.overrides.climate['上海'].wind === '北风' &&
    wc.overrides.climate['上海'].base === 5 && !wc.overrides.climate['北京'])
  const wt = await store.save(db, ctxA, 'city_notice', '')
  ok('B19 空公告保存成功但不产生追加覆盖（不留空行噪声）',
    !wt.error && !wt.overrides.city_notice)

  const dbf = makeDb()
  dbf.breakDb()
  const sf = await store.save(dbf, ctxOther, 'care_tips', '降级内存里的贴士')
  const lf = await store.list(dbf, ctxOther)
  ok('B20 DB 故障时 persisted=false 如实标注，内存内容仍可编辑使用',
    !sf.error && sf.persisted === false && lf.persisted === false &&
    lf.items.filter(x => x.key === 'care_tips')[0].value.indexOf('降级内存') >= 0)
  const ovf = await store.overridesFor(dbf, ctxOther)
  ok('B21 DB 故障读覆盖不抛异常，QQ 回复链不会因此中断',
    Array.isArray(ovf.tips) && ovf.tips[0].indexOf('降级内存') >= 0)
  dbf.heal()

  // ═══════════════════════════════════════════════════════════
  section('C. 真跑 renderReply：保存后 QQ 实际收到的文本变了')
  // ═══════════════════════════════════════════════════════════
  const baseToday = await replyText('今日花事', '', {})
  const baseWeather = await replyText('天气', '', {})
  const baseShop = await replyText('种子商城', '', {})
  ok('C1 前置：无覆盖时三条基线回复都真渲染出内容（提取数 > 0）',
    baseToday.length > 60 && baseWeather.length > 60 && baseShop.length > 40)

  const allOv = {}
  for (const k of EXPECTED_KEYS) {
    const p = store.parseValue(store.BY_KEY[k], CUSTOM[k])
    if (p.ok) allOv[store.COMPILE_KEY[k]] = p.js
  }
  ok('C2 前置：9 项全部编译出覆盖字段（提取数 = 9）',
    Object.keys(allOv).length === 9)

  const t2 = await replyText('今日花事', '', allOv)
  ok('C3 爱花卉·花卉百科：今日花事推荐花换成「雪绒花」+ 自定义花语养护',
    t2.indexOf('雪绒花') >= 0 && baseToday.indexOf('雪绒花') < 0 &&
    t2.indexOf('少浇水') >= 0)

  const t3 = await replyText('天气', '', allOv)
  ok('C4 爱花卉·养护贴士 + 同城内容·气候基线：天气回复同时变贴士与风向',
    t3.indexOf('自定义养护贴士') >= 0 && baseWeather.indexOf('自定义养护贴士') < 0 &&
    t3.indexOf('北风') >= 0 && baseWeather.indexOf('北风') < 0)

  const t4 = await replyText('养护指南', '浇水', allOv)
  ok('C5 爱花卉·养护指南：整段换成自定义正文 / 注意 / 相关知识',
    t4.indexOf('自定义浇水正文') >= 0 && t4.indexOf('自定义注意事项') >= 0 &&
    t4.indexOf('相关知识一') >= 0)

  const t5 = await replyText('我的花园', '', allOv)
  ok('C6 爱花卉·我的花园公告：追加在回复末尾',
    t5.indexOf('本周末花园开放日') >= 0 && t5.indexOf('本周末花园开放日') > t5.indexOf('植物列表'))
  const t6 = await replyText('花园游戏', '', allOv)
  ok('C7 花园内容·游戏公告：追加在状态卡末尾',
    t6.indexOf('新赛季开始啦') >= 0)

  const t7 = await replyText('种子商城', '', allOv)
  ok('C8 花园内容·种子目录：商城展示新种子与价格（不再只有内置目录）',
    t7.indexOf('星空兰') >= 0 && t7.indexOf('99') >= 0 &&
    baseShop.indexOf('星空兰') < 0 && t7.indexOf('内容维护页自定义目录') >= 0)

  const t8 = await replyText('同城状态', '', allOv)
  ok('C9 同城内容·便民提示：追加在同城状态回复',
    t8.indexOf('祝桥本地便民热线 12345') >= 0)
  const t9 = await replyText('同城助手', '', allOv)
  ok('C10 同城内容·资讯条目：命令库真实存在的「同城助手」收到本地资讯列表',
    t9.indexOf('本地资讯') >= 0 && t9.indexOf('社区花市周六开市') >= 0 &&
    t9.indexOf('旧书交换周日起') >= 0)
  const t9b = await replyText('同城便民', '', allOv)
  ok('C10b 同城便民 / 同城公告等同城命令同样生效（不是只挂一条）',
    t9b.indexOf('本地资讯') >= 0 && t9b.indexOf('社区花市周六开市') >= 0)
  const t9c = await replyText('不存在的命令', '', allOv)
  ok('C10c 未知命令不误追加资讯（追加层按真实主名白名单）',
    t9c.indexOf('本地资讯') < 0 && t9c.indexOf('祝桥本地便民热线') < 0)

  const t10 = await replyText('我的花园', '', allOv, 'template')
  ok('C11 用户自定义模板 / AI 文本不被公告层污染（优先级链不变）',
    t10.indexOf('本周末花园开放日') < 0)
  const t11 = await replyText('今日花事', '', {})
  ok('C12 未配置任何内容时零回归：不出现公告、不出现自定义花名',
    t11.indexOf('📢') < 0 && t11.indexOf('雪绒花') < 0)

  // 预览必须由同一条真渲染链产出，不能是编造的示意文案
  const pvDb = makeDb()
  const pv = await store.previewFor(pvDb, ctxA, 'care_guides', CUSTOM.care_guides)
  const direct = await rt.renderReply(makeDb(), '{care_tips}', {
    botAppId: 'preview', openid: 'preview_user', groupOpenid: '', nick: '花友', msgId: 'preview',
    matched: '养护指南', arg: '浇水', module: 'plant_care', source: 'command_defs',
    content: { guides: store.parseValue(store.BY_KEY.care_guides, CUSTOM.care_guides).js }
  })
  ok('C13 预览文本 == renderReply 真渲染结果（不是示意文案）',
    !pv.error && pv.text === direct.text && pv.text.indexOf('自定义浇水正文') >= 0)
  ok('C14 预览带命令与说明，页面可显示「保存后呈现效果」',
    pv.command === '养护指南' && pv.note.indexOf('真实回复渲染链') >= 0)

  const pvBad = await store.previewFor(makeDb(), ctxA, 'care_guides', '{oops')
  ok('C15 预览坏值逐字回错，不拿默认文案假装预览成功',
    !!pvBad.error && pvBad.error.indexOf('JSON 格式错误') >= 0)

  // ═══════════════════════════════════════════════════════════
  section('D. 真跑 actions：页面调用的四个接口')
  // ═══════════════════════════════════════════════════════════
  const handlers = {}
  actionMod.regAll((a, fn) => { handlers[a] = fn })
  ok('D1 前置：四个 handler 全部注册（提取数 = 4）', Object.keys(handlers).length === 4)
  const hdb = makeDb()
  const mk = (user, payload, coll) => ({ user: user, payload: payload || {}, coll: coll || hdb.collection.bind(hdb) })
  const r1 = await handlers['content/list'](mk({ uid: 'u_a', botAppId: BOT }))
  ok('D2 content/list 回 9 项 / 3 模块 / persisted', r1.ok && r1.data.items.length === 9 && r1.data.modules.length === 3)
  const r2 = await handlers['content/save'](mk({ uid: 'u_a', botAppId: BOT }, { key: 'city_feeds', value: CUSTOM.city_feeds }))
  ok('D3 content/save 回 item + 真渲染预览 + 生效提示',
    r2.ok && r2.data.item.isCustom && r2.data.preview && r2.data.preview.text.indexOf('社区花市') >= 0 &&
    r2.message.indexOf('已保存并生效') >= 0)
  const r3 = await handlers['content/reset'](mk({ uid: 'u_a', botAppId: BOT }, { key: 'city_feeds' }))
  ok('D4 content/reset 回默认项且覆盖删除', r3.ok && !r3.data.item.isCustom)
  const r4 = await handlers['content/preview'](mk({ uid: 'u_a', botAppId: BOT }, { key: 'flower_wiki', value: CUSTOM.flower_wiki }))
  ok('D5 content/preview 用「尚未保存的临时值」也能出真预览',
    r4.ok && r4.data.text.indexOf('雪绒花') >= 0)
  const r5 = await handlers['content/list'](mk(null))
  ok('D6 未登录 401（判权不跨函数）', !r5.ok && r5.code === 401)
  const r6 = await handlers['content/save'](mk({ uid: 'u_a', botAppId: '' }, { key: 'care_tips', value: 'x' }))
  ok('D7 缺 botAppId fail-closed，不回退系统机器人', !r6.ok && r6.message.indexOf('未绑定') >= 0)
  const r7 = await handlers['content/save'](mk({ uid: 'u_a', botAppId: BOT }, { key: 'care_guides', value: '{oops' }))
  ok('D8 坏值在 action 层也被拒，不写库', !r7.ok && r7.message.indexOf('JSON 格式错误') >= 0)

  // 不只要 regAll 能注册：真实调度器的 handlers 表 + dispatch 通路也要打通，
  // 否则页面调 /api 会拿到「未知 action: content/list」。
  const dispatcher = require(P('server/src/actions/index.js'))
  ok('D9 真实调度器 handlers 表里存在四个 content/*',
    ['content/list', 'content/save', 'content/reset', 'content/preview']
      .every(a => typeof dispatcher.handlers[a] === 'function'))
  const r8 = await dispatcher.dispatch('content/list', mk({ uid: 'u_a', botAppId: BOT }))
  ok('D10 dispatch 真调 content/list 回 9 项（/api 通路可用）',
    r8.ok && r8.data && r8.data.items.length === 9)

  // ═══════════════════════════════════════════════════════════
  section('E. 变异测试：每处改坏都必须翻红')
  // ═══════════════════════════════════════════════════════════
  function contracts(src) {
    return {
      storeItems: /key: 'flower_wiki', module: 'plant_care', group: '爱花卉'/.test(src.store) &&
        /key: 'city_feeds', module: 'community', group: '同城内容'/.test(src.store),
      scopeNoUid: S.store.indexOf('q.ownerUserId') < 0 && /return \{ botAppId:/.test(src.store),
      gatewayInject: /content: contentOverrides\s*\n\s*\}/.test(src.gateway) &&
        /source: replySource,\s*\n\s*content: contentOverrides/.test(src.gateway) &&
        /contentStore\.overridesFor\(db, \{ botAppId: cred\.appId \}\)/.test(src.gateway),
      runtimeApply: /out = applyContent\(out, c, ov\)/.test(src.runtime) &&
        /const ov = \(c\.content/.test(src.runtime),
      plantSeeds: /const seeds = \(ov && Array\.isArray\(ov\.seeds\)/.test(src.plant),
      actionReg: /require\('\.\/content'\)\.regAll\(reg\)/.test(src.index),
      route: /registerRoute\('\/content', ContentPage\)/.test(src.main),
      pagePreview: /保存后呈现效果/.test(src.page) && /content\/save/.test(src.page),
      nav: /content:\s*\{[^\n]*path: '\/content'[^\n]*locked: true/.test(src.slices),
      css: /\.page-content \.ct-preview-text/.test(src.css) && /\.page-content \.ct-card/.test(src.css)
    }
  }
  const baseContracts = contracts(S)
  const badContractKeys = Object.keys(baseContracts).filter(k => !baseContracts[k])
  ok('E1 前置：10 组契约在正常源码上全部为真',
    Object.keys(baseContracts).length === 10 && badContractKeys.length === 0,
    'false=' + badContractKeys.join(','))

  const mutations = [
    ['M1 删掉网关「每条消息读覆盖」', 'gateway', /contentStore\.overridesFor\(db, \{ botAppId: cred\.appId \}\)/, 'contentStore.overridesFor(db, {})', 'gatewayInject'],
    ['M2 删掉 renderReply 的 content 注入', 'gateway', /source: replySource,\s*\n\s*content: contentOverrides/, 'source: replySource', 'gatewayInject'],
    ['M3 删掉 localRuntime 的公告追加', 'runtime', /out = applyContent\(out, c, ov\)/, 'out = out', 'runtimeApply'],
    ['M4 删掉 localRuntime 的覆盖读取', 'runtime', /const ov = \(c\.content && typeof c\.content === 'object'\) \? c\.content : null/, 'const ov = null', 'runtimeApply'],
    ['M5 删掉选花目录覆盖', 'plant', /const seeds = \(ov && Array\.isArray\(ov\.seeds\) && ov\.seeds\.length\) \? ov\.seeds : loaded\.seeds/, 'const seeds = loaded.seeds', 'plantSeeds'],
    ['M6 删掉 action 注册', 'index', /require\('\.\/content'\)\.regAll\(reg\)/, '// removed', 'actionReg'],
    ['M7 删掉 /content 路由', 'main', /registerRoute\('\/content', ContentPage\)/, '// removed', 'route'],
    ['M8 删掉页面「保存后呈现效果」', 'page', /保存后呈现效果/, '编辑区', 'pagePreview'],
    ['M9 删掉侧栏常开项', 'slices', /content:\s*\{[^\n]*path: '\/content'[^\n]*locked: true/, '// removed', 'nav'],
    ['M10 改掉「爱花卉」组名', 'store', /key: 'flower_wiki', module: 'plant_care', group: '爱花卉'/, "key: 'flower_wiki', module: 'plant_care', group: '其它'", 'storeItems'],
    ['M10b 删掉预览样式', 'css', /\.page-content \.ct-preview-text/, '.page-content .ct-no-preview', 'css']
  ]
  for (const [name, file, re, to, key] of mutations) {
    const mutated = Object.assign({}, S, { [file]: S[file].replace(re, to) })
    const changed = S[file] !== mutated[file]
    const res = contracts(mutated)
    ok('E2 ' + name + ' → ' + key + ' 判据翻红', changed && res[key] === false,
      'changed=' + changed + ' ' + key + '=' + res[key])
  }

  // 真跑型变异：改坏编译映射 / 公告源限制，QQ 文本必须随之变化
  const badStoreCode = S.store.replace("care_tips: 'tips'", "care_tips: 'tips_DISABLED'")
  const badStore = runVm(badStoreCode, FILES.store, 'badStore')
  const badOv = badStore.compile([{ key: 'care_tips', value: CUSTOM.care_tips }])
  ok('E3 M11 改坏编译映射 → 贴士不再进 QQ 回复（vm 真跑翻红）',
    !badOv.tips && !!store.compile([{ key: 'care_tips', value: CUSTOM.care_tips }]).tips)

  const badRtCode = S.runtime.replace('out = applyContent(out, c, ov)', 'out = out')
  const badRt = runVm(badRtCode, FILES.runtime, 'badRt')
  const badReply = await badRt.renderReply(makeDb(), '{tip_of_day}', {
    botAppId: BOT, openid: 'tester', matched: '我的花园', arg: '', module: '',
    source: 'command_defs', content: allOv
  })
  ok('E4 M12 删掉公告追加 → QQ 真回复里不再有自定义公告（vm 真跑翻红）',
    badReply.text.indexOf('本周末花园开放日') < 0 && t5.indexOf('本周末花园开放日') >= 0)

  // 「同城」其实是「同城助手」的别名（能发，但 cmdInfo.name 归一成主名「同城助手」），
  // 所以追加层必须挂主名；变异要换成一个命令库里彻底不存在的名字才会翻红。
  const homeAlias = DEFS.filter(d => d.n === '同城助手')[0]
  ok('E5 前置：「同城」确为「同城助手」别名，追加层按主名判断才收得到',
    !!homeAlias && (homeAlias.a || []).indexOf('同城') >= 0 && cmdExists('同城'))
  const badCmdCode = S.store.replace("preview: { matched: '同城助手'", "preview: { matched: '同城XYZ'")
  const badCmdStore = runVm(badCmdCode, FILES.store, 'badCmd')
  ok('E6 M13 把预览命令改成命令库里完全不存在的名字 → A22 真实性判据翻红',
    S.store !== badCmdCode && !cmdExists(badCmdStore.BY_KEY.city_feeds.preview.matched) &&
    cmdExists(store.BY_KEY.city_feeds.preview.matched))

  console.log('\n========================================')
  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fails.length) { console.log('失败明细：'); for (const f of fails) console.log('  - ' + f) }
  console.log('========================================')
  process.exit(fail ? 1 : 0)
})().catch(e => {
  console.error('[FAIL] 守卫自身异常：' + (e && e.stack || e))
  process.exit(1)
})
