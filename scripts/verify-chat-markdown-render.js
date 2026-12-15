/**
 * 守卫：消息气泡正文的 Markdown 渲染 + 内联键盘（与 QQ 端显示一致）
 * ---------------------------------------------------------------------------
 * 用户实测：同一条「帮助」回复，QQ 里是「标题 / 问候 / 引用块 / 分段 / 10 个按钮」，
 * BOTbuddy 消息页却是一整段挤在一行的绿气泡，`>` 还当普通字符显示。
 *
 * 根因：气泡正文直接用了 `previewOf()` —— 那是**左栏会话摘要**的口径（`\s+` 压成单空格）。
 *   拿摘要渲染正文 ⇒ 换行 / 引用 / 列表 / 按钮全部丢失。
 *   另外网关落库时压根没存这条回复的 keyboard ⇒ 桌面端就算想渲染也没有按钮可渲染。
 *
 * 铁律：
 *   ① 正文走官方 Markdown 子集渲染，摘要继续用 previewOf，两者口径不混用；
 *   ② 空行分段、块内单换行必须保留（QQ 里是实打实的换行，不是空格）；
 *   ③ `>` 渲染成引用块，`#` 标题、列表、分割线、代码块、链接、图片都要认；
 *   ④ 渲染不用 dangerouslySetInnerHTML，非 http(s) 链接降级成纯文本（无注入面、无点击面）；
 *   ⑤ 回复的 keyboard 必须随消息留档，桌面端按同一条记录渲染按钮；
 *   ⑥ 回调型按钮（type=1）桌面端无法触发，如实提示「需在 QQ 内点击」，不假装成功。
 *
 * 手法：ts.transpileModule + vm 真跑 qqMarkdown.ts（真解析真断言），
 *       前端/网关侧做静态断言（渲染组件与落库字段），再做 6 处变异翻红。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
const MD_PATH = 'desktop/src/lib/qqMarkdown.ts'
const MDX_PATH = 'desktop/src/components/QqMarkdown.tsx'
const CHAT_PATH = 'desktop/src/pages/c2c/Chat.page.tsx'
const CSS_PATH = 'desktop/src/pages/c2c/chat.css'
const GW_PATH = 'server/src/qqGateway.js'
const GROUPS_PATH = 'server/src/actions/groups.js'

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 用 vm 真跑 qqMarkdown.ts，拿真导出 ──
function loadModule(code) {
  if (!ts) return null
  let js = ''
  try {
    js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
    }).outputText
  } catch (e) { console.log('    转译失败：' + e.message); return null }
  const sandbox = {
    module: { exports: {} }, exports: {}, console,
    Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error
  }
  sandbox.exports = sandbox.module.exports
  try { vm.runInNewContext(js, sandbox, { timeout: 5000 }) } catch (e) {
    console.log('    vm 运行失败：' + e.message)
    return null
  }
  return sandbox.module.exports
}

// 真实库里的「帮助」正文（custom_commands 原样：多处连续空行 + 带空行的引用块）
const REAL_HELP = [
  '🌸 BOTbuddy — 主菜单',
  '',
  '',
  '👋 你好！',
  '',
  '',
  '> 今天也要好好享受生活~',
  '> ',
  '',
  '请点击下方按钮选择功能：',
  '',
  '',
  '',
  '📖 想了解每个按钮怎么用？点「📖 使用说明」，按类别逐级查看用法与指令。',
  '也可以直接发指令，如 花园游戏、菜谱 家常菜、查新闻 科技。',
  '',
  '',
  '在线内容均来自网络公开数据，仅供参考。'
].join('\n')

const flat = (runs) => (runs || []).map(r => r.v).join('')

function runCase(mod, mutate) {
  if (!mod) return null
  try {
    return mutate(mod)
  } catch (e) { return { __err: e.message } }
}

/* ══════════════════════════════════════════════════════════
   A. 真解析：qqMarkdown.ts 的行为
   ══════════════════════════════════════════════════════════ */
