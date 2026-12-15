// 定点断言：设置页「认证与机器人信息」的 Access Token 展示链 —— 回归守卫。
//
// 用法：node scripts/verify-token-info.js
//
// 为什么必须自动化（2026-09-27 实战）：
//   症状是「页面恒显示 Access Token: -- / 有效期: --」，但根因有四层，任何一层回来都会复发：
//     ① 云端读 dashboard_stats 的 tokenAge / _syncAt —— 这两个字段**只有已废弃的桌面端**
//        （dashboard/sync，需 kv 共享密钥）才写；纯云端后 webhook 的 markOnline 只写
//        {status, mode, ts, onlineSince}（webhook 全文件 grep tokenAge = 0 处，可断言）；
//     ② orderBy('_updateTime','desc').limit(1) 取「全库最新」而非「本机器人」→ 会串号；
//     ③ dashboard/refresh_token 用 where({type:'current'}) 更新 —— 库里只有 _id='current'，
//        没有 type 字段 → 更新匹配 0 条且**不报错**（静默无效），前端以为刷新成功了；
//     ④ 前端 loadTokenInfo 静默 catch → 「请求失败」与「本来就没值」在 UI 上都表现为 '--'。
//   ①②③ 是数据面逻辑，只能靠线上核查 + 源码断言守；④ 是纯前端契约，可直接断言。
//
// 本脚本**从真实源码提取函数体执行**（不是复制一份来测），并对源码做防漂移断言。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const API_DIR = path.join(ROOT, 'cloudfunctions', 'qq-bot-api')
const API_IDX = path.join(API_DIR, 'index.js')
const API_QQ = path.join(API_DIR, 'qq_api.js')
const WEBHOOK = path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'index.js')
const MP_SET_JS = path.join(ROOT, 'miniprogram', 'pages', 'settings', 'settings.js')
const MP_SET_WXML = path.join(ROOT, 'miniprogram', 'pages', 'settings', 'settings.wxml')
const MP_SET_WXSS = path.join(ROOT, 'miniprogram', 'pages', 'settings', 'settings.wxss')

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}
function read(p) { return fs.readFileSync(p, 'utf8') }

function extractFn(src, name) {
  const re = new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}', 'm')
  const m = src.match(re)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  return m[0]
}

// 提取 Page({}) 里的方法体：方法是「缩进 + 方法名(…){…}」而**不是** function 声明，
// 且内部有嵌套对象字面量，故不能用非贪婪正则截断，必须做括号配平扫描。
function extractMethod(src, name) {
  const re = new RegExp('(?:^|\\n)([ \\t]*)(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) throw new Error('未能从源码提取方法 ' + name + '（改动了方法定义格式？）')
  const open = src.indexOf('{', m.index + m[0].length - 1)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, i + 1)
    }
  }
  throw new Error('方法 ' + name + ' 括号不闭合')
}

// 防漂移断言必须只针对**代码**：本轮修复恰好把旧写法写进了注释（说明为什么改成这样），
// 若不剥注释，断言会把「解释旧 bug 的注释」当成「旧 bug 还在」而误报。
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '')

