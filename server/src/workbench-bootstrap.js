/* BOTbuddy 个人工作台 · Web 运行垫片
 * ---------------------------------------------------------------------------
 * 由 server/src/workbench.js 注入到 index.html（同源 /workbench/bootstrap.js），
 * 用途：在**没有 Electron preload** 的浏览器里，提供与 desktop/electron/preload.js
 * 完全同名的 window.botApi 契约，让全部 21+ 个页面 TSX 一行都不用改。
 *
 * 与桌面版的差异只有「能力降级」，没有「接口改名」：
 *   - baseUrl        → 同源 '/api'（桌面版是 http://127.0.0.1:3000/api）
 *   - isElectron      → false（页面已有浏览器预览降级分支）
 *   - credential*    → fail-closed：网页不提供 DPAPI，密码绝不写 localStorage
 *   - ensureBackend / restartBackend → 后端由工作台托管，页面无权拉起/重启
 *   - 内嵌 webview   → 页面按 isElectron=false 自行降级为「粘贴链接」
 *   - 站外跳转/代理  → 服务端下发的最小 host 白名单
 *
 * ⚠️ 本文件是浏览器直接执行的普通脚本，不带模块语法（无 require / import / TS），
 *    由 <script src="/workbench/bootstrap.js"> 引入，受 index.html 的 CSP 'self' 放行。
 * ⚠️ ALLOWED_HOSTS 的值由服务端读取 workbuddy.json 后注入占位符，勿手写真实域名。
 */
;(function () {
  'use strict'
  if (window.__BOTBUDDY_WORKBENCH__) return
  window.__BOTBUDDY_WORKBENCH__ = { mode: 'web', isElectron: false, version: '1.0.0' }

  // 网页环境标记：CSS 用 html[data-wb-web] 精准命中浏览器端做布局微调，桌面 Electron 无此属性零影响。
  try { document.documentElement.setAttribute('data-wb-web', '1') } catch (e) {}

  var ALLOWED_HOSTS = __WB_ALLOWED_HOSTS__

  function hostAllowed(host) {
    var h = String(host || '').toLowerCase()
    if (!h) return false
    for (var i = 0; i < ALLOWED_HOSTS.length; i++) {
      var a = String(ALLOWED_HOSTS[i]).toLowerCase()
      if (h === a) return true
      if (a.charAt(0) === '.' && h.slice(-a.length) === a) return true
      if (h.slice(-(a.length + 1)) === '.' + a) return true
    }
    return false
  }

  function parseUrl(raw) {
    try { return new URL(String(raw || ''), window.location.origin) }
    catch (e) { return null }
  }

  // 与桌面主进程 qqplatform-guard / wxsearch-guard 同口径：只放行 https + 白名单 host。
  function checkUrl(raw) {
    var u = parseUrl(raw)
    if (!u) return false
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    if (u.protocol === 'http:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return false
    return hostAllowed(u.hostname)
  }

  function openExternal(raw) {
    var u = parseUrl(raw)
    if (!u || !checkUrl(raw)) return { ok: false, reason: '目标地址不在允许名单内，已拒绝打开' }
    try { window.open(u.href, '_blank', 'noopener,noreferrer') }
    catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
    return { ok: true }
  }

  async function readClipboard() {
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) return ''
      return await navigator.clipboard.readText()
    } catch (e) { return '' }
  }

  // 密码安全：网页端没有系统级加密，一律不落盘（fail-closed）。
  // 登录页已有的降级提示「保存密码需桌面客户端 / 密码未保存」会如实显示。
  var NO_STORE = { ok: false, reason: '网页工作台不提供系统级加密存储，密码不会写入本地' }
  function credentialGet() { return Promise.resolve(NO_STORE) }
  function credentialSet() { return Promise.resolve(NO_STORE) }
  function credentialClear() { return Promise.resolve({ ok: true }) }

  // 后端由工作台托管：绝不因为一次网络抖动就在页面里尝试重启服务。
  var NO_RESTART = { ok: false, reason: '后端由工作台托管，页面无权重启' }
  function ensureBackend() { return Promise.resolve(NO_RESTART) }
  function restartBackend() { return Promise.resolve(NO_RESTART) }

  // 受控站外读取：走服务端 /workbench/proxy，由服务端再做一次白名单 + 体积 + 超时校验。
  async function proxy(url, options) {
    var opts = options || {}
    var method = String(opts.method || 'GET').toUpperCase()
    if (method !== 'GET') return { ok: false, message: '工作台代理仅支持 GET' }
    try {
      var r = await fetch('/workbench/proxy?url=' + encodeURIComponent(String(url || '')), { method: 'GET' })
      var ct = String(r.headers.get('content-type') || '')
      var body = ct.indexOf('json') >= 0 ? await r.json() : await r.text()
      return { ok: r.ok, status: r.status, data: body }
    } catch (e) { return { ok: false, message: String((e && e.message) || e) } }
  }

  // WorkBuddy 托管分享链接要求请求带 ?sharecode=…，否则平台网关直接 403「链接不完整」。
  // 这里把页面地址里的 sharecode 透传到同源 /api，服务端 mybot/callback_url 才能生成
  // 真正可填到 QQ 开放平台的回调地址（localhost 占位值对 QQ 服务器毫无意义）。
  var wbShareCode = ''
  try {
    if (typeof location !== 'undefined' && location.search) {
      wbShareCode = new URLSearchParams(location.search).get('sharecode') || ''
    }
  } catch (e) { wbShareCode = '' }

  window.botApi = {
    baseUrl: '/api' + (wbShareCode ? '?sharecode=' + encodeURIComponent(wbShareCode) : ''),
    isElectron: false,
    proxy: proxy,
    ensureBackend: ensureBackend,
    restartBackend: restartBackend,
    credentialGet: credentialGet,
    credentialSet: credentialSet,
    credentialClear: credentialClear,
    readClipboard: readClipboard,
    openExternal: openExternal,
    checkUrl: function (url) { return Promise.resolve(checkUrl(url)) },
    wxCheckUrl: function (url) { return Promise.resolve(checkUrl(url)) },
    wxOpenExternal: openExternal,
    onWxNotice: function () { return function () {} }
  }
})()
