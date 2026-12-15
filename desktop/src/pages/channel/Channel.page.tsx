import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callWithLoading, callAuto } from '@/lib/api'
import { Ico } from '@/components/Icon'
import MediaPicker from '@/components/MediaPicker'
import './channel.css'

// 频道管理（2026-11-16 按官方文档整块补齐）
// 官方能力真源：server/src/channelApi.js（一对一路径映射）+ server/src/data/channelCapabilities.js（能力矩阵）。
// 页面只做三件事：① 选频道 / 子频道；② 提交参数；③ 把官方返回原样展示（含错误码）。
//
// 🚨 页面上的取舍（都有官方原文依据）：
//   · 子频道增删改、成员、身份组、禁言、撤回 —— 官方写明「仅私域机器人可用，公域暂不支持申请」，
//     公域机器人调用会被拒（11253 一类）。这里照实显示官方错误码 + 现状说明，不给误导性的授权引导。
//   · 频道主动消息（不带 msg_id）走进人工审核 304023，审核通过前子频道里看不到 ——
//     回执必须写「未送达」，绝不写「已发送」。
//   · 填了 msg_id 的被动回复不审核、不占 20 条/天配额，是公域机器人唯一「立刻可见」的通道。
const TABS = [
  { key: 'channel', name: '频道' },
  { key: 'message', name: '消息' },
  { key: 'member', name: '成员' },
  { key: 'dms', name: '私信' },
  { key: 'push', name: '订阅推送' },
  { key: 'forum', name: '帖子' },
  { key: 'caps', name: '能力' }
]

// 「频道」tab 内部子分区（照搬群管理左侧分区导航范式）。
// 原单页堆了 频道列表/子频道增删改/频道设置/官方详情 共 8 块，现拆 4 个子页按需展示。
// GUILD_CREATE/UPDATE/DELETE 与 CHANNEL_CREATE/UPDATE/DELETE 六事件的官方字段已在各子页对齐展示。
const CH_SECTIONS = [
  { key: 'overview', label: '频道总览', icon: 'list' },
  { key: 'subchannels', label: '子频道管理', icon: 'channel' },
  { key: 'settings', label: '频道设置', icon: 'settings' },
  { key: 'official', label: '官方资料', icon: 'globe' }
]

// 官方枚举（Create Channel / Patch Channel 响应字段说明逐字）
const CH_TYPES = [
  { v: 0, label: '文字' }, { v: 2, label: '语音' }, { v: 4, label: '分组' },
  { v: 10005, label: '直播' }, { v: 10006, label: '应用' }, { v: 10007, label: '论坛' }
]

// 官方子频道 type 枚举（CHANNEL_CREATE/UPDATE/DELETE 文档逐字）→ 中文名。
// 未识别的值如实回显数字，不编造标签；空值显示「—」（fail-closed）。
function chTypeLabel(v: any): string {
  if (v === undefined || v === null || v === '') return '—'
  const n = Number(v)
  const hit = CH_TYPES.find(t => t.v === n)
  return hit ? hit.label : String(v)
}

// 成员列表本地检索 + 分页。官方 GET /guilds/{guild_id}/members 只有 after/limit，
// 没有搜索参数，所以搜索只对「已读取」的成员生效，不假装能搜全群。
// 一次读取可能几十~上百人，表格只渲染当前页（20 行），避免把页面撑爆。
const MEMBER_PAGE_SIZE = 20
function filterChannelMembers(rows: any[], query: string): any[] {
  const q = String(query == null ? '' : query).trim().toLowerCase()
  const all = Array.isArray(rows) ? rows : []
  if (!q) return all
  return all.filter((m: any) => {
    const roles = Array.isArray(m && m.roles) ? m.roles.join(' ') : ''
    return [m && m.nick, m && m.username, m && m.userId, roles]
      .some(v => String(v == null ? '' : v).toLowerCase().indexOf(q) >= 0)
  })
}
function pageChannelMembers(rows: any[], page: number, size: number): { rows: any[], page: number, totalPages: number } {
  const all = Array.isArray(rows) ? rows : []
  const n = Number(size) > 0 ? Number(size) : MEMBER_PAGE_SIZE
  const totalPages = Math.max(1, Math.ceil(all.length / n))
  const p = Math.min(Math.max(1, Number(page) || 1), totalPages)
  return { rows: all.slice((p - 1) * n, p * n), page: p, totalPages }
}
// 官方「发送子频道消息」只认 content / embed / ark / markdown / image / file_image / message_reference，
// 没有 keyboard、没有 msg_type、没有文件（file）——所以这里就是频道能发的全部内容类型。
const MSG_MODES = [
  { v: 'text', label: '文本' }, { v: 'embed', label: 'Embed 卡片' }, { v: 'ark', label: 'Ark 模板' },
  { v: 'markdown', label: 'Markdown' }, { v: 'image', label: '图片链接' },
  { v: 'file_image', label: '本地图片' }, { v: 'quote', label: '引用消息' }
]

