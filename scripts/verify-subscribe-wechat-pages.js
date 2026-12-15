/**
 * 守卫：📰 公众号订阅「小程序完整流程」六页
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-05「小程序端的完整页面（搜索公众号 / 选群频道 / 管理订阅 / 推送历史 / 推送时间）」。
 *
 * 这个功能最容易踩、且**踩了不报错**的七件事：
 *   ① **不新建集合**：用户给的参考实现里有 wechatSubscriptions / pendingArticles / digestConfigs
 *      三个新集合 + 一个 subscribe 新云函数 —— 本项目铁律是「只扩字段、禁新建集合」，
 *      否则归属 / 判重 / 清理要各写一遍，迟早漂移。
 *   ② **发送只有一条出口**：定时扫描与「立即检查 / 立即推送汇总」必须共用 _subDeliverOne，
 *      两份降级链 ⇒ 「手动发的」和「到点发的」不一样，且不报错。
 *   ③ **目标字段口径**：pushTargetType/Id/Label 唯一，群目标旧记录靠 _subTarget() 归一化才认得出。
 *   ④ **预览不造假**：必须走云端 digestPreview（与到点推送同一渲染出口），前端不另写渲染。
 *   ⑤ **模板键跨端一致**：前端 6 键必须与云端 SUB_DIGEST_TPLS 逐项相同（多一个键 ⇒ 选了它却发简约版）。
 *   ⑥ **wxml 里的类必须真在 wxss 里定义**（漏一个 = 静默没样式）；方法必须在 js 里存在（漏 = 点了没反应）。
 *   ⑦ **单行 input 必须显式等高**（height / line-height 同值）。
 *
 * 运行：node scripts/verify-subscribe-wechat-pages.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const APP_JSON = P('miniprogram', 'app.json')
const API_JS = P('miniprogram', 'utils', 'api.js')
const SUB_INDEX_JS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.js')
const WECHAT = P('miniprogram', 'pages', 'subscribe', 'wechat')
const COMMON_WXSS = path.join(WECHAT, 'common.wxss')
const BASE_WXSS = P('miniprogram', 'styles', 'group-features.wxss')
const TPLS_JS = P('miniprogram', 'pages', 'subscribe', 'utils', 'digest-tpls.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const appJson = JSON.parse(read(APP_JSON))
const apiJsSrc = read(API_JS)
const subIdxSrc = read(SUB_INDEX_JS)
const commonWxss = fs.existsSync(COMMON_WXSS) ? read(COMMON_WXSS) : ''
const baseWxss = fs.existsSync(BASE_WXSS) ? read(BASE_WXSS) : ''

let pass = 0, fail = 0
const failed = []
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; failed.push(label); console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

const PAGES = ['index', 'search', 'add', 'detail', 'history', 'time']
// ⚠️ WECHAT 已是绝对路径：再走 P(ROOT, ...) 会被拼成 `ROOT\C:\...`（ENOENT）
const pageFile = (p, ext) => path.join(WECHAT, p, 'index.' + ext)

/* ══ A. 页面注册与文件齐备 ══ */
section('=== A. 四页注册与文件齐备 ===')
const subPkg = (appJson.subPackages || []).filter((s) => s.root === 'pages/subscribe')[0]
const registered = (subPkg && subPkg.pages) || []
PAGES.forEach((p) => {
  check('A-' + p + ' app.json 已注册 wechat/' + p, registered.indexOf('wechat/' + p + '/index') >= 0)
  ;['js', 'wxml', 'wxss', 'json'].forEach((ext) => {
    check('A-' + p + '.' + ext + ' 存在', fs.existsSync(pageFile(p, ext)))
  })
})
check('A-common 共享样式 common.wxss 存在', !!commonWxss)

