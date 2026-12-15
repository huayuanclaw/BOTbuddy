/**
 * 桌面自托管后端 ·「同城助手 → 定位」真实链路
 * ─────────────────────────────────────────────────────────────
 * 对齐：cloudfunctions/qq-bot-webhook/index.js
 *   · 2572-2599 三级指令（我的位置 / 清除定位 / 设置定位 用法）
 *   · 2789-2795 _COMMUNITY_SUBS['定位系统'] 未定位引导
 *   · 3103-3132 _communityLocate 高德地理编码 + 位置持久化 + 结果卡片
 *
 * 事故背景（2026-11-07，用户截图：同城助手不能正常定位）：
 *   桌面端 commandDefs.js 里四条定位命令全是静态假数据：
 *     · 同城定位（别名「定位」「设置定位」）写死「✅ 定位成功 / 上海市浦东新区张江高科」
 *     · 定位系统写死「当前位置：上海市浦东新区张江高科」
 *     · 我的位置只把 {city} 填成默认城市，清除定位只回一句假回执
 *   localRuntime.runLocalOp 的「同城定位」分支也只把输入当城市名塞进 s.city，
 *   没有地理编码、没有坐标 / 详情 / 区划、没有位置持久化。
 *   而上一轮已把高德 Key 真正存进 service_keys 并有 daily.amapGeocode 可复用，
 *   定位链却完全没有消费它 —— 用户看到「高德=✅」却永远定位不了。
 *
 * 现在：按机器人自身的 service_keys.AMAP_KEY 真调高德 /v3/geocode/geo，
 *   把坐标 / 详情 / 区划写进本机 community_locations（按 botAppId + openid 隔离），
 *   「我的位置 / 清除定位 / 定位系统」全部读真值。commandDefs.js 一字不改：
 *   网关在本机真实交互层接管，原有键盘（定位系统 6 按钮）原样复用。
 *
 * 铁律：
 *   ① 不编造坐标：没配 Key / 上游失败 / 0 结果一律如实说明，绝不拿默认城市冒充。
 *   ② 明文 Key 绝不进回复文案 / 日志（scrub 统一替换）。
 *   ③ DB 故障降级内存 Map，但不假装已持久化，文案如实标注重启可能丢失。
 *   ④ 归属只按 {botAppId, openid|groupOpenid}，缺机器人身份不跨用户串位置。
 */
'use strict'

const feeds = require('./feeds')
const serviceKeys = require('./serviceKeys')
const { COMMAND_DEFS } = require('./data/commandDefs')

const LOC_COLLECTION = 'community_locations'
const LOC_MEMORY = new Map()

// 与云端 qq-bot-webhook 逐字一致的三段常量（守卫会真求值比对，不靠正则猜）
const SYSTEM_MD_EMPTY = '📍 **定位系统**\n\n设置位置，解锁距离排序、导航与附近推荐'
const USAGE_MD = '📍 用法：定位 详细地址（如「定位 上海市浦东新区世纪大道」）'
const MINE_EMPTY = '📍 **我的位置**\n\n你还没有设置定位。发送「定位 详细地址」即可设置（如「定位 上海市浦东新区世纪大道」）'
const CLEAR_OK_MD = '✅ 定位信息已清除\n下次使用同城功能时请重新设置位置'
const CLEAR_PART_MD = '✅ 已从当前会话清除定位\n⚠️ 本机数据库写入失败，重启后可能恢复，请稍后重试「清除定位」'
const NO_KEY_MD = '📍 定位功能未配置：请在「AI 助手 → 第三方 API Keys → 高德地图 API 配置」保存 API Key 后再试。\n💡 本机不会编造坐标，也不会拿默认城市冒充定位结果。'

const SYSTEM_WORDS = ['定位系统', '定位菜单']
const MINE_WORDS = ['我的位置', '我在哪', '我的定位']

