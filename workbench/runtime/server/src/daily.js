// 每日早报构建器（订阅中心 · daily 子页）
//
// 内容来源分三类，**每类都在返回里标明来源**，绝不把「取不到」说成「今天没有」：
//   ① 真实抓取：天气（open-meteo，免 key）、要闻（新浪滚动新闻 JSON）
//   ② 本地算法：日期 / 农历 / 星期 / 倒计时 / 幸运（按日期确定性生成，同一天同一结果）
//   ③ 内置内容库：一言 / 诗词 / 段子 / 成语 / 冷知识 …（由云函数词库自动抽取，见 daily-pools.js）
//
// 🚨 与云端的一处**故意不同**（已在本文件与 README 记录）：云端 `_dailyWeather` 抓取失败时
//    会按「城市+日期」伪造一份「模拟天气」并当成真实天气展示。那等于让用户照着假温度穿衣。
//    此处失败就如实返回 err，正文里写「天气获取失败：<原因>」，绝不编温度。
//
// 🚨 另一处修复：云端 `_solarToLunar` 的 day 少 1（春节会显示成「正月初十」），
//    本文件的 solarToLunar 用经典算法重写，已用 2024/2025/2026 春节、2025 闰六月、2026 端午校验。
const pools = require('./daily-pools')
const feeds = require('./feeds')
const showapiDaily = require('./showapiDaily')
const MAX_SHOWAPI_MODULES = 4   // 单次早报最多查几个在线插件（共享 AppKey 额度 + 6.5s/次超时）

