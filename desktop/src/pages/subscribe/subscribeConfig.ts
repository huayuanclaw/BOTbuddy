/**
 * 订阅中心 · 单一配置源
 * ------------------------------------------------------------------
 * 参照小程序 miniprogram/pages/subscribe/index/index.js 的 data 常量、
 * index.wxml 的区块层级，以及 utils/constants.js / data/daily-modules.js
 * 「同一张表只维护一份」的收敛方式。
 *
 * 🚨 本文件只放常量 + 纯函数：不引 React / DOM / 后端 api。
 *    守卫 verify-subscribe-center-ui.js 会用 TypeScript transpileModule
 *    转成 CommonJS 后在 vm 里真跑这里的纯函数（不是拿副本自判）。
 * 🚨 所有 action 名必须与 server/src/actions/subscribe.js 已登记的完全一致，
 *    本页不新增后端接口，也不直连数据库。
 */

// ── ① 推送目标类型（参考 wxml .group-picker 第一格）──
export interface SubTargetTypeOption { label: string; value: 'group' | 'channel' | 'c2c' }
export const SUB_TARGET_TYPES: SubTargetTypeOption[] = [
  { label: 'QQ群', value: 'group' },
  { label: 'QQ频道', value: 'channel' },
  // 私聊：个人用户订阅推送（候选来自 c2c_history，与关键词订阅共用 task/c2c_targets）
  { label: 'QQ私聊', value: 'c2c' }
]

// ── ①b 「全部群聊 / 全部私聊」哨兵（与后端 server/src/allTargets.js 的 ALL_KEY 同口径）──
// 🚨 动态展开：哨兵只在推送那一刻展开为当前真实名单（不是快照），新增群/私聊用户无需重配。
export const ALL_TARGET_KEY = '__all__'
export const ALL_GROUP_LABEL = '全部群聊'
export const ALL_C2C_LABEL = '全部私聊'

/** 目标 id 是否为「全部」哨兵。 */
export function isAllTarget(id: any): boolean {
  return String(id == null ? '' : id).trim() === ALL_TARGET_KEY
}
/** 该目标类型的「全部」展示文案；channel 不支持「全部」（QQ 限制子频道主动推送）。 */
export function allTargetLabel(type: string): string {
  return type === 'c2c' ? ALL_C2C_LABEL : (type === 'group' ? ALL_GROUP_LABEL : '')
}
/**
 * 给候选列表前置一个「全部」虚拟项（群 / 私聊各一个）。
 * 返回新数组不改入参；value 用哨兵，label 用统一文案。
 */
export function withAllOption(rows: any[], type: string): any[] {
  const list = Array.isArray(rows) ? rows.slice() : []
  if (type !== 'group' && type !== 'c2c') return list
  const label = allTargetLabel(type)
  if (list.some((x: any) => String(x && x.id) === ALL_TARGET_KEY)) return list
  return [{ id: ALL_TARGET_KEY, name: label }].concat(list)
}

// ── ② 订阅类型：图标 / 名称 / 页签（参考 wxml .tab-bar 与列表项）──
export const SUB_TYPE_LABELS: Record<string, string> = {
  bilibili: 'B站UP主',
  weibo: '微博博主',
  wechatMp: '公众号'
}
export const SUB_TYPE_ICONS: Record<string, string> = {
  bilibili: 'video2',
  wechatMp: 'news',
  weibo: 'globe'
}
export interface SubTab { key: string; label: string; icon?: string; onlyIfData?: boolean }
export const SUB_TABS: SubTab[] = [
  { key: 'all', label: '全部', icon: 'list' },
  { key: 'bilibili', label: 'B站', icon: 'video2' },
  // 微博入口已下线，但存量订阅必须仍可查看/删除 ⇒ 计数 > 0 才显示这个页签
  { key: 'weibo', label: '微博', icon: 'globe', onlyIfData: true },
  { key: 'wechatMp', label: '公众号', icon: 'news' }
]

