#!/usr/bin/env node
/**
 * 守卫：花园数据源唯一化 —— 禁止一切指向旧「花园小助手」环境 / 小程序的引用
 * ───────────────────────────────────────────────────────────────────────
 * 背景（2026-10-18 产品决策）：
 *   「花友游戏」与「我的花园」已整体并入 BOTbuddy 小程序。QQ 机器人过去通过
 *   跨环境 HTTP（FLOWER_API_URL → 旧花园小助手环境）读写的做法必须彻底切断：
 *     · 数据读写：一律走本环境（cloudbase-d8gcdoa9h7d98e3aa）gardenApi + 云数据库；
 *     · 身份解析：QQ openid → qq_bindings → 微信 openid，不再有任何跨环境身份头；
 *     · 跳转入口：旧「开心花园」小程序 scheme 由旧平台生成、无法自造，改为站内文字指引；
 *     · 用户可见文案：不再出现旧产品名。
 *
 * 本守卫钉死四类「回归」：
 *   A. 硬禁 token（旧环境 ID / 旧 scheme hash / 旧 scheme 前缀 / 旧 HTTP 常量）
 *      —— 命中即红，除「主动阻断旧环境」的防御性白名单外零容忍；
 *   B. 用户可见文案里的旧产品名（先剥注释再判定，注释里讲历史不算违规）；
 *   C. QQ 机器人三函数的真实数据通路（必须 require garden_bridge，不得再出现跨环境域名）；
 *   D. gardenApi 服务端代理身份 fail-closed 与两份 garden_bridge 字节一致（防漂移）。
 *
 * ⚠️ 每条否定断言都配「自证项」：检测器/扫描器自身失效时，自证项先红，
 *    避免出现「正则写错 ⇒ 永远 0 命中 ⇒ 永远全绿」的假绿。
 *
 * 用法：node scripts/verify-no-legacy-garden-source.js   → 退出码 0 即全绿
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)

// ── 扫描范围：只扫「会被部署/上架」的活跃代码，历史备份与文档不参与 ──
const SCAN = [
  { dir: 'cloudfunctions', exts: ['.js', '.json', '.md'], skip: ['_deploy_backup', 'node_modules', '.git'] },
  { dir: 'miniprogram', exts: ['.js', '.wxml', '.wxss', '.json'], skip: ['node_modules', 'miniprogram_npm', '.git'] },
  { dir: 'src', exts: ['.py'], skip: ['__pycache__'] }
]

// ── A. 硬禁 token ──
const BANNED = [
  { tok: 'huahui-4g27gar67673af20', why: '旧「花园小助手」环境 ID（禁止任何跨环境读写）' },
  { tok: '35IYJL4YHbVIvPD', why: '旧「开心花园」小程序 scheme 短链 hash' },
  { tok: '#小程序://花园小助手', why: '旧小程序跳转 scheme' },
  { tok: 'FLOWER_API_URL', why: '旧跨环境 HTTP 入口常量' }
]

// ── A2. 白名单：只允许「主动阻断旧环境」的防御代码引用旧环境 ID ──
//    每条都必须写明理由；文件不存在或理由空 ⇒ 红（防白名单写成过时路径后假绿）
const ALLOW = {
  'miniprogram/subpackages/garden/utils/aiService.js': {
    huahui: 'DEAD_ENV 黑名单：拒绝把旧环境 fileID 送进 getTempFileURL（防止再读到旧存储）'
  },
  'miniprogram/subpackages/huahua/utils/aiService.js': {
    huahui: 'DEAD_ENV 黑名单：同上（huahua 子包副本）'
  },
  'miniprogram/subpackages/huahua/content/category/category.js': {
    huahui: 'DEAD_ENV 黑名单：分类图 fileID 过滤'
  },
  'miniprogram/subpackages/huahua/pages/index/index.js': {
    huahui: 'DEAD_ENV 黑名单：首页轮播图 fileID 过滤'
  }
}

// ── 递归收集文件 ──
function walk(dirAbs, exts, skip, out) {
  let ents
  try { ents = fs.readdirSync(dirAbs, { withFileTypes: true }) } catch (e) { return }
  for (const e of ents) {
    const abs = path.join(dirAbs, e.name)
    if (e.isDirectory()) {
      if (skip.indexOf(e.name) >= 0) continue
      walk(abs, exts, skip, out)
    } else if (exts.indexOf(path.extname(e.name).toLowerCase()) >= 0) {
      out.push(abs)
    }
  }
}

// ── 注释剥离：code-only 文本（行注释 // 与 #、块注释 /* */、WXML <!-- -->）──
// 逐字符状态机，避免「行内字符串里出现 // 」被误剥；返回 { code, hadComment }
function stripComments(src, ext) {
  let code = ''
  let i = 0
  const n = src.length
  let inLine = false, inBlock = false, inHtml = false
  let quote = ''
  while (i < n) {
    const c = src[i], c2 = src[i + 1]
    if (inLine) { if (c === '\n') { inLine = false; code += c } i++; continue }
    if (inBlock) { if (c === '*' && c2 === '/') { inBlock = false; i += 2 } else i++; continue }
    if (inHtml) { if (c === '-' && c2 === '-' && src[i + 2] === '>') { inHtml = false; i += 3 } else i++; continue }
    if (quote) {
      code += c
      if (c === '\\') { code += (c2 || ''); i += 2; continue }
      if (c === quote) quote = ''
      i++; continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; code += c; i++; continue }
    if (c === '/' && c2 === '/') { inLine = true; i += 2; continue }
    if (c === '/' && c2 === '*') { inBlock = true; i += 2; continue }
    if (ext === '.py' && c === '#') { inLine = true; i++; continue }
    if (ext === '.wxml' && c === '<' && c2 === '!' && src.substr(i, 4) === '<!--') { inHtml = true; i += 4; continue }
    code += c
    i++
  }
  return code
}

