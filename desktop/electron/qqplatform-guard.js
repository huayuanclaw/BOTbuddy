// QQ 开放平台工作台：内嵌浏览器的域名白名单（主进程唯一判据）
// ---------------------------------------------------------------------------
// 设计原则：
// 1) 内嵌的是「腾讯官方登录页」，不是我们自绘的登录框 —— 软件永不接触 QQ 密码；
// 2) 白名单只放行腾讯开放平台/登录链路域名，子资源（cdn/gtimg 等）由页面自身
//    加载，不受 will-navigate 管辖，无需也不应放行任意第三方域；
// 3) 任何非白名单跳转（含钓鱼链接）一律不在应用内打开，转交系统浏览器并 deny。
// ---------------------------------------------------------------------------

const ALLOWED_HOSTS = [
  'q.qq.com',
  'bot.q.qq.com',
  'connect.qq.com',
  'open.qq.com',
  'ptlogin2.qq.com',
  'ssl.ptlogin2.qq.com',
  'xui.ptlogin2.qq.com',
  'qq.com'
]

const DEFAULT_URL = 'https://q.qq.com/qqbot/dashboard/'

function isHostAllowed(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '')
  if (!h) return false
  return ALLOWED_HOSTS.some((allow) => h === allow || h.endsWith('.' + allow))
}

function isUrlAllowed(raw) {
  try {
    const u = new URL(String(raw || ''))
    // 拒绝 file: / javascript: / data: / devtools: 等一切非网页协议
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    return isHostAllowed(u.hostname)
  } catch (e) {
    return false
  }
}

module.exports = { ALLOWED_HOSTS, DEFAULT_URL, isHostAllowed, isUrlAllowed }
