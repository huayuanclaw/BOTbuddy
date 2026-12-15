/**
 * 第三方服务密钥：软件运行所需「底部配置」的唯一真源。
 *
 * 契约来源：BOTbuddy 小程序 miniprogram/pages/ai/ai.js 的 SERVICE_CARDS。
 * 桌面端 /ai 之前只实现了大模型 Provider 卡片，缺高德 / 百度 / 快递100 三张
 * 服务卡片，而命令模板里「高德地图 key：✅ / 百度 AI：✅ / 快递 100：✅」
 * 是写死的假状态。本模块把这三张卡的数据真正存起来、读出来、用起来。
 *
 * 铁律：
 *  ① 归属只按 {ownerUserId, botAppId}，缺 botAppId 一律空数据集，
 *     不回退进程环境变量、不回退系统共享 key。
 *  ② 明文绝不回传：secret 字段对外只给 hasValue / mask / length；
 *     非 secret 字段（默认城市 / App ID）才回真值。
 *  ③ 留空 = 不修改；只有显式 clear 才清空，防止前端把已存 Key 冲掉。
 *  ④ 严格白名单：只接受 SERVICE_CARDS 声明过的 card / field key，
 *     未知字段直接报错，不静默丢弃。
 *  ⑤ DB 故障降级内存 Map，读写都不抛异常到调用方；但不假装已持久化。
 */
'use strict'

const COLLECTION = 'service_keys'

// 与小程序 ai.js 的 SERVICE_CARDS 逐字对齐（只取第三方服务三张卡，
// 大模型 Provider 两张卡已由 aiService.PRESETS 承担，不重复建卡）。
// usage 是桌面端补充的「这套密钥到底被谁消费」的如实说明。
const SERVICE_CARDS = [
  {
    id: 'amap', name: '高德地图 API 配置', color: 'blue',
    desc: '配置高德地图 Key，用于天气与地理编码',
    usage: '高德 Key 会被每日早报 / 定时早报的天气模块真调用（地理编码 + 实况天气）；失败自动回退 open-meteo，并在结果里标明来源。默认城市作为天气查询的城市基准。',
    fields: [
      { key: 'AMAP_KEY', label: 'API Key', secret: true, hint: 'Key 可在 lbs.amap.com 控制台获取' },
      { key: 'AMAP_CITY', label: '默认城市', hint: '如：上海（作为天气查询的默认城市）' }
    ]
  },
  {
    id: 'baidu', name: '百度 API 配置', color: 'orange',
    desc: '配置百度 AI 开放平台密钥，用于植物 / 万物识别',
    usage: '密钥按机器人隔离保存在本机；保存 API Key / Secret Key 即自动开启识图：给机器人发一张植物照片即自动识别并给养护建议，发其它物体照片会自动改用万物识别；也可发「万物识别 / 识图 / 植物识别」+图片或图片URL。图片由本机下载后直传百度图片识别，失败会逐字回原因。本页「检查连通」只自检高德，百度请用发图验证；状态命令会如实显示已配置或未配置。',
    fields: [
      { key: 'BAIDU_API_KEY', label: 'API Key', secret: true, hint: 'Key 可在 ai.baidu.com 控制台获取' },
      { key: 'BAIDU_SECRET_KEY', label: 'Secret Key', secret: true, hint: '与 API Key 同页获取' },
      { key: 'BAIDU_APP_ID', label: 'App ID', hint: '百度 AI 应用 App ID（植物识别 / 万物识别等接口使用）' }
    ]
  },
  {
    id: 'kuaidi', name: '快递100 配置', color: 'teal',
    desc: '社区快递追踪功能密钥（写 .env：KUAIDI_*）',
    usage: '密钥按机器人隔离保存在本机；桌面端当前没有快递100 实时查询上游，因此不会发起外部请求。状态命令会如实显示已配置或未配置。',
    fields: [
      { key: 'KUAIDI_CUSTOMER', label: 'Customer', secret: true, hint: '快递100 实时查询客户号' },
      { key: 'KUAIDI_KEY', label: 'Key', secret: true, hint: '快递100 授权 Key' },
      { key: 'KUAIDI_SECRET', label: 'Secret', secret: true, hint: '快递100 授权 Secret' }
    ]
  }
]

const DEFAULT_CITY = '上海'
const CARD_BY_ID = {}
const FIELD_INDEX = {}
const ALL_KEYS = []
for (const card of SERVICE_CARDS) {
  CARD_BY_ID[card.id] = card
  for (const f of card.fields) {
    FIELD_INDEX[f.key] = { card: card, field: f }
    ALL_KEYS.push(f.key)
  }
}

// DB 故障时的进程内兜底。键 = ownerUserId + '|' + botAppId。
const MEMORY = new Map()

function collOf(src) {
  return (name) => (typeof src === 'function' ? src(name) : src.collection(name))
}

function maskKey(s) {
  const str = String(s || '')
  if (!str) return ''
  if (str.length <= 8) return '****'
  return str.slice(0, 4) + '****' + str.slice(-4)
}

function memKey(ctx) {
  const c = ctx || {}
  return String(c.uid || c.ownerUserId || '') + '|' + String(c.botAppId || '')
}

function queryOf(ctx) {
  const c = ctx || {}
  const q = { botAppId: String(c.botAppId || '') }
  if (c.uid || c.ownerUserId) q.ownerUserId = String(c.uid || c.ownerUserId || '')
  return q
}

/** 读取原始记录（含明文，仅服务端内部使用）。 */
async function read(db, ctx) {
  if (!(ctx && ctx.botAppId)) return null
  try {
    const row = await collOf(db)(COLLECTION).findOne(queryOf(ctx))
    if (row) return row
  } catch (e) { /* 落到内存兜底 */ }
  const m = MEMORY.get(memKey(ctx))
  return m || null
}