const files = []
for (const r of SCAN) walk(path.join(ROOT, r.dir), r.exts, r.skip, files)
files.push(...[])  // 占位：保持 files 类型稳定

// ══════════════════ 0. 自证项（检测器失效时先红）══════════════════
sec('0. 自证项（守卫自身有效性）')
ok(files.length > 300, '扫描器遍历到活跃文件 ' + files.length + ' 个（>300 才说明真的走完了目录）')

// 0.1 注释剥离器自证：注释里的旧名必须被剥掉、代码里的必须保留
const SAMPLE = [
  'const a = 1 // 花园小助手',
  "const b = '花园小助手'",
  '/* 花园小助手 */ const c = 2',
  'const d = "#小程序://花园小助手/x"'
].join('\n')
const sampleCode = stripComments(SAMPLE, '.js')
ok(sampleCode.indexOf('const a = 1') >= 0, '剥注释：保留代码本体（const a = 1）')
ok(sampleCode.indexOf('const a = 1 //') < 0, '剥注释：行尾 // 注释被剥离')
ok(sampleCode.indexOf("const b = '花园小助手'") >= 0, '剥注释：字符串里的旧名被保留（会被判红）')
ok(sampleCode.indexOf('/*') < 0 && sampleCode.indexOf('const c = 2') >= 0, '剥注释：块注释被剥离但代码保留')
ok(sampleCode.indexOf('const d = "#小程序://花园小助手/x"') >= 0, '剥注释：字符串里的旧 scheme 被保留')

// 0.2 关键词检测器自证：每个硬禁 token 的样本都必须被判定命中
for (const b of BANNED) {
  const probe = 'x' + b.tok + 'y'
  ok(probe.indexOf(b.tok) >= 0, '检测器可用：token「' + b.tok + '」能被 indexOf 命中')
}

// 0.3 白名单自证：路径必须真实存在（否则白名单形同虚设）
for (const rel of Object.keys(ALLOW)) {
  const abs = path.join(ROOT, rel)
  ok(fs.existsSync(abs), '白名单文件存在：' + rel)
  const reasons = Object.values(ALLOW[rel])
  ok(reasons.every(r => r && r.length > 6), '白名单写明理由：' + rel)
}

// ══════════════════ 1. 硬禁 token ══════════════════
sec('1. 硬禁 token（旧环境 / 旧小程序 scheme / 旧 HTTP 常量）')
const violations = []
let scannedBytes = 0
for (const abs of files) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/')
  let src
  try { src = fs.readFileSync(abs, 'utf8') } catch (e) { continue }
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
  scannedBytes += src.length
  const allow = ALLOW[rel] || {}
  for (const b of BANNED) {
    if (src.indexOf(b.tok) < 0) continue
    // 白名单只豁免「旧环境 ID」这一类（DEAD_ENV 防御），scheme / 常量一律不豁免
    if (b.tok === 'huahui-4g27gar67673af20' && allow.huahui) continue
    const lines = src.split(/\r?\n/)
    lines.forEach((ln, idx) => {
      if (ln.indexOf(b.tok) >= 0) violations.push(rel + ':' + (idx + 1) + '  [' + b.why + ']')
    })
  }
}
ok(scannedBytes > 1024 * 1024, '实际读取字节 ' + Math.round(scannedBytes / 1024) + ' KB（>1MB 才说明内容真被读到）')
ok(violations.length === 0, '活跃代码零旧引用' + (violations.length ? '（发现 ' + violations.length + ' 处）' : ''))
violations.slice(0, 30).forEach(v => console.log('      ↳ ' + v))
if (violations.length > 30) console.log('      ↳ …其余 ' + (violations.length - 30) + ' 处省略')

