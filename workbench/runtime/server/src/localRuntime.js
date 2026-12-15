/**
 * 本地运行数据层 · Local Runtime Data
 * ─────────────────────────────────────────────────────────────
 * 背景（2026-11-07）：关联的「花卉小助手 / BOTbuddy 花园」小程序已停运。
 *   桌面自托管后端 server/src/data/commandDefs.js 里 221 条命令中，
 *   45 条回复模板带 {city}/{temp}/{topic}/… 占位符，另有 9 条把小程序时代的
 *   「花园状态 / 资产 / 商城 / 植物列表」写死成静态快照。
 *   这些模板原本由小程序云端填充，桌面端 qqGateway 第③层原样下发 ⇒
 *   QQ 里看到整屏花括号（天气、养护指南）或永远不变的第 3 块地枯萎。
 *
 * 本模块的职责：**由软件自身生成并维护上述底层数据**，不再依赖任何小程序。
 *   ① 基础真值：种子目录 / 花卉百科 / 养护知识 / 养护指南 / 城市气候基线；
 *   ② 用户态：6 地块、钱包、等级、签到、背包、养护记录、植物列表、城市；
 *      按 {botAppId, openid|groupOpenid} 隔离，落本地 Mongo，DB 故障降级内存；
 *   ③ 生成规则：北京日历确定性轮转 + 按时间推进生长阶段 + 按操作变更状态；
 *   ④ 统一渲染：发送前填充所有占位符、重建留空段落、替换过期小程序引导。
 *
 * 🚨 铁律：
 *   · commandDefs.js 的模板 / 键盘 / 别名 / 模块归属一字不改 —— 展示与交互保持一致；
 *   · 数据绝不伪装成「实时天气 / 线上真值」：无外网时是本地推算，文案如实标注；
 *   · 做不到的能力（语音变声、私聊派词）如实标平台未开放，绝不回假成功；
 *   · 未知变量给中性值，绝不把 {xxx} 原样发到 QQ；
 *   · 任何 IO 异常都降级到内置最小集，宁可少一条内容也不让回复链崩掉。
 *
 * 四个受影响模块（AFFECTED 为唯一声明，守卫按它核对覆盖面）：
 *   我的花园 plant_care / 花园游戏 garden_game / 同城助手 community / 群聊助手 group_tools
 */

const fs = require('fs')
const path = require('path')
const serviceKeys = require('./serviceKeys')

const POOL_DIR = path.join(__dirname, 'data')

// ── 四模块影响面声明（守卫会逐项核对，别只改文案不改这张表）─────────────
const AFFECTED = {
  my_garden: {
    label: '我的花园', module: 'plant_care',
    vars: ['total', 'healthy', 'warning', 'city', 'current_weather', 'temp', 'feels_like',
      'wind', 'wind_level', 'humidity', 'care_tips', 'topic', 'month', 'temp_range',
      'rainfall', 'water_freq', 'recommended', 'count', 'pending', 'water_count',
      'water_avg', 'fert_count', 'prune_count', 'pest_count', 'growth_count',
      'total_plants', 'healthy_pct', 'attention', 'trend', 'flower_name', 'meaning',
      'lucky_flower', 'overall', 'flower', 'personality', 'quote', 'tip_of_day'],
    rebuild: ['天气', '养护指南', '今日花事', '我的花园']
  },
  garden_game: {
    label: '花园游戏', module: 'garden_game',
    vars: [],
    rebuild: ['花园游戏', '种子商城', '兑换', '签到', '我的信息', '等级榜', '收获', '全收']
  },
  city_helper: {
    label: '同城助手', module: 'community',
    vars: ['city', 'current_weather', 'temp', 'humidity', 'wind', '关键词', 'nickname'],
    rebuild: []
  },
  group_helper: {
    label: '群聊助手', module: 'group_tools',
    vars: ['{昵称}'],
    rebuild: []
  }
}

// ── 通用工具 ──────────────────────────────────────────────
const BJ_MS = 8 * 3600 * 1000
const DAY_MS = 86400000
const ROT_EPOCH = Date.UTC(2026, 0, 1)

function bjDate(d) {
  const x = new Date((d ? d.getTime() : Date.now()) + BJ_MS)
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), min: x.getUTCMinutes() }
}
function dateStr(d) {
  const b = bjDate(d)
  return b.y + '-' + String(b.m).padStart(2, '0') + '-' + String(b.d).padStart(2, '0')
}
function shortDate(d) {
  const b = bjDate(d)
  return String(b.m).padStart(2, '0') + '-' + String(b.d).padStart(2, '0')
}
function dayIndex(d) {
  const b = bjDate(d)
  return Math.floor((Date.UTC(b.y, b.m - 1, b.d) - ROT_EPOCH) / DAY_MS)
}
// FNV-1a 32 位：跨进程 / 跨 Node 版本可复现
function hash32(s) {
  let h = 0x811c9dc5
  const v = String(s == null ? '' : s)
  for (let i = 0; i < v.length; i++) { h ^= v.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}
function pick(pool, seed) {
  if (!pool || !pool.length) return null
  return pool[hash32(seed) % pool.length]
}
function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)) }

/** 安全读池：文件缺失 / 损坏 / 空数组都回退到内置最小集，绝不抛 */
function loadPool(file, minimum) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(POOL_DIR, file), 'utf8'))
    const arr = (j && Array.isArray(j.items)) ? j.items : (Array.isArray(j) ? j : [])
    if (arr.length) return arr
  } catch (e) { /* 落到最小集 */ }
  return minimum.slice()
}

// 内置最小集：池子全坏时仍能给出真实、可用的内容（不是演示占位）
const MIN_FLOWERS = [
  { name: '玫瑰', alias: '刺玫花', family: '蔷薇科 · 蔷薇属', meaning: '爱情与热情', light: '全日照', water: '见干见湿，忌积水', care: '花后重剪促新枝', tip: '花店卖的「玫瑰」多为切花月季' },
  { name: '雏菊', alias: '延命菊', family: '菊科 · 雏菊属', meaning: '天真与希望', light: '全日照', water: '表土干即浇', care: '及时摘残花延长花期', tip: '耐寒，早春即可开花' },
  { name: '向日葵', alias: '太阳花', family: '菊科 · 向日葵属', meaning: '沉默的爱', light: '全日照', water: '生长期需水多', care: '现蕾期追施磷钾肥', tip: '花盘随太阳转动只发生在蕾期' },
  { name: '郁金香', alias: '洋荷花', family: '百合科 · 郁金香属', meaning: '高贵典雅', light: '全日照', water: '偏干忌涝', care: '花后养叶至枯再起球', tip: '需低温春化才能开花' }
]
const MIN_CARETIPS = [
  '浇水「见干见湿」：手指插土 3cm，干了再浇，浇则浇到盆底出水',
  '施肥「薄肥勤施」：生长期每 10-15 天一次淡肥，休眠期停肥',
  '喜阳植物每天至少 6 小时直射光',
  '自来水晾 1-2 天挥发氯气再用'
]
const FLOWERS = loadPool('flower-pool.json', MIN_FLOWERS)
const CARETIPS = loadPool('plantcare-pool.json', MIN_CARETIPS)

// ── 内容维护覆盖层（contentStore 编译后经 ctx.content 注入本次渲染）──────
// 铁律：未保存任何内容时返回的仍是上面的内置真值，QQ 回复链零回归；
//       覆盖值只活在这次调用的 ctx 里，绝不写模块级全局，绝不跨机器人串数据。
function flowersOf(ov) {
  return (ov && Array.isArray(ov.flowers) && ov.flowers.length) ? ov.flowers : FLOWERS
}
function tipsOf(ov) {
  return (ov && Array.isArray(ov.tips) && ov.tips.length) ? ov.tips : CARETIPS
}
function guidesOf(ov) {
  return (ov && ov.guides && typeof ov.guides === 'object' && Object.keys(ov.guides).length)
    ? ov.guides : CARE_GUIDES
}
function seedsOf(ov) {
  return (ov && Array.isArray(ov.seeds) && ov.seeds.length) ? ov.seeds : SEEDS
}
function climateOf(ov) {
  return (ov && ov.climate && typeof ov.climate === 'object' && Object.keys(ov.climate).length)
    ? Object.assign({}, CITY_CLIMATE, ov.climate) : CITY_CLIMATE
}