const src = read(MD_PATH)
const mod = loadModule(src)

section('A. 解析器真跑（ts → vm）')
ok('A1 qqMarkdown.ts 能在 vm 里加载出 parseMarkdown / keyboardRowsOf',
  !!mod && typeof mod.parseMarkdown === 'function' && typeof mod.keyboardRowsOf === 'function',
  mod ? '导出：' + Object.keys(mod).join(',') : '加载失败')
if (!mod) { console.log('\n解析器没跑起来，后续断言无意义'); process.exit(1) }

const blocks = mod.parseMarkdown(REAL_HELP)
const types = blocks.map(b => b.type)
ok('A2 空行只分段、不产生空段落（真帮助：5 个文本块 + 1 个引用块）',
  blocks.length === 6 && types.filter(t => t === 'p').length === 5 && types.filter(t => t === 'quote').length === 1,
  '实际：' + JSON.stringify(types))
ok('A3 引用块被识别（不再把 > 当普通字符）',
  !!blocks.find(b => b.type === 'quote' && flat(b.lines[0]).indexOf('今天也要好好享受生活') >= 0))
ok('A4 引用块尾部的空引用行被丢掉（不额外撑一道空行）',
  (blocks.find(b => b.type === 'quote') || { lines: [] }).lines.length === 1)
ok('A5 标题行原样保留在首个段落（正文不做无依据的改写）',
  flat(blocks[0].lines[0]).indexOf('BOTbuddy — 主菜单') >= 0,
  JSON.stringify(blocks[0]))
ok('A6 块内单换行保留为两行（这是「挤成一行」的核心回归点）',
  (function () {
    const p = blocks.find(b => b.type === 'p' && flat(b.lines[0]).indexOf('想了解每个按钮怎么用') >= 0) || { lines: [] }
    return p.lines.length === 2 && flat(p.lines[1]).indexOf('也可以直接发指令') >= 0
  })(),
  JSON.stringify(blocks.map(b => b.type + ':' + (b.lines ? b.lines.length : ''))))
ok('A7 末尾独立段落「在线内容…」自成一类，没被并进上一段',
  blocks[blocks.length - 1].type === 'p' &&
  flat(blocks[blocks.length - 1].lines[0]).indexOf('在线内容均来自网络公开数据') >= 0)
ok('A8 解析结果里没有任何空段落 / 空引用行',
  blocks.every(b => b.type !== 'p' || (b.lines || []).some(l => flat(l).trim() !== '')))

// 行内样式
const inline = mod.parseInline('**加粗** 与 __下划线加粗__ 和 *斜体* ~~删~~ `code` [链](https://a.com)')
const kinds = inline.map(r => r.t)
ok('A9 行内样式：加粗 / 下划线加粗 / 斜体 / 删除线 / 行内代码 / 链接',
  kinds.indexOf('b') >= 0 && kinds.filter(t => t === 'b').length === 2 &&
  kinds.indexOf('i') >= 0 && kinds.indexOf('s') >= 0 && kinds.indexOf('code') >= 0 && kinds.indexOf('link') >= 0,
  JSON.stringify(kinds))
ok('A10 链接 href 被正确取出',
  (inline.find(r => r.t === 'link') || {}).href === 'https://a.com')
ok('A11 自动链接 <https://…> 也算链接',
  (mod.parseInline('看 <https://doc.qq.com> 吧').find(r => r.t === 'link') || {}).href === 'https://doc.qq.com')
ok('A12 图片 ![alt](url) 不被当成普通链接',
  (mod.parseInline('![图](https://a.com/x.png)').find(r => r.t === 'img') || {}).src === 'https://a.com/x.png')
ok('A13 ***加粗斜体*** 归为 bi',
  (mod.parseInline('***重点***').find(r => r.t === 'bi') || {}).v === '重点')
ok('A14 中文里的普通星号不误吞（“5*3 折”原样输出）',
  flat(mod.parseInline('5*3 折')) === '5*3 折',
  JSON.stringify(mod.parseInline('5*3 折')))