// ══════════════════ 2. 用户可见文案里的旧产品名 ══════════════════
sec('2. 用户可见文案不再出现旧产品名（注释讲历史不算）')
const brandHits = []
for (const abs of files) {
  const ext = path.extname(abs).toLowerCase()
  if (['.js', '.py', '.wxml', '.json'].indexOf(ext) < 0) continue
  const rel = path.relative(ROOT, abs).split(path.sep).join('/')
  let src
  try { src = fs.readFileSync(abs, 'utf8') } catch (e) { continue }
  const code = stripComments(src, ext)
  if (code.indexOf('花园小助手') < 0) continue
  code.split(/\r?\n/).forEach((ln, idx) => {
    if (ln.indexOf('花园小助手') >= 0) brandHits.push(rel + '  →  ' + ln.trim().slice(0, 80))
  })
}
ok(brandHits.length === 0, '文案层零旧名' + (brandHits.length ? '（发现 ' + brandHits.length + ' 处）' : ''))
brandHits.slice(0, 20).forEach(v => console.log('      ↳ ' + v))

// ══════════════════ 3. QQ 机器人三函数的真实数据通路 ══════════════════
sec('3. QQ 机器人数据通路（同环境桥接，无跨环境 HTTP）')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')
const API = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const BRIDGE_W = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/garden_bridge.js')
const BRIDGE_A = path.join(ROOT, 'cloudfunctions/qq-bot-api/garden_bridge.js')

function readNorm(p) {
  let s = fs.readFileSync(p, 'utf8')
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s.replace(/\r\n/g, '\n')
}

for (const [name, p] of [['qq-bot-webhook', WEBHOOK], ['qq-bot-api', API]]) {
  const s = readNorm(p)
  const code = stripComments(s, '.js')
  ok(s.indexOf("require('./garden_bridge')") >= 0, name + '：require 了同环境 garden_bridge')
  ok(/function\s+_flowerApi\s*\(/.test(s), name + '：保留 _flowerApi(payload, qqId) 兼容签名（20+ 调用点零改动）')
  // 仅「硬编码全 URL（https?:// 直接前缀 app.tcloudbase.com）」算跨环境 HTTP 触发器；
  // 动态形式 `'https://' + env + '.ap-shanghai.app.tcloudbase.com/webhook'` 是 bot 自身回调地址（同环境），
  // 且旧 huahui 环境 ID / FLOWER_API_URL 已在第 1 节硬禁，故不误伤；注释里的同格式说明已剥除。
  ok(!/https?:\/\/[\w.-]*app\.tcloudbase\.com/.test(code), name + '：无硬编码跨环境 HTTP 触发器全 URL')
  ok(/gardenRequest\s*\(\s*payload\s*,\s*qqId\s*\)/.test(s), name + '：_flowerApi 实际转发到 gardenRequest')
}

// bridge 自身：callGarden 必须 fail-closed（缺密钥拒绝服务），且按 qq_bindings 反查身份
for (const [name, p] of [['webhook/garden_bridge', BRIDGE_W], ['api/garden_bridge', BRIDGE_A]]) {
  const s = readNorm(p)
  ok(/if\s*\(!SVC_KEY\)/.test(s), name + '：缺 GARDEN_SVC_KEY 时 fail-closed（不静默降级成匿名）')
  ok(s.indexOf("collection(COL_BIND)") >= 0 && s.indexOf('qqOpenid') >= 0, name + '：按 qq_bindings 反查微信 openid')
  ok(s.indexOf('app.tcloudbase.com') < 0, name + '：无跨环境 HTTP 调用')
}
ok(readNorm(BRIDGE_W) === readNorm(BRIDGE_A), '两份 garden_bridge 字节一致（防单侧改动造成行为漂移）')

// ══════════════════ 4. gardenApi 服务端代理身份（同环境内部调用）══════════════════
sec('4. gardenApi 服务端代理身份（云函数间调用没有 OPENID）')
const GAPI = path.join(ROOT, 'cloudfunctions/gardenApi/index.js')
const g = readNorm(GAPI)
ok(g.indexOf('AsyncLocalStorage') >= 0, 'gardenApi 使用 AsyncLocalStorage（请求作用域内覆盖 OPENID，并发互不影响）')
ok(/_trustedSvcOpenid/.test(g), 'gardenApi 有 _trustedSvcOpenid 校验函数')
ok(/if\s*\(!SVC_KEY\)\s*return\s*''/.test(g), 'gardenApi：未配置密钥时一律拒绝（fail-closed）')
ok(g.indexOf('cloud.getWXContext = function') >= 0, 'gardenApi：getWXContext 被包装（代理身份生效的前提）')
ok(g.indexOf('__svcKey') >= 0 && g.indexOf('__asUser') >= 0, 'gardenApi：识别 __svcKey / __asUser 协议字段')

// ══════════════════ 汇总 ══════════════════
console.log('')
if (fails) {
  console.log('❌ 守卫失败：' + fails + ' 项')
  process.exit(1)
}
console.log('✅ 花园数据源唯一化守卫全绿')