// ── 养护指南 6 个 topic（对应截图底部按钮：浇水/换盆/修剪/施肥/繁殖/病虫害）──
// 内容来自 plantcare-pool.json 真值 + 通用园艺口径，按 topic 组织，不写空泛口号。
const CARE_GUIDES = {
  '浇水': {
    content: '见干见湿：手指插进土里 3cm，干了再浇；浇则浇到盆底出水为止，忌「半截水」。\n端盆掂重量也是可靠土办法 —— 明显变轻才浇，土表干但盆仍沉说明下部还湿。',
    notes: '自来水先晾 1-2 天挥发氯气；喜酸植物（栀子、茶花、杜鹃）可偶尔接雨水。\n冬季水温低，选中午浇，避免冷水激根。',
    related: ['多肉 / 仙人掌类宁干勿湿，冬季可断水 2-3 周', '叶面有绒毛的植物（非洲紫罗兰）不要淋叶，沿盆边浇']
  },
  '换盆': {
    content: '最佳时机是早春萌芽前或秋季凉爽时；避开盛花期与酷暑。\n新盆直径比原盆大一圈（约 3-5cm）即可，过大易积水烂根。',
    notes: '脱盆后轻梳根团，剪掉黑腐根；保留 1/3 原土护根，别把根洗成裸根。\n上盆后浇一次定根水，放散光处缓苗 5-7 天再逐步见光。',
    related: ['盆底务必有排水孔，垫陶粒不等于可以少排水', '换盆后 2 周内不施肥，等新根恢复再薄肥勤施']
  },
  '修剪': {
    content: '三剪优先：枯枝、病枝、交叉内向枝先剪；健康枝只在花后轻剪。\n剪口斜 45°、离芽点 0.3-0.5cm，工具用前酒精擦一遍。',
    notes: '一次修剪不超过冠幅的 1/3，弱株更要轻剪。\n春季开花的花（迎春、连翘）花后立即剪；夏秋开花的（月季、紫薇）休眠期剪。',
    related: ['月季花后剪到第一片五小叶上方，促新枝复花', '剪下的病枝不要堆在盆边，直接丢掉防传染']
  },
  '施肥': {
    content: '薄肥勤施：生长期每 10-15 天一次淡肥，浓度取说明书下限的一半；休眠期完全停肥。\n氮长叶、磷促花、钾壮根 —— 观叶偏氮，开花植物花前补磷钾。',
    notes: '三不施：不施浓肥、不施未腐熟生肥、盆土干透时不施（先浇透再施，避免烧根）。\n施肥后第二天回浇一次清水，冲掉盆面残肥。',
    related: ['新上盆 / 刚换盆 2 周内不施肥', '叶尖发焦多半是肥伤，立即大水灌根淋洗']
  },
  '繁殖': {
    content: '播种用疏松育苗土，覆土厚度约种子直径 2 倍；出芽前保持湿润但不积水。\n扦插选半木质化枝条，留 2-3 节、去下部叶，插后罩袋保湿放散光处。',
    notes: '分株宜在春秋结合换盆进行，每株至少带 2-3 个芽点。\n扦插基质先浇透再插，插后 3 天内不再浇水，防切口腐烂。',
    related: ['种子发芽适温多在 18-25℃，低于 15℃明显变慢', '新苗 3-4 片真叶后再移栽，别急着上大盆']
  },
  '病虫害': {
    content: '先看叶背和叶腋：蚜虫 / 白粉虱多聚在嫩梢，红蜘蛛有细密蛛网，介壳虫是白色凸起。\n叶片斑点先分辨水渍状（细菌）还是粉状（真菌），再决定用药。',
    notes: '物理优先：少量虫用清水冲 + 手动擦除；严重再用药，按说明书浓度、傍晚喷。\n改善通风和光照比反复打药更治本；病叶及时摘除并隔离。',
    related: ['叶子发黄不一定是病：先排查浇水过多、缺铁、自然老叶', '根部腐烂多由积水 + 土壤板结引起，需脱盆修根换透气土']
  }
}
const CARE_TOPICS = Object.keys(CARE_GUIDES)

// ── 城市气候基线（无外网时本地推算，用公开气候常识，非实时天气）──────────
const CITY_CLIMATE = {
  '上海': { base: 17, amp: 11, hum: 72, wind: '东南风' },
  '北京': { base: 13, amp: 14, hum: 52, wind: '西北风' },
  '广州': { base: 23, amp: 8, hum: 78, wind: '南风' },
  '深圳': { base: 23, amp: 7, hum: 79, wind: '东南风' },
  '杭州': { base: 17, amp: 11, hum: 71, wind: '东风' },
  '成都': { base: 16, amp: 9, hum: 76, wind: '东北风' },
  '南京': { base: 16, amp: 12, hum: 68, wind: '东风' },
  '武汉': { base: 17, amp: 12, hum: 70, wind: '东南风' },
  '西安': { base: 14, amp: 13, hum: 58, wind: '东北风' },
  '重庆': { base: 18, amp: 10, hum: 77, wind: '北风' }
}
const DEFAULT_CITY = '上海'
const WEATHER_WORDS = ['晴', '多云', '阴', '小雨', '阵雨', '晴间多云']

/** 本地确定性气候推算：只依赖城市 + 北京日历，绝不冒充实时接口 */
function localWeather(city, d, ov) {
  const table = climateOf(ov)
  const c = table[city] || table[DEFAULT_CITY] || CITY_CLIMATE[DEFAULT_CITY]
  const di = dayIndex(d)
  // 年周期（北半球 7 月最热）+ 日内小时波动 + 城市哈希扰动，全部确定性
  const seasonal = Math.sin(((di - 20) / 365) * Math.PI * 2) * c.amp
  const b = bjDate(d)
  const hourly = Math.sin(((b.h - 6) / 24) * Math.PI * 2) * 3
  const jitter = (hash32(city + ':' + dateStr(d)) % 7) - 3
  const temp = Math.round(c.base + seasonal + hourly + jitter)
  const humidity = clamp(c.hum + ((hash32(city + 'h' + di) % 17) - 8), 25, 95)
  const w = WEATHER_WORDS[hash32(city + 'w' + di + Math.floor(b.h / 3)) % WEATHER_WORDS.length]
  const windLevel = 1 + (hash32(city + 'l' + di) % 4)
  const feels = temp + (humidity > 75 ? 1 : 0) - (windLevel >= 3 ? 1 : 0)
  return {
    city: city || DEFAULT_CITY, current_weather: w, weather: w,
    temp: temp, feels_like: feels, humidity: humidity,
    wind: c.wind, wind_level: windLevel,
    hourly_forecast: hourlyForecast(city, temp, w, b.h),
    rainfall: /雨/.test(w) ? '有降水，注意排水' : '无明显降水',
    light: /晴/.test(w) ? '光照充足' : '散射光为主',
    lux: /晴/.test(w) ? '约 30000-50000' : '约 5000-10000'
  }
}
function hourlyForecast(city, temp, w, hour) {
  const rows = []
  for (let i = 1; i <= 3; i++) {
    const h = (hour + i * 2) % 24
    const t = temp + (h >= 12 && h <= 15 ? 2 : (h <= 6 ? -2 : 0))
    rows.push('• ' + String(h).padStart(2, '0') + ':00 ' + w + ' ' + t + '°C')
  }
  return rows.join('\n')
}
function careTipOf(w, d, ov) {
  const pool = tipsOf(ov)
  const tip = pool[hash32('care:' + dateStr(d)) % pool.length]
  return String(typeof tip === 'string' ? tip : (tip && tip.text) || '见干见湿，浇则浇透')
}

// ── 种子目录：软件自身生成并维护（不再等 crops 集合同步）───────────────
// 前 9 条是已核对过的线上真值（scripts/verify-qqbot-garden-plant.js + 小程序实拍），
// 其余按公开规则生成并明确标注「本机目录」，绝不冒充线上真值、不写英文 slug。
const VERIFIED_SEEDS = [
  { name: '雏菊', icon: '🌼', price: 8, levelRequired: 1, _id: 'daisy' },
  { name: '绣球花', icon: '💙', price: 75, levelRequired: 6, _id: 'hydrangea' },
  { name: '玫瑰', icon: '🌹', price: 15, levelRequired: 1, _id: 'rose' },
  { name: '兰花', icon: '🌸', price: 35, levelRequired: 4, _id: 'orchid' },
  { name: '木槿', icon: '🌺', price: 20, levelRequired: 3 },
  { name: '百合', icon: '⚜️', price: 18, levelRequired: 2, _id: 'lily' },
  { name: '康乃馨', icon: '🌸', price: 16, levelRequired: 1 },
  { name: '花毛茛', icon: '🌸', price: 28, levelRequired: 4 },
  { name: '勿忘我', icon: '💙', price: 12, levelRequired: 2 }
]
// 规则生成的补齐名单：来自花卉百科池里的常见栽培花名（不是编造品种）
const LOCAL_SEED_NAMES = ['向日葵', '郁金香', '牡丹', '茉莉', '满天星', '风信子', '三色堇',
  '矮牵牛', '月季', '栀子花', '桂花', '茶花', '杜鹃', '芍药', '莲花', '紫罗兰', '金鱼草', '石竹']
const SEED_ICONS = { '向日葵': '🌻', '郁金香': '🌷', '牡丹': '🌺', '茉莉': '🤍', '莲花': '🪷' }

function localSeedCatalog() {
  const seen = {}
  const out = VERIFIED_SEEDS.map(s => Object.assign({ generated: false, minutes: 30 + s.levelRequired * 5 }, s))
  out.forEach(s => { seen[s.name] = true })
  for (const name of LOCAL_SEED_NAMES) {
    if (seen[name]) continue
    const level = 1 + (hash32('lv:' + name) % 6)
    const price = 8 + (level - 1) * 6 + (hash32('pr:' + name) % 5)
    out.push({
      name, icon: SEED_ICONS[name] || '🌱', price, levelRequired: level,
      minutes: 30 + level * 5, generated: true
    })
    seen[name] = true
  }
  // 允许本机导出/覆盖：data/seed-catalog.json（[{name,icon,price,levelRequired}]）
  try {
    const f = path.join(__dirname, '..', '..', 'data', 'seed-catalog.json')
    if (fs.existsSync(f)) {
      const rows = JSON.parse(fs.readFileSync(f, 'utf8'))
      const arr = Array.isArray(rows) ? rows : (Array.isArray(rows && rows.items) ? rows.items : [])
      for (const r of arr) {
        if (!r || !r.name) continue
        const i = out.findIndex(x => x.name === String(r.name))
        const item = Object.assign({}, r, { generated: false, minutes: num(r.minutes, 30) })
        if (i >= 0) out[i] = Object.assign({}, out[i], item)
        else out.push(item)
      }
    }
  } catch (e) { /* 覆盖文件坏了就用内置目录 */ }
  return out
}
const SEEDS = localSeedCatalog()
function findSeed(name, ov) {
  const q = String(name || '').trim()
  const pool = seedsOf(ov)
  return pool.find(s => s.name === q) || pool.find(s => s.name.indexOf(q) >= 0 && q.length >= 2) || null
}

