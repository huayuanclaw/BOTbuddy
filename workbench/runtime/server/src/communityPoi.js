/**
 * 桌面自托管后端 ·「同城助手 → 外卖 / 便民 / 导航 / 今天吃什么」高德 POI 附近搜索
 * ─────────────────────────────────────────────────────────────────────
 * 对齐：cloudfunctions/qq-bot-webhook/index.js
 *   · 3147-3210 _communityPoi            高德 place/around 3km 距离排序 + place/text 回退
 *   · 3136 _haversineKm                  两点直线距离
 *   · 3143 _FOOD_KW_MAP / 2507 _FOOD_POI 外卖菜系 → 高德搜索词
 *   · 2500-2506 _SERVICE_POI             便民服务 → 高德搜索词
 *   · 2778 _amapWebUrl                   高德 Web 搜索链接（center 精确定位）
 *
 * 事故背景（2026-11-21，用户截图）：
 *   本地 server 此前只迁移了「定位」（communityLoc.js 真地理编码 + 位置持久化），
 *   但「外卖 火锅 / 便民服务 / 保洁 / 导航到 X / 今天吃什么」仍命中 commandDefs
 *   里写死的**静态说明卡**（「此命令为动态功能…先发定位…」），发什么都是那张卡，
 *   定位后也不返回任何附近商家。云端 webhook 的 _communityPoi 从来没迁到本地。
 *
 * 现在：这些指令由本模块真读本机 Key（serviceKeys.amapKeyFor）+ 本机位置
 *   （communityLoc.loadLoc，按 botAppId+openid 隔离）→ 真调高德 place/around
 *   3km 就近排序，无定位 / 附近无结果回退 place/text 全城搜索，返回真实 POI 列表。
 *
 * 铁律：
 *   ① 不编造商家：无 Key / 上游失败 / 0 结果一律如实说明，绝不拿示例店名冒充。
 *   ② 明文 Key 绝不进回复文案 / 日志（scrub 统一替换）。
 *   ③ 归属只按 {botAppId, openid|groupOpenid}，缺身份不跨用户串位置（复用 loadLoc）。
 *   ④ 只接管明确指令（整串 / 前缀词表），「外卖订餐 / 便民服务 / 便民菜单」这类
 *      二级菜单名一律不碰，仍走原静态键盘，绝不劫持既有交互。
 *   ⑤ 任何异常回退 null，让调用方继续原链路，绝不恶化线上。
 */
'use strict'

const feeds = require('./feeds')
const serviceKeys = require('./serviceKeys')
const communityLoc = require('./communityLoc')

const AMAP_BASE = 'https://restapi.amap.com/v3'
const AMAP_WEB = 'https://uri.amap.com/search'
const DEFAULT_CITY = '上海'
const TIMEOUT_MS = 8000
const RADIUS = '3000'
const MAX_POI = 10

// 外卖菜系 → 高德搜索词（云端 _FOOD_KW_MAP 逐字一致）
const FOOD_KW_MAP = {
  '火锅': '火锅', '奶茶': '奶茶店', '日料': '日本料理', '中餐': '中餐厅',
  '西餐': '西餐厅', '快餐': '快餐', '小吃': '小吃', '烧烤': '烧烤',
  '甜品': '甜品', '披萨': '披萨', '寿司': '寿司', '炸鸡': '炸鸡',
  '咖啡': '咖啡', '面馆': '面馆', '小龙虾': '小龙虾', '粥': '粥'
}
// 外卖命令按钮里的菜系词（云端 _FOOD_POI 逐字一致）
const FOOD_POI = ['火锅', '烧烤', '奶茶', '咖啡', '面馆', '甜品', '披萨', '寿司', '炸鸡', '快餐', '小龙虾', '粥']
// 便民服务 → 高德搜索词（云端 _SERVICE_POI 逐字一致）
const SERVICE_POI = {
  '保洁': '保洁服务', '维修': '家电维修', '开锁': '开锁换锁',
  '家政': '家政服务', '搬家': '搬家公司', '家电清洗': '家电清洗',
  '通下水道': '管道疏通', '修空调': '空调维修', '清洗空调': '空调清洗'
}
// 不接管的二级菜单名：这些要显示原静态子菜单键盘，不能被当成 POI 关键词
const KEEP_MENU = new Set(['外卖订餐', '外卖菜单', '便民服务', '便民菜单', '服务列表', '附近美食菜单'])

