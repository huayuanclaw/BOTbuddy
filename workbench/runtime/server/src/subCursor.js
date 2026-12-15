'use strict'
// 订阅推送判新唯一真源（2026-11-09）。
//
// 为什么单独成模块：判新逻辑此前散落在 subscribe.js 的 newItems(items, cursor) 里，
// 靠「遍历抓取列表、遇到上次游标那条就 break」判新增，隐含两个不成立的前提：
//   ① 抓取结果严格按时间倒序；② 上次那条一定还在抓取窗口里。
// 公众号 / 文章源实际返回的是**乱序历史归档**（一次 8 条跨多个月份），游标一旦滚出窗口
// 或列表乱序，break 永不触发 ⇒ 整页历史被当成新增下发；推完又把 fresh[0]（未必最新）
// 写成新游标，下一轮继续全量推 ⇒ 反复推送历史旧内容。
//
// 现在的口径（与用户要求逐条对应）：
//   · 仅推送「自上次成功推送后新增」的内容：seenIds 指纹集合 + lastPushTs 时间水位双判据；
//   · 首次订阅：整批记入基线，一条都不推，不回溯历史；
//   · 重复触发：指纹命中 / 早于水位 ⇒ 判为历史，零下发；
//   · 推送失败重试：失败分支不调用 advancePatch，游标与水位原地不动 ⇒ 下轮同一批自动重试；
//   · 新内容不遗漏：水位取「上次成功推送批次里条目的最大 ts」，而不是推送时刻 now，
//     避免把「已发布但抓取稍晚」的合法新文章误挡；ts=0 的条目不受水位约束，只靠指纹去重。
//
// 纯函数、零外部依赖，便于守卫用 vm 真跑（不碰网络 / 数据库）。

const SEEN_MAX = 300          // 已处理指纹上限（抓取窗口 max=10，足够覆盖很长历史）

