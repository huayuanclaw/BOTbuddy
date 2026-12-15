/**
 * 登录方式（loginType）的中文标签真源 —— 整个桌面端只有这一处做「值 → 文案」映射。
 * ------------------------------------------------------------------
 * 真值来源：server/src/actions/profile.js 的 profileView
 *   `loginType: u.loginType || 'local'`
 * 桌面端注册（server/src/actions/auth.js 的 auth/register）**不写** loginType 字段，
 * 所以桌面账号读回来恒为 'local' —— 即「本机账号」（账号 + 密码，只存在这台电脑）。
 * 登录页也是这个口径：「本机账号体系 · 账号与数据仅保存在这台电脑」。
 *
 * 🚨 铁律：一个字段都不自己造。
 *   · 只有**系统里真实存在**的取值才给中文标签；
 *   · 未知取值**原样透传**（用户看到的是真实值，不是我们编的说法）；
 *   · 缺失时按服务端同一口径回落到「本机账号」（服务端兜底也是 'local'）。
 */
const LABELS: Record<string, string> = {
  local: '本机账号'
}

/** loginType → 中文标签；空值按服务端口径回落到「本机账号」，未知值原样透传 */
export function loginTypeLabel(t: any): string {
  const s = String(t == null ? '' : t).trim()
  if (!s) return LABELS.local
  return Object.prototype.hasOwnProperty.call(LABELS, s) ? LABELS[s] : s
}

/**
 * title / aria 用：把**原始字段值**一起带上，
 * 这样中文标签只是「更好读的别名」，原始值永远查得到、绝不丢失。
 */
export function loginTypeTitle(t: any): string {
  const raw = String(t == null ? '' : t).trim() || 'local'
  const label = loginTypeLabel(raw)
  return label === raw ? '登录方式：' + raw : '登录方式：' + label + '（' + raw + '）'
}