function clean(text) {
  let s = String(text == null ? '' : text)
    .replace(/<@!?\d+>/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/^\/+/, '')
    .replace(/^@[^\s]+\s*/, '')
  return s.replace(/\s+/g, ' ').trim()
}

function scrub(s, key) {
  const out = String(s == null ? '' : s)
  return key ? out.split(key).join('***') : out
}

/**
 * 指令解析：只认明确的附近搜索指令，返回 {kind, keyword} 或 null。
 *  must be 整串 / 白名单词表匹配，绝不前缀包含匹配劫持自然语言。
 */
function parse(text) {
  const raw = clean(text)
  if (!raw || KEEP_MENU.has(raw)) return null

  // 今天吃什么 / 推荐美食 → 随机附近美食
  if (raw === '今天吃什么' || raw === '推荐美食') return { kind: 'food', keyword: '美食', random: true }

  // 外卖 / 外卖 火锅（含 button data='外卖 火锅'）
  if (raw === '外卖') return { kind: 'food', keyword: '美食' }
  let m = raw.match(/^外卖\s+(.+)$/)
  if (m) {
    const kw = String(m[1] || '').trim()
    if (!kw) return null
    return { kind: 'food', keyword: kw, mapped: FOOD_KW_MAP[kw] || kw }
  }

  // 导航到 X / 导航 X / 怎么去 X
  m = raw.match(/^(?:导航到|导航|怎么去)\s+(.+)$/)
  if (m) {
    const kw = String(m[1] || '').trim()
    if (kw) return { kind: 'nav', keyword: kw, mapped: kw }
  }

  // 便民 X（X 为服务名或泛词）
  m = raw.match(/^便民\s+(.+)$/)
  if (m) {
    const kw = String(m[1] || '').trim()
    if (!kw) return null
    return { kind: 'service', keyword: kw, mapped: SERVICE_POI[kw] || kw }
  }

  // 具体便民服务名（按钮 data：保洁 / 维修 / 开锁 …）
  if (SERVICE_POI[raw]) return { kind: 'service', keyword: raw, mapped: SERVICE_POI[raw] }

  return null
}

function haversineKm(lng1, lat1, lng2, lat2) {
  const R = 6371, rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.sqrt(a))
}

/** 高德 Web 版搜索链接：有坐标时 center 精确落到用户附近，否则 city 限定 */
function amapWebUrl(keyword, city, coord) {
  const qs = 'keyword=' + encodeURIComponent(keyword)
  if (coord && /^[0-9.,-]+$/.test(String(coord))) {
    return AMAP_WEB + '?' + qs + '&center=' + encodeURIComponent(String(coord)) + '&callnative=0'
  }
  return AMAP_WEB + '?' + qs + '&city=' + encodeURIComponent(String(city || DEFAULT_CITY)) + '&callnative=0'
}

/** 高德 REST JSON：失败 / 非 JSON / status!=1 都如实返回，不抛异常给上层 */
async function amap(key, path, params) {
  const qs = Object.keys(params || {})
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
    .join('&')
  const url = AMAP_BASE + path + '?' + qs + '&key=' + encodeURIComponent(key)
  const r = await feeds.httpGet(url, { Accept: 'application/json' }, TIMEOUT_MS)
  let j = null
  try { j = JSON.parse(r && r.body) } catch (e) { j = null }
  if (!j) return { status: '0', info: '高德返回非 JSON（HTTP ' + String((r && r.status) || 0) + '）', pois: [] }
  return j
}

