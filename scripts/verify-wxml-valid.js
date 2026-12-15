/**
 * verify-wxml-valid.js — WXML 合法性守卫（致命写法 + 非法标签）
 *
 * 由来（2026-10-16）：给管理页加「🌸花卉」Tab 时，把一段说明注释写进了 <view> 的**属性区**
 *   （`bindtap="switchTab" data-tab="{{item}}"` 与 `>` 之间）。WXML 不允许标签属性区内出现
 *   注释 ⇒ 整个开始标签解析失败 ⇒ admin 页编译不出来 ⇒ 用户看到的表现是
 *   「设置页点『进入后台管理』进不去 / 没反应」，而权限校验（admin/check）一切正常，
 *   极难从「进不去」这三个字反推到「一行注释的位置」。
 *   同批还发现三处 HTML 伪标签（<strong>/<b>/<br/>）——WXML 会把它当**未声明的自定义组件**，
 *   控制台报 `Component is not found in path "wx://not-found"`，且加粗/换行/进度条填充全失效。
 *
 * 本守卫锁三类问题：
 *   A. 自证项：检测器必须能对「内联构造的坏样例」判红（检测器坏了先自己红，而不是静默恒绿）
 *   B. 标签内注释：`<xxx ... <!-- ... --> >`（标签未闭合就出现注释）—— 致命，必然编译失败
 *   C. 未声明标签：wxml 里的标签名必须 ∈ 内置组件 ∪ 本页 .json 的 usingComponents
 *      ∪ WXML 语法标签（template/import/include/wxs/block/slot）；HTML 伪标签单独报错
 *   D. 对 wx.* 跳转 API 用 .then/.catch：app.js 的导航守卫给每次跳转注入了 success/fail，
 *      原生 API 因此返回 undefined，`.catch()` 必抛 TypeError（已发生 1 次：settings.goAdminDirect）
 *
 * 用法：node scripts/verify-wxml-valid.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let fails = 0
let passes = 0
function ok(cond, msg) {
  if (cond) { passes++; console.log('  ✅ ' + msg) }
  else { fails++; console.log('  ❌ ' + msg) }
}

// ── 内置组件（微信官方）──
const BUILTIN = new Set([
  'view', 'scroll-view', 'swiper', 'swiper-item', 'movable-area', 'movable-view', 'cover-view',
  'cover-image', 'icon', 'text', 'rich-text', 'progress', 'button', 'checkbox', 'checkbox-group',
  'form', 'input', 'label', 'picker', 'picker-view', 'picker-view-column', 'radio', 'radio-group',
  'slider', 'switch', 'textarea', 'navigator', 'functional-page-navigator', 'audio', 'image',
  'video', 'camera', 'live-player', 'live-pusher', 'map', 'canvas', 'open-data', 'web-view', 'ad',
  'ad-custom', 'official-account', 'open-container', 'page-container', 'share-element', 'editor',
  'match-media', 'page-meta', 'navigation-bar', 'root-portal', 'keyboard-accessory',
  'voip-room', 'channel-live', 'channel-video', 'grid-view', 'list-view', 'snapshot', 'double-tap-gesture-handler',
  // 自定义组件的占位写法（WeChat 允许 <component-name />）
  'block'
])

// ── WXML 语法标签（非组件）──
const SYNTAX = new Set(['template', 'import', 'include', 'wxs', 'slot', 'block'])

// ── HTML 伪标签：WXML 里必然被当成「未声明的自定义组件」，单独给出友好提示 ──
const HTML_LOOKALIKE = new Set([
  'b', 'i', 'u', 's', 'em', 'strong', 'span', 'div', 'p', 'a', 'img', 'br', 'hr', 'ul', 'ol', 'li',
  'table', 'tr', 'td', 'th', 'tbody', 'thead', 'tfoot', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'small', 'sub', 'sup', 'code', 'pre', 'font', 'center', 'section', 'header', 'footer', 'main',
  'aside', 'nav', 'article', 'figure', 'figcaption', 'mark', 'time', 'abbr', 'cite', 'q', 'dl', 'dt',
  'dd', 'iframe', 'script', 'style', 'svg', 'path', 'g', 'rect', 'circle', 'line', 'polyline', 'polygon', 'meta', 'link'
])

/* ══════════════════════════════════════════════════════════
 *  检测器 1：标签内注释
 *  在「某个开始标签尚未遇到 '>' 之前」出现 '<!--' ⇒ 违规
 * ══════════════════════════════════════════════════════════ */