/** 条目稳定指纹：id 优先，缺失时退到 url / title；空串代表无效条目（跳过）。 */
function fingerprint(it) {
  const x = it || {}
  const id = String(x.id == null ? '' : x.id).trim()
  if (id) return 'id:' + id
  const url = String(x.url == null ? '' : x.url).trim().replace(/[?#].*$/, '')
  if (url) return 'url:' + url
  const title = String(x.title == null ? '' : x.title).trim()
  if (title) return 'title:' + title
  return ''
}

/** 条目指纹列表（含 id 与 url/title 辅助指纹），用于把同一条内容的多种形态都认出来。 */
function fingerprints(it) {
  const x = it || {}
  const out = []
  const id = String(x.id == null ? '' : x.id).trim()
  if (id) out.push('id:' + id)
  const url = String(x.url == null ? '' : x.url).trim().replace(/[?#].*$/, '')
  if (url) out.push('url:' + url)
  const title = String(x.title == null ? '' : x.title).trim()
  if (title) out.push('title:' + title)
  return out
}

function tsOf(it) {
  const t = Number(it && it.ts) || 0
  return t > 0 ? t : 0
}

/** 按发布时间倒序（新→旧）；ts=0 视为未知，排在后面但保持源内相对顺序（稳定排序）。 */
function sortByTsDesc(items) {
  return (Array.isArray(items) ? items.slice() : []).sort(function (a, b) {
    const ta = tsOf(a), tb = tsOf(b)
    if (!ta && !tb) return 0
    if (!ta) return 1
    if (!tb) return -1
    return tb - ta
  })
}

/**
 * 是否已建立基线。首次订阅（addSub）三项全空 ⇒ false。
 * 老记录只有 lastPushedItemId（升级前的字段），也算已建基线，见 waterTs 的兜底。
 */
function hasBaseline(rec) {
  const r = rec || {}
  return !!(String(r.lastPushedItemId || '').trim() || r.lastBaselineAt ||
    (Array.isArray(r.seenIds) && r.seenIds.length))
}

/** 已处理指纹集合：seenIds（新记录）+ 老记录的 lastPushedItemId（兼容升级前数据）。 */
function seenSet(rec) {
  const r = rec || {}
  const set = Object.create(null)
  const arr = Array.isArray(r.seenIds) ? r.seenIds : []
  for (const k of arr) { const s = String(k || '').trim(); if (s) set[s] = 1 }
  const legacy = String(r.lastPushedItemId || '').trim()
  if (legacy) set['id:' + legacy] = 1
  return set
}

/**
 * 时间水位：只允许「ts 严格晚于上次成功推送批次里最晚一条」的内容通过。
 * 新记录用 lastPushTs；升级前的老记录没有该字段，退到上次推送时刻 lastPushAt，
 * 同样能挡住「上次推送之前就已存在的历史文章」。
 */
function waterTs(rec) {
  const r = rec || {}
  const w = Number(r.lastPushTs) || 0
  if (w > 0) return w
  // 升级前的老记录没有 lastPushTs：退到「上次推送时刻」，再退到「建基线时刻」，
  // 保证这批老订阅升级后也不会把窗口里的历史归档重新推一遍。
  const at = r.lastPushAt ? new Date(r.lastPushAt).getTime() : 0
  if (at && isFinite(at) && at > 0) return at
  const bl = r.lastBaselineAt ? new Date(r.lastBaselineAt).getTime() : 0
  return (bl && isFinite(bl) && bl > 0) ? bl : 0
}

function maxTs(items) {
  let m = 0
  for (const it of (Array.isArray(items) ? items : [])) {
    const t = tsOf(it)
    if (t > m) m = t
  }
  return m
}

// 水位绝不允许超前当前时刻：某些源会给出未来时间戳（时区 / 脏数据），
// 若照单全收，之后所有正常新内容都会被判成历史 ⇒ 永久漏推。
function clampWater(t, now) {
  const n = Number(now) || Date.now()
  const v = Number(t) || 0
  if (v <= 0) return 0
  return Math.min(v, n)
}

/**
 * 判新增：唯一入口。返回按时间倒序（新→旧）的 fresh 数组。
 * 无基线时返回空数组，由调用方走「首次订阅建基线，不推历史」分支。
 *
 * 判据（任一命中即判为历史，绝不下发）：
 *   ① 主指纹或任一辅助指纹已在 seenSet 里（成功推送过 / 已入汇总队列认领过）；
 *   ② 有明确 ts 且 ts <= 水位（上次成功推送之前就已存在）。
 */
function freshItems(items, rec) {
  if (!hasBaseline(rec)) return []
  const seen = seenSet(rec)
  const water = waterTs(rec)
  const sorted = sortByTsDesc(items)
  const out = []
  for (const it of sorted) {
    if (!it) continue
    const keys = fingerprints(it)
    if (!keys.length) continue
    if (keys.some(function (k) { return !!seen[k] })) continue
    const t = tsOf(it)
    if (t && water && t <= water) continue
    out.push(it)
  }
  return out
}

function mergeSeen(rec, items) {
  const out = []
  const dedup = Object.create(null)
  function add(k) {
    const s = String(k == null ? '' : k).trim()
    if (!s || dedup[s]) return
    dedup[s] = 1
    out.push(s)
  }
  // 本批（最近）排前面，再补历史已处理的，最后按上限截断
  for (const it of (Array.isArray(items) ? items : [])) {
    for (const k of fingerprints(it)) add(k)
  }
  const arr = Array.isArray(rec && rec.seenIds) ? rec.seenIds : []
  for (const k of arr) add(k)
  const legacy = String((rec && rec.lastPushedItemId) || '').trim()
  if (legacy) add('id:' + legacy)
  return out.slice(0, SEEN_MAX)
}

/** 首次订阅：整批记入基线，绝不推送任何历史内容。 */
function baselinePatch(rec, items, now) {
  const sorted = sortByTsDesc(items)
  const top = maxTs(sorted)
  const t = Number(now) || Date.now()
  return {
    seenIds: mergeSeen(rec, sorted),
    lastPushTs: clampWater(top || t, t),
    lastPushedItemId: String((sorted[0] && sorted[0].id) || '') || fingerprint(sorted[0]),
    lastBaselineAt: t,
  }
}

/**
 * 成功下发之后才调用：推进指纹集合 + 水位 + 游标。
 * 🚨 发送失败一律不得调用本函数，否则下轮同一批会被判成历史 ⇒ 消息永久丢失。
 */
function advancePatch(rec, items, now) {
  const sorted = sortByTsDesc(items)
  if (!sorted.length) return {}
  const top = maxTs(sorted)
  const prevWater = waterTs(rec)
  const nextWater = top > prevWater ? top : prevWater
  return {
    seenIds: mergeSeen(rec, sorted),
    lastPushTs: clampWater(nextWater, now),
    lastPushedItemId: String((sorted[0] && sorted[0].id) || '').trim(),
  }
}

/**
 * 汇总入队（尚未真正下发）：只认领指纹防重复入队，**刻意不推进水位与游标**。
 * 队列发送失败时内容仍保留在 pendingItems，到点重发不依赖判新 ⇒ 不遗漏。
 */
function claimPatch(rec, items) {
  const sorted = sortByTsDesc(items)
  if (!sorted.length) return {}
  return { seenIds: mergeSeen(rec, sorted) }
}

module.exports = {
  SEEN_MAX,
  fingerprint, fingerprints, tsOf, sortByTsDesc,
  hasBaseline, seenSet, waterTs, maxTs, clampWater,
  freshItems, mergeSeen, baselinePatch, advancePatch, claimPatch,
}
