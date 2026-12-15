'use strict'
/**
 * 统一内容维护 · Content Store
 * ─────────────────────────────────────────────────────────────
 * 背景（2026-11-07）：小程序停运后，「我的花园 / 花园游戏 / 同城助手」的内容
 *   全部是源码常量或本地 JSON 文件（flower-pool.json / plantcare-pool.json /
 *   localRuntime.js 的 CARE_GUIDES、CITY_CLIMATE、VERIFIED_SEEDS …）。
 *   想改一句花语、一条养护贴士、一个种子价格，都得改源码再等后端换版 ——
 *   也就是必须借助 WorkBuddy 改代码。本模块把这层内容抽成「本机可编辑数据」：
 *
 *   ① 页面 /content 编辑 → content/save 写入 bot_content（按机器人隔离）；
 *   ② QQ 网关每条消息由 overridesFor() 实时读库，编译成 overrides 注入 ctx；
 *   ③ localRuntime 在渲染层消费 overrides，QQ 实际收到的文本立即更新；
 *   ④ 删除覆盖即回到内置真值，commandDefs.js 的模板/键盘/别名一字不改。
 *
 * 铁律：
 *   · 归属只按 {ownerUserId, botAppId}，缺 botAppId 一律 fail-closed；
 *   · 严格白名单（只有 ITEMS 声明过的 key 可写）+ 结构校验，坏值不入库；
 *   · DB 故障降级进程内 Map，persisted=false 如实标注，绝不假装已保存；
 *   · 预览必须用 localRuntime 真渲染链生成，不编造示意文案；
 *   · 内置池（372 条花卉百科 / 371 条贴士）保留为默认值，不复制、不覆盖文件。
 */
const COLLECTION = 'bot_content'

// 进程内兜底：键 = uid|botAppId|itemKey。DB 恢复后以 DB 为准。
const MEMORY = new Map()

const MODULES = [
  { key: 'plant_care', label: '我的花园', desc: '花卉百科、养护知识、我的花园展示' },
  { key: 'garden_game', label: '花园游戏', desc: '种子目录、商城与花园状态展示' },
  { key: 'community', label: '同城助手', desc: '城市气候、便民提示与同城资讯' }
]

/**
 * 可维护内容项（唯一声明）。group 用主人指定的两个内容组名：
 * 「爱花卉」= 我的花园下的花卉/养护内容；「同城内容」= 同城助手下的内容。
 * preview 里的 matched/text 会交给 localRuntime.renderReply 真跑，
 * 因此页面「保存后呈现效果」就是 QQ 里实际会收到的那段文本。
 */