function findCommentInsideTag(src) {
  const hits = []
  let i = 0
  const n = src.length
  while (i < n) {
    if (src[i] === '<' && i + 1 < n && /[a-zA-Z]/.test(src[i + 1])) {
      let j = i + 1
      while (j < n && src[j] !== '>') {
        if (src.startsWith('<!--', j)) {
          hits.push({ index: j, line: src.slice(0, j).split('\n').length })
          break
        }
        j++
      }
      i = j + 1
    } else i++
  }
  return hits
}

/* ══════════════════════════════════════════════════════════
 *  注释剥离（WXML 合法注释可含任意文字，包括 `<b>`/`<br>` 这种
 *  会被正则误判为标签的字面量）
 *  返回 { text, origMap }：origMap[i] = 剥离后第 i 个字符在原串中的下标，
 *  用于把「清洗串」里的命中位置映射回原串算行号。
 * ══════════════════════════════════════════════════════════ */
function stripWxmlComments(src) {
  const out = []
  const origMap = []
  let i = 0
  const n = src.length
  while (i < n) {
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i)
      i = end < 0 ? n : end + 3
    } else {
      out.push(src[i]); origMap.push(i); i++
    }
  }
  return { text: out.join(''), origMap }
}

/* ══════════════════════════════════════════════════════════
 *  检测器 2：标签名收集（先剥离注释，避免注释里的字面标签误判）
 * ══════════════════════════════════════════════════════════ */
function collectTags(src) {
  const tags = new Map()
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)/g
  let m
  while ((m = re.exec(src))) tags.set(m[1], m.index)
  return tags
}

/* ══════════════════════════════════════════════════════════
 *  检测器 3：对 wx.* 跳转 API 使用 .then/.catch
 * ══════════════════════════════════════════════════════════ */
function findPromiseOnNav(src) {
  const hits = []
  const re = /wx\.(navigateTo|redirectTo|reLaunch|switchTab)\s*\(/g
  let m
  while ((m = re.exec(src))) {
    let i = re.lastIndex - 1
    let depth = 0
    for (; i < src.length; i++) {
      const c = src[i]
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) { i++; break } }
    }
    const rest = src.slice(i, i + 40)
    const mm = rest.match(/^\s*\.\s*(then|catch|finally)\s*\(/)
    if (mm) hits.push({ api: m[1], method: mm[1], line: src.slice(0, m.index).split('\n').length })
  }
  return hits
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '_deploy_backup') continue
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (/\.(wxml|js)$/.test(name)) out.push(full)
  }
  return out
}

/* ══════════════════════════════════════════════════════════
 *  A. 自证项（检测器坏了必须先红）
 * ══════════════════════════════════════════════════════════ */
console.log('════ A. 自证项：检测器必须能判红坏样例 ════')
const BAD_SAMPLE = '<view\n  class="a"\n<!-- 注释写在属性区 -->\n>ok</view>'
const GOOD_SAMPLE = '<!-- 注释在标签外 -->\n<view class="a">ok</view>'
const TAG_SAMPLE = '<view class="a"><b style="width:1%">x</b><text>y</text></view>'
ok(findCommentInsideTag(BAD_SAMPLE).length === 1, '坏样例（标签内注释）能被检测出来')
ok(findCommentInsideTag(GOOD_SAMPLE).length === 0, '好样例（注释在标签外）不被误判')
const sampleTags = collectTags(TAG_SAMPLE)
ok(sampleTags.has('b') && sampleTags.has('text') && sampleTags.has('view'),
  '标签收集器能取到样例中的 view/text/b（提取数>0）')
ok(HTML_LOOKALIKE.has('b') && !BUILTIN.has('b'), 'HTML 伪标签表把 b 判为非法标签')
const navBad = 'wx.navigateTo({ url: "/x" }).catch(() => {})'
const navGood = 'wx.navigateTo({ url: "/x", fail: () => {} })'
ok(findPromiseOnNav(navBad).length === 1, '坏样例（navigateTo 后接 .catch）能被检测出来')
ok(findPromiseOnNav(navGood).length === 0, '好样例（navigateTo 用 fail 回调）不被误判')
// 注释里的字面 <b>/<br> 必须被忽略（否则会把说明注释误判成非法标签）
const COMMENT_SAMPLE = '<!-- 不能用 <b>/<br>：WXML 会当成未声明的组件 -->\n<view class="a"><text>x</text></view>'
const { text: csClean } = stripWxmlComments(COMMENT_SAMPLE)
ok(!collectTags(csClean).has('b') && !collectTags(csClean).has('br'),
  '注释内的字面 <b>/<br> 不被当成标签（自证：剥离注释后再收集）')

