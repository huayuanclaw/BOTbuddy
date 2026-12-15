// 微信文章搜索（内嵌搜狗微信）来宾页面域名白名单 —— 主进程唯一判据
// ---------------------------------------------------------------------------
// 与 qqplatform-guard.js 完全分开：QQ 开放平台工作台里嵌的是腾讯登录页，
// 绝不能因为加了搜狗搜索就把搜狗域名塞进登录页白名单；反之亦然。
// 主进程通过「来宾当前 URL 属于哪张白名单」判断它是哪一类 webview。
// ---------------------------------------------------------------------------
const ALLOWED_HOSTS = [
  'wx.sogou.com',
  'weixin.sogou.com',
  'sogou.com',
  'mp.weixin.qq.com',
]

const DEFAULT_URL = 'https://wx.sogou.com/pcindex/'

function isHostAllowed(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '')
  if (!h) return false
  return ALLOWED_HOSTS.some((allow) => h === allow || h.endsWith('.' + allow))
}

function isUrlAllowed(raw) {
  try {
    const u = new URL(String(raw || ''))
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    return isHostAllowed(u.hostname)
  } catch (e) {
    return false
  }
}

module.exports = { ALLOWED_HOSTS, DEFAULT_URL, isHostAllowed, isUrlAllowed }
