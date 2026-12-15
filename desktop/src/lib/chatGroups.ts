// 单聊对象分组（QQ 式「好友分组」）——纯函数 + 本地持久化。
//
// 设计口径（与后端无关，纯展示层）：
//   · 分组只影响左侧列表的组织方式，不改变任何推送 / 发送口径；
//   · 「默认分组」永远存在且不可删除：未显式归组的好友都落在它下面，
//     这样新联系人一出现就可见，不会因为「没分组」而从列表里消失；
//   · 归属按 openid（唯一真值），分组名可重复但不参与判权；
//   · 存储损坏 / 版本不符一律回退空结构，绝不因脏数据把好友列表清空。
//
// 🚨 这些函数会被守卫脚本用 vm 真跑（含变异翻红），保持无副作用、无 DOM 依赖。

export const DEFAULT_GROUP_ID = 'default'
export const DEFAULT_GROUP_NAME = '我的好友'
export const STORE_KEY = 'bb_chat_groups_v1'

export interface ChatGroup { id: string; name: string }
export interface ChatGroupStore {
  groups: ChatGroup[]          // 只存自定义分组（默认分组由代码派生，不落库）
  assign: Record<string, string>  // openid -> groupId
}

export interface PeerLike {
  openid: string
  name?: string
  avatar?: string
  lastTime?: string
  preview?: string
  unread?: number
}

export interface PeerSection { id: string; name: string; peers: PeerLike[] }

export function emptyStore(): ChatGroupStore {
  return { groups: [], assign: {} }
}

function safeName(v: any): string {
  const s = String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').trim()
  return s.slice(0, 20)
}

function safeId(v: any): string {
  const s = String(v == null ? '' : v).trim()
  return /^[A-Za-z0-9_-]{1,40}$/.test(s) ? s : ''
}

/** 反序列化：任何异常都回退空结构（不抛错、不清好友）。 */
export function normalizeStore(raw: any): ChatGroupStore {
  let obj = raw
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw) } catch (e) { return emptyStore() }
  }
  if (!obj || typeof obj !== 'object') return emptyStore()
  const seen: Record<string, boolean> = {}
  const groups: ChatGroup[] = []
  const list = Array.isArray(obj.groups) ? obj.groups : []
  for (const g of list) {
    const id = safeId(g && g.id)
    // 默认分组由代码派生，落库里的同名 id 一律丢弃，避免「两个我的好友」
    if (!id || id === DEFAULT_GROUP_ID || seen[id]) continue
    const name = safeName(g && g.name)
    if (!name) continue
    seen[id] = true
    groups.push({ id, name })
  }
  const assign: Record<string, string> = {}
  const src = obj.assign && typeof obj.assign === 'object' ? obj.assign : {}
  for (const k in src) {
    const oid = String(k || '').trim()
    const gid = safeId(src[k])
    // 指向已删除 / 未知分组的归属直接丢弃（回落到默认分组）
    if (!oid || !gid || !seen[gid]) continue
    assign[oid] = gid
  }
  return { groups, assign }
}

/** 读取 localStorage；无值 / 损坏 / 无 window 时给空结构。 */
export function loadStore(): ChatGroupStore {
  try {
    if (typeof localStorage === 'undefined') return emptyStore()
    return normalizeStore(localStorage.getItem(STORE_KEY))
  } catch (e) { return emptyStore() }
}

export function saveStore(store: ChatGroupStore): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(STORE_KEY, JSON.stringify(normalizeStore(store)))
    return true
  } catch (e) { return false }
}

/** 新建分组；重名返回 null（调用方提示，不静默生成两个同名分组）。 */
export function addGroup(store: ChatGroupStore, name: string): ChatGroupStore | null {
  const nm = safeName(name)
  if (!nm) return null
  const s = normalizeStore(store)
  if (nm === DEFAULT_GROUP_NAME) return null
  if (s.groups.some(g => g.name === nm)) return null
  const id = 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
  return { groups: s.groups.concat([{ id, name: nm }]), assign: { ...s.assign } }
}

/** 重命名分组（默认分组不可改名）。 */
export function renameGroup(store: ChatGroupStore, id: string, name: string): ChatGroupStore | null {
  const s = normalizeStore(store)
  const nm = safeName(name)
  if (!nm || id === DEFAULT_GROUP_ID) return null
  if (!s.groups.some(g => g.id === id)) return null
  if (s.groups.some(g => g.name === nm && g.id !== id)) return null
  return { groups: s.groups.map(g => (g.id === id ? { id, name: nm } : g)), assign: { ...s.assign } }
}

/** 删除分组：组内好友回落到默认分组（绝不因为删分组而丢好友）。 */
export function removeGroup(store: ChatGroupStore, id: string): ChatGroupStore {
  const s = normalizeStore(store)
  if (!id || id === DEFAULT_GROUP_ID) return s
  const assign: Record<string, string> = {}
  for (const oid in s.assign) {
    if (s.assign[oid] === id) continue
    assign[oid] = s.assign[oid]
  }
  return { groups: s.groups.filter(g => g.id !== id), assign }
}

