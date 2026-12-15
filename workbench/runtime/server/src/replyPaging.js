'use strict'
// QQ 长内容「分页 / 展开 / 返回」统一真源（主程序侧，非插件）。
//
// 目标：内容过多、一屏放不下时，所有文件夹插件给出**完全一致**的四个按钮与行为：
//   ⬅️ 上一页 ｜ 下一页 ➡️ ｜ 📄 显示全部内容 ｜ 🔙 返回菜单
// 放在桥接层而不是各插件里，是为了「一次实现、全部功能共用」，避免每个插件各写一套
// 键盘 / 口令 / 屏号文案导致样式漂移（用户明确要求行为与样式一致）。
//
// 边界（如实写明，不假装做得到）：
//   · QQ 单条 Markdown 消息有长度上限，91 条解梦全文不可能塞进一条消息。
//     「显示全部内容」= 切到无省略的完整原文视图（不再只列前几条 / 前几行），
//     仍按屏承载，用「上一页 / 下一页」逐屏看完全部；绝不中途丢弃后半段，
//     也绝不再出现「已按上限截取」「可在插件中心查看」这类把内容藏起来的话。
//   · 翻页 / 展开只从内存会话缓存取已生成的正文，**不重新执行插件、不重复真调上游**，
//     随机类插件（毒鸡汤、星座）翻页时内容不会变，也不会多扣一次调用。
//   · 会话按 {botAppId, groupOpenid|openid} 隔离，绝不跨账号 / 跨用户串内容；
//     TTL + 条数上限双保险，缓存不存在或过期一律不认领，放行给原回复链（fail-closed）。
//   · 「返回菜单」的 data 用既有口令「帮助」：静态命令层已实现回主菜单，
//     本模块不重复造菜单，也不把菜单内容硬编码进缓存。

const SCREEN_MAX = 1500          // 默认每屏字符预算，留余量给屏号 / 键盘
const MAX_SCREENS = 40           // 单会话最多屏数，防异常长文本撑爆内存
const TTL_MS = 10 * 60 * 1000   // 会话 10 分钟过期
const MAX_SESSIONS = 400         // 全局会话条数上限

const CMD_PREV = '上一页'
const CMD_NEXT = '下一页'
const CMD_SHOW_ALL = '显示全部内容'
const CMD_COLLAPSE = '收起内容'
const CMD_MENU = '帮助'           // 静态命令层的回主菜单口令

const LABEL_PREV = '⬅️ 上一页'
const LABEL_NEXT = '下一页 ➡️'
const LABEL_SHOW_ALL = '📄 显示全部内容'
const LABEL_COLLAPSE = '📄 收起内容'
const LABEL_MENU = '🔙 返回菜单'

// 统一口令：只有精确命中才认领，绝不劫持「下一页是什么」这类闲聊。
function parseNav(text) {
  const t = String(text == null ? '' : text).trim()
  if (t === CMD_PREV) return { kind: 'prev' }
  if (t === CMD_NEXT) return { kind: 'next' }
  if (t === CMD_SHOW_ALL) return { kind: 'showAll' }
  if (t === CMD_COLLAPSE) return { kind: 'collapse' }
  return null
}

// 屏号尾注：纯中文，不含接口编号 / 英文字段 / 插件目录名。
function screenNote(index, total, expanded) {
  if (total <= 1) return ''
  const head = expanded ? '完整内容 · 第 ' : '第 '
  const no = (index + 1) + ' / ' + total + ' 屏'
  let hint
  if (index === 0) hint = '点「下一页」继续看'
  else if (index >= total - 1) hint = '已到最后一屏'
  else hint = '点「上一页」「下一页」翻看'
  return '\n\n（' + head + no + ' · ' + hint + '）'
}

// 按「整行」分屏：正文里常有 [标题](url)，按字符硬切会留下半截 Markdown 链接，
// 导致整条消息语法损坏。只有单行本身超过预算时才退化为字符切分，绝不产出半截链接。
function splitScreens(text, max) {
  const src = String(text == null ? '' : text).trim()
  if (!src) return ['']
  const budget = Math.max(200, Math.min(SCREEN_MAX, Number(max) || SCREEN_MAX))
  const limit = budget - 48 // 预留屏号尾注
  const lines = src.split('\n')
  const out = []
  let buf = []
  let used = 0
  const flush = () => {
    if (!buf.length) return
    out.push(buf.join('\n'))
    buf = []
    used = 0
    if (out.length >= MAX_SCREENS) return true
    return false
  }
  for (const line of lines) {
    const cost = line.length + 1
    if (cost > limit) {
      if (flush()) break
      const chunks = []
      for (let i = 0; i < line.length; i += limit) chunks.push(line.slice(i, i + limit))
      for (let k = 0; k < chunks.length - 1; k++) {
        if (out.length >= MAX_SCREENS) break
        out.push(chunks[k])
      }
      const last = chunks[chunks.length - 1] || ''
      if (last) { buf = [last]; used = last.length + 1 }
      continue
    }
    if (buf.length && used + cost > limit) {
      if (flush()) break
    }
    buf.push(line)
    used += cost
  }
  if (out.length < MAX_SCREENS) flush()
  if (!out.length) out.push(src.slice(0, limit))
  return out.slice(0, MAX_SCREENS)
}

