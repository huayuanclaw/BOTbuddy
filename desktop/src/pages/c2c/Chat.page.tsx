import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { Icon } from '@/components/Icon'
import QqMarkdown from '@/components/QqMarkdown'
import MediaPicker from '@/components/MediaPicker'
import MediaBubble, { mediaKindOf, mediaSrcOf } from '@/components/MediaBubble'
import UserCard from '@/layout/UserCard'
import PeerCard from '@/layout/PeerCard'
import GroupCard from '@/layout/GroupCard'
import { StyleButton, WeatherButton } from '@/layout/HeadTools'
import { CheckinMedal } from '@/layout/CheckinMedal'
import { loginTypeLabel, loginTypeTitle } from '@/lib/loginType'
import { readUiMode, applyUiMode, isUiMode, UI_MODE_EVENT } from '@/lib/uiMode'
import { safeAvatarUrl } from '@/lib/profileForm'
import { keyboardRowsOf, isRichTextMsg } from '@/lib/qqMarkdown'
import {
  loadStore, saveStore, buildSections, filterPeers, addGroup, renameGroup, removeGroup,
  movePeer, needTimeDivider, passiveCandidate, previewOf, shortClock,
  DEFAULT_GROUP_ID, DEFAULT_GROUP_NAME, emptyStore
} from '@/lib/chatGroups'
import './chat.css'

/**
 * 消息页（QQ 式双栏会话，2026-12-09 按用户要求重做）
 * ------------------------------------------------------------------
 * 左栏：搜索 + [好友 | 群聊] 分段 + 好友分组（可新建/重命名/删除/移动好友）+ 会话行；
 * 右栏：会话头部（对象信息 / 会话信息抽屉）+ 消息流 + 富媒体输入区（表情/图片/文件/语音/卡片/流式）。
 *
 * 数据真源（全部既有 action，不新造库表）：
 *   · 好友与单聊消息：c2c/history（本轮新增 peerOpenid 精筛，只看某个好友的往来）
 *   · 群列表：group/list；群聊记录：group/messages（网关入站落库的 group_messages）
 *   · 发送：c2c/send（文本/Markdown/卡片/富媒体/输入中/流式）、group/send_message（文本/Markdown）
 *   · 富媒体：单聊走 c2c/send 的 msg_type=7；群聊走 media/send_url（官方 /v2/groups/{id}/files + srv_send_msg）
 *
 * 🚨 口径铁律：
 *   ① 昵称绝不裸露 openid：真名缺失统一显示「QQ用户·尾4位」（后端已兜底，这里再兜一层）；
 *   ② 被动回复只认 60 分钟（单聊）/ 5 分钟（群聊）窗口内的入站 msg_id，超窗如实降级为主动消息；
 *   ③ 发送失败一律如实报错，不做「假装已发送」；本地乐观回显会明确标注「发送中/失败」；
 *   ④ 分组只是展示层（localStorage），不改变任何发送与推送口径。
 */

const C2C_PASSIVE_MS = 60 * 60 * 1000
const GROUP_PASSIVE_MS = 5 * 60 * 1000
// 频道私信走频道的被动回复口径（与子频道一致：5 分钟窗口内的入站 msg_id）。
const DM_PASSIVE_MS = 5 * 60 * 1000
const MAX_UPLOAD = 5 * 1024 * 1024
// 会话静默轮询间隔：QQ 的 AI/自动回复是异步晚到的（机器人回包落库时用户可能已经开着会话页）。
// 桌面端没有服务端推送，只靠 onLoad 拉一次 ⇒ 晚到的回复永远不显示（真机写库实验已复现）。
// 参照仪表盘 30s / 日志 10s 的既有范式，这里 8s 静默增量刷新当前会话，只在新消息真的出现时 setData。
const CHAT_POLL_MS = 8000
// 频道私信会话缓存：官方没有「查询已存在私信会话」的接口，创建一次就把 guild_id 记下来，
// 下次点同一个成员直接复用，不再重复 dms_create（官方重复创建会直接报错）。
const DM_SESS_KEY = 'bb_channel_dm_sessions_v1'
function dmKey(guildId: string, userId: string) { return String(guildId || '') + '|' + String(userId || '') }
function loadDmSessions(): Record<string, any> {
  try {
    const raw = localStorage.getItem(DM_SESS_KEY)
    const o = raw ? JSON.parse(raw) : {}
    return o && typeof o === 'object' ? o : {}
  } catch (e) { return {} }
}
function saveDmSessions(o: Record<string, any>) {
  try { localStorage.setItem(DM_SESS_KEY, JSON.stringify(o || {})) } catch (e) { /* 存不下不影响发送 */ }
}
const EMOJIS = ['😀', '😄', '😁', '😊', '🙂', '😉', '😍', '🤩', '😘', '😜', '🤔', '😐', '😴', '😭', '😡', '🥳',
  '👍', '👎', '👏', '🙏', '💪', '🤝', '✌️', '👌', '❤️', '💔', '🔥', '✨', '🎉', '🌹', '☕', '🍀',
  '✅', '❌', '⚠️', '❓', '💡', '📌', '🎵', '🎬', '📷', '📎', '🚀', '🌙', '☀️', '🌧️', '🐱', '🐶']