/** 复用 commandDefs「定位系统」的官方键盘：按钮数量 / 位置 / data 一个不改 */
const SYSTEM_DEF = COMMAND_DEFS.find(d => d.n === '定位系统') || null

function btn(id, label, data, enter) {
  return {
    id: id,
    render_data: { label: String(label), visited_label: String(label), style: 1 },
    action: {
      type: 2,
      permission: { type: 2 },
      unsupport_tips: '请更新QQ版本以使用此功能',
      data: String(data),
      enter: enter !== false
    }
  }
}
function kb(rows) { return { content: { rows: rows } } }
function clone(o) { try { return JSON.parse(JSON.stringify(o)) } catch (e) { return null } }

/** 清理 QQ 的 @ / CQ 前缀，兼容「定位 上海祝桥盐仓」与「定位上海祝桥盐仓」 */
function clean(text) {
  let s = String(text == null ? '' : text)
    .replace(/<@!?\d+>/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  // 先归一化空白再去前导斜杠 / @昵称，否则「<@!123> /定位 …」开头带空格会漏掉斜杠
  s = s.replace(/^\/+/, '').replace(/^@[^\s]+\s*/, '')
  return s.replace(/\s+/g, ' ').trim()
}

/** 解析定位指令 → {kind, address}；不认识返回 null，交回原回复链 */
function parse(text) {
  const raw = clean(text)
  if (!raw) return null
  if (SYSTEM_WORDS.indexOf(raw) >= 0) return { kind: 'system' }
  if (MINE_WORDS.indexOf(raw) >= 0) return { kind: 'mine' }
  if (raw === '清除定位') return { kind: 'clear' }
  const m = raw.match(/^(定位|设置定位|同城定位)\s*(.*)$/)
  if (!m) return null
  const address = String(m[2] || '').trim()
  if (!address) return { kind: 'usage' }
  return { kind: 'locate', address: address }
}

// ── 本机位置存储：与 localRuntime 同一套身份键与 DB 降级口径 ──────────────
function stateKey(ctx) {
  const bot = String((ctx && ctx.botAppId) || 'local')
  const who = String((ctx && (ctx.openid || ctx.groupOpenid)) || 'anonymous')
  return bot + '|' + who
}
function normalizeLoc(row) {
  if (!row || !row.location) return null
  return {
    address: String(row.address || ''),
    detail: String(row.detail || ''),
    city: String(row.city || ''),
    district: String(row.district || ''),
    province: String(row.province || ''),
    location: String(row.location),
    adcode: String(row.adcode || ''),
    cityName: String(row.cityName || ''),
    updateTime: row.updateTime || 0
  }
}
async function loadLoc(db, ctx) {
  const key = stateKey(ctx)
  try {
    if (db && typeof db.collection === 'function') {
      const row = await db.collection(LOC_COLLECTION).findOne({ key: key })
      if (row) return normalizeLoc(row)     // 清空记录 location 为空 ⇒ null
    }
  } catch (e) { /* 落到内存兜底 */ }
  return LOC_MEMORY.get(key) || null
}
async function saveLoc(db, ctx, loc) {
  const key = stateKey(ctx)
  const val = normalizeLoc(loc)
  if (!val) return { persisted: false, loc: null }
  const row = Object.assign({ key: key }, val, { updateTime: Date.now() })
  LOC_MEMORY.set(key, val)
  let persisted = false
  try {
    if (db && typeof db.collection === 'function') {
      const col = db.collection(LOC_COLLECTION)
      const old = await col.findOne({ key: key })
      if (old) await col.updateOne({ key: key }, { $set: row })
      else await col.insertOne(row)
      persisted = true
    }
  } catch (e) { /* 内存态已保存，不阻断回复；但不假装持久化 */ }
  return { persisted: persisted, loc: val }
}
async function clearLoc(db, ctx) {
  const key = stateKey(ctx)
  LOC_MEMORY.delete(key)
  let persisted = false
  try {
    if (db && typeof db.collection === 'function') {
      const col = db.collection(LOC_COLLECTION)
      const old = await col.findOne({ key: key })
      const empty = {
        key: key, address: '', detail: '', city: '', district: '', province: '',
        location: '', adcode: '', cityName: '', updateTime: Date.now()
      }
      if (old) await col.updateOne({ key: key }, { $set: empty })
      else await col.insertOne(empty)
      persisted = true
    }
  } catch (e) { /* 当前会话已删，但如实标注重启风险 */ }
  return { persisted: persisted }
}

/** 「上海市」→「上海」；仅用于联动本机气候基线，不冒充地理编码结果 */
function cityNameOf(g) {
  const raw = String((g && (g.city || g.province)) || '').trim()
  return raw.replace(/(市|省|自治区|特别行政区)$/, '').trim()
}
function scrub(s, key) {
  const out = String(s == null ? '' : s)
  return key ? out.split(key).join('***') : out
}

// ── 高德地理编码：与 daily.amapGeocode 同样的 5s / status / scrub 口径 ──────
async function geocode(key, address) {
  const k = String(key || '').trim()
  const name = String(address || '').trim()
  if (!k) return { ok: false, err: '缺少高德 API Key' }
  if (!name) return { ok: false, err: '缺少待查询地址' }
  const u = 'https://restapi.amap.com/v3/geocode/geo?output=JSON&key=' +
    encodeURIComponent(k) + '&address=' + encodeURIComponent(name)
  const r = await feeds.httpGet(u, { Accept: 'application/json' }, 5000)
  let j = null
  try { j = JSON.parse(r && r.body) } catch (e) { j = null }
  if (!j) return { ok: false, err: '高德地理编码返回非 JSON（HTTP ' + String((r && r.status) || 0) + '）' }
  if (String(j.status) !== '1') {
    return { ok: false, err: scrub('高德返回 ' + String(j.info || '未知错误') +
      '（infocode ' + String(j.infocode || '') + '）', k) }
  }
  const g = j.geocodes && j.geocodes[0]
  if (!g || !g.location) return { ok: false, err: '高德地理编码没有返回坐标' }
  return {
    ok: true,
    g: {
      formatted_address: String(g.formatted_address || name),
      location: String(g.location),
      province: String(g.province || ''),
      city: String(g.city || ''),
      district: String(g.district || ''),
      adcode: String(g.adcode || '')
    }
  }
}

// ── 文案：骨架保留 commandDefs 原样，只有数据换成真值 ─────────────────────
function systemMd(loc) {
  if (!loc) return SYSTEM_MD_EMPTY
  return '📍 **定位系统**\n\n当前位置：' + String(loc.detail || loc.address || '') +
    '\n\n可用操作：\n• `定位 新地址` — 更新位置\n• `定位` — 查看已设位置\n• 定位后自动关联天气/便民/外卖等'
}
function myLocMd(loc) {
  return '📍 **我的位置**\n\n当前定位：' + String(loc.detail || loc.address || '') +
    '\n• 地址：' + String(loc.address || loc.detail || '') +
    (loc.city ? '\n• 城市：' + loc.city + (loc.district ? ' ' + loc.district : '') : '') +
    '\n• 坐标：' + String(loc.location || '') +
    '\n\n💡 发 `定位 新地址` 可更新位置，「清除定位」可删除'
}
function locateMd(g, address, saveInfo) {
  const note = (saveInfo && saveInfo.persisted)
    ? '\n\n✅ 已保存为你的常用位置，发送「我的位置」可随时查看'
    : '\n\n⚠️ 位置仅暂存本机内存，数据库写入失败，重启后可能丢失'
  return '📍 **' + address + '**\n• 坐标：' + String((g && g.location) || '') +
    '\n• 详情：' + String((g && g.formatted_address) || '') +
    '\n• 区划：' + String((g && g.province) || '') + ' ' + String((g && g.city) || '') + ' ' + String((g && g.district) || '') +
    note + '\n💡 数据来源：高德地图'
}

function systemKeyboard() { return SYSTEM_DEF && SYSTEM_DEF.k ? clone(SYSTEM_DEF.k) : null }
function mineKeyboard() {
  return kb([{ buttons: [
    btn('cl_mine_edit', '📍 改定位', '定位 ', false),
    btn('cl_mine_clear', '🗑 清除定位', '清除定位', true)
  ] }])
}
function clearKeyboard() {
  return kb([{ buttons: [
    btn('cl_clear_system', '📍 定位系统', '定位系统', true),
    btn('cl_clear_again', '📍 设置定位', '定位 ', false)
  ] }])
}

/**
 * 定位指令统一入口。由 qqGateway 在本机真实交互层调用。
 * @returns {Promise<{content:string,keyboard:object|null,source:string,loc:object|null}|null>}
 */
async function resolve(db, text, ctx) {
  const q = parse(text)
  if (!q) return null

  if (q.kind === 'system') {
    const loc = await loadLoc(db, ctx)
    return { content: systemMd(loc), keyboard: systemKeyboard(), source: 'community_loc:system', loc: loc }
  }
  if (q.kind === 'mine') {
    const loc = await loadLoc(db, ctx)
    return {
      content: loc ? myLocMd(loc) : MINE_EMPTY,
      keyboard: mineKeyboard(), source: 'community_loc:mine', loc: loc
    }
  }
  if (q.kind === 'clear') {
    const r = await clearLoc(db, ctx)
    return {
      content: r.persisted ? CLEAR_OK_MD : CLEAR_PART_MD,
      keyboard: clearKeyboard(), source: 'community_loc:clear', loc: null
    }
  }
  if (q.kind === 'usage') {
    return { content: USAGE_MD, keyboard: null, source: 'community_loc:usage', loc: null }
  }

  // locate：真读 Key → 真地理编码 → 真持久化。任何一环不成就如实失败。
  let key = ''
  try { key = await serviceKeys.amapKeyFor(db, ctx) } catch (e) { key = '' }
  if (!key) {
    return { content: NO_KEY_MD, keyboard: null, source: 'community_loc:no_key', loc: null }
  }
  let geo = null
  try { geo = await geocode(key, q.address) }
  catch (e) {
    geo = { ok: false, err: '请求异常：' + scrub(String((e && e.message) || e), key) }
  }
  if (!geo || !geo.ok) {
    const why = scrub(String((geo && geo.err) || '未知错误'), key)
    return {
      content: '📍 未找到「' + q.address + '」的地理编码\n• 原因：' + why + '\n💡 数据来源：高德地图（未取得坐标，不编造位置）',
      keyboard: null, source: 'community_loc:geo_fail', loc: null
    }
  }
  const g = geo.g
  const loc = {
    address: q.address,
    detail: g.formatted_address,
    city: g.city,
    district: g.district,
    province: g.province,
    location: g.location,
    adcode: g.adcode,
    cityName: cityNameOf(g)
  }
  const saved = await saveLoc(db, ctx, loc)
  return {
    content: locateMd(g, q.address, saved),
    keyboard: null, source: 'community_loc:amap', loc: saved.loc
  }
}

module.exports = {
  LOC_COLLECTION, LOC_MEMORY,
  SYSTEM_MD_EMPTY, USAGE_MD, MINE_EMPTY, CLEAR_OK_MD, CLEAR_PART_MD, NO_KEY_MD,
  SYSTEM_WORDS, MINE_WORDS,
  clean, parse, stateKey, normalizeLoc, loadLoc, saveLoc, clearLoc,
  cityNameOf, scrub, geocode,
  systemMd, myLocMd, locateMd,
  systemKeyboard, mineKeyboard, clearKeyboard,
  resolve
}