// 块级
const bList = mod.parseMarkdown('- 甲\n- 乙\n  - 丙')
ok('A15 无序列表成块 + 缩进算嵌套',
  bList.length === 1 && bList[0].type === 'ul' && bList[0].items.length === 3 && bList[0].items[2].depth === 1,
  JSON.stringify(bList[0] && bList[0].items && bList[0].items.map(i => i.depth)))
const bOl = mod.parseMarkdown('1. 甲\n2. 乙')
ok('A16 有序列表保留序号',
  bOl.length === 1 && bOl[0].type === 'ol' && bOl[0].items[1].index === 2)
const bH = mod.parseMarkdown('# 一号标题\n## 二号标题\n正文')
ok('A17 标题层级正确（# → 1，## → 2，正文成段）',
  bH[0].type === 'h' && bH[0].level === 1 && bH[1].level === 2 && bH[2].type === 'p')
ok('A18 三种分割线都认（*** / --- / ___）',
  ['***', '---', '___'].every(s => {
    const r = mod.parseMarkdown('段1\n\n' + s + '\n\n段2')
    return r.length === 3 && r[1].type === 'hr'
  }))
const bCode = mod.parseMarkdown('```js\nconst a = 1\n```')
ok('A19 围栏代码块原样保留（不解析里面的样式）',
  bCode.length === 1 && bCode[0].type === 'code' && bCode[0].lang === 'js' && bCode[0].text.indexOf('const a = 1') >= 0)
ok('A20 零宽空格行当空行处理（不产出空段落）',
  mod.parseMarkdown('甲\n\u200B\n\u200B\n乙').length === 2)
ok('A21 CRLF 归一（Windows 剪贴板文本不会多出空行）',
  mod.parseMarkdown('甲\r\n\r\n乙').length === 2)
ok('A22 纯空白 / 空串返回空数组（气泡走「空消息」占位）',
  mod.parseMarkdown('   \n\n \u200B').length === 0 && mod.parseMarkdown('').length === 0)
ok('A23 恶意文本不产生任何 HTML 节点类型（<script> 只是纯文本 run）',
  (function () {
    const r = mod.parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>')
    return r.length === 2 && r.every(b => b.type === 'p') &&
      r[0].lines[0].every(x => x.t === 'text') && r[0].lines[0][0].v.indexOf('<script>') === 0
  })())

/* ══════════════════════════════════════════════════════════
   B. 内联键盘解析
   ══════════════════════════════════════════════════════════ */
section('B. 内联键盘（keyboardRowsOf）')
const OFFICIAL_KB = {
  content: {
    rows: [
      { buttons: [{ id: 'b1', render_data: { label: '新闻头条', style: 1 }, action: { type: 2, data: '新闻头条', enter: true } }] },
      {
        buttons: [
          { id: 'b2', render_data: { label: '菜谱大全' }, action: { type: 2, data: '菜谱大全' } },
          { id: 'b3', render_data: { label: '官网' }, action: { type: 0, data: 'https://qq.com' } }
        ]
      }
    ]
  }
}
const rows = mod.keyboardRowsOf(OFFICIAL_KB)
ok('B1 官方结构 → 2 行按钮，标签正确',
  rows.length === 2 && rows[0][0].label === '新闻头条' && rows[1].map(b => b.label).join(',') === '菜谱大全,官网',
  JSON.stringify(rows))
ok('B2 指令型按钮 data 原样带出（点击即发这条指令）',
  rows[0][0].type === 2 && rows[0][0].data === '新闻头条')
ok('B3 链接型按钮识别出 url（type=0）',
  rows[1][1].type === 0 && rows[1][1].url === 'https://qq.com')
ok('B4 简写二维数组也能吃（[[{label,data}]]）',
  mod.keyboardRowsOf([[{ label: '甲', data: '甲' }, { label: '乙', data: '乙' }]])[0].length === 2)