function tailOf(oid: string) {
  const s = String(oid || '')
  return s ? s.slice(-4).toUpperCase() : ''
}
function nameOf(peer: any) {
  const n = String((peer && peer.name) || '').trim()
  if (n) return n
  const t = tailOf(peer && peer.openid)
  return t ? 'QQ用户·' + t : '未知用户'
}
// 兜底名不算真名。好友列表的昵称/头像现在由后端 c2c/peers 统一回填
// （官方 username 优先 → 整段往来里最近的真名 → 前端「QQ用户·尾4位」兜底），
// 前端不再自己从消息流反推，避免两处口径漂移。
function initialOf(name: string) {
  const s = String(name || '').trim()
  if (!s) return '?'
  // 中文取首字，英文/数字取首字母
  return /^[A-Za-z0-9]/.test(s) ? s[0].toUpperCase() : s[0]
}
function clockFull(v: any) {
  const t = v ? new Date(v).getTime() : 0
  if (!Number.isFinite(t) || !t) return ''
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export const ChatPage = Page({
  name: 'c2c',
  data: {
    tab: 'friend' as 'friend' | 'group' | 'dm',
    q: '',
    loading: true,
    peers: [] as any[],
    peerTotal: 0,                   // 好友总数（c2c/peers 的 total，用于核对「全部用户」是否都在）
    profileBusy: false,             // 正在同步官方用户资料
    profileSynced: false,           // 本次会话是否已自动补过一次（避免每次 onShow 都打官方接口）
    prefBusy: false,                // 正在切换「本软件对该用户的单聊主动消息」开关
    prefEvents: [] as any[],        // 官方 C2C_MSG_RECEIVE / REJECT 最近事件流水（单个会话）
    groups: [] as any[],
    store: emptyStore() as any,
    collapsed: {} as Record<string, boolean>,

    // ── 频道私信（第三个分段：用频道成员当会话入口）──
    dmGuilds: [] as any[],          // 可选源频道（channel/list 的 guild 行）
    dmGuildId: '',                  // 当前源频道 guild_id
    dmMembers: [] as any[],         // 该频道成员（channel/op member_list）
    dmMembersBusy: false,
    dmHint: '',                     // 成员读取失败/为空时如实说明
    dmAfter: '',                    // 官方翻页游标（最后一个人的 user_id）
    dmMoreBusy: false,
    dmThreads: {} as Record<string, any>,  // userId → 本地私信会话摘要（dm_threads）
    dmSessions: {} as Record<string, any>, // 已建立的私信会话 guild_id（localStorage）
    dmActive: null as any,          // 当前选中的频道成员
    dmLastMsgId: '',                // 最近一条出站私信 message_id（撤回用）
    dmRecallBusy: false,
    // 私信额度（官方 dms.html）：带 msg_id = 被动不限条数；不带 = 主动，每人每天 2 条。
    // quota 由 dm_history / dms_send 回传，仅用于「发送前告知口径」，绝不假装官方剩余额度。
    dmQuota: null as any,
    // 被动窗口已过时，用户可显式改发主动消息（会消耗每日 2 条额度，必须手动确认）
    dmForceActive: false,

    activeKind: '' as '' | 'friend' | 'group' | 'dm',
    activeId: '',
    msgs: [] as any[],
    msgsLoading: false,
    groupHint: '',

    draft: '',
    sending: false,
    attach: null as any,
    emojiOpen: false,
    // 网络素材面板（原「富媒体」页的网上搜索/直链，已并进会话）
    mediaOpen: false,
    infoOpen: false,

    addingGroup: false,
    newGroupName: '',
    renamingId: '',
    renameName: '',
    peerMenu: '',
    groupMenu: '',

    err: '',
    note: '',
    // 消息气泡撤回：确认态（防误触）+ 单条 busy（防重复提交）
    recallConfirm: '',
    recallBusy: '',

    userInfo: null as any,
    userInfoError: '',
    userInfoLoading: false,
    showRules: false,

    // ── 经典模式顶部账户区（点头像弹资料卡）──
    // 模式真源在 lib/uiMode.ts：这里只跟事件回读，不自己存偏好，避免和标题栏按钮打架。
    uiMode: readUiMode(),
    meProfile: null as any,
    meLoading: false,
    meError: '',
    meCardOpen: false,
    // 资料卡已经改成「主窗口旁边的独立小窗」（card/open）：这个标记只用来判断
    // 「第一次悬停要不要等一下」——第一次延迟 200ms 防止鼠标划过就弹窗，之后立即切换。
    cardWinOn: false,
    // 好友资料卡：悬停会话列表里的头像就弹出（含 OpenID），位置按头像矩形算，fixed 定位
    // （只在没有 Electron 小窗通道的纯浏览器调试里用，正常桌面端走 card/open）
    hoverPeer: null as any,
    peerCardAt: { left: 0, top: 0 },
    // 群资料卡（与好友卡同一套：独立小窗；这两项只在纯浏览器回退时用）
    hoverGroup: null as any,
    groupCardAt: { left: 0, top: 0 }
  },

  onLoad() {
    this.setData({ store: loadStore(), dmSessions: loadDmSessions(), uiMode: readUiMode() })
    // 深链：/c2c?gid=xxx 直接从群管理跳进某个群的会话
    const gid = String((this.options && (this.options.gid || this.options.groupOpenid)) || '')
    if (gid) { this.setData({ tab: 'group' }); this.selectGroup(gid) }
    this.loadPeers()
    this.loadGroups()
    this.loadDmGuilds(true)
    this.startPolling()
    // 经典模式顶部要显示头像与昵称 ⇒ 进页面就得有一份资料，不能等点头像才拉
    if (this.data.uiMode === 'classic') this.loadMe()
    this.syncRailTop()
    // 标题栏那颗「切换为经典模式 / 效率模式」按钮 → 本页跟随（列表顶部头像区、聊天区收起）
    const onMode = (e: any) => {
      const next = isUiMode(e && e.detail) ? e.detail : readUiMode()
      const patch: any = { uiMode: next }
      // 切到经典模式：只留列表（截图口径）。已选会话一并清掉，否则一进来又整屏是聊天区。
      if (next === 'classic' && this.data.activeKind) {
        patch.activeKind = ''; patch.activeId = ''; patch.msgs = []; patch.meCardOpen = false
      }
      this.setData(patch)
      if (next === 'classic') { this.loadMe(); this.syncRailTop() }
    }
    ;(this as any)._modeOff = onMode
    window.addEventListener(UI_MODE_EVENT, onMode)
    // 资料卡小窗里点「发消息」→ 主进程转发回来（card/nav）⇒ 这里选中该好友会话
    const api: any = (typeof window !== 'undefined') && (window as any).botApi
    if (api && typeof api.onCardPeer === 'function') {
      ;(this as any)._cardPeerOff = api.onCardPeer((p: any) => {
        const oid = String((p && p.openid) || '')
        if (!oid) return
        this.setData({ tab: 'friend' })
        this.selectPeer(oid)
      })
    }
    // 群资料卡里点「发消息」→ 主进程转发回来 ⇒ 切到群聊页签并选中该群
    if (api && typeof api.onCardGroup === 'function') {
      ;(this as any)._cardGroupOff = api.onCardGroup((p: any) => {
        const gid = String((p && p.groupOpenid) || '')
        if (!gid) return
        this.setData({ tab: 'group' })
        this.selectGroup(gid)
      })
    }
  },
  onShow() {
    // 从其它页回来：静默刷新，不打断当前会话
    this.loadPeers(true)
    this.loadGroups(true)
    if (this.data.tab === 'dm') this.loadDmThreads()
    this.refreshActive()
    this.startPolling()
    this.syncRailTop()
  },
  onHide() {
    this.stopPolling()
    // 离开消息页才把资料卡小窗收掉（否则它会孤零零挂在别的页面旁边）。
    // 🚨 必须先确认「真的换页了」：经典/效率模式切换会让外壳重渲染、页面跟着重挂，
    //    这时 hash 还是 #/c2c，不能顺手把用户正看着的卡片关掉（真机踩过）。
    const stillHere = String((typeof window !== 'undefined' && window.location.hash) || '').indexOf('#/c2c') === 0
    if (stillHere) return
    const api: any = (typeof window !== 'undefined') && (window as any).botApi
    if (api && typeof api.cardClose === 'function') api.cardClose()
  },
  onUnload() {
    this.stopPolling()
    this.clearCardTimer()
    this.clearPeerTimer()
    const offPeer = (this as any)._cardPeerOff
    if (offPeer) { offPeer(); (this as any)._cardPeerOff = null }
    const offGroup = (this as any)._cardGroupOff
    if (offGroup) { offGroup(); (this as any)._cardGroupOff = null }
    const off = (this as any)._modeOff
    if (off) { window.removeEventListener(UI_MODE_EVENT, off); (this as any)._modeOff = null }
  },

  // ── 经典模式顶部账户区 ──
  // 资料只读 auth/profile_get（与个人中心同源），失败如实显示，不编造昵称/头像。
  loadMe(force?: boolean) {
    if (!force && this.data.meProfile) return
    if ((this as any)._meBusy) return
    ;(this as any)._meBusy = true
    this.setData({ meLoading: true, meError: '' })
    call('auth/profile_get', {}).then((res: any) => {
      ;(this as any)._meBusy = false
      if (res && res.ok) this.setData({ meProfile: res.data || null, meLoading: false })
      else this.setData({ meLoading: false, meError: (res && (res.msg || res.error)) || '资料读取失败' })
    }).catch(() => {
      ;(this as any)._meBusy = false
      this.setData({ meLoading: false, meError: '资料读取失败' })
    })
  },
  // 用户要求：**鼠标放在头像上**就显示资料卡（点击也保留，键盘 / 触屏同样可达）。
  // 🚨 2026-12-11 第四轮改成「主窗口旁边的独立小窗」：原来是在页面内弹浮层，
  //    结果被左侧导航栏压住、还挡住好友列表，而且鼠标一移开就关，来不及点按钮。
  //    现在卡片由 electron/main.js 的 card/open 建一个子窗口贴在主窗口左边，
  //    不会遮挡页面、也不会自己消失（只有 ✕ / Esc / 卡片里的按钮才收掉）。
  //    没有该通道（纯浏览器调试）时才回落到页面内浮层。
  cardWinApi() {
    const api: any = (typeof window !== 'undefined') && (window as any).botApi
    return api && typeof api.cardOpen === 'function' ? api : null
  },
  // 第一次悬停延迟 200ms（鼠标只是划过就不弹窗）；之后直接切，不再等。
  // anchor = 锚点（头像/账户区）在窗口内容里的矩形，主进程据此判断「鼠标是否还停在上面」：
  //   2026-12-12 用户口径「鼠标放在上面就一直显示，移走了跳窗自动消失」，
  //   只看卡片窗口自己的 leave 事件做不到（从头像挪到卡片的间隙会被判成离开）。
  openCardWin(kind: string, oid?: string, anchor?: any) {
    const api = this.cardWinApi()
    if (!api) return false
    const rect = anchor && isFinite(anchor.width) && anchor.width > 0
      ? { x: anchor.left, y: anchor.top, w: anchor.width, h: anchor.height }
      : null
    if (this.data.cardWinOn) { api.cardOpen(kind, String(oid || ''), rect); return true }
    this.clearCardTimer()
    ;(this as any)._cardTimer = setTimeout(() => {
      ;(this as any)._cardTimer = null
      this.setData({ cardWinOn: true })
      api.cardOpen(kind, String(oid || ''), rect)
    }, 200)
    return true
  },
  clearCardTimer() {
    const t = (this as any)._cardTimer
    if (t) { clearTimeout(t); (this as any)._cardTimer = null }
  },
  hoverMeCard(e?: any) {
    this.clearCardTimer()
    const el = e && e.currentTarget
    const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null
    if (this.openCardWin('me', '', r)) return
    if (!this.data.meCardOpen) {
      this.setData({ meCardOpen: true })
      this.loadMe(true)
    }
  },
  leaveMeCard() {
    this.clearCardTimer()
    // 独立小窗的生命周期由主进程按光标位置判定（见 main.js 的 startCardHoverWatch）：
    // 光标停在「头像 / 卡片」上就一直显示；离开后 **0.5 秒**内没回来才收（用户口径 0.5 秒）。
    if (this.cardWinApi()) return
    ;(this as any)._cardTimer = setTimeout(() => {
      ;(this as any)._cardTimer = null
      if (this.data.meCardOpen) this.setData({ meCardOpen: false })
    }, 500)
  },
  toggleMeCard(e?: any) {
    this.clearCardTimer()
    // 点击是明确动作：立刻开小窗，不等那 200ms（悬停才需要防误触）
    const api = this.cardWinApi()
    if (api) {
      const el = e && e.currentTarget
      const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null
      this.setData({ cardWinOn: true })
      api.cardOpen('me', '', r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null)
      return
    }
    const open = !this.data.meCardOpen
    this.setData({ meCardOpen: open })
    if (open) this.loadMe(true)
  },
  closeMeCard() { this.clearCardTimer(); if (this.data.meCardOpen) this.setData({ meCardOpen: false }) },
  // 资料卡里的「个人中心 / 编辑资料 / 设置」：走既有的 wx.navigateTo，不新造路由
  navTo(p: string) {
    const url = String(p || '')
    if (url) wx.navigateTo({ url })
  },
  // ── 经典模式：把「账户区 + 搜索行」的真实高度交给 CSS ──
  // 图标栏要从「好友 / 群聊」分段那一行开始，top 必须等于账户区 + 搜索行的实际高度。
  // 搜索框里 input 的 padding 走全局样式（10px 12px），字号/风格一变高度就不同 ⇒ 不写死像素，
  // 进页面 / 切模式 / 回前台各量一次，写进 :root 的 --qq-classic-top（CSS 里只留兜底值）。
  syncRailTop() {
    if (typeof document === 'undefined') return
    const run = () => {
      const seg = document.querySelector('.qq-seg')
      const body = document.querySelector('.app-body')
      if (!seg || !body) return
      const top = Math.round(seg.getBoundingClientRect().top - body.getBoundingClientRect().top)
      // 列表被隐藏（经典模式下已进会话）时量到的是 0，跳过；回列表后 onShow/切模式会再量
      if (top > 0) document.documentElement.style.setProperty('--qq-classic-top', top + 'px')
    }
    // setData 之后 DOM 还没提交，等两帧再量
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run))
    else setTimeout(run, 30)
  },
  backToEfficiency() { applyUiMode('efficiency') },

  // ── 好友资料卡（悬停会话列表头像）──
  // 与顶部「我」的资料卡同口径：**悬停即开**、移开 0.5 秒宽限后才关（中间有间距，
  // 立刻关会导致鼠标挪到卡片上时卡片先消失、按钮点不到）；停在卡片上则一直显示。
  clearPeerTimer() {
    const t = (this as any)._peerTimer
    if (t) { clearTimeout(t); (this as any)._peerTimer = null }
  },
  hoverPeerCard(e: any) {
    const el = e && e.currentTarget
    if (!el) return
    const oid = String(el.getAttribute('data-oid') || '')
    const p = (this.data.peers || []).find((x: any) => String(x.openid) === oid)
    if (!p) return
    this.clearPeerTimer()
    const r = el.getBoundingClientRect()
    // 独立小窗：发「看谁」+ 头像矩形（主进程按光标位置决定何时收窗）
    if (this.openCardWin('peer', oid, r)) return
    // 回落（纯浏览器调试）：位置 = 头像右侧、略高于头像顶；放不下就翻左侧/上移并夹回窗口
    // 卡片实测高度 ≈ 440~470（OpenID 块 + 4 行信息 + 两个按钮），按 470 预留才不会压出窗口底
    const W = 300, H = 470
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 800
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 600
    let left = r.right + 12
    if (left + W > vw - 8) left = Math.max(8, r.left - W - 12)
    let top = r.top - 24
    if (top < 8) top = 8
    if (top + H > vh - 8) top = Math.max(8, vh - H - 8)
    this.setData({ hoverPeer: p, peerCardAt: { left: Math.round(left), top: Math.round(top) } })
  },
  leavePeerCard() {
    this.clearPeerTimer()
    // 小窗由主进程按光标位置收（停在头像或卡片上就一直显示；离开满 0.5 秒才消失）
    if (this.cardWinApi()) return
    ;(this as any)._peerTimer = setTimeout(() => {
      ;(this as any)._peerTimer = null
      if (this.data.hoverPeer) this.setData({ hoverPeer: null })
    }, 500)
  },
  closePeerCard() { this.clearPeerTimer(); if (this.data.hoverPeer) this.setData({ hoverPeer: null }) },
  openPeerFromCard(oid: string) {
    const id = String(oid || '')
    this.closePeerCard()
    if (id) this.selectPeer(id)
  },

  // ── 群资料卡（悬停群列表里的群头像）──
  // 用户口径（2026-12-12）：「群头像也参照单聊头像，显示群信息，跳窗也设置成 0.5 秒」。
  // 与好友卡同一套生命周期：悬停即开、移开 0.5 秒宽限、停在卡片上一直显示；
  // 数据在卡片窗口里自己拉（group/info 本地真值 + group/official_info 官方 7 字段）。
  clearGroupTimer() {
    const t = (this as any)._groupTimer
    if (t) { clearTimeout(t); (this as any)._groupTimer = null }
  },
  hoverGroupCard(e: any) {
    const el = e && e.currentTarget
    if (!el) return
    const gid = String(el.getAttribute('data-gid') || '')
    if (!gid) return
    const g = (this.data.groups || []).find((x: any) => String(x.groupOpenid || x.groupId || x.id) === gid)
    if (!g) return
    this.clearGroupTimer()
    const r = el.getBoundingClientRect()
    if (this.openCardWin('group', gid, r)) return
    // 纯浏览器回退（无 botApi）：位置按头像右侧算，放不下就翻左侧并夹回窗口
    const W = 320, H = 430
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 800
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 600
    let left = r.right + 12
    if (left + W > vw - 8) left = Math.max(8, r.left - W - 12)
    let top = r.top - 24
    if (top < 8) top = 8
    if (top + H > vh - 8) top = Math.max(8, vh - H - 8)
    this.setData({ hoverGroup: g, groupCardAt: { left: Math.round(left), top: Math.round(top) } })
  },
  leaveGroupCard() {
    this.clearGroupTimer()
    // 小窗由主进程按光标位置收（停在头像或卡片上就一直显示；离开满 0.5 秒才消失）
    if (this.cardWinApi()) return
    ;(this as any)._groupTimer = setTimeout(() => {
      ;(this as any)._groupTimer = null
      if (this.data.hoverGroup) this.setData({ hoverGroup: null })
    }, 500)
  },
  closeGroupCard() { this.clearGroupTimer(); if (this.data.hoverGroup) this.setData({ hoverGroup: null }) },
  openGroupFromCard(gid: string) {
    const id = String(gid || '')
    this.closeGroupCard()
    if (id) this.selectGroup(id)
  },

  // ── 晚到回复静默轮询 ──
  // 机器人回复（尤其 AI）是异步的：对方发来消息 → 网关触发 AI → 几十帧后才落库。
  // 用户开着会话页等回复时，只有首次加载能看到旧消息，晚到的那条永远不出现。
  // 这里按固定间隔静默重拉「当前选中会话」，只有内容真的变化才 setData，
  // 不重置 draft / 不折叠面板 / 不覆盖发送中的乐观回显（sending 时整段跳过）。
  startPolling() {
    this.stopPolling()
    ;(this as any)._pollTimer = setInterval(() => this.refreshActive(), CHAT_POLL_MS)
  },
  stopPolling() {
    const t = (this as any)._pollTimer
    if (t) { clearInterval(t); (this as any)._pollTimer = null }
  },
  async refreshActive() {
    const d = this.data
    // 正在发送 / 没有选中会话 / 正在加载：跳过，避免和乐观回显、切会话竞争
    if (d.sending || !d.activeKind || !d.activeId || d.msgsLoading) return
    const self = this as any
    if (self._refreshing) return
    self._refreshing = true
    try {
      if (d.activeKind === 'friend') {
        const res = await call('c2c/history', { limit: 100, direction: 'all', peerOpenid: d.activeId })
        if (!(res && res.ok)) return
        const rows = ((res.data || []) as any[]).slice().sort((a, b) =>
          new Date(a._time || 0).getTime() - new Date(b._time || 0).getTime())
        // 只比较 id 序列：一致就不动，避免无谓 setData 打断输入焦点/滚动位置
        const cur = (d.msgs || []).map((m: any) => String(m && (m.id || m.messageId || ''))).join('|')
        const next = rows.map((m: any) => String(m && (m.id || m.messageId || ''))).join('|')
        if (cur !== next) { this.setData({ msgs: rows }); this.scrollBottom() }
      } else if (d.activeKind === 'group') {
        const res = await call('group/messages', { groupOpenid: d.activeId, limit: 80 })
        if (!(res && res.ok)) return
        const rows = ((res && res.data && res.data.list) || []).map((m: any) => ({
          ...m, _time: m.time,
          _name: m.direction === 'out' ? '我' : String(m.name || (m.openid ? '群友·' + tailOf(m.openid) : '群友'))
        }))
        const cur = (d.msgs || []).map((m: any) => String(m && (m.id || m.msgId || ''))).join('|')
        const next = rows.map((m: any) => String(m && (m.id || m.msgId || ''))).join('|')
        if (cur !== next) { this.setData({ msgs: rows }); this.scrollBottom() }
      } else if (d.activeKind === 'dm') {
        const sess = (d.dmSessions || {})[dmKey(String(d.dmGuildId || ''), d.activeId)] || {}
        const res = await call('channel/op', {
          op: 'dm_history', userId: d.activeId,
          dmsGuildId: String(sess.dmsGuildId || ''), limit: 100
        })
        if (!(res && res.ok)) return
        const rows = ((res.data && res.data.list) || []).map((m: any) => ({
          ...m, _time: m.time,
          _name: m.direction === 'out' ? '我' : String(m.nickname || ('频道用户·' + tailOf(d.activeId)))
        }))
        const cur = (d.msgs || []).map((m: any) => String(m && (m.id || m.msgId || ''))).join('|')
        const next = rows.map((m: any) => String(m && (m.id || m.msgId || ''))).join('|')
        if (cur !== next) { this.setData({ msgs: rows }); this.scrollBottom() }
      }
    } catch (e) { /* 轮询失败静默：下一轮再试，绝不弹错打扰用户 */ }
    finally { self._refreshing = false }
  },

  // ── 数据加载 ──
  // 好友 = 全部用户。数据源从「c2c/history limit 100 自己反推」换成服务端 c2c/peers：
  // 前者只包含「最近 100 条消息里出现过的人」，活跃用户一多老好友就被挤出窗口
  // （真实库 13 个 peer 只显示 6 个），后者按 peerOpenid 聚合全部历史，且已合并官方资料。
  async loadPeers(silent?: boolean) {
    if (!silent) this.setData({ loading: true })
    try {
      const res = await call('c2c/peers', {})
      const payload = (res && res.ok && res.data) || {}
      const list = Array.isArray(payload.list) ? payload.list : []
      const peers = list.map((p: any) => {
        const oid = String((p && p.openid) || '')
        return {
          openid: oid,
          // 官方 username 优先（后端已合并），没有真名时仍走「QQ用户·尾4位」兜底，绝不裸 openid
          name: String((p && p.name) || '').trim() || nameOf({ openid: oid }),
          avatar: String((p && p.avatar) || ''),
          lastTime: (p && p.lastTime) || '',
          preview: String((p && p.preview) || ''),
          unread: Number((p && p.unread) || 0),
          passive: !!(p && p.passive),
          msgCount: Number((p && p.msgCount) || 0),
          allowProactiveMsg: p && typeof p.allowProactiveMsg === 'boolean' ? p.allowProactiveMsg : null,
          profileAt: (p && p.profileAt) || '',
          profileError: String((p && p.profileError) || ''),
          // 官方「单聊消息接收开启 / 关闭」事件状态（enabled 为 null = 尚未收到事件，不是关闭）
          msgPref: (p && p.msgPref) || { known: false, enabled: null, localEnabled: null, lastEventAt: null, lastEventType: '' },
          canProactive: p ? p.canProactive !== false : true,
          proactiveReason: String((p && p.proactiveReason) || '')
        }
      })
      this.setData({ peers, peerTotal: Number(payload.total) || peers.length, loading: false })
      // 首次进入自动打开第一个会话（QQ 行为），已有选中则不打断；
      // 经典模式（窄栏主面板）例外：一进来就该看到列表，否则 460px 窄窗直接顶到聊天区。
      if (!this.data.activeId && peers.length && this.data.uiMode !== 'classic') this.selectPeer(peers[0].openid)
      // 还有人没拉过官方资料 ⇒ 后台静默补一次（每会话一次；不阻塞界面、失败不影响列表）
      if (!this.data.profileSynced && Number(payload.needProfile) > 0) {
        this.setData({ profileSynced: true })
        this.syncProfiles(true)
      }
    } catch (e) {
      this.setData({ loading: false })
    }
  },

  // 同步官方用户资料：GET /v2/users/{openid}/info（10 QPS，后端串行限速）
  // 拿 username / avatar 原图 / allow_proactive_msg；失败如实保留原因，不拿本地昵称冒充。
  // openids 非空时只同步这几个人（会话信息抽屉里的「同步该好友」），否则同步全部缺资料的
  async syncProfiles(silent?: boolean, openids?: string[]) {
    if (this.data.profileBusy) return
    const only = Array.isArray(openids) ? openids.filter(Boolean) : []
    const body: any = only.length ? { openids: only, force: true } : (silent ? {} : { force: true })
    this.setData({ profileBusy: true, ...(silent ? {} : { note: '正在同步官方用户资料…', err: '' }) })
    try {
      const res = silent
        ? await call('c2c/refresh_profiles', body)
        : await callAuto('c2c/refresh_profiles', body, '同步官方资料...', { mask: false })
      const d = (res && res.ok && res.data) || {}
      if (!silent) {
        if (!res || !res.ok) {
          this.setData({ profileBusy: false, err: String((res && res.message) || '同步官方资料失败') })
          return
        }
        const okN = Number(d.ok) || 0
        const badN = Number(d.failed) || 0
        this.setData({
          profileBusy: false,
          note: '官方资料同步完成：成功 ' + okN + ' 个'
            + (badN ? '，失败 ' + badN + ' 个（原因见会话信息）' : '')
        })
      } else {
        this.setData({ profileBusy: false })
      }
      if ((Number(d.ok) || 0) > 0) await this.loadPeers(true)
    } catch (e) {
      this.setData({ profileBusy: false })
    }
  },
  // 按钮入口：显式同步（带遮罩/提示），与静默自动同步区分
  onSyncProfiles(e?: any) {
    // 会话信息抽屉里的按钮带 data-oid，只同步当前好友；列表头按钮同步全部
    const oid = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.oid) || '')
    this.syncProfiles(false, oid ? [oid] : undefined)
  },

  // 单聊消息「开启 / 关闭」：只改本软件自己的发送开关（c2c/msg_pref_set）。
  // 官方开关由用户在 QQ 机器人资料卡操作，机器人没有代改接口 ⇒ 这里绝不宣称改了官方设置。
  // 保存后重新拉一次 c2c/msg_pref_get，用服务端综合判定回填 canProactive，
  // 不靠前端自己猜「开了本地开关就一定发得出去」。
  async onToggleMsgPref(e?: any) {
    if (this.data.prefBusy) return
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const oid = String(ds.oid || this.data.activeId || '').trim()
    if (!oid) return
    const enabledNow = ds.enabled === 'true' || ds.enabled === true
    const next = !enabledNow
    this.setData({ prefBusy: true, err: '', note: '' })
    try {
      const res: any = await callAuto('c2c/msg_pref_set', { openid: oid, enabled: next }, next ? '开启中…' : '关闭中…')
      if (!res || !res.ok) {
        this.setData({ prefBusy: false, err: String((res && res.message) || '保存单聊消息开关失败') })
        return
      }
      let view: any = (res.data && res.data.view) || null
      let canProactive = true, reason = ''
      try {
        const g: any = await call('c2c/msg_pref_get', { openid: oid })
        if (g && g.ok && g.data) {
          view = Object.assign({}, view || {}, { localEnabled: g.data.localEnabled })
          canProactive = !!g.data.canProactive
          reason = String(g.data.reason || '')
        }
      } catch (e2) { /* 回读失败保留保存结果，界面如实显示开关值 */ }
      const peers = (this.data.peers || []).map((p: any) => String(p.openid) === oid
        ? {
          ...p,
          msgPref: Object.assign({}, p.msgPref || {}, { localEnabled: next }),
          canProactive, proactiveReason: reason
        }
        : p)
      this.setData({
        peers, prefBusy: false,
        note: String(res.message || (next ? '已开启' : '已关闭'))
      })
    } catch (err: any) {
      this.setData({ prefBusy: false, err: String((err && err.message) || '保存单聊消息开关失败') })
    }
  },

  async loadGroups(silent?: boolean) {
    try {
      const res = await call('group/list', {})
      const list = (res && res.ok && res.data) || []
      this.setData({
        groups: list.map((g: any) => ({
          id: String(g.groupOpenid || g.groupId || ''),
          name: String(g.name || '未命名群'),
          memberLabel: String(g.memberLabel || (g.memberCount ? g.memberCount + ' 人' : '')),
          knownMemberCount: Number(g.knownMemberCount) || 0,
          // 群头像：官方不提供，来自用户填的群号（公共 CDN）或自定义图片地址；空串走首字占位
          avatar: String(g.avatar || ''),
          lastSeen: g.lastSeen || '',
          joinedAt: g.joinedAt || ''
        })).filter((g: any) => g.id)
      })
      if (!silent && !this.data.activeId && !this.data.peers.length && list.length) {
        this.selectGroup(String(list[0].groupOpenid || list[0].groupId || ''))
      }
    } catch (e) { /* 群列表失败不影响单聊 */ }
  },

  // ── 会话选择 ──
  async selectPeer(openid: string) {
    const oid = String(openid || '')
    if (!oid) return
    this.setData({
      activeKind: 'friend', activeId: oid, msgs: [], msgsLoading: true,
      err: '', note: '', attach: null, emojiOpen: false, mediaOpen: false, peerMenu: '', groupMenu: '',
      userInfo: null, userInfoError: '', groupHint: ''
    })
    try {
      const res = await call('c2c/history', { limit: 100, direction: 'all', peerOpenid: oid })
      const rows = ((res && res.ok && res.data) || []).slice().sort((a: any, b: any) =>
        new Date(a._time || 0).getTime() - new Date(b._time || 0).getTime())
      this.setData({ msgs: rows, msgsLoading: false })
      this.scrollBottom()
    } catch (e: any) {
      this.setData({ msgsLoading: false, err: '读取会话失败：' + String((e && e.message) || e) })
    }
  },

  async selectGroup(gid: string) {
    const id = String(gid || '')
    if (!id) return
    this.setData({
      activeKind: 'group', activeId: id, msgs: [], msgsLoading: true,
      err: '', note: '', attach: null, emojiOpen: false, peerMenu: '', groupMenu: ''
    })
    try {
      const res = await call('group/messages', { groupOpenid: id, limit: 80 })
      const rows = ((res && res.ok && res.data && res.data.list) || []).map((m: any) => ({
        ...m,
        _time: m.time,
        // 出站记录（我们发的）在库里没有昵称：显示「我」，不要退化成「群友」
        _name: m.direction === 'out'
          ? '我'
          : String(m.name || (m.openid ? '群友·' + tailOf(m.openid) : '群友'))
      }))
      this.setData({
        msgs: rows, msgsLoading: false,
        groupHint: String((res && res.data && res.data._hint) || '')
      })
      this.scrollBottom()
    } catch (e: any) {
      this.setData({ msgsLoading: false, err: '读取群消息失败：' + String((e && e.message) || e) })
    }
  },

  // ── 频道私信（第三个分段）──
  // 官方能力边界（channelApi 一对一路径，此处只做编排）：
  //   · 成员：GET /guilds/{guild_id}/members（仅私域机器人，公域会被拒 → 如实提示）
  //   · 会话：POST /users/@me/dms（recipient_id + source_guild_id）→ 返回私信 guild_id
  //   · 发送：POST /dms/{guild_id}/messages（文本，可带 msg_id 作被动回复）
  //   · 历史：官方无读接口 → 只读本地 channel_messages(scene='dm')（入站来自网关、出站来自 dms_send）
  async loadDmGuilds(silent?: boolean) {
    try {
      const res = await call('channel/list', {})
      const list = (res && res.ok && res.data && res.data.list) || []
      const guilds: any[] = []
      const seen: Record<string, boolean> = {}
      for (const c of list) {
        const gid = String((c && (c.type === 'guild' ? c.id : c.guildId)) || '')
        if (!gid || seen[gid]) continue
        seen[gid] = true
        guilds.push({ id: gid, name: String(c.guildName || c.name || gid) })
      }
      const valid = guilds.some(g => g.id === this.data.dmGuildId)
      const gid = valid ? this.data.dmGuildId : (guilds[0] ? guilds[0].id : '')
      this.setData({ dmGuilds: guilds, dmGuildId: gid })
      if (!silent && gid && !this.data.dmMembers.length) this.loadDmMembers()
    } catch (e) { /* 频道列表失败不打断好友/群聊 */ }
  },

  onDmGuild(e: any) {
    const gid = String((e && e.target && e.target.value) || '')
    this.setData({
      dmGuildId: gid, dmMembers: [], dmAfter: '', dmHint: '', dmThreads: {},
      activeKind: '', activeId: '', msgs: [], dmActive: null, dmLastMsgId: ''
    })
    if (gid) this.loadDmMembers()
    this.loadDmThreads()
  },

  async loadDmMembers() {
    const gid = String(this.data.dmGuildId || '')
    if (!gid) { this.setData({ dmHint: '请先在「频道」里同步频道' }); return }
    this.setData({ dmMembersBusy: true, dmHint: '', dmAfter: '' })
    try {
      const r = await call('channel/op', { op: 'member_list', guildId: gid, after: '', limit: 100 })
      if (!r || !r.ok) {
        this.setData({ dmMembers: [], dmMembersBusy: false, dmHint: '读取成员失败：' + String((r && r.message) || '未知错误') })
        return
      }
      const list = (r.data && r.data.list) || []
      this.setData({
        dmMembers: list,
        dmAfter: String((r.data && r.data.nextAfter) || ''),
        dmMembersBusy: false,
        dmHint: list.length ? '' : (r.message || '官方返回 0 名成员（或该机器人无成员读取权限）')
      })
      this.loadDmThreads()
    } catch (e: any) {
      this.setData({ dmMembersBusy: false, dmHint: '读取成员异常：' + String((e && e.message) || e) })
    }
  },

  async loadDmMore() {
    const gid = String(this.data.dmGuildId || '')
    const after = String(this.data.dmAfter || '')
    if (!gid || !after) return wx.showToast({ title: '没有更多成员了', icon: 'none' })
    this.setData({ dmMoreBusy: true })
    try {
      const r = await call('channel/op', { op: 'member_list', guildId: gid, after, limit: 100 })
      if (r && r.ok) {
        const list = (r.data && r.data.list) || []
        this.setData({
          dmMembers: this.data.dmMembers.concat(list),
          dmAfter: String((r.data && r.data.nextAfter) || ''),
          dmHint: list.length ? '' : '已到最后一页'
        })
      } else {
        this.setData({ dmHint: '读取失败：' + String((r && r.message) || '未知错误') })
      }
    } catch (e: any) {
      this.setData({ dmHint: '读取异常：' + String((e && e.message) || e) })
    }
    this.setData({ dmMoreBusy: false })
  },

  async loadDmThreads() {
    try {
      const r = await call('channel/op', { op: 'dm_threads' })
      const list = (r && r.ok && r.data && r.data.list) || []
      const by: Record<string, any> = {}
      for (const t of list) if (t && t.userId) by[String(t.userId)] = t
      this.setData({ dmThreads: by })
    } catch (e) { /* 会话摘要失败不影响成员列表 */ }
  },

  async selectDm(member: any) {
    const uid = String((member && member.userId) || '')
    if (!uid) return
    this.setData({
      activeKind: 'dm', activeId: uid, dmActive: member, msgs: [], msgsLoading: true,
      err: '', note: '', attach: null, emojiOpen: false, mediaOpen: false, dmLastMsgId: '', infoOpen: false,
      dmQuota: null, dmForceActive: false
    })
    await this.loadDmHistory(uid)
  },

  async loadDmHistory(uid: string) {
    const gid = String(this.data.dmGuildId || '')
    const sess = (this.data.dmSessions || {})[dmKey(gid, uid)] || {}
    try {
      const r = await call('channel/op', {
        op: 'dm_history', userId: uid, dmsGuildId: String(sess.dmsGuildId || ''), limit: 100
      })
      if (!r || !r.ok) {
        this.setData({ msgs: [], msgsLoading: false, err: '读取私信记录失败：' + String((r && r.message) || '未知错误') })
        return
      }
      const rows = ((r.data && r.data.list) || []).map((m: any) => ({
        ...m,
        _time: m.time,
        _name: m.direction === 'out' ? '我' : String(m.nickname || ('频道用户·' + tailOf(uid)))
      }))
      // 官方回的私信会话 id 直接缓存：下次点同一成员不必再 dms_create
      const known = String((r.data && r.data.dmsGuildId) || '')
      let lastOut = ''
      for (const m of rows) if (m.direction === 'out' && m.msgId) lastOut = String(m.msgId)
      if (known && known !== String(sess.dmsGuildId || '')) {
        const next = { ...(this.data.dmSessions || {}) }
        next[dmKey(gid, uid)] = { ...(next[dmKey(gid, uid)] || {}), dmsGuildId: known, at: Date.now() }
        saveDmSessions(next)
        this.setData({ dmSessions: next })
      }
      this.setData({
        msgs: rows, msgsLoading: false, dmLastMsgId: lastOut,
        dmQuota: (r.data && r.data.quota) || null,
        // 被动窗口重新可用时，自动回到「优先被动」，避免上次的强制主动状态一直粘着
        dmForceActive: ((r.data && r.data.quota && r.data.quota.passiveAvailable) ? false : this.data.dmForceActive)
      })
      this.scrollBottom()
    } catch (e: any) {
      this.setData({ msgsLoading: false, err: '读取私信记录异常：' + String((e && e.message) || e) })
    }
  },

  // 取（或建立）与该成员的私信会话。官方没有「查询已有会话」接口，
  // 所以第一次 dms_create，拿到 guild_id 后写 localStorage 复用。
  async ensureDmSession(member: any) {
    const srcGuild = String(this.data.dmGuildId || '')
    const uid = String((member && member.userId) || '')
    const k = dmKey(srcGuild, uid)
    const known = (this.data.dmSessions || {})[k]
    if (known && known.dmsGuildId) return known
    const r = await call('channel/op', { op: 'dms_create', recipientId: uid, sourceGuildId: srcGuild })
    if (!r || !r.ok) throw new Error(String((r && r.message) || '创建私信会话失败'))
    const dmsGuildId = String((r.data && r.data.dmsGuildId) || '')
    if (!dmsGuildId) throw new Error('官方未返回私信 guild_id，无法发送（不做「假装已发送」）')
    const next = { ...(this.data.dmSessions || {}) }
    next[k] = { dmsGuildId, channelId: String((r.data && r.data.channelId) || ''), at: Date.now() }
    saveDmSessions(next)
    this.setData({ dmSessions: next })
    return next[k]
  },

  async recallDm() {
    const uid = String(this.data.activeId || '')
    const mid = String(this.data.dmLastMsgId || '')
    const sess = (this.data.dmSessions || {})[dmKey(this.data.dmGuildId, uid)] || {}
    if (!sess.dmsGuildId || !mid) {
      return wx.showToast({ title: '没有可撤回的私信（需要 message_id）', icon: 'none' })
    }
    this.setData({ dmRecallBusy: true })
    const r = await callAuto('channel/op', {
      op: 'dms_recall', dmsGuildId: sess.dmsGuildId, messageId: mid, hideTip: true
    }, '撤回中...')
    this.setData({
      dmRecallBusy: false,
      note: r && r.ok ? '已撤回最近一条私信（官方返回 200）' : ('撤回失败：' + String((r && r.message) || '未知错误'))
    })
  },

  // ── 消息气泡撤回（单聊 / 群聊 / 频道私信共用一个入口）──
  // 官方文档真源：
  //   · C2C  DELETE /v2/users/{user_openid}/messages/{message_id}  —— 超过 2 分钟不可撤回（40064004）
  //   · 群    DELETE /v2/groups/{group_openid}/messages/{message_id} —— 同上；普通成员只能撤自己发的
  //   · 私信  DELETE /dms/{guild_id}/messages/{message_id}（channel/op dms_recall）
  // 🚨 只给「本机器人发出、且带官方 message_id」的消息显示按钮：
  //    入站群消息虽然也有 d.id，但能否撤回取决于机器人是不是群管理员，客户端判不了 ⇒ 不显示，fail-closed。
  //    2 分钟窗口只用来决定按钮出现与否，最终一律由官方错误码裁决，绝不本地编造「已撤回」。
  recallKey(m: any) {
    return String((m && (m.messageId || m.msgId || m.id)) || '')
  },
  isRecalled(m: any) {
    return !!(m && (m.recalled === true || m.status === 'recalled'))
  },
  canRecall(m: any) {
    const d = this.data
    if (!m || m.direction !== 'out' || this.isRecalled(m)) return false
    if (!this.recallKey(m)) return false
    if (d.activeKind === 'friend' || d.activeKind === 'group') {
      // c2c/history 与 group/messages 都由服务端算好窗口（out + 2 分钟内 + 有 message_id）
      return !!m._canRecall
    }
    if (d.activeKind === 'dm') return !!m.msgId
    return false
  },
  async recallMessage(m: any, confirmed?: boolean) {
    const key = this.recallKey(m)
    if (!key || !this.canRecall(m)) return
    if (!confirmed) {
      // 第一次点只是「准备撤回」，再点一次才真发：误触不会撤掉已发出的消息
      this.setData({ recallConfirm: key, err: '', note: '' })
      return
    }
    const d = this.data
    this.setData({ recallBusy: key, recallConfirm: '', err: '', note: '' })
    let r: any
    try {
      if (d.activeKind === 'friend') {
        r = await call('c2c/recall', { id: String(m.id || key) })
      } else if (d.activeKind === 'group') {
        r = await call('group/recall', { groupOpenid: String(d.activeId || ''), messageId: String(m.messageId || key) })
      } else if (d.activeKind === 'dm') {
        const sess = (d.dmSessions || {})[dmKey(String(d.dmGuildId || ''), String(d.activeId || ''))] || {}
        r = await call('channel/op', {
          op: 'dms_recall',
          dmsGuildId: String(sess.dmsGuildId || m.dmsGuildId || d.dmGuildId || ''),
          messageId: String(m.msgId || ''),
          hideTip: true
        })
      } else {
        return
      }
      if (!(r && r.ok)) {
        this.setData({ err: '撤回失败：' + String((r && r.message) || '未知错误') })
        return
      }
      // 只有官方返回成功才写本地撤回态：正文换成「你撤回了一条消息」，刷新后从库里读真值。
      const next = (d.msgs || []).map((x: any) =>
        this.recallKey(x) === key ? { ...x, recalled: true, status: 'recalled' } : x)
      this.setData({ msgs: next, note: '已撤回（官方接口返回成功）' })
    } catch (e: any) {
      this.setData({ err: '撤回失败：' + String((e && e.message) || e) })
    } finally {
      this.setData({ recallBusy: '' })
    }
  },

  switchTab(e: any) {
    const raw = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab) || 'friend')
    const tab = raw === 'group' ? 'group' : raw === 'dm' ? 'dm' : 'friend'
    // 切分段必须清掉右栏当前会话：否则停在「频道私信」却还显示好友单聊，
    // 头部写着「OpenID 尾号」而列表高亮在别处（真机实测的错位）。
    this.setData({
      tab, q: '', peerMenu: '', groupMenu: '',
      activeKind: '', activeId: '', msgs: [], msgsLoading: false,
      dmActive: null, dmLastMsgId: '', infoOpen: false, err: '', note: '', attach: null, emojiOpen: false, mediaOpen: false
    })
    if (tab === 'dm') {
      // 首次切到频道私信：拉频道列表 → 有频道就自动读一次成员（读不到会如实提示权限/私域限制）
      if (!this.data.dmGuilds.length) this.loadDmGuilds()
      else if (!this.data.dmMembers.length && !this.data.dmMembersBusy) this.loadDmMembers()
      this.loadDmThreads()
    }
  },
  onSearch(e: any) { this.setData({ q: e.target.value }) },
  onDraft(e: any) { this.setData({ draft: e.target.value }) },

  toggleSection(e: any) {
    const gid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.gid) || '')
    if (!gid) return
    const cur = { ...(this.data.collapsed || {}) }
    cur[gid] = !cur[gid]
    this.setData({ collapsed: cur })
  },

  // ── 分组管理（纯本地展示层）──
  startAddGroup() { this.setData({ addingGroup: true, newGroupName: '', renamingId: '', peerMenu: '', groupMenu: '' }) },
  cancelAddGroup() { this.setData({ addingGroup: false, newGroupName: '' }) },
  onNewGroupName(e: any) { this.setData({ newGroupName: e.target.value }) },
  confirmAddGroup() {
    const next = addGroup(this.data.store, this.data.newGroupName)
    if (!next) return wx.showToast({ title: '分组名为空或重名', icon: 'none' })
    saveStore(next)
    this.setData({ store: next, addingGroup: false, newGroupName: '' })
  },
  startRename(e: any) {
    const gid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.gid) || '')
    const g = (this.data.store.groups || []).find((x: any) => x.id === gid)
    if (!g) return
    this.setData({ renamingId: gid, renameName: g.name, groupMenu: '' })
  },
  onRenameName(e: any) { this.setData({ renameName: e.target.value }) },
  confirmRename() {
    const next = renameGroup(this.data.store, this.data.renamingId, this.data.renameName)
    if (!next) return wx.showToast({ title: '改名失败：名称为空或重名', icon: 'none' })
    saveStore(next)
    this.setData({ store: next, renamingId: '', renameName: '' })
  },
  cancelRename() { this.setData({ renamingId: '', renameName: '' }) },
  removeGroup(e: any) {
    const gid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.gid) || '')
    if (!gid || gid === DEFAULT_GROUP_ID) return
    const next = removeGroup(this.data.store, gid)
    saveStore(next)
    this.setData({ store: next, groupMenu: '' })
    wx.showToast({ title: '分组已删除，组内好友回到「' + DEFAULT_GROUP_NAME + '」', icon: 'none' })
  },
  togglePeerMenu(e: any) {
    e.stopPropagation()
    const oid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.oid) || '')
    this.setData({ peerMenu: this.data.peerMenu === oid ? '' : oid, groupMenu: '' })
  },
  toggleGroupMenu(e: any) {
    e.stopPropagation()
    const gid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.gid) || '')
    this.setData({ groupMenu: this.data.groupMenu === gid ? '' : gid, peerMenu: '' })
  },
  movePeerTo(e: any) {
    const gid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.gid) || '')
    const oid = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.oid) || '')
    const next = movePeer(this.data.store, oid, gid)
    saveStore(next)
    this.setData({ store: next, peerMenu: '' })
  },

  // ── 富媒体附件 ──
  async onPickFile(e: any, kind: string) {
    const f = e && e.target && e.target.files && e.target.files[0]
    if (e && e.target) e.target.value = ''   // 允许重复选同一文件
    if (!f) return
    if (f.size > MAX_UPLOAD) {
      return this.setData({ err: '文件 ' + Math.round(f.size / 1024) + 'KB 超过官方单次直传 5MB 上限，请压缩或改用公网链接' })
    }
    try {
      const dataUrl = await new Promise<string>((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(String(r.result || ''))
        r.onerror = () => rej(new Error('读取文件失败'))
        r.readAsDataURL(f)
      })
      const ext = String(f.name || '').split('.').pop() || ''
      const fileType = kind === 'image' ? 1 : kind === 'video' ? 2 : kind === 'voice' ? 3
        : (/^(png|jpe?g|gif|webp)$/i.test(ext) ? 1 : /^mp4$/i.test(ext) ? 2 : /^silk$/i.test(ext) ? 3 : 4)
      this.setData({ attach: { name: f.name, size: f.size, fileType, fileData: dataUrl }, err: '' })
    } catch (err: any) {
      this.setData({ err: '读取文件失败：' + String((err && err.message) || err) })
    }
  },
  clearAttach() { this.setData({ attach: null }) },

  // ── 网络素材面板：原「富媒体」页的网上搜索 / 直链，收进会话里 ──
  // 独立页面已从导航下线（NAV_META.media.hidden），这些能力必须在这里可用，
  // 否则「隐藏页面」= 悄悄砍功能。发送目标就是当前会话，不再需要先选场景再选目标。
  toggleMedia() {
    if (this.data.activeKind === 'dm') {
      return this.setData({ err: '频道私信官方只开放文本 / Markdown / 卡片，没有附件通道；发图片请到群聊或单聊。' })
    }
    this.setData({ mediaOpen: !this.data.mediaOpen, emojiOpen: false, err: '' })
  },
  /**
   * 发一条「网络素材」卡片：封面 + 标题 + 链接按钮，走 media/send_card。
   *
   * 和定时推送用的是同一套卡片构建器 —— 定时推送能把图片/音频/视频推到群里，
   * 靠的就是卡片，而不是富媒体消息。所以富媒体发不出去时（视频源带 Referer 校验、
   * 音频源不可用、图床失效），这里是「一定发得出去」的那条路。
   */
  async sendMediaCard(m: any, kind: string, id: string, passiveId?: string) {
    const res = await callAuto('media/send_card', {
      targetType: kind === 'group' ? 'group' : 'c2c',
      targetId: id,
      kind: String(m.kind || 'image'),
      keyword: String(m.keyword || ''),
      item: {
        title: String(m.title || m.name || ''),
        pageUrl: String(m.pageUrl || m.url || ''),
        url: String(m.pageUrl || m.url || ''),
        thumb: String(m.thumb || ''),
        source: String(m.source || ''),
        artist: String(m.artist || ''),
      },
      replyToMsgId: String(passiveId || ''),
    }, '发送中...', { mask: false })
    return res
  },
  async onPickMedia(m: any) {
    const kind = this.data.activeKind
    const id = String(this.data.activeId || '')
    if (!kind || !id || !m) return
    if (kind === 'dm') {
      return this.setData({ mediaOpen: false, err: '频道私信官方只开放文本 / Markdown / 卡片，没有附件通道。' })
    }
    if (!m.url && !m.fileData && !m.card) return
    this.setData({ sending: true, mediaOpen: false, err: '', note: '' })
    try {
      const passiveId = this.passiveOf(this.data.msgs, C2C_PASSIVE_MS)
      // ① 面板已经判定「只能发卡片」（观看页视频 / 音源不可用 / 无直链）⇒ 直接发卡片
      if (m.card) {
        const r0 = await this.sendMediaCard(m, kind, id, passiveId)
        if (!r0 || !r0.ok) {
          this.setData({ sending: false, err: String((r0 && r0.message) || '卡片发送失败') })
          return
        }
        const d0 = (r0.data || {}) as any
        const note = '已发送卡片（点按钮即可打开）'
        // 立刻回显：正文与按钮都用服务端回执里那一份（和落库、和 QQ 端同源）。
        // 少了这一步就是「提示已发送、会话里却什么都没有」—— 用户截图对比的正是这个。
        const echo = {
          id: 'local_' + Date.now(), direction: 'out', msgType: 'markdown',
          content: String(d0.markdown || ''), keyboard: d0.keyboard || null,
          _time: new Date().toISOString(), _name: '我', _local: true
        }
        this.setData({ sending: false, note, msgs: this.data.msgs.concat([echo]) })
        this.scrollBottom()
        if (kind === 'friend') {
          // 单聊：服务端已写 c2c_history ⇒ 重拉即得真实记录（带 messageId，可撤回）。
          // 拉回来若没有这条（落库没成功 / 旧进程未热更），保留上面的回显，不让消息消失。
          const msgId = String(d0.messageId || '')
          await this.selectPeer(id)
          this.loadPeers(true)
          const has = !msgId || (this.data.msgs || []).some(
            (x: any) => String((x && (x.messageId || x.id)) || '') === msgId)
          this.setData(has ? { note } : { msgs: this.data.msgs.concat([echo]), note })
        } else {
          // 群聊同理（group_messages）。没有 messageId 就不重拉：同一条会出现两次。
          const msgId = String(d0.messageId || '')
          if (!msgId) { this.setData({ note }); return }
          await this.selectGroup(id)
          const has = (this.data.msgs || []).some((x: any) => String((x && x.id) || '') === msgId)
          this.setData(has ? { note } : { msgs: this.data.msgs.concat([echo]), note })
        }
        return
      }
      if (kind === 'friend') {
        const res = await callAuto('c2c/send', {
          targetOpenid: id, content: '', msgType: 'media', replyToMsgId: passiveId,
          fileType: Number(m.fileType) || 1, fileData: String(m.fileData || ''),
          fileName: String(m.name || ''), mediaUrl: String(m.url || ''), fileInfo: ''
        }, '发送中...', { mask: false })
        if (!res || !res.ok) {
          // ② 富媒体被拒（超限 / 官方不收 / 额度）时不让用户卡死：有网页链接就改发卡片
          if (m.pageUrl) {
            const r2 = await this.sendMediaCard(m, kind, id, passiveId)
            if (r2 && r2.ok) {
              this.setData({ sending: false, note: '富媒体未发出（' + String((res && res.message) || '官方拒收').slice(0, 60) + '），已改发卡片' })
              await this.selectPeer(id); this.loadPeers(true)
              return
            }
          }
          this.setData({ sending: false, err: String((res && res.message) || '发送失败') })
          return
        }
        const d = (res.data || {}) as any
        const ft = Number(m.fileType) || 1
        const u = String(m.url || '')
        // 立即回显：用面板已经取回的那份字节，不等下一次拉取 —— QQ 里能马上看到图/听到声音，
        // 桌面端也不该只弹一句「已发送」。服务端落库成功后下面重拉会换成真实记录。
        const pv = (m.fileData || u) ? {
          fileType: ft, mime: String(m.mime || ''),
          data: String(m.fileData || '').replace(/^data:[^;]+;base64,/, ''),
          url: u, imageUrl: ft === 1 && /^https:\/\//i.test(u) ? u : ''
        } : null
        const echo = {
          id: 'local_' + Date.now(), direction: 'out', msgType: 'media',
          content: '[富媒体] ' + String(m.name || '网络素材'), mediaPreview: pv,
          fileType: ft, imageUrl: (pv && pv.imageUrl) || '',
          _time: new Date().toISOString(), _name: '我', _local: true
        }
        const note = '已发送（' + String(m.name || '网络素材') + '）' + (d.note ? ' · ' + d.note : '')
        this.setData({ sending: false, note, msgs: this.data.msgs.concat([echo]) })
        await this.selectPeer(id)
        this.loadPeers(true)
        const msgId = String(d.messageId || '')
        const has = !msgId || (this.data.msgs || []).some((x: any) => String((x && x.messageId) || '') === msgId)
        if (!has) this.setData({ msgs: this.data.msgs.concat([echo]) })
        return
      }
      // 群聊：官方 /v2/groups/{openid}/files，url 与 file_data 二选一
      const res = await callAuto('media/send_url', {
        targetType: 'group', targetId: id, url: String(m.url || ''),
        fileType: Number(m.fileType) || 1, fileData: String(m.fileData || ''),
        fileName: String(m.name || ''), mime: String(m.mime || ''), srvSendMsg: true
      }, '发送中...', { mask: false })
      if (!res || !res.ok) {
        // 同上：群里发不出去就改发卡片，别只回一条红字
        if (m.pageUrl) {
          const r2 = await this.sendMediaCard(m, kind, id)
          if (r2 && r2.ok) {
            this.setData({ sending: false, note: '富媒体未发出（' + String((res && res.message) || '官方拒收').slice(0, 60) + '），已改发卡片' })
            this.scrollBottom()
            return
          }
        }
        this.setData({ sending: false, err: String((res && res.message) || '富媒体发送失败（官方未返回成功）') })
        return
      }
      const d = (res.data || {}) as any
      const pv = (d.mediaPreview || null) as any
      this.setData({
        sending: false,
        msgs: this.data.msgs.concat([{
          id: 'local_' + Date.now(), direction: 'out', msgType: 'media',
          content: String(d.content || '[富媒体] ' + String(m.name || '')),
          mediaPreview: pv, fileType: pv ? pv.fileType : Number(m.fileType) || 1,
          imageUrl: (pv && pv.imageUrl) || '',
          _time: new Date().toISOString(), _name: '我', _local: true
        }]),
        note: '已发送（' + String(m.name || '网络素材') + '）'
      })
      this.scrollBottom()
    } catch (e: any) {
      this.setData({ sending: false, err: '发送异常：' + String((e && e.message) || e) })
    }
  },
  toggleEmoji() { this.setData({ emojiOpen: !this.data.emojiOpen }) },
  insertEmoji(e: any) {
    const em = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.em) || '')
    this.setData({ draft: String(this.data.draft || '') + em, emojiOpen: false })
  },
  // 打开会话信息时补一次官方开关事件流水（C2C_MSG_RECEIVE / REJECT），
  // 让「谁在什么时候开启/关闭」有真凭实据；读失败不影响抽屉其它内容。
  async toggleInfo() {
    const open = !this.data.infoOpen
    this.setData({ infoOpen: open, prefEvents: [] })
    if (!open || this.data.activeKind !== 'friend' || !this.data.activeId) return
    try {
      const res: any = await call('c2c/msg_pref_events', { openid: this.data.activeId, limit: 5 })
      const list = (res && res.ok && res.data && res.data.list) || []
      this.setData({ prefEvents: Array.isArray(list) ? list : [] })
    } catch (e) { /* 事件流水读失败不影响会话信息 */ }
  },
  toggleRules() { this.setData({ showRules: !this.data.showRules }) },

  onKeyDown(e: any) {
    // Enter 发送、Shift+Enter 换行（QQ 桌面端一致）；输入法组合期间不拦截
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault()
      this.send()
    }
  },

  // ── 发送 ──
  passiveOf(list: any[], windowMs: number) {
    const hit = passiveCandidate(list, windowMs)
    if (!hit) return ''
    return String(hit.srcMsgId || hit.msgId || hit.id || '')
  },

  // 被动窗口已过后的显式重发：forceActive=true ⇒ 服务端不带 msg_id（走主动口径）。
  // 单独一个入口是为了让「消耗每日 2 条额度」这件事必须由用户点一下确认。
  resendActive() {
    this.setData({ dmForceActive: true, err: '' })
    this.send()
  },

  async send() {
    const kind = this.data.activeKind
    const id = String(this.data.activeId || '')
    if (!kind || !id) return
    const text = String(this.data.draft || '')
    const att = this.data.attach
    if (!text.trim() && !att) return
    this.setData({ sending: true, err: '', note: '' })
    try {
      if (kind === 'dm') {
        // 频道私信：官方 DMS 接口只开放 content（文本）/ markdown / embed / ark / image，
        // 没有「文件直传」通道 ⇒ 富媒体如实拒绝，绝不假装发送成功。
        const member = this.data.dmActive
        if (!member) { this.setData({ sending: false, err: '请先在左侧选择一个频道成员' }); return }
        // 官方接收侧表格里频道「图片 收发✅」，发送侧对应的是 multipart 专有字段
        // file_image（子频道与私信同构）——旧实现一律按「私信无附件通道」拒绝，
        // 是把「没有 msg_type/media 字段」错当成「不能发图」。
        // 视频/语音/文件：频道发送接口没有对应字段（文件明确不支持），如实拒绝。
        let dmImage = null as any
        if (att) {
          const ft = Number(att.fileType) || 1
          if (ft !== 1) {
            this.setData({ sending: false, err: '频道私信只能发图片（官方 file_image）；视频 / 语音 / 文件请在 QQ 客户端里发' })
            return
          }
          dmImage = { imageData: String(att.fileData || ''), imageName: String(att.name || 'image.png') }
        }
        if (!text.trim() && !dmImage) { this.setData({ sending: false, err: '请输入私信内容或选择图片' }); return }
        const sess = await this.ensureDmSession(member)
        // 被动优先：对方 5 分钟内有入站私信 ⇒ 带它的 msg_id，官方判定被动、不限条数。
        // 窗口外 / 没有入站 ⇒ 只能主动（每人每天 2 条）；用户显式点「改发主动消息」时 dmForceActive=true。
        const passiveId = this.data.dmForceActive ? '' : this.passiveOf(this.data.msgs, DM_PASSIVE_MS)
        const res = await callAuto('channel/op', {
          op: 'dms_send', dmsGuildId: sess.dmsGuildId, dmsChannelId: sess.channelId || '',
          userId: member.userId, sourceGuildId: String(this.data.dmGuildId || ''),
          content: text, msgId: passiveId, forceActive: !!this.data.dmForceActive,
          ...(dmImage || {})
        }, '发送中...', { mask: false })
        if (!res || !res.ok) {
          const msg = String((res && res.message) || '私信发送失败')
          // 会话 id 失效（409 / 304032-304034）：丢掉本地缓存，下次发送自动重建会话。
          // 不在这里静默重发——先让用户看清原因，再点一次即可。
          if (Number(res && res.code) === 409 || /304032|304033|304034|私信不存在|不是私信成员/.test(msg)) {
            const k = dmKey(String(this.data.dmGuildId || ''), String(member.userId || ''))
            const next = { ...(this.data.dmSessions || {}) }
            delete next[k]
            saveDmSessions(next)
            this.setData({ dmSessions: next, sending: false, err: msg + ' —— 已清除失效会话，再点一次会自动重建' })
            return
          }
          // 被动窗口已过（304027）：给一个显式的「改发主动消息」出口，绝不自动烧额度
          if (/304027|回复的消息过期/.test(msg)) {
            this.setData({
              sending: false, dmForceActive: true,
              err: '这条被动回复已超过 5 分钟有效期。可以点下方「改发主动消息」重发（会占用该成员每日 2 条主动额度）。'
            })
            return
          }
          this.setData({ sending: false, err: msg })
          return
        }
        // 官方 304023/304024 = 「异步调用成功，等待人工审核」：平台已收下，
        // 不是失败、也不是已送达。界面必须如实区分，绝不显示「发送失败」。
        const audit = !!(res.data && (res.data.audit === true || res.data.auditPending === true))
        const mid = String((res.data && res.data.messageId) || '')
        const mode = String((res.data && res.data.mode) || (passiveId ? 'passive' : 'active'))
        const newGid = String((res.data && res.data.dmsGuildId) || '')
        // 服务端重建过会话时把新 id 写回缓存，避免下一次又打到失效 id
        if (newGid && newGid !== String(sess.dmsGuildId || '')) {
          const k = dmKey(String(this.data.dmGuildId || ''), String(member.userId || ''))
          const next = { ...(this.data.dmSessions || {}) }
          next[k] = { ...(next[k] || {}), dmsGuildId: newGid, channelId: String(sess.channelId || ''), at: Date.now() }
          saveDmSessions(next)
          this.setData({ dmSessions: next })
        }
        this.setData({
          draft: '', attach: null, sending: false, emojiOpen: false, dmLastMsgId: mid,
          dmForceActive: false,
          dmQuota: (res.data && res.data.quota) || this.data.dmQuota,
          msgs: this.data.msgs.concat([{
            id: mid || ('local_' + Date.now()), direction: 'out', content: text,
            _time: new Date().toISOString(), _name: '我', msgId: mid, mode,
            // 本地回显要带附件与引用，否则"发出去的图"在自己的记录里是一条空消息。
            mediaList: dmImage
              ? [{ type: 'image', url: String(att && att.fileData || ''), filename: String(att && att.name || ''), local: true }]
              : [],
            quote: null,
            auditPending: audit, auditId: String((res.data && res.data.auditId) || '')
          }]),
          note: audit
            ? '私信已提交平台人工审核（官方 ' + String((res.data && res.data.auditCode) || '304023')
              + '）：平台已收下，审核通过前对方看不到，机器人无法查询进度或加急。'
              + (mode === 'active'
                ? '本条已计入今日主动额度；想立刻送达，让对方先在 QQ 私信里给机器人发一条，5 分钟内回复即走被动通道（不占额度）。'
                : '被动回复不占主动额度。')
            : (mode === 'passive'
              ? '私信已下发（被动回复，不占主动额度）'
              : '私信已下发（主动消息，已计入该成员今日 2 条额度）')
        })
        this.scrollBottom()
        this.loadDmThreads()
        return
      }
      if (kind === 'friend') {
        const passiveId = this.passiveOf(this.data.msgs, C2C_PASSIVE_MS)
        const payload: any = {
          targetOpenid: id,
          content: att ? '' : text,
          msgType: att ? 'media' : 'text',
          replyToMsgId: passiveId
        }
        if (att) Object.assign(payload, {
          fileType: att.fileType, fileData: att.fileData, fileName: att.name, mediaUrl: '', fileInfo: ''
        })
        const res = await callAuto('c2c/send', payload, '发送中...', { mask: false })
        if (!res || !res.ok) {
          this.setData({ sending: false, err: String((res && res.message) || '发送失败') })
          return
        }
        const d = (res.data || {}) as any
        this.setData({
          draft: '', attach: null, sending: false, emojiOpen: false,
          note: (d.passive ? '已被动回复' : '已作为主动消息发送') + (d.note ? ' · ' + d.note : '')
        })
        await this.selectPeer(id)
        this.loadPeers(true)
      } else if (att) {
        // 群聊富媒体：官方 /v2/groups/{group_openid}/files（file_data 直传）+ srv_send_msg=true 直接下发。
        // 🚨 file_data 必须是**裸 base64**，带 data:...;base64, 前缀会被官方拒（与单聊 uploadC2cFile 同口径）。
        const raw = String(att.fileData || '').replace(/^data:[^;]+;base64,/, '')
        const res = await callAuto('media/send_url', {
          targetType: 'group', targetId: id, url: '', fileType: att.fileType,
          fileData: raw, srvSendMsg: true
        }, '发送中...', { mask: false })
        if (!res || !res.ok) {
          this.setData({ sending: false, err: String((res && res.message) || '富媒体发送失败（官方未返回成功）') })
          return
        }
        this.setData({
          attach: null, draft: '', sending: false,
          msgs: this.data.msgs.concat([{
            id: 'local_' + Date.now(), direction: 'out', msgType: 'media',
            content: '[富媒体] ' + att.name, _time: new Date().toISOString(), _name: '我', _local: true
          }]),
          note: '富媒体已提交（' + att.name + '）'
        })
        this.scrollBottom()
      } else {
        const passiveId = this.passiveOf(this.data.msgs, GROUP_PASSIVE_MS)
        const res = await callAuto('group/send_message', {
          groupOpenid: id, content: text, msgType: 'text', msgId: passiveId
        }, '发送中...', { mask: false })
        if (!res || !res.ok) {
          this.setData({ sending: false, err: String((res && res.message) || '发送失败') })
          return
        }
        // 群聊出站消息官方无回读接口 ⇒ 本地乐观回显并标注，刷新页面后以入站记录为准
        const echo = {
          id: 'local_' + Date.now(), direction: 'out', content: text,
          _time: new Date().toISOString(), _name: '我', _local: true
        }
        this.setData({
          draft: '', sending: false, emojiOpen: false,
          msgs: this.data.msgs.concat([echo]),
          note: passiveId ? '已按被动回复发送（5 分钟窗口内）' : '已作为主动消息发送'
        })
        this.scrollBottom()
      }
    } catch (e: any) {
      this.setData({ sending: false, err: '发送异常：' + String((e && e.message) || e) })
    }
  },

  // 以指定形态发送草稿：Markdown / 流式 / 输入中。
  // 群聊只开放文本与 Markdown（官方群接口没有流式与输入中）；其余形态在群聊下如实拒绝，不假装成功。
  async sendAs(kind: string) {
    const text = String(this.data.draft || '')
    const id = String(this.data.activeId || '')
    const isGroup = this.data.activeKind === 'group'
    if (!id) return
    // 频道私信：官方 DMS 只接受 content 文本，没有 markdown / 流式 / 输入中通道。
    // 直接走普通 send()（文本），不让用户以为点了 Markdown 就真发成 Markdown。
    if (this.data.activeKind === 'dm') {
      return this.setData({ err: '频道私信只支持文本发送（官方 DMS 接口未开放 Markdown / 流式 / 输入中）' })
    }
    if (isGroup && (kind === 'stream' || kind === 'input')) {
      return this.setData({ err: '群聊暂不支持流式与输入中（官方群接口未开放），可改用 Markdown' })
    }
    if (kind !== 'input' && !text.trim()) return this.setData({ err: '请先输入内容' })
    this.setData({ sending: true, err: '', note: '' })
    try {
      const passiveId = this.passiveOf(this.data.msgs, isGroup ? GROUP_PASSIVE_MS : C2C_PASSIVE_MS)
      if (isGroup) {
        const res = await callAuto('group/send_message', { groupOpenid: id, content: text, msgType: kind, msgId: passiveId }, '发送中...', { mask: false })
        if (!res || !res.ok) { this.setData({ sending: false, err: String((res && res.message) || '发送失败') }); return }
        this.setData({
          draft: '', sending: false,
          msgs: this.data.msgs.concat([{ id: 'local_' + Date.now(), direction: 'out', content: text, msgType: kind, _time: new Date().toISOString(), _name: '我', _local: true }]),
          note: kind === 'markdown' ? '已按 Markdown（msg_type=2）发送' : '已发送'
        })
        this.scrollBottom()
        return
      }
      const payload: any = { targetOpenid: id, content: text, msgType: kind, replyToMsgId: passiveId }
      if (kind === 'stream') Object.assign(payload, { chunkSize: 120, chunkInterval: 0, inputMode: 'replace', contentType: 'markdown' })
      if (kind === 'input') payload.inputSecond = 5
      const res = await callAuto('c2c/send', payload, '发送中...', { mask: false })
      if (!res || !res.ok) { this.setData({ sending: false, err: String((res && res.message) || '发送失败') }); return }
      const d = (res.data || {}) as any
      this.setData({
        draft: '', sending: false,
        note: kind === 'stream' ? ('流式已发送 ' + (d.chunks || 0) + ' 片' + (d.passive ? ' · 被动回复' : ''))
          : kind === 'input' ? '已发送「正在输入」状态 5 秒'
            : (kind === 'markdown' ? '已按 Markdown（msg_type=2）发送' : '已发送')
      })
      await this.selectPeer(id)
      this.loadPeers(true)
    } catch (e: any) {
      this.setData({ sending: false, err: '发送异常：' + String((e && e.message) || e) })
    }
  },

  scrollBottom() {
    setTimeout(() => {
      const el = document.getElementById('qq-msgs')
      if (el) el.scrollTop = el.scrollHeight
    }, 30)
  },

  // 点消息下方的内联键盘按钮（与 QQ 内点击同效）。
  //   · 指令型（type=2）：把 action.data 当一条消息发出去 —— QQ 里点按钮本质就是发这条指令；
  //   · 链接型（type=0）：交系统浏览器打开（主窗口 setWindowOpenHandler 已拦站内导航）；
  //   · 回调型（type=1）：官方靠 INTERACTION_CREATE 事件驱动，桌面端没有这条通道，
  //     如实提示「需在 QQ 内点击」，绝不假装点了就等于触发回调。
  async clickKb(e: any) {
    const el = e && e.currentTarget
    const data = String((el && el.dataset && el.dataset.kb) || '')
    const type = Number((el && el.dataset && el.dataset.kbType) || 2)
    if (type === 1) {
      wx.showToast({ title: '该按钮为回调型，需在 QQ 内点击', icon: 'none' })
      return
    }
    if (!data) return
    if (type === 0) {
      if (/^https?:\/\//i.test(data)) window.open(data, '_blank')
      else wx.showToast({ title: '按钮链接不可用', icon: 'none' })
      return
    }
    // 指令型：先落到草稿再走统一发送链路（被动/主动判定、错误提示全部复用，不另开一条发送路径）
    this.setData({ draft: data })
    await this.send()
  },

  // ── 官方用户资料（只读真值）──
  async fetchUserInfo() {
    const uid = String(this.data.activeId || '')
    if (!uid) return
    this.setData({ userInfoLoading: true, userInfoError: '', userInfo: null })
    try {
      const res = await call('c2c/official_info', { userOpenid: uid })
      if (res && res.ok && res.data) this.setData({ userInfo: res.data })
      else this.setData({ userInfoError: String((res && res.message) || '官方接口未返回真值（fail-closed）') })
    } catch (e: any) {
      this.setData({ userInfoError: '调用异常：' + String((e && e.message) || e) })
    } finally {
      this.setData({ userInfoLoading: false })
    }
  },
  onAvatarError(e: any) {
    const el = e && (e.currentTarget || e.target)
    if (!el) return
    // 只藏图不够：容器会剩一块空灰底（频道成员头像是明文 http，被 CSP 拦掉时整列灰圆）。
    // 藏图的同时给容器挂 av-fb，用 CSS ::after 读 data-i 回退成首字占位。
    if (el.style) el.style.display = 'none'
    const box = el.parentElement
    if (box && box.classList) box.classList.add('av-fb')
  },

  render(ctx: any) {
    const d = ctx.data
    const sections = buildSections(filterPeers(d.peers, d.q), d.store)
    const groupRows = (d.groups || []).filter((g: any) => {
      const kw = String(d.q || '').trim().toLowerCase()
      if (!kw) return true
      return String(g.name || '').toLowerCase().indexOf(kw) >= 0 || String(g.id || '').toLowerCase().indexOf(kw) >= 0
    })
    const active = d.activeKind === 'friend'
      ? (d.peers || []).find((p: any) => p.openid === d.activeId)
      : d.activeKind === 'group'
        ? (d.groups || []).find((g: any) => g.id === d.activeId)
        : (d.dmActive || null)
    // 单聊消息接收开关：官方事件状态（null = 尚未收到事件）、本软件开关、最近事件时间
    const msgOfficial = active && active.msgPref ? active.msgPref.enabled : null
    const msgLocal = active && active.msgPref ? active.msgPref.localEnabled : null
    const msgPrefAt = active && active.msgPref ? active.msgPref.lastEventAt : null
    const prefRows = (d.prefEvents || []).filter((x: any) => String(x.openid || '') === String(d.activeId || ''))
    const activeName = d.activeKind === 'friend'
      ? (active ? nameOf(active) : '未选择会话')
      : d.activeKind === 'group'
        ? (active ? String(active.name || '未命名群') : '未选择会话')
        : (active ? (String(active.nick || active.username || '').trim() || ('频道用户·' + tailOf(d.activeId))) : '未选择会话')
    const passiveId = d.activeKind === 'friend'
      ? ctx.passiveOf(d.msgs, C2C_PASSIVE_MS)
      : d.activeKind === 'dm'
        // dmForceActive：用户已明确选择「改发主动消息」时，界面不能再显示成被动口径
        ? (d.dmForceActive ? '' : ctx.passiveOf(d.msgs, DM_PASSIVE_MS))
        : ctx.passiveOf(d.msgs, GROUP_PASSIVE_MS)
    // 频道私信成员列表：本地检索（官方成员接口只有 after/limit，没有搜索参数）
    const dmKw = String(d.q || '').trim().toLowerCase()
    const dmRows = (d.dmMembers || []).filter((m: any) => {
      if (!dmKw) return true
      const roles = Array.isArray(m.roles) ? m.roles.join(' ') : ''
      return [m.nick, m.username, m.userId, roles]
        .some(v => String(v == null ? '' : v).toLowerCase().indexOf(dmKw) >= 0)
    }).slice().sort((a: any, b: any) => {
      // 有私信记录的排前面，按最近时间倒序；其余保持官方返回顺序
      const ta = d.dmThreads[a.userId], tb = d.dmThreads[b.userId]
      const va = ta ? new Date(ta.lastTime || 0).getTime() : 0
      const vb = tb ? new Date(tb.lastTime || 0).getTime() : 0
      return vb - va
    })
    const dmMemberLabel = (m: any) => {
      const n = String(m.nick || m.username || '').trim()
      return n || ('频道用户·' + tailOf(m.userId))
    }
    // 经典模式顶部账户区：头像/昵称取 auth/profile_get，缺头像回落到首字
    const meP = d.meProfile || {}
    const meName = String(meP.nickname || meP.username || '我')
    const meAv = safeAvatarUrl(meP.avatar)
    // 2026-12-13 用户口径「隐藏这两个」⇒ 账户区的「好友 N / 群 N」勋章胶囊整体不再渲染，
    //    右侧只留天气 + T 恤两个图标（见下方 .qq-classic-right）。
    //    （原来这里按 c2c/peers 真实聚合算 friendCount/groupRows 组装 medals，现已无消费方。）

    return (
      <div className={'qq-chat' + (d.activeKind ? ' conv-open' : '')}>
        {/* ══ 左栏：搜索 + 好友/群聊/频道私信 + 列表 ══ */}
        <aside className="qq-list">
          {/* 经典模式：聊天区收起，列表顶部是 QQ 主面板式的账户区
              （56px 大头像 + 昵称 + 在线态 + 一排快捷图标；**鼠标悬停头像**即出资料卡） */}
          {d.uiMode === 'classic' && (
            <div className="qq-classic-head" id="qq-classic-head">
              <div className="qq-classic-row">
                <button className="qq-classic-av" data-i={initialOf(meName)} title="我的资料（悬停查看）"
                  aria-label="我的资料" aria-expanded={d.meCardOpen ? 'true' : 'false'}
                  onMouseEnter={ctx.hoverMeCard} onMouseLeave={ctx.leaveMeCard}
                  onFocus={ctx.hoverMeCard} onBlur={ctx.leaveMeCard}
                  onClick={ctx.toggleMeCard}>
                  {meAv
                    ? <img src={meAv} alt={meName} onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
                    : <span>{initialOf(meName)}</span>}
                  <i className="qq-classic-dot" aria-hidden="true" />
                </button>
                <div className="qq-classic-me">
                  <b>{meName}</b>
                  {/* 2026-12-12 用户口径：去掉「在线」两字（原来挤成竖排），
                      登录方式改用统一中文标签「本机账号」，整行不折行 */}
                  <span className="qq-classic-sub" title={loginTypeTitle(meP.loginType)}>
                    <i className="qq-classic-on" aria-hidden="true" />
                    <span className="qq-classic-sub-t">{loginTypeLabel(meP.loginType)}</span>
                  </span>
                </div>
                {/* 天气 + 界面风格：2026-12-12 用户口径「两个按钮下移，放在『好友 14 / 群 11』的左边」。
                    与标题栏那份是同一个组件（layout/HeadTools.tsx）—— 只有一份天气逻辑、一份跳转逻辑。
                    2026-12-13 用户口径「隐藏这两个」⇒ 好友/群聊两个勋章胶囊不再渲染，
                    右侧只剩天气 + T 恤两个图标（并放大靠右）。 */}
                {/* 2026-12-13 用户口径：账户区中央增加「机器人等级」机甲签到勋章入口，
                    点击打开应用内签到弹窗（不跳外链）。勋章与工具区各用 margin-left:auto 平分空白。 */}
                <CheckinMedal />
                <div className="qq-classic-right">
                  <div className="qq-classic-tools">
                    <StyleButton />
                    <WeatherButton />
                  </div>
                </div>
              </div>
              {/* 账户区只留「头像 + 昵称 + 在线态」这一行：个人中心/编辑资料/设置 三个入口
                  在头像资料卡里已有（用户口径：「点击头像，下面都有」），不再重复排一排按钮。
                  页面因此更窄，图标栏也就能下移到「好友/群聊」那一行（见 layout.css）。 */}
              {d.meCardOpen && (
                /* 悬停打开：卡片自己也要吃掉 mouseenter/leave，否则鼠标一离开头像就关、点不到按钮。
                   放在账户区内部，top: calc(100% + 6px) 让它永远贴着下沿，不用写死像素。 */
                <div className="qq-usercard-wrap"
                  onMouseEnter={ctx.hoverMeCard} onMouseLeave={ctx.leaveMeCard}>
                  <UserCard profile={d.meProfile} loading={d.meLoading} error={d.meError}
                    onClose={ctx.closeMeCard} onNav={ctx.navTo} />
                </div>
              )}
            </div>
          )}
          <div className="qq-list-head">
            <div className="qq-search">
              <Icon name="search" size={14} />
              <input
                placeholder={d.tab === 'friend' ? '搜索好友 / OpenID 尾号'
                  : d.tab === 'group' ? '搜索群名 / 群 OpenID' : '搜索频道成员 / user_id / 身份组'}
                value={d.q} onChange={ctx.onSearch} />
            </div>
            {d.tab === 'friend' && (
              <>
                {/* 官方资料同步：GET /v2/users/{openid}/info（昵称 / 头像原图 / 是否接受主动推送） */}
                <button
                  className={'qq-iconbtn' + (d.profileBusy ? ' active' : '')}
                  title={d.profileBusy ? '正在同步官方资料…' : '同步官方昵称 / 头像'}
                  disabled={d.profileBusy}
                  onClick={ctx.onSyncProfiles}
                >
                  <Icon name="refresh" size={15} />
                </button>
                <button className={'qq-iconbtn' + (d.addingGroup ? ' active' : '')} title="新建分组" onClick={ctx.startAddGroup}>
                  <Icon name="plus" size={15} />
                </button>
              </>
            )}
          </div>

          <div className="qq-seg">
            <button className={d.tab === 'friend' ? 'active' : ''} data-tab="friend" onClick={ctx.switchTab}>好友</button>
            <button className={d.tab === 'group' ? 'active' : ''} data-tab="group" onClick={ctx.switchTab}>群聊</button>
            <button className={d.tab === 'dm' ? 'active' : ''} data-tab="dm" onClick={ctx.switchTab}>频道私信</button>
          </div>

          <div className="qq-list-scroll">
            {d.addingGroup && (
              <div className="qq-inline-edit">
                <input autoFocus placeholder="分组名称，如「特别关心」" value={d.newGroupName} onChange={ctx.onNewGroupName}
                  onKeyDown={(e: any) => { if (e.key === 'Enter') ctx.confirmAddGroup() }} />
                <button className="ok" onClick={ctx.confirmAddGroup}>建</button>
                <button className="cancel" onClick={ctx.cancelAddGroup}>取消</button>
              </div>
            )}

            {d.tab === 'friend' && sections.map((sec: any) => {
              const collapsed = !!d.collapsed[sec.id]
              const canEdit = sec.id !== DEFAULT_GROUP_ID
              return (
                <div className="qq-group" key={sec.id}>
                  <div className={'qq-group-head' + (collapsed ? ' collapsed' : '')} data-gid={sec.id} onClick={ctx.toggleSection}>
                    <span className="qq-caret"><Icon name="chevronDown" size={13} /></span>
                    {d.renamingId === sec.id ? (
                      <div className="qq-inline-edit" style={{ flex: 1, padding: 0 }} onClick={(e: any) => e.stopPropagation()}>
                        <input autoFocus value={d.renameName} onChange={ctx.onRenameName}
                          onKeyDown={(e: any) => { if (e.key === 'Enter') ctx.confirmRename() }} />
                        <button className="ok" onClick={ctx.confirmRename}>存</button>
                        <button className="cancel" onClick={ctx.cancelRename}>取消</button>
                      </div>
                    ) : (
                      <>
                        <span className="qq-group-name">{sec.name}</span>
                        <span className="qq-group-count">{sec.peers.length}</span>
                        {canEdit && (
                          <button className="qq-group-more" title="分组操作" data-gid={sec.id} onClick={ctx.toggleGroupMenu}>
                            <Icon name="menu" size={13} />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {d.groupMenu === sec.id && (
                    <div className="qq-menu" style={{ position: 'relative', left: 8, marginBottom: 6 }}>
                      <button data-gid={sec.id} onClick={ctx.startRename}><Icon name="edit" size={14} />重命名分组</button>
                      <button data-gid={sec.id} onClick={ctx.removeGroup}><Icon name="trash" size={14} />删除分组</button>
                    </div>
                  )}
                  {!collapsed && sec.peers.map((p: any) => (
                    <div key={p.openid} style={{ position: 'relative' }}>
                      <button className={'qq-peer' + (d.activeKind === 'friend' && d.activeId === p.openid ? ' active' : '')}
                        onClick={() => ctx.selectPeer(p.openid)}>
                        {/* 鼠标停在这个头像上 → 弹出好友资料卡（含 OpenID）；停在卡片上也一直显示，
                            光标离开「头像 + 卡片」满 0.5 秒才由主进程收窗（留够时间挪过去点按钮） */}
                        <span className="qq-peer-av" data-i={initialOf(nameOf(p))} data-oid={p.openid}
                          onMouseEnter={ctx.hoverPeerCard} onMouseLeave={ctx.leavePeerCard}>
                          {p.avatar ? <img src={p.avatar} alt="" onError={ctx.onAvatarError} /> : initialOf(nameOf(p))}
                        </span>
                        <span className="qq-peer-main">
                          <span className="qq-peer-top">
                            <span className="qq-peer-name">{nameOf(p)}</span>
                            <span className="qq-peer-time">{shortClock(p.lastTime)}</span>
                          </span>
                          {/* 用户口径（2026-12-12）：列表里只留头像 + 昵称（+ 时间），
                              不显示对话内容——消息预览让整列变得又长又乱。原话：
                              「用户除了头像和用户名，不需要在列表中显示对话内容」。
                              消息预览仍可在会话里看，列表这里不再重复。 */}
                        </span>
                        {p.unread > 0 && <span className="qq-peer-badge">{p.unread > 99 ? '99+' : p.unread}</span>}
                      </button>
                      <button className="qq-group-more" title="移动到分组" data-oid={p.openid} onClick={ctx.togglePeerMenu}
                        style={{ position: 'absolute', right: 6, bottom: 6 }}>
                        <Icon name="menu" size={13} />
                      </button>
                      {d.peerMenu === p.openid && (
                        <div className="qq-menu" style={{ right: 8, top: 44 }}>
                          <div className="qq-pop-title" style={{ padding: '4px 9px' }}>移动到分组</div>
                          {sections.map((s: any) => (
                            <button key={s.id} className={d.store.assign[p.openid] === s.id || (s.id === DEFAULT_GROUP_ID && !d.store.assign[p.openid]) ? 'cur' : ''}
                              data-gid={s.id} data-oid={p.openid} onClick={ctx.movePeerTo}>
                              <Icon name="group" size={13} />{s.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {!collapsed && sec.peers.length === 0 && (
                    <div className="qq-empty" style={{ padding: '6px 10px', textAlign: 'left' }}>暂无好友</div>
                  )}
                </div>
              )
            })}

            {d.tab === 'friend' && !d.loading && sections.every((s: any) => s.peers.length === 0) && (
              <div className="qq-empty">
                还没有单聊记录。<br />用户私聊机器人后，这里会出现会话。
              </div>
            )}

            {d.tab === 'group' && groupRows.map((g: any) => (
              <button key={g.id} className={'qq-peer' + (d.activeKind === 'group' && d.activeId === g.id ? ' active' : '')}
                onClick={() => ctx.selectGroup(g.id)}>
                {/* 悬停群头像 → 群资料卡（含群 OpenID / 群简介 / 分类 / 标签 / 人数） */}
                <span className="qq-peer-av" data-i={initialOf(g.name)} data-gid={g.id} style={{ borderRadius: 9 }}
                  onMouseEnter={ctx.hoverGroupCard} onMouseLeave={ctx.leaveGroupCard}>
                  {g.avatar ? <img src={g.avatar} alt="" onError={ctx.onAvatarError} /> : initialOf(g.name)}
                </span>
                <span className="qq-peer-main">
                  <span className="qq-peer-top">
                    <span className="qq-peer-name">{g.name}</span>
                    <span className="qq-peer-time">{shortClock(g.lastSeen)}</span>
                  </span>
                  <span className="qq-peer-preview">{g.memberLabel || ('已知成员 ' + (g.knownMemberCount || 0) + ' 人')}</span>
                </span>
              </button>
            ))}
            {d.tab === 'group' && groupRows.length === 0 && (
              <div className="qq-empty">
                暂无群聊。QQ 官方不提供「机器人所在群」列表接口：<br />
                在群里 @ 机器人发一条消息后，群会自动出现在这里。
              </div>
            )}

            {/* ── 频道私信：源频道 + 成员列表（点成员直接开会话）── */}
            {d.tab === 'dm' && (
              <>
                <div className="qq-dm-bar">
                  <select value={d.dmGuildId} onChange={ctx.onDmGuild} title="选择源频道">
                    {d.dmGuilds.length === 0 && <option value="">（无频道，请先在频道管理同步）</option>}
                    {d.dmGuilds.map((g: any) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <button className="qq-dm-btn" disabled={!d.dmGuildId || d.dmMembersBusy} onClick={ctx.loadDmMembers}>
                    {d.dmMembersBusy ? '读取中…' : '读取成员'}
                  </button>
                </div>
                {!!d.dmHint && <div className="qq-dm-hint">{d.dmHint}</div>}
                {d.dmMembers.length > 0 && (
                  <div className="qq-dm-count">
                    共 {d.dmMembers.length} 人
                    {d.dmAfter ? '（可继续读取更多）' : '（已到最后一页）'}
                    {dmRows.length !== d.dmMembers.length ? ' · 匹配 ' + dmRows.length + ' 人' : ''}
                  </div>
                )}

                {dmRows.map((m: any) => {
                  const th = d.dmThreads[m.userId]
                  return (
                    <button key={m.userId}
                      className={'qq-peer' + (d.activeKind === 'dm' && d.activeId === m.userId ? ' active' : '')}
                      onClick={() => ctx.selectDm(m)}>
                      <span className="qq-peer-av" data-i={initialOf(dmMemberLabel(m))}>
                        {m.avatar ? <img src={m.avatar} alt="" onError={ctx.onAvatarError} /> : initialOf(dmMemberLabel(m))}
                      </span>
                      <span className="qq-peer-main">
                        <span className="qq-peer-top">
                          <span className="qq-peer-name">{dmMemberLabel(m)}</span>
                          <span className="qq-peer-time">{shortClock(th && th.lastTime)}</span>
                        </span>
                        <span className="qq-peer-preview">
                          {th && th.preview
                            ? th.preview
                            : ('user_id ' + String(m.userId || '') + (Array.isArray(m.roles) && m.roles.length ? ' · 身份组 ' + m.roles.join('、') : ''))}
                        </span>
                      </span>
                    </button>
                  )
                })}

                {d.dmMembers.length > 0 && !!d.dmAfter && (
                  <button className="qq-dm-more" disabled={d.dmMoreBusy} onClick={ctx.loadDmMore}>
                    {d.dmMoreBusy ? '读取中…' : '读取更多成员'}
                  </button>
                )}

                {!d.dmMembersBusy && d.dmMembers.length === 0 && (
                  <div className="qq-empty">
                    点上方「读取成员」拉取该频道成员（官方仅私域机器人可读）。<br />
                    点击成员即可直接发起私信。
                  </div>
                )}
              </>
            )}
          </div>

          {/* 好友资料卡：鼠标停在会话头像上就弹出（含 OpenID）。fixed 定位，坐标在
              hoverPeerCard 里按头像矩形算好并夹回窗口内；卡片自己接管 mouseenter，
              鼠标挪上去不会被 0.5 秒宽限后的自动关闭打断。 */}
          {d.hoverPeer && (
            <PeerCard peer={d.hoverPeer} at={d.peerCardAt}
              onClose={ctx.closePeerCard} onOpen={ctx.openPeerFromCard} />
          )}
          {/* 群资料卡（纯浏览器回退；桌面端走 card/open 独立小窗） */}
          {d.hoverGroup && (
            <GroupCard info={d.hoverGroup} official={null} at={d.groupCardAt}
              onClose={ctx.closeGroupCard} onOpen={ctx.openGroupFromCard} />
          )}
        </aside>

        {/* ══ 右栏：会话 ══ */}
        <section className="qq-conv">
          {!d.activeKind ? (
            <div className="qq-conv-empty">
              <span className="qq-conv-empty-ico"><Icon name="chat" size={52} /></span>
              <div>选择一个好友、群聊或频道成员开始对话</div>
              <div style={{ fontSize: 12 }}>左侧「好友 / 群聊 / 频道私信」切换；好友可「⋯」移动到自定义分组</div>
            </div>
          ) : (
            <>
              <header className="qq-conv-head">
                {/* 窄屏返回列表：只在媒体查询里显示 */}
                <button className="qq-back" title="返回列表" onClick={() => ctx.setData({ activeKind: '', activeId: '', msgs: [] })}>
                  <Icon name="arrowLeft" size={17} />
                </button>
                <span className="qq-msg-av" data-i={initialOf(activeName)} style={{ width: 36, height: 36 }}>
                  {active && active.avatar
                    ? <img src={active.avatar} alt="" onError={ctx.onAvatarError} />
                    : initialOf(activeName)}
                </span>
                <div className="qq-conv-title">
                  <b>{activeName}</b>
                  <span>
                    {d.activeKind === 'friend'
                      ? ('OpenID 尾号 ' + tailOf(d.activeId)
                        + (passiveId ? ' · 被动回复窗口内'
                          : (active && active.canProactive === false ? ' · 主动消息不可发' : ' · 主动消息')))
                      : d.activeKind === 'dm'
                        ? ('频道私信 · user_id ' + String(d.activeId).slice(-6)
                          + (passiveId ? ' · 可被动回复' : ' · 主动私信（每日配额）'))
                        : ('群 OpenID 尾号 ' + tailOf(d.activeId) + (passiveId ? ' · 被动回复窗口内' : ' · 主动消息'))}
                  </span>
                </div>
                <div className="qq-conv-acts">
                  <button className={'qq-iconbtn' + (d.infoOpen ? ' active' : '')} title="会话信息" onClick={ctx.toggleInfo}>
                    <Icon name="infoCircle" size={15} />
                  </button>
                  <button className="qq-iconbtn" title="使用说明与频控" onClick={ctx.toggleRules}>
                    <Icon name="alert" size={15} />
                  </button>
                  <button className="qq-iconbtn" title="高级控制台（历史/撤回/分享链接）"
                    onClick={() => { window.location.hash = '#/c2c/console' }}>
                    <Icon name="control" size={15} />
                  </button>
                </div>
              </header>

              {d.showRules && (
                <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg-1)', fontSize: 12, color: 'var(--text-2)', lineHeight: 1.7 }}>
                  · 被动回复：单聊收到消息后 60 分钟内、每条最多 4 次；群聊 5 分钟窗口内。<br />
                  · 主动消息：认证 10 QPS；未认证 5 QPS 且 30 QPM；单关系 20 QPM、每好友每天 1000 条。<br />
                  · 撤回：发送超过 2 分钟不可撤回（高级控制台可撤回）。<br />
                  · 富媒体：本地直传 ≤5MB；超过请改用公网 URL。<br />
                  · 频道私信：必须先与对方建立私信会话（用成员 user_id + 源频道）；<b>只支持文本</b>，主动私信每人每天 2 条、每个机器人每天 200 条。
                </div>
              )}

              <div className="qq-msgs" id="qq-msgs">
                {d.msgsLoading && <div className="qq-empty">加载中…</div>}
                {!d.msgsLoading && d.msgs.length === 0 && (
                  <div className="qq-empty">
                    {d.activeKind === 'group'
                      ? (d.groupHint || '本地暂无该群消息：机器人收到群消息后才会落库。')
                      : d.activeKind === 'dm'
                        ? <>暂无该成员的私信记录（官方无私信历史接口，只显示本地留档）。<br />
                          直接发一条即可建立私信会话 —— 注意：对方 5 分钟内没给机器人发过私信时，这条算<b>主动消息</b>（每个机器人每天对同一用户仅 2 条，且需平台人工审核，审核通过前对方看不到）。</>
                        : '还没有往来消息，发一条试试。'}
                  </div>
                )}
                {!d.msgsLoading && d.msgs.map((m: any, i: number) => {
                  const prev = i > 0 ? d.msgs[i - 1] : null
                  const out = m.direction === 'out'
                  const nm = String(m._name || m.name || '')
                  // 该条消息自带的内联键盘（官方 keyboard）。老记录没有这个字段 → 空数组，零影响。
                  const kbRows = keyboardRowsOf(m.keyboard)
                  return (
                    <React.Fragment key={m.id || i}>
                      {needTimeDivider(prev, m) && <div className="qq-day">{clockFull(m._time || m.time)}</div>}
                      <div className={'qq-msg' + (out ? ' out' : '')}>
                        <span className="qq-msg-av" data-i={initialOf(out ? '我' : nm)}>
                          {!out && m.avatar ? <img src={m.avatar} alt="" onError={ctx.onAvatarError} /> : initialOf(out ? '我' : nm)}
                        </span>
                        <div className="qq-msg-body">
                          {!out && <div className="qq-msg-name">{nm || '对方'}</div>}
                          <div className={'qq-bubble' + (ctx.isRecalled(m) ? ' recalled' : '')}>
                            {ctx.isRecalled(m) && <div className="qq-recalled-hint">你撤回了一条消息</div>}
                            <div className={ctx.isRecalled(m) ? 'qq-recall-hidden' : undefined}>
                            {/* 引用消息（频道私信官方 message_type=103 / message_reference）：
                                被引用内容挂在正文上方；内容不可见时如实标注，不假装没引用。 */}
                            {!!m.quote && (
                              <div className="qq-quote">
                                引用 {String((m.quote && m.quote.messageId) || '').slice(0, 10)}…
                                {m.quote && m.quote.content ? '：' + m.quote.content : '（内容不可见）'}
                              </div>
                            )}
                            {/* 正文按官方 Markdown 子集渲染：换行/引用/列表/加粗与 QQ 里一致。
                                `previewOf` 是「左栏摘要」口径（把 \s+ 压成空格），拿它渲染正文
                                会把整条消息压成一行（用户截图对比的正是这个问题），这里绝不用它。
                                真富媒体（图片/语音/视频）有可展示副本时不再叠加 `[富媒体] 文件名`：
                                QQ 里只有图/语音条，桌面端也不该多一行占位。 */}
                            {isRichTextMsg(m)
                              ? <QqMarkdown text={String(m.content || '')} />
                              : (mediaKindOf(m) && mediaSrcOf(m) ? null : (previewOf(m) || '（空消息）'))}
                            {!isRichTextMsg(m) && <MediaBubble m={m} />}
                            {/* 频道附件（图片/视频/语音/文件）：官方接收侧这四类都走 attachments，
                                内容类型用 content_type 区分。图片直接显，其余给类型 + 文件名 + 打开。 */}
                            {Array.isArray(m.mediaList) && m.mediaList.length > 0 && (
                              <div className="qq-media-list">
                                {m.mediaList.map((x: any, xi: number) => (
                                  x.type === 'image' && x.url
                                    ? <img key={'ml' + xi} className="qq-media-img" src={String(x.url)} alt={x.filename || '图片'} />
                                    : (
                                      <div key={'ml' + xi} className="qq-media-file">
                                        [{x.type === 'image' ? '图片' : x.type === 'video' ? '视频' : x.type === 'voice' ? '语音' : x.type === 'file' ? '文件' : x.type}]
                                        {' '}{x.filename || '（未命名）'}
                                        {x.url ? <a href={String(x.url)} target="_blank" rel="noreferrer"> 打开</a> : '（平台未回传地址）'}
                                      </div>
                                    )
                                ))}
                              </div>
                            )}
                            </div>
                          </div>
                          {/* 内联键盘：QQ 里回复下方的那排按钮。官方把按钮挂在消息上，
                              这里同样按消息记录渲染，点指令型按钮=发出该指令（与 QQ 内点击同效）。 */}
                          {kbRows.length > 0 && (
                            <div className="qq-kb">
                              {kbRows.map((row: any[], ri: number) => (
                                <div className="qq-kb-row" key={'kb' + ri}>
                                  {row.map((btn: any, bi: number) => (
                                    <button
                                      className="qq-kb-btn"
                                      key={btn.id || ('b' + ri + '_' + bi)}
                                      data-kb={btn.data}
                                      data-kb-type={btn.type}
                                      title={btn.type === 1 ? '回调按钮：需在 QQ 内点击' : (btn.url || btn.data)}
                                      onClick={ctx.clickKb}
                                    >{btn.label}</button>
                                  ))}
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="qq-msg-meta">
                            {shortClock(m._time || m.time)}
                            {m._local ? ' · 已发送（本地回显）' : ''}
                            {m.msgType === 'media' ? ' · 富媒体' : ''}
                            {m.auditPending ? ' · 审核中（对方暂不可见）' : ''}
                          </div>
                          {ctx.canRecall(m) && (
                            <button
                              className={'qq-recall-btn' + (d.recallConfirm === ctx.recallKey(m) ? ' confirm' : '')}
                              title={d.recallConfirm === ctx.recallKey(m)
                                ? '再点一次确认撤回'
                                : (d.activeKind === 'dm' ? '按官方文档撤回这条私信' : '撤回这条消息（官方限发出后 2 分钟内）')}
                              disabled={d.recallBusy === ctx.recallKey(m)}
                              onClick={() => ctx.recallMessage(m, d.recallConfirm === ctx.recallKey(m))}
                            >{d.recallBusy === ctx.recallKey(m) ? '撤回中…'
                              : (d.recallConfirm === ctx.recallKey(m) ? '确认撤回' : '撤回')}</button>
                          )}
                        </div>
                      </div>
                    </React.Fragment>
                  )
                })}
              </div>

              <div className="qq-composer" style={{ position: 'relative' }}>
                {!!d.err && (
                  <div className="qq-errline">
                    {d.err}
                    {/* 被动窗口已过：给显式出口，绝不自动把消息改成主动（会烧掉每日 2 条额度） */}
                    {d.activeKind === 'dm' && d.dmForceActive && (
                      <button className="qq-errline-act" onClick={ctx.resendActive}>改发主动消息</button>
                    )}
                  </div>
                )}
                {!!d.note && <div className="qq-passive">{d.note}</div>}
                {d.attach && (
                  <div className="qq-chip">
                    <Icon name={d.attach.fileType === 1 ? 'image' : d.attach.fileType === 3 ? 'mic' : 'file'} size={13} />
                    {d.attach.name}（{Math.round(d.attach.size / 1024)}KB）
                    <button title="移除" onClick={ctx.clearAttach}><Icon name="close" size={12} /></button>
                  </div>
                )}
                {d.emojiOpen && (
                  <div className="qq-emoji">
                    {EMOJIS.map(em => <button key={em} data-em={em} onClick={ctx.insertEmoji}>{em}</button>)}
                  </div>
                )}
                {/* 网络素材：原「富媒体」页的网上搜索 + 直链，目标就是当前会话 */}
                {d.mediaOpen && (
                  <MediaPicker kind={d.activeKind} onPick={ctx.onPickMedia} onClose={ctx.toggleMedia} />
                )}
                <div className="qq-toolbar">
                  <button className="qq-tool" title="表情" onClick={ctx.toggleEmoji}><Icon name="smile" size={17} /></button>
                  <button className="qq-tool" title={d.activeKind === 'dm' ? '频道私信只支持发图片，网络素材请在 QQ 客户端发' : '网络素材（搜索图片/视频/音频，或填直链）'}
                    disabled={d.activeKind === 'dm'} onClick={ctx.toggleMedia}>
                    <Icon name="globe" size={17} />
                  </button>
                  <label className="qq-tool" title="图片（≤10MB；频道私信走官方 file_image 直传）"
                    style={{ cursor: 'pointer' }}>
                    <Icon name="image" size={17} />
                    <input type="file" accept="image/*" style={{ display: 'none' }}
                      onChange={(e: any) => ctx.onPickFile(e, 'image')} />
                  </label>
                  <label className="qq-tool" title={d.activeKind === 'dm' ? '频道私信只支持发图片，文件请在 QQ 客户端发' : '文件（≤5MB）'}
                    style={{ cursor: d.activeKind === 'dm' ? 'not-allowed' : 'pointer', opacity: d.activeKind === 'dm' ? .4 : 1 }}>
                    <Icon name="file" size={17} />
                    <input type="file" style={{ display: 'none' }} disabled={d.activeKind === 'dm'}
                      onChange={(e: any) => ctx.onPickFile(e, 'file')} />
                  </label>
                  <label className="qq-tool" title={d.activeKind === 'dm' ? '频道私信只支持发图片，语音请在 QQ 客户端发' : '语音（silk/mp3，≤5MB）'}
                    style={{ cursor: d.activeKind === 'dm' ? 'not-allowed' : 'pointer', opacity: d.activeKind === 'dm' ? .4 : 1 }}>
                    <Icon name="mic" size={17} />
                    <input type="file" accept="audio/*,.silk" style={{ display: 'none' }} disabled={d.activeKind === 'dm'}
                      onChange={(e: any) => ctx.onPickFile(e, 'voice')} />
                  </label>
                  <label className="qq-tool" title={d.activeKind === 'dm' ? '频道私信只支持发图片，视频请在 QQ 客户端发' : '视频（mp4，≤5MB）'}
                    style={{ cursor: d.activeKind === 'dm' ? 'not-allowed' : 'pointer', opacity: d.activeKind === 'dm' ? .4 : 1 }}>
                    <Icon name="video" size={17} />
                    <input type="file" accept="video/mp4" style={{ display: 'none' }} disabled={d.activeKind === 'dm'}
                      onChange={(e: any) => ctx.onPickFile(e, 'video')} />
                  </label>
                  <button className="qq-tool" title={d.activeKind === 'dm' ? '频道私信只支持文本' : '以 Markdown 发送（msg_type=2）'}
                    disabled={d.activeKind === 'dm'} onClick={() => ctx.sendAs('markdown')}>
                    <Icon name="edit" size={17} />
                  </button>
                  <button className="qq-tool" title="流式发送（按 120 字切片）" disabled={d.activeKind === 'group' || d.activeKind === 'dm'} onClick={() => ctx.sendAs('stream')}>
                    <Icon name="bolt" size={17} />
                  </button>
                  <button className="qq-tool" title="发送「正在输入」状态（5 秒）" disabled={d.activeKind === 'group' || d.activeKind === 'dm'} onClick={() => ctx.sendAs('input')}>
                    <Icon name="typing" size={17} />
                  </button>
                  <button className="qq-tool" title="图文卡片（高级控制台）" onClick={() => { window.location.hash = '#/c2c/console' }}>
                    <Icon name="cards" size={17} />
                  </button>
                  <span className="qq-tool-spacer" />
                  <span className="qq-tool-hint">
                    {d.activeKind === 'friend'
                      ? (passiveId ? '被动回复' : '主动消息')
                      : d.activeKind === 'dm'
                        ? (passiveId
                          ? '私信 · 被动（5 分钟内，不占额度）'
                          : (d.dmQuota && d.dmQuota.blocked)
                            ? '私信 · 官方今日已限频（明日恢复，被动仍可发）'
                            : '私信 · 主动（需平台人工审核）· 今日已发 ' + String((d.dmQuota && d.dmQuota.activeToday) || 0)
                              + '/' + String((d.dmQuota && d.dmQuota.activeLimit) || 2))
                        : (passiveId ? '群 · 被动' : '群 · 主动')}
                    {' · Enter 发送 / Shift+Enter 换行'}
                  </span>
                </div>
                <div className="qq-composer-row">
                  <textarea className="qq-input" rows={2} placeholder={'发给 ' + activeName + '…'} value={d.draft}
                    onChange={ctx.onDraft} onKeyDown={ctx.onKeyDown} />
                  <button className="qq-send" disabled={d.sending || (!String(d.draft || '').trim() && !d.attach)} onClick={ctx.send}>
                    {d.sending ? '发送中' : '发送'}
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {/* ══ 会话信息抽屉 ══ */}
        {d.infoOpen && d.activeKind && (
          <aside className="qq-info">
            <h4>会话信息</h4>
            <div className="qq-info-row"><span>名称</span><b>{activeName}</b></div>
            <div className="qq-info-row"><span>{d.activeKind === 'dm' ? 'user_id' : 'OpenID'}</span><b>{d.activeId}</b></div>
            <div className="qq-info-row">
              <span>类型</span>
              <b>{d.activeKind === 'friend' ? '单聊（C2C）' : d.activeKind === 'dm' ? '频道私信（DMS）' : '群聊（Group）'}</b>
            </div>
            <div className="qq-info-row"><span>被动回复</span><b>{passiveId ? '窗口内可用（即时送达、不占额度）' : '已超窗口，将按主动消息发送（需人工审核）'}</b></div>
            <div className="qq-info-row"><span>消息数</span><b>{d.msgs.length} 条（本地记录）</b></div>

            {/* 官方用户资料（GET /v2/users/{openid}/info）：只显示真拿到的值，
                没拉到就写明原因（如 40184001 无好友关系），绝不用本地昵称冒充官方。 */}
            {d.activeKind === 'friend' && active && (
              <div className="qq-info-sec">
                <h4>官方资料</h4>
                <div className="qq-info-row">
                  <span>昵称</span>
                  <b>{active.profileAt ? (active.name || '官方未返回') : '未同步'}</b>
                </div>
                <div className="qq-info-row">
                  <span>接受主动推送</span>
                  <b>{!active.profileAt
                    ? '未同步'
                    : (active.allowProactiveMsg === null || active.allowProactiveMsg === undefined)
                      ? '官方未返回（原因见下）'
                      : (active.allowProactiveMsg ? '是' : '否（官方会拒发主动消息，只能被动回复）')}</b>
                </div>
                <div className="qq-info-row">
                  <span>资料拉取</span>
                  <b>{active.profileAt ? clockFull(active.profileAt) : '—'}</b>
                </div>
                {!!active.profileError && (
                  <div className="qq-info-row"><span>失败原因</span><b>{active.profileError}</b></div>
                )}
                <button className="qq-dm-more" data-oid={d.activeId} disabled={d.profileBusy} onClick={ctx.onSyncProfiles}>
                  {d.profileBusy ? '同步中…' : '重新同步该好友官方资料'}
                </button>
              </div>
            )}

            {/* 官方 c2c_msg_receive.html / c2c_msg_reject.html：用户在 QQ 资料卡开关「主动消息」。
                本软件不能代改官方设置，只能记录状态 + 控制自己发不发主动消息。 */}
            {d.activeKind === 'friend' && active && (
              <div className="qq-info-sec">
                <h4>单聊消息（主动推送）</h4>
                <div className="qq-info-row">
                  <span>官方开关</span>
                  <b>{msgOfficial === true ? '已开启' : msgOfficial === false ? '已关闭' : '尚未收到事件'}</b>
                </div>
                <div className="qq-info-row">
                  <span>最近事件</span>
                  <b>{msgPrefAt
                    ? (clockFull(msgPrefAt) + ' · ' + (msgOfficial === true ? '开启' : msgOfficial === false ? '关闭' : '—'))
                    : '—'}</b>
                </div>
                <div className="qq-info-row">
                  <span>本软件发送</span>
                  <b>{msgLocal === false ? '已关闭' : '允许'}</b>
                </div>
                <div className="qq-info-row">
                  <span>主动消息</span>
                  <b>{active.canProactive === false ? '不可发' : '可尝试发送'}</b>
                </div>
                <button className="qq-dm-more"
                  data-oid={d.activeId}
                  data-enabled={msgLocal === false ? 'false' : 'true'}
                  disabled={d.prefBusy}
                  onClick={ctx.onToggleMsgPref}>
                  {d.prefBusy ? '处理中…' : (msgLocal === false ? '开启单聊消息' : '关闭单聊消息')}
                </button>
                {msgOfficial === false && (
                  <div className="qq-info-tip qq-info-warn">
                    该用户已在 QQ 机器人资料卡关闭「主动消息」，官方会拒发。本软件无法代开，
                    只能在其发消息后用 msg_id 被动回复；请让对方自行重新开启。
                  </div>
                )}
                <div className="qq-info-tip">
                  官方开关由用户在 QQ 机器人资料卡操作，这里只控制本软件是否向该好友发送主动消息；
                  被动回复不受影响。未收到过事件时按官方规则尝试发送，被拒会如实报错。
                </div>
                {prefRows.length > 0 && (
                  <div className="qq-info-tip">
                    最近开关事件：
                    {prefRows.map((x: any, i: number) => (
                      <div key={i}>· {clockFull(x.eventTsMs || x.receivedAt)}
                        {' '}{x.t === 'C2C_MSG_RECEIVE' ? '开启' : '关闭'}
                        {' '}（{String(x.source || '') === 'gateway' ? 'WS 网关' : 'Webhook'}）</div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {d.activeKind === 'dm' && (
              <div className="qq-info-sec">
                <h4>频道私信</h4>
                <div className="qq-info-row">
                  <span>源频道</span>
                  <b>{String((d.dmGuilds.find((g: any) => g.id === d.dmGuildId) || {}).name || d.dmGuildId || '—')}</b>
                </div>
                <div className="qq-info-row">
                  <span>私信会话</span>
                  <b>{String(((d.dmSessions[dmKey(d.dmGuildId, d.activeId)] || {}).dmsGuildId) || '未建立（发送时自动创建）')}</b>
                </div>
                <div className="qq-info-row"><span>官方限制</span><b>仅文本 · 主动私信每人每日 2 条、每日累计 200 条</b></div>
                <div className="qq-info-row">
                  <span>本次口径</span>
                  <b>{passiveId
                    ? '被动回复（对方 5 分钟内有私信，不占额度）'
                    : (d.dmQuota && d.dmQuota.blocked)
                      ? '官方今日已限频（code ' + String(d.dmQuota.blockedCode || '304049') + '），被动回复仍可发'
                      : '主动消息 · 今日已发 ' + String((d.dmQuota && d.dmQuota.activeToday) || 0)
                        + '/' + String((d.dmQuota && d.dmQuota.activeLimit) || 2)}</b>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button className="qq-iconbtn" style={{ width: 'auto', padding: '0 10px', height: 30 }}
                    onClick={ctx.loadDmMembers} disabled={d.dmMembersBusy}>
                    {d.dmMembersBusy ? '刷新中…' : '刷新成员'}
                  </button>
                  <button className="qq-iconbtn" style={{ width: 'auto', padding: '0 10px', height: 30 }}
                    onClick={ctx.recallDm} disabled={d.dmRecallBusy || !d.dmLastMsgId}>
                    {d.dmRecallBusy ? '撤回中…' : '撤回最近一条'}
                  </button>
                </div>
              </div>
            )}

            {d.activeKind === 'friend' && (
              <div className="qq-info-sec">
                <h4>官方用户资料</h4>
                <button className="qq-iconbtn" style={{ width: 'auto', padding: '0 10px', height: 30 }} onClick={ctx.fetchUserInfo} disabled={d.userInfoLoading}>
                  {d.userInfoLoading ? '获取中…' : '按官方文档获取'}
                </button>
                {!!d.userInfoError && <div className="qq-errline" style={{ marginTop: 8 }}>{d.userInfoError}</div>}
                {d.userInfo && (
                  <div style={{ marginTop: 8 }}>
                    {(d.userInfo.fields || []).map((f: any, i: number) => (
                      <div className="qq-info-row" key={i}>
                        <span>{f.label}</span>
                        <b>{f.state !== 'available' || f.value === null || f.value === undefined || f.value === ''
                          ? '—' : (f.key === 'allow_proactive_msg' ? (f.value ? '是' : '否') : String(f.value))}</b>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {d.activeKind === 'friend' && (
              <div className="qq-info-sec">
                <h4>分组</h4>
                <div>
                  {sections.map((s: any) => (
                    <button key={s.id} className="qq-pop-item" style={{ padding: '6px 4px' }}
                      data-gid={s.id} data-oid={d.activeId} onClick={ctx.movePeerTo}>
                      <span className="qq-pop-ico"><Icon name="group" size={14} /></span>
                      <span className="qq-pop-label">{s.name}</span>
                      {(d.store.assign[d.activeId] === s.id || (s.id === DEFAULT_GROUP_ID && !d.store.assign[d.activeId])) && (
                        <span className="qq-pop-hint">当前</span>
                      )}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6 }}>
                  分组只影响左侧列表的归类，不改变任何发送与推送口径。
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    )
  }
})
