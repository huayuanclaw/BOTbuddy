// 插件中心的 15 个 ShowAPI 在线插件 → 「定时推送 / 每日早报」可选模块
// ---------------------------------------------------------------------------
// 为什么要单独一张表：插件中心已有完整的查询运行时（受控 HTTP + 统一 AppKey +
// 失败逐字回报），定时推送不该再写第二套 ShowAPI 客户端。这里只做「模块元数据 +
// 默认查询词 + 结果取文本」的映射，真正执行仍走 plugin/runtime/query。
//
// 铁律：
//   · AppKey 只有一份，来自插件中心「在线数据源 · ShowAPI」，此处不碰明文；
//   · 没有凭据 / 上游失败 / 返回空 ⇒ 如实写失败行，绝不拿本地池子编造“在线内容”；
//   · 默认查询词只是问句，不是内容；内容一律来自本次真实上游返回。
const PREFIX = 'sa_'
const CATEGORY = '在线插件'

const MODULES = [
  { key: PREFIX + 'acrostic', id: 'acrostic-showapi', label: '在线·藏头诗', icon: '✍️', param: 'query', query: '春天', note: 'ShowAPI 藏头诗生成' },
  { key: PREFIX + 'disease', id: 'disease-showapi', label: '在线·疾病查询', icon: '🩺', param: 'query', query: '感冒', note: 'ShowAPI 在线疾病查询' },
  { key: PREFIX + 'dream', id: 'dream-showapi', label: '在线·周公解梦', icon: '💭', param: 'query', query: '梦见春天', note: 'ShowAPI 周公解梦' },
  { key: PREFIX + 'health', id: 'health-showapi', label: '在线·健康知识', icon: '❤️', param: 'query', query: '健康小知识', note: 'ShowAPI 健康知识（90）' },
  { key: PREFIX + 'love', id: 'horoscope-pairing-showapi', label: '在线·星座配对', icon: '💞', param: 'query', query: '白羊座 配 金牛座', note: 'ShowAPI 在线星座配对' },
  { key: PREFIX + 'horoscope', id: 'horoscope-showapi', label: '在线·星座运势', icon: '♈', param: 'query', query: '白羊座 今日运势', note: 'ShowAPI 在线星座运势' },
  { key: PREFIX + 'hotsearch', id: 'hotsearch-showapi', label: '在线·热搜榜', icon: '🔥', param: 'query', query: '热搜', note: 'ShowAPI 在线热搜（3628-1）' },
  { key: PREFIX + 'hotwords', id: 'hotwords-showapi', label: '在线·热词排行', icon: '📈', param: 'query', query: '热词', note: 'ShowAPI 网络搜索热词排行' },
  { key: PREFIX + 'almanacOnline', id: 'lunar-showapi', label: '在线·黄历查询', icon: '📿', param: 'query', query: '今日黄历', note: 'ShowAPI 黄历查询（856）' },
  { key: PREFIX + 'onlineNews', id: 'news-showapi', label: '在线·新闻', icon: '📰', param: 'query', query: '今日要闻', note: 'ShowAPI 在线新闻' },
  { key: PREFIX + 'number', id: 'number-fortune-showapi', label: '在线·号码吉凶', icon: '🔢', param: 'query', query: '8', note: 'ShowAPI 号码吉凶测算' },
  { key: PREFIX + 'poetry', id: 'poetry-showapi', label: '在线·诗词', icon: '📜', param: 'query', query: '春天', note: 'ShowAPI 在线诗词' },
  { key: PREFIX + 'poison', id: 'poison-soup-showapi', label: '在线·毒鸡汤', icon: '🥣', param: 'query', query: '来一碗毒鸡汤', note: 'ShowAPI 毒鸡汤生成' },
  // 菜谱特殊：分类词只当检索词，插件侧（mode:'random'）随机挑一道真实菜并按 id 补全详情，
  // compact:true ⇒ 早报只取前 8 行的硬约束下也能拿到「菜名 + 简介 + 食材 + 前 3 步」。
  // 2026-12-10 修复：此前直接把「家常菜」当菜名查，推出去是空壳条目（无简介/无步骤）。
  { key: PREFIX + 'recipeOnline', id: 'recipe-showapi', label: '在线·菜谱', icon: '🍜', param: 'dish', query: '家常菜', note: 'ShowAPI 在线菜谱（每次随机取一道家常菜，含食材与做法）', extra: { mode: 'random', compact: true, category: '家常菜' } },
  { key: PREFIX + 'zodiac', id: 'zodiac-horoscope-showapi', label: '在线·生肖运势', icon: '🐲', param: 'query', query: '生肖今日运势', note: 'ShowAPI 生肖运势查询' }
]

const BY_KEY = {}
for (const m of MODULES) BY_KEY[m.key] = m

function isShowapiKey(k) {
  return Object.prototype.hasOwnProperty.call(BY_KEY, String(k || ''))
}

/** 只把「在线插件」这一组加进早报模块元数据，def:false ⇒ 不打勾，老任务零影响 */
function metaOf() {
  const out = {}
  for (const m of MODULES) {
    out[m.key] = { icon: m.icon, label: m.label, category: CATEGORY, def: false, note: m.note || '' }
  }
  return out
}

/** 插件统一返回 result.replyText；个别插件没有就用 summary / items 兜底，不猜内容 */
function textOf(result) {
  const r = result || {}
  const s = String(r.replyText || '').trim()
  if (s) return s
  const sum = String(r.summary || '').trim()
  if (sum) return sum
  const items = Array.isArray(r.items) ? r.items : []
  const lines = items.slice(0, 8).map((it, i) => {
    const o = it && typeof it === 'object' ? it : {}
    const title = String(o.title || o.name || o.word || o.keyword || '').trim()
    const desc = String(o.summary || o.desc || o.content || o.text || o.meaning || '').trim()
    return title || desc ? (i + 1) + '. ' + (title ? title + (desc && desc !== title ? '：' + desc.slice(0, 80) : '') : desc.slice(0, 80)) : ''
  }).filter(Boolean)
  return lines.join('\n')
}

module.exports = { PREFIX, CATEGORY, MODULES, BY_KEY, isShowapiKey, metaOf, textOf }
