'use strict'
// 文件夹插件的「受控外部 HTTP」唯一通道（主程序侧，插件拿不到原始网络能力）。
//
// 为什么需要它：1.0 的插件只有 readAsset / readData，接不了在线数据源。
// 本次按最小权限补一条出站通道，而不是把 fetch / https 直接塞给插件：
//   · host 由 manifest.network 声明，运行时二次校验（域名白名单，拒绝 IP / 内网 / 任意域名）；
//   · 目标路径必须在 manifest.network.allowPaths 里，插件不能拼出任意 URL；
//   · appKey 由主程序从 plugin_credentials 读出后注入 query，插件永远拿不到明文；
//   · 请求方法只允许 GET / POST(form-urlencoded)，强制超时与响应体大小上限；
//   · 响应只解析 JSON；上游状态码 / 错误文本逐字回，绝不伪造成功或编造业务数据；
//   · 任何日志与错误信息都不包含 appKey（只出现 host / path / status）。
//
// scheme / port / allowHosts 只能由主程序（或守卫的本地真跑桩）提供，
// 生产调用固定 https:443。插件 spec 里不存在这些字段，也无法覆盖它们。
const https = require('https')
const http = require('http')

const DEFAULT_TIMEOUT_MS = 6500
const DEFAULT_MAX_BYTES = 512 * 1024
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i
const PATH_RE = /^\/[a-z0-9_./-]*$/i

function fail(code, message) {
  return { ok: false, error: { code, message } }
}

function formEncode(obj) {
  const out = []
  const src = obj && typeof obj === 'object' ? obj : {}
  for (const k of Object.keys(src)) {
    const v = src[k]
    if (v === undefined || v === null) continue
    out.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
  }
  return out.join('&')
}

/**
 * 发起一次受控 JSON 请求。
 * @param {object} o 主程序构造的参数（插件不可控）：
 *   host / path / method / form / query / appKey / timeoutMs / maxBytes /
 *   allowHosts / allowPaths / scheme / port
 * @returns {Promise<{ok:true,data:*,statusCode:number,bytes:number,ms:number}|
 *                   {ok:false,error:{code,message}}>}
 */
async function requestJson(o) {
  const opt = o || {}
  const host = String(opt.host || '')
  const allowHosts = Array.isArray(opt.allowHosts) ? opt.allowHosts.map(String) : []
  const allowPaths = Array.isArray(opt.allowPaths) ? opt.allowPaths.map(String) : []
  const pathName = String(opt.path || '')
  const scheme = opt.scheme === 'http' ? 'http' : 'https'
  const port = Number(opt.port || (scheme === 'https' ? 443 : 80))
  const timeoutMs = Math.min(Math.max(Number(opt.timeoutMs) || DEFAULT_TIMEOUT_MS, 500), 15000)
  const maxBytes = Math.min(Math.max(Number(opt.maxBytes) || DEFAULT_MAX_BYTES, 1024), 2 * 1024 * 1024)
  const method = opt.method === 'GET' ? 'GET' : 'POST'

  if (!HOST_RE.test(host) || allowHosts.indexOf(host) < 0) {
    return fail('HTTP_HOST_FORBIDDEN', '外部请求目标不在插件声明的域名白名单内：' + (host || '（空）'))
  }
  if (!PATH_RE.test(pathName) || pathName.indexOf('..') >= 0 || allowPaths.indexOf(pathName) < 0) {
    return fail('HTTP_PATH_FORBIDDEN', '外部请求路径不在插件声明的白名单内：' + (pathName || '（空）'))
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return fail('HTTP_PORT_FORBIDDEN', '外部请求端口不合法：' + String(opt.port))
  }

  const query = Object.assign({}, (opt.query && typeof opt.query === 'object') ? opt.query : {})
  // 凭据只在这里出现一次，且只写进请求 URL；不写日志、不写错误、不给插件。
  if (opt.appKey) query.appKey = String(opt.appKey)
  const qs = formEncode(query)
  const fullPath = pathName + (qs ? '?' + qs : '')
  const body = method === 'POST' ? formEncode(opt.form) : ''
  const headers = {}
  if (method === 'POST') {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    headers['content-length'] = Buffer.byteLength(body)
  }
  headers.accept = 'application/json'

  const mod = scheme === 'http' ? http : https
  const started = Date.now()
  return new Promise(resolve => {
    let settled = false
    const done = v => { if (!settled) { settled = true; resolve(v) } }
    let req
    try {
      req = mod.request({ host, port, path: fullPath, method, headers, timeout: timeoutMs }, res => {
        const status = Number(res.statusCode || 0)
        if (status !== 200) {
          res.resume()
          done(fail('HTTP_STATUS', '上游返回 HTTP ' + status + '（' + host + pathName + '）'))
          return
        }
        const chunks = []
        let size = 0
        let overflow = false
        res.on('data', c => {
          if (overflow) return
          size += c.length
          if (size > maxBytes) {
            overflow = true
            chunks.length = 0
            // 不带 error 地拆除连接：req.destroy(err) 会把错误抛到未处理的
            // 'error' 事件上（Node 22 实测直接崩进程），这里先 settled 再静默断开。
            done(fail('HTTP_TOO_LARGE', '上游响应超过 ' + maxBytes + ' 字节上限，已中止读取'))
            res.destroy()
            req.destroy()
            return
          }
          chunks.push(c)
        })
        res.on('end', () => {
          if (settled || overflow) return
          const text = Buffer.concat(chunks).toString('utf8')
          let data = null
          try { data = JSON.parse(text) } catch (e) {
            done(fail('HTTP_INVALID_JSON', '上游返回的不是合法 JSON：' + String((e && e.message) || e).slice(0, 120)))
            return
          }
          done({ ok: true, data, statusCode: status, bytes: Buffer.byteLength(text), ms: Date.now() - started })
        })
        res.on('error', e => done(fail('HTTP_TRANSPORT', '上游响应异常：' + String((e && e.message) || e))))
      })
    } catch (e) {
      done(fail('HTTP_REQUEST_ERROR', '外部请求构造失败：' + String((e && e.message) || e)))
      return
    }
    req.on('timeout', () => req.destroy(new Error('REQUEST_TIMEOUT')))
    req.on('error', e => {
      const msg = String((e && e.message) || e)
      if (msg === 'REQUEST_TIMEOUT' || (e && e.code === 'ECONNRESET')) {
        done(fail('HTTP_TIMEOUT', '上游请求超时（' + timeoutMs + 'ms）或连接被重置'))
      } else done(fail('HTTP_TRANSPORT', '外部请求失败：' + msg))
    })
    if (method === 'POST') req.write(body)
    req.end()
  })
}

module.exports = {
  requestJson, formEncode, fail,
  DEFAULT_TIMEOUT_MS, DEFAULT_MAX_BYTES, HOST_RE, PATH_RE
}