export const ChannelPage = Page({
  name: 'channel',
  data: {
    activeTab: 'channel',
    activeSection: 'overview',   // 「频道」tab 内左侧子分区
    // ── 频道 / 子频道 ──
    channels: [] as any[],
    guilds: [] as any[],
    subChannels: [] as any[],
    selectedGuildId: '',
    channelId: '',
    guildIndex: -1,
    channelIndex: -1,
    channelDisplay: '',
    loadingChannels: false,
    syncHint: '',
    // ── 按官方文档 GET /guilds/{guild_id} 取频道详情 ──
    officialGuildId: '',
    officialGuildInfo: null as any,
    officialGuildLoading: false,
    officialGuildError: '',
    // ── 按官方文档 GET /guilds/{guild_id}/channels 取子频道列表 ──
    officialChannels: null as any,
    officialChannelsLoading: false,
    officialChannelsError: '',
    // ── 子频道详情 / 新建 / 修改 / 删除（PATCH·POST·DELETE 仅私域）──
    chDetail: null as any,
    chDetailError: '',
    chDetailBusy: false,
    chCreate: { name: '', type: 0, subType: 0, position: '', parentId: '0', privateType: 0, speakPermission: 1 },
    chCreateMsg: '',
    chCreateBusy: false,
    chEditOpen: false,
    chEdit: { name: '', position: '', privateType: 0, speakPermission: 1 },
    chEditMsg: '',
    chEditBusy: false,
    chDeleteConfirm: false,
    chDeleteMsg: '',
    onlineNums: null as any,
    onlineMsg: '',
    // ── 频道级设置：消息频率 / 全员禁言 ──
    msgSetting: null as any,
    msgSettingError: '',
    guildMuteSeconds: '600',
    guildMuteMsg: '',
    // ── 消息：发送（7 种格式 + 被动回复）──
    msgMode: 'text',
    msgContent: '',
    embedTitle: '',
    embedPrompt: '',
    embedDesc: '',
    embedThumb: '',
    embedFields: '',
    arkTemplateId: '',
    arkKv: '',
    msgImage: '',
    // 引用消息（官方 message_reference）：被引用消息 id + 预览正文
    quoteId: '',
    quotePreview: '',
    // 本地图片直传（官方 multipart file_image）：dataUrl + 文件名
    imgData: '',
    imgName: '',
    imgSize: 0,
    msgMsgId: '',
    msgBusy: false,
    // 图片素材库（官方 material-management，qqbot-media://）
    assetOpen: false,
    assetList: [] as any[],
    assetBusy: false,
    assetMsg: '',
    assetTotal: 0,
    // 网络找图面板（原「富媒体」页的网上搜索，已从导航下线，能力收进这里）
    mediaOpen: false,
    msgResult: null as any,
    // ── 消息：最近消息 / 撤回 / 表情表态 ──
    msgList: [] as any[],
    msgListMsg: '',
    msgListBusy: false,
    msgLimit: 20,
    reactionMsgId: '',
    reactionEmoji: '',
    reactionMsg: '',
    reactionUsers: [] as any[],
    // ── 成员 / 身份组 ──
    members: [] as any[],
    membersMsg: '',
    membersBusy: false,
    memberLimit: 100,
    memberAfter: '',
    memberSearch: '',
    memberPage: 1,
    memberTarget: '',
    memberDetail: null as any,
    memberDetailMsg: '',
    memberActionMsg: '',
    muteSeconds: '600',
    removeConfirm: false,
    addBlacklist: false,
    delDays: 0,
    roles: [] as any[],
    rolesMsg: '',
    roleTarget: '',
    roleMembers: [] as any[],
    roleMembersMsg: '',
    // ── 私信（DMS）──
    dmsRecipientId: '',
    dmsSourceGuildId: '',
    dmsGuildId: '',
    dmsChannelId: '',
    dmsCreateMsg: '',
    dmsContent: '',
    dmsMessageId: '',
    dmsSendMsg: '',
    dmsRecallMsg: '',
    dmsBusy: false,
    // ── 能力矩阵（官方文档口径）──
    caps: null as any,
    capsError: '',
    capsBusy: false,
    // ── 帖子（本地库，保留原逻辑）──
    threads: [] as any[],
    loadingThreads: false,
    threadHint: '',
    threadIsFinish: true,
    selectedThread: null as any,
    threadForm: { title: '', content: '', format: 3 },
    showThreadForm: false,
    // ── 订阅推送（本地定时任务，保留原逻辑）──
    pushTasks: [] as any[],
    loadingPush: false,
    pushHint: ''
  },

  onLoad() { this.loadChannels() },

  // ── 通用输入：data-k 指向 data 路径，data-num=1 转数字 ──
  onInput(e: any) {
    const el = (e && (e.currentTarget || e.target)) || {}
    const k = el.dataset && el.dataset.k
    if (!k) return
    let v: any = el.type === 'checkbox' ? !!el.checked : el.value
    if (el.dataset && el.dataset.num === '1') v = (v === '' || v === null || v === undefined) ? '' : Number(v)
    this.setData({ [k]: v })
  },

  async loadChannels() {
    this.setData({ loadingChannels: true })
    try {
      const res = await callWithLoading('channel/list', {}, '加载频道...')
      const list = (res && res.data && res.data.list) || []
      const guilds = [] as any[]
      const subs = [] as any[]
      const seen: any = {}
      for (const c of list) {
        if (c.type === 'guild' || !c.guildId) {
          if (!seen[c.id]) { seen[c.id] = true; guilds.push({ id: c.id, name: c.name }) }
        } else {
          subs.push(c)
          if (c.guildId && !seen[c.guildId]) { seen[c.guildId] = true; guilds.push({ id: c.guildId, name: c.guildName || c.guildId }) }
        }
      }
      const gidValid = guilds.some((g: any) => g.id === this.data.selectedGuildId)
      const gid = gidValid ? this.data.selectedGuildId : (guilds[0] ? guilds[0].id : '')
      const chansOfGid = subs.filter((c: any) => c.guildId === gid)
      const cidValid = subs.some((c: any) => c.id === this.data.channelId)
      const cid = cidValid ? this.data.channelId : (chansOfGid[0] ? chansOfGid[0].id : '')
      const cur = subs.find((c: any) => c.id === cid)
      this.setData({
        channels: list, guilds, subChannels: subs,
        selectedGuildId: gid, channelId: cid,
        guildIndex: guilds.findIndex((g: any) => g.id === gid),
        channelIndex: subs.findIndex((c: any) => c.id === cid),
        channelDisplay: cur ? ((cur.guildName ? cur.guildName + ' / ' : '') + cur.name) : ''
      })
    } catch (e) {
      this.setData({ syncHint: '频道列表加载失败' })
    } finally { this.setData({ loadingChannels: false }) }
  },

  async syncChannels() {
    const res = await callAuto('channel/sync', {}, '同步频道...')
    if (!res || !res.ok) {
      this.setData({ syncHint: (res && res.message) || '同步失败：官方接口未返回可用数据' })
      this.loadChannels()
      return
    }
    const n = (res.data && res.data.count) || 0
    const note = (res.data && res.data.note) || ''
    wx.showToast({ title: n ? ('已同步 ' + n + ' 条') : '官方返回 0 个频道', icon: n ? 'success' : 'none' })
    this.setData({ syncHint: note || (n ? ('同步完成，共 ' + n + ' 条') : '官方返回 0 个频道，未写入数据') })
    this.loadChannels()
  },

  // ── 官方频道详情（GET /guilds/{guild_id}）──
  onOfficialGuildIdInput(e: any) {
    this.setData({ officialGuildId: String((e && e.target && e.target.value) || '') })
  },
  useSelectedGuildId() {
    this.setData({ officialGuildId: this.data.selectedGuildId || '', officialGuildError: '' })
  },
  async fetchOfficialGuildInfo() {
    const gid = String(this.data.officialGuildId || this.data.selectedGuildId || '').trim()
    if (!gid) {
      this.setData({ officialGuildError: '请填写 guild_id，或先同步并选中一个频道', officialGuildInfo: null })
      return
    }
    this.setData({ officialGuildLoading: true, officialGuildError: '' })
    try {
      const res = await call('channel/official_info', { guildId: gid })
      if (res && res.ok && res.data) {
        this.setData({ officialGuildInfo: res.data })
      } else {
        this.setData({ officialGuildInfo: null, officialGuildError: (res && res.message) || '官方接口调用失败' })
      }
    } catch (e: any) {
      this.setData({ officialGuildInfo: null, officialGuildError: (e && e.message) || '官方接口调用异常' })
    } finally {
      this.setData({ officialGuildLoading: false })
    }
  },

  // ── 官方子频道列表（GET /guilds/{guild_id}/channels，12 字段）──
  async fetchOfficialChannels() {
    const gid = String(this.data.officialGuildId || this.data.selectedGuildId || '').trim()
    if (!gid) {
      this.setData({ officialChannelsError: '请填写 guild_id，或先同步并选中一个频道', officialChannels: null })
      return
    }
    this.setData({ officialChannelsLoading: true, officialChannelsError: '' })
    try {
      const res = await call('channel/official_channels', { guildId: gid })
      if (res && res.ok && res.data) this.setData({ officialChannels: res.data })
      else this.setData({ officialChannels: null, officialChannelsError: (res && res.message) || '官方接口调用失败' })
    } catch (e: any) {
      this.setData({ officialChannels: null, officialChannelsError: (e && e.message) || '官方接口调用异常' })
    } finally {
      this.setData({ officialChannelsLoading: false })
    }
  },

  onGuildPick(e: any) {
    const idx = Number(e.target.value)
    const g = this.data.guilds[idx]
    if (!g) return
    const subs = this.data.subChannels.filter((c: any) => c.guildId === g.id)
    const first = subs[0]
    this.setData({
      selectedGuildId: g.id, guildIndex: idx,
      channelId: first ? first.id : '', channelIndex: first ? 0 : -1,
      channelDisplay: first ? ((first.guildName ? first.guildName + ' / ' : '') + first.name) : '',
      chDetail: null, chDetailError: '', members: [], roles: [], roleMembers: [], onlineNums: null,
      msgSetting: null, msgSettingError: '', memberDetail: null, memberTarget: '',
      memberAfter: '', memberSearch: '', memberPage: 1, membersMsg: ''
    })
  },

  onChannelPick(e: any) {
    const idx = Number(e.target.value)
    const subs = this.chansOfCurrentGuild()
    const c = subs[idx]
    if (!c) return
    this.setData({
      channelId: c.id, channelIndex: idx,
      channelDisplay: (c.guildName ? c.guildName + ' / ' : '') + c.name,
      chDetail: null, chDetailError: '', chEditOpen: false, onlineNums: null, onlineMsg: '',
      msgList: [], msgListMsg: '', reactionUsers: [], reactionMsg: ''
    })
  },

  chansOfCurrentGuild() {
    return this.data.subChannels.filter((c: any) => c.guildId === this.data.selectedGuildId)
  },

  switchTab(e: any) {
    const key = e.currentTarget.dataset.tab
    if (!key || key === this.data.activeTab) return
    this.setData({ activeTab: key })
    if (key === 'forum') this.loadThreads()
    else if (key === 'push') this.loadPush()
    else if (key === 'caps' && !this.data.caps) this.loadCaps()
  },

  // ── 「频道」tab 内左侧子分区切换（照搬群管理范式：切到才加载对应数据）──
  onChannelSection(e: any) {
    const key = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || '')
    if (!key || key === this.data.activeSection) return
    this.setData({ activeSection: key })
    if (key === 'overview') this.loadChannels()
    else if (key === 'settings') this.loadMsgSetting()
    // official 子页的官方详情/子频道列表保持手动点按获取（避免切页就打官方接口）
  },

  // ── 子频道详情 / 在线人数 ──
  async fetchChannelDetail() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    this.setData({ chDetailBusy: true, chDetailError: '' })
    const r = await call('channel/op', { op: 'channel_detail', channelId: cid })
    if (r && r.ok) {
      const ch = r.data.channel || {}
      this.setData({
        chDetail: ch,
        chEditOpen: true,
        chEdit: {
          name: String(ch.name || ''),
          position: ch.position === undefined ? '' : ch.position,
          privateType: Number(ch.private_type) || 0,
          speakPermission: Number(ch.speak_permission) || 0
        }
      })
    } else {
      this.setData({ chDetail: null, chDetailError: (r && r.message) || '获取子频道详情失败' })
    }
    this.setData({ chDetailBusy: false })
  },

  async fetchOnlineNums() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    const r = await call('channel/op', { op: 'online_nums', channelId: cid })
    this.setData({
      onlineNums: r && r.ok ? (r.data && r.data.onlineNums) || 0 : null,
      onlineMsg: r && r.ok ? '' : ('在线人数读取失败：' + ((r && r.message) || '未知错误'))
    })
  },

  // ── 新建 / 修改 / 删除子频道 ──
  async createChannel() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    const f = this.data.chCreate
    if (!String(f.name || '').trim()) return wx.showToast({ title: '请填写子频道名称', icon: 'none' })
    this.setData({ chCreateBusy: true, chCreateMsg: '' })
    const r = await call('channel/op', {
      op: 'channel_create', guildId: gid, guildName: (this.data.guilds.find((g: any) => g.id === gid) || {}).name || '',
      body: {
        name: String(f.name).trim(), type: Number(f.type) || 0, subType: Number(f.subType) || 0,
        position: f.position === '' ? undefined : Number(f.position),
        parentId: String(f.parentId || '0'), privateType: Number(f.privateType) || 0,
        speakPermission: Number(f.speakPermission)
      }
    })
    this.setData({
      chCreateBusy: false,
      chCreateMsg: r && r.ok ? ('已创建：' + ((r.data && r.data.channel && r.data.channel.name) || '')) : ('创建失败：' + ((r && r.message) || '未知错误'))
    })
    if (r && r.ok) { this.setData({ 'chCreate.name': '' }); this.loadChannels() }
  },

  toggleChannelEdit() {
    this.setData({ chEditOpen: !this.data.chEditOpen })
  },

  async saveChannelPatch() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    const f = this.data.chEdit
    this.setData({ chEditBusy: true, chEditMsg: '' })
    // 官方 PATCH 是「只传要改的字段」：私密类型 / 发言权限这两个下拉恒有值，
    // 若没先读取过详情就拿默认值提交，会把用户没动过的权限改掉 —— 因此只在
    // 拉到过真值（chDetail 存在）时才提交这两项。
    const body: any = {
      name: String(f.name || '').trim() || undefined,
      position: f.position === '' ? undefined : Number(f.position)
    }
    if (this.data.chDetail) {
      body.privateType = Number(f.privateType) || 0
      body.speakPermission = Number(f.speakPermission)
    }
    const r = await call('channel/op', { op: 'channel_patch', channelId: cid, body })
    this.setData({
      chEditBusy: false,
      chEditMsg: r && r.ok ? '已保存（官方返回修改后的子频道）' : ('修改失败：' + ((r && r.message) || '未知错误'))
    })
    if (r && r.ok) { this.setData({ chDetail: (r.data && r.data.channel) || null }); this.loadChannels() }
  },

  async deleteChannel() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    if (!this.data.chDeleteConfirm) return wx.showToast({ title: '请先勾选「确认删除」', icon: 'none' })
    this.setData({ chDeleteMsg: '' })
    const r = await call('channel/op', { op: 'channel_delete', channelId: cid, confirm: true })
    this.setData({
      chDeleteMsg: r && r.ok ? '已删除（不可恢复）' : ('删除失败：' + ((r && r.message) || '未知错误')),
      chDeleteConfirm: false
    })
    if (r && r.ok) { this.setData({ chDetail: null, chEditOpen: false }); this.loadChannels() }
  },

  // ── 频道级设置：消息频率 / 全员禁言 ──
  async loadMsgSetting() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    const r = await call('channel/op', { op: 'msg_setting', guildId: gid })
    this.setData({
      msgSetting: r && r.ok ? (r.data || null) : null,
      msgSettingError: r && r.ok ? '' : ((r && r.message) || '读取失败')
    })
  },

  async muteGuild() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    this.setData({ guildMuteMsg: '' })
    const r = await callAuto('channel/op', { op: 'mute_guild', guildId: gid, seconds: this.data.guildMuteSeconds }, '提交中...')
    this.setData({ guildMuteMsg: r && r.ok ? ((r.message) || '已提交') : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  async unmuteGuild() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    this.setData({ guildMuteMsg: '' })
    const r = await callAuto('channel/op', { op: 'mute_guild', guildId: gid, seconds: 0 }, '提交中...')
    this.setData({ guildMuteMsg: r && r.ok ? '已解除全员禁言' : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  // ── 消息：发送 ──
  pickMsgMode(e: any) {
    const m = e.currentTarget.dataset.m
    if (m) this.setData({ msgMode: m, msgResult: null, mediaOpen: false })
  },

  // 网络找图：子频道官方消息体只认 image（图片 URL），这里只回填输入框，
  // 发送仍走 sendChannelMessage 的统一链路（被动/审核判定一处实现，不另开分支）。
  toggleMedia() { this.setData({ mediaOpen: !this.data.mediaOpen }) },
  onPickChannelMedia(m: any) {
    this.setData({ mediaOpen: false, msgMode: 'image', msgImage: String((m && m.url) || '') })
  },

  async sendChannelMessage() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    const mode = this.data.msgMode
    const payload: any = { op: 'msg_send', channelId: cid, mode }
    if (this.data.msgMsgId.trim()) payload.msgId = this.data.msgMsgId.trim()
    if (mode === 'text') {
      if (!this.data.msgContent.trim()) return wx.showToast({ title: '请输入消息内容', icon: 'none' })
      payload.content = this.data.msgContent
    } else if (mode === 'markdown') {
      if (!this.data.msgContent.trim()) return wx.showToast({ title: '请输入 Markdown 内容', icon: 'none' })
      payload.content = this.data.msgContent
    } else if (mode === 'embed') {
      const fields = String(this.data.embedFields || '').split('\n').map(line => {
        const i = line.indexOf(':')
        return i > 0 ? { name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() } : null
      }).filter(Boolean)
      payload.embed = {
        title: this.data.embedTitle, prompt: this.data.embedPrompt, description: this.data.embedDesc,
        thumbnail: this.data.embedThumb, fields
      }
      if (this.data.msgContent.trim()) payload.content = this.data.msgContent
    } else if (mode === 'ark') {
      const kv = String(this.data.arkKv || '').split('\n').map(line => {
        const i = line.indexOf(':')
        return i > 0 ? { key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() } : null
      }).filter(Boolean)
      payload.ark = { templateId: Number(this.data.arkTemplateId) || 0, kv }
    } else if (mode === 'image') {
      if (!this.data.msgImage.trim()) return wx.showToast({ title: '请填写图片 URL', icon: 'none' })
      payload.image = this.data.msgImage.trim()
      if (this.data.msgContent.trim()) payload.content = this.data.msgContent
    } else if (mode === 'file_image') {
      // 本地图片直传（官方 multipart file_image）：不走公网 URL，平台自己收二进制。
      if (!this.data.imgData) return wx.showToast({ title: '请先选择本地图片', icon: 'none' })
      payload.imageData = this.data.imgData
      payload.imageName = this.data.imgName || 'image.png'
      if (this.data.msgContent.trim()) payload.content = this.data.msgContent
    } else if (mode === 'quote') {
      // 引用消息（官方 message_reference）：被引用 id 必填，正文必填。
      if (!String(this.data.quoteId || '').trim()) return wx.showToast({ title: '请填写要引用的消息 id', icon: 'none' })
      if (!this.data.msgContent.trim()) return wx.showToast({ title: '引用消息需要填写正文', icon: 'none' })
      payload.quoteMessageId = String(this.data.quoteId).trim()
      payload.content = this.data.msgContent
    }
    this.setData({ msgBusy: true, msgResult: null })
    const r = await call('channel/op', payload)
    this.setData({
      msgBusy: false,
      msgResult: r && r.ok
        ? { ok: true, message: r.message, audit: !!(r.data && r.data.audit), messageId: (r.data && r.data.messageId) || '', passive: !!(r.data && r.data.passive) }
        : { ok: false, message: (r && r.message) || '发送失败' }
    })
    if (r && r.ok && !(r.data && r.data.audit)) wx.showToast({ title: '已下发', icon: 'success' })
  },

  // ── 本地图片 / 引用消息 / 图片素材库 ──
  // 官方「发送子频道消息」支持 multipart file_image（本地图片直传），
  // Markdown 里还能引用平台托管的 qqbot-media:// 图片（素材管理接口）。
  async pickLocalImage(e: any) {
    const f = e && e.target && e.target.files && e.target.files[0]
    if (e && e.target) e.target.value = ''
    if (!f) return
    if (f.size > 10 * 1024 * 1024) return wx.showToast({ title: '图片不能超过 10MB', icon: 'none' })
    const dataUrl: string = await new Promise(function (resolve) {
      const fr = new FileReader()
      fr.onload = function () { resolve(String(fr.result || '')) }
      fr.onerror = function () { resolve('') }
      fr.readAsDataURL(f)
    })
    if (!dataUrl) return wx.showToast({ title: '读取图片失败', icon: 'none' })
    this.setData({ imgData: dataUrl, imgName: f.name || 'image.png', imgSize: f.size })
  },

  setQuoteFromMsg(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const id = String(ds.id || '')
    if (!id) return
    const hit = (this.data.msgList || []).find(function (m: any) { return String(m.id) === id })
    this.setData({
      msgMode: 'quote',
      quoteId: id,
      quotePreview: hit ? String(hit.content || '').slice(0, 60) : ''
    })
    wx.showToast({ title: '已填入引用', icon: 'none' })
  },

  toggleAssets() {
    const open = !this.data.assetOpen
    this.setData({ assetOpen: open })
    if (open) this.loadAssets()
  },

  async loadAssets() {
    this.setData({ assetBusy: true, assetMsg: '' })
    const r = await call('channel/op', { op: 'media_image_list' })
    const list = (r && r.ok && r.data && r.data.images) || []
    this.setData({
      assetBusy: false,
      assetList: list,
      assetTotal: (r && r.ok && r.data && r.data.total) || list.length,
      assetMsg: (r && r.message) || ''
    })
  },

  async uploadAsset() {
    if (!this.data.imgData) return wx.showToast({ title: '请先选择本地图片', icon: 'none' })
    this.setData({ assetBusy: true, assetMsg: '' })
    const r = await call('channel/op', {
      op: 'media_image_upload', imageData: this.data.imgData, imageName: this.data.imgName
    })
    this.setData({ assetBusy: false })
    if (r && r.ok) {
      const md = String((r.data && r.data.markdown) || '')
      this.setData({ assetMsg: '已上传（image_id ' + String((r.data && r.data.imageId) || '') + '）：Markdown 里写 ' + md + ' 即可引用' })
      this.loadAssets()
    } else {
      this.setData({ assetMsg: (r && r.message) || '上传失败' })
    }
  },

  async deleteAsset(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const id = String(ds.id || '')
    if (!id) return
    const r = await callAuto('channel/op', { op: 'media_image_delete', imageId: id }, '删除中...')
    if (r && r.ok) {
      wx.showToast({ title: '已删除', icon: 'success' })
      this.loadAssets()
    }
  },

  async copyAssetRef(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const md = String(ds.md || '')
    if (!md) return
    try {
      await navigator.clipboard.writeText(md)
      wx.showToast({ title: '已复制引用语法', icon: 'success' })
    } catch (err) {
      wx.showToast({ title: '复制失败，请手动选择文本', icon: 'none' })
    }
  },

  // ── 消息：最近消息 / 撤回 / 表态 ──
  async loadMsgList() {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    this.setData({ msgListBusy: true, msgListMsg: '', reactionUsers: [] })
    const r = await call('channel/op', { op: 'msg_recent', channelId: cid, limit: this.data.msgLimit })
    if (r && r.ok) {
      const list = (r.data && r.data.list) || []
      this.setData({ msgList: list, msgListMsg: list.length ? ('最近 ' + list.length + ' 条（官方最多 100 条）') : '官方返回 0 条消息' })
    } else {
      this.setData({ msgList: [], msgListMsg: '读取失败：' + ((r && r.message) || '未知错误') })
    }
    this.setData({ msgListBusy: false })
  },

  async recallMessage(e: any) {
    const mid = e.currentTarget.dataset.id
    if (!mid) return
    const cid = this.data.channelId
    if (!cid) return
    const r = await callAuto('channel/op', { op: 'msg_recall', channelId: cid, messageId: mid, hideTip: true }, '撤回中...')
    if (r && r.ok) { wx.showToast({ title: '已撤回', icon: 'success' }); this.loadMsgList() }
  },

  pickReactionTarget(e: any) {
    const id = e.currentTarget.dataset.id
    if (id) this.setData({ reactionMsgId: id, reactionUsers: [], reactionMsg: '' })
  },

  async doReaction(e: any) {
    const action = e.currentTarget.dataset.a || 'add'
    const cid = this.data.channelId
    const mid = this.data.reactionMsgId
    const emoji = String(this.data.reactionEmoji || '').trim()
    if (!cid || !mid) return wx.showToast({ title: '请先在列表里选中一条消息', icon: 'none' })
    if (!emoji) return wx.showToast({ title: '请填写表情 id（如 4 = 得意）', icon: 'none' })
    this.setData({ reactionMsg: '' })
    const r = await call('channel/op', { op: 'reaction', channelId: cid, messageId: mid, emojiId: emoji, type: 1, action })
    if (r && r.ok) {
      if (action === 'list') {
        const users = (r.data && r.data.users) || []
        this.setData({ reactionUsers: users, reactionMsg: users.length ? '' : '该表情暂无表态用户' })
      } else {
        this.setData({ reactionMsg: r.message || '已提交' })
      }
    } else {
      this.setData({ reactionMsg: '失败：' + ((r && r.message) || '未知错误') })
    }
  },

  // ── 成员 ──
  async loadMembers(e: any) {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    const after = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.after) || ''
    this.setData({ membersBusy: true, membersMsg: '' })
    const r = await call('channel/op', { op: 'member_list', guildId: gid, after: after || '', limit: this.data.memberLimit })
    if (r && r.ok) {
      const list = (r.data && r.data.list) || []
      this.setData({
        members: after ? this.data.members.concat(list) : list,
        memberAfter: (r.data && r.data.nextAfter) || '',
        membersMsg: r.message || '',
        memberPage: after ? this.data.memberPage : 1
      })
    } else {
      this.setData({ members: [], memberAfter: '', membersMsg: '读取失败：' + ((r && r.message) || '未知错误'), memberPage: 1 })
    }
    this.setData({ membersBusy: false })
  },

  async loadMoreMembers() {
    if (!this.data.memberAfter) return wx.showToast({ title: '没有更多成员了', icon: 'none' })
    const gid = this.data.selectedGuildId
    this.setData({ membersBusy: true })
    const r = await call('channel/op', { op: 'member_list', guildId: gid, after: this.data.memberAfter, limit: this.data.memberLimit })
    if (r && r.ok) {
      const list = (r.data && r.data.list) || []
      this.setData({
        members: this.data.members.concat(list),
        memberAfter: (r.data && r.data.nextAfter) || '',
        membersMsg: list.length ? '' : '已到最后一页'
      })
    } else {
      this.setData({ membersMsg: '读取失败：' + ((r && r.message) || '未知错误') })
    }
    this.setData({ membersBusy: false })
  },

  // 搜索只作用于已读取成员（官方接口无 search 参数），改词即回第一页
  onMemberSearch(e: any) {
    const el = (e && (e.currentTarget || e.target)) || {}
    this.setData({ memberSearch: String(el.value == null ? '' : el.value), memberPage: 1 })
  },

  clearMemberSearch() {
    this.setData({ memberSearch: '', memberPage: 1 })
  },

  // 本地表格翻页：不触发网络请求；边界钳制，跳过空页
  memberTurnPage(e: any) {
    const el = (e && (e.currentTarget || e.target)) || {}
    const ds = el.dataset || {}
    const step = Number(ds.step) || 0
    if (!step) return
    const filtered = filterChannelMembers(this.data.members, this.data.memberSearch)
    const totalPages = Math.max(1, Math.ceil(filtered.length / MEMBER_PAGE_SIZE))
    const next = Math.min(totalPages, Math.max(1, (Number(this.data.memberPage) || 1) + step))
    if (next !== this.data.memberPage) this.setData({ memberPage: next })
  },

  pickMember(e: any) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const m = this.data.members.find((x: any) => x.userId === id)
    this.setData({ memberTarget: id, memberDetail: null, memberDetailMsg: '', memberActionMsg: '', removeConfirm: false })
    if (m) this.setData({ memberDetail: m })
  },

  async fetchMemberDetail() {
    const gid = this.data.selectedGuildId
    const uid = String(this.data.memberTarget || '').trim()
    if (!gid || !uid) return wx.showToast({ title: '请先选中一个成员', icon: 'none' })
    const r = await call('channel/op', { op: 'member_get', guildId: gid, userId: uid })
    if (r && r.ok) this.setData({ memberDetail: (r.data && r.data.member) || null, memberDetailMsg: '' })
    else this.setData({ memberDetailMsg: '读取失败：' + ((r && r.message) || '未知错误') })
  },

  async muteMember() {
    const gid = this.data.selectedGuildId
    const uid = String(this.data.memberTarget || '').trim()
    if (!gid || !uid) return wx.showToast({ title: '请先选中一个成员', icon: 'none' })
    this.setData({ memberActionMsg: '' })
    const r = await callAuto('channel/op', { op: 'mute_member', guildId: gid, userId: uid, seconds: this.data.muteSeconds }, '禁言中...')
    this.setData({ memberActionMsg: r && r.ok ? (r.message || '已提交') : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  async unmuteMember() {
    const gid = this.data.selectedGuildId
    const uid = String(this.data.memberTarget || '').trim()
    if (!gid || !uid) return wx.showToast({ title: '请先选中一个成员', icon: 'none' })
    this.setData({ memberActionMsg: '' })
    const r = await callAuto('channel/op', { op: 'mute_member', guildId: gid, userId: uid, seconds: 0 }, '解除中...')
    this.setData({ memberActionMsg: r && r.ok ? '已解除该成员禁言' : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  async removeMember() {
    const gid = this.data.selectedGuildId
    const uid = String(this.data.memberTarget || '').trim()
    if (!gid || !uid) return wx.showToast({ title: '请先选中一个成员', icon: 'none' })
    if (!this.data.removeConfirm) return wx.showToast({ title: '请先勾选「确认踢出」', icon: 'none' })
    this.setData({ memberActionMsg: '' })
    const r = await callAuto('channel/op', {
      op: 'member_remove', guildId: gid, userId: uid, confirm: true,
      addBlacklist: this.data.addBlacklist === true,
      deleteHistoryMsgDays: Number(this.data.delDays) || 0
    }, '踢出中...')
    this.setData({
      memberActionMsg: r && r.ok ? '已踢出（官方返回 204）' : ('失败：' + ((r && r.message) || '未知错误')),
      removeConfirm: false
    })
    if (r && r.ok) this.loadMembers(null)
  },

  async batchMute() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    const ids = String(this.data.memberTarget || '').split(/[\s,，]+/).filter(Boolean)
    if (!ids.length) return wx.showToast({ title: '请填写要禁言的 user_id（多个用逗号分隔）', icon: 'none' })
    this.setData({ memberActionMsg: '' })
    const r = await callAuto('channel/op', { op: 'mute_members', guildId: gid, userIds: ids, seconds: this.data.muteSeconds }, '批量禁言中...')
    this.setData({ memberActionMsg: r && r.ok ? (r.message || '已提交') : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  // ── 身份组 ──
  async loadRoles() {
    const gid = this.data.selectedGuildId
    if (!gid) return wx.showToast({ title: '请先选择频道', icon: 'none' })
    const r = await call('channel/op', { op: 'role_list', guildId: gid })
    if (r && r.ok) {
      const list = (r.data && r.data.list) || []
      this.setData({ roles: list, rolesMsg: list.length ? '' : '官方返回 0 个身份组', roleTarget: list[0] ? list[0].id : '', roleMembers: [] })
    } else {
      this.setData({ roles: [], rolesMsg: '读取失败：' + ((r && r.message) || '未知错误') })
    }
  },

  pickRole(e: any) {
    const id = e.currentTarget.dataset.id
    if (id) this.setData({ roleTarget: id, roleMembers: [], roleMembersMsg: '' })
  },

  async loadRoleMembers() {
    const gid = this.data.selectedGuildId
    const rid = String(this.data.roleTarget || '').trim()
    if (!gid || !rid) return wx.showToast({ title: '请先选择身份组', icon: 'none' })
    const r = await call('channel/op', { op: 'role_members', guildId: gid, roleId: rid, limit: 100 })
    if (r && r.ok) {
      this.setData({ roleMembers: (r.data && r.data.list) || [], roleMembersMsg: r.message || '' })
    } else {
      this.setData({ roleMembers: [], roleMembersMsg: '读取失败：' + ((r && r.message) || '未知错误') })
    }
  },

  // ── 私信（DMS）──
  async createDms() {
    const recipient = String(this.data.dmsRecipientId || '').trim()
    const gid = String(this.data.dmsSourceGuildId || this.data.selectedGuildId || '').trim()
    if (!recipient) return wx.showToast({ title: '请填写接收者 user_id', icon: 'none' })
    if (!gid) return wx.showToast({ title: '请填写源频道 guild_id', icon: 'none' })
    this.setData({ dmsBusy: true, dmsCreateMsg: '' })
    const r = await call('channel/op', { op: 'dms_create', recipientId: recipient, sourceGuildId: gid })
    if (r && r.ok) {
      this.setData({
        dmsGuildId: (r.data && r.data.dmsGuildId) || '',
        dmsChannelId: (r.data && r.data.channelId) || '',
        dmsCreateMsg: '已创建私信会话（guild_id 用于发私信）'
      })
    } else {
      this.setData({ dmsCreateMsg: '创建失败：' + ((r && r.message) || '未知错误') })
    }
    this.setData({ dmsBusy: false })
  },

  async sendDms() {
    const gid = String(this.data.dmsGuildId || '').trim()
    if (!gid) return wx.showToast({ title: '请先创建私信会话', icon: 'none' })
    if (!String(this.data.dmsContent || '').trim()) return wx.showToast({ title: '请输入私信内容', icon: 'none' })
    this.setData({ dmsBusy: true, dmsSendMsg: '' })
    const r = await call('channel/op', { op: 'dms_send', dmsGuildId: gid, content: this.data.dmsContent })
    if (r && r.ok) {
      this.setData({ dmsSendMsg: '已下发（message_id 已返回）', dmsMessageId: (r.data && r.data.messageId) || '' })
    } else {
      this.setData({ dmsSendMsg: '发送失败：' + ((r && r.message) || '未知错误') })
    }
    this.setData({ dmsBusy: false })
  },

  async recallDms() {
    const gid = String(this.data.dmsGuildId || '').trim()
    const mid = String(this.data.dmsMessageId || '').trim()
    if (!gid || !mid) return wx.showToast({ title: '请先发一条私信（需要 message_id）', icon: 'none' })
    this.setData({ dmsRecallMsg: '' })
    const r = await callAuto('channel/op', { op: 'dms_recall', dmsGuildId: gid, messageId: mid, hideTip: true }, '撤回中...')
    this.setData({ dmsRecallMsg: r && r.ok ? '已撤回私信' : ('失败：' + ((r && r.message) || '未知错误')) })
  },

  // ── 能力矩阵（官方文档口径）──
  async loadCaps() {
    this.setData({ capsBusy: true, capsError: '' })
    const r = await call('channel/op', { op: 'caps' })
    if (r && r.ok) this.setData({ caps: r.data || null })
    else this.setData({ caps: null, capsError: (r && r.message) || '能力矩阵读取失败' })
    this.setData({ capsBusy: false })
  },

  // ── 帖子（官方 content/forum：GET 列表/详情、PUT 发帖）──
  // 🚨 旧实现读本地 forum_threads 种子，真频道有帖也显示「暂无帖子」；
  //    现在列表 / 详情 / 发帖一律走 channel/op 真 OpenAPI，失败如实透出，不编造空列表。
  async loadThreads() {
    const cid = this.data.channelId
    if (!cid) { this.setData({ threads: [], threadHint: '请先在「频道」Tab 选择一个子频道' }); return }
    this.setData({ loadingThreads: true, threadHint: '' })
    try {
      const res = await call('channel/op', { op: 'thread_list', channelId: cid })
      if (!res || !res.ok) {
        this.setData({ threads: [], threadHint: '帖子加载失败：' + ((res && res.message) || '未知错误') })
        return
      }
      const list = (res.data && res.data.list) || []
      this.setData({
        threads: list,
        threadIsFinish: !res.data || res.data.isFinish !== false,
        threadHint: list.length ? '' : '该子频道暂无帖子（官方返回 0 条）'
      })
    } catch (e: any) {
      this.setData({ threads: [], threadHint: '帖子加载失败：' + ((e && e.message) || '网络异常') })
    } finally { this.setData({ loadingThreads: false }) }
  },

  async openThread(id: string) {
    const res = await call('channel/op', { op: 'thread_get', channelId: this.data.channelId, threadId: id })
    if (res && res.ok) this.setData({ selectedThread: (res.data && res.data.thread) || res.data })
    else wx.showToast({ title: (res && res.message) || '读取失败', icon: 'none' })
  },

  onThreadTitleInput(e: any) { this.setData({ ['threadForm.title']: e.target.value }) },
  onThreadContentInput(e: any) { this.setData({ ['threadForm.content']: e.target.value }) },
  toggleThreadForm() { this.setData({ showThreadForm: !this.data.showThreadForm }) },

  async submitThread() {
    const f = this.data.threadForm
    if (!f.title.trim()) return wx.showToast({ title: '请输入标题', icon: 'none' })
    const res = await callAuto('channel/op', {
      op: 'thread_create', channelId: this.data.channelId,
      title: f.title.trim(), content: f.content, format: 3
    }, '发帖中...')
    if (res && res.ok) {
      wx.showToast({ title: '已发布到论坛', icon: 'success' })
      this.setData({ showThreadForm: false, 'threadForm.title': '', 'threadForm.content': '' })
      this.loadThreads()
    }
  },

  // ── 订阅推送（原逻辑保留）──
  async loadPush() {
    const cid = this.data.channelId
    if (!cid) { this.setData({ pushTasks: [], pushHint: '请先在「频道」Tab 选择子频道' }); return }
    this.setData({ loadingPush: true, pushHint: '' })
    try {
      const res = await call('task/list', {})
      const list = (res && res.ok && Array.isArray(res.data)) ? res.data : []
      const tasks = list.map((t: any) => {
        const chans = Array.isArray(t.targetChannels) ? t.targetChannels.map(String) : []
        const inChan = chans.indexOf(cid) >= 0
        const srcType = (t.source && t.source.type) || 'custom'
        return {
          ...t,
          timeText: String(t.hour).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0'),
          targetText: ((t.targetGroups || []).length ? (t.targetGroups.length + ' 群 ') : '') + ((t.targetC2C || []).length ? (t.targetC2C.length + ' 私聊 ') : '') + (chans.length + ' 频道'),
          inChan,
          lockReason: srcType === 'dailyReport' ? '早报只能推群（正文按各群自身数据生成）' : ''
        }
      })
      this.setData({ pushTasks: tasks })
    } catch (e) { this.setData({ pushHint: '加载定时推送失败' }) }
    finally { this.setData({ loadingPush: false }) }
  },

  async toggleChanInTask(id: string, isIn: boolean) {
    const cid = this.data.channelId
    if (!cid) return wx.showToast({ title: '请先选择子频道', icon: 'none' })
    const t = this.data.pushTasks.find((x: any) => x.id === id)
    if (!t) return
    if (!isIn && t.lockReason) return wx.showToast({ title: t.lockReason, icon: 'none' })
    const chans = (t.targetChannels || []).map(String).filter((x: string) => x !== cid)
    if (!isIn) chans.push(cid)
    const res = await callAuto('task/update', { id, targetChannels: chans }, isIn ? '移出中...' : '加入中...')
    if (res.ok) { wx.showToast({ title: isIn ? '已移出' : '已加入', icon: 'success' }); this.loadPush() }
  },

  async toggleTask(id: string) {
    const res = await callAuto('task/toggle', { id }, '切换中...')
    if (res.ok) this.loadPush()
  },

  async runTask(id: string) {
    const res = await callAuto('task/run', { id }, '触发中...')
    if (res.ok) wx.showToast({ title: (res.data && res.data.note) || '已触发', icon: 'none' })
  },

  // 能力矩阵里的「私域 / 公域 / 审核」徽章
  privBadge(p: string) {
    if (p === 'private') return { cls: 'badge warn', text: '仅私域' }
    if (p === 'audit') return { cls: 'badge', text: '进审核' }
    return { cls: 'badge ok', text: '公域可用' }
  },

  render(ctx: any) {
    const d = ctx.data
    // 成员表格：先本地筛选、再只渲染当前页，避免 100+ 行一次性进 DOM
    const memberFiltered = filterChannelMembers(d.members, d.memberSearch)
    const memberPaged = pageChannelMembers(memberFiltered, d.memberPage, MEMBER_PAGE_SIZE)
    const chans = ctx.chansOfCurrentGuild()
    const curChan = chans.find((c: any) => c.id === d.channelId)
    return (
      <div className="page-channel">
        <h2>频道管理</h2>
        <div className="tabs">
          {TABS.map(t => (
            <button key={t.key} className={'tab' + (d.activeTab === t.key ? ' active' : '')} data-tab={t.key} onClick={ctx.switchTab}>{t.name}</button>
          ))}
        </div>

        {/* ════════ 频道（左侧子分区 + 右侧单页，照搬群管理范式）════════ */}
        {d.activeTab === 'channel' && (
          <div className="chg-body">
            <aside className="chg-side">
              <div className="chg-nav">
                {CH_SECTIONS.map(s => (
                  <button key={s.key} className={'chg-nav-item' + (d.activeSection === s.key ? ' active' : '')}
                    data-key={s.key} onClick={ctx.onChannelSection}>
                    <Ico icon={s.icon} size={16} /><span>{s.label}</span>
                  </button>
                ))}
              </div>
              <div className="chg-hint">按功能拆分子页，避免全部堆在一页。频道/子频道的选择在「频道总览」里。</div>
            </aside>
            <div className="chg-main">
              {d.activeSection === 'overview' && (
                <div className="card">
                  {/* 频道总览：入站说明 + 频道/子频道选择 + 同步/刷新 + 列表表格 */}
                  <BriefNote tone="info" summary="子频道 @机器人 = 被动回复，5 分钟内生效；主动推送需审核" api="AT_MESSAGE_CREATE" style={{ marginBottom: 8 }}>
              在子频道里 <b>@机器人</b> 即可收到回复：网关把 <code>AT_MESSAGE_CREATE</code> 的
              <code> msg_id </code>透传给发送接口（官方原文：「要回复的消息 id，在 AT_MESSAGE_CREATE 事件中获取」），
              走官方<b>被动消息</b>——立刻可见、不进人工审核。可直接 @ 后跟命令（如「菜单」「天气」「菜谱 番茄炒蛋」）。
              前提：Intents 已订阅「频道@消息」（设置 → Intents，默认开启）；改过 Intents 需点「重连」。
              另按官方要求：发送接口时机器人必须连着 WebSocket（本程序的事件网关就是保活这一条），
              且被动回复有效期 <b>5 分钟</b>，超时会拒发。
            </BriefNote>
            <div className="field">
              <label>频道</label>
              <select value={d.guildIndex} onChange={ctx.onGuildPick}>
                {d.guilds.length === 0 && <option value={-1}>(空：请先同步频道)</option>}
                {d.guilds.map((g: any, i: number) => <option key={g.id} value={i}>{g.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>子频道</label>
              <select value={d.channelIndex} onChange={ctx.onChannelPick}>
                {chans.length === 0 && <option value={-1}>(空：无子频道)</option>}
                {chans.map((c: any, i: number) => <option key={c.id} value={i}>{c.name} [{c.typeName}]</option>)}
              </select>
            </div>
            <div className="btn-row">
              <button className="btn" onClick={ctx.syncChannels}>同步频道</button>
              <button onClick={() => ctx.loadChannels()}>刷新列表</button>
              <button onClick={ctx.fetchChannelDetail} disabled={d.chDetailBusy}>{d.chDetailBusy ? '读取中…' : '子频道详情'}</button>
              <button onClick={ctx.fetchOnlineNums}>在线人数</button>
            </div>
            {d.channelDisplay && <div className="ok">当前子频道：{d.channelDisplay}</div>}
            {d.syncHint && <div className="hint">{d.syncHint}</div>}
            {d.loadingChannels && <div>加载中…</div>}
            {!d.loadingChannels && d.channels.length === 0 && (
              <div className="empty">暂无频道数据。点「同步频道」按官方 GET /users/@me/guilds 拉取；若官方返回 0 个频道，请先在 QQ 中把机器人添加到频道。</div>
            )}
            {d.channels.length > 0 && (
              <table className="grid">
                <thead><tr><th>名称</th><th>类型</th><th>所属频道</th><th>官方详情</th></tr></thead>
                <tbody>
                  {d.channels.map((c: any) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{c.typeName}</td>
                      <td>{c.guildName || '—'}</td>
                      <td>{!c.official ? '—' : (String(c.type) === 'guild'
                        ? (((c.official.member_count || 0) + ' 人') + (c.official.description ? ' · ' + String(c.official.description).slice(0, 30) : ''))
                        : (chTypeLabel(c.official.type) + '（type=' + c.official.type + '） · ' + (c.official.private_type === 0 ? '公开' : '受限')))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
                </div>
              )}

              {/* ════ 子频道管理：详情 / 在线人数 / 修改 / 新建 / 删除 ════ */}
              {d.activeSection === 'subchannels' && (
                <div className="card">
                  <BriefNote tone="info" style={{ marginBottom: 8 }}>
                    子频道增删改属<b>私域机器人</b>能力（官方：公域暂不支持申请）；成功分别触发
                    <code> CHANNEL_CREATE / CHANNEL_UPDATE / CHANNEL_DELETE </code>事件（Intent GUILDS，1&lt;&lt;0）。公域调用会被平台拒绝，页面如实显示官方错误码。
                  </BriefNote>
                  {/* 当前子频道：官方 GET /channels/{channel_id} 详情 */}
            {(d.chDetail || d.chDetailError) && (
              <div className="page-channel-official">
                <div className="page-channel-official-head">
                  子频道详情
                  <span className="page-channel-official-api">GET /channels/{'{channel_id}'}</span>
                </div>
                {d.chDetailError && <div className="hint">读取失败：{d.chDetailError}</div>}
                {d.chDetail && (
                  <table className="grid">
                    <tbody>
                      <tr><td>名称</td><td>{d.chDetail.name || '—'}</td><td>类型</td><td>{chTypeLabel(d.chDetail.type)}（type={String(d.chDetail.type)} · sub_type={String(d.chDetail.sub_type)}）</td></tr>
                      <tr><td>排序</td><td>{String(d.chDetail.position)}</td><td>分组</td><td>{d.chDetail.parent_id || '—'}</td></tr>
                      <tr><td>私密类型</td><td>{String(d.chDetail.private_type) === '0' ? '0 · 公开' : (String(d.chDetail.private_type) === '1' ? '1 · 群主管理员可见' : '2 · 管理员+指定成员')}</td>
                      <td>发言权限</td><td>{String(d.chDetail.speak_permission) === '1' ? '1 · 所有人' : (String(d.chDetail.speak_permission) === '2' ? '2 · 管理员+指定成员' : '0 · 无效')}</td></tr>
                      <tr><td>owner_id</td><td>{d.chDetail.owner_id || '—'}</td><td>permissions</td><td>{d.chDetail.permissions || '—'}</td></tr>
                    </tbody>
                  </table>
                )}
                {d.onlineMsg && <div className="hint">{d.onlineMsg}</div>}
                {d.onlineNums !== null && !d.onlineMsg && <div className="ok">在线人数：{String(d.onlineNums)}（仅音视频 / 直播子频道有值）</div>}
              </div>
            )}

            {/* 修改子频道（PATCH /channels/{channel_id}，仅私域 + 管理员） */}
            <div className="page-channel-official">
              <div className="page-channel-official-head">
                修改当前子频道
                <span className="page-channel-official-api">PATCH /channels/{'{channel_id}'}</span>
                <span className="badge warn">仅私域</span>
              </div>
              <div className="hint">官方原文：需管理员权限，私域接口；只传要改的字段，成功触发 CHANNEL_UPDATE。公域机器人调用会被平台拒绝，页面会如实显示官方错误码。</div>
              <div className="ch-form">
                <label className="ch-row"><span>名称</span><input data-k="chEdit.name" value={d.chEdit.name} onChange={ctx.onInput} placeholder="新名称（留空不改）" /></label>
                <label className="ch-row"><span>排序</span><input data-k="chEdit.position" data-num="1" value={d.chEdit.position} onChange={ctx.onInput} placeholder="从 1 开始" /></label>
                <label className="ch-row"><span>私密类型</span>
                  <select data-k="chEdit.privateType" data-num="1" value={d.chEdit.privateType} onChange={ctx.onInput}>
                    <option value={0}>0 · 公开</option>
                    <option value={1}>1 · 群主管理员可见</option>
                    <option value={2}>2 · 管理员+指定成员</option>
                  </select>
                </label>
                <label className="ch-row"><span>发言权限</span>
                  <select data-k="chEdit.speakPermission" data-num="1" value={d.chEdit.speakPermission} onChange={ctx.onInput}>
                    <option value={0}>0 · 无效</option>
                    <option value={1}>1 · 所有人</option>
                    <option value={2}>2 · 管理员+指定成员</option>
                  </select>
                </label>
              </div>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.saveChannelPatch} disabled={d.chEditBusy}>{d.chEditBusy ? '保存中…' : '保存修改'}</button>
                <button onClick={ctx.toggleChannelEdit}>{d.chEditOpen ? '收起详情表单' : '展开详情表单'}</button>
              </div>
              {d.chEditMsg && <div className="hint">{d.chEditMsg}</div>}
            </div>

            {/* 新建子频道（POST /guilds/{guild_id}/channels，仅私域 + 管理员） */}
            <div className="page-channel-official">
              <div className="page-channel-official-head">
                新建子频道
                <span className="page-channel-official-api">POST /guilds/{'{guild_id}'}/channels</span>
                <span className="badge warn">仅私域</span>
              </div>
              <div className="ch-form">
                <label className="ch-row"><span>名称</span><input data-k="chCreate.name" value={d.chCreate.name} onChange={ctx.onInput} placeholder="如：公告区" /></label>
                <label className="ch-row"><span>类型</span>
                  <select data-k="chCreate.type" data-num="1" value={d.chCreate.type} onChange={ctx.onInput}>
                    {CH_TYPES.map(t => <option key={t.v} value={t.v}>{t.v} · {t.label}</option>)}
                  </select>
                </label>
                <label className="ch-row"><span>sub_type</span>
                  <select data-k="chCreate.subType" data-num="1" value={d.chCreate.subType} onChange={ctx.onInput}>
                    <option value={0}>0 · 闲聊</option>
                    <option value={1}>1 · 公告</option>
                    <option value={2}>2 · 攻略</option>
                    <option value={3}>3 · 开黑</option>
                  </select>
                </label>
                <label className="ch-row"><span>排序</span><input data-k="chCreate.position" data-num="1" value={d.chCreate.position} onChange={ctx.onInput} placeholder="留空由平台决定" /></label>
                <label className="ch-row"><span>分组 parent_id</span><input data-k="chCreate.parentId" value={d.chCreate.parentId} onChange={ctx.onInput} placeholder="0 = 无分组" /></label>
                <label className="ch-row"><span>私密类型</span>
                  <select data-k="chCreate.privateType" data-num="1" value={d.chCreate.privateType} onChange={ctx.onInput}>
                    <option value={0}>0 · 公开</option>
                    <option value={1}>1 · 群主管理员可见</option>
                    <option value={2}>2 · 管理员+指定成员</option>
                  </select>
                </label>
                <label className="ch-row"><span>发言权限</span>
                  <select data-k="chCreate.speakPermission" data-num="1" value={d.chCreate.speakPermission} onChange={ctx.onInput}>
                    <option value={0}>0 · 无效</option>
                    <option value={1}>1 · 所有人</option>
                    <option value={2}>2 · 管理员+指定成员</option>
                  </select>
                </label>
              </div>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.createChannel} disabled={d.chCreateBusy}>{d.chCreateBusy ? '创建中…' : '创建子频道'}</button>
              </div>
              {d.chCreateMsg && <div className="hint">{d.chCreateMsg}</div>}
            </div>

            {/* 删除子频道（DELETE /channels/{channel_id}） */}
            <div className="page-channel-official">
              <div className="page-channel-official-head">
                删除当前子频道
                <span className="page-channel-official-api">DELETE /channels/{'{channel_id}'}</span>
                <span className="badge warn">仅私域</span>
              </div>
              <div className="hint">官方原文：删除成功触发 CHANNEL_DELETE，<b>子频道删除后无法恢复</b>。必须勾选确认才会真正执行。</div>
              <label className="check">
                <input type="checkbox" data-k="chDeleteConfirm" checked={!!d.chDeleteConfirm} onChange={ctx.onInput} />
                确认删除「{curChan ? curChan.name : '当前子频道'}」
              </label>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.deleteChannel} disabled={!d.chDeleteConfirm}>删除子频道</button>
              </div>
              {d.chDeleteMsg && <div className="hint">{d.chDeleteMsg}</div>}
            </div>
                </div>
              )}

              {/* ════ 频道设置：消息频率 + 全员禁言 ════ */}
              {d.activeSection === 'settings' && (
                <div className="card">
                  <div className="hint" style={{ marginBottom: 8 }}>
                    频道级设置属私域能力；成员变更触发
                    <code> GUILD_UPDATE </code>事件（Intent GUILDS）。消息频率与全员禁言读取失败时如实显示错误，不编造设置值。
                  </div>
                  {/* 频道级设置：消息频率 + 全员禁言 */}
                  <div className="page-channel-official">
              <div className="page-channel-official-head">
                频道设置
                <span className="page-channel-official-api">GET /guilds/{'{guild_id}'}/message/setting ｜ PATCH /guilds/{'{guild_id}'}/mute</span>
              </div>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.loadMsgSetting}>读取消息频率设置</button>
              </div>
              {d.msgSettingError && <div className="hint">读取失败：{d.msgSettingError}</div>}
              {d.msgSetting && (
                <table className="grid">
                  <tbody>
                    <tr><td>禁发私信 disable_create_dm</td><td>{String(d.msgSetting.disableCreateDm)}</td></tr>
                    <tr><td>禁发主动消息 disable_push_msg</td><td>{String(d.msgSetting.disablePushMsg)}</td></tr>
                    <tr><td>可推送子频道数上限 channel_push_max_num</td><td>{String(d.msgSetting.channelPushMaxNum)}</td></tr>
                    <tr><td>可推送子频道 channel_ids</td><td>{(d.msgSetting.channelIds || []).join('、') || '—'}</td></tr>
                  </tbody>
                </table>
              )}
              <div className="ch-form" style={{ marginTop: 10 }}>
                <label className="ch-row"><span>全员禁言秒数</span><input data-k="guildMuteSeconds" value={d.guildMuteSeconds} onChange={ctx.onInput} placeholder="如 600；0 = 解除" /></label>
              </div>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.muteGuild}>全员禁言</button>
                <button onClick={ctx.unmuteGuild}>解除全员禁言</button>
              </div>
              {d.guildMuteMsg && <div className="hint">{d.guildMuteMsg}</div>}
            </div>
                </div>
              )}

              {/* ════ 官方资料：官方频道详情 + 官方子频道列表（官方 9/12 字段）════ */}
              {d.activeSection === 'official' && (
                <div className="card">
                  <BriefNote tone="info" style={{ marginBottom: 8 }}>
                    按官方 OpenAPI 逐字展示字段；未开放时显示「未获取（fail-closed）」，不编造。
                    频道详情对应 <code>GUILD_CREATE/UPDATE/DELETE</code> 的 id/name/icon/owner_id/member_count/max_members/description/joined_at；
                    子频道列表对应 <code>CHANNEL_CREATE/UPDATE/DELETE</code> 的 id/guild_id/name/type/sub_type/owner_id。
                  </BriefNote>
                  {/* 按官方 OpenAPI 文档真实获取频道详情（GET /guilds/{guild_id}，9 字段） */}
                  <div className="page-channel-official">
              <div className="page-channel-official-head">
                官方频道详情
                <span className="page-channel-official-api">GET /guilds/{'{guild_id}'}</span>
              </div>
              <div className="page-channel-official-form">
                <input
                  placeholder="填写 guild_id（同步列表为空时也可按官方文档直接查询）"
                  value={d.officialGuildId || ''}
                  onChange={ctx.onOfficialGuildIdInput}
                />
                {!!d.selectedGuildId && <button className="link" onClick={ctx.useSelectedGuildId}>用当前频道</button>}
                <button className="btn mini" onClick={ctx.fetchOfficialGuildInfo} disabled={d.officialGuildLoading}>
                  {d.officialGuildLoading ? '获取中…' : '按官方文档获取'}
                </button>
              </div>
              {!!d.officialGuildError && <div className="hint">{d.officialGuildError}</div>}
              {d.officialGuildInfo && (
                <div className="page-channel-official-body">
                  <div className="page-channel-official-state">
                    状态：{d.officialGuildInfo.state === 'available' ? '已获取官方真值' : '未获取（fail-closed）'}
                    {!!d.officialGuildInfo.denied && <b className="page-channel-official-denied"> · 平台权限限制</b>}
                    {!!d.officialGuildInfo.fetched_at && <span> · {String(d.officialGuildInfo.fetched_at).slice(0, 19).replace('T', ' ')}</span>}
                  </div>
                  <table className="grid">
                    <thead><tr><th>字段</th><th>官方 key</th><th>值</th></tr></thead>
                    <tbody>
                      {(d.officialGuildInfo.fields || []).map((f: any, i: number) => (
                        <tr key={i}>
                          <td>{f.label}</td>
                          <td><code>{f.key}</code></td>
                          <td className={f.state === 'available' ? '' : 'page-channel-official-na'}>
                            {f.state !== 'available' ? '—' :
                              (Array.isArray(f.value) ? (f.value.length ? f.value.join('、') : '（无）') :
                                (f.value === null || f.value === undefined || f.value === '' ? '—' : String(f.value)))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!!d.officialGuildInfo.reason && <div className="hint">真实原因：{d.officialGuildInfo.reason}</div>}
                  {!!d.officialGuildInfo.hint && <div className="hint">排查建议：{d.officialGuildInfo.hint}</div>}
                </div>
              )}
            </div>

            {/* 按官方文档 GET /guilds/{guild_id}/channels 获取子频道列表（Channel 12 字段） */}
            <div className="page-channel-official">
              <div className="page-channel-official-head">
                官方子频道列表
                <span className="page-channel-official-api">GET /guilds/{'{guild_id}'}/channels</span>
              </div>
              <div className="page-channel-official-form">
                <button className="btn mini" onClick={ctx.fetchOfficialChannels} disabled={d.officialChannelsLoading}>
                  {d.officialChannelsLoading ? '获取中…' : '按官方文档获取子频道列表'}
                </button>
                <span className="page-channel-official-api">guild_id：{d.officialGuildId || d.selectedGuildId || '（未填写）'}</span>
              </div>
              {!!d.officialChannelsError && <div className="hint">{d.officialChannelsError}</div>}
              {d.officialChannels && (
                <div className="page-channel-official-body">
                  <div className="page-channel-official-state">
                    状态：{d.officialChannels.state === 'available'
                      ? ('已获取官方真值 · ' + (d.officialChannels.count || 0) + ' 个子频道')
                      : '未获取（fail-closed）'}
                    {!!d.officialChannels.denied && <b className="page-channel-official-denied"> · 平台权限限制</b>}
                  </div>
                  {(d.officialChannels.count || 0) > 0 && (
                    <table className="grid">
                      <thead><tr>
                        {(d.officialChannels.columns || []).map((c: any) => <th key={c.key}>{c.label}</th>)}
                      </tr></thead>
                      <tbody>
                        {(d.officialChannels.rows || []).map((row: any, i: number) => (
                          <tr key={i}>{row.map((f: any) => (
                            <td key={f.key} className={f.state === 'available' ? '' : 'page-channel-official-na'}>
                              {f.value === null || f.value === undefined || f.value === '' ? '—' : String(f.value)}
                            </td>
                          ))}</tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {!!d.officialChannels.reason && <div className="hint">真实原因：{d.officialChannels.reason}</div>}
                  {!!d.officialChannels.hint && <div className="hint">排查建议：{d.officialChannels.hint}</div>}
                </div>
              )}
                </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ════════ 消息 ════════ */}
        {d.activeTab === 'message' && (
          <div className="card">
            <BriefNote tone="info" summary="主动消息有配额且需审核；带 msg_id 的被动回复不占额" api="POST /messages">
              官方限制：主动消息（不带 msg_id）每个子频道每天 20 条、每个频道每天最多推 2 个子频道，且进人工审核（304023），
              审核通过前子频道里看不到；填了 msg_id 的<b>被动回复</b>不占配额、不经审核，但必须是对一条 5 分钟内的消息回复。
            </BriefNote>
            <div className="tabs">
              {MSG_MODES.map(m => (
                <button key={m.v} className={'tab' + (d.msgMode === m.v ? ' active' : '')} data-m={m.v} onClick={ctx.pickMsgMode}>{m.label}</button>
              ))}
            </div>

            {d.msgMode === 'embed' && (
              <div className="ch-form">
                <label className="ch-row"><span>标题</span><input data-k="embedTitle" value={d.embedTitle} onChange={ctx.onInput} placeholder="Embed title（≤120 字）" /></label>
                <label className="ch-row"><span>描述</span><input data-k="embedPrompt" value={d.embedPrompt} onChange={ctx.onInput} placeholder="prompt / 副标题" /></label>
                <label className="ch-row"><span>正文</span><input data-k="embedDesc" value={d.embedDesc} onChange={ctx.onInput} placeholder="description（≤400 字）" /></label>
                <label className="ch-row"><span>缩略图</span><input data-k="embedThumb" value={d.embedThumb} onChange={ctx.onInput} placeholder="https://…（平台会转存）" /></label>
              </div>
            )}
            {d.msgMode === 'embed' && (
              <textarea placeholder="fields：每行一条，格式「字段名: 值」（最多 10 条）" value={d.embedFields} onChange={(e: any) => ctx.setData({ embedFields: e.target.value })} />
            )}
            {d.msgMode === 'ark' && (
              <div className="ch-form">
                <label className="ch-row"><span>template_id</span><input data-k="arkTemplateId" data-num="1" value={d.arkTemplateId} onChange={ctx.onInput} placeholder="如 1（官方模板编号）" /></label>
              </div>
            )}
            {d.msgMode === 'ark' && (
              <textarea placeholder="kv：每行一条，格式「#KEY#: 值」" value={d.arkKv} onChange={(e: any) => ctx.setData({ arkKv: e.target.value })} />
            )}
            {d.msgMode === 'image' && (
              <div className="ch-form" style={{ position: 'relative' }}>
                <label className="ch-row"><span>图片 URL</span><input data-k="msgImage" value={d.msgImage} onChange={ctx.onInput} placeholder="https://…/a.png" /></label>
                <div className="btn-row">
                  <button className="btn ghost" onClick={ctx.toggleMedia}>从网络找图</button>
                </div>
                {d.mediaOpen && (
                  <MediaPicker kind="channel" inline onPick={ctx.onPickChannelMedia} onClose={ctx.toggleMedia} />
                )}
              </div>
            )}

            {d.msgMode === 'file_image' && (
              <div className="ch-form">
                <label className="ch-row"><span>本地图片</span>
                  <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={ctx.pickLocalImage} />
                </label>
                {!!d.imgName && (
                  <div className="hint">
                    已选择 {d.imgName}（{Math.round(Number(d.imgSize || 0) / 1024)} KB）·
                    官方 multipart file_image 直传，限制 ≤10MB、png/jpeg/gif/webp
                  </div>
                )}
                {!!d.imgData && (
                  <img src={d.imgData} alt="预览" style={{ maxWidth: 180, maxHeight: 120, borderRadius: 6, border: '1px solid var(--border)' }} />
                )}
              </div>
            )}

            {d.msgMode === 'quote' && (
              <div className="ch-form">
                <label className="ch-row"><span>引用消息 id</span>
                  <input data-k="quoteId" value={d.quoteId} onChange={ctx.onInput} placeholder="点下方最近消息里的「引用」自动填入" /></label>
                {!!d.quotePreview && <div className="hint">引用内容：{d.quotePreview}</div>}
                <div className="hint">官方 message_reference：被引用消息已删除或无权访问时本条会直接失败，不会静默退化成普通消息。</div>
              </div>
            )}

            {(d.msgMode === 'text' || d.msgMode === 'markdown' || d.msgMode === 'embed' || d.msgMode === 'image'
              || d.msgMode === 'file_image' || d.msgMode === 'quote') && (
              <textarea
                placeholder={d.msgMode === 'markdown'
                  ? 'Markdown 正文（需平台为频道开通原生 markdown，未开通会自动降级为纯文本并如实回执）'
                  : '消息内容（支持 <@user_id> / @everyone / <#channel_id> / <emoji:id> 内嵌格式）'}
                value={d.msgContent}
                onChange={(e: any) => ctx.setData({ msgContent: e.target.value })}
              />
            )}

            <div className="ch-form">
              <label className="ch-row"><span>被动回复 msg_id</span>
                <input data-k="msgMsgId" value={d.msgMsgId} onChange={ctx.onInput} placeholder="选填：填了就是被动回复（不占配额、不审核）" />
              </label>
            </div>
            <div className="btn-row">
              <button className="btn" onClick={ctx.sendChannelMessage} disabled={d.msgBusy}>{d.msgBusy ? '发送中…' : '发送到子频道'}</button>
              <button className="btn ghost" onClick={ctx.toggleAssets}>{d.assetOpen ? '收起图片素材库' : '图片素材库'}</button>
            </div>

            {d.assetOpen && (
              <div className="page-channel-official">
                <div className="page-channel-official-head">
                  图片素材库 · qqbot-media 引用
                  <span className="page-channel-official-api">POST /v2/media-images/prepare · complete · DELETE</span>
                  <span className="badge warn">上限 100 张</span>
                </div>
                <BriefNote tone="info">
                  上传到平台的图片可拿到 <b>qqbot-media://</b> 引用，在 Markdown 里写
                  {' '}<code>![说明 #800px #400px](qqbot-media://image/v1/…)</code>{' '}
                  即可反复引用，不依赖公网图床。单张 ≤10MB、仅 png/jpeg/gif/webp，
                  自最后一次被引用起 90 天未使用则失效。
                </BriefNote>
                <div className="btn-row">
                  <button onClick={ctx.loadAssets} disabled={d.assetBusy}>{d.assetBusy ? '处理中…' : '刷新列表'}</button>
                  <button onClick={ctx.uploadAsset} disabled={d.assetBusy || !d.imgData}>
                    {d.imgData ? '把已选本地图片上传进素材库' : '先在上面「本地图片」里选图'}
                  </button>
                  <span className="meta">共 {d.assetTotal || 0} 张有效图片</span>
                </div>
                {d.assetMsg && <div className="hint">{d.assetMsg}</div>}
                {(d.assetList || []).map((a: any) => (
                  <div className="list-item" key={a.imageId}>
                    {!!a.previewUrl && (
                      <img src={a.previewUrl} alt={a.fileName || '素材'} style={{ maxWidth: 120, maxHeight: 72, borderRadius: 6, marginRight: 8, border: '1px solid var(--border)' }} />
                    )}
                    <b>{a.fileName || '（未命名）'}</b>{' '}
                    <span className="meta">{a.imageId}</span>
                    <div className="btn-row" style={{ marginTop: 4 }}>
                      <button className="link" data-md={'![' + String(a.fileName || '图片') + '](' + String(a.url || '') + ')'} onClick={ctx.copyAssetRef}>复制引用</button>
                      <button className="link danger" data-id={a.imageId} onClick={ctx.deleteAsset}>删除</button>
                      <span className="meta">过期 {a.expiresAt ? new Date(Number(a.expiresAt) * 1000).toLocaleDateString() : '—'}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {d.msgResult && (
              d.msgResult.ok
                ? (d.msgResult.audit
                  ? <div className="hint">未送达子频道：{d.msgResult.message}{d.msgResult.messageId ? '（审核单号 ' + d.msgResult.messageId + '）' : ''}</div>
                  : <div className="ok">{d.msgResult.message}{d.msgResult.messageId ? '（message_id ' + d.msgResult.messageId + '）' : ''}</div>)
                : <div className="err">{d.msgResult.message}</div>
            )}

            <div className="page-channel-official">
              <div className="page-channel-official-head">
                最近消息 · 撤回 · 表情表态
                <span className="page-channel-official-api">GET · DELETE /channels/{'{channel_id}'}/messages…</span>
                <span className="badge warn">读取/撤回仅私域</span>
              </div>
              <div className="btn-row">
                <button onClick={ctx.loadMsgList} disabled={d.msgListBusy}>{d.msgListBusy ? '读取中…' : '读取最近消息'}</button>
                <span className="page-channel-official-api">limit</span>
                <input className="ch-num" data-k="msgLimit" data-num="1" value={d.msgLimit} onChange={ctx.onInput} />
              </div>
              {d.msgListMsg && <div className="hint">{d.msgListMsg}</div>}
              {d.msgList.map((m: any) => (
                <div className={'ch-msg' + (d.reactionMsgId === m.id ? ' is-sel' : '')} key={m.id}>
                  <div className="ch-msg-head">
                    <b>{m.author || '未知作者'}{m.bot ? '（机器人）' : ''}</b>
                    <span className="meta">{String(m.timestamp || '').slice(0, 19).replace('T', ' ')}</span>
                  </div>
                  {!!m.quote && (
                    <div className="ch-msg-quote">
                      引用 {String(m.quote.messageId || '').slice(0, 12)}…
                      {m.quote.content ? '：' + m.quote.content : '（内容不可见）'}
                    </div>
                  )}
                  {!!m.content && <div className="ch-msg-body">{m.content}</div>}
                  {(m.mediaList || []).map((mm: any, i: number) => (
                    <div className="ch-msg-media" key={'md' + i}>
                      {mm.type === 'image' && mm.url ? (
                        <img src={mm.url} alt={mm.filename || '图片'}
                          style={{ maxWidth: 220, maxHeight: 160, borderRadius: 6, border: '1px solid var(--border)' }} />
                      ) : (
                        <span className="meta">
                          [{mm.type === 'image' ? '图片' : mm.type === 'video' ? '视频' : mm.type === 'voice' ? '语音' : '文件'}]
                          {' '}{mm.filename || '（未命名）'}
                          {mm.url ? <a href={mm.url} target="_blank" rel="noreferrer"> 打开</a> : '（本地图，平台未回传地址）'}
                        </span>
                      )}
                    </div>
                  ))}
                  {(m.embeds || []).map((e: any, i: number) => (
                    <div className="ch-msg-embed" key={i}>
                      {!!e.title && <b>{e.title}</b>}
                      {!!e.description && <div className="meta">{e.description}</div>}
                    </div>
                  ))}
                  <div className="btn-row">
                    <button className="link" data-id={m.id} onClick={ctx.pickReactionTarget}>选中</button>
                    <button className="link" data-id={m.id} onClick={ctx.setQuoteFromMsg}>引用</button>
                    <button className="link danger" data-id={m.id} onClick={ctx.recallMessage}>撤回</button>
                    <span className="meta">id {String(m.id).slice(0, 12)}…</span>
                  </div>
                </div>
              ))}
              <div className="ch-form" style={{ marginTop: 10 }}>
                <label className="ch-row"><span>表态消息</span><input data-k="reactionMsgId" value={d.reactionMsgId} onChange={ctx.onInput} placeholder="点列表里的「选中」自动填入" /></label>
                <label className="ch-row"><span>表情 id</span><input data-k="reactionEmoji" value={d.reactionEmoji} onChange={ctx.onInput} placeholder="type=1 系统表情，如 4 = 得意" /></label>
              </div>
              <div className="btn-row">
                <button className="btn mini" data-a="add" onClick={ctx.doReaction}>发表表态</button>
                <button data-a="remove" onClick={ctx.doReaction}>取消表态</button>
                <button data-a="list" onClick={ctx.doReaction}>谁表了态</button>
              </div>
              {d.reactionMsg && <div className="ok">{d.reactionMsg}</div>}
              {(d.reactionUsers || []).map((u: any) => (
                <div className="list-item" key={u.id}>
                  <b>{u.username || '（无昵称）'}</b> <span className="meta">{u.id}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ════════ 成员 ════════ */}
        {d.activeTab === 'member' && (
          <div className="card">
            <BriefNote tone="info">
              成员列表 / 详情 / 踢人 / 身份组 / 禁言均为官方<b>私域</b>接口（原文：公域机器人暂不支持申请）。
              公域机器人调用会返回官方错误码，页面如实显示，不会假装成功。
            </BriefNote>
            <div className="ch-member-tools">
              <input className="ch-member-search" value={d.memberSearch} onChange={ctx.onMemberSearch}
                placeholder="搜索昵称 / 用户名 / user_id / 身份组（仅已读取成员）" />
              {!!d.memberSearch && <button className="link" onClick={ctx.clearMemberSearch}>清除搜索</button>}
            </div>
            <div className="btn-row">
              <button className="btn mini" onClick={ctx.loadMembers} disabled={d.membersBusy}>{d.membersBusy ? '读取中…' : '读取成员列表'}</button>
              <button onClick={ctx.loadMoreMembers} disabled={!d.memberAfter || d.membersBusy}>读取更多</button>
              <span className="page-channel-official-api">limit</span>
              <input className="ch-num" data-k="memberLimit" data-num="1" value={d.memberLimit} onChange={ctx.onInput} />
            </div>
            {d.membersMsg && <div className="hint">{d.membersMsg}</div>}
            {d.members.length > 0 && (
              <div className="ch-member-view">
                <div className="ch-member-status">
                  已读取 {d.members.length} 名成员{d.memberSearch ? ' · 匹配 ' + memberFiltered.length + ' 名' : ''}
                  {' · 显示 ' + (memberPaged.rows.length ? ((memberPaged.page - 1) * MEMBER_PAGE_SIZE + 1) : 0) + '–' + ((memberPaged.page - 1) * MEMBER_PAGE_SIZE + memberPaged.rows.length) + ' / ' + memberFiltered.length}
                </div>
                {memberPaged.rows.length > 0 ? (
                  <table className="grid">
                    <thead><tr><th>昵称 / 用户名</th><th>user_id</th><th>身份组</th><th>加入时间</th><th>操作</th></tr></thead>
                    <tbody>
                      {memberPaged.rows.map((m: any) => (
                        <tr key={m.userId} className={d.memberTarget === m.userId ? 'row-sel' : ''}>
                          <td>{m.nick || m.username || '—'}{m.bot ? '（机器人）' : ''}</td>
                          <td><code>{m.userId}</code></td>
                          <td>{(m.roles || []).join('、') || '—'}</td>
                          <td>{String(m.joinedAt || '').slice(0, 19).replace('T', ' ')}</td>
                          <td><button className="link" data-id={m.userId} onClick={ctx.pickMember}>选中</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="hint">没有匹配的成员：清空搜索，或点「读取更多」加载后续成员后再搜。</div>
                )}
                <div className="ch-member-pager">
                  <button className="btn mini" data-step={-1} onClick={ctx.memberTurnPage} disabled={memberPaged.page <= 1}>上一页</button>
                  <span>第 {memberPaged.page} / {memberPaged.totalPages} 页 · 每页 {MEMBER_PAGE_SIZE} 行</span>
                  <button className="btn mini" data-step={1} onClick={ctx.memberTurnPage} disabled={memberPaged.page >= memberPaged.totalPages}>下一页</button>
                </div>
              </div>
            )}

            <div className="page-channel-official">
              <div className="page-channel-official-head">
                成员操作（目标 user_id 可手填，逗号分隔可批量禁言）
                <span className="page-channel-official-api">GET · DELETE /guilds/{'{guild_id}'}/members… ｜ PATCH …/mute</span>
              </div>
              <div className="ch-form">
                <label className="ch-row"><span>user_id / 列表</span><input data-k="memberTarget" value={d.memberTarget} onChange={ctx.onInput} placeholder="点列表「选中」或直接填，多个用逗号分隔" /></label>
                <label className="ch-row"><span>禁言秒数</span><input data-k="muteSeconds" value={d.muteSeconds} onChange={ctx.onInput} placeholder="如 600；0 = 解除" /></label>
                <label className="ch-row"><span>撤回消息天数</span>
                  <select data-k="delDays" data-num="1" value={d.delDays} onChange={ctx.onInput}>
                    <option value={0}>0 · 不撤回</option>
                    <option value={3}>3 天</option>
                    <option value={7}>7 天</option>
                    <option value={15}>15 天</option>
                    <option value={30}>30 天</option>
                    <option value={-1}>-1 · 全部消息</option>
                  </select>
                </label>
              </div>
              <div className="btn-row">
                <button onClick={ctx.fetchMemberDetail}>成员详情</button>
                <button className="btn mini" onClick={ctx.muteMember}>禁言</button>
                <button onClick={ctx.unmuteMember}>解除禁言</button>
                <button onClick={ctx.batchMute}>批量禁言</button>
              </div>
              <label className="check">
                <input type="checkbox" data-k="addBlacklist" checked={!!d.addBlacklist} onChange={ctx.onInput} />
                踢出时同时拉黑（官方 add_blacklist）
              </label>
              <label className="check">
                <input type="checkbox" data-k="removeConfirm" checked={!!d.removeConfirm} onChange={ctx.onInput} />
                确认踢出该成员（不可撤销）
              </label>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.removeMember} disabled={!d.removeConfirm}>踢出成员</button>
              </div>
              {d.memberActionMsg && <div className="hint">{d.memberActionMsg}</div>}
              {d.memberDetailMsg && <div className="hint">详情读取失败：{d.memberDetailMsg}</div>}
              {d.memberDetail && (
                <table className="grid">
                  <tbody>
                    <tr><td>user_id</td><td>{d.memberDetail.userId || (d.memberDetail.user && d.memberDetail.user.id) || '—'}</td></tr>
                    <tr><td>用户名</td><td>{d.memberDetail.username || (d.memberDetail.user && d.memberDetail.user.username) || '—'}</td></tr>
                    <tr><td>频道昵称</td><td>{d.memberDetail.nick || '—'}</td></tr>
                    <tr><td>身份组</td><td>{(d.memberDetail.roles || []).join('、') || '—'}</td></tr>
                    <tr><td>加入时间</td><td>{String(d.memberDetail.joinedAt || d.memberDetail.joined_at || '').slice(0, 19).replace('T', ' ')}</td></tr>
                  </tbody>
                </table>
              )}
            </div>

            <div className="page-channel-official">
              <div className="page-channel-official-head">
                身份组
                <span className="page-channel-official-api">GET /guilds/{'{guild_id}'}/roles ｜ …/roles/{'{role_id}'}/members</span>
              </div>
              <div className="btn-row">
                <button className="btn mini" onClick={ctx.loadRoles}>读取身份组</button>
                <button onClick={ctx.loadRoleMembers}>查看该组成员</button>
              </div>
              {d.rolesMsg && <div className="hint">{d.rolesMsg}</div>}
              {d.roles.length > 0 && (
                <table className="grid">
                  <thead><tr><th>身份组</th><th>id</th><th>人数</th><th>操作</th></tr></thead>
                  <tbody>
                    {d.roles.map((r: any) => (
                      <tr key={r.id} className={d.roleTarget === r.id ? 'row-sel' : ''}>
                        <td>{r.name}</td>
                        <td><code>{r.id}</code></td>
                        <td>{String(r.number)}</td>
                        <td><button className="link" data-id={r.id} onClick={ctx.pickRole}>选中</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {d.roleMembersMsg && <div className="hint">{d.roleMembersMsg}</div>}
              {(d.roleMembers || []).map((m: any) => (
                <div className="list-item" key={m.userId}>
                  <b>{m.nick || m.username || '（无昵称）'}</b> <span className="meta">{m.userId}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ════════ 私信 ════════ */}
        {d.activeTab === 'dms' && (
          <div className="card">
            <BriefNote tone="info">
              <b>在频道私信里直接给机器人发消息，它会自动回（被动消息）。</b>
              网关已订阅 <code>DIRECT_MESSAGE_CREATE</code>，回执走官方
              <code> POST /dms/&lt;guild_id&gt;/messages </code>（带 msg_id，不进审核、不占主动配额）；
              日志里会留一行 <code>← DIRECT_MESSAGE_CREATE</code> 作为事件脚印。
              <br />
              官方限制：机器人必须与该用户有<b>共同频道</b>才能建立私信会话；私信主动消息每人每天 2 条、每个机器人每天累计 200 条；被动消息不限。
              私信 guild_id 来自「创建私信会话」返回，或私信事件里的 guild_id —— 手填错误 id 会直接报官方错误码。
            </BriefNote>
            <div className="ch-form">
              <label className="ch-row"><span>接收者 user_id</span><input data-k="dmsRecipientId" value={d.dmsRecipientId} onChange={ctx.onInput} placeholder="recipient_id" /></label>
              <label className="ch-row"><span>源频道 guild_id</span><input data-k="dmsSourceGuildId" value={d.dmsSourceGuildId} onChange={ctx.onInput} placeholder="留空用当前频道" /></label>
            </div>
            <div className="btn-row">
              <button className="btn mini" onClick={ctx.createDms} disabled={d.dmsBusy}>{d.dmsBusy ? '创建中…' : '创建私信会话'}</button>
              {!!d.selectedGuildId && <button className="link" onClick={() => ctx.setData({ dmsSourceGuildId: d.selectedGuildId })}>用当前频道</button>}
            </div>
            {d.dmsCreateMsg && <div className="hint">{d.dmsCreateMsg}</div>}
            <div className="ch-form">
              <label className="ch-row"><span>私信 guild_id</span><input data-k="dmsGuildId" value={d.dmsGuildId} onChange={ctx.onInput} placeholder="创建会话后自动填入" /></label>
              <label className="ch-row"><span>私信 channel_id</span><input data-k="dmsChannelId" value={d.dmsChannelId} onChange={ctx.onInput} placeholder="官方返回，仅展示" /></label>
            </div>
            <textarea placeholder="私信内容" value={d.dmsContent} onChange={(e: any) => ctx.setData({ dmsContent: e.target.value })} />
            <div className="btn-row">
              <button className="btn" onClick={ctx.sendDms} disabled={d.dmsBusy}>发送私信</button>
            </div>
            {d.dmsSendMsg && (d.dmsSendMsg.indexOf('失败') === 0 ? <div className="err">{d.dmsSendMsg}</div> : <div className="ok">{d.dmsSendMsg}</div>)}
            <div className="ch-form">
              <label className="ch-row"><span>message_id</span><input data-k="dmsMessageId" value={d.dmsMessageId} onChange={ctx.onInput} placeholder="发送成功后自动填入" /></label>
            </div>
            <div className="btn-row">
              <button onClick={ctx.recallDms}>撤回私信</button>
            </div>
            {d.dmsRecallMsg && <div className="hint">{d.dmsRecallMsg}</div>}
          </div>
        )}

        {/* ════════ 订阅推送（原逻辑） ════════ */}
        {d.activeTab === 'push' && (
          <div className="card">
            <div className="hint">频道主动消息受限：每子频道每天 ≤20 条、每频道每天最多推 2 个子频道，且先进平台审核。</div>
            {d.loadingPush && <div>加载中…</div>}
            {d.pushHint && <div className="hint">{d.pushHint}</div>}
            {d.pushTasks.map((t: any) => (
              <div key={t.id} className="sub-card">
                <div className="sub-main">
                  <span className={'dot ' + (t.enabled ? 'on' : 'off')} />
                  <div>
                    <div className="sub-name">{t.name} · {t.timeText}</div>
                    <div className="sub-meta">{t.targetText}{t.lockReason ? ' · ' + t.lockReason : ''}</div>
                  </div>
                </div>
                <div className="sub-actions">
                  <button className="link" onClick={() => ctx.toggleTask(t.id)}>{t.enabled ? '停用' : '启用'}</button>
                  <button className="link" onClick={() => ctx.runTask(t.id)}>立即运行</button>
                  <button className={'link' + (t.inChan ? ' danger' : '')} onClick={() => ctx.toggleChanInTask(t.id, t.inChan)}>{t.inChan ? '移出本频道' : '加入本频道'}</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ════════ 帖子（原逻辑） ════════ */}
        {d.activeTab === 'forum' && (
          <div className="card">
            <div className="hint">帖子实时读取 QQ 官方频道（GET /channels/{'{channel_id}'}/threads，仅私域可用）；刷新即重新拉取官方列表。</div>
            <div className="btn-row">
              <button className="btn" onClick={ctx.toggleThreadForm}>{d.showThreadForm ? '收起' : '发新帖'}</button>
              <button onClick={() => ctx.loadThreads()}>刷新</button>
            </div>
            {d.showThreadForm && (
              <div className="subform">
                <input className="input" placeholder="帖子标题" value={d.threadForm.title} onChange={ctx.onThreadTitleInput} />
                <textarea placeholder="正文内容" value={d.threadForm.content} onChange={ctx.onThreadContentInput} />
                <button className="btn" onClick={ctx.submitThread}>发布</button>
              </div>
            )}
            {d.loadingThreads && <div>加载中…</div>}
            {d.threadHint && <div className="hint">{d.threadHint}</div>}
            {d.threads.map((t: any) => (
              <div key={t.threadId} className="list-item">
                <b>{t.title}</b> <span className="meta">· {t.nickname || t.authorId} · {String(t.dateTime || '').slice(0, 16)}</span>
                <div className="meta">{t.snippet}</div>
                <div className="btn-row">
                  <button className="link" onClick={() => ctx.openThread(t.threadId)}>查看</button>
                </div>
              </div>
            ))}
            {!d.threadIsFinish && d.threads.length > 0 && (
              <div className="hint">官方标记还有更多帖子（is_finish=0），该接口未提供分页参数。</div>
            )}
            {d.selectedThread && (
              <div className="sub-card">
                <div><div className="sub-name">{d.selectedThread.title}</div><div className="sub-meta">{d.selectedThread.content}</div></div>
                <button className="link" onClick={() => ctx.setData({ selectedThread: null })}>关闭</button>
              </div>
            )}
          </div>
        )}

        {/* ════════ 能力（官方文档口径） ════════ */}
        {d.activeTab === 'caps' && (
          <div className="card">
            <BriefNote tone="info">
              这张表逐条来自官方文档：<b>公域可用</b>的接口任何机器人都能调；<b>仅私域</b>的接口官方原文写「公域机器人暂不支持申请」，
              调用会被平台拒绝并返回 11253 一类错误码 —— 平台未向本应用开放的能力没有自助申请通道，因此这里不提供「申请」按钮。
            </BriefNote>
            {d.capsBusy && <div>加载中…</div>}
            {d.capsError && <div className="err">{d.capsError}</div>}
            {!d.caps && !d.capsBusy && !d.capsError && <div className="btn-row"><button className="btn mini" onClick={ctx.loadCaps}>读取能力矩阵</button></div>}
            {d.caps && (
              <div>
                {(d.caps.caps || []).map((g: any) => (
                  <div className="page-channel-official" key={g.group}>
                    <div className="page-channel-official-head">{g.group}</div>
                    <table className="grid">
                      <thead><tr><th>能力</th><th>接口</th><th>权限</th><th>限制 / 说明</th></tr></thead>
                      <tbody>
                        {(g.items || []).map((it: any, i: number) => {
                          const b = ctx.privBadge(it.privacy)
                          return (
                            <tr key={i}>
                              <td>{it.name}</td>
                              <td><code>{it.method} {it.path}</code></td>
                              <td><span className={b.cls}>{b.text}</span></td>
                              <td className="meta">{it.note || '—'}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}

                <div className="page-channel-official">
                  <div className="page-channel-official-head">主动消息硬限制</div>
                  <ul className="ch-list">
                    {(d.caps.limits || []).map((x: string, i: number) => <li key={i}>{x}</li>)}
                  </ul>
                </div>

                <div className="page-channel-official">
                  <div className="page-channel-official-head">
                    事件订阅（intents）
                    <span className="page-channel-official-api">当前网关订阅：{d.caps.intents || '—'}</span>
                  </div>
                  <table className="grid">
                    <thead><tr><th>事件</th><th>intents</th><th>权限</th><th>触发时机</th><th>可被动回复</th></tr></thead>
                    <tbody>
                      {(d.caps.events || []).map((e: any, i: number) => {
                        const b = ctx.privBadge(e.privacy)
                        return (
                          <tr key={i}>
                            <td><code>{e.name}</code></td>
                            <td className="meta">{e.intents}</td>
                            <td><span className={b.cls}>{b.text}</span></td>
                            <td className="meta">{e.when}</td>
                            <td>{e.resend ? '可' : '—'}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {!!d.caps.note && <div className="hint">{d.caps.note}</div>}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }
})