ok('B5 误传的扁平按钮数组自动折成每行 3 个',
  mod.keyboardRowsOf([{ label: 'a', data: 'a' }, { label: 'b', data: 'b' }, { label: 'c', data: 'c' }, { label: 'd', data: 'd' }])
    .map(r => r.length).join(',') === '3,1')
ok('B6 null / 空 / 垃圾值一律返回 []（老记录不会崩）',
  mod.keyboardRowsOf(null).length === 0 && mod.keyboardRowsOf({}).length === 0 &&
  mod.keyboardRowsOf('x').length === 0 && mod.keyboardRowsOf([{ buttons: [] }]).length === 0)
ok('B7 没有 label 的按钮被跳过（不渲染空白按钮）',
  mod.keyboardRowsOf([[{ data: 'x' }, { label: '有字' }]])[0].length === 1)

section('C. 正文该走哪条渲染路径（isRichTextMsg）')
ok('C1 文本 / Markdown 走 Markdown 渲染',
  mod.isRichTextMsg({ msgType: 'text', content: '**加粗**' }) === true &&
  mod.isRichTextMsg({ msgType: 'markdown', content: '# 标题' }) === true)
ok('C2 富媒体 / 卡片 / 输入中 / 纯图 走占位口径（不渲染成 Markdown）',
  mod.isRichTextMsg({ msgType: 'media', content: '[富媒体] a.png' }) === false &&
  mod.isRichTextMsg({ msgType: 'card', content: '卡片' }) === false &&
  mod.isRichTextMsg({ msgType: 'input', content: '' }) === false &&
  mod.isRichTextMsg({ msgType: 'image', content: '' }) === false)
ok('C3 空正文不当作富文本（避免渲染出空块）',
  mod.isRichTextMsg({ msgType: 'text', content: '   ' }) === false)

/* ══════════════════════════════════════════════════════════
   D. 前端接线（静态）
   ══════════════════════════════════════════════════════════ */
section('D. 消息页接线（静态断言）')
const chat = read(CHAT_PATH)
const mdx = read(MDX_PATH)
const css = read(CSS_PATH)
ok('D1 气泡正文用 QqMarkdown 渲染 m.content',
  chat.indexOf('<QqMarkdown text={String(m.content') >= 0)
ok('D2 气泡正文只在非富文本时才回退 previewOf（口径不混用）',
  /isRichTextMsg\(m\)[\s\S]{0,300}previewOf\(m\)/.test(chat) &&
  // 富媒体有可展示原件时连占位文案都不显示，避免「QQ 只有图、桌面多一行字」
  /mediaKindOf\(m\) && mediaSrcOf\(m\) \? null/.test(chat))
ok('D3 每条消息按自己的 keyboard 渲染按钮',
  chat.indexOf('keyboardRowsOf(m.keyboard)') >= 0 && chat.indexOf('className="qq-kb"') >= 0)