// ── 用户态状态 ────────────────────────────────────────────
const COLLECTION = 'garden_runtime_state'
const MEMORY = new Map()          // DB 不可用时的进程内降级
const MAX_RECORDS = 30

function emptyPlot() {
  return { seed: '', icon: '', stage: 0, health: 0, plantedAt: 0, waterAt: 0, fertAt: 0, pestAt: 0 }
}
/** 初始状态依据小程序「重建玩法」真规则：初始水滴 20 / 金币 50 / 雏菊种子 1 颗 */
function defaultState(key) {
  return {
    version: 1, key: key,
    plots: [emptyPlot(), emptyPlot(), emptyPlot(), emptyPlot(), emptyPlot(), emptyPlot()],
    wallet: { droplet: 20, gold: 50, points: 0 },
    profile: { level: 1, exp: 0, signStreak: 0, lastSignDate: '', signDays: 0 },
    inventory: { '雏菊': 1 },
    records: { water: [], fertilize: [], prune: [], pest: [], clean: [], temp: [] },
    plants: [
      { name: '玫瑰', icon: '🌹', status: '健康', note: '生长中' },
      { name: '向日葵', icon: '🌻', status: '健康', note: '阳光充足' },
      { name: '郁金香', icon: '🌷', status: '需要关注', note: '需要浇水' },
      { name: '牡丹', icon: '🌺', status: '健康', note: '萌芽期 · 新叶出土' }
    ],
    city: DEFAULT_CITY,
    createdAt: Date.now(), updatedAt: Date.now()
  }
}
function normalizeState(row) {
  const base = defaultState('')
  if (!row || typeof row !== 'object') return base
  const s = Object.assign({}, base, row)
  s.plots = (Array.isArray(row.plots) && row.plots.length === 6)
    ? row.plots.map(p => Object.assign(emptyPlot(), p || {})) : base.plots
  s.wallet = Object.assign({}, base.wallet, row.wallet || {})
  s.profile = Object.assign({}, base.profile, row.profile || {})
  s.inventory = Object.assign({}, row.inventory || {})
  s.records = Object.assign({}, base.records, row.records || {})
  s.plants = Array.isArray(row.plants) && row.plants.length ? row.plants : base.plants
  s.city = String(row.city || DEFAULT_CITY)
  return s
}
function stateKey(ctx) {
  const bot = String((ctx && ctx.botAppId) || 'local')
  const who = String((ctx && (ctx.openid || ctx.groupOpenid)) || 'anonymous')
  return bot + '|' + who
}
async function loadState(db, ctx) {
  const key = stateKey(ctx)
  try {
    if (db && typeof db.collection === 'function') {
      const row = await db.collection(COLLECTION).findOne({ key })
      if (row && row.state) { MEMORY.set(key, normalizeState(row.state)); return MEMORY.get(key) }
    }
  } catch (e) { /* 落到内存 */ }
  if (!MEMORY.has(key)) MEMORY.set(key, defaultState(key))
  return MEMORY.get(key)
}
async function saveState(db, ctx, s) {
  const key = stateKey(ctx)
  s.key = key
  s.updatedAt = Date.now()
  MEMORY.set(key, s)
  try {
    if (db && typeof db.collection === 'function') {
      const col = db.collection(COLLECTION)
      const row = await col.findOne({ key })
      if (row) await col.updateOne({ key }, { $set: { state: s, updatedAt: new Date() } })
      else await col.insertOne({ key, state: s, updatedAt: new Date() })
    }
  } catch (e) { /* 内存态已保存，不阻断回复 */ }
  return s
}

/** 时间演进：按已过去的 30 分钟档推进阶段；缺水则健康衰减直至枯萎。纯计算，不发消息。 */
function advance(s, now, ov) {
  const t = num(now, Date.now())
  for (const p of s.plots) {
    if (!p.seed || p.stage < 0) continue
    const seed = findSeed(p.seed, ov)
    const step = ((seed && num(seed.minutes, 30)) || 30) * 60000
    const elapsed = Math.max(0, t - num(p.plantedAt, t))
    const grown = Math.min(4, 1 + Math.floor(elapsed / step))
    if (grown > p.stage) p.stage = grown
    // 绽放后若超过 2 个阶段周期没收获 / 没浇水 → 枯萎
    if (elapsed > step * 6 && t - num(p.waterAt, num(p.plantedAt, t)) > step * 3) {
      p.stage = -1
      p.health = 0
    } else if (!num(p.waterAt, 0) && elapsed > step * 2) {
      p.health = clamp(num(p.health, 100) - 10, 0, 100)
    }
    if (p.health <= 0 && p.stage > 0) p.stage = -1
  }
  return s
}
const STAGE_TEXT = ['空闲', '种子', '成长', '含苞', '绽放']

// ── 真实操作（全部只改本地状态，绝不回假成功）─────────────────────────
function rec(s, kind, text) {
  if (!s.records[kind]) s.records[kind] = []
  s.records[kind].unshift({ at: Date.now(), date: dateStr(), text: String(text || '') })
  s.records[kind] = s.records[kind].slice(0, MAX_RECORDS)
}
function addExp(s, n) {
  s.profile.exp = num(s.profile.exp, 0) + n
  const need = () => 50 + num(s.profile.level, 1) * 50
  while (s.profile.exp >= need()) { s.profile.exp -= need(); s.profile.level = num(s.profile.level, 1) + 1 }
}

async function opPlant(db, ctx, land, name) {
  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)
  const i = clamp(land, 1, 6) - 1
  const seed = findSeed(name, ctx && ctx.content)
  if (!seed) return { ok: false, text: '本机种子目录里没有「' + name + '」，发送「种子商城」查看可种的花。' }
  const p = s.plots[i]
  if (p.seed) return { ok: false, text: '第 ' + (i + 1) + ' 块地已经种了「' + p.seed + '」，先收获或发送「铲除 ' + (i + 1) + '」清空。' }
  if (num(s.profile.level, 1) < num(seed.levelRequired, 1)) {
    return { ok: false, text: '「' + seed.name + '」需要 Lv.' + seed.levelRequired + '，当前 Lv.' + num(s.profile.level, 1) + '，先签到 / 收获攒经验。' }
  }
  const price = num(seed.price, 0)
  if (num(s.wallet.droplet, 0) < price) {
    return { ok: false, text: '水滴不足：需要 💧' + price + '，当前 💧' + num(s.wallet.droplet, 0) + '。可发送「签到」或「兑换」补充。' }
  }
  s.wallet.droplet -= price
  if (seed.generated !== true && num(s.inventory[seed.name], 0) > 0) s.inventory[seed.name] -= 1
  Object.assign(p, {
    seed: seed.name, icon: seed.icon || '🌱', stage: 1, health: 100,
    plantedAt: Date.now(), waterAt: Date.now(), fertAt: 0, pestAt: 0
  })
  addExp(s, 2)
  await saveState(db, ctx, s)
  return {
    ok: true, seed,
    text: '✅ 已在第 ' + (i + 1) + ' 块地播下 ' + (seed.icon || '🌱') + ' **' + seed.name + '**\n' +
      '💧 消耗 ' + price + '，余额 ' + s.wallet.droplet + '　⏳ 约 ' + num(seed.minutes, 30) + ' 分钟升阶\n' +
      '发送「浇水」/「花园游戏」查看长势，绽放后点「一键收获」收水滴。'
  }
}

async function opCare(db, ctx, kind) {
  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)
  const live = s.plots.map((p, i) => ({ p, i })).filter(x => x.p.seed && x.p.stage >= 0)
  if (!live.length) return { ok: false, text: '当前 6 块地都是空的，先发送「种植」挑一株花。' }
  const cfg = {
    water: { label: '浇水', key: 'waterAt', health: 15, exp: 1, rec: 'water' },
    fertilize: { label: '施肥', key: 'fertAt', health: 10, exp: 2, rec: 'fertilize' },
    pesticide: { label: '打药', key: 'pestAt', health: 8, exp: 2, rec: 'pest' }
  }[kind]
  if (!cfg) return { ok: false, text: '未知养护操作' }
  const names = []
  for (const x of live) {
    x.p[cfg.key] = Date.now()
    x.p.health = clamp(num(x.p.health, 0) + cfg.health, 0, 100)
    names.push((x.p.icon || '🌱') + x.p.seed)
  }
  addExp(s, cfg.exp)
  rec(s, cfg.rec, cfg.label + '：' + names.join('、'))
  await saveState(db, ctx, s)
  return { ok: true, text: '✅ ' + cfg.label + '完成（' + live.length + ' 块地）：' + names.join('、') + '\n💚 健康已回升，经验 +' + cfg.exp + '。' }
}