const ITEMS = [
  {
    key: 'flower_wiki', module: 'plant_care', group: '爱花卉',
    label: '花卉百科条目', kind: 'json', shape: 'array',
    hint: 'JSON 数组，每项至少含 name，可选 meaning / water / care / tip / family / alias / light / bloom。保存后「今日花事」推荐花、「花语」「幸运花」及模板里的花名花语变量都从这份清单轮转。不编辑时使用内置 372 条花卉百科。',
    commands: ['今日花事', '花语', '幸运花'],
    preview: { matched: '今日花事', arg: '', text: '{tip_of_day}' }
  },
  {
    key: 'care_tips', module: 'plant_care', group: '爱花卉',
    label: '每日养护贴士', kind: 'lines',
    hint: '每行一条养护贴士，最多 100 行。「天气」「今日花事」「养护指南」里的养护提示与 {care_tips}/{tip_of_day} 变量从这里按北京日历确定性轮转。不编辑时使用内置 371 条贴士池。',
    commands: ['天气', '今日花事', '养护指南'],
    preview: { matched: '天气', arg: '', text: '{tip_of_day}' }
  },
  {
    key: 'care_guides', module: 'plant_care', group: '爱花卉',
    label: '养护指南 6 主题', kind: 'json', shape: 'object',
    hint: 'JSON 对象，键为主题名（浇水 / 换盆 / 修剪 / 施肥 / 繁殖 / 病虫害），值含 content（必填）、notes、related（数组）。发送「养护指南 浇水」即整段使用你维护的内容。',
    commands: ['养护指南', '养护指南 浇水'],
    preview: { matched: '养护指南', arg: '浇水', text: '{care_tips}' }
  },
  {
    key: 'garden_notice', module: 'plant_care', group: '爱花卉',
    label: '我的花园公告语', kind: 'text',
    hint: '单行文字，追加在「我的花园」回复末尾。适合放活动提示、养护提醒。留空则不追加。',
    commands: ['我的花园'],
    preview: { matched: '我的花园', arg: '', text: '{total} 株植物' }
  },
  {
    key: 'seed_catalog', module: 'garden_game', group: '花园内容',
    label: '种子目录', kind: 'json', shape: 'array',
    hint: 'JSON 数组，每项至少含 name，可选 icon / price（水滴）/ levelRequired / minutes。「种子商城」列表与点「种植」后的选花卡片都使用这份目录；价格与解锁等级同步生效。不编辑时使用本机内置目录。',
    commands: ['种子商城', '种植', '选花'],
    preview: { matched: '种子商城', arg: '', text: '{care_tips}' }
  },
  {
    key: 'game_notice', module: 'garden_game', group: '花园内容',
    label: '花园游戏公告语', kind: 'text',
    hint: '单行文字，追加在「花园游戏」状态卡末尾。留空则不追加。',
    commands: ['花园游戏'],
    preview: { matched: '花园游戏', arg: '', text: '{care_tips}' }
  },
  {
    key: 'city_climate', module: 'community', group: '同城内容',
    label: '城市气候基线', kind: 'json', shape: 'object',
    hint: 'JSON 对象，键为城市名，值含 base（年均温）/ amp（年温差）/ hum（基准湿度）/ wind（风向）。「天气 上海」等按这份基做本地确定性推算；未编辑的城市回落到内置基线。文案仍如实标注「本地推算」。',
    commands: ['天气', '同城天气', '天气预报'],
    preview: { matched: '天气', arg: '', text: '{temp}°C {care_tips}' }
  },
  {
    key: 'city_notice', module: 'community', group: '同城内容',
    label: '同城便民提示', kind: 'text',
    hint: '单行文字，追加在「同城助手」「同城状态」「天气」等回复末尾。留空则不追加。',
    commands: ['同城助手', '同城状态', '天气'],
    preview: { matched: '同城状态', arg: '', text: '{city} 本地服务' }
  },
  {
    key: 'city_feeds', module: 'community', group: '同城内容',
    label: '同城资讯条目', kind: 'lines',
    hint: '每行一条本地资讯，最多 100 行。发送「同城助手」「同城便民」「同城公告」时以「本地资讯」列表追加在回复里。留空则不追加。',
    commands: ['同城助手', '同城便民', '同城公告'],
    preview: { matched: '同城助手', arg: '', text: '{city} 本地服务' }
  }
]

const BY_KEY = {}
const ALL_KEYS = []
for (const it of ITEMS) { BY_KEY[it.key] = it; ALL_KEYS.push(it.key) }

// 内容键 → localRuntime 消费的 overrides 字段名（契约由 verify-content-maintain.js 锁定）
const COMPILE_KEY = {
  flower_wiki: 'flowers', care_tips: 'tips', care_guides: 'guides',
  garden_notice: 'garden_notice', seed_catalog: 'seeds', game_notice: 'game_notice',
  city_climate: 'climate', city_notice: 'city_notice', city_feeds: 'feeds'
}

function collOf(db) {
  return (name) => (typeof db === 'function' ? db(name) : db.collection(name))
}
// 内容按「机器人」共享：QQ 回复链只认 botAppId，管理员 uid 仅作审计字段。
// 若把 uid 放进查询键，同一机器人被两个管理员编辑就会出现两份互相看不见的内容。
function scopeQuery(ctx) {
  return { botAppId: String((ctx && ctx.botAppId) || '') }
}
function memKey(ctx, key) {
  return String((ctx && ctx.botAppId) || '') + '|' + String(key || '')
}
function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200) }

/** 内置真值由 localRuntime 独家提供，绝不在这里复制第二份池子。 */
function defaults() {
  const rt = require('./localRuntime')
  return {
    flower_wiki: JSON.stringify(rt.MIN_FLOWERS, null, 2),
    care_tips: rt.MIN_CARETIPS.join('\n'),
    care_guides: JSON.stringify(rt.CARE_GUIDES, null, 2),
    garden_notice: '',
    seed_catalog: JSON.stringify(rt.VERIFIED_SEEDS, null, 2),
    game_notice: '',
    city_climate: JSON.stringify(rt.CITY_CLIMATE, null, 2),
    city_notice: '',
    city_feeds: ''
  }
}