async function main() {
  const apiSrc = read(API_IDX)
  const qqSrc = read(API_QQ)
  const whSrc = read(WEBHOOK)
  const setJs = read(MP_SET_JS)
  const setWxml = read(MP_SET_WXML)
  const setWxss = read(MP_SET_WXSS)

  // ── ① 文案格式化纯函数（从源码提取后真跑）──
  console.log('\n① token 展示文案（_tokenStatusText / _tokenExpiryText）')
  const body = [
    extractFn(apiSrc, '_fmtUptimeText'),
    extractFn(apiSrc, '_fmtTime'),
    extractFn(apiSrc, '_tokenStatusText'),
    extractFn(apiSrc, '_tokenExpiryText'),
  ].join('\n')
  const M = new Function(body + '\nreturn { _fmtUptimeText, _fmtTime, _tokenStatusText, _tokenExpiryText }')()
  const now = Date.now()

  check(M._tokenStatusText(true, '') === '✅ 有效（云端自动续期）', '有 token → 「✅ 有效（云端自动续期）」')
  check(M._tokenStatusText(false, '获取 QQ token 失败: {"code":100007}') === '❌ 获取 QQ token 失败: {"code":100007}',
    '无 token 且带错误 → 错误原文原样透出（不吞成「未知错误」）')
  check(M._tokenStatusText(false, '') === '❌ 获取失败', '无 token 且无错误 → 「❌ 获取失败」')
  check(M._tokenStatusText(false, null) === '❌ 获取失败', 'errText=null → 「❌ 获取失败」')
  check(M._tokenStatusText(false, '   ') === '❌ 获取失败', 'errText 全空白 → 「❌ 获取失败」')

  check(M._tokenExpiryText(false, 3600, now) === '--', '无 token → 「--」（不再露出不存在的 fetchedAt）')
  check(M._tokenExpiryText(true, 0, now) === '刚刚获取（未返回过期时间）', '有 token 但无过期时间 → 明确说明')
  check(M._tokenExpiryText(true, -5, now) === '刚刚获取（未返回过期时间）', '负数剩余秒 → 同「刚刚获取」')
  check(M._tokenExpiryText(true, NaN, now) === '刚刚获取（未返回过期时间）', 'NaN 剩余秒 → 同「刚刚获取」')
  check(M._tokenExpiryText(true, 45, now) === '剩余 45秒（' + M._fmtTime(now + 45000) + ' 到期）', '45 秒 → 「剩余 45秒（HH:MM 到期）」')
  check(M._tokenExpiryText(true, 7320, now) === '剩余 2小时（' + M._fmtTime(now + 7320000) + ' 到期）', '7320 秒 → 「剩余 2小时」（复用 _fmtUptimeText 口径）')
  check(M._tokenExpiryText(true, 2 * 86400 + 3 * 3600, now) === '剩余 2天3小时（' + M._fmtTime(now + (2 * 86400 + 3 * 3600) * 1000) + ' 到期）',
    '跨天剩余 → 「剩余 2天3小时」')
  check(M._tokenExpiryText(true, 3600, NaN).indexOf('剩余 1小时（') === 0, 'nowMs=NaN → 回退 Date.now() 仍能产出文案')
  check(M._tokenExpiryText(true, 3600, now).indexOf('剩余 ') === 0
    && M._tokenExpiryText(true, 3600, now).slice(-3) === '到期）', '有效期文案首尾格式固定（前端无需再加工）')

  // ── ② 云端取数口径防漂移 ──
  console.log('\n② 云端取数口径（不得回退到已停更的桌面端字段）')
  check(!!extractFn(apiSrc, 'handleSettingsTokenInfo'), 'handleSettingsTokenInfo 存在')
  const tokenInfoBody = extractFn(apiSrc, 'handleSettingsTokenInfo')
  check(tokenInfoBody.indexOf('getTokenState') >= 0, 'token_info 走 qq.getTokenState() 取真实缓存状态')
  check(tokenInfoBody.indexOf('_getTokenState') >= 0, 'token_info 支持用户机器人客户端 _getTokenState()')
  check(tokenInfoBody.indexOf('_isSystemBot(scope)') >= 0, 'token_info 仍按 _isSystemBot 分流（保持多租户隔离）')
  check(tokenInfoBody.indexOf('withTimeout(') >= 0, 'token_info 对外部 token 请求加了硬超时（不吃满云函数时限）')
  check(tokenInfoBody.indexOf('_tokenStatusText(') >= 0 && tokenInfoBody.indexOf('_tokenExpiryText(') >= 0,
    'token_info 复用统一格式化函数（云端算好，前端只渲染）')
  check(tokenInfoBody.indexOf('_tokenStatusText(true, ') === -1, 'token_info 不硬编码「有效」，由实测结果决定')

  const refreshBody = extractFn(apiSrc, 'handleDashboardRefreshToken')
  check(refreshBody.indexOf('getToken(true)') >= 0, 'refresh_token 用 force=true 真续期（系统机器人）')
  check(refreshBody.indexOf('_getToken(true)') >= 0, 'refresh_token 用 force=true 真续期（用户机器人）')
  check(refreshBody.indexOf("where({ type: 'current' })") === -1, 'refresh_token 不再写那个匹配 0 条的 where({type:\'current\'})')
  check(refreshBody.indexOf('tokenAge') === -1 || refreshBody.indexOf("tokenAge: '刚刚刷新'") >= 0,
    'refresh_token 对 tokenAge 只作兼容性回填，不再依赖它驱动展示')

  console.log('\n③ 数据面事实（为什么不能读 dashboard_stats.tokenAge）')
  check(whSrc.indexOf('tokenAge') === -1, 'webhook 全文件 0 处 tokenAge（markOnline 从不写该字段 → 读它必然为空）')
  check(whSrc.indexOf("_botAppId: appId") >= 0, 'webhook 健康快照按 _botAppId 分机器人写入')
  check(apiSrc.indexOf('orderBy(\'_updateTime\', \'desc\').limit(1)') >= 0,
    '（背景）api 里仍有其它 handler 用「全库最新」快照 —— token_info 已不再这么做')
  check(apiSrc.indexOf("tokenStatus: dash.tokenAge") === -1, '已删除 tokenStatus: dash.tokenAge || \'--\' 的写法')
  check(apiSrc.indexOf('未接入云端共享 Token 服务') === -1, '已删除「独立绑定不展示 Token」的旧分支（用户机器人也能查自己的 Token）')

  console.log('\n④ qq_api 暴露的 token 状态接口')
  check(/module\.exports\s*=\s*\{[\s\S]*?\bgetTokenState\b/.test(qqSrc), 'qq_api.js 导出 getTokenState')
  check(qqSrc.indexOf('function getTokenState()') >= 0, 'qq_api.js 定义 getTokenState()')
  check(qqSrc.indexOf('apiRequest, _getToken, _getTokenState,') >= 0, 'createClient 返回 _getTokenState')
  check(/async function _getToken\(force\)/.test(qqSrc), 'createClient._getToken 支持 force 参数')
  check(qqSrc.indexOf('if (!force && _token && now < _exp - 5 * 60 * 1000) return _token') >= 0
    || qqSrc.indexOf('if (!force && _token && now < _expiresAt - 5 * 60 * 1000) return _token') >= 0,
    '不传 force 时仍「剩余 < 5 分钟才真发请求」（零往返快路径保留）')
  const gtsBody = extractFn(qqSrc, 'getTokenState')
  check(gtsBody.indexOf('access_token') === -1, 'getTokenState 不触碰 access_token 字段')
  check(!/return\s+_token\b/.test(gtsBody), 'getTokenState 不把 token 明文当返回值')
  check(gtsBody.indexOf('remainingSec') >= 0 && gtsBody.indexOf('expiresAt') >= 0, 'getTokenState 返回 remainingSec / expiresAt')

  // 用注入的模块级变量真跑一遍：既能验空态，也能验「凭证不走接口」
  const SECRET = 'SECRET_TOKEN_XYZ_987'
  const makeGts = (token, exp) =>
    new Function('_token', '_expiresAt', gtsBody + '\nreturn getTokenState')(token, exp)
  const sEmpty = makeGts('', 0)()
  check(sEmpty.cached === false && sEmpty.remainingSec === 0 && sEmpty.expiresAt === 0,
    '未获取过 token → {cached:false, expiresAt:0, remainingSec:0}')
  const sLive = makeGts(SECRET, Date.now() + 600 * 1000)()
  check(sLive.cached === true && sLive.remainingSec > 580 && sLive.remainingSec <= 600,
    '有缓存 → cached:true 且 remainingSec 为真实剩余秒数')
  check(JSON.stringify(sLive).indexOf(SECRET) === -1, '返回值里绝不出现 token 明文（凭证不出接口）')
  check(Object.keys(sLive).sort().join(',') === 'cached,expiresAt,remainingSec',
    '返回字段固定为 cached/expiresAt/remainingSec（不夹带其它字段）')
  check(makeGts('', 0)() && makeGts('x', Date.now() - 1000)().remainingSec === 0,
    '已过期的缓存 → remainingSec 归零（不会出现负数）')

  // ── ⑤ 前端契约防漂移 ──
  console.log('\n⑤ 前端契约（不得静默失败 / 不得二次推导在线态）')
  const loadTok = stripComments(extractMethod(setJs, 'loadTokenInfo'))
  check(!/catch\s*\([^)]*\)\s*\{\s*\}/.test(loadTok), 'loadTokenInfo 不再静默 catch（失败必须可见）')
  check(loadTok.indexOf('读取失败：') >= 0, 'loadTokenInfo 失败时写明「读取失败：…」')
  check(loadTok.indexOf('&& res.ok && res.data') >= 0, 'loadTokenInfo 仍以 res.ok 为准')

  check(setJs.indexOf('setTimeout(() => this.loadTokenInfo(), 12000)') === -1,
    '已删除「等 12 秒再查一次」的猜测式延迟（该定时器还会在页面卸载后继续跑）')
  const fetchTok = stripComments(extractMethod(setJs, 'fetchAccessToken'))
  check(fetchTok.indexOf('await this.loadTokenInfo()') >= 0, 'fetchAccessToken 失败后立即重取真实状态')
  check(fetchTok.indexOf('d.tokenStatus') >= 0 && fetchTok.indexOf('d.fetchedAt') >= 0,
    'fetchAccessToken 直接落地云端算好的文案（不再靠前端猜）')
  check(/finally\s*\{[\s\S]*fetchingToken: false/.test(fetchTok), 'fetchingToken 在 finally 里复位（异常也解锁）')

  const loadBot = stripComments(extractMethod(setJs, 'loadBotInfo'))
  check(loadBot.indexOf("d.status === 'healthy'") === -1, 'loadBotInfo 不再用不存在的 d.status === \'healthy\' 推导在线')
  check(loadBot.indexOf('d.currentOnline') === -1, 'loadBotInfo 不再用不存在的 d.currentOnline 推导在线')
  check(loadBot.indexOf('d.wsConnected === true') >= 0 && loadBot.indexOf('d.liveOnline === true') >= 0,
    'loadBotInfo 直接用服务端算好的 wsConnected / liveOnline')

  check(setWxml.indexOf('tokenInfo.tokenOk') >= 0, 'wxml 绑定 tokenInfo.tokenOk（状态色）')
  check(setWxml.indexOf('{{tokenInfo.tokenStatus}}') >= 0, 'wxml 绑定 tokenInfo.tokenStatus')
  check(setWxml.indexOf("tokenInfo.fetchedAt?tokenInfo.fetchedAt:'--'") >= 0, 'wxml 绑定 tokenInfo.fetchedAt（无值回落 --）')
  check(/\.text-orange\s*\{/.test(setWxss), 'wxss 定义了 .text-orange（wxml 一直在用却曾未定义）')
  check(/\.text-muted\s*\{/.test(setWxss), 'wxss 定义了 .text-muted（同上）')
  check(setJs.indexOf("tokenInfo: { tokenStatus: '--', tokenOk: null, fetchedAt: '' }") >= 0,
    '初始态 tokenOk=null（渲染中性色，不误报为失败）')

  console.log('\n' + (failures ? '❌ 失败 ' + failures + ' 条' : '✅ 全部通过'))
  process.exit(failures ? 1 : 0)
}

main().catch(e => {
  console.error('断言脚本自身异常:', e && e.stack || e)
  process.exit(2)
})
