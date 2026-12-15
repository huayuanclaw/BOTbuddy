// 定时侧「按记录自身机器人」重绑 QQ 凭据（脱离 /api 请求上下文）
//
// 🚨 2026-11-07 根因（用户截图：定时任务 08:00:05 定时触发「MOCK 模式：返回演示数据」，
//    而 10:13 手动触发「已发送」）：
//    /api 分发处会用 qq.withBotCredential 绑定「当前登录用户」激活机器人的凭据，
//    但 scheduler → tasks.scanDue / daily.scanDue / keyword.scanDue 是**没有 HTTP 请求**的
//    调用链，AsyncLocalStorage 为空 ⇒ qqClient 只能回退 .env（本机为空）⇒ isMock() 恒 true
//    ⇒ 库里明明存着 AppSecret，到点发送却永远返回 MOCK，执行日志记「失败 1」。
//    订阅域（subscribe.js::recCredential）已经修过一次，定时任务 / 早报 / 关键词三条链没跟上。
//
// 归属铁律：只按**记录自身**的 botAppId 查 user_bots；缺 appId / 查不到 secret ⇒ fail-closed，
//    绝不回退 .env、绝不借用演示机器人、绝不因为 /api 上下文存在就跳过校验。
// 与 subscribe.js::recCredential 同口径，但本模块额外提供「在绑定上下文里执行发送」的包装，
//    让三个调用方只写一次、且不会把 MOCK 的 ok:true 当成功。

function getQQ() {
  // 惰性 require：守卫脚本往 require.cache 注入假 QQ 客户端时也能拿到替身
  try { return require('./qqClient') } catch (e) { return null }
}

function hasCredentialApi(qq) {
  return !!(qq && typeof qq.currentCred === 'function' && typeof qq.withBotCredential === 'function')
}

/**
 * 按 appId 查出这台机器人自己的凭据。查不到 / 没有 secret ⇒ null（绝不编造）。
 * coll 与 actions 的入参同形：coll('user_bots').findOne({...})
 */
async function findCredential(coll, appId) {
  const id = String(appId == null ? '' : appId).trim()
  if (!id || typeof coll !== 'function') return null
  let row = null
  try {
    const bots = coll('user_bots')
    row = (await bots.findOne({ appId: id })) || (await bots.findOne({ botAppId: id }))
  } catch (e) { return null }
  if (!row || !String(row.appSecret || '').trim()) return null
  return {
    appId: String(row.appId || id),
    secret: String(row.appSecret),
    environment: row.environment === 'sandbox' ? 'sandbox' : 'production',
    source: 'record',
  }
}

/**
 * 解析发送门控：
 *   { ok:true,  bound:true  } —— 当前调用链已绑定同一台机器人的有效凭据，直接发
 *   { ok:true,  bound:false, cred } —— 定时侧，必须用 cred 重绑后再发
 *   { ok:false, err } —— 缺 appId / 本机没有这台机器人的凭据，禁止调用 QQ 接口
 */
async function resolve(coll, appId) {
  const id = String(appId == null ? '' : appId).trim()
  const qq = getQQ()
  // 兜底：qqClient 的老版本/测试替身根本没有凭据 API 时，不存在「重绑」这件事；
  // 此时保持调用链原样，发送结果仍由 qqClient 的三级判定兜底（MOCK 必判失败），不伪造凭据。
  if (!hasCredentialApi(qq)) return { ok: true, bound: true, cred: null, err: '' }
  if (!id) {
    return { ok: false, bound: false, cred: null, err: '记录缺少所属机器人（botAppId），按失败处理：请删除后重新创建' }
  }
  const cur = qq.currentCred() || {}
  if (cur.secret && String(cur.appId || '') === id) {
    return { ok: true, bound: true, cred: null, err: '' }
  }
  const cred = await findCredential(coll, id)
  if (!cred) {
    return {
      ok: false, bound: false, cred: null,
      err: '机器人 ' + id + ' 在本机没有可用 QQ 凭据（AppID/AppSecret）；请到「我的机器人」添加并校验凭据',
    }
  }
  return { ok: true, bound: false, cred: cred, err: '' }
}

/** 在 resolve 得到的门控里执行 fn；异常不外抛，统一成 { ok, err, value } */
async function run(gate, fn) {
  if (!gate || !gate.ok) {
    return { ok: false, err: String((gate && gate.err) || '凭据不可用'), value: null }
  }
  const qq = getQQ()
  try {
    const value = gate.bound ? await fn() : await qq.withBotCredential(gate.cred, fn)
    return { ok: true, err: '', value: value }
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e), value: null }
  }
}

module.exports = { findCredential, resolve, run, hasCredentialApi }