function normalizeFlower(v) {
  if (!v || typeof v !== 'object') return null
  const name = str(v.name, 40)
  if (!name) return null
  return {
    name: name,
    alias: str(v.alias, 40) || name,
    family: str(v.family, 60) || '本机维护',
    bloom: str(v.bloom, 40),
    light: str(v.light, 40) || '见光通风',
    water: str(v.water, 120) || '见干见湿',
    meaning: str(v.meaning, 80) || '本机维护',
    care: str(v.care, 160) || '按盆土干湿调整',
    tip: str(v.tip, 160) || '详见本机养护贴士'
  }
}
function normalizeSeed(v) {
  if (!v || typeof v !== 'object') return null
  const name = str(v.name, 40)
  if (!name) return null
  const level = Math.max(1, Math.min(99, Math.round(num(v.levelRequired, 1))))
  return {
    name: name,
    icon: str(v.icon, 8) || '🌱',
    price: Math.max(0, Math.round(num(v.price, 10))),
    levelRequired: level,
    minutes: Math.max(1, Math.round(num(v.minutes, 30 + level * 5))),
    generated: false
  }
}
function normalizeGuide(v) {
  if (!v || typeof v !== 'object') return null
  const content = str(v.content, 2000)
  if (!content) return null
  const related = Array.isArray(v.related) ? v.related.map(x => str(x, 300)).filter(Boolean) : []
  return {
    content: content,
    notes: str(v.notes, 2000) || '按实际情况调整',
    related: related.length ? related.slice(0, 8) : ['详见本机养护贴士']
  }
}
function normalizeClimate(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  if (v.base === undefined && v.hum === undefined && v.wind === undefined) return null
  return {
    base: Math.max(-30, Math.min(45, num(v.base, 17))),
    amp: Math.max(0, Math.min(30, num(v.amp, 10))),
    hum: Math.max(10, Math.min(100, num(v.hum, 70))),
    wind: str(v.wind, 20) || '东南风'
  }
}
function linesOf(raw, maxLine) {
  return String(raw == null ? '' : raw).split(/\r?\n/)
    .map(x => str(x, maxLine || 300)).filter(Boolean).slice(0, 100)
}

/**
 * 校验 + 编译单个内容项。坏值一律拒绝，绝不静默入库一条永远用不上的内容。
 * @returns {{ok:boolean, js:any, error:string}}
 */
function parseValue(item, raw) {
  const text = String(raw == null ? '' : raw)
  if (text.length > 200000) return { ok: false, error: '内容过长（上限 200000 字符）' }
  if (item.kind === 'text') {
    return { ok: true, js: str(text, 200) }
  }
  if (item.kind === 'lines') {
    return { ok: true, js: linesOf(text) }
  }
  let parsed
  try { parsed = JSON.parse(text) } catch (e) {
    return { ok: false, error: 'JSON 格式错误：' + String((e && e.message) || e) }
  }
  if (item.shape === 'array') {
    if (!Array.isArray(parsed)) return { ok: false, error: '应填写 JSON 数组（[ ... ]）' }
    if (!parsed.length) return { ok: false, error: '数组不能为空（清空请点「恢复默认」）' }
    if (parsed.length > 200) return { ok: false, error: '条目过多（上限 200 条）' }
    const norm = item.key === 'flower_wiki' ? normalizeFlower : normalizeSeed
    const out = []
    for (const row of parsed) {
      const one = norm(row)
      if (one) out.push(one)
    }
    if (!out.length) return { ok: false, error: '没有有效条目：每条至少要有一个非空的 name 字段' }
    return { ok: true, js: out }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '应填写 JSON 对象（{ ... }）' }
  }
  const out = {}
  let n = 0
  for (const k of Object.keys(parsed)) {
    const key = str(k, 30)
    if (!key) continue
    const one = item.key === 'care_guides' ? normalizeGuide(parsed[k]) : normalizeClimate(parsed[k])
    if (!one) continue
    out[key] = one
    n++
    if (n >= 50) break
  }
  if (!n) return {
    ok: false,
    error: item.key === 'care_guides'
      ? '没有有效主题：每个主题的值要含非空 content 字段'
      : '没有有效城市：每个城市的值要含 base / hum / wind 中的至少一项'
  }
  return { ok: true, js: out }
}