function poiRow(p, origin) {
  const loc = String(p.location || '')
  const c = loc.split(',')
  let dist = null
  if (origin && c.length === 2 && !isNaN(parseFloat(c[0])) && !isNaN(parseFloat(c[1]))) {
    dist = haversineKm(origin[0], origin[1], parseFloat(c[0]), parseFloat(c[1]))
  }
  return {
    name: String(p.name || ''),
    address: String(p.address || ((p.pname || '') + (p.cityname || '') + (p.adname || ''))),
    tel: String(p.tel || ''),
    dist: dist
  }
}

function btn(id, label, data, enter, type) {
  return {
    id: id,
    render_data: { label: String(label), visited_label: String(label), style: 1 },
    action: {
      type: (type == null ? 2 : type),   // 0=链接按钮(高德查看)、2=指令按钮；勿用 `||2`，会把 0 吞掉
      permission: { type: 2 },
      unsupport_tips: '请更新QQ版本以使用此功能',
      data: String(data),
      enter: enter !== false,
      reply: false
    }
  }
}
function kb(rows) { return { content: { rows: rows } } }

function noKeyMd() {
  return '🧭 附近搜索未配置：请在「AI 助手 → 第三方 API Keys → 高德地图 API 配置」保存 API Key 后再试。\n本机不会编造商家或坐标。'
}
function usageMd(kind) {
  if (kind === 'nav') return '🧭 用法：导航到 地点关键词（如「导航到 上海人民广场」）'
  if (kind === 'service') return '🔧 用法：便民 服务名（如「便民 保洁」），或直接发「保洁 / 维修 / 开锁」'
  return '🍜 用法：外卖 菜系（如「外卖 火锅」「外卖 奶茶」）'
}

/**
 * 附近搜索主流程：真 Key + 真位置 + 真高德 POI。
 * @returns {Promise<null|{content, keyboard, source, pois, loc, coord, keyword, kind}>}
 */