const LI = pools._LUNAR_INFO
const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
const MODULE_META = {
  date: { icon: '📅', label: '日期农历', category: '基础', def: true },
  greeting: { icon: '🌞', label: '早安问候', category: '基础', def: true },
  weather: { icon: '🌤️', label: '天气', category: '基础', def: true },
  quote: { icon: '💬', label: '每日一言', category: '人文', def: true },
  news: { icon: '📰', label: '今日要闻', category: '资讯', def: false },
  poem: { icon: '📜', label: '每日诗词', category: '人文', def: false },
  joke: { icon: '😂', label: '每日段子', category: '娱乐', def: false },
  history: { icon: '📚', label: '历史上的今天', category: '资讯', def: false },
  lucky: { icon: '🍀', label: '今日幸运', category: '娱乐', def: false },
  countdown: { icon: '⏰', label: '倒计时', category: '工具', def: false },
  activity: { icon: '📊', label: '群活跃', category: '工具', def: false },
  chatter: { icon: '🗣️', label: '群话痨榜', category: '工具', def: false },
  idiom: { icon: '🔤', label: '每日成语', category: '人文', def: false },
  english: { icon: '🔡', label: '每日英语', category: '人文', def: false },
  almanac: { icon: '📿', label: '黄历宜忌', category: '工具', def: false },
  trivia: { icon: '🧠', label: '每日冷知识', category: '资讯', def: false },
  tips: { icon: '💡', label: '生活妙招', category: '娱乐', def: false },
  health: { icon: '❤️', label: '健康提示', category: '生活', def: false },
  motivation: { icon: '🔥', label: '每日励志', category: '生活', def: false },
  festival: { icon: '🎉', label: '今日节日', category: '生活', def: false },
  movie: { icon: '🎬', label: '影视推荐', category: '娱乐', def: false },
  book: { icon: '📖', label: '好书推荐', category: '人文', def: false },
  recipe: { icon: '🍜', label: '今日菜谱', category: '生活', def: false },
  riddle: { icon: '🧠', label: '脑筋急转弯', category: '娱乐', def: false },
  fitness: { icon: '💪', label: '健身打卡', category: '生活', def: false },
  horoscope: { icon: '♈', label: '星座运势', category: '娱乐', def: false },
  flower: { icon: '🌸', label: '花语花识', category: '花卉', def: false },
  dailyflower: { icon: '🌷', label: '每日一花', category: '花卉', def: false },
  plantcare: { icon: '🌿', label: '养护知识', category: '花卉', def: false },
}
// 插件中心的 15 个 ShowAPI 在线插件作为「在线插件」组进入同一张模块表：
// 模块选择器（daily_report2/get）自动拿到它们，不需要另写一套前端表单。
// def:false ⇒ 不打勾，存量任务的模块列表一个不变。
Object.assign(MODULE_META, showapiDaily.metaOf())
const TEMPLATES = [
  { key: 'simple', label: '简约' }, { key: 'card', label: '卡片' }, { key: 'literary', label: '文艺' },
  { key: 'tech', label: '科技' }, { key: 'business', label: '商务' }, { key: 'cute', label: '可爱' },
  { key: 'minimal', label: '极简' },
]
const CITIES = ['北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '西安', '南京', '重庆', '苏州', '天津', '长沙', '青岛']

// ── 农历（修正版：day 必须 +1；isLeap 需在循环后按闰月位置回收）──
function lYearDays(y) { let s = 348; for (let i = 0x8000; i > 0x8; i >>= 1) s += (LI[y - 1900] & i) ? 1 : 0; return s + leapDays(y) }
function leapMonth(y) { return LI[y - 1900] & 0xf }
function leapDays(y) { return leapMonth(y) ? ((LI[y - 1900] & 0x10000) ? 30 : 29) : 0 }
function monthDays(y, m) { return (LI[y - 1900] & (0x10000 >> m)) ? 30 : 29 }
function solarToLunar(y, m, d) {
  // 🚨 用 Date.UTC：本地时区下 new Date(1900,0,31) 带 +08:00 偏移，跨时区会差一整天
  const base = Date.UTC(1900, 0, 31)
  const obj = Date.UTC(y, m - 1, d)
  let offset = Math.floor((obj - base) / 86400000)
  let temp = 0, i
  for (i = 1900; i < 2100 && offset > 0; i++) { temp = lYearDays(i); offset -= temp }
  if (offset < 0) { offset += temp; i-- }
  const year = i
  const leap = leapMonth(year)
  let isLeap = false
  let month = 1
  for (let k = 1; k <= 12; k++) {
    if (leap > 0 && k === leap + 1 && !isLeap) { k--; isLeap = true; temp = leapDays(year) } else temp = monthDays(year, k)
    if (isLeap && k === leap + 1) isLeap = false
    offset -= temp
    if (offset <= 0) { month = k; break }
  }
  // 闰月导致下标重叠：offset 正好落 0 且停在闰月位上时要把它归位
  if (offset === 0 && leap > 0 && i === leap + 1) {
    if (isLeap) isLeap = false
    else { isLeap = true; month-- }
  }
  if (offset < 0) offset += temp
  return { year: year, month: month, day: offset + 1, isLeap: isLeap }
}
function lunarStr(date) {
  try {
    const L = solarToLunar(date.getFullYear(), date.getMonth() + 1, date.getDate())
    const mn = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊']
    const d1 = ['初', '十', '廿', '卅'], d2 = ['十', '一', '二', '三', '四', '五', '六', '七', '八', '九']
    let mName = mn[(L.month - 1) % 12] + '月'
    if (L.isLeap) mName = '闰' + mName
    let dName
    if (L.day <= 10) dName = L.day === 10 ? '初十' : d1[0] + d2[L.day]
    else if (L.day < 20) dName = d1[1] + d2[L.day - 10]
    else if (L.day === 20) dName = '二十'
    else if (L.day < 30) dName = d1[2] + d2[L.day - 20]
    else dName = L.day === 30 ? '三十' : d1[3]
    const zodiac = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'][(L.year - 4) % 12]
    return '农历' + mName + dName + ' · ' + zodiac + '年'
  } catch (e) { return '' }
}

// ── 北京时间（不依赖运行环境时区）──
function bjNow() { return new Date(Date.now() + 8 * 3600 * 1000) }
function bjDateStr(d) {
  const p = function (n) { return String(n).padStart(2, '0') }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
}
function dayIndex() { return Math.floor((Date.now() + 8 * 3600 * 1000) / 86400000) }

// 确定性轮转：同一天同一模块永远同一条（不能用 Math.random，否则预览与实际发送不一致）
function pick(pool, offset) {
  const arr = Array.isArray(pool) ? pool : []
  if (!arr.length) return null
  return arr[(dayIndex() + (offset || 0)) % arr.length]
}

// ── 天气：open-meteo（真实，免 key）。失败如实返回 err，绝不伪造 ──
const WCODE = {
  0: { text: '晴', icon: '☀️' }, 1: { text: '大部晴朗', icon: '🌤️' }, 2: { text: '局部多云', icon: '⛅' }, 3: { text: '阴', icon: '☁️' },
  45: { text: '雾', icon: '🌫️' }, 48: { text: '雾凇', icon: '🌫️' },
  51: { text: '小毛毛雨', icon: '🌦️' }, 53: { text: '毛毛雨', icon: '🌦️' }, 55: { text: '大毛毛雨', icon: '🌧️' },
  61: { text: '小雨', icon: '🌦️' }, 63: { text: '中雨', icon: '🌧️' }, 65: { text: '大雨', icon: '🌧️' },
  71: { text: '小雪', icon: '🌨️' }, 73: { text: '中雪', icon: '🌨️' }, 75: { text: '大雪', icon: '❄️' },
  80: { text: '阵雨', icon: '🌦️' }, 81: { text: '强阵雨', icon: '🌧️' }, 82: { text: '暴雨', icon: '⛈️' },
  95: { text: '雷阵雨', icon: '⛈️' }, 96: { text: '雷阵雨伴冰雹', icon: '⛈️' }, 99: { text: '强雷暴', icon: '⛈️' },
}
function suggestOf(t, rain) {
  if (rain >= 60) return '降水概率高，出门带伞'
  if (t >= 30) return '天气偏热，注意补水防晒'
  if (t <= 5) return '气温偏低，注意保暖'
  if (rain >= 30) return '可能下雨，备把折叠伞更稳妥'
  return '天气舒适，适合户外活动'
}
// ── 高德地图：地理编码 + 实况天气（第三方服务密钥的真实消费点）──
// 有 AMAP_KEY 时优先走高德；任何失败都自动回退 open-meteo（免 Key 真实源），
// 降级原因写进 diag，绝不把回退结果冒充高德结果。无 Key 时行为与旧版完全一致。
function scrubKey(s, key) {
  const str = String(s == null ? '' : s)
  const k = String(key || '').trim()
  return k ? str.split(k).join('***') : str
}
function iconOfAmap(text) {
  const t = String(text || '')
  if (t.indexOf('雷') >= 0) return '⛈️'
  if (t.indexOf('雪') >= 0) return '❄️'
  if (t.indexOf('雨') >= 0) return '🌧️'
  if (t.indexOf('雾') >= 0 || t.indexOf('霾') >= 0) return '🌫️'
  if (t.indexOf('阴') >= 0) return '☁️'
  if (t.indexOf('云') >= 0) return '⛅'
  if (t.indexOf('晴') >= 0) return '☀️'
  return '🌡️'
}
async function amapGeocode(key, city) {
  const t0 = Date.now()
  const k = String(key || '').trim()
  const name = String(city || '').trim()
  if (!k) return { ok: false, err: '缺少高德 API Key' }
  if (!name) return { ok: false, err: '缺少待查询城市' }
  const u = 'https://restapi.amap.com/v3/geocode/geo?output=JSON&key=' + encodeURIComponent(k) + '&address=' + encodeURIComponent(name)
  const r = await feeds.httpGet(u, { Accept: 'application/json' }, 5000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  if (!j) return { ok: false, err: '高德地理编码返回非 JSON（HTTP ' + ((r && r.status) || 0) + '）' }
  if (String(j.status) !== '1') {
    return { ok: false, err: scrubKey('高德返回 ' + String(j.info || '未知错误') + '（infocode ' + String(j.infocode || '') + '）', k) }
  }
  const g = j.geocodes && j.geocodes[0]
  if (!g || !g.location) return { ok: false, err: '高德地理编码没有返回坐标' }
  return {
    ok: true, address: String(g.formatted_address || name),
    location: String(g.location), adcode: String(g.adcode || ''),
    ms: Date.now() - t0
  }
}
async function amapWeatherOf(city, key) {
  const name = String(city || '').trim() || '北京'
  const geo = await amapGeocode(key, name)
  if (!geo.ok) return { ok: false, city: name, err: geo.err }
  const u = 'https://restapi.amap.com/v3/weather/weatherInfo?output=JSON&extensions=base&key=' +
    encodeURIComponent(String(key || '').trim()) + '&city=' + encodeURIComponent(geo.adcode || name)
  const r = await feeds.httpGet(u, { Accept: 'application/json' }, 5000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  if (!j) return { ok: false, city: name, err: '高德天气返回非 JSON（HTTP ' + ((r && r.status) || 0) + '）' }
  if (String(j.status) !== '1') return { ok: false, city: name, err: scrubKey('高德天气返回 ' + String(j.info || '未知错误'), key) }
  const live = j.lives && j.lives[0]
  if (!live) return { ok: false, city: name, err: '高德天气没有返回实况数据' }
  const text = String(live.weather || '未知天气')
  const n = Math.round(Number(live.temperature))
  const t = isFinite(n) ? n : 0
  return {
    ok: true, city: geo.address || name, text: text, icon: iconOfAmap(text),
    temp: t + '°C', high: t + '°C', low: t + '°C', rain: 0,
    suggestion: suggestOf(t, 0), source: 'amap',
    humidity: String(live.humidity || ''), wind: String(live.winddirection || '') + '风 ' + String(live.windpower || '') + '级',
    diag: ['高德基础实况不含降水概率与最高/最低温，按当前温度呈现']
  }
}
async function weatherOf(city, opts) {
  const name = String(city || '北京').trim() || '北京'
  const diag = []
  const amapKey = String((opts && opts.amapKey) || '').trim()
  if (amapKey) {
    try {
      const a = await amapWeatherOf(name, amapKey)
      if (a.ok) return a
      diag.push('高德天气不可用：' + a.err + ' → 已回退 open-meteo')
    } catch (e) {
      diag.push('高德天气异常：' + scrubKey(String((e && e.message) || e), amapKey) + ' → 已回退 open-meteo')
    }
  }
  try {
    const g = await feeds.httpGet('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) + '&count=1&language=zh&format=json', { Accept: 'application/json' }, 5000)
    let gj = null
    try { gj = JSON.parse(g.body) } catch (e) { gj = null }
    const hit = gj && Array.isArray(gj.results) && gj.results[0]
    if (!hit) return { ok: false, city: name, err: '找不到城市「' + name + '」（HTTP ' + ((g && g.status) || 0) + '）', diag: diag }
    const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + hit.latitude + '&longitude=' + hit.longitude +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
      '&timezone=Asia%2FShanghai&forecast_days=1'
    const r = await feeds.httpGet(u, { Accept: 'application/json' }, 5000)
    let j = null
    try { j = JSON.parse(r.body) } catch (e) { j = null }
    const d = j && j.daily
    if (!d || !Array.isArray(d.temperature_2m_max) || !d.temperature_2m_max.length) {
      return { ok: false, city: name, err: '天气接口未返回预报（HTTP ' + ((r && r.status) || 0) + '）', diag: diag }
    }
    const code = Number(d.weather_code && d.weather_code[0])
    const w = WCODE[code] || { text: '未知天气(code ' + code + ')', icon: '🌡️' }
    const tmax = Math.round(Number(d.temperature_2m_max[0]))
    const tmin = Math.round(Number(d.temperature_2m_min[0]))
    const rain = Number((d.precipitation_probability_max || [])[0] || 0)
    return {
      ok: true, city: name, code: code, text: w.text, icon: w.icon,
      temp: tmin + '~' + tmax + '°C', high: tmax + '°C', low: tmin + '°C',
      rain: rain, suggestion: suggestOf(tmax, rain),
      source: 'open-meteo', diag: diag,
    }
  } catch (e) {
    return { ok: false, city: name, err: String((e && e.message) || e), diag: diag }
  }
}

// ── 要闻：新浪滚动新闻（真实）──
async function newsOf(n) {
  const want = Math.max(1, Math.min(10, Number(n) || 5))
  const r = await feeds.httpGet('https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2509&num=' + (want * 3) + '&page=1', { Accept: 'application/json' }, 6000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  if (!j) return { ok: false, items: [], err: '新闻源返回非 JSON（HTTP ' + ((r && r.status) || 0) + '）' }
  const rows = (j.result && j.result.data) || []
  const items = rows.slice(0, want).map(function (x) { return feeds.stripTags(x && x.title) }).filter(Boolean)
  if (!items.length) return { ok: false, items: [], err: '新闻源未返回条目' }
  return { ok: true, items: items, source: 'sina-roll' }
}

// ── 群活跃 / 话痨榜：需要群消息统计，桌面端暂无该数据源 ⇒ 如实标注未接入 ──
function activityOf() { return null }

// ── 各模块内容构建 ──
async function buildModules(opts) {
  const o = opts || {}
  const mods = Array.isArray(o.modules) && o.modules.length ? o.modules : ['date', 'weather']
  const date = bjNow()
  const out = {}
  const has = function (k) { return mods.indexOf(k) >= 0 }
  const iso = bjDateStr(date)
  const wd = '星期' + DAY_LABEL[date.getUTCDay()]

  if (has('date')) out.date = { date: iso, weekday: wd, lunar: lunarStr(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())) }
  if (has('greeting')) out.greeting = pick(pools._GREETINGS, 0)
  if (has('weather')) {
    const w = await weatherOf(o.city, { amapKey: o.amapKey })
    // 降级原因跟随失败态一起返回，便于日志/预览说清「为什么换源」。
    out.weather = w.ok ? w : { ok: false, city: w.city, err: w.err, diag: w.diag || [] }
  }
  if (has('quote')) out.quote = pick(pools._QUOTES, 1)
  if (has('poem')) out.poem = pick(pools._POEMS, 2)
  if (has('joke')) out.joke = pick(pools._JOKES, 3)
  if (has('idiom')) out.idiom = pick(pools._IDIOMS, 4)
  if (has('english')) out.english = pick(pools._ENGLISH, 5)
  if (has('almanac')) out.almanac = pick(pools._ALMANAC, 6)
  if (has('trivia')) out.trivia = pick(pools._TRIVIA, 7)
  if (has('tips')) out.tips = pick(pools._TIPS, 8)
  if (has('health')) out.health = pick(pools._HEALTH_TIPS, 9)
  if (has('motivation')) out.motivation = pick(pools._MOTIVATIONS, 10)
  if (has('movie')) out.movie = pick(pools._MOVIES, 11)
  if (has('book')) out.book = pick(pools._BOOKS, 12)
  if (has('recipe')) out.recipe = pick(pools._RECIPES, 13)
  if (has('riddle')) out.riddle = pick(pools._RIDDLES, 14)
  if (has('fitness')) out.fitness = pick(pools._FITNESS, 15)
  if (has('flower')) out.flower = pick(pools._FLOWERS, 16)
  if (has('dailyflower')) out.dailyflower = pick(pools._FLOWERS, 17)
  if (has('plantcare')) {
    const pc = pick(pools._PLANTCARE, 18)
    out.plantcare = pc ? (typeof pc === 'string' ? pc : (pc.text || pc.tip || JSON.stringify(pc))) : null
  }
  if (has('lucky')) {
    out.lucky = {
      color: pick(pools._LUCKY_COLORS, 19),
      number: String(((dayIndex() % 9) + 1)),
      direction: pick(pools._LUCKY_DIRS, 20),
    }
  }
  if (has('horoscope')) {
    const sign = pick(pools._HOROSCOPE_SIGNS, 21)
    const fortune = pick(pools._HOROSCOPE_FORTUNE, 22)
    const seed = dayIndex()
    out.horoscope = {
      sign: sign, fortune: fortune,
      love: (seed % 5) + 1, career: ((seed >> 1) % 5) + 1, money: ((seed >> 2) % 5) + 1,
    }
  }
  if (has('festival')) {
    const f = pools._FESTIVALS || {}
    const key = iso.slice(5)
    out.festival = f[key] || f[iso] || ''
  }
  if (has('countdown')) {
    // 年内剩余天数 + 距周末：本地算，真实
    const y = date.getUTCFullYear()
    const endOfYear = Date.UTC(y, 11, 31)
    const today = Date.UTC(y, date.getUTCMonth(), date.getUTCDate())
    const leftDays = Math.round((endOfYear - today) / 86400000)
    const dow = date.getUTCDay()
    const toWeekend = (6 - dow + 7) % 7
    out.countdown = {
      weekendText: toWeekend === 0 ? '今天就是周六 🎉' : ('距周六还有 ' + toWeekend + ' 天'),
      yearEndText: y + ' 年还剩 ' + leftDays + ' 天',
    }
  }
  if (has('history')) {
    const h = pools._HISTORY_FALLBACK || {}
    const key = iso.slice(5)
    const arr = h[key] || []
    if (arr.length) out.history = arr
  }
  if (has('news')) {
    const nw = await newsOf(5)
    out.news = nw.ok ? nw.items : []
    if (!nw.ok) out._newsError = nw.err
  }
  if (has('activity') || has('chatter')) {
    // 群活跃统计依赖群消息记录，桌面端尚未接入该数据源 ⇒ 不产出（渲染层会如实提示）
    out._activityUnavailable = '群活跃 / 话痨榜需要群消息统计，当前机器人尚未接入消息记录'
  }
  // 在线插件模块：一次早报最多查 4 个，防 15 个全勾把共享 AppKey 的额度与耗时吃光。
  // 查询由调用方注入（走插件中心同一套受控 HTTP + 统一 AppKey），这里不认识明文凭据。
  const saAll = mods.filter(showapiDaily.isShowapiKey)
  if (saAll.length) {
    const saKeys = saAll.slice(0, MAX_SHOWAPI_MODULES)
    const q = typeof o.pluginQuery === 'function' ? o.pluginQuery : null
    out._showapi = await Promise.all(saKeys.map(async function (k) {
      const m = showapiDaily.BY_KEY[k]
      const row = { key: k, label: m.label, icon: m.icon, text: '', error: '' }
      if (!q) {
        row.error = '在线插件查询未接入（只在定时推送中执行）'
        return row
      }
      try {
        const r = await q({ pluginId: m.id, param: m.param, query: m.query, moduleKey: k, extra: m.extra })
        if (!r || !r.ok) {
          row.error = String((r && r.error) || '上游未给出原因')
          return row
        }
        const text = showapiDaily.textOf(r.result || ((r.data || {}).result))
        if (!text) {
          row.error = '上游返回为空，未编造在线内容'
          return row
        }
        row.text = text
      } catch (e) { row.error = String((e && e.message) || e) }
      return row
    }))
    if (saAll.length > saKeys.length) {
      out._showapiNote = '本次勾选了 ' + saAll.length + ' 个在线插件，按上限只查询前 ' + saKeys.length + ' 个（共享 AppKey 额度有限）'
    }
  }
  return out
}

// ── 渲染：把 data 转成分段（与云端 _dailyBuild 的分段口径一致）──
function toSections(data) {
  const s = []
  const push = function (label, lines) {
    const ls = (lines || []).filter(function (x) { return !!x })
    if (ls.length) s.push({ label: label, lines: ls })
  }
  if (data.date) push('📅 日期', [data.date.date + ' ' + data.date.weekday, data.date.lunar])
  if (data.greeting) push('🌞 早安问候', [data.greeting])
  if (data.weather) {
    if (data.weather.ok) {
      push('🌤️ ' + data.weather.city + '天气', [
        data.weather.icon + ' ' + data.weather.text + ' ' + data.weather.temp,
        '💡 ' + data.weather.suggestion,
      ])
    } else {
      // 🚨 取不到就说取不到（并给出原因），绝不编一个温度
      push('🌤️ ' + (data.weather.city || '') + '天气', ['⚠️ 天气获取失败：' + String(data.weather.err || '未知原因')])
    }
  }
  if (data.quote) push('💬 每日一言', ['「' + data.quote.text + '」', '—— ' + data.quote.author])
  if (data.news && data.news.length) push('📰 今日要闻', data.news.map(function (n, i) { return (i + 1) + '. ' + n }))
  if (data._newsError) push('📰 今日要闻', ['⚠️ 要闻获取失败：' + data._newsError])
  if (data.joke) push('😂 每日段子', [data.joke])
  if (data.history && data.history.length) push('📚 历史上的今天', data.history.slice(0, 8).map(function (h, i) { return (i + 1) + '. ' + h }))
  if (data.poem) push('📜 每日诗词', ['「' + data.poem.text + '」', '—— ' + data.poem.author])
  if (data.idiom) push('🔤 每日成语', ['【' + data.idiom.word + '】' + data.idiom.meaning])
  if (data.english) push('🔡 每日英语', [data.english.en, '🇨🇳 ' + data.english.zh])
  if (data.almanac) push('📿 黄历宜忌', ['宜：' + data.almanac.yi, '忌：' + data.almanac.ji])
  if (data.trivia) push('🧠 每日冷知识', [data.trivia])
  if (data.tips) push('💡 生活妙招', [data.tips])
  if (data.health) push('❤️ 健康提示', [data.health])
  if (data.motivation) push('🔥 每日励志', [data.motivation])
  if (data.festival) push('🎉 今日节日', [data.festival])
  if (data.lucky) push('🍀 今日幸运', ['颜色：' + data.lucky.color, '数字：' + data.lucky.number, '方位：' + data.lucky.direction])
  if (data.countdown) push('⏰ 倒计时', [data.countdown.weekendText, data.countdown.yearEndText])
  if (data._activityUnavailable) push('📊 群活跃', ['⚠️ ' + data._activityUnavailable])
  if (data.movie) push('🎬 影视推荐', ['《' + data.movie.name + '》 ' + data.movie.rating + '分（' + data.movie.type + '）'])
  if (data.book) push('📖 好书推荐', ['《' + data.book.name + '》 - ' + data.book.author, data.book.desc])
  if (data.recipe) push('🍜 今日菜谱', [data.recipe.name + '（' + data.recipe.difficulty + ' · ' + data.recipe.time + '）', data.recipe.desc])
  if (data.riddle) push('🧠 脑筋急转弯', ['Q：' + data.riddle.q, 'A：' + data.riddle.a])
  if (data.fitness) push('💪 健身打卡', [data.fitness.name + ' ' + data.fitness.count, data.fitness.desc])
  if (data.dailyflower) {
    const f = data.dailyflower
    push('🌷 每日一花', [
      f.name + (f.alias ? '（' + f.alias + '）' : '') + ' · ' + f.family,
      '🌱 花期：' + f.bloom + '　☀️ 光照：' + f.light,
      '💧 浇水：' + f.water,
      '💬 花语：' + f.meaning,
      '🌿 养护：' + f.care,
      '💡 ' + f.tip,
    ])
  }
  if (data.flower) push('🌸 花语花识', [data.flower.name + '：' + data.flower.meaning, '科属：' + data.flower.family + '　花期：' + data.flower.bloom, '💡 ' + data.flower.tip])
  if (data.plantcare) push('🌿 养护知识', [data.plantcare])
  if (data.horoscope) push('♈ 星座运势', [data.horoscope.sign + '：' + data.horoscope.fortune, '💗 爱情 ' + '⭐'.repeat(data.horoscope.love) + '  💼 事业 ' + '⭐'.repeat(data.horoscope.career) + '  💰 财运 ' + '⭐'.repeat(data.horoscope.money)])
  // 在线插件：正文原样来自本次真实查询；失败只写失败行，绝不拿本地词库顶替“在线内容”
  ;(data._showapi || []).forEach(function (r) {
    const lines = String(r.text || '').split(/\r?\n/).map(function (x) { return x.trim() }).filter(Boolean)
      .slice(0, 8).map(function (x) { return x.slice(0, 160) })
    if (r.error) lines.push('⚠️ ' + String(r.label || '在线插件') + '获取失败：' + String(r.error).slice(0, 120))
    push((r.icon || '🌐') + ' ' + (r.label || '在线插件'), lines)
  })
  if (data._showapiNote) push('🌐 在线插件', [data._showapiNote])
  return s
}

// ── 渲染 7 种模板（分隔符/前缀不同；正文行内容完全一致）──
function renderDaily(template, sections, customText, reportLabel) {
  const tpl = TEMPLATES.filter(function (t) { return t.key === template })[0] ? template : 'simple'
  const headMap = {
    simple: function () { return '☀️ 早安，今日早报' },
    card: function () { return '🗂️ 今日速览' },
    literary: function () { return '🌸 晨间小笺' },
    tech: function () { return '💻 daily-briefing' },
    business: function () { return '📈 今日简报' },
    cute: function () { return '🐣 早安呀～今日小报' },
    minimal: function () { return '今日' },
  }
  const body = []
  for (const sec of sections) {
    if (tpl === 'minimal') body.push(sec.label, sec.lines.join('\n'))
    else if (tpl === 'tech') {
      body.push('▌ ' + sec.label)
      for (const l of sec.lines) body.push('  ' + l)
      body.push('')
    } else if (tpl === 'business') {
      body.push('■ ' + sec.label)
      for (const l of sec.lines) body.push('   ' + l)
    } else if (tpl === 'literary') {
      body.push('· ' + sec.label)
      for (const l of sec.lines) body.push('　' + l)
      body.push('')
    } else if (tpl === 'card') {
      body.push('┌─ ' + sec.label)
      for (const l of sec.lines) body.push('│ ' + l)
      body.push('└─')
    } else if (tpl === 'cute') {
      body.push('✿ ' + sec.label)
      for (const l of sec.lines) body.push('　' + l)
    } else {
      body.push('【' + sec.label + '】')
      for (const l of sec.lines) body.push(l)
      body.push('')
    }
  }
  const parts = []
  parts.push(headMap[tpl]())
  if (reportLabel) parts.push('— ' + reportLabel + ' —')
  parts.push('')
  parts.push(body.join('\n').replace(/\n{3,}/g, '\n\n').trim())
  if (customText) { parts.push(''); parts.push(String(customText)) }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// 段落文本（前端「按模块复制」用）
function moduleLines(sections) {
  return (sections || []).map(function (s) { return { label: s.label, lines: s.lines.slice(), text: s.label + '\n' + s.lines.join('\n') } })
}

/**
 * 早报封面：必应「每日一图」真实直链（2026-12-10 实测 HTTP 200 / image/jpeg / 334KB）。
 *
 * 为什么不是随便找张图：卡片封面是公网 URL，QQ 服务器会自己去取，失效 / 非图片
 * 就直接不出图。这个接口一天一图、稳定可直取；取不到就返回空串（cli 侧出**无封面卡**，
 * 如实降级），绝不塞一张编造 / 失效的图进来。
 */
async function wallpaperOf() {
  try {
    const r = await feeds.httpGet(
      'https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN',
      { Accept: 'application/json' }, 5000)
    if (!r || Number(r.status) !== 200) return ''
    let j = null
    try { j = JSON.parse(r.body) } catch (e) { return '' }
    const u = j && j.images && j.images[0] && j.images[0].url
    if (typeof u !== 'string' || !u) return ''
    const full = /^https?:\/\//i.test(u) ? u : ('https://cn.bing.com' + (u.charAt(0) === '/' ? '' : '/') + u)
    return /^https:\/\//i.test(full) ? full : ''
  } catch (e) { return '' }
}

async function buildDaily(opts) {
  const o = opts || {}
  const mods = (Array.isArray(o.modules) && o.modules.length ? o.modules : ['date', 'weather'])
    .filter(function (k) { return !!MODULE_META[k] })
  const tpl = (o.template && TEMPLATES.filter(function (t) { return t.key === o.template })[0]) ? o.template : 'simple'
  const data = await buildModules({
    modules: mods, city: o.city || '北京', amapKey: o.amapKey,
    pluginQuery: o.pluginQuery
  })
  const sections = toSections(data)
  const text = renderDaily(tpl, sections, o.customText || '', o.label || '')
  const cover = await wallpaperOf()
  return { text: text, modules: mods, template: tpl, moduleData: data, sections: moduleLines(sections), cover: cover }
}

module.exports = {
  MODULE_META, TEMPLATES, CITIES, WCODE,
  solarToLunar, lunarStr, bjNow, bjDateStr,
  weatherOf, newsOf, buildModules, toSections, renderDaily, buildDaily, moduleLines, wallpaperOf,
  amapGeocode, amapWeatherOf, iconOfAmap, scrubKey,
}