/** 把某个好友移到指定分组；gid 为空 / 默认分组 = 移回默认。 */
export function movePeer(store: ChatGroupStore, openid: string, gid: string): ChatGroupStore {
  const s = normalizeStore(store)
  const oid = String(openid || '').trim()
  if (!oid) return s
  const assign = { ...s.assign }
  const target = safeId(gid)
  if (!target || target === DEFAULT_GROUP_ID || !s.groups.some(g => g.id === target)) delete assign[oid]
  else assign[oid] = target
  return { groups: s.groups.slice(), assign }
}

/** 时间戳归一（字符串 / 数字 / Date 都能比大小）。 */
function tsOf(v: any): number {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000
  const n = new Date(v).getTime()
  return Number.isFinite(n) ? n : 0
}

/** 搜索：昵称包含，或 openid 尾号包含（方便按尾号找「QQ用户·87E3」）。 */
export function filterPeers(peers: PeerLike[], q: string): PeerLike[] {
  const kw = String(q || '').trim().toLowerCase()
  const list = Array.isArray(peers) ? peers : []
  if (!kw) return list.slice()
  return list.filter(p => {
    const name = String((p && p.name) || '').toLowerCase()
    const oid = String((p && p.openid) || '').toLowerCase()
    return name.indexOf(kw) >= 0 || oid.indexOf(kw) >= 0 || oid.slice(-6).indexOf(kw) >= 0
  })
}

/**
 * 组织成 QQ 式分组列表：
 *   默认分组排第一（永远渲染，即使为空 —— 用户拖人进来才有落点），
 *   自定义分组按创建顺序；组内按最近互动时间倒序。
 *   已删除 / 未知分组的归属回落到默认分组。
 */
export function buildSections(peers: PeerLike[], store: ChatGroupStore): PeerSection[] {
  const s = normalizeStore(store)
  const list = (Array.isArray(peers) ? peers : []).filter(p => p && String(p.openid || '').trim())
  const buckets: Record<string, PeerLike[]> = { [DEFAULT_GROUP_ID]: [] }
  for (const g of s.groups) buckets[g.id] = []
  for (const p of list) {
    const gid = s.assign[String(p.openid)]
    const key = gid && buckets[gid] ? gid : DEFAULT_GROUP_ID
    buckets[key].push(p)
  }
  const sortPeers = (arr: PeerLike[]) => arr.slice().sort((a, b) => tsOf(b.lastTime) - tsOf(a.lastTime))
  const out: PeerSection[] = [{ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME, peers: sortPeers(buckets[DEFAULT_GROUP_ID]) }]
  for (const g of s.groups) out.push({ id: g.id, name: g.name, peers: sortPeers(buckets[g.id]) })
  return out
}

/** 分组展示计数（QQ 列表右侧的 12/26 式数字，这里只给「本组好友数」）。 */
export function sectionCounts(sections: PeerSection[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of sections || []) out[s.id] = (s.peers || []).length
  return out
}

/** 未读数：最后一次「我方发出」之后的入站条数（没有出站则全部算未读）。 */
export function unreadOf(messages: any[]): number {
  const list = Array.isArray(messages) ? messages : []
  let n = 0
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (!m) continue
    if (m.direction === 'out') break
    if (m.direction === 'in') n++
  }
  return n
}

/** 聊天区时间分隔：相邻消息间隔超过 5 分钟才插一条时间（QQ 行为）。 */
export function needTimeDivider(prev: any, cur: any, gapMs?: number): boolean {
  const gap = Number(gapMs) > 0 ? Number(gapMs) : 5 * 60 * 1000
  const a = tsOf(prev && (prev.time || prev._time))
  const b = tsOf(cur && (cur.time || cur._time))
  if (!b) return false
  if (!a) return true
  return b - a >= gap
}

/** 被动回复窗口内的最后一条入站消息（60 分钟 / 群聊 5 分钟由调用方传参）。 */
export function passiveCandidate(messages: any[], windowMs: number, now?: number): any {
  const list = Array.isArray(messages) ? messages : []
  const cur = Number(now) || Date.now()
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (!m || m.direction !== 'in') continue
    const id = String(m.srcMsgId || m.msgId || m.id || '').trim()
    const t = tsOf(m.time || m._time || m.receiveTime)
    if (!id || !t) continue
    if (cur - t <= windowMs) return m
    return null
  }
  return null
}

/** 会话预览文案：富媒体 / 卡片按类型给中文占位，不裸露 msgType 数字。 */
export function previewOf(m: any): string {
  if (!m) return ''
  const t = String(m.msgType || '')
  const text = String(m.content || '').replace(/\s+/g, ' ').trim()
  if (m.imageUrl) return '[图片]' + (text ? ' ' + text : '')
  if (t === 'media' || /^\[富媒体\]/.test(text)) return text || '[富媒体]'
  if (t === 'card') return '[图文卡片] ' + text
  if (t === 'input') return '[输入中]'
  if (t === 'stream') return text || '[流式消息]'
  return text
}

/** 短时间：今天只给 HH:mm，其余给 MM-DD。 */
export function shortClock(v: any, now?: number): string {
  const t = tsOf(v)
  if (!t) return ''
  const d = new Date(t)
  const n = new Date(Number(now) || Date.now())
  const p = (x: number) => String(x).padStart(2, '0')
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) {
    return p(d.getHours()) + ':' + p(d.getMinutes())
  }
  return p(d.getMonth() + 1) + '-' + p(d.getDate())
}