/** 只回掩码 / 非 secret 真值，绝不把明文 Key 送进渲染层。 */
function publicView(row, ctx) {
  const c = ctx || {}
  const values = (row && row.values) || {}
  const cards = SERVICE_CARDS.map(function (card) {
    const fields = card.fields.map(function (f) {
      const raw = String(values[f.key] || '')
      return {
        key: f.key, label: f.label, secret: !!f.secret, hint: f.hint,
        value: f.secret ? '' : raw,
        hasValue: !!raw,
        mask: f.secret ? maskKey(raw) : '',
        length: raw.length
      }
    })
    const missing = card.fields.filter(function (f) { return f.secret && !String(values[f.key] || '') })
      .map(function (f) { return f.label })
    return {
      id: card.id, name: card.name, desc: card.desc, usage: card.usage, color: card.color,
      fields: fields, complete: missing.length === 0, missing: missing
    }
  })
  return {
    botAppId: String(c.botAppId || ''),
    needBot: !(c && c.botAppId),
    cards: cards,
    city: String(values.AMAP_CITY || '') || DEFAULT_CITY,
    status: statusOf(row)
  }
}

/** 真值状态：给「同城状态」命令用，替换模板里写死的 ✅。 */
function statusOf(row) {
  const values = (row && row.values) || {}
  const out = {}
  for (const card of SERVICE_CARDS) {
    const missing = card.fields.filter(function (f) { return f.secret && !String(values[f.key] || '') })
      .map(function (f) { return f.label })
    out[card.id] = {
      configured: missing.length === 0,
      missing: missing,
      mask: card.fields.filter(function (f) { return f.secret })
        .map(function (f) { return maskKey(values[f.key]) })
        .filter(Boolean).join(' / ')
    }
  }
  out.city = String(values.AMAP_CITY || '') || DEFAULT_CITY
  return out
}

async function statusFor(db, ctx) {
  return statusOf(await read(db, ctx))
}

/**
 * 合并保存：单卡更新，留空不修改，显式 clear 才清空。
 * @returns {{error:string}|{row:object,changed:string[],cleared:string[]}}
 */
async function save(db, ctx, payload) {
  if (!(ctx && ctx.botAppId)) return { error: '未绑定激活机器人，无法保存服务密钥' }
  const p = payload || {}
  const card = CARD_BY_ID[String(p.card || '')]
  if (!card) return { error: '未知服务卡片：' + String(p.card || '') }

  const values = (p.values && typeof p.values === 'object') ? p.values : {}
  const clear = Array.isArray(p.clear) ? p.clear.map(String) : []
  const allowed = {}
  for (const f of card.fields) allowed[f.key] = true
  for (const k of Object.keys(values)) if (!allowed[k]) return { error: '字段「' + k + '」不属于卡片 ' + card.id }
  for (const k of clear) if (!allowed[k]) return { error: '清空字段「' + k + '」不属于卡片 ' + card.id }

  const old = await read(db, ctx)
  const next = Object.assign({}, (old && old.values) || {})
  const changed = []
  const cleared = []
  for (const f of card.fields) {
    if (Object.prototype.hasOwnProperty.call(values, f.key)) {
      const v = String(values[f.key] == null ? '' : values[f.key]).trim().slice(0, 256)
      if (v) { if (next[f.key] !== v) changed.push(f.key); next[f.key] = v }
    }
  }
  for (const k of clear) {
    if (next[k]) cleared.push(k)
    delete next[k]
  }

  const now = new Date()
  const row = Object.assign({}, old || {}, {
    ownerUserId: String(ctx.uid || ctx.ownerUserId || ''),
    botAppId: String(ctx.botAppId || ''),
    type: 'service_keys', values: next, _updateTime: now
  })
  const q = queryOf(ctx)
  let persisted = false
  try {
    const c = collOf(db)(COLLECTION)
    if (old && old._id) await c.updateOne(q, { $set: { values: next, _updateTime: now } })
    else {
      row._id = 'svc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      row._createTime = now
      await c.insertOne(row)
    }
    persisted = true
  } catch (e) {
    MEMORY.set(memKey(ctx), row)
  }
  return { row: row, changed: changed, cleared: cleared, persisted: persisted }
}

/** 供早报天气链读取：拿不到 Key 就返回空串，调用方保持原有免 key 真实源。 */
async function amapKeyFor(db, ctx) {
  const row = await read(db, ctx)
  return String((row && row.values && row.values.AMAP_KEY) || '')
}

/** 供百度识图链读取：缺 Key / 缺 Secret 一律返回空串，调用方 fail-closed 不假识别。 */
async function baiduKeysFor(db, ctx) {
  const row = await read(db, ctx)
  const values = (row && row.values) || {}
  return {
    apiKey: String(values.BAIDU_API_KEY || ''),
    secretKey: String(values.BAIDU_SECRET_KEY || ''),
    appId: String(values.BAIDU_APP_ID || '')
  }
}

/** 供天气 / 状态命令读取：没配过就用城市默认值。 */
async function cityFor(db, ctx) {
  const row = await read(db, ctx)
  return String((row && row.values && row.values.AMAP_CITY) || '') || DEFAULT_CITY
}

module.exports = {
  COLLECTION, SERVICE_CARDS, CARD_BY_ID, FIELD_INDEX, ALL_KEYS, DEFAULT_CITY,
  maskKey, read, publicView, statusOf, statusFor, save, amapKeyFor, baiduKeysFor, cityFor
}
