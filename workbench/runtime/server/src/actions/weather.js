// 标题栏天气跳窗：weather/now（真实天气，绝不编造温度）
//
// 数据真源与早报完全一致（daily.weatherOf）：
//   ① 配了 service_keys.AMAP_KEY → 高德地理编码 + 高德实况天气；
//   ② 没有 Key / 高德失败 → 回退 open-meteo（免 Key 真实源），并把降级原因写进 diag。
// 城市默认取 service_keys 的 AMAP_CITY（缺省上海，与早报同口径），payload.city 可临时覆盖。
//
// 🚨 三条不变量：
//   ① 归属仍按激活的 botAppId 隔离：没绑机器人就 fail-closed，不拿「全局 Key」冒充本机配置；
//   ② 上游失败如实返回 502 + 原因，绝不返回 0℃ / 「晴」这类占位值；
//   ③ 10 分钟内存缓存（同一 botAppId + 城市）避免反复点开就狂打上游；refresh=true 强制刷新。
'use strict'

const svc = require('../serviceKeys')
const daily = require('../daily')
const { guard, ok, fail } = require('./_common')

const CACHE_MS = 10 * 60 * 1000
const cache = new Map() // key = botAppId|城市 → { at, data }

function regAll(reg) {
  reg('weather/now', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人：天气按机器人隔离，请先到「设置 → 我的机器人」绑定', 400)

    const asked = String((payload && payload.city) || '').trim().slice(0, 32)
    const city = asked || await svc.cityFor(coll, user)
    const wantRefresh = !!(payload && payload.refresh)
    const cacheKey = String(user.botAppId) + '|' + city

    const hit = cache.get(cacheKey)
    if (hit && !wantRefresh && Date.now() - hit.at < CACHE_MS) {
      return ok(Object.assign({ cached: true }, hit.data), '天气（本机缓存 ' + Math.round((Date.now() - hit.at) / 60000) + ' 分钟内）')
    }

    let amapKey = ''
    try { amapKey = await svc.amapKeyFor(coll, user) } catch (e) { amapKey = '' }

    let w = null
    try {
      w = await daily.weatherOf(city, { amapKey: amapKey })
    } catch (e) {
      return fail('天气获取异常：' + String((e && e.message) || e), 502)
    }
    if (!w || !w.ok) return fail('天气获取失败：' + String((w && w.err) || '上游未返回数据'), 502)

    const data = {
      city: String(w.city || city),
      text: String(w.text || ''),
      icon: String(w.icon || ''),
      temp: String(w.temp || ''),
      high: String(w.high || ''),
      low: String(w.low || ''),
      rain: Number(w.rain) || 0,
      humidity: String(w.humidity || ''),
      wind: String(w.wind || ''),
      suggestion: String(w.suggestion || ''),
      source: w.source === 'amap' ? '高德地图' : 'open-meteo',
      amap: w.source === 'amap',
      hasKey: !!amapKey,
      diag: Array.isArray(w.diag) ? w.diag.slice(0, 4) : [],
      updatedAt: Date.now()
    }
    cache.set(cacheKey, { at: Date.now(), data })
    return ok(data, (data.amap ? '高德实况天气' : '免 Key 天气源') + ' · ' + data.city)
  })
}

module.exports = { regAll }