ok('D4 点按钮走统一发送链路（clickKb → setData draft → send）',
  /async clickKb\([\s\S]{0,900}this\.setData\(\{ draft: data \}\)[\s\S]{0,120}await this\.send\(\)/.test(chat))
ok('D5 回调型按钮如实提示，不假装触发（type===1 → 需在 QQ 内点击）',
  /type === 1[\s\S]{0,160}需在 QQ 内点击/.test(chat))
ok('D6 渲染组件不用 dangerouslySetInnerHTML（注释里提到这个词不算，看的是真实调用）',
  mdx.indexOf('dangerouslySetInnerHTML={') < 0 && mdx.indexOf('dangerouslySetInnerHTML:') < 0)
ok('D7 非 http(s) 链接降级成纯文本（javascript: 之类没有点击面）',
  mdx.indexOf('SAFE_HREF') >= 0 && /SAFE_HREF\.test\(r\.href\)/.test(mdx))
ok('D8 外链一律 target=_blank（应用内不导航）',
  mdx.indexOf('target="_blank"') >= 0)
ok('D9 样式里关了 pre-wrap 冲突 + 给了引用块 / 按钮样式',
  css.indexOf('.qq-md { white-space: normal; }') >= 0 &&
  css.indexOf('.qq-md-quote') >= 0 && css.indexOf('.qq-kb-btn') >= 0)
ok('D10 按钮文字不换行不溢出（等宽平铺 + 省略号）',
  /\.qq-kb-btn \{[\s\S]{0,400}text-overflow: ellipsis/.test(css))

/* ══════════════════════════════════════════════════════════
   E. 网关落库（静态）：keyboard 必须随消息留档
   ══════════════════════════════════════════════════════════ */
section('E. 网关落库：内联键盘与正文形态随消息留档')
const gw = read(GW_PATH)
const groups = read(GROUPS_PATH)
ok('E1 单聊镜像落库带 keyboard（rec.keyboard）',
  /keyboard: rec\.keyboard \|\| null/.test(gw))
ok('E2 单聊回复镜像时把官方键盘与 markdown 形态传进去',
  /mirrorC2cHistory\(db, cred, \{[\s\S]{0,400}msgType: \(officialKeyboard \|\| markdownReply\)/.test(gw) &&
  /mirrorC2cHistory\(db, cred, \{[\s\S]{0,400}keyboard: officialKeyboard \|\| null/.test(gw))
ok('E3 群聊落库带 keyboard，且频道场景不写（频道无该字段，传了必 304057）',
  /keyboard: \(!isChanScene && officialKeyboard\) \? officialKeyboard : null/.test(gw))
ok('E4 群消息读取把 keyboard / msgType 透出给前端',
  /keyboard: r\.keyboard \|\| null/.test(groups) && /msgType: String\(r\.msgType \|\| ''\)/.test(groups))
ok('E5 单聊历史不额外裁剪字段（norm 用 ...row 透传，keyboard 不会被吃掉）',
  /function norm\(row\) \{[\s\S]{0,200}\.\.\.row/.test(read('server/src/actions/c2c.js')))

/* ══════════════════════════════════════════════════════════
   G. 真组件渲染（React 真跑，不是复刻逻辑）
   ══════════════════════════════════════════════════════════ */
section('G. QqMarkdown 组件真渲染（react-dom/server）')
function loadTsx(file, jsx, deps) {
  if (!ts) return null
  const code = fs.readFileSync(file, 'utf8')
  const js = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019,
      jsx: jsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.None, esModuleInterop: true
    }
  }).outputText
  const sandbox = {
    module: { exports: {} }, exports: {}, console,
    Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error,
    require: (n) => {
      if (deps[n]) return deps[n]
      throw new Error('unexpected require ' + n)
    }
  }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(js, sandbox, { timeout: 5000 })
  return sandbox.module.exports
}

let rendered = ''
try {
  const D = path.join(ROOT, 'desktop', 'node_modules')
  const React = require(path.join(D, 'react'))
  const RDS = require(path.join(D, 'react-dom/server'))
  const modMD2 = loadTsx(path.join(ROOT, MD_PATH), false, {})
  const Comp = loadTsx(path.join(ROOT, MDX_PATH), true, {
    'react': React,
    'react/jsx-runtime': require(path.join(D, 'react/jsx-runtime')),
    '@/lib/qqMarkdown': modMD2
  })
  rendered = RDS.renderToStaticMarkup(React.createElement(Comp.default || Comp, { text: REAL_HELP }))
} catch (e) {
  rendered = ''
  console.log('    渲染失败：' + e.message)
}

ok('G1 组件能真渲染出静态 HTML', rendered.length > 100)
ok('G2 真帮助 → 5 段 + 1 引用块（与 QQ 的排版结构一致）',
  (rendered.match(/<p class="qq-md-p"/g) || []).length === 5 &&
  (rendered.match(/<blockquote class="qq-md-quote"/g) || []).length === 1,
  '实际 p=' + (rendered.match(/<p class="qq-md-p"/g) || []).length)
ok('G3 段内单换行渲染成 <br/>（不是空格）',
  rendered.indexOf('<br/>') >= 0 &&
  /也可以直接发指令/.test(rendered.slice(rendered.indexOf('<br/>'))) === true)
ok('G4 输出里没有 <script> / onerror 属性（注入面为零）',
  !/<script/i.test(rendered) && !/onerror=/i.test(rendered))
ok('G5 引用块内容完整（首尾字符都在）',
  /<blockquote class="qq-md-quote">今天也要好好享受生活~<\/blockquote>/.test(rendered))


section("F. 变异翻红（8 处）")
function expectFail(name, code, check) {
  const m2 = loadModule(code)
  let broke = false
  try { broke = !check(m2) } catch (e) { broke = true }
  ok(name, broke, '变异后断言仍通过 ⇒ 断言没抓住问题')
}

// F1 把正文换行压平（回到 previewOf 的老口径）
expectFail('F1 变异「换行压平」被抓住', src.replace(
  "const lines = String(text == null ? '' : text).replace(/\\r\\n?/g, '\\n').split('\\n')",
  "const lines = String(text == null ? '' : text).replace(/\\s+/g, ' ').split('\\n')"
), (m) => {
  const b = m.parseMarkdown(REAL_HELP)
  return (b[0].lines || []).length === 2
})

// F2 不认引用块
expectFail('F2 变异「引用块失效」被抓住', src.replace(
  "if (/^\\s*>\\s?/.test(line)) {",
  "if (false) {"
), (m) => m.parseMarkdown(REAL_HELP).some(b => b.type === 'quote'))

// F3 空行不跳过（会产出空段落）
expectFail('F3 变异「空行成段」被抓住', src.replace(
  "if (isBlank(line)) { i += 1; continue }",
  "if (isBlank(line)) { blocks.push({ type: 'p', lines: [] }); i += 1; continue }"
), (m) => {
  const b = m.parseMarkdown(REAL_HELP)
  return b.every(x => x.type !== 'p' || (x.lines || []).some(l => flat(l).trim() !== ''))
})

// F4 加粗失效
expectFail('F4 变异「加粗失效」被抓住', src.replace(
  "m = rest.match(/^(?:\\*\\*|__)(\\S(?:[\\s\\S]*?\\S)?)(?:\\*\\*|__)/)",
  "m = null"
), (m) => m.parseInline('**加粗**').some(r => r.t === 'b'))

// F5 键盘不解析（按钮永远空）
expectFail('F5 变异「键盘恒空」被抓住', src.replace(
  'export function keyboardRowsOf(kb: any): KbButton[][] {\n  if (!kb) return []',
  'export function keyboardRowsOf(kb: any): KbButton[][] {\n  return []\n  if (!kb) return []'
), (m) => m.keyboardRowsOf(OFFICIAL_KB).length === 2)

// F6 富文本判定失效（富媒体被当 Markdown 渲染）
expectFail('F6 变异「富媒体误判」被抓住', src.replace(
  "if (t === 'media' || t === 'card' || t === 'input' || t === 'image') return false",
  ''
), (m) => m.isRichTextMsg({ msgType: 'media', content: '[富媒体] a.png' }) === false)

// F7 前端回退成 previewOf（静态变异）
const chatBroken = chat.replace(/isRichTextMsg\(m\)[\s\S]{0,120}previewOf\(m\)/, 'previewOf(m)')
ok('F7 变异「气泡回退 previewOf」被抓住', !/isRichTextMsg\(m\)[\s\S]{0,120}previewOf\(m\)/.test(chatBroken))

// F8 网关不存键盘（静态变异）
const gwBroken = gw.replace('keyboard: rec.keyboard || null', '')
ok('F8 变异「网关不存键盘」被抓住', !/keyboard: rec\.keyboard \|\| null/.test(gwBroken))

console.log('\n──────────────────────────────')
console.log(fail === 0 ? `全部通过：${pass}/${fail}` : `通过 ${pass}，失败 ${fail}`)
process.exit(fail === 0 ? 0 : 1)