// ── ③ 每日汇总模板（6 选 1，键与云端 DIGEST_TPLS 同口径）──
export interface DigestTemplate { key: string; icon: string; name: string; desc: string }
export const DIGEST_TEMPLATES: DigestTemplate[] = [
  { key: 'plain', icon: 'file', name: '简约版', desc: '纯文字，极简清爽' },
  { key: 'card', icon: 'image', name: '卡片版', desc: '带封面与摘要，视觉强' },
  { key: 'daily', icon: 'news', name: '日报版', desc: '分组编号，像报纸' },
  { key: 'literary', icon: 'ai', name: '文艺版', desc: '留白排版，有诗意' },
  { key: 'tech', icon: 'commands', name: '科技版', desc: '终端风，极客感' },
  { key: 'mini', icon: 'dot', name: '极简版', desc: '只有标题+链接' }
]

// ── ④ 快捷订阅（参考 wxml .kb-card）──
export const QUICK_UID_MIN = 4     // 少于此位数视为「还没输完」，不炸红提示
export const QUICK_UID_MAX = 12    // 输入框最多位数
export const QUICK_PLATFORM = { label: 'B站', icon: 'video2', value: 'bilibili' }

// ── ⑤ 频道目标限制（参考 PUSHABLE / CHAN_TIP）──
// QQ 只为文字子频道(0)与论坛子频道(10007)开放主动推送接口，选其它类型到点必然失败。
export const PUSHABLE_CHANNEL_TYPES = [0, 10007]
export const CHANNEL_TIP = 'QQ 限制：每个频道每天最多推 2 个子频道、每个子频道每天 ≤20 条主动消息，且主动消息需先通过 QQ 安全审核才会出现在子频道里。'
export const CHANNEL_EMPTY_TIP = '当前机器人没有可推送的子频道（仅「文字」「论坛」支持）：请先到「频道管理」点「同步频道」'

// ── ⑥ 后端 action 契约清单（全部是既有接口）──
// 🚨 页面调用点保留 action 字面量：既有守卫 verify-desktop-p5.js 要静态核对
//    「读操作走 call / 写操作走 callAuto」，改成常量引用会让那条守卫过期。
//    本清单供 verify-subscribe-center-ui.js 做**双向校验**：
//      ① 每个名字都在后端已登记；② 页面里出现的每个字面量都在本清单里
//    ⇒ 配置 ↔ 实现不会漂移，也不必改动任何既有守卫。
export const SUB_ACTIONS = {
  list: 'subscribe/list',
  toggle: 'subscribe/toggle',
  remove: 'subscribe/delete',
  resolve: 'subscribe/resolve',
  addBili: 'subscribe/add_bili',
  addWeibo: 'subscribe/add_weibo',
  mpCfgGet: 'subscribe/wechatmp_cfg_get',
  mpCfgSet: 'subscribe/wechatmp_cfg_set',
  digestTpls: 'subscribe/digest_tpls',
  digestPreview: 'subscribe/digest_preview',
  digestTplSet: 'subscribe/digest_tpl_set',
  groupList: 'group/list',
  channelList: 'channel/list'
}

// ── ⑦ 页面入口配置：已下线（2026-11-19）──
// 原 SUB_FLOW_ENTRIES（公众号/关键词两行式入口）与 SUB_ENTRY_GROUPS（定时推送/被动能力分组）
// 与左侧栏 SubNav 完全重复，已整块移除：五个子页统一走左侧栏导航，
// 链接解析由后台管理侧栏承载。子页目标上下文由 shared.tsx 的 getLastTarget 本地记忆承接。

// ══════════════════════════════════════════════════════════════════
// 纯函数（无 this、无状态 ⇒ 守卫可单独真跑）
// ══════════════════════════════════════════════════════════════════

export interface SubTarget { type: 'group' | 'channel' | 'c2c'; id: string; label: string }