async function opHarvest(db, ctx, land) {
  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)
  const targets = land
    ? [clamp(land, 1, 6) - 1]
    : s.plots.map((p, i) => (p.stage === 4 ? i : -1)).filter(i => i >= 0)
  if (!targets.length) {
    const growing = s.plots.filter(p => p.seed && p.stage > 0 && p.stage < 4).length
    return { ok: false, text: growing ? ('还没有绽放的花卉（' + growing + ' 块地仍在生长），发送「花园游戏」看进度。') : '当前没有可收获的花卉，先发送「种植」。' }
  }
  let droplet = 0, gold = 0, exp = 0
  const names = []
  for (const i of targets) {
    const p = s.plots[i]
    if (!p.seed || p.stage !== 4) continue
    const seed = findSeed(p.seed, ctx && ctx.content) || { price: 10 }
    const gain = Math.max(5, Math.round(num(seed.price, 10) * 0.8))
    droplet += gain
    gold += 2
    exp += 10
    names.push((p.icon || '🌱') + p.seed + '（💧+' + gain + '）')
    s.plots[i] = emptyPlot()
  }
  if (!names.length) return { ok: false, text: '选中的地块还没有绽放，暂不能收获。' }
  s.wallet.droplet += droplet
  s.wallet.gold += gold
  addExp(s, exp)
  rec(s, 'clean', '收获：' + names.join('、'))
  await saveState(db, ctx, s)
  return { ok: true, text: '✅ 已收获 ' + names.length + ' 块地：' + names.join('、') + '\n💧 水滴 +' + droplet + '　🪙 金币 +' + gold + '　✨ 经验 +' + exp + '\n当前余额：💧' + s.wallet.droplet + '　🪙' + s.wallet.gold + '　Lv.' + s.profile.level }
}

async function opClear(db, ctx, land) {
  // 与「花园游戏」展示共用同一份时间演进结果：库里可能还是 stage>0，
  // 但按种植时间 / 健康值早已枯萎，不先 advance 会按旧状态操作。
  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)
  const i = clamp(land, 1, 6) - 1
  if (!s.plots[i].seed) return { ok: false, text: '第 ' + (i + 1) + ' 块地本来就是空的。' }
  const name = s.plots[i].seed
  s.plots[i] = emptyPlot()
  await saveState(db, ctx, s)
  return { ok: true, text: '✅ 已清空第 ' + (i + 1) + ' 块地（' + name + '），可以重新种植。' }
}

/**
 * 一键铲除（2026-11-12，用户截图：6 块地里 4 块枯萎，要一个键一次清完）。
 * 🚨 只清枯萎地块（stage === -1）：生长中 / 已绽放的花卉一律不动，避免误铲资产。
 *    没有枯萎地块时如实回「无需铲除」，不写库、不假报成功。
 *    与 opClear 共用 emptyPlot / saveState，按 {botAppId, openid|groupOpenid} 隔离。
 */
async function opClearAll(db, ctx) {
  // 🚨 修复（2026-11-12 二次反馈「一键铲除铲不干净」）：
  //    「花园游戏」里的枯萎是 renderReply → advance 按种植时间 / 健康值**临时算出来**的，
  //    旧版 opClearAll 直接读库，库里 stage 仍是 1 / 4 ⇒ 判定 0 块枯萎 ⇒ 回「无需铲除」，
  //    但界面上那块地还是 💀。这里先按与展示完全相同的 advance 口径推进，再判枯萎。
  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)
  const dead = []
  s.plots.forEach((p, i) => { if (p && p.seed && p.stage === -1) dead.push(i + 1) })
  if (!dead.length) {
    return { ok: true, count: 0, text: '🌾 当前没有枯萎地块，无需铲除。生长中 / 已绽放的花卉不会被清空。' }
  }
  dead.forEach(n => { s.plots[n - 1] = emptyPlot() })
  rec(s, 'clean', '一键铲除 ' + dead.length + ' 块枯萎地块：第 ' + dead.join('、') + ' 块')
  await saveState(db, ctx, s)
  // 回执直接附上清理后的 6 块地状态：一次点击就能看见「确实铲干净了」，
  // 不用再发一次「花园游戏」才能确认。
  const plotsNow = s.plots.map((p, i) => {
    const label = !p.seed ? '🌾 空闲'
      : (p.stage === -1 ? '💀 枯萎' : ((STAGE_TEXT[p.stage] || '生长中') + ' · ' + p.seed))
    return '  第' + (i + 1) + '块地：' + label
  }).join('\n')
  return {
    ok: true, count: dead.length,
    text: '🧹 已一键铲除 ' + dead.length + ' 块枯萎地块（第 ' + dead.join('、') + ' 块），可以重新种植。\n生长中 / 已绽放的花卉未受影响。\n\n🌻 **铲除后的花园**\n' + plotsNow + '\n\n发送「花园游戏」查看最新状态。'
  }
}

/** 「铲除 全部 / 一键铲除 / remove all」等意图；单块「铲除 3」必须不命中 */
function isClearAllIntent(raw, arg) {
  const t = (String(raw || '') + ' ' + String(arg || '')).trim()
  return /全部|一键|所有|all|枯萎/i.test(t)
}

async function opSignIn(db, ctx) {
  const s = await loadState(db, ctx)
  const today = dateStr()
  if (s.profile.lastSignDate === today) {
    return { ok: true, repeat: true, text: '📋 今天已经签到过啦，连续 ' + num(s.profile.signStreak, 0) + ' 天 🔥\n明天再来可继续累计；当前 💧' + num(s.wallet.droplet, 0) + '　🪙' + num(s.wallet.gold, 0) }
  }
  const y = new Date(Date.now() - DAY_MS + BJ_MS)
  const yesterday = y.getUTCFullYear() + '-' + String(y.getUTCMonth() + 1).padStart(2, '0') + '-' + String(y.getUTCDate()).padStart(2, '0')
  s.profile.signStreak = (s.profile.lastSignDate === yesterday) ? num(s.profile.signStreak, 0) + 1 : 1
  s.profile.lastSignDate = today
  s.profile.signDays = num(s.profile.signDays, 0) + 1
  s.wallet.droplet += 5
  s.wallet.gold += 2
  s.wallet.points += 1
  addExp(s, 5)
  await saveState(db, ctx, s)
  // 🚨 统一积分钱包（2026-11-19）：花园签到同步进统一钱包 +1（跨群一份，点歌/宠物/订阅共用）。
  //    上面 ⭐积分 是花园内部资产（10 积分=1 水滴兑换用），两者并存、口径在回执里写清。
  let bonusLine = ''
  try {
    const hub = require('./pointsHub')
    const uid = String(ctx.openid || '')
    if (db && typeof db.collection === 'function' && uid) {
      const coll = (n) => db.collection(n)
      const bal = await hub.earn(coll, ctx.botAppId, uid, String(ctx.nick || ''), 1, '花园签到', { src: 'garden_signin' })
      bonusLine = '\n⭐ 统一积分 +1（余额 ' + bal + '，跨群通用 · 点歌/宠物/订阅都能花）'
    }
  } catch (e) { /* 钱包异常不阻断签到本身 */ }
  return { ok: true, text: '✅ 签到成功！连续签到 ' + s.profile.signStreak + ' 天 🔥\n获得 💧水滴 ×5 + 🪙金币 ×2 + ⭐积分 ×1\n当前：💧' + s.wallet.droplet + '　🪙' + s.wallet.gold + '　Lv.' + s.profile.level + bonusLine + '\n明天别忘了再来～' }
}

async function opExchange(db, ctx, mode) {
  const s = await loadState(db, ctx)
  const GOLD_PER = 5, POINT_PER = 10
  let useGold = 0, usePoint = 0
  if (mode === 'all') { useGold = Math.floor(num(s.wallet.gold, 0) / GOLD_PER) * GOLD_PER; usePoint = Math.floor(num(s.wallet.points, 0) / POINT_PER) * POINT_PER }
  else if (mode === 'gold') useGold = Math.min(num(s.wallet.gold, 0), 100) - (Math.min(num(s.wallet.gold, 0), 100) % GOLD_PER)
  else if (mode === 'point') usePoint = Math.min(num(s.wallet.points, 0), 100) - (Math.min(num(s.wallet.points, 0), 100) % POINT_PER)
  else {
    const g = Math.floor(num(s.wallet.gold, 0) / GOLD_PER) * GOLD_PER
    const p = Math.floor(num(s.wallet.points, 0) / POINT_PER) * POINT_PER
    useGold = Math.min(g, 50); usePoint = Math.min(p, 10)
  }
  const gain = Math.floor(useGold / GOLD_PER) + Math.floor(usePoint / POINT_PER)
  if (gain <= 0) return { ok: false, text: '当前金币 / 积分不足以兑换（5 金币 = 1 水滴，10 积分 = 1 水滴）。\n发送「签到」或「一键收获」攒资产。' }
  s.wallet.gold -= useGold
  s.wallet.points -= usePoint
  s.wallet.droplet += gain
  await saveState(db, ctx, s)
  return { ok: true, text: '✅ 兑换完成：消耗 🪙' + useGold + ' + ⭐' + usePoint + '，获得 💧' + gain + ' 水滴\n当前资产：🪙' + s.wallet.gold + '　⭐' + s.wallet.points + '　💧' + s.wallet.droplet }
}

async function opAddPlant(db, ctx, name, note) {
  const s = await loadState(db, ctx)
  const n = String(name || '').trim()
  if (!n) return { ok: false, text: '格式：添加花卉 [花名] [备注]，例如「添加花卉 玫瑰 阳台左侧」。' }
  const f = FLOWERS.find(x => x && x.name === n) || { name: n }
  s.plants.unshift({ name: n, icon: '🌱', status: '健康', note: String(note || ((f && f.family) || '本机登记')) })
  s.plants = s.plants.slice(0, 12)
  await saveState(db, ctx, s)
  return { ok: true, text: '✅ 已把「' + n + '」加入我的花园（本机维护，共 ' + s.plants.length + ' 株）。\n发送「我的花园」查看完整列表。' }
}

