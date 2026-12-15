'use strict'
// 守卫：QQ 事件网关对「平台配置类永久性错误」必须熔断，且连续相同错误不得刷屏。
//
// 背景（2026-11-13 实测）：data/backend.log 24092 行里，13414 行是
//   「机器人未上线/被停用」（100007）、3367 行是「机器人不存在」。
// 根因：_run() 原本对**所有**错误一律指数退避（3s→60s）无限重连，而这几类错误
//   要改开放平台配置 / 换 AppSecret / 发布机器人才会好，重试永远不会自愈。
// 修复：永久性错误命中即停止重连并给出恢复指引；所有错误按文案去重打日志；
//   暂时性网络错误仍保留原退避重连（不能误熔断，否则网络恢复后永不再连）。
//
// 跑法：cd E:/Desktop/BOTbuddy && node server/scripts/verify-gateway-fuse.js
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..', '..')
const SRC = fs.readFileSync(path.join(ROOT, 'server', 'src', 'qqGateway.js'), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320))) }
}

console.log('=== A. 真跑：永久 / 暂时错误分类（真 require，不用正则猜语义）===')
const gw = require('../src/qqGateway')
ok('A0 提取器自证：源码读到且 isPermanentError 可调用',
  SRC.length > 20000 && typeof gw.isPermanentError === 'function', SRC.length)
const permanent = [
  '机器人未上线/被停用：先在 QQ 开放平台完成发布',
  'App ID 或 App Secret 不正确：去 QQ 开放平台 → 机器人 → 开发设置 → 重新复制 App Secret',
  '本机公网 IP 不在该机器人的 IP 白名单里：把公网 IP 加到 QQ 开放平台 → 开发设置 → IP 白名单',
  '机器人不存在或没有 AppSecret'
]
ok('A1 四类平台配置错误全部判为永久性（命中即熔断）',
  permanent.every(s => gw.isPermanentError(s) === true),
  permanent.filter(s => gw.isPermanentError(s) !== true))
const transient = [
  'fetch failed', 'connect ECONNREFUSED 127.0.0.1:27017',
  '取 token 失败：HTTP 503（接口地址可能又变了）', 'getaddrinfo ENOTFOUND api.bot.qq.com',
  '心跳超时', 'HTTP 502', 'QQ API /gateway/bot → QQ 错误码 304023'
]
ok('A2 暂时性 / 网络错误绝不误熔断（否则网络恢复后永不再连）',
  transient.every(s => gw.isPermanentError(s) === false),
  transient.filter(s => gw.isPermanentError(s) !== false))
ok('A3 空值与异常入参不抛错、不误判',
  [null, undefined, '', 0, {}, []].every(v => {
    try { return gw.isPermanentError(v) === false } catch (e) { return false }
  }))

console.log('=== B. 接线：熔断 / 去重 / 退避三段都在 _run 里 ===')
function conditions(src) {
  const a = src.indexOf('async _run()')
  const b = src.indexOf('// 建立一条连接')
  const body = a >= 0 && b > a ? src.slice(a, b) : ''
  return {
    body,
    fuse: [
      'if (isPermanentError(this.lastError)) {',
      'this._stopped = true',
      "this._setState('disabled', this.lastError)",
      '已停止自动重连：'
    ].every(k => body.indexOf(k) >= 0),
    dedup: [
      'this.lastError !== this._lastLoggedError',
      'this._lastLoggedError = this.lastError'
    ].every(k => body.indexOf(k) >= 0) && src.indexOf("this._lastLoggedError = ''") >= 0,
    backoff: body.indexOf('Math.min(3000 * Math.pow(2, this.attempts - 1), 60000)') >= 0
  }
}
const base = conditions(SRC)
ok('B0 切片自证：_run 提取到且保有实质代码', base.body.length > 600, base.body.length)
ok('B1 熔断四件套：判定 / 置停止 / disabled 状态 / 恢复指引', base.fuse)
ok('B2 日志去重三件套：初始化 / 比较 / 回写', base.dedup)
ok('B3 暂时性错误仍走原指数退避（修复没把重连一起干掉）', base.backoff)

console.log('=== C. 变异：逐字抽掉任一防线必须翻红，且不串扰其它断言 ===')
const MUTATIONS = [
  ['M1 去掉熔断判定', 'if (isPermanentError(this.lastError)) {', 'fuse'],
  ['M2 去掉 disabled 状态', "this._setState('disabled', this.lastError)", 'fuse'],
  ['M3 去掉恢复指引', '已停止自动重连：', 'fuse'],
  ['M4 去掉日志去重比较', 'this.lastError !== this._lastLoggedError', 'dedup'],
  ['M5 去掉去重状态初始化', "this._lastLoggedError = ''", 'dedup'],
  ['M6 去掉指数退避', 'Math.min(3000 * Math.pow(2, this.attempts - 1), 60000)', 'backoff']
]
const KEYS = ['fuse', 'dedup', 'backoff']
for (const [name, anchor, target] of MUTATIONS) {
  const count = SRC.split(anchor).length - 1
  const mutated = SRC.replace(anchor, '/* MUTATION: removed */')
  const c = conditions(mutated)
  ok(name + ' 后 ' + target + ' 翻红（锚点逐字唯一，其余保持绿）',
    count === 1 && c[target] === false && KEYS.every(k => k === target || c[k] === base[k]),
    { occurrences: count, after: { fuse: c.fuse, dedup: c.dedup, backoff: c.backoff } })
}

console.log('\n=== 结果：' + pass + '/' + (pass + fail) + ' 通过，' + fail + ' 失败 ===')
if (fail) process.exitCode = 1