/* ══ B. 云端：只扩路由，不新建集合 / 不新建云函数 ══ */
section('=== B. 云端：4 个新路由 + 禁新建集合 ===')
;[
  ['subscribe/detail', 'handleSubscribeDetail'],
  ['subscribe/check_now', 'handleSubscribeCheckNow'],
  ['subscribe/digest_send_now', 'handleSubscribeDigestSendNow'],
  ['subscribe/digest_cfg_set', 'handleSubscribeDigestCfgSet'],
].forEach((pair) => {
  check('B-路由 case \'' + pair[0] + '\'', apiSrc.indexOf("case '" + pair[0] + "':") >= 0)
  check('B-实现 ' + pair[1], new RegExp('async function ' + pair[1] + '\\s*\\(').test(apiSrc))
})
// 🚨 用户给的参考实现会新建这三个集合 —— 本项目一律禁止
;['wechatSubscriptions', 'pendingArticles', 'digestConfigs'].forEach((c) => {
  check('B-未新建集合 ' + c, apiSrc.indexOf(c) < 0)
})
check('B-详情页状态写在订阅记录上（pendingItems / digestTpl 同记录）',
  /_subPendingOf\(rec\)/.test(apiSrc) && /pendingItems:/.test(apiSrc))
check('B-详情/检查/推送都走 _subOwned 判权（服务端查库比对 botAppId）',
  (apiSrc.match(/_subOwned\(event, id\)/g) || []).length >= 4)