// ── 动态文案：把小程序时代的静态快照换成本地真值，形态逐行对齐 ──────────
function gardenStatusText(s, ov) {
  const lines = ['🌻 **我的花园游戏**', '━━━━━━━━━━━━━━━━━━']
  let bloomed = 0, dead = 0
  s.plots.forEach((p, i) => {
    if (!p.seed) { lines.push('  第' + (i + 1) + '块地：🌾 空闲'); return }
    // 枯萎：优先引导「一键铲除」按钮，逐块指令仍保留（兼容手打 /铲除 N）。
    if (p.stage === -1) { dead++; lines.push('  第' + (i + 1) + '块地：💀 枯萎（点「🧹 一键铲除」或发送 /铲除 ' + (i + 1) + ' 清空）'); return }
    if (p.stage === 4) bloomed++
    const seed = findSeed(p.seed, ov)
    const left = Math.max(0, Math.ceil((num(seed && seed.minutes, 30) * 60000 - (Date.now() - num(p.plantedAt, Date.now()))) / 60000))
    lines.push('  第' + (i + 1) + '块地：' + (p.icon || '🌱') + ' ' + p.seed + ' [' + (STAGE_TEXT[p.stage] || '生长') + ']')
    lines.push('    💚健康' + num(p.health, 0) + '%  ' + (p.stage === 4 ? '可收获' : ('⏳约 ' + left + ' 分钟后升阶')))
  })
  lines.push('━━━━━━━━━━━━━━━━━━')
  lines.push(bloomed ? ('🌸 有 ' + bloomed + ' 块地的花卉已绽放，点击 **一键收获** 收取！') : '🌱 尚无绽放花卉，浇水 / 施肥可加快长势。')
  // 不写「第 X 块地」，避免与上面 6 行地块清单重复（守卫按 /第\d块地/ 计 6 行）。
  if (dead) lines.push('💀 有 ' + dead + ' 块枯萎，点下方 **一键铲除** 一次清空（不影响生长中的花卉）。')
  lines.push('💧 ' + num(s.wallet.droplet, 0) + '　🪙 ' + num(s.wallet.gold, 0) + '　⭐ ' + num(s.wallet.points, 0) + '　Lv.' + num(s.profile.level, 1))
  lines.push('', '👇 点击下方按钮快速操作')
  return lines.join('\n')
}
function shopText(s, ov) {
  const pool = seedsOf(ov)
  const lines = ['🌸 **种子商城** 🌸', '━━━━━━━━━━━━━']
  pool.slice(0, 5).forEach(x => {
    lines.push('  ' + (x.icon || '🌱') + ' ' + x.name + '   - ' + x.price + '💧  Lv.' + x.levelRequired + '  约' + num(x.minutes, 30) + '分钟')
  })
  lines.push('━━━━━━━━━━━━━', '共 ' + pool.length + ' 种' + (ov && ov.seeds ? '（内容维护页自定义目录）' : '（本机目录，前 9 种为已核对真值，其余按规则生成）'))
  lines.push('💧 余额 ' + num(s.wallet.droplet, 0) + '　Lv.' + num(s.profile.level, 1))
  lines.push('👇 点击下方按钮购买种子 / 挑选花卉')
  return lines.join('\n')
}
function exchangeText(s) {
  const g = num(s.wallet.gold, 0), p = num(s.wallet.points, 0), d = num(s.wallet.droplet, 0)
  return [
    '# 🔄 兑换中心', '', '💧 **兑换规则**', '• 5 金币 = 1 水滴', '• 10 积分 = 1 水滴', '',
    '💰 **我的资产**', '🪙 金币：' + g + '（可兑 ' + Math.floor(g / 5) + ' 滴）',
    '⭐ 积分：' + p + '（可兑 ' + Math.floor(p / 10) + ' 滴）', '💧 水滴：' + d, '',
    '👇 点击下方按钮，一键完成兑换：'
  ].join('\n')
}
function myInfoText(s) {
  return [
    '🌻 **本机花友** 的花园信息', '━━━━━━━━━━━━━',
    '  等级：Lv.' + num(s.profile.level, 1) + '  经验：' + num(s.profile.exp, 0),
    '  💧 水滴：' + num(s.wallet.droplet, 0) + '   🪙 金币：' + num(s.wallet.gold, 0) + '   ⭐ 积分：' + num(s.wallet.points, 0),
    '  签到：连续' + num(s.profile.signStreak, 0) + '天  最近签到：' + (s.profile.lastSignDate || '尚未签到'),
    '  📍 城市：' + s.city,
    '━━━━━━━━━━━━━', '👇 点击下方按钮快速操作'
  ].join('\n')
}
function rankText(s) {
  return [
    '🏆 **等级榜**（本机）', '━━━━━━━━━━━━━',
    '1. 🥇 本机花友 — Lv.' + num(s.profile.level, 1) + '（经验 ' + num(s.profile.exp, 0) + '）',
    '2. 🥈 待其他花友加入', '3. 🥉 待其他花友加入',
    '━━━━━━━━━━━━━', '💡 数据由本机维护；发送「签到 / 一键收获」可提升等级'
  ].join('\n')
}
function myGardenText(s, d, ov) {
  const ps = s.plants.length ? s.plants : defaultState('').plants
  const healthy = ps.filter(p => p.status === '健康').length
  const w = localWeather(s.city, d, ov)
  const lines = [
    '🌿 **我的花园**', '━━━━━━━━━━', '', '📊 总览：',
    '• 植物总数：' + ps.length + '株', '• 健康植物：' + healthy + '株',
    '• 需要关注：' + (ps.length - healthy) + '株', '', '🌱 植物列表：'
  ]
  ps.slice(0, 4).forEach((p, i) => lines.push((i + 1) + '. ' + (p.icon || '🌱') + ' ' + p.name + ' — ' + p.status + ' ' + p.note))
  lines.push('', '📍 ' + s.city + '　' + w.current_weather + ' ' + w.temp + '°C（本地推算）')
  lines.push('💡 点击植物名查看详情和养护记录；发送「添加花卉 花名」可继续登记')
  return lines.join('\n')
}
function weatherText(s, d, ov) {
  const w = localWeather(s.city, d, ov)
  return [
    '🌤 **' + w.city + '天气预报**', '━━━━━━━━━━━━━', '',
    '☀️ 当前：' + w.current_weather + ' ' + w.temp + '°C 体感' + w.feels_like + '°C',
    '💨 风：' + w.wind + ' ' + w.wind_level + '级',
    '💧 湿度：' + w.humidity + '%', '',
    '📋 未来几小时：', w.hourly_forecast, '',
    '🌱 养护提示：', careTipOf(w.current_weather, d, ov), '',
    'ℹ️ 本地推算（无外网 / 未接实时天气接口时），不冒充实时实况'
  ].join('\n')
}
function guideText(topic, d, ov) {
  const table = guidesOf(ov)
  const topics = Object.keys(table)
  const fallback = topics[hash32('topic:' + dayIndex(d)) % topics.length]
  const key = (CARE_TOPICS.find(t => t === topic) || (topics.indexOf(topic) >= 0 ? topic : '')) || fallback
  const g = table[key] || CARE_GUIDES[key] || CARE_GUIDES[CARE_TOPICS[0]]
  const related = (g && Array.isArray(g.related) && g.related.length) ? g.related : ['详见本机养护贴士']
  return [
    '📖 **养护指南：' + key + '**', '━━━━━━━━━━━━━', '', g.content, '',
    '⚠️ 注意事项：', g.notes, '', '📌 相关知识：', '• ' + related[0], '• ' + (related[1] || related[0]), '',
    '💡 更多问题可用「花卉问答」提问',
    'ℹ️ 可选主题：' + topics.join(' / ')
  ].join('\n')
}
function todayText(s, d, ov) {
  const w = localWeather(s.city, d, ov)
  const pool = flowersOf(ov)
  const f = pool[hash32('today:' + dateStr(d)) % pool.length] || MIN_FLOWERS[0]
  return [
    '🌿 **今日花事** | ' + dateStr(d), '━━━━━━━━━━━━━', '',
    '🌤️ 天气：' + w.current_weather + ' ' + w.temp + '°C（本地推算）',
    '💧 湿度：' + w.humidity + '% | 光照：' + w.light, '',
    '🌸 今日推荐：', '• 适合养护：' + (f && f.name) + '（' + (f && f.water) + '）',
    '• 注意事项：' + (f && f.care), '',
    '📅 养护日历：', '• ' + careTipOf(w.current_weather, d, ov), '',
    '💡 ' + ((f && f.tip) || '见干见湿，浇则浇透')
  ].join('\n')
}