// 统一键盘：固定 2 行 4 钮，顺序 / 文案 / 布局对所有功能完全一致。
// 插件自带的键盘（如星座周期切换）挂在上面，最多保留 3 行，总行数不超过 QQ 的 5 行上限。
function navKeyboard(o) {
  const expanded = !!(o && o.expanded)
  return [
    [
      { label: LABEL_PREV, data: CMD_PREV },
      { label: LABEL_NEXT, data: CMD_NEXT }
    ],
    [
      {
        label: expanded ? LABEL_COLLAPSE : LABEL_SHOW_ALL,
        data: expanded ? CMD_COLLAPSE : CMD_SHOW_ALL
      },
      { label: LABEL_MENU, data: CMD_MENU }
    ]
  ]
}

function mergeKeyboard(pluginKeyboard, o) {
  const base = Array.isArray(pluginKeyboard)
    ? pluginKeyboard.filter(row => Array.isArray(row) && row.length).slice(0, 3)
    : []
  return base.concat(navKeyboard(o)).slice(0, 5)
}

// ── 会话缓存：按 {botAppId, 群/单聊目标} 隔离 ────────────────────────────
const sessions = new Map()

function keyOf(ctx) {
  const c = ctx || {}
  const bot = String(c.botAppId || '')
  const who = String(c.groupOpenid || c.openid || '')
  if (!bot || !who) return ''
  return bot + '|' + who
}

function prune() {
  const now = Date.now()
  for (const [k, v] of sessions) {
    if (!v || now - v.at > TTL_MS) sessions.delete(k)
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value
    if (oldest == null) break
    sessions.delete(oldest)
  }
}

function save(ctx, session) {
  const k = keyOf(ctx)
  if (!k) return false
  prune()
  sessions.set(k, Object.assign({ at: Date.now() }, session))
  return true
}

function load(ctx) {
  const k = keyOf(ctx)
  if (!k) return null
  const s = sessions.get(k)
  if (!s) return null
  if (Date.now() - s.at > TTL_MS) {
    sessions.delete(k)
    return null
  }
  return s
}

function clear(ctx) {
  const k = keyOf(ctx)
  if (k) sessions.delete(k)
}

// 取某一屏：越界钳到合法范围（最后一屏继续点「下一页」不会突然跳回开头）。
function viewOf(session, expanded, page) {
  const wantFull = !!expanded && Array.isArray(session.full) && session.full.length
  const screens = wantFull ? session.full : session.brief
  const total = Math.max(1, (screens && screens.length) || 1)
  let i = Number(page)
  if (!Number.isFinite(i) || i < 0) i = 0
  if (i > total - 1) i = total - 1
  const body = (screens && screens[i]) || ''
  // 屏号标注用 expanded 而不是 wantFull：没有独立完整视图的插件（本来就无省略），
  // 点「显示全部内容」后同样给出明确的「完整内容」反馈，四钮行为对所有功能一致。
  return {
    text: body + screenNote(i, total, !!expanded),
    page: i,
    total,
    expanded: !!expanded
  }
}

// 一次会话的完整快照，供 resolve 写入缓存。
function makeSession(o) {
  const x = o || {}
  return {
    brief: Array.isArray(x.brief) && x.brief.length ? x.brief : [''],
    full: Array.isArray(x.full) && x.full.length ? x.full : null,
    pluginId: String(x.pluginId || ''),
    pluginKeyboard: Array.isArray(x.pluginKeyboard) ? x.pluginKeyboard : [],
    expanded: false,
    page: 0
  }
}

module.exports = {
  parseNav, screenNote, splitScreens, navKeyboard, mergeKeyboard, viewOf,
  makeSession, save, load, clear, keyOf,
  CMD_PREV, CMD_NEXT, CMD_SHOW_ALL, CMD_COLLAPSE, CMD_MENU,
  LABEL_PREV, LABEL_NEXT, LABEL_SHOW_ALL, LABEL_COLLAPSE, LABEL_MENU,
  SCREEN_MAX, MAX_SCREENS, TTL_MS, MAX_SESSIONS
}
