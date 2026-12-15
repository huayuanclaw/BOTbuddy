#!/usr/bin/env node
/**
 * verify-identify-baidu.js
 * 「百度识花」回归守卫（云函数中转版 + 图片安全审核加固版）：
 *   锁死识花已从「前端直连百度」迁移为「云函数 baiduIdentify 中转」，防止回退；
 *   锁死图片安全审核链路（压缩 → checkImageSec → 透传真实原因）与 loading 配对用法。
 *
 * A. 前端 identify.js 不再直连百度（迁移核心）：
 *    不含 wx.request、不含已删除的 getBaiduToken/callBaiduAPI/getBaiduConfig；
 *    改为经 wx.cloud.callFunction({name:'baiduIdentify'}) 中转。
 * B. 前端 saveToCloudHistory startsWith 括号正确 + 优先复用 cloudFileID（防 null TypeError + 重复上传）。
 * C. confidence 对 top.score 做 ||0 容错（防 NaN）。
 * D. 云函数 baiduIdentify/index.js 中转完整：baike_num=3 / error_code 检查 / token 缓存 / config 兜底 / fileID+base64 双入参 / 返回 baike_info+confidence。
 * E. 图片安全审核加固：compressImageForSec 压缩（imgSecCheck 1MB 上限）先于 checkImageSecurity 调用；
 *    审核失败透传 securityRes.message；识别 gardenApi「未知云函数」未部署降级；errMsg 字段兼容。
 * F. loading 配对：identifyFlower 内无嵌套 showLoading（每次换文案先 hide 再 show），且带 mask 防连触。
 * G. 云函数 checkImageSec：已注册 + imgSecCheck + 87014 违规 + 1MB 大小拦截。
 * H. gardenApi 云调用（openapi）权限声明：config.json 存在且声明 _src 实际用到的每个
 *    cloud.openapi.* 接口（-604101 根因防线）；_build.py 重建时会重新生成 config.json；
 *    checkImageSec 把 -604101 映射为可操作的中文提示。
 * I. 云函数端 downloadFile 形态：wx-server-sdk 服务端返回 { fileContent: Buffer }，
 *    没有 tempFilePath（那是小程序端字段）⇒ _src 全部 handler 剥注释后不得出现
 *    tempFilePath / fs.readFileSync（客户端字段形态误用，曾致 "path argument ... Received undefined"）。
 *
 * 写法遵循项目守卫铁律：先自证项（文件与关键签名存在，提取器失效时自己先红）；
 * 正向断言为主；否定断言（错误形态不应存在）配自证项防恒绿。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const IDENTIFY = path.join(ROOT, 'miniprogram', 'subpackages', 'huahua', 'pages', 'identify', 'identify.js')
const BIDFN = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_src', 'baiduIdentify', 'index.js')
const SECFN = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_src', 'checkImageSec', 'index.js')

let failures = 0
function must(cond, msg) {
  if (cond) { console.log('  ✓ ' + msg) }
  else { console.log('  ✗ ' + msg); failures++ }
}

if (!fs.existsSync(IDENTIFY)) { console.error('✗ 找不到 identify.js：' + IDENTIFY); process.exit(1) }
if (!fs.existsSync(BIDFN)) { console.error('✗ 找不到 baiduIdentify/index.js：' + BIDFN); process.exit(1) }
if (!fs.existsSync(SECFN)) { console.error('✗ 找不到 checkImageSec/index.js：' + SECFN); process.exit(1) }
const fe = fs.readFileSync(IDENTIFY, 'utf8')
const fn = fs.readFileSync(BIDFN, 'utf8')
const sec = fs.readFileSync(SECFN, 'utf8')

console.log('=== 自证项：确认提取对象存在 ===')
must(fe.includes('identifyFlower('), 'identify.js 含 identifyFlower')
must(fe.includes('saveToCloudHistory('), 'identify.js 含 saveToCloudHistory')
must(fe.includes('callBaiduIdentify('), 'identify.js 含 callBaiduIdentify')
must(fn.includes('exports.main'), 'baiduIdentify 含 exports.main')
must(fn.includes("_reg.register('baiduIdentify'"), 'baiduIdentify 已 register 到 gardenApi')
must(sec.includes('exports.main'), 'checkImageSec 含 exports.main')
must(sec.includes("_reg.register('checkImageSec'"), 'checkImageSec 已 register 到 gardenApi')

console.log('=== A. 前端不再直连百度（迁移核心）===')
must(!fe.includes('wx.request'), 'identify.js 不含 wx.request（不再直连任何 HTTP）')
must(!fe.includes('getBaiduToken'), '不含已删除的 getBaiduToken')
must(!fe.includes('callBaiduAPI('), '不含已删除的 callBaiduAPI')
must(!fe.includes('getBaiduConfig'), '不含已删除的 getBaiduConfig')
must(fe.includes('callBaiduIdentify'), '提供 callBaiduIdentify 调云函数')
must(fe.includes("name: 'baiduIdentify'"), "经 wx.cloud.callFunction({name:'baiduIdentify'}) 中转")

console.log('=== B. saveToCloudHistory 括号 + cloudFileID 复用 ===')
must(fe.includes("item.image && (item.image.startsWith('wxfile://') || item.image.startsWith('http://tmp/'))"),
  'startsWith 判断带括号：item.image && (A || B)')
must(fe.includes('item.cloudFileID || item.image'), 'imageUrl 优先复用 cloudFileID（避免重复上传）')
must(!fe.includes("item.image && item.image.startsWith('wxfile://') ||"), '不存在漏括号的错误形态（A && B || C）')

console.log('=== C. confidence 容错 ===')
must(fe.includes('Math.round((top.score || 0) * 100)'), 'confidence 用 (top.score || 0)')
must(!fe.includes('Math.round(top.score * 100)'), '不存在无容错的 Math.round(top.score * 100)')

console.log('=== D. 云函数 baiduIdentify 中转完整 ===')
must(fn.includes('&baike_num=3'), 'callPlant postData 带 baike_num=3（精确匹配代码，避开注释）')
must(fn.includes('r.error_code'), '检查百度 r.error_code 并透传（精确匹配代码，避开注释）')
must(/_tokenCache/.test(fn), 'token 容器内缓存（省配额）')
must(fn.includes("require('./config')"), 'config.js 兜底密钥')
must(fn.includes('downloadFile'), '支持 fileID 下载')
must(fn.includes('imageBase64'), '支持 imageBase64 入参')
must(fn.includes('baike_info'), '返回 baike_info')
must(fn.includes('confidence'), '返回 confidence')

console.log('=== E. 图片安全审核加固（压缩 + 透传真实原因）===')
must(fe.includes('async compressImageForSec(filePath)'), 'identify.js 定义 compressImageForSec 压缩方法')
must(fe.includes('this.compressImageForSec('), 'identifyFlower 调用 compressImageForSec')
// 顺序断言：必须先压缩、再送审（压缩索引 < 送审索引），否则原图超 1MB 必被拦
must(fe.indexOf('this.compressImageForSec(') < fe.indexOf('this.checkImageSecurity(') && fe.indexOf('this.compressImageForSec(') >= 0,
  'compressImageForSec 调用先于 checkImageSecurity（先压缩后送审）')
must(fe.includes('900 * 1024'), '压缩目标 ≤900KB（为 imgSecCheck 1MB 上限预留余量）')
must(fe.includes("securityRes.message || '图片审核异常，请重试'"), '审核失败透传真实原因（如"图片大小不能超过 1MB"）')
must(!fe.includes("title: '图片审核异常，请重试'"), '不存在把真实原因吞掉、只显示笼统提示的旧形态')
must(fe.includes("result.code === -1"), '识别 gardenApi「未知云函数」未部署返回（code:-1）')
must(fe.includes('err.errMsg'), 'wx.cloud 报错按 errMsg 字段匹配（原实现只查 err.message 会漏）')
must(!fe.includes("err.message && err.message.includes('FUNCTION_NOT_FOUND')"), '不存在只匹配 err.message 的旧降级判断')

console.log('=== F. loading 配对（identifyFlower 内无嵌套 showLoading）===')
// 切出 identifyFlower 函数体：从定义处到下一个方法注释前
const flowStart = fe.indexOf('async identifyFlower()')
const flowEnd = fe.indexOf('加载花卉百科信息')
must(flowStart >= 0 && flowEnd > flowStart, '自证：能切出 identifyFlower 函数体')
if (flowStart >= 0 && flowEnd > flowStart) {
  const flow = fe.slice(flowStart, flowEnd)
  const tokens = []
  const re = /wx\.(showLoading|hideLoading)\s*\(/g
  let m
  while ((m = re.exec(flow)) !== null) tokens.push(m[1])
  let active = 0, nested = 0
  tokens.forEach(t => {
    if (t === 'showLoading') { if (active > 0) nested++; active++ }
    else if (active > 0) active--
  })
  must(tokens.length > 0, 'identifyFlower 内存在 showLoading/hideLoading 调用（提取器生效）')
  must(nested === 0, '无嵌套 showLoading（每次换文案先 hide 再 show，配对使用）')
  const showCount = (flow.match(/wx\.showLoading\s*\(/g) || []).length
  const maskCount = (flow.match(/mask:\s*true/g) || []).length
  must(showCount > 0 && showCount === maskCount, 'identifyFlower 内每个 showLoading 都带 mask:true（防连触重复提交）')
}

console.log('=== G. 云函数 checkImageSec 大小与违规拦截 ===')
must(sec.includes('imgSecCheck'), '使用微信 imgSecCheck 同步检测')
must(sec.includes('87014'), '识别 87014 内容违规错误码')
must(sec.includes('1024 * 1024'), '保留 1MB 大小拦截（同步模式上限）')

console.log('=== H. gardenApi 云调用（openapi）权限声明（-604101 根因防线）===')
const GCFG = path.join(ROOT, 'cloudfunctions', 'gardenApi', 'config.json')
must(fs.existsSync(GCFG), 'gardenApi/config.json 存在（云调用权限声明文件）')
let declared = []
if (fs.existsSync(GCFG)) {
  try {
    const cfg = JSON.parse(fs.readFileSync(GCFG, 'utf8'))
    if (cfg.permissions && Array.isArray(cfg.permissions.openapi)) declared = cfg.permissions.openapi
  } catch (e) { /* 解析失败 → declared 为空 → 下列断言红 */ }
}
must(declared.length > 0, 'permissions.openapi 为非空数组（提取器生效）')
must(declared.indexOf('security.imgSecCheck') > -1, '声明 security.imgSecCheck（图片内容安全）')
must(declared.indexOf('security.mediaCheckAsync') > -1, '声明 security.mediaCheckAsync（异步媒体检测）')
must(declared.indexOf('subscribeMessage.send') > -1, '声明 subscribeMessage.send（订阅消息）')
// 交叉验证：_src 里实际用到的每个 cloud.openapi.<ns>.<method> 都必须在 config.json 声明，
// 否则微信后台返回 -604101「无权限调用此 API」（system error: error code: -604101）
const srcRoot = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_src')
const used = {}
;(function walk(dir) {
  fs.readdirSync(dir).forEach(n => {
    const p = path.join(dir, n)
    if (fs.statSync(p).isDirectory()) { walk(p); return }
    if (n !== 'index.js') return
    const t = fs.readFileSync(p, 'utf8')
    const re = /cloud\.openapi\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/g
    let m
    while ((m = re.exec(t)) !== null) used[m[1] + '.' + m[2]] = true
  })
})(srcRoot)
const usedList = Object.keys(used)
must(usedList.length > 0, '自证：_src 中存在 cloud.openapi.* 调用（提取器生效）')
const missing = usedList.filter(u => declared.indexOf(u) < 0)
must(missing.length === 0, '_src 用到的云调用全部已在 config.json 声明' + (missing.length ? '（缺失: ' + missing.join(', ') + '）' : ''))
// _build.py 会 rmtree 重建整个 gardenApi，必须同步生成 config.json，否则重建即丢权限
const BUILD = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_build.py')
must(fs.existsSync(BUILD), '自证：_build.py 存在')
if (fs.existsSync(BUILD)) {
  const buildPy = fs.readFileSync(BUILD, 'utf8')
  must(buildPy.includes("os.path.join(DST, 'config.json')"), '_build.py 会写 config.json（精确匹配写文件代码，rmtree 重建不丢权限声明）')
  must(buildPy.includes('security.imgSecCheck') && buildPy.includes('subscribeMessage.send'), '_build.py 内权限清单完整')
}
must(sec.includes('604101'), 'checkImageSec 映射 -604101（不再裸抛 system error）')
must(sec.includes('permissions.openapi'), '-604101 提示指明 config.json permissions.openapi 配置方法')

