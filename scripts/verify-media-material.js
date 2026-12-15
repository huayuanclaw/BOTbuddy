// 守卫：图片素材库（QQ Bot v2 素材管理 material-management）
// 锁死：三份 qq_api.js 都导出素材方法 + createClient 都暴露；qq-bot-api 注册 material/* 路由、
// 四个 handler 一律 _isPlatformAdmin 鉴权 + _botMatchWhere 隔离；素材上传编排与 Markdown 内嵌行为正确。
//
// 运行：node scripts/verify-media-material.js
const fs = require('fs')
const path = require('path')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '..')
const API_QQ = path.join(ROOT, 'cloudfunctions/qq-bot-api/qq_api.js')
const SCH_QQ = path.join(ROOT, 'cloudfunctions/qq-bot-scheduler/qq_api.js')
const WEB_QQ = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/qq_api.js')
const API_IDX = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')

let pass = 0, failCount = 0
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { failCount++; console.log('  ❌ ' + name + (extra ? '  >> ' + extra : '')) }
}

// 抽取顶层 async/普通函数体（括号配对），用于按函数名切片
function _extractFn(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length
  while (i < src.length && src[i] !== '{') i++
  if (src[i] !== '{') return ''
  let depth = 0, start = i
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return ''
}

// ─────────────────────────────────────────────────────────────
// A. 三份 qq_api.js 都导出素材方法 + createClient 都暴露
// ─────────────────────────────────────────────────────────────
console.log('\n=== A. 三份 qq_api.js 素材方法导出 / createClient 暴露 ===')
const EXPORT_NAMES = [
  'prepareMediaImage', 'completeMediaImage', 'listMediaImages', 'deleteMediaImage',
  'uploadMediaImageBuffer', 'mediaMarkdown',
  'prepareMediaImageWith', 'completeMediaImageWith', 'listMediaImagesWith',
  'deleteMediaImageWith', 'uploadMediaImageBufferWith', 'putPresignedImage',
]
for (const [label, f] of [['api', API_QQ], ['scheduler', SCH_QQ], ['webhook', WEB_QQ]]) {
  const src = fs.readFileSync(f, 'utf8')
  for (const n of EXPORT_NAMES) {
    check('[' + label + '] module.exports 含 ' + n, new RegExp('\\b' + n + '\\b').test(src) && /module\.exports\s*=/.test(src))
  }
  check('[' + label + '] createClient 绑定 prepareMediaImageWith', /prepareMediaImageWith\(/.test(src.split('function createClient')[1] || ''))
  check('[' + label + '] createClient 绑定 uploadMediaImageBufferWith', /uploadMediaImageBufferWith\(/.test(src.split('function createClient')[1] || ''))
  check('[' + label + '] createClient 暴露 mediaMarkdown', /mediaMarkdown(,|\s*\})/.test(src.split('function createClient')[1] || ''))
}

// ─────────────────────────────────────────────────────────────
// B. qq-bot-api/index.js 静态结构
// ─────────────────────────────────────────────────────────────
console.log('\n=== B. index.js 素材库路由 / handler / 鉴权 / 隔离 ===')
{
  const src = fs.readFileSync(API_IDX, 'utf8')
  check('集合常量 COL_BOT_MEDIA = \'bot_media\'', /const COL_BOT_MEDIA\s*=\s*'bot_media'/.test(src))
  for (const r of ['material/list', 'material/upload', 'material/delete', 'material/send']) {
    check('路由注册 ' + r, new RegExp("case '" + r + "':").test(src))
  }
  for (const h of ['handleMaterialList', 'handleMaterialUpload', 'handleMaterialDelete', 'handleMaterialSend']) {
    check('handler 定义 ' + h, new RegExp('async function ' + h + '\\s*\\(').test(src))
  }
  // 读/删/发四类 handler 一律 _botMatchWhere 隔离；上传类用 botAppId: appId 写隔离键（等价隔离）
  for (const h of ['handleMaterialList', 'handleMaterialDelete', 'handleMaterialSend']) {
    const body = _extractFn(src, h)
    check(h + ' 调 _isPlatformAdmin（后台鉴权）', /_isPlatformAdmin\(event/.test(body))
    check(h + ' 调 _botMatchWhere（bot 隔离）', /_botMatchWhere\(/.test(body))
  }
  {
    const upBody = _extractFn(src, 'handleMaterialUpload')
    check('handleMaterialUpload 调 _isPlatformAdmin（后台鉴权）', /_isPlatformAdmin\(event/.test(upBody))
    check('handleMaterialUpload 写隔离键 botAppId: appId（防跨 bot 入库）', /botAppId:\s*appId/.test(upBody))
  }
  check('_materialApi 用 qq.createClient（用户 bot 凭证隔离）', /function _materialApi[\s\S]*?qq\.createClient/.test(src))
  check('handleMaterialSend 用 qq.mediaMarkdown 内嵌', /handleMaterialSend[\s\S]*?qq\.mediaMarkdown\(/.test(src))
  const sendBody = _extractFn(src, 'handleMaterialSend')
  check('handleMaterialSend 按 _botMatchWhere 取本 bot 的 imageId', /Object\.assign\(\{ imageId \}, _botMatchWhere\(appId\)\)/.test(sendBody))
}

// ─────────────────────────────────────────────────────────────
// C. 行为测试：require api 版 qq_api.js（仅依赖 https/crypto，可在 node 直跑）
// ─────────────────────────────────────────────────────────────
console.log('\n=== C. qq_api.js 素材方法行为（require 真跑） ===')
{
  const qq = require(API_QQ)
  check('mediaMarkdown 基本', qq.mediaMarkdown('U', { alt: 'A' }) === '![A](U)')
  check('mediaMarkdown 带宽高', qq.mediaMarkdown('U', { alt: 'A', width: 800, height: 400 }) === '![A #800px #400px](U)')
  check('mediaMarkdown 无 alt/宽高', qq.mediaMarkdown('U') === '![](U)')
  const client = qq.createClient('dummy', 'dummy')
  check('createClient().prepareMediaImage 是函数', typeof client.prepareMediaImage === 'function')
  check('createClient().uploadMediaImageBuffer 是函数', typeof client.uploadMediaImageBuffer === 'function')
  check('createClient().mediaMarkdown 是函数', typeof client.mediaMarkdown === 'function')
}

// C3~C5 含 await，统一放进 async 函数（裸块里不能直接 await）
async function _runMaterialBehavioral() {
  const qq = require(API_QQ)
  const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3])

  // C3 上传编排：mock ar + 注入 stub putFn（避免真实 PUT 联网）
  const calls = []
  const ar = async (method, p, payload) => {
    calls.push({ method, p, payload })
    if (p === '/v2/media-images/prepare') return { upload_id: 'up1', presigned_url: 'https://cos.example/put' }
    if (p === '/v2/media-images/complete') return { image_id: 'img1', url: 'qqbot-media://x', ttl: 7776000, preview_url: 'p' }
    return {}
  }
  let putCalled = 0, putArgCt = null
  const stubPut = async (presignedUrl, b, ct) => { putCalled++; putArgCt = ct; return { statusCode: 200, etag: '"deadbeef"' } }
  const up = await qq.uploadMediaImageBufferWith(ar, PNG_HEAD, 'pic.png', null, stubPut)
  check('C3 返回 imageId/url/ttl/previewUrl', up.imageId === 'img1' && up.url === 'qqbot-media://x' && up.ttl === 7776000 && up.previewUrl === 'p')
  const prep = calls.find((c) => c.p === '/v2/media-images/prepare')
  check('C3 prepare 用嗅探出的 image/png + 合法 md5/sha1', prep && prep.payload.content_type === 'image/png' && /^[0-9a-f]{32}$/.test(prep.payload.md5) && /^[0-9a-f]{40}$/.test(prep.payload.sha1) && /\.png$/.test(prep.payload.file_name))
  check('C3 直传(putFn 注入)被调用', putCalled === 1)
  check('C3 直传 Content-Type 与 prepare 一致(image/png)', putArgCt === 'image/png')
  const comp = calls.find((c) => c.p === '/v2/media-images/complete')
  check('C3 complete 用 ETag(去引号) 作 md5', comp && comp.payload.md5 === 'deadbeef' && comp.payload.upload_id === 'up1')

  // C4 扩展名↔content_type 一致性自动修正：PNG 字节 + 无扩展名文件名
  const calls2 = []
  const ar2 = async (method, p, payload) => {
    calls2.push({ p, payload })
    if (p === '/v2/media-images/prepare') return { upload_id: 'u', presigned_url: 'https://cos/put' }
    if (p === '/v2/media-images/complete') return { image_id: 'i', url: 'qq', ttl: 1, preview_url: 'pv' }
    return {}
  }
  const stubPut2 = async () => ({ etag: '"abc"' })
  await qq.uploadMediaImageBufferWith(ar2, PNG_HEAD, 'weirdname', null, stubPut2)
  const prep2 = calls2.find((c) => c.p === '/v2/media-images/prepare')
  check('C4 无扩展名被修正为 .png + image/png', /\.png$/.test(prep2.payload.file_name) && prep2.payload.content_type === 'image/png')

  // C5 异常：空 / 超大 / 缺参数
  let e1 = null
  try { await qq.uploadMediaImageBufferWith(ar, null) } catch (e) { e1 = e }
  check('C5 空内容抛错', !!e1 && /空/.test(e1.message))
  let e2 = null
  try { await qq.uploadMediaImageBufferWith(ar, Buffer.alloc(11 * 1024 * 1024)) } catch (e) { e2 = e }
  check('C5 超过 10MB 抛错', !!e2 && /10MB/.test(e2.message))
  let e3 = null
  try { await qq.prepareMediaImageWith(ar, { fileName: 'a.png' }) } catch (e) { e3 = e }
  check('C5 prepare 缺参数抛错', !!e3 && /参数缺失/.test(e3.message))
}
// ─────────────────────────────────────────────────────────────
// G. 页面布局契约（miniprogram/pages/admin/material/index）
//   2026-10-22 重排：旧版 `.stat-row`(flex + space-around) + 全宽绿色 `.upload-btn`，
//   三个 stat 只按内容收缩、无最小宽度 ⇒ 窄屏下数字/标签/按钮挤成一团（真机截图实证）。
//   现改为「统计 grid 三等分 + 3 列深玻璃磁贴（与控制页 .ctl-tile 同族）」。
//   本组锁死：① 磁贴数必须是列数整数倍（禁半行孤钮）② 每个磁贴 handler 真被调用且真定义
//            ③ 旧布局遗骸彻底清空（剔注释后扫）④ WXML 用到的 class 必须在 WXSS 定义
function _stripComments(s) {
  return String(s)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

function _verifyPageLayout() {
  const DIR = path.join(ROOT, 'miniprogram/pages/admin/material/index')
  const wxmlRaw = fs.readFileSync(path.join(DIR, 'index.wxml'), 'utf8')
  const wxssRaw = fs.readFileSync(path.join(DIR, 'index.wxss'), 'utf8')
  const js = fs.readFileSync(path.join(DIR, 'index.js'), 'utf8')
  const wxml = _stripComments(wxmlRaw)
  const wxss = _stripComments(wxssRaw)

  // 自证：真读到内容、剔注释没把文件吃光（正则写错会 100% 恒绿）
  check('G0 WXML/WXSS 均读到内容', wxml.length > 800 && wxss.length > 800,
    'wxml=' + wxml.length + ' wxss=' + wxss.length)
  check('G0 剔注释后仍保留绝大部分原文（未误删代码）',
    wxml.length > wxmlRaw.length * 0.85 && wxss.length > wxssRaw.length * 0.7,
    'wxml=' + wxml.length + '/' + wxmlRaw.length + ' wxss=' + wxss.length + '/' + wxssRaw.length)

  // ① 磁贴网格：3 列等分，磁贴数必须是列数整数倍
  const colM = /\.mat-tiles\s*\{[^}]*grid-template-columns:\s*repeat\((\d+)\s*,\s*1fr\)/.exec(wxss)
  const cols = colM ? Number(colM[1]) : 0
  check('G1 .mat-tiles 声明为 grid 多列等分', cols >= 2, 'cols=' + cols)
  const tileCount = (wxml.match(/class="mat-tile[\s"]/g) || []).length
  check('G2 磁贴数量 >0', tileCount > 0, 'tileCount=' + tileCount)
  check('G2 磁贴数量 % 列数 === 0（禁半行孤钮）', cols > 0 && tileCount % cols === 0, tileCount + ' % ' + cols)

  // ② 每个磁贴的 handler：WXML 真调用 + JS 真定义（「定义了」≠「可用」，两头都要锁）
  ;['showUpload', 'onRefresh', 'onCopyAll'].forEach((h) => {
    check('G3 磁贴 ' + h + ' 在 WXML 被 bindtap 调用', new RegExp('bindtap="' + h + '"').test(wxml))
    check('G3 磁贴 ' + h + ' 在 JS 有定义', new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + h + '\\s*\\(').test(js))
  })

  // ③ 统计区：grid 三等分 + 每格 min-width:0（窄屏不撑破轨道）+ 三标签齐全
  check('G4 .stat-strip 为 grid 三等分',
    /\.stat-strip\s*\{[^}]*grid-template-columns:\s*repeat\(3\s*,\s*1fr\)/.test(wxss))
  check('G4 .stat 有 min-width:0（允许窄屏收缩）', /\.stat\s*\{[^}]*min-width:\s*0/.test(wxss))
  check('G4 三格标签齐全',
    /本地素材/.test(wxml) && /配额上限/.test(wxml) && /平台库存/.test(wxml))
  check('G4 平台库存缺值走 is-dim 灰字（不是亮蓝 0）',
    /is-dim/.test(wxml) && /\.stat-num\.is-dim/.test(wxss))

  // ④ 反向锁：旧布局遗骸必须彻底清空
  //    🚨 必须扫「剔注释后」的文本：本页 WXSS 的迁移说明注释里就写了 `.stat-row` / `.upload-btn`
  //       这些词，直接扫原文会明明删干净了还报红（2026-10-22 实测）。
  check('G5 旧 .stat-row 已移除（WXML + WXSS 双向）',
    !/stat-row/.test(wxml) && !/\.stat-row/.test(wxss))
  check('G5 旧全宽绿色 .upload-btn 已移除',
    !/upload-btn/.test(wxml) && !/\.upload-btn/.test(wxss))
  check('G5 旧 .stat-card 已移除',
    !/stat-card/.test(wxml) && !/\.stat-card/.test(wxss))

  // ⑤ WXML 引用的自定义 class 必须在 WXSS 有定义（错字类名 ⇒ 样式静默失效）
  const need = ['mat-tiles', 'mat-tile', 'mat-tile-ico', 'mat-tile-txt', 'mat-head', 'head-sub',
    'head-hint', 'stat-strip', 'stat-num', 'stat-lab', 'mat-tile-press']
  const missing = need.filter((c) => !new RegExp('\\.' + c + '(?=[\\s,{:])').test(wxss))
  check('G6 WXML 引用的自定义 class 均在 WXSS 定义', missing.length === 0, '缺：' + missing.join(','))

  // ⑥ 真机按下反馈走 hover-class（view 的 :active 不可靠）+ 加载态锁块
  check('G6 磁贴带 hover-class 按下反馈', /hover-class="mat-tile-press"/.test(wxml))
  check('G6 加载态 is-busy 同时具备 WXML 绑定与 WXSS 定义',
    /loading \? 'is-busy'/.test(wxml) && /\.mat-tile\.is-busy/.test(wxss))
}

// 行为测试（含 await）跑完后再打印汇总，避免同步 process.exit 抢跑导致 C3~C5 漏测
;(async () => {
  try { await _runMaterialBehavioral() }
  catch (e) { check('C3~C5 行为测试执行', false, e && e.message) }
  // ─────────────────────────────────────────────────────────────
  try { _verifyPageLayout() }
  catch (e) { check('G 页面布局守卫执行', false, e && e.message) }
  // ─────────────────────────────────────────────────────────────
  console.log('\n──────────────────────────────────────────────────────')
  console.log('共 ' + (pass + failCount) + ' 条断言，失败 ' + failCount + ' 条')
  if (failCount === 0) console.log('✅ 全部通过')
  else { console.log('❌ 有 ' + failCount + ' 项未通过'); process.exit(1) }
})()