async function resolve(db, text, ctx) {
  const q = parse(text)
  if (!q) return null

  let key = ''
  try { key = await serviceKeys.amapKeyFor(db, ctx) } catch (e) { key = '' }
  if (!key) return { content: noKeyMd(), source: 'community_poi:no_key', keyboard: null }

  let loc = null
  try { loc = await communityLoc.loadLoc(db, ctx) } catch (e) { loc = null }
  const coord = (loc && /^[0-9.,-]+$/.test(String(loc.location || ''))) ? String(loc.location) : ''
  const city = (loc && (loc.city || loc.cityName)) || DEFAULT_CITY
  const origin = coord ? coord.split(',').map(Number) : null
  const mapped = q.mapped || q.keyword

  let pois = []
  let nearTried = false
  try {
    // ① 有坐标：place/around 就近 3km 搜索，按距离排序
    if (origin && origin.length === 2 && origin.every((n) => !isNaN(n))) {
      nearTried = true
      const data = await amap(key, '/place/around', {
        keywords: mapped, location: coord, radius: RADIUS, offset: '10', page: '1', extensions: 'all'
      })
      if (String(data.status) === '1' && Array.isArray(data.pois) && data.pois.length) {
        pois = data.pois.map((p) => poiRow(p, origin))
          .filter((p) => p.name)
          .sort((a, b) => (a.dist == null ? 1e9 : a.dist) - (b.dist == null ? 1e9 : b.dist))
      }
    }

    // ② 无坐标 / 附近无结果：place/text 全城文本搜索兜底
    if (!pois.length) {
      const data = await amap(key, '/place/text', {
        keywords: mapped, city: city, offset: '10', page: '1', extensions: 'all'
      })
      if (String(data.status) !== '1') {
        return {
          content: '🧭 高德查询失败：' + scrub(String(data.info || '未知错误'), key) +
            '\n💡 数据来源：高德地图（未取得结果，不编造商家）',
          source: 'community_poi:api_fail', keyboard: null
        }
      }
      if (!Array.isArray(data.pois) || !data.pois.length) {
        return {
          content: '🧭 未找到「' + q.keyword + '」相关的地点' +
            (coord ? '' : '\n💡 先发「定位 详细地址」可按附近 3km 排序（本机不会编造附近商家）'),
          source: 'community_poi:empty', keyboard: null
        }
      }
      pois = data.pois.map((p) => poiRow(p, null)).filter((p) => p.name)
    }
  } catch (e) {
    return {
      content: '🧭 附近搜索异常：' + scrub(String((e && e.message) || e), key) +
        '\n💡 数据来源：高德地图（未取得结果，不编造商家）',
      source: 'community_poi:error', keyboard: null
    }
  }

  if (!pois.length) {
    return {
      content: '🧭 未找到「' + q.keyword + '」相关的地点\n💡 数据来源：高德地图（不编造商家）',
      source: 'community_poi:empty', keyboard: null
    }
  }

  const top = pois.slice(0, MAX_POI)
  const icon = q.kind === 'food' ? '🍜' : (q.kind === 'nav' ? '🧭' : '🔧')
  const title = q.kind === 'food'
    ? (q.keyword === '美食' ? '附近美食' : q.keyword + '推荐')
    : q.keyword
  const nearTag = coord ? '（附近 3km · 按距离）' : '（' + city + ' · 全城搜索）'
  const lines = top.map((p, i) => {
    const dist = p.dist != null ? '📏 ' + p.dist.toFixed(2) + 'km' : '📏 距离未知'
    const tel = p.tel ? '  📞 ' + p.tel : ''
    return (i + 1) + '. **' + p.name + '**\n   📍 ' + (p.address || '—') + '\n   ' + dist + tel
  })
  const tip = (q.kind === 'food' && !q.random)
    ? '\n\n💡 切换菜系：发 `外卖 火锅` / `外卖 奶茶` / `外卖 日料`'
    : ''
  const content = icon + ' **' + title + '**' + nearTag + '（共 ' + top.length + ' 家）\n\n' +
    lines.join('\n') + tip + '\n\n💡 数据来源：高德地图' +
    (coord ? '' : '\n💡 发「定位 详细地址」可按附近 3km 排序')

  const viewUrl = amapWebUrl(mapped, city, coord)
  const keyboard = kb([{
    buttons: [
      btn('cp_amap_view', '🗺 高德查看', viewUrl, true, 0),
      btn('cp_again', q.kind === 'food' ? '🍜 外卖订餐' : (q.kind === 'nav' ? '🧭 导航' : '🔧 便民服务'),
        q.kind === 'food' ? '外卖' : (q.kind === 'nav' ? '导航到 ' : '便民服务'), false),
      btn('cp_home', '🏠 返回主菜单', '同城助手', true)
    ]
  }])

  return {
    content: content,
    keyboard: keyboard,
    source: nearTried && pois.length ? 'community_poi:around' : 'community_poi:text',
    pois: top, loc: loc, coord: coord, keyword: q.keyword, kind: q.kind
  }
}

/**
 * 同城助手主菜单状态行：对齐云端 webhook index.js:5581
 *   '📊 状态: 高德=✅ 百度=❌ 快递=✅ H5=❌'
 * 前三项读本机 serviceKeys 真值（与「同城状态」命令同源 statusFor），
 * H5 本地服务卡片体系未接入（usage 已如实说明无快递100 H5 上游），恒 ❌。
 * 无配置 / 读库失败一律按未配置（❌），fail-closed 不假装成功。
 * @returns {Promise<string>}
 */
async function statusLine(db, ctx) {
  let st = null
  try { st = await serviceKeys.statusFor(db, ctx) } catch (e) { st = null }
  const yes = (v) => (v ? '✅' : '❌')
  const amap = !!(st && st.amap && st.amap.configured)
  const baidu = !!(st && st.baidu && st.baidu.configured)
  const kuaidi = !!(st && st.kuaidi && st.kuaidi.configured)
  return '📊 状态: 高德=' + yes(amap) + ' 百度=' + yes(baidu) + ' 快递=' + yes(kuaidi) + ' H5=❌'
}

module.exports = {
  AMAP_BASE, AMAP_WEB, MAX_POI, RADIUS,
  FOOD_KW_MAP, FOOD_POI, SERVICE_POI, KEEP_MENU,
  clean, scrub, parse, haversineKm, amapWebUrl, amap, poiRow,
  noKeyMd, usageMd, resolve, statusLine
}