const files = walk(MP, [])
const wxmlFiles = files.filter(f => f.endsWith('.wxml'))
const jsFiles = files.filter(f => f.endsWith('.js'))
ok(wxmlFiles.length > 0 && jsFiles.length > 0,
  '扫描到文件数 > 0（wxml=' + wxmlFiles.length + ', js=' + jsFiles.length + '）')

/* ══════════════════════════════════════════════════════════
 *  B. 标签内注释（致命）
 * ══════════════════════════════════════════════════════════ */
console.log('\n════ B. 标签内注释（WXML 编译失败的直接原因）════')
const commentHits = []
wxmlFiles.forEach(f => {
  const src = fs.readFileSync(f, 'utf8')
  findCommentInsideTag(src).forEach(h => commentHits.push({ f: path.relative(MP, f), line: h.line }))
})
commentHits.forEach(h => console.log('     ↳ ' + h.f + ':' + h.line))
ok(commentHits.length === 0,
  '全仓 wxml 无「标签属性区内的注释」（发现 ' + commentHits.length + ' 处；正确写法：注释放在 <view> 标签之外）')

/* ══════════════════════════════════════════════════════════
 *  C. 未声明标签
 * ══════════════════════════════════════════════════════════ */
console.log('\n════ C. 未声明标签 / HTML 伪标签 ════')
const tagIssues = []
let tagsChecked = 0
wxmlFiles.forEach(f => {
  const src = fs.readFileSync(f, 'utf8')
  const jsonPath = f.replace(/\.wxml$/, '.json')
  let declared = []
  if (fs.existsSync(jsonPath)) {
    try { declared = Object.keys(JSON.parse(fs.readFileSync(jsonPath, 'utf8')).usingComponents || {}) } catch (e) { declared = [] }
  }
  // 先剥离 <!-- --> 注释，再收集标签，避免注释里的字面 <b>/<br> 被误判为非法标签
  const { text: cleanSrc, origMap } = stripWxmlComments(src)
  const tags = collectTags(cleanSrc)
  tags.forEach((idx, tag) => {
    tagsChecked++
    if (BUILTIN.has(tag) || SYNTAX.has(tag) || declared.indexOf(tag) >= 0) return
    const origIdx = idx < origMap.length ? origMap[idx] : idx   // 命中位置映射回原串算行号
    const line = src.slice(0, origIdx).split('\n').length
    let why = HTML_LOOKALIKE.has(tag)
      ? 'HTML 伪标签 ⇒ WXML 当成「未声明的自定义组件」'
      : '未在 ' + path.basename(jsonPath) + ' 的 usingComponents 中声明'
    tagIssues.push({ f: path.relative(MP, f), line, tag, why })
  })
})
ok(tagsChecked > 0, '收集到待检查标签数 > 0（' + tagsChecked + ' 个）')
tagIssues.forEach(t => console.log('     ↳ ' + t.f + ':' + t.line + '  <' + t.tag + '>  ' + t.why))
ok(tagIssues.length === 0, '全仓 wxml 标签均为内置组件或已声明组件（异常 ' + tagIssues.length + ' 处）')

/* ══════════════════════════════════════════════════════════
 *  D. wx.* 跳转 API 不得用 .then/.catch
 * ══════════════════════════════════════════════════════════ */
console.log('\n════ D. wx.* 跳转不得用 .then/.catch（守卫已注入 success/fail）════')
const navHits = []
jsFiles.forEach(f => {
  const src = fs.readFileSync(f, 'utf8')
  findPromiseOnNav(src).forEach(h => navHits.push({ f: path.relative(MP, f), line: h.line, api: h.api, method: h.method }))
})
navHits.forEach(h => console.log('     ↳ ' + h.f + ':' + h.line + '  wx.' + h.api + '(...).' + h.method + '()'))
ok(navHits.length === 0,
  '无 wx.navigateTo/redirectTo/reLaunch/switchTab 上的 .then/.catch（发现 ' + navHits.length + ' 处；请用 fail/success 回调）')

/* ── 汇总 ── */
console.log('\n' + (fails === 0
  ? '✅ verify-wxml-valid：全部通过（' + passes + ' 项）'
  : '❌ verify-wxml-valid：' + fails + ' 项失败 / ' + passes + ' 项通过'))
process.exit(fails === 0 ? 0 : 1)