export interface ChannelRow {
  id: string
  name: string
  guildId: string
  guildName: string
  type: number
  typeName: string
  label: string
}

/** channel/list → 只保留「本机器人可主动推送」的子频道（后端同源口径）。 */
export function normalizeChannels(rows: any[]): ChannelRow[] {
  const input = Array.isArray(rows) ? rows : []
  const out: ChannelRow[] = []
  const seen: Record<string, boolean> = {}
  for (const r of input) {
    if (!r || !r.id || !r.guildId) continue
    if (String(r.type) === 'guild') continue              // Guild 本体发不了消息
    const t = Number(r.type)
    if (PUSHABLE_CHANNEL_TYPES.indexOf(t) < 0) continue  // 语音/直播/公告等无推送通道
    const id = String(r.id)
    if (seen[id]) continue
    seen[id] = true
    const name = String(r.name || id)
    const guildName = String(r.guildName || '')
    const typeName = t === 10007 ? '论坛·发帖' : '文字·消息'
    out.push({
      id: id, name: name, guildId: String(r.guildId), guildName: guildName,
      type: t, typeName: typeName,
      label: (guildName ? guildName + ' / ' : '') + name + '（' + typeName + '）'
    })
  }
  return out
}

export interface ChannelPickerView {
  guilds: Array<{ id: string; label: string }>
  guildNames: string[]
  guildId: string
  guildIndex: number
  subs: ChannelRow[]
  subNames: string[]
  channelId: string
  subDisabled: boolean
}

/**
 * 频道目标两级联动（Guild → 子频道）。
 * 真值一律存 id，下标只做展示 ⇒ 列表增删不会让选中项漂移。
 * autoSoleGuild：只有一个 Guild 时自动选上；autoFirst：选完 Guild 自动带第一个子频道。
 */
export function channelPickerView(
  chans: ChannelRow[],
  guildId: string,
  channelId: string,
  opts?: { autoSoleGuild?: boolean; autoFirst?: boolean }
): ChannelPickerView {
  const o = opts || {}
  const list = Array.isArray(chans) ? chans : []
  const guilds: Array<{ id: string; label: string }> = []
  const gseen: Record<string, boolean> = {}
  for (const c of list) {
    if (!gseen[c.guildId]) {
      gseen[c.guildId] = true
      guilds.push({ id: c.guildId, label: c.guildName || c.guildId })
    }
  }
  let gid = String(guildId || '')
  if (!guilds.some(g => g.id === gid)) gid = ''
  if (!gid && o.autoSoleGuild && guilds.length === 1) gid = guilds[0].id

  const subs = gid ? list.filter(c => c.guildId === gid) : []
  let cid = String(channelId || '')
  if (!subs.some(c => c.id === cid)) cid = ''
  if (!cid && o.autoFirst && subs.length) cid = subs[0].id

  return {
    guilds: guilds,
    guildNames: ['选择频道'].concat(guilds.map(g => g.label)),
    guildId: gid,
    guildIndex: gid ? guilds.findIndex(g => g.id === gid) + 1 : 0,
    subs: subs,
    subNames: subs.map(c => c.name),
    channelId: cid,
    subDisabled: subs.length === 0
  }
}

/** 从剪贴板文本里认 UID / RSS（参考 _extractFromText）。 */
export function extractQuickUid(text: string): { uid: string; type: string; isFeed: boolean } | null {
  const s = String(text == null ? '' : text).trim()
  if (!s) return null
  if (/^https?:\/\/\S+$/i.test(s) && /(rss|atom|feed|xml)/i.test(s)) {
    return { uid: '', type: 'weibo', isFeed: true }
  }
  const bili = s.match(/space\.bilibili\.com\/(\d{4,12})/i) || s.match(/bilibili\.com\/[^\s]*?(\d{6,12})/i)
  if (bili) return { uid: bili[1], type: 'bilibili', isFeed: false }
  const wb = s.match(/weibo\.(?:com|cn)\/(?:u\/|profile\/u\/)?(\d{6,12})/i)
  if (wb) return { uid: wb[1], type: 'weibo', isFeed: false }
  const m = s.match(/^\D*(\d{4,12})\D*$/)
  if (m) return { uid: m[1], type: '', isFeed: false }   // type 为空 = 沿用当前平台
  return null
}