/* ══ C. 发送唯一出口 ══ */
section('=== C. 发送唯一出口 _subDeliverOne ===')
check('C1 _subDeliverOne 存在', /async function _subDeliverOne\s*\(/.test(apiSrc))
check('C2 push_scan 走 _subDeliverOne（扫描侧不再内联降级链）',
  /_subDeliverOne\([\s\S]*?client: client/.test(apiSrc.slice(apiSrc.indexOf('async function handleSubscribePushScan'))))
check('C3 digest_send_now 走 _subDeliverOne', (() => {
  const i = apiSrc.indexOf('async function handleSubscribeDigestSendNow')
  return /_subDeliverOne\(/.test(apiSrc.slice(i, i + 4000))
})())
check('C4 群三级降级 tag 齐备（card / card-noimg / text）', (() => {
  const i = apiSrc.indexOf('async function _subDeliverOne')
  const seg = apiSrc.slice(i, i + 2500)
  return /tag:\s*'card'/.test(seg) && /tag:\s*'card-noimg'/.test(seg) && /tag:\s*'text'/.test(seg)
})())
check('C5 频道分支走 _subSendChannel（绝不复用群的外发函数）', (() => {
  const i = apiSrc.indexOf('async function _subDeliverOne')
  const seg = apiSrc.slice(i, i + 2500)
  return /_subSendChannel\(client, tg\.id, card/.test(seg)
})())
check('C6 发送包了超时 _subTimeout 且 await', /await\s+_subTimeout\(client\.sendGroupMessage/.test(apiSrc))
check('C7 汇总渲染走 _subCardDigest（推送与预览同一出口）', (() => {
  const i = apiSrc.indexOf('async function handleSubscribeDigestSendNow')
  return /_subCardDigest\(/.test(apiSrc.slice(i, i + 4000))
})())
check('C8 汇总发完清队 + 记当日已发（pendingDigestDate）', (() => {
  const i = apiSrc.indexOf('async function handleSubscribeDigestSendNow')
  const seg = apiSrc.slice(i, i + 4000)
  return /pendingItems:\s*\[\]/.test(seg) && /pendingDigestDate:\s*_subDayKey\(now\)/.test(seg)
})())
check('C9 抓不到如实报（不含「没有新文章」这类美化兜底）', (() => {
  const i = apiSrc.indexOf('async function handleSubscribeCheckNow')
  const seg = apiSrc.slice(i, i + 4000)
  return /没抓到内容/.test(seg)
})())

/* ══ D. 前端封装与入口 ══ */
section('=== D. 前端 api 封装 + 订阅中心入口 ===')
;['detail:', 'checkNow:', 'digestSendNow:', 'digestCfgSet:'].forEach((k) => {
  check('D-api.js 有 subscribe.' + k.replace(':', ''), apiJsSrc.indexOf(k) >= 0)
})
check('D-订阅中心有 goWechatFlow 入口', /goWechatFlow\(\)/.test(subIdxSrc))
// 🚫 2026-10-08：原「入口带目标参数」断言锁定 add 页 `targetId=...` 字面量；add 页移除后，
//   带目标的跳转统一由 _withGroup() 拼（wechat / keyword 两个入口复用），故改为断言该入口真的走了 _withGroup。
check('D-入口带目标参数（_withGroup 拼 url，进来不用重选）',
  /_withGroup\(['"]\/pages\/subscribe\/wechat\/index\/index['"]\)/.test(subIdxSrc))
// 🚫 2026-10-08：原「navigateToAdd 仍在」已失效（add 页移除）。改为断言 wechat / keyword 入口复用
//   _withGroup，且 navigateToDaily（定时推送入口）仍在，防止入口被误删。
check('D-入口只读不改：wechat / keyword 入口复用 _withGroup，navigateToDaily 仍在',
  /_withGroup\(['"]\/pages\/subscribe\/keyword\/index\/index['"]\)/.test(subIdxSrc) &&
  /navigateToDaily\(\)/.test(subIdxSrc))

/* ══ E. 模板键跨端一致 ══ */
section('=== E. 汇总模板 6 键跨端一致 ===')
const cloudTpls = (() => {
  const m = /const SUB_DIGEST_TPLS = (\[[\s\S]*?\])/.exec(apiSrc)
  if (!m) return null
  return vm.runInNewContext(m[1])
})()
check('E1 取到云端 SUB_DIGEST_TPLS', Array.isArray(cloudTpls) && cloudTpls.length === 6, String(cloudTpls))
const feTpls = (() => {
  if (!fs.existsSync(TPLS_JS)) return null
  const src = read(TPLS_JS)
  const m = /const DIGEST_TPLS = (\[[\s\S]*?\n\])/.exec(src)
  if (!m) return null
  return vm.runInNewContext(m[1]).map((t) => t.key)
})()
check('E2 取到前端 DIGEST_TPLS', Array.isArray(feTpls) && feTpls.length === 6, String(feTpls))
check('E3 前端键与云端逐项相同（多一个键 = 选了它却发简约版）',
  Array.isArray(cloudTpls) && Array.isArray(feTpls) && cloudTpls.join(',') === feTpls.join(','),
  String(feTpls) + ' vs ' + String(cloudTpls))
const cloudHours = (() => {
  const m = /const SUB_MP_DIGEST_HOURS = (\[[\s\S]*?\])/.exec(apiSrc)
  return m ? vm.runInNewContext(m[1]) : null
})()
const feHours = (() => {
  const src = read(TPLS_JS)
  const m = /const DIGEST_HOURS = (\[[\s\S]*?\])/.exec(src)
  return m ? vm.runInNewContext(m[1]) : null
})()
check('E4 汇总时刻白名单跨端一致', Array.isArray(cloudHours) && Array.isArray(feHours) && cloudHours.join(',') === feHours.join(','),
  String(feHours) + ' vs ' + String(cloudHours))

/* ══ F. 每页：方法存在 / 类有定义 / input 等高 ══ */
section('=== F. 四页：方法存在 / wxss 类有定义 / input 等高 ===')
function definedClasses (wxssFile) {
  const seen = new Set()
  const walk = (file) => {
    if (!fs.existsSync(file)) return
    const src = fs.readFileSync(file, 'utf8')
    // 收集本文件定义的类
    const re = /\.([a-zA-Z][a-zA-Z0-9_-]*)/g
    let m
    while ((m = re.exec(src))) seen.add(m[1])
    // 跟随 @import（相对本文件）
    const imp = /@import\s+['"]([^'"]+)['"]/g
    let i
    while ((i = imp.exec(src))) {
      walk(path.resolve(path.dirname(file), i[1]))
    }
  }
  walk(wxssFile)
  return seen
}
PAGES.forEach((p) => {
  const js = read(pageFile(p, 'js'))
  const wxml = read(pageFile(p, 'wxml'))
  const wxss = read(pageFile(p, 'wxss'))
  const classes = definedClasses(pageFile(p, 'wxss'))
  // ① 事件方法必须存在
  const handlers = []
  const hre = /(?:bind|catch):?([a-zA-Z]+)\s*=\s*"([a-zA-Z0-9_]+)"/g
  let hm
  while ((hm = hre.exec(wxml))) handlers.push(hm[2])
  const missHandler = handlers.filter((h) => !new RegExp('(^|\\s)' + h + '\\s*\\(').test(js) && !new RegExp('(^|\\s)' + h + '\\s*:').test(js))
  check('F-' + p + ' wxml 事件方法都在 js 里有定义', missHandler.length === 0, missHandler.join(','))
  // ② 类必须有定义（page wxss + @import 链）
  const used = new Set()
  const cre = /class\s*=\s*"([^"]*)"/g
  let cm
  while ((cm = cre.exec(wxml))) {
    // 🚨 先去掉 {{...}} 模板绑定再按空白切分：否则 `class="a {{x ? 'b' : ''}}"` 会被拆成
    // `?` / `'b'` / `:` 等假类，误报「类无定义」。真实静态类（a / b）不受影响。
    cm[1].replace(/\{\{[\s\S]*?\}\}/g, ' ').split(/\s+/).forEach((c) => { if (c) used.add(c) })
  }
  const missClass = Array.from(used).filter((c) => !classes.has(c))
  check('F-' + p + ' wxml 用到的类都有 wxss 定义', missClass.length === 0, missClass.join(','))
  // ③ input 等高（只查本页用到的 wmp-input）
  if (wxml.indexOf('wmp-input') >= 0) {
    check('F-' + p + ' 单行 input 显式等高（height 与 line-height 同值）',
      /\.wmp-input\s*\{[\s\S]*?height:\s*(\d+)rpx[\s\S]*?line-height:\s*\1rpx/.test(commonWxss))
  }
  // ④ 每页 wxss 都引入共享样式
  check('F-' + p + ' 引入 ../common.wxss', /@import\s+'\.\.\/common\.wxss'/.test(wxss))
})

/* ══ G. 预览不造假 / 目标字段口径 ══ */
section('=== G. 预览与提交口径 ===')
const detailJs = read(pageFile('detail', 'js'))
check('G1 预览走云端 digestPreview（前端不另写渲染）', /digestPreview\(/.test(detailJs))
check('G2 预览不填假数据：live 由按钮显式传入', /data-live="1"/.test(read(pageFile('detail', 'wxml'))) && /live:\s*live/.test(detailJs))
check('G3 预览失败如实显示云端原因（不吞成成功）', /previewHint/.test(detailJs) && /res\.message/.test(detailJs))
const addJs = read(pageFile('add', 'js'))
check('G4 add 页提交带 pushTargetType + pushTargetId + pushTargetLabel',
  /pushTargetType:/.test(addJs) && /pushTargetId:/.test(addJs) && /pushTargetLabel:/.test(addJs))
check('G5 add 页提交带 digest / digestHour / digestTpl',
  /digest:\s*!!this\.data\.digest/.test(addJs) && /digestHour:/.test(addJs) && /digestTpl:/.test(addJs))
check('G6 add 页先讲清「微信无公开接口 + 两条路」边界',
  /没有公开的公众号文章列表接口/.test(read(pageFile('add', 'wxml'))))
PAGES.forEach((p) => {
  const src = read(pageFile(p, 'js'))
  check('G7-' + p + ' 相对 require 未越界（api 走 4 级上溯）',
    src.indexOf("require('../../../../utils/api')") >= 0 || src.indexOf("require('../../utils/") >= 0)
  // 分包内相对 url 的基准在不同基础库上解释不一致 ⇒ 一律绝对路径
  const urls = (src.match(/wx\.navigateTo\(\{[^}]*url:\s*'([^']+)'/g) || [])
    .map((s) => (/'([^']+)'\s*$/.exec(s) || [])[1] || '')
  check('G8-' + p + ' 跳转用绝对路径（/pages/...）',
    urls.length === 0 || urls.every((u) => u.indexOf('/pages/') === 0), urls.join(','))
})

/* ══ H. 行尾：miniprogram 全 LF ══ */
section('=== H. 行尾（miniprogram 全 LF）===')
PAGES.concat(['common']).forEach((p) => {
  const files = p === 'common' ? [COMMON_WXSS] : ['js', 'wxml', 'wxss', 'json'].map((e) => pageFile(p, e))
  files.forEach((f) => {
    const s = fs.readFileSync(f, 'utf8')
    check('H-' + path.basename(path.dirname(f)) + '/' + path.basename(f) + ' LF', (s.match(/\r\n/g) || []).length === 0)
  })
})

/* ══ I. 新增两页（history / time）契约 ══ */
section('=== I. 新增两页（history / time）契约 ===')
// ① 云端路由 + 实现
;[
  ['subscribe/history', 'handleSubscribeHistory'],
  ['subscribe/digest_cfg_batch', 'handleSubscribeDigestCfgBatch'],
].forEach((pair) => {
  check('I-路由 case \'' + pair[0] + '\'', apiSrc.indexOf("case '" + pair[0] + "':") >= 0)
  check('I-实现 ' + pair[1], new RegExp('async function ' + pair[1] + '\\s*\\(').test(apiSrc))
})
// ② history 回包形态（前端依赖这些字段）
check('I-history 回包含 timeline/stats/accounts/hasMore',
  /return ok\(\{\s*[\s\S]*?timeline: groups[\s\S]*?accounts: Object\.keys\(accountSeen\)[\s\S]*?stats: \{/.test(apiSrc))
// ③ 前端 api 封装
;['history:', 'digestCfgBatch:'].forEach((k) => {
  check('I-api.js 有 subscribe.' + k.replace(':', ''), apiJsSrc.indexOf(k) >= 0)
})
// ④ history 页：服务端算文案，wxml 不得用过滤器
const histWxml = read(pageFile('history', 'wxml'))
const histJs = read(pageFile('history', 'js'))
check('I-history wxml 无 | formatTime 过滤器（WXML 不支持，会渲染失败）', !/\| ?formatTime/.test(histWxml))
check('I-history js 用 API.subscribe.history（只读聚合）', /API\.subscribe\.history\(/.test(histJs))
check('I-history 详情弹窗 copyLink 方法存在', /copyLink\(\)/.test(histJs))
// ⑤ time 页：保存走 batch、推送走 digestSendNow、无假 @全体成员开关
const timeJs = read(pageFile('time', 'js'))
const timeWxml = read(pageFile('time', 'wxml'))
check('I-time js 保存走 digestCfgBatch（一次写该目标下全部订阅）', /API\.subscribe\.digestCfgBatch\(/.test(timeJs))
check('I-time js 推送走 digestSendNow', /API\.subscribe\.digestSendNow\(/.test(timeJs))
check('I-time 无假 @全体成员开关（真做不了就不摆）',
  !/onMentionAll/.test(timeWxml) && !/onMentionAll\s*\(/.test(timeJs))
check('I-time 明确说明不支持 @全体成员', /不支持：QQ 群机器人/.test(timeWxml))

console.log('\n────────────────────────────────────────────')
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail) { console.log('\n失败项：'); failed.forEach((f) => console.log('  - ' + f)); process.exit(1) }
console.log('✅ 公众号订阅六页契约全部通过')
