#!/usr/bin/env node
/* eslint-disable */
/**
 * 富媒体上传（官方 v2 · URL / 分片）契约守卫
 *
 * 为什么需要它：
 *   富媒体上传的**字段名与限制数值全部来自官方文档**，一旦有人「凭经验」把
 *   file_size 写成 number、把 block_size 写成 int、把 mov 当成视频、把软限当硬限，
 *   代码照样能跑、编译照样通过，只有真发文件时才失败。这类错误在 review 里看不出来。
 *   所以这里把「官方字段名 / 场景隔离 / 前端限值 / 三份实现的一致性」用断言锁住，
 *   并对纯函数（_limitState / parseMediaUpload / MEDIA_SPEC）**真跑**而不是只 grep。
 *
 * 官方来源（2026-09-27 核对）：
 *   富媒体概述   https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html
 *   群聊上传     POST /v2/groups/{group_openid}/files
 *   群聊预上传   POST /v2/groups/{group_id}/upload_prepare
 *   群聊分片完成 POST /v2/groups/{group_id}/upload_part_finish
 *   （单聊为 /v2/users/{user_openid}/... 同构，且**与群聊上传互不通用**）
 *
 * 运行：node scripts/verify-media-rich-upload.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const F = {
  qq: path.join(ROOT, 'cloudfunctions/qq-bot-api/qq_api.js'),
  api: path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js'),
  js: path.join(ROOT, 'miniprogram/pages/media/media.js'),
  wxml: path.join(ROOT, 'miniprogram/pages/media/media.wxml'),
  wxss: path.join(ROOT, 'miniprogram/pages/media/media.wxss'),
}

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++ } else { fails.push(name + (extra ? '\n       → ' + extra : '')) }
}
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') }

// ── 源码提取：供「真跑」而非只 grep ──────────────────────────
function balanced(src, open, oc, cc) {
  let d = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === oc) d++
    else if (src[i] === cc) { d--; if (d === 0) return src.slice(open, i + 1) }
  }
  return ''
}
// 提取 `function name(...) {...}`（含 async，兼容 `name(...) {` 的简写）
function extractFn(src, name) {
  const re = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (m) {
    const open = src.indexOf('{', m.index + m[0].length)
    return src.slice(m.index, open) + balanced(src, open, '{', '}')
  }
  const re2 = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?' + name + '\\s*\\(')
  const m2 = re2.exec(src)
  if (!m2) return ''
  const open = src.indexOf('{', m2.index + m2[0].length)
  return 'function ' + src.slice(m2.index, open) + balanced(src, open, '{', '}')
}
// 提取 `const NAME = <literal>`（对象字面量走括号配平，其它取到行末）
function extractConst(src, name) {
  const m = new RegExp('(?:^|\\n)\\s*const\\s+' + name + '\\s*=').exec(src)
  if (!m) return ''
  let i = src.indexOf('=', m.index) + 1
  while (/\s/.test(src[i])) i++
  if (src[i] === '{' || src[i] === '[') {
    const lit = balanced(src, i, src[i], src[i] === '{' ? '}' : ']')
    return 'const ' + name + ' = ' + lit
  }
  return 'const ' + name + ' = ' + src.slice(i, src.indexOf('\n', i)).replace(/\/\/.*$/, '').trim()
}
// 用参数注入补齐被引用的模块私有依赖，再真跑
function runWith(srcs, deps, expr) {
  const keys = Object.keys(deps)
  const body = srcs.concat(keys.map(() => '')).join('\n')
  return new Function(...keys, body + '\nreturn (' + expr + ')')(
    ...keys.map(k => deps[k])
  )
}

// ══════════════════════════════════════════════════════════════
// A. qq_api.js —— 官方字段名逐字 + 场景隔离
// ══════════════════════════════════════════════════════════════
const Q = read(F.qq)
const qApi = require(path.join(ROOT, 'cloudfunctions/qq-bot-api/qq_api.js'))

ok('A1 uploadPrepare 已实现', /async function uploadPrepare\s*\(/.test(Q))
const prepBody = (Q.match(/async function uploadPrepare[\s\S]{0,900}?\n\}/) || [''])[0]
;['file_type', 'file_size', 'file_name', 'md5', 'sha1', 'md5_10m'].forEach(f => {
  ok('A1 upload_prepare 含官方字段 ' + f, new RegExp('\\b' + f + ':').test(prepBody))
})
ok('A2 file_size 以 String() 传（官方为 string）', /file_size:\s*String\(/.test(prepBody))
ok('A2 md5_10m 以 String() 传', /md5_10m:\s*String\(/.test(prepBody))

const partBody = (Q.match(/async function uploadPartFinish[\s\S]{0,700}?\n\}/) || [''])[0]
;['upload_id', 'part_index', 'block_size', 'md5'].forEach(f => {
  ok('A3 upload_part_finish 含官方字段 ' + f, new RegExp('\\b' + f + ':').test(partBody))
})
ok('A3 part_index 为 Number', /part_index:\s*Number\(/.test(partBody))
ok('A3 block_size 以 String() 传', /block_size:\s*String\(/.test(partBody))

const mergeBody = (Q.match(/async function uploadMediaByUploadId[\s\S]{0,700}?\n\}/) || [''])[0]
;['file_type', 'srv_send_msg'].forEach(f => {
  ok('A4 合并请求含 ' + f, new RegExp('\\b' + f + ':').test(mergeBody))
})
ok('A4 合并请求含 upload_id', /body\.upload_id\s*=/.test(mergeBody))

const urlBody = (Q.match(/async function uploadMediaByUrl[\s\S]{0,700}?\n\}/) || [''])[0]
// 注意：url 可能是 `url: String(opts.url)`，也可能是 `body.url = String(opts.url)`（条件赋值）
;['file_type', 'url', 'srv_send_msg'].forEach(f => {
  ok('A5 URL 上传含 ' + f,
    new RegExp('\\b' + f + ':').test(urlBody) || new RegExp('body\\.' + f + '\\s*=').test(urlBody))
})

ok('A6 端点 /upload_prepare', /'\/upload_prepare'/.test(Q))
ok('A6 端点 /upload_part_finish', /'\/upload_part_finish'/.test(Q))
ok('A6 端点 /files', /\+ '\/files'/.test(Q))

// 场景隔离：单聊 /v2/users/、群聊 /v2/groups/，且四个方法都必须经由 _mediaBase
ok('A7 _mediaBase 区分 c2c → /v2/users/', /_mediaBase[\s\S]{0,220}?\/v2\/users\//.test(Q))
ok('A7 _mediaBase 兜底 → /v2/groups/', /_mediaBase[\s\S]{0,260}?\/v2\/groups\//.test(Q))
;['uploadMediaByUrl', 'uploadPrepare', 'uploadPartFinish', 'uploadMediaByUploadId'].forEach(n => {
  const b = (Q.match(new RegExp('async function ' + n + '[\\s\\S]{0,900}?\\n\\}')) || [''])[0]
  ok('A7 ' + n + ' 走 _mediaBase（群单聊隔离）', /_mediaBase\(/.test(b))
})

// 预签名 PUT 不带 Authorization
const putBody = (Q.match(/function putPresigned[\s\S]*?\n\}/) || [''])[0]
ok('A8 putPresigned 用 HTTP PUT', /method:\s*'PUT'/.test(putBody))
ok('A8 putPresigned 不带 Authorization（签名在 URL 内）', !/Authorization/.test(putBody))
ok('A8 putPresigned 非 2xx 抛错', /statusCode >= 200 && res\.statusCode < 300/.test(putBody))

// srv_send_msg=true 时不得二次发送（否则用户收到两条）
const sgm = (Q.match(/async function sendGroupMedia[\s\S]*?\n\}/) || [''])[0]
ok('A11 sendGroupMedia 透传 srvSendMsg', /opts\.srvSendMsg/.test(sgm))
ok('A11 srv_send_msg=true 时不再发第二条', /opts\.srvSendMsg && parsed\.messageId/.test(sgm))
ok('A11 返回 _sentByUpload 标记', /_sentByUpload:\s*true/.test(sgm))

// exports
;['uploadMediaByUrl', 'uploadPrepare', 'uploadPartFinish', 'uploadMediaByUploadId',
  'putPresigned', 'parseMediaUpload'].forEach(n => {
    ok('A10 exports 暴露 ' + n, typeof qApi[n] === 'function')
  })

// 真跑 parseMediaUpload
try {
  const r1 = qApi.parseMediaUpload({ file_info: 'AE86C5D3F0E1', file_uuid: 'uuid_1', ttl: 300, raw_url: 'https://cos/x' })
  ok('A9 parseMediaUpload 取到 file_info', r1.fileInfo === 'AE86C5D3F0E1')
  ok('A9 parseMediaUpload 取到 file_uuid/ttl/raw_url',
    r1.fileUuid === 'uuid_1' && r1.ttl === 300 && r1.rawUrl === 'https://cos/x')
  ok('A9 parseMediaUpload 空白 file_info → 空串（不误判为已上传）',
    qApi.parseMediaUpload({ file_info: '   ' }).fileInfo === '')
  ok('A9 parseMediaUpload 入参 undefined 不崩', qApi.parseMediaUpload().fileInfo === '')
  ok('A9 parseMediaUpload 只认字符串 file_info（官方为不透明字符串）',
    qApi.parseMediaUpload({ file_info: { file_id: 'x' } }).fileInfo === '')
} catch (e) {
  ok('A9 parseMediaUpload 可加载', false, String(e))
}

// ══════════════════════════════════════════════════════════════
// B. index.js —— 编排顺序 / 守卫 / 死参数修复
// ══════════════════════════════════════════════════════════════
const I = read(F.api)
const rich = (I.match(/async function handleMediaUploadRich[\s\S]*?\n\}\n\n\/\/ ─── 5\.1/) || [''])[0]
ok('B0 handleMediaUploadRich 可定位', rich.length > 500, '提取长度=' + rich.length)

ok('B12 路由已注册', /case 'media\/upload_rich':\s*return await handleMediaUploadRich\(event\)/.test(I))
ok('B12 命令目录已登记', /\{\s*name:\s*'media\/upload_rich'/.test(I))
ok('B13 缺目标即拦', /if \(!targetOpenid\) return fail\('缺少目标（targetOpenid）'/.test(rich))

// 编排四步顺序：prepare → putPresigned → uploadPartFinish → uploadMediaByUploadId
const iPrep = rich.indexOf('qq.uploadPrepare')
const iPut = rich.indexOf('qq.putPresigned')
const iPart = rich.indexOf('qq.uploadPartFinish')
const iMerge = rich.indexOf('qq.uploadMediaByUploadId')
ok('B13 编排顺序 prepare → PUT → part_finish → 合并',
  iPrep > 0 && iPrep < iPut && iPut < iPart && iPart < iMerge,
  `prepare=${iPrep} put=${iPut} part=${iPart} merge=${iMerge}`)
ok('B14 计算整文件 md5', /createHash\('md5'\)\.update\(buf\)/.test(rich))
ok('B14 计算整文件 sha1', /createHash\('sha1'\)\.update\(buf\)/.test(rich))
ok('B14 md5_10m 只取前 10002432 字节', /slice\(0,\s*10002432\)/.test(rich))

ok('B15 视频仅 mp4 守卫存在', /ft === 2 && ext && ext !== 'mp4'/.test(rich))
ok('B16 handleMediaUploadCloud 透传 srvSendMsg',
  /sendGroupMedia\(targetOpenid, \{ fileType: ft, url: url \|\| '', srvSendMsg: !!srvSendMsg \}\)/.test(I))
ok('B16 死参数已消除（原解构后从不使用）',
  !/sendGroupMedia\(targetOpenid, \{ fileType: ft, url: url \|\| '' \}\)/.test(I))

ok('B17 超软限降级提示存在', /downgradeNote/.test(rich) && /downgraded = true/.test(rich))
const soft = (I.match(/const MEDIA_SOFT_LIMIT = \{[^}]*\}/) || [''])[0]
ok('B17 软限数值＝官方 20/30/20/200MB',
  /1:\s*20 \* 1024 \* 1024/.test(soft) && /2:\s*30 \* 1024 \* 1024/.test(soft) &&
  /3:\s*20 \* 1024 \* 1024/.test(soft) && /4:\s*200 \* 1024 \* 1024/.test(soft), soft)
ok('B17 硬限＝200MB', /const MEDIA_HARD_LIMIT = 200 \* 1024 \* 1024/.test(I))
ok('B18 MEDIA_EFFECT 视频＝封面可播放',
  /2:\s*'[^']*封面[^']*播放'/.test(I))

ok('B19 handleMediaSendUrl 也拦非 mp4 视频',
  /if \(fileType === 2 && ext && ext !== 'mp4'\)/.test(I))
ok('B19 handleMediaSendUrl 也透传 srvSendMsg', /srvSendMsg: !!srvSendMsg \}/.test(I))

ok('B20 srv_send_msg=false 时才补发 msg_type=7',
  /if \(!SEND\) \{[\s\S]{0,400}?msgType: 7/.test(rich))
ok('B20 群/单聊发送分支分离（场景隔离）',
  /targetType === 'c2c'[\s\S]{0,160}?sendC2CMessage[\s\S]{0,160}?sendGroupMessage/.test(rich))

// ══════════════════════════════════════════════════════════════
// C. media.js —— 前端限值真跑 + 链路
// ══════════════════════════════════════════════════════════════
const J = read(F.js)
const MB_SRC = extractConst(J, 'MB')
const SPEC_SRC = extractConst(J, 'MEDIA_SPEC')
const SIZETEXT_SRC = extractFn(J, '_sizeText')
const LIMIT_SRC = extractFn(J, '_limitState')
ok('C21 能提取 MEDIA_SPEC / _sizeText / _limitState',
  !!(MB_SRC && SPEC_SRC && SIZETEXT_SRC && LIMIT_SRC),
  [MB_SRC, SPEC_SRC, SIZETEXT_SRC, LIMIT_SRC].map(s => s.length).join(','))

let MEDIA_SPEC = null
try {
  MEDIA_SPEC = runWith([MB_SRC, SPEC_SRC], {}, 'MEDIA_SPEC')
  ok('C21 MEDIA_SPEC 视频 exts 仅 mp4',
    Array.isArray(MEDIA_SPEC[2].exts) && MEDIA_SPEC[2].exts.length === 1 && MEDIA_SPEC[2].exts[0] === 'mp4',
    JSON.stringify(MEDIA_SPEC[2].exts))
  ok('C21 软限＝官方 20/30/20/200MB',
    MEDIA_SPEC[1].soft === 20 * 1048576 && MEDIA_SPEC[2].soft === 30 * 1048576 &&
    MEDIA_SPEC[3].soft === 20 * 1048576 && MEDIA_SPEC[4].soft === 200 * 1048576)
  ok('C21 硬限一律 200MB',
    [1, 2, 3, 4].every(k => MEDIA_SPEC[k].hard === 200 * 1048576))
  ok('C21 视频效果文案含「封面」与「播放」',
    /封面/.test(MEDIA_SPEC[2].effect) && /播放/.test(MEDIA_SPEC[2].effect))
} catch (e) {
  ok('C21 MEDIA_SPEC 可真跑', false, String(e))
}

// 真跑 _limitState 三态
// 注意：依赖要以**参数注入**，不能再把同名 const/function 声明也塞进函数体，否则
// `Identifier 'MEDIA_SPEC' has already been declared` —— 这是「提取+真跑」最常见的一次性踩坑。
try {
  const sizeText = runWith([SIZETEXT_SRC], { MB: 1048576 }, '_sizeText')
  const limitState = runWith([LIMIT_SRC], { MEDIA_SPEC: MEDIA_SPEC, _sizeText: sizeText }, '_limitState')
  const a = limitState(1, 19 * 1048576)          // 视频 19MB → ok
  const b = limitState(1, 45 * 1048576)          // 视频 45MB → soft（超 30MB 软限）
  const c = limitState(1, 201 * 1048576)         // 视频 201MB → hard
  ok('C22 19MB 视频判 ok', a.state === 'ok', JSON.stringify(a))
  ok('C22 45MB 视频判 soft（超软限降级为文件卡片）',
    b.state === 'soft' && /文件卡片/.test(b.text), JSON.stringify(b))
  ok('C22 201MB 判 hard', c.state === 'hard' && /硬限/.test(c.text), JSON.stringify(c))
  ok('C22 文件类型 200MB 仍判 ok（官方文件软限即 200MB）',
    limitState(3, 200 * 1048576).state === 'ok')
  ok('C22 未选文件（size=0）不报错', limitState(0, 0).state === 'ok')
} catch (e) {
  ok('C22 _limitState 可真跑', false, String(e))
}

// 扩展名映射：mov 不再是视频
const extMap = extractConst(J, 'EXT_TYPE_MAP')
ok('C23 EXT_TYPE_MAP 无 mov（官方仅 mp4）', !/\bmov\b/.test(extMap), extMap)
ok('C23 EXT_TYPE_MAP mp4 → 1（视频）', /\bmp4:\s*1\b/.test(extMap))

const fto = (J.match(/const FILE_TYPE_OPTIONS = \[[\s\S]*?\]/) || [''])[0]
ok('C24 视频 desc 写明仅 mp4', /视频[\s\S]{0,80}mp4/.test(fto))
ok('C24 视频 desc 写明「封面可播放」', /视频[\s\S]{0,120}播放/.test(fto))

ok('C25 调 media/upload_rich', /api\.call\('media\/upload_rich'/.test(J))
ok('C25 带 mode: auto', /mode:\s*'auto'/.test(J))
ok('C25 带 cloudFileId（分片所需）', /cloudFileId:\s*ures\.fileID/.test(J))
ok('C25 带 srvSendMsg', /srvSendMsg:\s*!!f\.srvSendMsg/.test(J))
ok('C26 hard 前置拦截', /if \(f\.limitState === 'hard'\)/.test(J))
ok('C27 视频 mp4 前置拦截', /f\.fileTypeIndex === 1 && f\.ext && f\.ext !== 'mp4'/.test(J))
ok('C28 用 api.call（自建阶段 UI，不用 callAuto 的遮罩）',
  !/callAuto\('media\/upload_rich'/.test(J))
ok('C29 阶段耗时真实计时', /\(Date\.now\(\) - t0\) \/ 1000/.test(J))
ok('C30 不伪造上传百分比（云存储无进度回调）',
  !/onProgressUpdate/.test(J) && !/progress:\s*\d/.test(J))
ok('C30 说明云存储是必需中转（不能直连预签名 URL）',
  /不能直连 QQ 预签名 URL/.test(J))

// ══════════════════════════════════════════════════════════════
// D. wxml / wxss 绑定与样式
// ══════════════════════════════════════════════════════════════
const W = read(F.wxml)
const S = read(F.wxss)

ok('D31 wxml 使用体积结论条', /spec-bar spec-\{\{localForm\.limitState\}\}/.test(W))
ok('D31 wxml 使用阶段流水', /class="stage-item stage-\{\{item\.s\}\}"/.test(W))
ok('D31 wxml 使用 file-meta', /class="file-meta"/.test(W))
ok('D31 wxml 绑定 localStages/localElapsed', /wx:for="\{\{localStages\}\}"/.test(W) && /\{\{localElapsed\}\}/.test(W))
ok('D31 wxml 视频 mp4 警示条', /localIsVideo && localForm\.ext && localForm\.ext!=='mp4'/.test(W))
ok('D31 标题不再谎称「分片上传」（原实现并无分片）',
  !/本地文件分片上传/.test(W))

;['.file-meta', '.file-meta-row', '.file-meta-k', '.file-meta-v',
  '.spec-bar', '.spec-text', '.spec-ok', '.spec-soft', '.spec-hard',
  '.stage-list', '.stage-item', '.stage-dot', '.stage-txt', '.stage-st', '.stage-elapsed',
].forEach(c => {
  ok('D32 wxss 定义了 ' + c, new RegExp('\\' + c + '\\s*[,{]').test(S))
})
;['.stage-ok', '.stage-run', '.stage-err'].forEach(c => {
  ok('D32 wxss 定义了 ' + c + ' .stage-dot', new RegExp('\\' + c + ' \\.stage-dot').test(S))
})

// wxml 里新加的自定义类必须都在 wxss 定义过（避免样式静默失效）
// 含 {{}} 的是动态类名（如 spec-{{localForm.limitState}}），跳过——它们由状态值拼出
const used = (W.match(/class="([^"]+)"/g) || [])
  .map(m => m.replace(/class="|"/g, ''))
  .flatMap(s => s.split(/\s+/))
  .filter(c => /^(file-meta|spec-|stage-)/.test(c) && c.indexOf('{{') < 0)
const missing = Array.from(new Set(used)).filter(c => !new RegExp('\\.' + c + '\\s*[,{]').test(S))
ok('D33 wxml 新增自定义类均在 wxss 定义', missing.length === 0, '缺定义: ' + missing.join(', '))

// ── 汇总 ─────────────────────────────────────────────────────
console.log('================ 富媒体上传契约守卫（官方 v2）================')
console.log('通过: ' + pass + '  失败: ' + fails.length)
if (fails.length) {
  console.log('\n失败明细：')
  fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f))
  process.exit(1)
}
console.log('全部通过 ✅')