/** 读全部覆盖行：DB 优先，异常时合并内存兜底。 */
async function readRows(db, ctx) {
  if (!(ctx && ctx.botAppId)) return { rows: [], persisted: true, needBot: true }
  const rows = []
  let persisted = true
  try {
    const list = await collOf(db)(COLLECTION).find(scopeQuery(ctx)).toArray()
    for (const r of (list || [])) {
      if (!r || r.cleared) continue
      if (!BY_KEY[r.key]) continue
      rows.push({ key: r.key, value: String(r.value == null ? '' : r.value), updatedAt: r.updatedAt || null })
    }
  } catch (e) {
    persisted = false
  }
  // 内存兜底：DB 里没有同 key 的行才补上（DB 恢复后以 DB 真值为准）
  const seen = {}
  for (const r of rows) seen[r.key] = true
  for (const k of ALL_KEYS) {
    if (seen[k]) continue
    const m = MEMORY.get(memKey(ctx, k))
    if (m && !m.cleared) rows.push({ key: k, value: String(m.value || ''), updatedAt: m.updatedAt || null })
  }
  return { rows: rows, persisted: persisted, needBot: false }
}

function publicItem(item, row, defs) {
  const custom = !!row
  return {
    key: item.key, module: item.module, moduleLabel: (MODULES.find(m => m.key === item.module) || {}).label || item.module,
    group: item.group, label: item.label, kind: item.kind, shape: item.shape || '',
    hint: item.hint, commands: item.commands.slice(),
    value: custom ? row.value : defs[item.key],
    defaultValue: defs[item.key],
    isCustom: custom,
    updatedAt: custom && row.updatedAt ? new Date(row.updatedAt).toISOString() : '',
    previewCmd: item.preview.matched
  }
}

/** 内容清单：页面一次性拿到全部项 + 当前值 + 是否已自定义。 */
async function list(db, ctx) {
  const defs = defaults()
  const r = await readRows(db, ctx)
  const byKey = {}
  for (const row of r.rows) byKey[row.key] = row
  const items = ITEMS.map(it => publicItem(it, byKey[it.key], defs))
  const groups = {}
  for (const it of items) {
    if (!groups[it.module]) groups[it.module] = []
    if (groups[it.module].indexOf(it.group) < 0) groups[it.module].push(it.group)
  }
  return {
    modules: MODULES.map(m => Object.assign({}, m, {
      groups: groups[m.key] || [],
      count: items.filter(x => x.module === m.key).length
    })),
    items: items,
    groups: groups,
    persisted: r.persisted,
    needBot: r.needBot,
    collection: COLLECTION,
    note: '保存后立即作用于 QQ 回复（每条消息实时读取），无需改源码、无需重启；「恢复默认」即删除覆盖，回到内置真值。'
  }
}

/** 编译成 localRuntime 消费的 overrides（只含已自定义的项）。 */
function compile(rows) {
  const ov = {}
  for (const row of rows) {
    const item = BY_KEY[row.key]
    if (!item) continue
    const p = parseValue(item, row.value)
    if (!p.ok) continue
    const js = p.js
    if (js === '' || (Array.isArray(js) && !js.length)) continue
    ov[COMPILE_KEY[item.key]] = js
  }
  return ov
}

/** 给 qqGateway 用：每条入站消息实时读一次，按 bot 隔离，绝不缓存跨机器人。 */
async function overridesFor(db, ctx) {
  const r = await readRows(db, ctx)
  return compile(r.rows)
}