console.log('=== I. 云函数端 downloadFile 形态（fileContent，禁 tempFilePath/readFileSync）===')
// 剥行注释：否定断言若不禁注释，会被修复注释里的同名字样骗绿（恒绿陷阱）
function stripComments(code) {
  return code.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
}
const WIKI = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_src', 'getFlowerWikiInfo', 'index.js')
must(fs.existsSync(WIKI), '自证：getFlowerWikiInfo/index.js 存在')
const wiki = fs.existsSync(WIKI) ? fs.readFileSync(WIKI, 'utf8') : ''
const fnStrip = stripComments(fn)
const secStrip = stripComments(sec)
const wikiStrip = stripComments(wiki)
// 自证：注释里确实提到这些字样（证明剥离器在干活），但代码里没有
must(fn.includes('readFileSync') && !fnStrip.includes('readFileSync'), '自证：baiduIdentify 的 readFileSync 仅存在于注释（剥离器生效）')
must(fnStrip.includes('fileContent'), 'baiduIdentify 代码用 fileContent 取下载内容（云函数端正确形态）')
must(!fnStrip.includes('tempFilePath'), 'baiduIdentify 代码无 tempFilePath（小程序端字段形态）')
must(secStrip.includes('fileContent'), 'checkImageSec 代码用 fileContent')
must(!secStrip.includes('tempFilePath') && !secStrip.includes('readFileSync'), 'checkImageSec 代码无 tempFilePath/readFileSync')
must(wikiStrip.includes('fileContent'), 'getFlowerWikiInfo 代码用 fileContent')
must(!wikiStrip.includes('tempFilePath') && !wikiStrip.includes('readFileSync'), 'getFlowerWikiInfo 代码无 tempFilePath/readFileSync')
// 兜底网：遍历 _src 全部 handler，剥注释后一处都不许出现客户端字段形态
const badFiles = []
;(function walk2(dir) {
  fs.readdirSync(dir).forEach(n => {
    const p = path.join(dir, n)
    if (fs.statSync(p).isDirectory()) { walk2(p); return }
    if (n !== 'index.js') return
    const t = stripComments(fs.readFileSync(p, 'utf8'))
    if (t.includes('tempFilePath') || t.includes('readFileSync')) badFiles.push(path.relative(srcRoot, p))
  })
})(srcRoot)
must(usedList.length > 0, '自证：H 组遍历器已工作（提取到 ' + usedList.length + ' 个云调用）')
must(badFiles.length === 0, '_src 无任何 handler 再用 tempFilePath/readFileSync' + (badFiles.length ? '（残留: ' + badFiles.join(', ') + '）' : ''))

if (failures > 0) {
  console.error('\n✗ verify-identify-baidu 失败 ' + failures + ' 项')
  process.exit(1)
}
console.log('\n✅ verify-identify-baidu 全部通过')
process.exit(0)
