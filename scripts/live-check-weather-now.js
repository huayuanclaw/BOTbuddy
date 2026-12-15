'use strict'
// 「标题栏天气跳窗」后端链路真库核对（2026-12-12）
//
// 验证 weather/now 走的是真实天气源：
//   ① 有 service_keys.AMAP_KEY 时优先高德实况（source=高德地图）；
//   ② 没有 Key 时回退 open-meteo（source=open-meteo），并在 diag 里如实写明降级原因；
//   ③ 城市默认取 AMAP_CITY（缺省上海），payload.city 可临时覆盖；
//   ④ 上游失败如实 502 + 原因，绝不返回占位温度；
//   ⑤ 10 分钟缓存命中（第二次请求 cached=true）。
//
// 只读：不写库、不发消息。命名不带 verify- 前缀（真库/真网络环境才有意义）。
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-weather-now.js

const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 无 .env 继续 */ }
}

const db = require(path.join(ROOT, 'server/src/db'))
const { dispatch } = require(path.join(ROOT, 'server/src/actions/index'))
const svc = require(path.join(ROOT, 'server/src/serviceKeys'))

const UID = String(process.env.LIVE_UID || 'u_c95eb3c63c35d743')
const APPID = String(process.env.LIVE_APPID || '1903406947')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}

async function main() {
  await db.connect()
  const coll = name => db.collection(name)
  const user = { uid: UID, botAppId: APPID }

  const city = await svc.cityFor(coll, user)
  const key = await svc.amapKeyFor(coll, user)
  console.log('账号=' + UID + ' 机器人=' + APPID)
  console.log('默认城市=' + city + ' 高德 Key=' + (key ? '已配置（' + key.length + ' 位）' : '未配置'))

  console.log('\n=== ① weather/now 实况 ===')
  const r1 = await dispatch('weather/now', { user, payload: {}, coll })
  if (!r1.ok) {
    ok('A1 天气获取失败时如实返回原因（不编温度）', !!r1.message, JSON.stringify(r1))
    console.log('  原因：' + r1.message)
  } else {
    const d = r1.data || {}
    console.log('  ' + JSON.stringify(d))
    ok('A1 返回真实温度与城市', !!d.temp && !!d.city, JSON.stringify(d))
    ok('A2 来源标注与 Key 状态一致', (key ? d.source === '高德地图' : d.source === 'open-meteo'),
      'source=' + d.source + ' hasKey=' + d.hasKey)
    ok('A3 有穿衣建议', !!d.suggestion)
  }

  console.log('\n=== ② 缓存 ===')
  const r2 = await dispatch('weather/now', { user, payload: {}, coll })
  ok('B1 第二次请求命中本机缓存（不打上游）', !!r2.ok && !!r2.data && r2.data.cached === true, JSON.stringify(r2 && r2.data && { cached: r2.data.cached }))

  console.log('\n=== ③ 城市覆盖 + 强制刷新 ===')
  const r3 = await dispatch('weather/now', { user, payload: { city: '北京', refresh: true }, coll })
  ok('C1 指定城市能查（北京）', !!r3.ok && !!r3.data && /北京/.test(String(r3.data.city)), JSON.stringify(r3 && r3.data && { city: r3.data.city, err: r3.message }))

  console.log('\n=== ④ fail-closed ===')
  const r4 = await dispatch('weather/now', { user: { uid: '', botAppId: '' }, payload: {}, coll })
  ok('D1 未登录 401', !r4.ok && r4.code === 401, JSON.stringify(r4))
  const r5 = await dispatch('weather/now', { user: { uid: UID, botAppId: '' }, payload: {}, coll })
  ok('D2 未绑机器人 fail-closed', !r5.ok && /未绑定激活机器人/.test(String(r5.message)), JSON.stringify(r5))

  console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail === 0 ? 0 : 1)
}

main().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exit(1) })
