// P3 五个业务域共用的「归属 / 门控 / 响应」工具。
// 铁律来源（REFERENCE.md「云函数安全边界·反例与判据」）：
//   ① 归属只用服务端查库得到的 botAppId（ownerUserId 仅审计），缺 appId 一律空数据集，
//      绝不回退系统机器人 / process.env.QQ_APP_ID。
//   ② 敏感 handler 显式 401 门控挡在最前（不依赖入口白名单那一层）。
//   ③ 判权不跨函数：入站只带身份原料（token），appId 由服务端解析。
function scope(user) {
  return { ownerUserId: (user && user.uid) || '', botAppId: (user && user.botAppId) || '' }
}

// 无登录态返回 401 响应；有登录态返回 null（调用方直接 `const g = guard(user); if (g) return g`）
function guard(user) {
  return (user && user.uid) ? null : { ok: false, code: 401, message: '请先登录后再操作' }
}

// 无激活机器人时 fail-closed：返回空数据集，不允许退化成全表查询
function noBot(user) {
  return !(user && user.botAppId)
    ? { ok: true, code: 0, data: null, message: '未绑定激活机器人，返回空数据' }
    : null
}

function ok(data, message) {
  return { ok: true, code: 0, data: data === undefined ? null : data, message: message || 'ok' }
}
function fail(message, code) {
  return { ok: false, code: code || 400, message: message || '操作失败' }
}

// 生成短 ID（与 P1/P2 风格一致）
function newId(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

// 诊断日志脱敏：绝不允许整串 token 落到响应/日志，只给长度 + 前 6 位
function maskSecret(s) {
  const str = String(s || '')
  return { length: str.length, prefix: str.slice(0, 6), configured: !!str }
}

module.exports = { scope, guard, noBot, ok, fail, newId, maskSecret }