async function writeDoc(db, ctx, key, value, cleared) {
  const q = Object.assign({}, scopeQuery(ctx), { key: key })
  const now = new Date()
  const doc = Object.assign({}, q, {
    ownerUserId: String((ctx && (ctx.uid || ctx.ownerUserId)) || ''),
    value: String(value == null ? '' : value), cleared: !!cleared,
    updatedAt: now, updatedBy: String((ctx && ctx.uid) || '')
  })
  let persisted = false
  try {
    const c = collOf(db)(COLLECTION)
    const old = await c.findOne(q)
    if (old) await c.updateOne(q, { $set: { value: doc.value, cleared: doc.cleared, updatedAt: now, updatedBy: doc.updatedBy } })
    else {
      doc._id = 'ct_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      await c.insertOne(doc)
    }
    // 回读校验：写进去却读不回来，不能报「已保存」
    const back = await c.findOne(q)
    if (!back || String(back.value) !== doc.value) throw new Error('回读不一致')
    persisted = true
  } catch (e) {
    MEMORY.set(memKey(ctx, key), { value: doc.value, cleared: doc.cleared, updatedAt: now })
  }
  return { doc: doc, persisted: persisted }
}

/** 保存单项内容。返回更新后的 item + 真渲染预览。 */
async function save(db, ctx, key, value) {
  if (!(ctx && ctx.botAppId)) return { error: '未绑定激活机器人，无法保存内容' }
  const item = BY_KEY[String(key || '')]
  if (!item) return { error: '未知内容项：' + String(key || '') }
  const p = parseValue(item, value)
  if (!p.ok) return { error: item.label + '：' + p.error }
  const w = await writeDoc(db, ctx, item.key, value, false)
  const defs = defaults()
  const out = {
    item: publicItem(item, { value: String(value == null ? '' : value), updatedAt: w.doc.updatedAt }, defs),
    persisted: w.persisted,
    overrides: compile([{ key: item.key, value: String(value == null ? '' : value) }])
  }
  return out
}

/** 恢复默认：删除该 key 的覆盖（写 cleared 标记，不强依赖 deleteOne 支持）。 */
async function reset(db, ctx, key) {
  if (!(ctx && ctx.botAppId)) return { error: '未绑定激活机器人，无法恢复默认' }
  const item = BY_KEY[String(key || '')]
  if (!item) return { error: '未知内容项：' + String(key || '') }
  const w = await writeDoc(db, ctx, item.key, '', true)
  const defs = defaults()
  return {
    item: publicItem(item, null, defs),
    persisted: w.persisted
  }
}

/** 预览用的最小 DB：loadState 读不到就回退到本机默认状态，不触碰真实数据。 */
function previewDb() {
  const col = {
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
    insertOne: async () => ({}),
    updateOne: async () => ({}),
    deleteOne: async () => ({})
  }
  return { collection: () => col }
}

/**
 * 用 localRuntime 真渲染链生成「QQ 实际会收到的文本」。
 * 不是示意文案：dynamicContent / buildVars / applyContent 全部走真实实现。
 */
async function previewFor(db, ctx, key, onlyValue) {
  const rt = require('./localRuntime')
  const item = BY_KEY[String(key || '')]
  if (!item) return { error: '未知内容项：' + String(key || '') }
  let ov
  if (onlyValue !== undefined) {
    const p = parseValue(item, onlyValue)
    if (!p.ok) return { error: item.label + '：' + p.error }
    const js = p.js
    ov = (js === '' || (Array.isArray(js) && !js.length)) ? {} : { [COMPILE_KEY[item.key]]: js }
  } else {
    ov = compile((await readRows(db, ctx)).rows)
  }
  const pv = item.preview
  const fakeCtx = {
    botAppId: String((ctx && ctx.botAppId) || 'preview'), openid: 'preview_user', groupOpenid: '',
    nick: '花友', msgId: 'preview', matched: pv.matched, arg: pv.arg,
    module: item.module, source: 'command_defs', content: ov
  }
  try {
    const r = await rt.renderReply(previewDb(), pv.text, fakeCtx)
    return {
      key: item.key, label: item.label, command: pv.matched,
      text: r.text, dynamic: r.dynamic, vars: r.vars,
      note: '由本机真实回复渲染链生成，保存后 QQ 里发「' + pv.matched + '」即看到同类更新'
    }
  } catch (e) {
    return { error: '预览渲染失败：' + String((e && e.message) || e) }
  }
}

module.exports = {
  COLLECTION, MODULES, ITEMS, BY_KEY, ALL_KEYS, COMPILE_KEY,
  defaults, parseValue, compile, readRows, list, overridesFor, save, reset, previewFor
}
