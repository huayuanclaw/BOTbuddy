/**
 * QQ 官方 Markdown 子集 → 结构化块（纯函数，无依赖、无 JSX，便于守卫 vm 真跑）
 * ---------------------------------------------------------------------------
 * 依据官方文档「Markdown 消息」支持格式（单聊/群聊自定义 Markdown 已全量开放）：
 *   标题 #~######、加粗 **x** / __x__、斜体 *x* / _x_、加粗斜体 ***x***、
 *   删除线 ~~x~~、行内代码 `x`、链接 [t](url) 与 <https://…> 自动链接、
 *   图片 ![alt](url)（可带 #宽 #高 尺寸后缀）、有序/无序列表（缩进即嵌套）、
 *   块引用 >、水平分割线（三连星号 / 三连减号 / 三连下划线）、空行分段、\u200B 占位空行。
 *
 * 🚨 为什么需要它：消息页气泡原先直接用 `previewOf()`（把 `\s+` 压成单个空格），
 *    那是给「左栏会话摘要」用的口径。拿它渲染正文 ⇒ 换行、引用、列表全部丢失，
 *    整段被压成一行，和 QQ 里看到的完全不是一条消息（用户截图对比即此问题）。
 *    正文必须走本文件解析，摘要继续用 previewOf，两者口径不混用。
 */

export type MdRun =
  | { t: 'text'; v: string }
  | { t: 'b'; v: string }
  | { t: 'i'; v: string }
  | { t: 'bi'; v: string }
  | { t: 's'; v: string }
  | { t: 'code'; v: string }
  | { t: 'link'; v: string; href: string }
  | { t: 'img'; v: string; src: string }

export type MdBlock =
  | { type: 'p'; lines: MdRun[][] }
  | { type: 'h'; level: number; runs: MdRun[] }
  | { type: 'quote'; lines: MdRun[][] }
  | { type: 'ul'; items: { depth: number; runs: MdRun[] }[] }
  | { type: 'ol'; items: { depth: number; index: number; runs: MdRun[] }[] }
  | { type: 'hr' }
  | { type: 'code'; lang: string; text: string }

/** 零宽空格 / 全角空格：QQ 用它撑空行，不能当成有内容的行。 */
const BLANK_RE = /^[\s\u200B\u3000]*$/
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/
const H_RE = /^(#{1,6})\s+(.*)$/
const UL_RE = /^(\s*)[-*+]\s+(.*)$/
const OL_RE = /^(\s*)(\d{1,3})[.)]\s+(.*)$/
const FENCE_RE = /^\s*```(.*)$/

function isBlank(line: string): boolean {
  return BLANK_RE.test(line)
}

/** 缩进 → 层级（官方：4 空格一层；这里 2 空格也算，宽松些） */
function depthOf(indent: string): number {
  const n = String(indent || '').replace(/\t/g, '    ').length
  return Math.max(0, Math.min(3, Math.floor(n / 2)))
}

/** 行内解析：把一行文本拆成若干样式 run。不吞字符、不抛异常。 */
export function parseInline(line: string): MdRun[] {
  const src = String(line == null ? '' : line)
  const out: MdRun[] = []
  let buf = ''
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = '' } }
  let i = 0
  while (i < src.length) {
    const rest = src.slice(i)
    let m: RegExpMatchArray | null = null

    // 图片 ![alt](url) —— 必须在链接之前判，否则 ![...] 会被当普通链接
    m = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:[^)]*)\)/)
    if (m) { flush(); out.push({ t: 'img', v: m[1] || '', src: m[2] }); i += m[0].length; continue }

    // 链接 [文字](url)
    m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:[^)]*)\)/)
    if (m) { flush(); out.push({ t: 'link', v: m[1], href: m[2] }); i += m[0].length; continue }

    // 自动链接 <https://…>
    m = rest.match(/^<((?:https?):\/\/[^\s>]+)>/i)
    if (m) { flush(); out.push({ t: 'link', v: m[1], href: m[1] }); i += m[0].length; continue }

    // 行内代码 `x`（先于所有 * 类样式，代码里不该再解析样式）
    m = rest.match(/^`([^`]+)`/)
    if (m) { flush(); out.push({ t: 'code', v: m[1] }); i += m[0].length; continue }

    // 加粗斜体 ***x*** / ___x___
    m = rest.match(/^(?:\*\*\*|___)(\S(?:[\s\S]*?\S)?)(?:\*\*\*|___)/)
    if (m) { flush(); out.push({ t: 'bi', v: m[1] }); i += m[0].length; continue }

    // 加粗 **x** / __x__
    m = rest.match(/^(?:\*\*|__)(\S(?:[\s\S]*?\S)?)(?:\*\*|__)/)
    if (m) { flush(); out.push({ t: 'b', v: m[1] }); i += m[0].length; continue }

    // 删除线 ~~x~~
    m = rest.match(/^~~(\S(?:[\s\S]*?\S)?)~~/)
    if (m) { flush(); out.push({ t: 's', v: m[1] }); i += m[0].length; continue }

    // 斜体 *x* / _x_：中文语境里 * 常做强调符号，要求紧贴非空白，避免误吞
    m = rest.match(/^(?:\*|_)([^\s*_](?:[^*_\n]*?[^\s*_])?)(?:\*|_)/)
    if (m) { flush(); out.push({ t: 'i', v: m[1] }); i += m[0].length; continue }

    buf += src[i]
    i += 1
  }
  flush()
  return out
}