// ── 过期引导替换：只换「动作指向停运小程序」的句子，不改模板骨架 ─────────
// 做不到的能力如实标未开放，绝不改成假承诺。
const LEGACY_HINTS = [
  // ── 花园 / 选花：原先把数据权威指向停运小程序 ──
  ['背包库存以小程序为准', '背包库存由本机维护'],
  ['当前显示已核对的种子真值；本地 crops 集合同步后会显示全量目录', '种子目录由本机生成并维护'],
  ['真实播种请在小程序花园完成', '本机直接完成播种'],
  ['请在小程序「我的花园」中添加', '直接发送「添加花卉 花名 备注」即可'],
  ['我的花园与小程序数据同步，在小程序里种植的花卉会在这里显示。', '我的花园由本机生成并维护，在这里登记的花卉会一直保留。'],
  ['同步小程序里种植的植物', '查看本机花园里登记的植物'],
  ['同步小程序花园植物列表', '查看本机花园植物列表'],
  ['这是你在小程序里种植的花园！', '这是本机为你维护的花园！'],
  ['（需打开小程序）', '（本机可直接处理）'],
  ['需在小程序完成', '本机即可完成'],
  // ── 入口 / 绑定：改成整机能力，不假装跳小程序 ──
  ['📱 **花园小程序**', '📱 **本机花园**'],
  ['📱 已绑定小程序？', '🛡️ 本机账号：'],
  ['💡 绑定后数据与QQ互通，种花浇水两不误～', '💡 花园数据由本机维护，种花浇水直接在 QQ 里完成'],
  ['💡 花园数据由本机维护，种花浇水无需跳转小程序', '💡 花园数据由本机维护，种花浇水直接在 QQ 里完成'],
  ['（无需小程序）', '（本机账号体系）'],
  ['点击下方卡片打开小程序：', '花园能力已全部内置在本软件：'],
  ['[小程序卡片]', '「花园游戏 / 我的花园 / 种子商城」发送指令即可使用'],
  ['1. 打开「BOTbuddy」小程序', '1. 打开本软件「账号与绑定」页'],
  ['1. 打开微信小程序「BOTbuddy」', '1. 打开本软件「账号与绑定」页'],
  ['2. 进入「我的」→「绑定QQ」', '2. 进入「我的」→「绑定 QQ」'],
  ['2. 进入「我的」→「QQ绑定」', '2. 进入「我的」→「绑定 QQ」'],
  ['请在小程序登录页输入此码完成验证', '请在本软件「账号与绑定」页输入此码完成验证'],
  ['绑定小程序账号后，数据才能互通哦！', '账号信息由本机维护，无需跳转。'],
  ['💡 绑定后，小程序里的花园数据会同步到 QQ 机器人', '💡 绑定后，本机花园数据即可在这台机器人里使用'],
  ['👇 点击「🔗 绑定」按钮，再输入验证码', '👇 绑定能力已由本机账号体系接管'],
  ['## 🌱 小程序', '## 🌱 本机能力'],
  ['- **打开 BOTbuddy** — 一键进小程序，数据与 QQ 互通', '- **打开 BOTbuddy** — 本机花园入口，数据由本机维护'],
  ['- **账号绑定** — 绑定小程序，数据互通', '- **账号绑定** — 本机账号与权限'],
  // ── 群聊助手：配置入口改指桌面端 ──
  ['把小程序的群聊工具搬进 QQ 群', '把群聊工具搬进 QQ 群'],
  ['（小程序配置，scheduler 每分钟扫描）', '（桌面端配置，scheduler 每分钟扫描）'],
  ['（订阅源在小程序维护）', '（订阅源在桌面端维护）'],
  ['管理员权限在小程序「后台管理 → 权限」设置', '管理员权限在桌面端「后台管理 → 权限」设置'],
  ['卡池与概率在小程序配置', '卡池与概率在桌面端配置'],
  ['与小程序同源题库', '与本机同源题库'],
  ['不用打开小程序', '直接在群里玩'],
  ['无需进小程序，直接在群里玩：', '直接在群里玩，无需跳转：'],
  ['退群告别在小程序同页开启', '退群告别在桌面端同页开启'],
  ['用于在小程序里配置权限 / 违禁词白名单', '用于在桌面端配置权限 / 违禁词白名单'],
  ['在小程序「群工具-互动娱乐」设置', '在桌面端「群工具」设置'],
  ['在小程序「群工具-群务管理」配置', '在桌面端「群工具」配置'],
  ['任务在小程序「定时任务」页配置', '任务在桌面端「定时任务」页配置'],
  ['定时推送可在小程序配置', '定时推送可在桌面端配置'],
  ['订阅源在小程序「定时订阅」页维护', '订阅源在桌面端「定时订阅」页维护'],
  ['卡池在小程序「群工具」配置', '卡池在桌面端「群工具」配置'],
  ['💡 发送「小程序」打开入口', 'ℹ️ 桌面端暂不支持录音变声，此处仅提供说明'],
  ['在小程序里录制并发送。', '桌面端暂不支持录音下发，此处仅提供说明。'],
  // 宽泛兜底放最后：前面精确条目先吃掉长串，避免误伤
  ['配置请在小程序', '配置请在桌面端'],
  ['请在小程序', '请在桌面端']
]

// 说明性变量：文案在「教用户使用模板变量」，不是待填数据，替换反而会丢失说明。
// 例：群务管理菜单「支持 {昵称}」——填成真名就变成「支持 群友」，用户看不懂了。
const KEEP_LITERAL = new Set(['昵称'])
function replaceLegacy(s) {
  let out = String(s)
  for (const [from, to] of LEGACY_HINTS) out = out.split(from).join(to)
  return out
}

// ── 变量表：覆盖 45 条带占位符命令的全部变量 ──────────────────────────
function buildVars(ctx, s, d, ov) {
  const w = localWeather(String((ctx && ctx._viewCity) || s.city), d, ov)
  const di = dayIndex(d)
  const seedBase = String(ctx && ctx.matched || '') + '|' + stateKey(ctx)
  const flowerPool = flowersOf(ov)
  const seedPool = seedsOf(ov)
  const topics = Object.keys(guidesOf(ov))
  const flower = flowerPool[hash32('flower:' + seedBase + di) % flowerPool.length] || MIN_FLOWERS[0]
  const lucky = flowerPool[hash32('lucky:' + dateStr(d)) % flowerPool.length] || MIN_FLOWERS[0]
  const recs = s.records || {}
  const water = recs.water || []
  const v = {
    // 身份 / 上下文
    nick: String((ctx && ctx.nick) || ''), 昵称: String((ctx && ctx.nick) || '群友'),
    nickname: String((ctx && ctx.nick) || '群友'),
    openid: String((ctx && (ctx.openid || ctx.groupOpenid)) || ''),
    user_id: String((ctx && ctx.openid) || ''),
    bound: '已由本机账号体系接管（无需小程序）',
    code: '请在本软件「账号与绑定」页获取',
    msg_id: String((ctx && ctx.msgId) || ''),
    // 天气 / 环境
    city: w.city, current_weather: w.current_weather, weather: w.current_weather,
    temp: w.temp, feels_like: w.feels_like, wind: w.wind, wind_level: w.wind_level,
    humidity: w.humidity, hourly_forecast: w.hourly_forecast, care_tips: careTipOf(w.current_weather, d, ov),
    rainfall: w.rainfall, light: w.light, lux: w.lux, level: '适宜',
    status: '正常', suitable: '适合', suggestion: '按当前湿度调整浇水频次',
    temp_min: w.temp - 4, temp_max: w.temp + 4, hum_min: Math.max(20, w.humidity - 12), hum_max: Math.min(98, w.humidity + 12),
    temp_range: (w.temp - 4) + '~' + (w.temp + 4) + '°C', humidity_range: Math.max(20, w.humidity - 12) + '~' + Math.min(98, w.humidity + 12) + '%',
    month: bjDate(d).m + '月', date: dateStr(d),
    // 花园 / 养护统计
    total: s.plants.length, total_plants: s.plants.length,
    healthy: s.plants.filter(p => p.status === '健康').length,
    warning: s.plants.filter(p => p.status !== '健康').length,
    healthy_pct: s.plants.length ? Math.round(s.plants.filter(p => p.status === '健康').length / s.plants.length * 100) : 0,
    attention: s.plants.filter(p => p.status !== '健康').length ? '有植株需要浇水' : '暂无异常',
    trend: water.length >= 2 ? '养护频次稳定' : '刚开始记录',
    count: water.length, pending: s.plots.filter(p => p.seed && p.stage >= 0 && !p.waterAt).length,
    water_count: water.length, water_avg: water.length ? '每 ' + Math.max(1, Math.round(7 / Math.max(1, water.length))) + ' 天' : '暂无记录',
    fert_count: (recs.fertilize || []).length, prune_count: (recs.prune || []).length,
    pest_count: (recs.pest || []).length, growth_count: (recs.clean || []).length,
    water_freq: '见干见湿，约 3-5 天一次', recommended: '按盆土干湿决定，不按固定日历',
    // 记录（最近 3 条，缺则用「—」，不编造日期）
    date_1: water[0] ? water[0].date : '—', date_2: water[1] ? water[1].date : '—', date_3: water[2] ? water[2].date : '—',
    days_1: water.length ? '第 1 次' : '—', days_2: water.length > 1 ? '第 2 次' : '—', days_3: water.length > 2 ? '第 3 次' : '—',
    soil_1: '见干见湿', soil_2: '表层 3cm 干透',
    seed_1: String((seedPool[0] || SEEDS[0]).name), seed_2: String((seedPool[2] || seedPool[0] || SEEDS[2]).name),
    ph_value: '6.5', quote: String((flower && flower.meaning) || '天真与希望'),
    // 花语 / 趣味
    flower: String((flower && flower.name) || '玫瑰'), flower_name: String((lucky && lucky.name) || '雏菊'),
    meaning: String((lucky && lucky.meaning) || '天真与希望'), lucky_flower: String((lucky && lucky.name) || '雏菊'),
    personality: '温柔而专注', overall: '平稳向好', quote_text: careTipOf(w.current_weather, d, ov),
    tip_of_day: careTipOf(w.current_weather, d, ov),
    topic: topics.length ? topics[hash32('topic:' + di) % topics.length] : CARE_TOPICS[0],
    // 同城 / 频道 / 群 / 面板：无真实来源时给中性值，绝不残留花括号
    关键词: String((ctx && ctx.arg) || '本地服务'), keyword: String((ctx && ctx.arg) || '本地服务'),
    feed_id: '—', likes: '0', likes_1: '0', author: String((ctx && ctx.nick) || '本机'), author_1: String((ctx && ctx.nick) || '本机'), author_2: '—',
    groups: '0',
    member_1: '—', member_2: '—', member_3: '—', guild_1: '—', guild_2: '—', count_1: '0', count_2: '0',
    type: '内容', title: '—', title_1: '—', title_2: '—', action: '查看', color: '默认',
    guild_id: '—', channel_id: '—', comments: '0', attachments: '0',
    msg_count: '0', announce_count: '0', game_count: '0', image_count: '0',
    is_member: '否', ch_1: '—', ch_2: '—', ch_3: '—',
    cmd_count: '0', id: '—', button_count: '0', c2c_count: '0', group_count: '0', channel_count: '0', dm_count: '0',
    role_1: '—', role_2: '—', role_3: '—', color_1: '默认', color_2: '默认', color_3: '默认',
    members_1: '0', members_2: '0', members_3: '0',
    msg_id_hint: '—'
  }
  // 频道 / 群 / 面板类模板里的 {total} 语义是「条目数量」而不是植物数，按命令归属纠正
  const mod = String((ctx && ctx.module) || '')
  if (mod === 'channel' || mod === 'group' || mod === 'menu_panel' || mod === 'group_tools') v.total = '0'
  return v
}