/** UID 只留数字并截到 12 位；truncated 用于如实提示，不静默吞掉。 */
export function normalizeQuickUid(raw: any): { uid: string; truncated: boolean } {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '')
  return { uid: digits.slice(0, QUICK_UID_MAX), truncated: digits.length > QUICK_UID_MAX }
}

export function quickUidError(uid: string): string {
  const v = String(uid || '')
  if (!v) return ''
  if (v.length > 11) return 'UID 一般不超过 11 位，请核对'
  return ''
}

export interface SubCounts { all: number; bilibili: number; weibo: number; wechatMp: number }
export function countByType(list: any[]): SubCounts {
  const rows = Array.isArray(list) ? list : []
  return {
    all: rows.length,
    bilibili: rows.filter(x => x && x.type === 'bilibili').length,
    weibo: rows.filter(x => x && x.type === 'weibo').length,
    wechatMp: rows.filter(x => x && x.type === 'wechatMp').length
  }
}

/** 提交前逐条列出「还差什么」（参考 _quickFirstMissing），比一句笼统报错好定位。 */
export function quickFirstMissing(args: {
  targetType: string
  target: SubTarget | null
  uid: string
  type: string
  name: string
  groupCount: number
  channelCount: number
  c2cCount?: number
}): string {
  const a = args || ({} as any)
  const uid = String(a.uid || '')
  // 「全部」是合法目标：跳过具体群/私聊的存在性校验（名单在推送时动态展开）
  const allOn = isAllTarget(a.target && a.target.id)
  if (a.targetType === 'channel') {
    if (!a.channelCount) return CHANNEL_EMPTY_TIP
    if (!a.target || !a.target.id) return '请先在页面上方选择要推送的子频道'
  } else if (a.targetType === 'c2c') {
    if (!allOn && !a.c2cCount) return '暂无私聊用户：请先给机器人发一条私聊消息，再来订阅'
    if (!a.target || !a.target.id) return '请先在页面上方选择要推送的私聊用户'
  } else {
    if (!allOn && !a.groupCount) return '暂无可用群，请先在「群管理」里同步群列表'
    if (!a.target || !a.target.id) return '请先在页面上方选择目标群'
  }
  if (!uid) return '请输入' + (a.type === 'weibo' ? '博主 UID' : 'UP主 UID')
  if (uid.length < QUICK_UID_MIN) return 'UID 位数不足，请继续输入'
  const e = quickUidError(uid)
  if (e) return e
  if (!/^\d+$/.test(uid)) return (a.type === 'weibo' ? '微博' : 'B站') + ' UID 应为纯数字'
  if (a.type === 'weibo' && !String(a.name || '').trim()) return '微博无法自动识别昵称，请填写博主名称'
  return ''
}

/** 汇总模板取云端清单，云端不可用时用本地同口径常量兜底（不编新模板）。 */
export function mergeDigestTpls(remote: any[]): DigestTemplate[] {
  if (!Array.isArray(remote) || !remote.length) return DIGEST_TEMPLATES.slice()
  const byKey: Record<string, DigestTemplate> = {}
  for (const t of DIGEST_TEMPLATES) byKey[t.key] = t
  const out = remote
    .filter(t => t && t.key && byKey[String(t.key)])
    .map(t => ({
      key: String(t.key),
      icon: String(t.icon || byKey[String(t.key)].icon),
      name: String(t.name || byKey[String(t.key)].name),
      desc: String(t.desc || byKey[String(t.key)].desc)
    }))
  return out.length ? out : DIGEST_TEMPLATES.slice()
}
