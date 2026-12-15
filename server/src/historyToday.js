'use strict'
// 「历史上的今天」真实数据源（桌面端主程序侧，2026-11-17）
// ---------------------------------------------------------------------------
// 背景（主人截图事故）：QQ 点「历史上的今天」按钮（data=历史，enter=true 会同时
//   发一条文本「历史」）→ 文本在 qqGateway ② 段被真心话抽题历史别名「历史」劫持，
//   返回「🕘 抽题历史」，还把 32 位 openid 当昵称拼进正文。即使不被劫持，
//   commandDefs「历史」也只有静态兜底「暂时无法获取历史数据，请检查 AI 配置后重试」
//   ——主源根本不需要 AI，这句是误导。
//
// 本模块与云端 cloudfunctions/qq-bot-webhook 的 _historyToday 同源同口径：
//   · 主源 = 60s 聚合接口 https://60s.viki.moe/v2/today_in_history（免 key、免 AI）
//   · 只取 data.items[].{year,title}，拼「年份 年 · 标题」，截断 HISTORY_TODAY_MAX
//   · 任何失败（无网 / 非 200 / 空数据 / 异常）一律返回 null，由调用方走如实兜底，
//     绝不编造史实、绝不回退 AI 生成式编年史。
//   · deps.fetchImpl 可注入，守卫用假 fetch 真跑解析，不依赖公网。
// ---------------------------------------------------------------------------
const HISTORY_TODAY_URL = 'https://60s.viki.moe/v2/today_in_history'
const HISTORY_TODAY_MAX = 10
const TIMEOUT_MS = 10000

const HEADERS = {
  'Referer': 'https://60s.viki.moe',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
}

function errText(e) { return String((e && e.message) || e || '') }

/**
 * 主源解析：返回 { date, lines:[ '1745 年 · ...' ] } 或 null（fail-closed）。
 * @param {object} deps { fetchImpl?: (url, init) => Promise<{ok,status,json()}> }
 */
async function fromApi(deps) {
  const doFetch = (deps && deps.fetchImpl) || ((url, init) => fetch(url, init))
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  let timer = null
  try {
    const init = { headers: HEADERS }
    if (ctl) { init.signal = ctl.signal; timer = setTimeout(() => ctl.abort(), TIMEOUT_MS) }
    const r = await doFetch(HISTORY_TODAY_URL, init)
    if (!r || (r.ok === false) || (r.status && r.status !== 200)) return null
    const data = await r.json()
    const d = (data && data.data) || {}
    const items = Array.isArray(d.items) ? d.items : []
    const lines = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {}
      const title = String(it.title || '').trim()
      if (!title) continue
      const year = String(it.year || '').trim()
      lines.push((year ? year + ' 年 · ' : '') + title)
      if (lines.length >= HISTORY_TODAY_MAX) break
    }
    if (!lines.length) return null
    return { date: String(d.date || '').trim(), lines: lines }
  } catch (e) {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 组装用户可见正文。取不到真数据返回 null，调用方自己决定如实兜底文案。
 */
async function resolveText(deps) {
  const api = await fromApi(deps)
  if (!api) return null
  const d = new Date()
  const mm = d.getMonth() + 1
  const dd = d.getDate()
  const bullets = api.lines.map(function (s, i) { return (i + 1) + '. ' + s }).join('\n')
  return '📅 **历史上的今天**（' + mm + '月' + dd + '日）\n\n' + bullets + '\n\n💡 历史长河，源远流长～'
}

module.exports = {
  HISTORY_TODAY_URL, HISTORY_TODAY_MAX, TIMEOUT_MS,
  fromApi, resolveText,
}