/** 未知变量一律给中性值，绝不把 {xxx} 发到 QQ */
function neutral(key) {
  if (/count|total|likes|num|level|temp|hum|lux|ph|_id|id|days|date|min|max/i.test(key)) return '0'
  return '—'
}

// 纯展示型本机动态命令：内容由本机状态实时生成，静态文案只是历史快照。
// 用于网关 ①模板链命中 custom_command 时判定是否交给动态重建（花园游戏看不到地块
// 的根因就是这条静态模板截胡了动态链，2026-11-19 截图）。严格只列展示型 case；
// 有副作用的命令（收获/全收/签到/兑换/铲除/种植/浇水/选地…）绝不在此列。
// 「兑换」虽在 dynamicContent 里有展示 case，但同名会触发 runLocalOp 的真实扣分，
// 为避免副作用重复执行，不列入本白名单（用户也未报此类问题）。
const DYNAMIC_DISPLAY_CMDS = new Set([
  '花园游戏', '种子商城', '我的信息', '等级榜', '我的花园',
  '天气', '天气预报', '同城天气', '养护指南', '今日花事'
])
function isDynamicDisplayCmd(name) {
  return DYNAMIC_DISPLAY_CMDS.has(String(name || '').trim())
}

/**
 * 动态重建：这些模板在小程序时代留了空行 / 写死快照，光填变量救不回来。
 * 返回的文案逐行对齐原模板形态；键盘仍由 commandDefs.k 原样下发。
 */
function dynamicContent(ctx, s, d, ov) {
  const name = String((ctx && ctx.matched) || '')
  const arg = String((ctx && ctx.arg) || '').trim()
  switch (name) {
    case '花园游戏': return gardenStatusText(s, ov)
    case '种子商城': return shopText(s, ov)
    case '兑换': return exchangeText(s)
    case '我的信息': return myInfoText(s)
    case '等级榜': return rankText(s)
    case '我的花园': return myGardenText(s, d, ov)
    case '天气': case '天气预报': case '同城天气': return weatherText(s, d, ov)
    case '养护指南': return guideText(arg || CARE_TOPICS[hash32('topic:' + dayIndex(d)) % CARE_TOPICS.length], d, ov)
    case '今日花事': return todayText(s, d, ov)
    case '收获': case '全收': return null   // 由 opHarvest 处理，不用静态快照
    case '签到': return null               // 由 opSignIn 处理
    default: return null
  }
}

/**
 * 内容维护的「公告 / 资讯」追加层：只在命令库 / 菜单分类的回复末尾追加，
 * 不碰用户自定义模板①、群工具②与 AI 自由文本，避免污染既有优先级。
 * 覆盖值来自 contentStore，未配置时一个字都不加。
 */
// 只认命令库里真实存在的主名（commandDefs 的 n 字段），绝不挂到猜出来的命令上：
// 旧版写「同城」是拍脑袋，QQ 里根本没有这条命令 ⇒ 预览有内容、群里发不出来。
const CITY_NOTICE_CMDS = ['同城助手', '同城便民', '同城公告', '最新公告', '社区公告',
  '同城状态', 'community_status', '天气', '天气预报', '同城天气', '邻里互助']
const CITY_FEED_CMDS = ['同城助手', '同城便民', '同城公告', '最新公告', '社区公告',
  '同城状态', '邻里互助']
function applyContent(out, c, ov) {
  if (!ov) return out
  const src = String((c && c.source) || '')
  if (src !== 'command_defs' && src !== 'menu_category') return out
  const name = String((c && c.matched) || '')
  const add = []
  if (name === '我的花园' && ov.garden_notice) add.push('📢 ' + String(ov.garden_notice))
  if (name === '花园游戏' && ov.game_notice) add.push('📢 ' + String(ov.game_notice))
  if (CITY_NOTICE_CMDS.indexOf(name) >= 0 && ov.city_notice) add.push('📢 ' + String(ov.city_notice))
  if (CITY_FEED_CMDS.indexOf(name) >= 0 && Array.isArray(ov.feeds) && ov.feeds.length) {
    add.push('📰 **本地资讯**')
    ov.feeds.forEach(x => add.push('• ' + String(x)))
  }
  if (!add.length) return out
  return String(out).replace(/\s+$/, '') + '\n\n' + add.join('\n')
}

/**
 * 本机真实操作：把小程序时代的「静态说明」换成本地状态变更的真结果。
 * 🚨 只在命令落到 command_defs 静态默认时才由网关调用 —— 用户自定义模板、
 *    群工具已经命中的命令完全不介入，保持原有优先级与交互不变。
 * @returns {Promise<{kind:string,text:string}|null>} null = 这条命令无需接管
 */
function landOf(raw, arg) {
  const n = parseInt(String(arg || '').replace(/[^0-9]/g, ''), 10)
  if (Number.isFinite(n) && n >= 1 && n <= 6) return n
  const m = String(raw || '').match(/([1-6])\s*块?地?/)
  return m ? clamp(parseInt(m[1], 10), 1, 6) : null
}
async function runLocalOp(db, raw, info, ctx) {
  const name = String((info && info.name) || '')
  const arg = String((info && info.arg) || '').trim()
  const careKey = { '浇水': 'water', '施肥': 'fertilize', '打药': 'pesticide' }
  if (name === '选地' && careKey[arg]) {
    const r = await opCare(db, ctx, careKey[arg]); return { kind: careKey[arg], text: r.text }
  }
  if (careKey[name] && String((info && info.module) || '') === 'garden_game') {
    const r = await opCare(db, ctx, careKey[name]); return { kind: careKey[name], text: r.text }
  }
  if (name === '全收' || name === '收获') {
    const r = await opHarvest(db, ctx, landOf(raw, arg)); return { kind: 'harvest', text: r.text }
  }
  if (name === '铲除') {
    // 「铲除 全部」/ 按钮「🧹 一键铲除」→ 一次清空所有枯萎地块。
    // 只在显式带「全部 / 一键 / all / 枯萎」时生效，单块「铲除 3」保持原行为。
    if (isClearAllIntent(raw, arg)) {
      const r = await opClearAll(db, ctx); return { kind: 'clear_all', text: r.text }
    }
    const land = landOf(raw, arg)
    if (!land) return { kind: 'clear', text: '请指定地块，例如「铲除 3」清空第 3 块地。' }
    const r = await opClear(db, ctx, land); return { kind: 'clear', text: r.text }
  }
  if (name === '签到') {
    const r = await opSignIn(db, ctx); return { kind: 'signin', text: r.text }
  }
  if (name === '兑换') {
    const mode = /全部|all/i.test(arg) ? 'all'
      : (/积分|point/i.test(arg) ? 'point' : (/金币|gold/i.test(arg) ? 'gold' : 'default'))
    const r = await opExchange(db, ctx, mode); return { kind: 'exchange', text: r.text }
  }
  if (name === '添加花卉') {
    const parts = arg.split(/\s+/).filter(Boolean)
    const r = await opAddPlant(db, ctx, parts[0], parts.slice(1).join(' '))
    return { kind: 'addplant', text: r.text }
  }
  if (name === '同城定位' || name === '设置定位' || name === '定位') {
    const city = arg || String(raw || '').replace(/^(设置定位|同城定位|定位)\s*/, '').trim()
    if (!city) return null
    // 旧版只把输入当城市名塞进 s.city，没有地理编码也没有坐标，等于「没定位」。
    // 网关 ①c 已统一接管定位指令，这里委托同一实现兜底，避免两套逻辑各自漂移。
    // 延迟 require：守卫用假模块 vm 真跑本文件时不会强迫加载 communityLoc。
    const communityLoc = require('./communityLoc')
    const r = await communityLoc.resolve(db, '定位 ' + city, ctx)
    return r && r.content ? { kind: 'loc', text: r.content, loc: r.loc } : null
  }
  return null
}

/**
 * 键盘渲染：只把指向已停运小程序的按钮改指本机花园，其余按钮（含加群链接）
 * 一个不动。commandDefs.js 的键盘结构因此无需修改，按钮数量 / 位置 / 形状保持一致。
 */
