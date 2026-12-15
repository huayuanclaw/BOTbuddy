/**
 * 守卫：🎨 每日汇总模板（6 选 1）
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-05「汇总消息多种模板，用户可在小程序里自由切换」。
 *
 * 这个功能最容易踩、且**踩了不会报错**的五件事：
 *   ① **模板键必须归一化**：库里可能是脏值 / 旧记录压根没这字段。
 *      不做归一化 ⇒ 渲染时 switch 落空 ⇒ 整条汇总渲染不出来 ⇒ 用户一整天收不到且零报错。
 *   ② **模板不许新建集合**：项目铁律「订阅的判新游标放订阅记录上」的同一条理由 ——
 *      多一个集合就多一处漂移（清理 / 归属 / 判重各写一遍），而它本来就只属于这一条订阅。
 *   ③ **预览必须与到点推送同一条渲染函数**。前端另写一份渲染 ⇒ 「预览好看、到点是另一回事」，
 *      而且两份实现会各自漂移，改了模板只改一处 ⇒ 线上永远错。
 *   ④ **预览绝不填假数据**：没内容就如实返回 empty，让用户知道「还没攒到」，
 *      而不是拿编造的标题骗他「长这样」—— 那是空头承诺。
 *   ⑤ **markdown 正文里不放裸 URL**（链接一律按键推送），只有纯文本兜底才带链接。
 *
 * 本守卫锁四组契约：
 *   A 模板模型（6 键 / 归一化 / 存在订阅记录上 / 不新建集合 / 路由与前端封装）
 *   B 渲染（6 种各异 / 键回退 / 无裸 URL / 按钮上限 / 封面只给卡片版 / 推送与预览同一出口）
 *   C vm 真跑（6 种模板用例表：排版各异、脏键回退、链接只在 plain、按钮 ≤5）
 *   D 小程序端（字段有定义 / 方法存在 / 样式类存在 / 提交带 digestTpl / 旧路径未动）
 *
 * 运行：node scripts/verify-subscribe-digest-tpl.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SUB_INDEX_JS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.js')
const SUB_INDEX_WXML = P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxml')
const SUB_INDEX_WXSS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxss')
const API_JS = P('miniprogram', 'utils', 'api.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const idxSrc = read(SUB_INDEX_JS)
const idxWxml = read(SUB_INDEX_WXML)
const idxWxss = read(SUB_INDEX_WXSS)
const apiJsSrc = read(API_JS)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具 ── */
function stripComments (src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}
// 按花括号配平取函数整段（🚨 与 verify-subscribe-wechatmp 同款：正则里的 `//` 会被当行注释，
//    故源码里判定 URL 一律走 _isHttpUrl()，不允许出现 `/^https?:\/\//` 这类字面量）
function extractFn (src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?\\(?[^)]*\\)?\\s*=>')
  let m = re.exec(src)
  if (!m) m = new RegExp('^\\s{2}(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm').exec(src)
  if (!m) return ''
  const start = m.index
  let i = src.indexOf('{', start + m[0].length - 1)
  if (i < 0) return ''
  let depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return ''
}
function numConst (src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*([0-9]+)').exec(src)
  return m ? Number(m[1]) : NaN
}
function dataKeysOf (src) {
  const keys = new Set()
  const m = /data:\s*\{/.exec(src)
  if (m) {
    let i = m.index + m[0].length - 1, depth = 0, end = -1
    for (let k = i; k < src.length; k++) {
      if (src[k] === '{') depth++
      else if (src[k] === '}') { depth--; if (!depth) { end = k; break } }
    }
    if (end > 0) {
      for (const line of src.slice(i, end + 1).split('\n')) {
        const mm = /^\s{4}([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(line)
        if (mm) keys.add(mm[1])
      }
    }
  }
  for (const mm of src.matchAll(/^\s{2}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) keys.add(mm[1])
  return keys
}
// 取 wxml 里 {{ }} 用到的**根标识符**（只取首段，避免把 item.xxx 当成根字段）
function wxmlRoots (src) {
  const out = new Set()
  for (const m of src.matchAll(/\{\{([^}]*)\}\}/g)) {
    const expr = String(m[1]).replace(/'[^']*'|"[^"]*"/g, ' ')
    for (const kv of expr.split(/[?:&|!()=<>+\-*/%\s]+/)) {
      const head = String(kv).split(/[.[\]]/)[0]
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(head)) out.add(head)
    }
  }
  return [...out]
}
// ⚠️ app / navActive 例外：app.js 包装了全局 Page()，在每个页面 onLoad 里注入
//    data.app（顶部导航 {{app.navPages}}）与 data.navActive（导航高亮），页面自身不定义。
//    D10b 反向断言注入点仍在，防止白名单变成黑洞。
check('D10b app.js 仍全局注入导航字段 app / navActive（白名单未失效）', (() => {
  const appJs = fs.readFileSync(path.join(ROOT, 'miniprogram', 'app.js'), 'utf8')
  return /this\.setData\(\{ app:/.test(appJs) && /navActive: '\/' \+/.test(appJs)
})())
const KW = new Set(['item', 'index', 'true', 'false', 'null', 'undefined', 'app', 'navActive'])

const apiCode = stripComments(apiSrc)
const TPL_KEYS = ['plain', 'card', 'daily', 'literary', 'tech', 'mini']

/* ══════════════════════════════════════════════════════════════
 * A. 模板模型
 * ══════════════════════════════════════════════════════════════ */
section('=== A. 模板模型（6 键 / 归一化 / 存订阅记录 / 不新建集合）===')
check('A1 SUB_DIGEST_TPLS 正好 6 个键（多一个少一个都会让前后端口径漂移）',
  (function () {
    const m = /const\s+SUB_DIGEST_TPLS\s*=\s*\[([^\]]*)\]/.exec(apiCode)
    if (!m) return false
    const got = [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])
    return got.length === 6 && TPL_KEYS.every(k => got.indexOf(k) >= 0)
  })())
check('A2 有默认键 SUB_DIGEST_TPL_DEF（脏值/缺失都要落到它上面）',
  /const\s+SUB_DIGEST_TPL_DEF\s*=\s*'plain'/.test(apiCode))
check('A3 每个键都有中文名 + 图标（前端下拉与列表回显都读它）',
  TPL_KEYS.every(k => new RegExp('\\b' + k + ':\\s*\\{\\s*name:\\s*\'[^\']+\',\\s*icon:').test(apiCode)))
check('A4 🚨 模板**不新建集合**：源码里没有 digestConfigs / COL_DIGEST_* 之类新集合',
  !/digestConfigs/i.test(apiCode) && !/COL_DIGEST/i.test(apiCode) &&
  !/db\.collection\(\s*['"][^'"]*digest/i.test(apiCode))
check('A5 🚨 模板存在**订阅记录**上（digestTpl 字段），不是另开一张表',
  /digestTpl:\s*_subDigestTplKey/.test(apiCode))
check('A6 两个新路由注册齐全（改模板 / 预览）',
  /case\s+'subscribe\/digest_tpl_set'/.test(apiCode) &&
  /case\s+'subscribe\/digest_preview'/.test(apiCode))
check('A7 路由文档清单同步补了这两条',
  /subscribe\/digest_tpl_set',\s*desc:/.test(apiSrc) && /subscribe\/digest_preview',\s*desc:/.test(apiSrc))
check('A8 前端 utils/api.js 有对应两个封装',
  /digestTplSet:\s*\(p\)\s*=>\s*req\.call\('subscribe\/digest_tpl_set'/.test(apiJsSrc) &&
  /digestPreview:\s*\(p\)\s*=>\s*req\.call\('subscribe\/digest_preview'/.test(apiJsSrc))
check('A9 🚨 改模板必须**服务端查归属**（subId 是客户端传来的任意字符串）',
  /String\(rec\.data\.botAppId[^)]*\)\s*!==\s*String\(scope\.botAppId/.test(extractFn(apiSrc, 'handleSubscribeDigestTplSet')) &&
  /String\(rec\.data\.botAppId[^)]*\)\s*!==\s*String\(scope\.botAppId/.test(extractFn(apiSrc, 'handleSubscribeDigestPreview')))
check('A10 🚨 改模板后**回读确认**（where().update() 命中 0 条不报错）',
  /模板写入未生效/.test(extractFn(apiSrc, 'handleSubscribeDigestTplSet')))

/* ══════════════════════════════════════════════════════════════
 * B. 渲染契约
 * ══════════════════════════════════════════════════════════════ */
section('=== B. 渲染（唯一出口 / 键回退 / 无裸 URL / 按钮上限 / 预览同路径）===')
const cardDigestFn = extractFn(apiSrc, '_subCardDigest')
check('B0 取到 _subCardDigest（提取失败会让整段静默假绿）', cardDigestFn.length > 200, 'len=' + cardDigestFn.length)
check('B1 推送侧按订阅自带的 digestTpl 渲染（不是写死一种）',
  // ⚠️ 2026-10-05：调用点新增可选第 6 参 opts（仅推送标题），故允许 digestTpl 后跟 `, {…}`
  /_subCardDigest\([^)]*rec\.digestTpl\s*(?:,\s*\{[^)]*\})?\)/.test(apiCode))
check('B2 🚨 键归一化：未知值一律回退默认（脏值不会让汇总渲染不出来）',
  /function\s+_subDigestTplKey/.test(apiCode) &&
  /SUB_DIGEST_TPLS\.indexOf\(k\)\s*>=\s*0\s*\?\s*k\s*:\s*SUB_DIGEST_TPL_DEF/.test(apiCode))
check('B3 🚨 预览走**与推送同一条**渲染函数（禁前端另写渲染）',
  /_subCardDigest\(/.test(extractFn(apiSrc, 'handleSubscribeDigestPreview')))
check('B4 🚨 预览**绝不填假数据**：没内容就返回 empty=true + 如实 hint',
  /empty:\s*true/.test(extractFn(apiSrc, 'handleSubscribeDigestPreview')) &&
  /还没有攒到待发内容/.test(apiSrc))
check('B5 预览有两条真实来源：队列（零成本）与 live 真抓（**真成本 ⇒ 只能用户显式点**）',
  /from\s*=\s*'queue'/.test(apiSrc) && /from\s*=\s*'live'/.test(apiSrc))
check('B6 🚨 markdown 正文**不放裸 URL**（链接一律按键推送）',
  !/https?:\\\/\\\//.test(extractFn(apiSrc, '_subDigestLines')) &&
  /链接一律按键推送/.test(apiSrc))
check('B7 🚨 纯文本兜底**仍留链接**（plain 里必须能点到）',
  /pl\.push\(\(indent/.test(extractFn(apiSrc, '_subDigestLines')))
check('B8 按钮有上限（键盘 5 行×5 列是硬限制，超了整条被拒）',
  /const\s+SUB_DIGEST_MAX_BTNS\s*=\s*5/.test(apiCode) &&
  /rows\.length\s*>=\s*SUB_DIGEST_MAX_BTNS/.test(apiCode))
check('B9 按钮 label 按**显示宽度**收边（禁 .slice() 硬切，会把 emoji/中文切坏）',
  /_chanTitleOf\([\s\S]{0,120}14\)/.test(extractFn(apiSrc, '_subDigestKeyboard')) &&
  !/\.slice\(0,\s*\d+\)/.test(extractFn(apiSrc, '_subDigestKeyboard').replace(/url|data/g, '')))
check('B10 封面只给卡片版（其他模板是文字排版，头部塞图会破坏对齐）',
  /key\s*===\s*'card'\s*&&\s*coverMd/.test(cardDigestFn))
check('B11 汇总日期按**北京时间**（与 _subDayKey 同口径，用 UTC 会把早上 8 点前算进前一天）',
  /8\s*\*\s*3600\s*\*\s*1000/.test(extractFn(apiSrc, '_subDigestDateText')))
check('B12 订阅记录回显归一化后的键 + 中文名（前端下拉要落在合法项上）',
  /digestTpl:\s*_subDigestTplKey\(x\.digestTpl\)/.test(apiCode) &&
  /digestTplName:\s*SUB_DIGEST_TPL_META/.test(apiCode))

/* ══════════════════════════════════════════════════════════════
 * C. vm 真跑
 * ══════════════════════════════════════════════════════════════ */
section('=== C. vm 真跑（6 种模板用例表 / 脏键回退 / 链接只在 plain）===')
const MAX_BTNS = numConst(apiSrc, 'SUB_DIGEST_MAX_BTNS')
const sandbox = {
  console,
  Date, String, Number, Array, Object, isFinite, RegExp, Math,
  SUB_DIGEST_TPLS: TPL_KEYS,
  SUB_DIGEST_TPL_DEF: 'plain',
  SUB_DIGEST_MAX_BTNS: MAX_BTNS,
  SUB_AGG_MAX: numConst(apiSrc, 'SUB_AGG_MAX'),
}
// 依赖：_chanTitleOf（宽度收边）与 _subMdSafe / _subTimeText / _isHttpUrl / _subBrand / _wideChar / _displayWidth
try {
  vm.createContext(sandbox)
  vm.runInContext(
    extractFn(apiSrc, '_wideChar') + '\n' +
    extractFn(apiSrc, '_displayWidth') + '\n' +
    extractFn(apiSrc, '_chanTitleOf') + '\n' +
    extractFn(apiSrc, '_isHttpUrl') + '\n' +
    // ⚠️ _subMdSafe **不能**用 extractFn 取：它的正则字符类里含反引号（`），
    //    会被本文件的花括号提取器当成“字符串开始” ⇒ 一路吞到下一个反引号 ⇒ 提取出 200KB 垃圾。
    //    这里按真实实现**等价复刻**（差异只在 markdown 特殊字符替换，不影响本守卫任何断言）。
    'function _subMdSafe (s) { return String(s == null ? "" : s).replace(/\\s+/g, " ").trim() }\n' +
    extractFn(apiSrc, '_subTimeText') + '\n' +
    extractFn(apiSrc, '_subBrand') + '\n' +
    extractFn(apiSrc, '_subDigestBrief') + '\n' +
    extractFn(apiSrc, '_subDigestKeyboard') + '\n' +
    extractFn(apiSrc, '_subDigestLines') + '\n' +
    extractFn(apiSrc, '_subDigestTplKey') + '\n' +
    'this.__lines = _subDigestLines; this.__key = _subDigestTplKey; this.__kb = _subDigestKeyboard;',
    sandbox, { timeout: 5000 })
} catch (e) {
  check('C0 提取并运行模板函数失败', false, String(e && e.message))
}

const ITEMS = [
  { id: 'a', title: '第一篇：AI 大模型进展', url: 'https://mp.weixin.qq.com/s/aaa', cover: '', ts: Date.parse('2026-10-05T02:00:00Z'), kind: '文章', digest: '本文详细分析了当前主流大模型的技术路线与取舍。' },
  { id: 'b', title: '第二篇：量子计算突破', url: 'https://mp.weixin.qq.com/s/bbb', cover: '', ts: Date.parse('2026-10-05T03:00:00Z'), kind: '文章', digest: '' },
]
const BRAND = { isMp: true, isWeibo: false, icon: '📢 ', defName: '公众号', defKind: '文章', openOne: '▶ 查看全文', openMany: '▶ 查看最新文章' }

function render (tpl, items) {
  return sandbox.__lines(tpl, {
    brand: BRAND, label: '科技前线', unit: '篇',
    list: (items || ITEMS).slice().sort((a, c) => (Number(c.ts) || 0) - (Number(a.ts) || 0)),
    n: (items || ITEMS).length, dateText: '10月5日 星期一',
  })
}

if (sandbox.__lines) {
  const outs = {}
  TPL_KEYS.forEach(k => { outs[k] = render(k) })

  check('C1 6 种模板都能渲染出非空正文（任何一个空 ⇒ 用户收不到消息）',
    TPL_KEYS.every(k => outs[k].md.join('\n').trim().length > 10),
    TPL_KEYS.filter(k => outs[k].md.join('\n').trim().length <= 10).join(','))
  check('C2 🚨 6 种模板**两两不同**（若两种长得一样，说明分支写漏了 / 复制粘贴没改）',
    (function () {
      const seen = {}
      for (const k of TPL_KEYS) {
        const sig = outs[k].md.join('\n')
        if (seen[sig]) return false
        seen[sig] = k
      }
      return true
    })())
  check('C3 🚨 未知键回退默认（库里脏值不得让渲染崩掉）',
    sandbox.__key('nonsense') === 'plain' && sandbox.__key('') === 'plain' &&
    sandbox.__key(null) === 'plain' && sandbox.__key('card') === 'card')
  check('C4 🚨 markdown 正文**不含裸链接**（6 种都不能有）',
    TPL_KEYS.every(k => !/https?:\/\//.test(outs[k].md.join('\n'))),
    TPL_KEYS.filter(k => /https?:\/\//.test(outs[k].md.join('\n'))).join(','))
  check('C5 🚨 plain 兜底**含链接**（纯文本场景必须能点到）',
    TPL_KEYS.every(k => /https?:\/\//.test(outs[k].plain.join('\n'))),
    TPL_KEYS.filter(k => !/https?:\/\//.test(outs[k].plain.join('\n'))).join(','))
  check('C5b 🚨 plain 里**没有 markdown 星号**（纯文本兜底带 `**` 就是噪音）',
    TPL_KEYS.every(k => !/\*\*/.test(outs[k].plain.join('\n'))),
    TPL_KEYS.filter(k => /\*\*/.test(outs[k].plain.join('\n'))).join(','))
  check('C5c 加粗只出现在 md（标题行要有强调，plain 不要）',
    TPL_KEYS.filter(k => ['plain', 'card', 'daily'].indexOf(k) >= 0)
      .every(k => /\*\*/.test(outs[k].md.join('\n'))))
  check('C6 只有卡片版带摘要行（其他模板是标题流，塞摘要会糊）',
    /技术路线/.test(outs.card.md.join('\n')) && !/技术路线/.test(outs.mini.md.join('\n')))
  check('C7 文艺版 / 科技版 / 日报版 各自的特征串都在（分支真的走到了）',
    /精神食粮/.test(outs.literary.md.join('\n')) &&
    /WECHAT_DIGEST\.exe/.test(outs.tech.md.join('\n')) &&
    /日报/.test(outs.daily.md.join('\n')))
  check('C8 极简版最省字：正文行数 ≤ 其他任一种（「只有标题+链接」的承诺）',
    outs.mini.md.length <= Math.min(...TPL_KEYS.filter(k => k !== 'mini').map(k => outs[k].md.length)),
    'mini=' + outs.mini.md.length)
  check('C9 摘要超长被收边（不能把 120 字摘要整个糊进卡片）',
    (function () {
      const long = [{ id: 'x', title: 'T', url: 'https://a.b/c', cover: '', ts: 0, digest: '啊'.repeat(200) }]
      const r = render('card', long)
      return r.md.join('\n').length < 400
    })())

  // 按钮
  if (sandbox.__kb) {
    const kb = sandbox.__kb(ITEMS, BRAND)
    check('C10 两条 → 两个按钮（每条一个，能分别点开）',
      kb && kb.content.rows.length === 2, 'rows=' + (kb && kb.content.rows.length))
    const many = []
    for (let i = 0; i < 9; i++) many.push({ id: 'k' + i, title: '标题' + i, url: 'https://x.y/' + i, ts: 0 })
    const kb2 = sandbox.__kb(many, BRAND)
    check('C11 🚨 按钮不超过 ' + MAX_BTNS + ' 个（超了整条消息会被平台拒）',
      kb2 && kb2.content.rows.length === MAX_BTNS, 'rows=' + (kb2 && kb2.content.rows.length))
    check('C12 重复 URL 不重复出按钮（同一篇被多次采集 ⇒ 不该占两个按钮位）',
      (function () {
        const dup = [
          { id: '1', title: 'A', url: 'https://same/x', ts: 0 },
          { id: '2', title: 'B', url: 'https://same/x', ts: 0 },
        ]
        const k = sandbox.__kb(dup, BRAND)
        return k && k.content.rows.length === 1
      })())
    check('C13 全是非法 URL ⇒ 不给键盘（宁可没有按钮，也不给坏按钮）',
      sandbox.__kb([{ id: '1', title: 'A', url: 'not-a-url', ts: 0 }], BRAND) === null)
    check('C14 按钮 label 按显示宽度收边（中文标题被截到 14 宽以内）',
      (function () {
        const k = sandbox.__kb([{ id: '1', title: '这是一个非常非常长的公众号文章标题需要被截断掉', url: 'https://x.y/1', ts: 0 }], BRAND)
        const label = k.content.rows[0].buttons[0].render_data.label
        return label.length < 30 && /…$/.test(label)
      })())
  } else {
    check('C10 取到 _subDigestKeyboard', false)
  }
} else {
  check('C1 取到 _subDigestLines', false)
}

/* ══════════════════════════════════════════════════════════════
 * D. 小程序端
 * ══════════════════════════════════════════════════════════════ */
section('=== D. 小程序端（6 选 1 / 字段有定义 / 方法存在 / 样式 / 旧路径未动）===')
check('D1 前端 6 个模板键与云端**逐键一致**（少一个 = 用户选不到；多一个 = 云端回退成默认）',
  (function () {
    const blk = /tplList:\s*\[([\s\S]*?)\],/.exec(idxSrc)
    if (!blk) return false
    const got = [...blk[1].matchAll(/key:\s*'([^']+)'/g)].map(x => x[1])
    return got.length === 6 && TPL_KEYS.every(k => got.indexOf(k) >= 0)
  })())
check('D2 🚫 快捷订阅表单不再内嵌 onMpTplChange 模板 picker（汇总模板改走文章源弹窗 openDigestTpl，见 D4/D5）',
  !/bindtap="onMpTplChange"/.test(idxWxml) && !/onMpTplChange\s*\(/.test(idxSrc))
const submitFn = extractFn(idxSrc, 'submitQuickSubscribe')
check('D3 🚫 快捷订阅提交不再带 digestTpl / 不再有 wechatMp 分支（汇总模板配置已迁出到 wechat/add）',
  !/payload\.digestTpl\s*=/.test(submitFn) &&
  submitFn.indexOf("type === 'wechatMp'") < 0,
  'submitQuickSubscribe 仍含 digestTpl/wechatMp 分支')
check('D4 列表项有「换模板 / 预览」入口（否则加进去就改不了）',
  /openDigestTpl/.test(idxWxml) && /async\s+openDigestTpl|openDigestTpl\(e\)/.test(idxSrc))
check('D5 模板弹窗 6 选 1 + 预览区 + 保存按钮齐全',
  /onTplPick/.test(idxWxml) && /saveDigestTpl/.test(idxWxml) && /tplPreviewBody|tpl-preview-body/.test(idxWxml))
check('D6 🚨 「拉真实最新」是显式点击（**真成本不自动跑**）',
  /onTplPreviewLive/.test(idxWxml) && /live:\s*!!live/.test(idxSrc) &&
  !/loadDigestPreview\(true\)/.test(idxSrc.replace(/onTplPreviewLive[\s\S]{0,200}/, '')))
check('D7 预览失败/为空时**如实提示**，不静默',
  /tplEmpty/.test(idxSrc) && /预览失败|还没有攒到待发内容/.test(idxSrc))
check('D8 弹窗与列表新字段全部在 data 里有定义（漏一个 = 渲染成空且**不报错**）',
  (function () {
    const keys = dataKeysOf(idxSrc)
    const need = ['tplList',
      'tplOpen', 'tplSubId', 'tplKey', 'tplPreview', 'tplFrom', 'tplEmpty', 'tplBusy', 'tplSaving', 'tplHint']
    const miss = need.filter(k => !keys.has(k))
    if (miss.length) console.log('    缺失：' + miss.join(','))
    return miss.length === 0
  })())
check('D9 wxml 绑定的方法在 JS 里**真实存在**（死绑定 = 点了没反应且不报错）',
  (function () {
    const fns = [...idxWxml.matchAll(/bind(?:tap|change)="([A-Za-z_$][A-Za-z0-9_$]*)"/g)]
      .map(m => m[1]).filter(n => /^(on|open|close|save|load|pick|do|submit|toggle|refresh|switch|delete|remove|add|navigate)/.test(n))
    const keys = dataKeysOf(idxSrc)
    const miss = [...new Set(fns)].filter(n => !keys.has(n))
    if (miss.length) console.log('    缺失：' + miss.join(','))
    return miss.length === 0
  })())
check('D10 WXML 用到的 tpl-* / mp-* 类全部在 wxss 里有定义',
  (function () {
    const used = new Set()
    for (const m of idxWxml.matchAll(/class="([^"]*)"/g)) {
      for (const c of String(m[1]).split(/\s+/)) {
        if (/^(tpl-|mp-|item-mp)/.test(c) && !/\{\{/.test(c)) used.add(c)
      }
    }
    const miss = [...used].filter(c => idxWxss.indexOf('.' + c) < 0)
    if (miss.length) console.log('    缺失样式：' + miss.join(','))
    return miss.length === 0
  })())
check('D11 WXML 引用的裸根字段全部有定义',
  (function () {
    const keys = dataKeysOf(idxSrc)
    const miss = wxmlRoots(idxWxml).filter(k => !keys.has(k) && !KW.has(k))
    if (miss.length) console.log('    缺失：' + miss.join(','))
    return miss.length === 0
  })())
check('D12 🚨 B站 / 微博 原路径**未被改动**（UID 输入行 / 识别昵称 / 清空按钮都还在）',
  /onQuickUidInput/.test(idxWxml) && /onQuickResolve/.test(idxWxml) && /onQuickClear/.test(idxWxml) &&
  /addBili\(payload\)/.test(idxSrc) && /addWeibo\(payload\)/.test(idxSrc))
check('D13 列表里把当前模板名显示出来（否则用户不知道自己用的是哪种）',
  /item\.digestTplName/.test(idxWxml))

console.log('\n────────────────────────────────────────')
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail) { console.log('❌ 有 ' + fail + ' 项未通过'); process.exit(1) }
console.log('✅ 全部 ' + pass + ' 项通过')
