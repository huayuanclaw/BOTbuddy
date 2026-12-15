#!/usr/bin/env node
/* 链接解析页「磁贴按钮」风格守卫
 *
 * 背景：用户要求把本页按钮（解析/添加/发送到群/保存配置）从实心渐变胶囊
 *      改成与 group 页顶部宫格（.tab-cell）同源的「深色玻璃 + 细描边」磁贴风格。
 *
 * 🚨 本守卫锁的是**跨页口径**（本项目铁律：同一视觉不得两处实现）：
 *   ① 材质（底色/描边/圆角/按压/强调色）只在 app.wxss 的 .tile-btn 族里定义一次，
 *      页面 wxss **只准写尺寸**（height/line-height/font-size/width）——
 *      一旦有人在页面里重新写 background/border-radius，就是两处实现、必然漂移；
 *   ② .tile-btn 的强调色必须与 .tab-cell.is-active 同源（全站一种主色）；
 *   ③ 按钮内 .mi 图标只能靠 transform:scale 缩小（app.wxss 明文铁律：
 *      图标坐标系基准 44rpx，内部件写死 rpx 坐标，改 width/height 会错位）；
 *   ④ 每个按钮都必须挂上 .tile-btn 类 + 真图标 + 对应 handler。
 *
 * 改样式后请连跑本守卫 + 变异测试（bash 驱动，见 .workbuddy 日志）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const APPWXSS = read('miniprogram/app.wxss')
const WXSS = read('miniprogram/pages/admin/linkparser/index/index.wxss')
const WXML = read('miniprogram/pages/admin/linkparser/index/index.wxml')

let pass = 0
const fails = []
function ok(name, cond, why) {
  if (cond) { pass++; console.log('  ✅ ' + name) } else {
    fails.push(name); console.log('  ❌ ' + name + (why ? '\n       ↳ ' + why : ''))
  }
}
const section = (t) => console.log('\n── ' + t)

// 取出某个类块的内容（花括号配平 + 跳过嵌套 @media/@keyframes）
function blockOf(css, selector) {
  const i = css.indexOf(selector + ' {')
  if (i < 0) return ''
  let d = 0, started = false
  for (let k = css.indexOf('{', i); k < css.length; k++) {
    if (css[k] === '{') { d++; started = true }
    else if (css[k] === '}') { d--; if (started && d === 0) return css.slice(i, k + 1) }
  }
  return ''
}
// 页面 wxss 里 .btn-xxx { } 规则体（只取第一段，够用了）
const pageBtnBlock = (cls) => blockOf(WXSS, '.' + cls)

console.log('===============================================')
console.log('链接解析 · 磁贴按钮风格守卫')
console.log('===============================================')

// ───────── A. 材质单一真源：.tile-btn 必须定义在 app.wxss ─────────
section('A. 材质单一真源（app.wxss .tile-btn 族）')
ok('A1 .tile-btn 定义在 app.wxss（全局单一真源，不在页面里另写一份）',
  blockOf(APPWXSS, '.tile-btn').length > 0)
const tile = blockOf(APPWXSS, '.tile-btn')
ok('A2 深色玻璃底 rgba(30, 41, 59, 0.86)（与 .tab-cell 同源）',
  /background:\s*rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(tile))
ok('A3 极细描边 1rpx rgba(100, 130, 170, 0.18)',
  /border:\s*1rpx solid rgba\(100,\s*130,\s*170,\s*0\.18\)/.test(tile))
ok('A4 圆角 14rpx（与 .tab-cell 同款）', /border-radius:\s*14rpx/.test(tile))
ok('A5 按压反馈 scale(0.97)（与 .tab-cell:active 同款）',
  /:active[\s\S]{0,120}scale\(0\.97\)/.test(blockOf(APPWXSS, '.tile-btn:active')))
ok('A6 button 自带细边框已清（::after border:none）',
  /\.tile-btn::after\s*\{\s*border:\s*none;/.test(APPWXSS))

// ───────── B. 跨页口径：强调色必须与 .tab-cell.is-active 同源 ─────────
section('B. 跨页口径（强调色与 .tab-cell.is-active 同源）')
const tabActive = blockOf(APPWXSS, '.tab-cell.is-active')
const accent = blockOf(APPWXSS, '.tile-btn-accent')
ok('B1 .tile-btn-accent 与 .tab-cell.is-active 用同一个强调色 rgba(56, 189, 248, …)',
  /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(accent) && /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(tabActive),
  '两处主色不一致 ⇒ 全站出现两种"主色"按钮/宫格')
ok('B2 描边强调色也同源 rgba(56, 189, 248, 0.55)',
  /rgba\(56,\s*189,\s*248,\s*0\.55\)/.test(accent) && /rgba\(56,\s*189,\s*248,\s*0\.55\)/.test(tabActive))
ok('B3 危险按钮用「红描边 + 淡红底」而非实心红块（深底上实心块过于刺眼）',
  /rgba\(244,\s*63,\s*94,\s*0\.10\)/.test(blockOf(APPWXSS, '.tile-btn-danger')) &&
  !/linear-gradient/.test(blockOf(APPWXSS, '.tile-btn-danger')))
ok('B4 禁用态有明确反馈（opacity + 禁点）',
  /\.tile-btn\[disabled\][\s\S]{0,140}opacity:\s*0\.55/.test(APPWXSS) &&
  /\.tile-btn\[disabled\][\s\S]{0,200}pointer-events:\s*none/.test(APPWXSS))

// ───────── C. 页面只写尺寸，不覆写材质（防"两处实现"） ─────────
section('C. 页面只写尺寸（不覆写材质）')
// 🚨 本组断言的是**最终不变量**，不是"材质该写在哪"。
//
// 踩坑背景：上一版守卫写的是「页面不许覆写材质，材质只由 app.wxss .tile-btn 给」，
//   但本页两个按钮是**原生 <button>** 且类名被两处外部样式命中：
//     · styles/group-features.wxss:45  .btn-save = 青蓝渐变 #38bdf8→#2563eb
//     · app.wxss:175 / 194            .btn-save / .btn-test = 青蓝渐变 #38bdf8→#2563eb
//   页面若"只写尺寸、删掉背景"，材质就被外部样式打回紫/蓝紫（真机截图证实）。
//   ⇒ 真正要锁的是：**页面必须显式钉死材质，且钉的是青蓝主色**。
const SHARED = read('miniprogram/styles/group-features.wxss')
// 这些按钮的类名被外部样式命中 ⇒ 页面**必须**自己声明材质顶掉它
const EXTERNALLY_HIT = ['btn-save', 'btn-test']

// 材质合规判定：青蓝主色系（磁贴口径）
function materialOk(blk) {
  return /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(blk) || /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blk)
}
// 材质污染判定：出现紫 / 蓝紫渐变 ⇒ 被打回了
function polluted(blk) {
  return /#8b5cf6|#6d28d9|#4f46e5|#2563eb|#a78bfa|#c4b5fd/.test(blk)
}

const BTNS = [
  { cls: 'btn-test', label: '解析' },
  { cls: 'btn-add', label: '添加' },
  { cls: 'btn-send-preview', label: '发送到群' },
  { cls: 'btn-save', label: '保存配置' }
]
for (const b of BTNS) {
  const blk = pageBtnBlock(b.cls)
  ok('C-' + b.cls + ' 页面块存在', blk.length > 0)
  ok('C-' + b.cls + ' 🚨 材质未被外部样式打回紫/蓝紫', !polluted(blk),
    '出现 #8b5cf6/#6d28d9/#4f46e5/#2563eb 等 ⇒ 该按钮正显示为紫/蓝紫，与磁贴风格脱钩')
  // 尺寸必须保留（守卫 E5 的契约 + 视觉对齐）
  ok('C-' + b.cls + ' 尺寸 height/line-height 保留',
    /height:\s*\d+rpx;/.test(blk) && /line-height:\s*\d+rpx;/.test(blk),
    '显式 height/line-height 缺失 ⇒ 带 loading 时文字被压扁')
}
// 🚨 被外部样式命中的按钮：页面必须**显式**声明材质（不能指望 .tile-btn 透出来）
for (const cls of EXTERNALLY_HIT) {
  const blk = pageBtnBlock(cls)
  ok('C-' + cls + ' 显式钉死材质（类名被 group-features/app.wxss 命中，不钉死就会被打回）',
    materialOk(blk),
    '该类名在 group-features.wxss / app.wxss 里有材质；页面不显式覆盖 ⇒ 紫/蓝紫重现')
}
// 未被外部命中的按钮：材质由 .tile-btn 给，页面只写尺寸（保持材质单一真源）
for (const cls of ['btn-send-preview', 'btn-add']) {
  const blk = pageBtnBlock(cls)
  const matProps = ['background', 'background-image', 'border-radius', 'box-shadow', 'border-color']
  const leaked = matProps.filter((p) => new RegExp('(^|[;{\\s])' + p + '\\s*:', 'm').test(blk))
  ok('C-' + cls + ' 材质交给 .tile-btn（页面不另写，避免两处实现）',
    leaked.length === 0,
    '泄漏: ' + leaked.join(',') + ' —— 该类未被外部样式命中，材质应只由 app.wxss .tile-btn 提供')
}
// 尺寸契约（原 E5 保留）
ok('C-尺寸 btn-send-preview 保留 height/line-height: 80rpx',
  /height:\s*80rpx;/.test(pageBtnBlock('btn-send-preview')) &&
  /line-height:\s*80rpx;/.test(pageBtnBlock('btn-send-preview')))
ok('C-尺寸 btn-add / btn-test 保留 height/line-height: 72rpx（与 input 同高）',
  /height:\s*72rpx;/.test(pageBtnBlock('btn-add')) && /line-height:\s*72rpx;/.test(pageBtnBlock('btn-add')) &&
  /height:\s*72rpx;/.test(pageBtnBlock('btn-test')) && /line-height:\s*72rpx;/.test(pageBtnBlock('btn-test')))
// 🚨 左右对齐契约（用户截图反馈）：`.btn-save` 是本页**唯一不在 .card 内**的整行元素
//    （直接挂 .container 下，而 .container 无 padding）⇒ 若 margin 写 0，
//    它会比卡内「发送到群/频道」**宽 40rpx**、左右边界对不齐。
//    卡内按钮的缩进 = .card 的 margin + padding。
//    锁的是"两者之和"这个不变量，而不是某个具体数字（.card 改了这里要跟着改）。
// 🚨🚨 取值**必须在 .card 规则块内**取：早先对整个 app.wxss 搜 `margin: 16rpx`，
//    而 `.tab-grid` 等别的类也有这个值 ⇒ .card 改了也搜得到 ⇒ 断言恒绿（M6 变异实测）。
const cardBlock = blockOf(APPWXSS, '.card')
const mCardMargin = /margin:\s*(\d+)rpx;/.exec(cardBlock)
const mCardPadding = /padding:\s*(\d+)rpx;/.exec(cardBlock)
const cardMargin = mCardMargin ? Number(mCardMargin[1]) : null
const cardPadding = mCardPadding ? Number(mCardPadding[1]) : null
ok('C-对齐 前置：能从 .card 块内取到 margin / padding（提取器自身有效）',
  cardMargin !== null && cardPadding !== null,
  '.card 块提取失败 ⇒ 后续对齐断言会变成恒绿假绿（M6 变异就是这么漏的）')
ok('C-尺寸 btn-save 保留 height 84rpx（主入口高度）',
  /height:\s*84rpx;/.test(pageBtnBlock('btn-save')))
ok('C-对齐 🚨 btn-save 左右 margin = .card 的 margin + padding 之和',
  cardMargin !== null && cardPadding !== null &&
  new RegExp('margin:\\s*8rpx\\s+' + (cardMargin + cardPadding) + 'rpx\\s+20rpx;').test(pageBtnBlock('btn-save')),
  `左右 margin 必须是 ${cardMargin}+${cardPadding}=${cardMargin + cardPadding}rpx 才对齐；` +
  '写成 0 或只给 .card 的 margin 都会比卡内按钮宽、与截图不符')
ok('C-对齐 🚨 btn-save 不用 width:100%（会顶到容器边、忽略 margin）',
  !/width:\s*100%;/.test(pageBtnBlock('btn-save')))
ok('C-危险色只由 tile-btn-danger 材质给，页面仅覆盖文字色',
  /color:\s*#fb7185;/.test(pageBtnBlock('btn-add-danger')) &&
  !/background/.test(pageBtnBlock('btn-add-danger')))
// 记录外部命中事实（防止后人误以为 .tile-btn 能覆盖它）
// 🚨 这里必须匹配**真正携带材质的那条规则**（逗号列表里的裸 `.btn-save`），
//    不能用宽松的 /\.btn-save/ —— app.wxss 里还有 `.btn-save:last-child` /
//    `::after` / `:active` 等变体，只删主体规则时宽松匹配仍会命中 ⇒ 守卫假绿
//    （M8 变异实测：主体已删，守卫却全绿）。
function carriesMaterial(css, cls) {
  // 抓「选择器里含该类、且块内有 background」的规则
  const re = new RegExp('(^|[\\n};])[^{}\\n]*\\b' + cls + '\\b[^{}\\n]*\\{[^{}]*background[^{}]*\\}', 'm')
  return re.test(css)
}
// 外部材质是不是**污染源**（紫 / 蓝紫）—— 这才是页面必须显式钉死材质的理由。
// 若哪天有人把外部材质改成青蓝（等于替所有页统一了主色），页面就不必再钉，
// EXTERNALLY_HIT 相应可放开 —— 所以这里断言的是"污染"，不是"存在"。
//
// 🚨 判定必须**按色相**而不是枚举具体色值：早先只列 #8b5cf6/#6d28d9/#4f46e5/#2563eb，
//    变异把共享表换成 #a855f7（同样是紫）竟被放行 ⇒ 守卫有真盲区。
//    现改为：把 #rrggbb 解析成 HSL，hue 落在紫区间 (250°~320°) 即判污染。
function isPurpleHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim())
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const d = max - min
  if (d < 0.12) return false            // 近灰：无彩色相
  let h
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h = Math.round(h * 60)
  if (h < 0) h += 360
  // 紫/蓝紫区间：indigo 起点约 221°（#2563eb 实测 221°），到品红偏紫 330°
  //   🚨 区间下限必须覆盖 indigo —— 早先设 250° 时 #2563eb(221°) 被漏判，
  //   而它正是 app.wxss 给 .btn-test/.btn-save 的兜底渐变色。
  return h >= 215 && h <= 330
}
function hasPurpleIn(css) {
  const hexes = (css.match(/#[0-9a-f]{3,8}\b/gi) || [])
  return hexes.some(isPurpleHex)
}
ok('C 外部样式确实是「紫/蓝紫」污染源（页面必须自己钉材质）',
  hasPurpleIn(blockOf(SHARED, '.btn-save')) ||
  hasPurpleIn((APPWXSS.match(/[^{}]*\.btn-save[^{}]*\{[^{}]*background[^{}]*\}/g) || []).join('')),
  '外部材质已不是紫/蓝紫 ⇒ 前提变化，EXTERNALLY_HIT 断言需重新评估')
ok('C app.wxss 对 btn-test 也派了蓝紫兜底',
  hasPurpleIn((APPWXSS.match(/[^{}]*\.btn-test[^{}]*\{[^{}]*background[^{}]*\}/g) || []).join('')))
// 🚨 污染检测自身的反向自证：换一种紫（#a855f7）也必须判为紫
ok('C 🚨 紫污染检测按色相而非枚举（#a855f7 / #7c3aed / #2563eb 均判紫）',
  isPurpleHex('#a855f7') && isPurpleHex('#7c3aed') && isPurpleHex('#2563eb'))
ok('C 🚨 紫污染检测不误伤青蓝主色（#38bdf8 / rgba 里的青 都不判紫）',
  !isPurpleHex('#38bdf8') && !isPurpleHex('#7dd3fc') && !isPurpleHex('#22c55e') && !isPurpleHex('#f43f5e'),
  '青蓝/绿/红被判紫 ⇒ 守卫会逼着人把正确主色也改掉')
// 反向自证：carriesMaterial 必须能分辨"主体在 / 主体被删"
ok('C 🚨 前提自证本身有效（对 app.wxss 移除 btn-save 材质主体应判定为 false）',
  !carriesMaterial(APPWXSS.replace(
    '.add-btn, .btn-confirm, .btn-save, .btn-create, .btn-add-task, .btn-test {\n  background: linear-gradient(135deg, #38bdf8 0%, #2563eb 100%);', ''),
    'btn-save'),
  'carriesMaterial 失效（连删掉材质主体都判 true）⇒ 本守卫会一直假绿')

// ───────── D. wxml：每个按钮都套上磁贴类 + 真图标 + 对应 handler ─────────
section('D. wxml 接线（磁贴类 + 线性图标 + handler）')
// 🚨 按 class 匹配按钮标签（不是全文找类名，避免注释/其它元素误判）
// 🚨 三个坑（都是本项目踩过的）：
//   ① 必须用 new RegExp 拼 cls —— 正则**字面量**与字符串相加得到的是字符串，不是 RegExp；
//   ② 类名要按「完整 token」匹配 —— 否则 btn-add 会命中 btn-add-danger；
//   ③ 不能写成 [^"]*\s*btn-test —— [^"]* 贪婪会把整串类名吃完，token 锚点无处可落，
//      结果恒不匹配（假红）。故先取出 class 属性，再按空白切 token 精确比对。
//   ③ 要按 class 属性值切 token —— 直接对整个标签串切会把属性名也算进去，
//      也解释不了 btn-add / btn-add-danger 共存（类名不同、按钮不同）。
const classTokens = (tag) => {
  const cm = /class\s*=\s*"([^"]*)"/.exec(tag)
  return cm ? cm[1].trim().split(/\s+/) : []
}
function tagsWithClass(cls) {
  const out = []
  const tagRe = /<button\b[^>]*>/g
  let m
  while ((m = tagRe.exec(WXML))) {
    if (classTokens(m[0]).indexOf(cls) >= 0) out.push(m[0])
  }
  return out
}
//   ③ class 名里本身可能含另一个类名（btn-add 与 btn-add-danger 是两个 token），
//      所以断言要覆盖**全部**命中标签，不能只取最后一个。
const btnTags = (cls) => tagsWithClass(cls)
const btnTag = (cls) => {
  const all = tagsWithClass(cls)
  return all.length ? all[all.length - 1] : ''
}
const BTN_UI = [
  { cls: 'btn-test', handlers: ['testParse'], icon: 'mi-search' },
  // 🚨 btn-add 是**两个**按钮的公共类（白名单添加 / 黑名单添加），handler 不同 ⇒
  //    只能断言「每个实例都套了 tile-btn」，handler 分开断言。
  { cls: 'btn-add', handlers: ['addWhitelist', 'addBlacklist'], icon: 'mi-plus' },
  { cls: 'btn-send-preview', handlers: ['sendPreview'], icon: 'mi-send' },
  { cls: 'btn-save', handlers: ['saveConfig'], icon: 'mi-clip' }
]
for (const b of BTN_UI) {
  const tags = btnTags(b.cls)
  ok('D-' + b.cls + ' 至少命中一个按钮标签', tags.length > 0, 'wxml 里找不到该按钮')
  // 🚨 覆盖**全部**命中标签：btn-add 同时命中白名单「添加」与黑名单「添加」
  ok('D-' + b.cls + ' 每个实例都套上 .tile-btn 材质类',
    tags.length > 0 && tags.every((t) => classTokens(t).indexOf('tile-btn') >= 0),
    '没套 tile-btn ⇒ 仍是旧渐变胶囊')
  // 每个实例的 bindtap 必须落在**允许集合**内，且全部允许的 handler 都真实出现
  const bound = tags.map((t) => {
    const m = /bindtap="([^"]+)"/.exec(t)
    return m ? m[1] : ''
  })
  ok('D-' + b.cls + ' 每个实例都接了合法 handler [' + b.handlers.join('/') + ']',
    bound.length > 0 && bound.every((h) => b.handlers.indexOf(h) >= 0),
    '实际接到：' + bound.join(',') + ' ⇒ 点了触发别的逻辑')
  for (const h of b.handlers) {
    ok('D-' + b.cls + ' 含 ' + h + ' 实例', bound.indexOf(h) >= 0)
  }
  ok('D-' + b.cls + ' 用线性图标 ' + b.icon + '（替掉 emoji）',
    new RegExp('class="mi ' + b.icon + '"').test(WXML))
  // 该按钮的**完整标签 + 紧邻正文**（emoji 只能出现在正文里，不在标签属性中）
  const inner = (WXML.match(new RegExp(
    '<button\\b[^>]*class="[^"]*' + b.cls + '[^"]*"[^>]*>[\\s\\S]{0,240}?</button>')) || [''])[0]
  ok('D-' + b.cls + ' 不再有 emoji 图标', !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(inner),
    '标签/正文里还有 emoji ⇒ 与线性图标体系混用')
}
// 危险按钮
const dangerTag = btnTag('btn-add-danger')
ok('D-btn-add-danger 套上 tile-btn-danger', /\btile-btn-danger\b/.test(dangerTag))
ok('D-btn-add-danger 接对 handler addBlacklist', dangerTag.includes('bindtap="addBlacklist"'))
// 主按钮用强调材质
ok('D-btn-save 主入口用 tile-btn-wide + tile-btn-arrow（与 .tab-cell-wide 同款）',
  /tile-btn-wide/.test(btnTag('btn-save')) && /class="tile-btn-arrow"/.test(WXML))
ok('D-解析按钮补 disabled 防连点（原先只有 loading，可连点）',
  /bindtap="testParse"[^>]*disabled="\{\{parsing\}\}"/.test(WXML))
ok('D-发送按钮 loading 文案随状态切换',
  /sending \? '发送中…' : '发送到群'/.test(WXML))

// ───────── E. .mi 缩放铁律 ─────────
section('E. .mi 缩放铁律（只准 transform）')
const miScale = /\.tile-btn \.mi\s*\{([^}]*)\}/.exec(APPWXSS)
ok('E1 .tile-btn 内 .mi 有缩放规则', !!miScale)
if (miScale) {
  const body = miScale[1]
  ok('E2 缩放用 transform: scale()', /transform:\s*scale\(/.test(body))
  ok('E3 🚨 没有改 width/height（会打乱 44rpx 坐标系 ⇒ 图标内部件错位）',
    !/width\s*:/.test(body) && !/height\s*:/.test(body))
  ok('E4 配了对称负 margin 抵消布局占位', /margin:\s*-6rpx/.test(body))
}

// ───────── 汇总 ─────────
console.log('\n===============================================')
if (fails.length) {
  console.log('❌ 失败 ' + fails.length + ' 项：\n' + fails.map((f) => '   - ' + f).join('\n'))
  process.exit(1)
}
console.log('✅ 全部 ' + pass + ' 项通过（磁贴按钮 · 跨页口径自检）')