/**
 * 正文 → 块数组。
 * 空行分段（连续空行只算一次），块内单换行保留为软换行（渲染成 <br>）。
 */
export function parseMarkdown(text: string): MdBlock[] {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const blocks: MdBlock[] = []
  let i = 0
  const pushLine = (block: any, line: string) => { block.lines.push(parseInline(line)) }

  while (i < lines.length) {
    const line = lines[i]

    // 围栏代码块
    const f = line.match(FENCE_RE)
    if (f) {
      const lang = String(f[1] || '').trim()
      const body: string[] = []
      i += 1
      while (i < lines.length && !FENCE_RE.test(lines[i])) { body.push(lines[i]); i += 1 }
      i += 1 // 跳过收尾围栏（缺失也照样收口，不吞后续内容）
      blocks.push({ type: 'code', lang, text: body.join('\n') })
      continue
    }

    if (isBlank(line)) { i += 1; continue }

    // 分割线（*** 与 *斜体* 不冲突：这里要求整行只有 3 个以上同类符号）
    if (HR_RE.test(line.trim())) { blocks.push({ type: 'hr' }); i += 1; continue }

    // 标题
    const h = line.match(H_RE)
    if (h) { blocks.push({ type: 'h', level: h[1].length, runs: parseInline(h[2]) }); i += 1; continue }

    // 引用（连续 > 行合成一块；尾部空引用行丢掉，免得气泡底部多一道空行）
    if (/^\s*>\s?/.test(line)) {
      const q: { type: 'quote'; lines: MdRun[][] } = { type: 'quote', lines: [] }
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        pushLine(q, lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      while (q.lines.length && q.lines[q.lines.length - 1].length === 0) q.lines.pop()
      if (q.lines.length) blocks.push(q)
      continue
    }

    // 列表（有序 / 无序各自成块；同块内可混排缩进层级）
    const isUl = UL_RE.test(line)
    const isOl = OL_RE.test(line)
    if (isUl || isOl) {
      const kind = isUl ? 'ul' : 'ol'
      const items: any[] = []
      while (i < lines.length) {
        const cur = lines[i]
        const u = cur.match(UL_RE)
        const o = cur.match(OL_RE)
        if (!u && !o) break
        if (u) items.push({ depth: depthOf(u[1]), runs: parseInline(u[2]) })
        else items.push({ depth: depthOf(o[1]), index: Number(o[2]) || items.length + 1, runs: parseInline(o[3]) })
        i += 1
      }
      // 混排（- 与 1. 交替）按首个项目定块类型，序号仍保留各自数字
      blocks.push({ type: kind as 'ul' | 'ol', items } as MdBlock)
      continue
    }

    // 普通段落：直到空行 / 下一个块级标记
    const p: { type: 'p'; lines: MdRun[][] } = { type: 'p', lines: [] }
    while (i < lines.length) {
      const cur = lines[i]
      if (isBlank(cur)) break
      if (FENCE_RE.test(cur) || HR_RE.test(cur.trim()) || H_RE.test(cur) || /^\s*>\s?/.test(cur) ||
        UL_RE.test(cur) || OL_RE.test(cur)) break
      pushLine(p, cur)
      i += 1
    }
    // 🚨 兜底：正常路径下段落至少吃掉一行；万一某行同时被上面的分支「排除」又不属于
    //    任何块级标记（例如将来改了判据），这里必须强行消费一行，否则外层 while 原地打转 = 死循环。
    if (!p.lines.length) { pushLine(p, lines[i]); i += 1 }
    if (p.lines.length) blocks.push(p)
  }
  return blocks
}

/* ───────────────────────── 键盘（内联按钮） ───────────────────────── */

export type KbButton = { id: string; label: string; data: string; type: number; url: string; enter: boolean }

/**
 * 从消息记录里的 keyboard 取出按钮矩阵（行 → 按钮）。
 * 兼容三种形态：① 官方 `{content:{rows:[{buttons:[…]}]}}` ② 简写 `[[{label,data}]]`
 * ③ 扁平 `[{label,data}]`（误传）。取不到一律返回 []，绝不让气泡崩。
 */
export function keyboardRowsOf(kb: any): KbButton[][] {
  if (!kb) return []
  let rows: any[] = []
  if (Array.isArray(kb)) rows = kb
  else if (kb.content && Array.isArray(kb.content.rows)) rows = kb.content.rows
  else if (Array.isArray(kb.rows)) rows = kb.rows
  else return []

  // 扁平按钮数组（每个元素是按钮而非行）→ 每行 3 个
  const flat = rows.length > 0 && rows.every((r: any) => r && typeof r === 'object' && !Array.isArray(r) && !Array.isArray(r.buttons))
  if (flat) {
    const chunked: any[] = []
    for (let i = 0; i < rows.length; i += 3) chunked.push(rows.slice(i, i + 3))
    rows = chunked
  }

  const out: KbButton[][] = []
  for (const row of rows) {
    const btns = Array.isArray(row) ? row : (Array.isArray((row || {}).buttons) ? row.buttons : [])
    const line: KbButton[] = []
    for (const b of btns) {
      if (!b || typeof b !== 'object') continue
      const rd = b.render_data || {}
      const ac = b.action || {}
      const label = String(rd.label != null ? rd.label : (b.label != null ? b.label : '')).trim()
      if (!label) continue
      const data = String(ac.data != null ? ac.data : (b.data != null ? b.data : ''))
      const type = Number(ac.type != null ? ac.type : (b.type != null ? b.type : 2))
      // 链接按钮：官方把地址放在 data（type=0）
      const url = type === 0 ? (/^https?:\/\//i.test(data) ? data : '') : ''
      line.push({
        id: String(b.id || ''),
        label,
        data,
        type: Number.isFinite(type) ? type : 2,
        url,
        enter: ac.enter !== false
      })
    }
    if (line.length) out.push(line)
  }
  return out
}

/** 气泡正文是否该走 Markdown 渲染（富媒体/卡片/输入中走各自的占位口径）。 */
export function isRichTextMsg(m: any): boolean {
  if (!m) return false
  const t = String(m.msgType || '')
  if (t === 'media' || t === 'card' || t === 'input' || t === 'image') return false
  return !!String(m.content || '').trim()
}