// ── 花园游戏「🧹 一键铲除」按钮（2026-11-12）────────────────────────────
// commandDefs.js 的模板 / 键盘 / 别名一字不改，按钮由渲染层按 ctx 注入。
// QQ 官方内联键盘硬限制：最多 5 行、每行最多 3 个按钮（与 keyboard.js 同口径）。
const MAX_KB_ROWS = 5
const MAX_KB_BTNS = 3
const CLEAR_ALL_ID = 'garden_clear_all'
const CLEAR_ALL_LABEL = '🧹 一键铲除'
const CLEAR_ALL_DATA = '铲除 全部'
const GARDEN_CLEAR_CMDS = ['花园游戏', '全收', '收获', '铲除', '菜单 花园游戏']

function clearAllButton() {
  return {
    id: CLEAR_ALL_ID,
    render_data: { label: CLEAR_ALL_LABEL, visited_label: CLEAR_ALL_LABEL, style: 1 },
    action: {
      type: 2, permission: { type: 2 }, unsupport_tips: '请更新QQ版本以使用此功能',
      data: CLEAR_ALL_DATA, enter: true
    }
  }
}
function kbRows(kb) {
  return (kb && kb.content && Array.isArray(kb.content.rows)) ? kb.content.rows : []
}
function kbButtons(row) {
  return (row && Array.isArray(row.buttons)) ? row.buttons : []
}
function hasClearAllButton(kb) {
  return kbRows(kb).some(row => kbButtons(row).some(b => b &&
    (b.id === CLEAR_ALL_ID || String((b.action && b.action.data) || '') === CLEAR_ALL_DATA)))
}
/** 双重门控：命中花园状态类命令 + 键盘自身带「一键收获 / 全收」按钮，绝不污染主菜单等其它键盘 */
function wantsGardenClear(ctx, kb) {
  if (GARDEN_CLEAR_CMDS.indexOf(String((ctx && ctx.matched) || '')) < 0) return false
  return kbRows(kb).some(row => kbButtons(row).some(b => b &&
    String((b.action && b.action.data) || '') === '全收'))
}
/** 优先放在「一键收获」同一行；满了就找空位；再满则新起一行；5×3 全满时如实不注入 */
function appendClearAllButton(kb) {
  if (hasClearAllButton(kb)) return kb
  const rows = kbRows(kb)
  if (!rows.length) return kb
  const harvest = rows.find(r => kbButtons(r).some(b => b &&
    String((b.action && b.action.data) || '') === '全收'))
  const places = harvest ? [harvest].concat(rows.filter(r => r !== harvest)) : rows.slice()
  for (const row of places) {
    if (!row || !Array.isArray(row.buttons)) continue
    if (row.buttons.length < MAX_KB_BTNS) { row.buttons.push(clearAllButton()); return kb }
  }
  if (rows.length < MAX_KB_ROWS) { rows.push({ buttons: [clearAllButton()] }); return kb }
  return kb
}

/**
 * 键盘渲染：只把指向已停运小程序的按钮改指本机花园，其余按钮（含加群链接）
 * 一个不动。commandDefs.js 的键盘结构因此无需修改，按钮数量 / 位置 / 形状保持一致。
 * 第二参数 ctx 可选：仅花园状态类键盘会追加「一键铲除」按钮；旧调用单参完全不注入。
 */
function renderKeyboard(kb, ctx) {
  if (!kb || !kb.content || !Array.isArray(kb.content.rows)) return kb
  let out
  try { out = JSON.parse(JSON.stringify(kb)) } catch (e) { return kb }
  for (const row of out.content.rows) {
    for (const b of (row && Array.isArray(row.buttons) ? row.buttons : [])) {
      if (!b) continue
      const data = String((b.action && b.action.data) || '')
      const isDeadEntry = data === '小程序' || data === '小程序码' || /^https:\/\/m\.q\.qq\.com\//.test(data)
      if (!isDeadEntry) continue
      if (b.render_data) {
        b.render_data.label = '📱 本机花园'
        b.render_data.visited_label = '📱 本机花园'
      }
      if (b.action) {
        b.action.data = '花园游戏'
        b.action.type = 2
        if (b.action.permission) b.action.permission.type = 2
      }
    }
  }
  if (wantsGardenClear(ctx, out) && !hasClearAllButton(out)) out = appendClearAllButton(out)
  return out
}

// 只匹配「同城状态」模板里那一段状态清单，别误伤其它命令里的 ✅ 文案。
const STATUS_BLOCK_RE = /• 启用：[^\n]*\n• 高德地图 key：[^\n]*\n• 百度 AI：[^\n]*\n• 快递 100：[^\n]*\n• 默认城市：[^\n]*/

/**
 * 统一渲染入口：qqGateway 在发送前调用一次。
 * @returns {Promise<{text:string, dynamic:boolean, vars:number}>}
 */
async function renderReply(db, text, ctx) {
  const c = ctx || {}
  // 内容维护覆盖层：由 qqGateway 每条消息按 bot 实时读库注入，未配置时为 null。
  const ov = (c.content && typeof c.content === 'object') ? c.content : null
  let out = String(text == null ? '' : text)
  if (!out) return { text: out, dynamic: false, vars: 0 }
  const d = new Date()
  // 时间演进（升阶 / 枯萎）是「花园游戏」展示的唯一真源。旧版只改内存不落库：
  // 下一次 loadState 从 DB 重新读又回到旧 stage ⇒ 界面上 💀 枯萎、操作侧却读不到枯萎，
  // 用户点「一键铲除」会被告知「无需铲除」而地还是枯的。状态真变时才写回，
  // 失败也不阻断回复（内存态仍然一致）。
  const s0 = await loadState(db, c)
  const plotsBefore = JSON.stringify(s0.plots)
  const s = advance(s0, d.getTime(), ov)
  if (JSON.stringify(s.plots) !== plotsBefore) {
    try { await saveState(db, c, s) } catch (e) { /* 渲染不因落库失败中断 */ }
  }
  // 「天气 上海」「养护指南 浇水」这类带参命令：参数只影响本次展示，不写回状态
  const name = String(c.matched || '')
  const cityArg = /天气|花事|养护/.test(name) ? String(c.arg || '').trim() : ''
  const view = cityArg && climateOf(ov)[cityArg] ? Object.assign({}, s, { city: cityArg }) : Object.assign({}, s)
  const rc = cityArg ? Object.assign({}, c, { _viewCity: cityArg }) : c

  // ① 动态重建（command_defs / 菜单分类来源，且命中已知命令）
  // local_dynamic：网关 ①模板链命中「展示型本机动态命令」的 custom_command 后标记的来源。
  // 这类命令的文字必须按本机状态实时生成；dynamicContent 内部 switch 已是精确白名单，
  // 非动态命令一律返回 null，故放宽来源不会波动其它自定义文案。
  const dyn = (c.source === 'command_defs' || c.source === 'menu_category' || c.source === 'local_dynamic')
    ? dynamicContent(c, view, d, ov) : null
  if (dyn) out = dyn

  // ② 通用变量填充（花卉池 / 贴士池 / 城市基线 / 种子目录的覆盖在这里生效）
  const vars = buildVars(rc, view, d, ov)
  let hits = 0
  out = out.replace(/\{([a-zA-Z_\u4e00-\u9fa5][a-zA-Z0-9_\u4e00-\u9fa5]*)\}/g, function (_m, k) {
    if (KEEP_LITERAL.has(k)) return _m      // 说明性变量原样保留
    hits++
    const val = vars[k]
    return (val === undefined || val === null || val === '') ? neutral(k) : String(val)
  })

  // ③ 过期小程序引导替换
  out = replaceLegacy(out)

  // ④ 服务状态真值：commandDefs「同城状态」模板里那几行 ✅ 是历史写死的假状态。
  //    按本机 service_keys 的真实配置重建这一段，模板本身一个字不改。
  if (name === '同城状态' || name === 'community_status') {
    const st = await serviceKeys.statusFor(db, c)
    const truth = [
      '• 启用：已开启（本机服务）',
      '• 高德地图 Key：' + (st.amap.configured ? '已配置' : '未配置'),
      '• 百度 AI：' + (st.baidu.configured ? '已配置' : '未配置'),
      '• 快递100：' + (st.kuaidi.configured ? '已配置' : '未配置'),
      '• 默认城市：' + st.city
    ].join('\n')
    out = out.replace(STATUS_BLOCK_RE, truth)
  }
  // ⑤ 内容维护公告 / 同城资讯：一处收口，避免各生成函数各加一遍。
  out = applyContent(out, c, ov)
  return { text: out, dynamic: !!dyn, vars: hits }
}

module.exports = {
  AFFECTED, CARE_GUIDES, CARE_TOPICS, CITY_CLIMATE, VERIFIED_SEEDS, SEEDS,
  MIN_FLOWERS, MIN_CARETIPS, FLOWERS, CARETIPS,
  COLLECTION, LEGACY_HINTS, KEEP_LITERAL, STAGE_TEXT,
  bjDate, dateStr, shortDate, dayIndex, hash32, pick, loadPool,
  flowersOf, tipsOf, guidesOf, seedsOf, climateOf,
  localWeather, careTipOf, localSeedCatalog, findSeed,
  defaultState, normalizeState, stateKey, loadState, saveState, advance,
  opPlant, opCare, opHarvest, opClear, opClearAll, isClearAllIntent,
  opSignIn, opExchange, opAddPlant,
  runLocalOp, landOf,
  CLEAR_ALL_ID, CLEAR_ALL_LABEL, CLEAR_ALL_DATA,
  clearAllButton, appendClearAllButton, hasClearAllButton, wantsGardenClear,
  gardenStatusText, shopText, exchangeText, myInfoText, rankText,
  myGardenText, weatherText, guideText, todayText,
  buildVars, dynamicContent, isDynamicDisplayCmd, replaceLegacy, renderReply, renderKeyboard, applyContent
}
