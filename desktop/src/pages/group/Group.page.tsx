import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callWithLoading, callAuto } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { Ico } from '@/components/Icon'
import './group.css'

// 群管理页（2026-11-14 重构）：左侧分区导航 + 右侧单页完整展示，按功能划分子页面，避免繁琐冗余。
// 分区：群列表 / 群详情 / 成员管理 / 群设置 / 消息收发 / 进退记录 / 欢迎词。
// 铁律不变：
//   · 本地真值（群事件登记）与官方真值（v2 接口）严格分流，官方失败一律 fail-closed 如实标注；
//   · 群列表官方无「机器人所在群」接口，由事件登记；群成员 / 黑名单 / 加群策略等属内邀能力（11253），
//     平台未开放时如实显示，绝不假成功。

// 官方接口错误 → 人话短提示（纯函数，守卫可真跑）。
// 截图痛点：把 `QQ API /v2/groups/test_group/members → 请求Query参数group_id无效` 这类
// 原始长错误整串刷在卡片上；这里收敛成一句人话，完整原因由调用方放 title，绝不编造成功。
export function briefGroupApiError(raw: any): string {
  const s = String((raw && raw.message) || raw || '')
  if (!s) return '官方接口未返回数据（fail-closed）'
  if (/11253|未向本应用开放|无接口访问权限/.test(s)) return '官方能力未对本应用开放（11253），需平台开通白名单'
  if (/非群成员|不在(该|本|此)群/.test(s)) return '机器人已不在该群，群已从列表隐藏'
  if (/40103011/.test(s)) return '机器人未开「移除成员」权限（40103011），需到开放平台 WEB 端开启'
  if (/40103012/.test(s)) return '群主未开「移除成员」权限（40103012），需群主在群设置开启'
  if (/610009|无此接口/.test(s)) return '官方无此接口（610009），请核对路径'
  if (/HTTP\s?4\d\d|HTTP\s?5\d\d/.test(s)) return '官方接口返回错误（HTTP 非 2xx），已如实停止'
  if (/参数|无效|invalid|Query/i.test(s)) return '群 OpenID 无效或为测试群，官方接口拒绝（请使用真实群）'
  if (/没有.*凭据|未配置|MOCK|没有真实 QQ/.test(s)) return '当前无真实 QQ 凭据，未执行（fail-closed）'
  return s.length > 60 ? s.slice(0, 60) + '…' : s
}

// 从 group/official_info 的 fields 视图里取官方文档真值。
// 官方响应字段逐字对齐 GET /v2/groups/{group_openid}/info：
//   group_name → 群名，group_member_num → 群人数。
// available=false / 字段缺失一律不回填，绝不拿占位名或事件人数冒充官方真值。
export function officialProfileFromView(view: any) {
  const data = view && view.data
  const fields = data && Array.isArray(data.fields) ? data.fields : []
  const field = (key: string) => fields.find((x: any) => x && x.key === key && x.state === 'available')
  const nameField = field('group_name')
  const countField = field('group_member_num')
  const hasName = !!nameField && nameField.value !== null && nameField.value !== undefined && String(nameField.value).trim() !== ''
  const countNum = countField ? Number(countField.value) : NaN
  const hasCount = !!countField && countField.value !== null && countField.value !== undefined && Number.isFinite(countNum)
  return {
    ok: !!(view && view.ok && data && data.state === 'available' && (hasName || hasCount)),
    name: hasName ? String(nameField.value).trim() : '',
    count: hasCount ? countNum : 0,
    hasName,
    hasCount,
    reason: data ? String(data.reason || '') : ''
  }
}

// 与小程序 group.js 的 8 个筛选按钮一一对应
const EVENT_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'ADD', label: '成员加' },
  { key: 'REMOVE', label: '成员退' },
  { key: 'BOT_ADD', label: '机器入' },
  { key: 'BOT_DEL', label: '机器退' },
  { key: 'MSG_ON', label: '消息开' },
  { key: 'MSG_OFF', label: '消息关' },
  { key: 'MSG_SEND', label: '发言' }
]

// 左侧分区导航（顺序即展示顺序）。state 只用于有「平台未开放 / 需凭据」提示的入口。
const SECTIONS = [
  { key: 'list', label: '群列表', icon: 'list' },
  { key: 'info', label: '群详情', icon: 'infoCircle' },
  { key: 'members', label: '成员管理', icon: 'group' },
  { key: 'settings', label: '群设置', icon: 'shield' },
  { key: 'messages', label: '消息收发', icon: 'send' },
  { key: 'events', label: '进退记录', icon: 'logs' },
  { key: 'welcome', label: '欢迎词', icon: 'chat' }
]

export const GroupPage = Page({
  name: 'group',
  data: {
    activeSection: 'list',
    groups: [],
    groupPickerList: [] as any[],
    selectedGroupId: '',
    listGroupName: '',
    groupInfo: null as any,
    botState: null as any,
    loadingInfo: false,
    detailError: '',
    selectedGroupName: '',
    editGroupId: '',
    editName: '',
    editMemberCount: '',
    // 群头像：官方 OpenAPI 不返回群头像，只能按「群号」拼公共 CDN（或贴图片地址）
    editGroupNumber: '',
    editGroupNumber0: '',   // 打开编辑时的原始群号：用于判断「有没有改过」，没改就不动库
    editGroupAvatar: '',
    // ── 手动添加群（QQ 官方无群列表接口，按群 OpenID 直接登记）──
    showAddForm: false,
    addGroupOpenid: '',
    addGroupName: '',
    addSaving: false,
    profileSaving: false,
    profileAutoLoading: false,
    profileAutoHint: '',
    profileOfficialApplied: false,
    muteSetting: null as any,
    loadingMute: false,
    muteUnavailableFull: '',
    globalMuteMode: 'none',
    showMuteForm: false,
    muteForm: { groupId: '', memberId: '', duration: '0', op: 'add', _groupName: '' },
    muteDurationLabel: '0(解除)',
    muteDurationOptions: [
      { label: '0(解除)', value: '0' }, { label: '60(1分钟)', value: '60' },
      { label: '300(5分钟)', value: '300' }, { label: '1800(30分钟)', value: '1800' },
      { label: '3600(1小时)', value: '3600' }, { label: '86400(1天)', value: '86400' }
    ],
    // 全员禁言时长：官方 members[] 单成员上限 30 天；默认 1 小时
    globalMuteSeconds: '3600',
    globalMuteOptions: [
      { label: '300(5分钟·最短)', value: '300' }, { label: '900(15分钟)', value: '900' },
      { label: '1800(30分钟)', value: '1800' }, { label: '3600(1小时)', value: '3600' },
      { label: '86400(1天)', value: '86400' }, { label: '2592000(30天)', value: '2592000' }
    ],
    welcomes: [] as any[],
    loadingWelcomes: false,
    welcomeForm: { groupId: '', welcomeText: '', enabled: true },
    welcomeSaving: false,
    // 入群审批
    joinRequests: [] as any[],
    loadingJoin: false,
    joinUnavailable: '',
    joinCursor: '',            // 官方 GET /join_request_list 分页游标（limit 默认 20 / 最大 50）
    pendingJoinCount: 0,        // 选中群的待审批数（角标）；-1 表示接口不可用，不显示角标
    muteUnavailable: '',
    // 发消息
    sendMsgForm: { groupId: '', content: '', msgType: 0, msgId: '', _groupName: '' },
    sendMsgResult: null as any,
    sendMsgBusy: false,
    // 群列表诊断
    groupDiag: null as any,
    syncing: false,
    eventFilter: 'all',
    events: [] as any[],
    loadingEvents: false,
    eventsRawTotal: 0,
    eventsFilteredTotal: 0,
    eventsHint: '',
    eventsBotId: '',
    eventsShowAll: false,
    showMemberMgr: false,
    // 官方真值（按官方 OpenAPI 文档真实获取，11353/无凭据 fail-closed）
    officialOpenid: '',
    officialInfo: null as any,
    officialLoading: false,
    officialError: '',
    officialList: null as any,
    officialListLoading: false,
    officialListHint: '',
    officialBotState: null as any,
    officialBotLoading: false,
    officialBotError: '',
    // ── 成员管理（官方 /members、/member_blacklist，内邀能力 11253）──
    memberList: [] as any[],
    loadingMembers: false,
    memberUnavailable: '',
    memberUnavailableFull: '',
    memberCursor: '',
    memberDetail: null as any,
    memberDetailLoading: false,
    memberDetailOpenid: '',
    blacklist: [] as any[],
    loadingBlacklist: false,
    blacklistUnavailable: '',
    blacklistUnavailableFull: '',
    blacklistCursor: '',
    batchRemoveForm: { groupId: '', memberOpenids: '', addToBlacklist: false },
    batchRemoveResult: null as any,
    blacklistOpForm: { groupId: '', memberOpenids: '', op: 'add' },
    // ── 加群审批策略（官方 /join_approval_strategy，内邀能力 11253）──
    joinStrategies: [] as any[],
    loadingStrategies: false,
    strategyUnavailable: '',
    strategyCursor: '',
    strategyForm: { groupOpenids: '', groupIds: '', isEnable: 'on', expireAt: '', remark: '' },
    strategySaving: false,
    strategyWhitelistForm: { strategyId: '', op: 'add', whitelistUsers: '' },
    // ── 撤回 ──
    recallForm: { groupId: '', messageId: '' },
    recallResult: null as any
  },

  onLoad() {
    this.loadGroups()
    this.loadWelcomes()
    this.loadGroupDiag()
  },

  async loadGroupDiag() {
    const res = await call('group/diagnose', {}).catch(() => null)
    this.setData({ groupDiag: (res && res.data) || null })
  },

  async syncGroups() {
    if (this.data.syncing) return
    this.setData({ syncing: true })
    try {
      const res = await callAuto('group/sync', {}, '从历史事件回填群列表...')
      if (res && res.ok) {
        const n = (res.data && res.data.added) || 0
        wx.showToast({ title: n ? ('已登记 ' + n + ' 个群') : '暂无新的群事件', icon: 'none' })
      }
    } finally {
      await this.loadGroups()
      await this.loadGroupDiag()
      this.setData({ syncing: false })
    }
  },

  onSection(e: any) {
    const key = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || '')
    if (!key) return
    this.setData({ activeSection: key })
    if (key === 'list') { this.loadGroups(); this.loadWelcomes(); this.loadGroupDiag() }
    else if (key === 'info') this.ensureGroupDetail()
    else if (key === 'events') this.loadEvents()
    else if (key === 'members') { this.loadMembers(); this.loadBlacklist() }
    else if (key === 'settings') { this.refreshMute(); this.loadJoinRequests() }
    else if (key === 'messages') this.loadJoinRequests()
    else if (key === 'welcome') this.loadWelcomes()
  },

  async ensureGroupDetail() {
    if (!this.data.selectedGroupId) {
      let groups = this.data.groups || []
      if (!groups.length) {
        await this.loadGroups()
        groups = this.data.groups || []
      }
      const first = groups[0]
      if (first) {
        const gid = String(first.groupOpenid || first.groupId || '')
        this.applySelectedGroup(gid, String(first.name || ''))
      }
    }
    if (!this.data.selectedGroupId) return
    await this.refreshGroupDetail()
  },

  applySelectedGroup(gid: string, name: string) {
    if (!gid) return
    this.setData({
      selectedGroupId: gid,
      selectedGroupName: name,
      ['muteForm.groupId']: gid,
      ['welcomeForm.groupId']: gid,
      ['sendMsgForm.groupId']: gid,
      ['sendMsgForm._groupName']: name,
      ['batchRemoveForm.groupId']: gid,
      ['blacklistOpForm.groupId']: gid,
      detailError: ''
    })
  },

  copyGroupOpenid(gid: string) {
    if (!gid) return
    wx.setClipboardData({ data: String(gid), success: () => wx.showToast({ title: '已复制群 OpenID', icon: 'success' }) })
  },

  async loadEvents() {
    if (this.data.loadingEvents) return
    this.setData({ loadingEvents: true })
    try {
      const fetchEvents = (showAll: boolean) => call('group/events', { size: 100, filter: this.data.eventFilter, showAll: showAll ? 1 : 0 })
      let showAll = !!this.data.eventsShowAll
      let res = await fetchEvents(showAll)
      let d = (res && res.data) || {}
      if (!showAll && Number(d._rawTotal) > 0 && (d.list || []).length === 0) {
        showAll = true
        res = await fetchEvents(true)
        d = (res && res.data) || {}
      }
      this.setData({
        events: d.list || [],
        eventsRawTotal: Number(d._rawTotal) || 0,
        eventsFilteredTotal: Number(d._filteredTotal) || 0,
        eventsBotId: String(d._botAppId || ''),
        eventsShowAll: showAll,
        eventsHint: d._hint || ((res && !res.ok) ? (res.message || '读取事件失败') : '')
      })
    } finally { this.setData({ loadingEvents: false }) }
  },

  setEventFilter(ft: string) { this.setData({ eventFilter: ft }, () => this.loadEvents()) },
  refreshEvents() { this.loadEvents() },
  toggleShowAllEvents() { this.setData({ eventsShowAll: !this.data.eventsShowAll }, () => this.loadEvents()) },
  toggleMemberMgr() { this.setData({ showMemberMgr: !this.data.showMemberMgr }) },
  diagEvents() { this.loadGroupDiag() },
  copyMsgId(id: string) {
    if (!id) return
    wx.setClipboardData({ data: String(id), success: () => wx.showToast({ title: '已复制 msg_id', icon: 'success' }) })
  },
  // 官方 11-16 事件头像偶发过期/403：坏图直接隐藏，不影响事件文字
  onEventAvatarError(e: any) {
    const el = e && (e.currentTarget || e.target)
    if (el && el.style) el.style.display = 'none'
  },

  async loadGroups() {
    const res = await callWithLoading('group/list', {}, '加载群列表...')
    let groups = (res && res.data) || []
    groups = groups.filter((g: any) => g.alive !== false)
    let officialList: any = null
    let officialListHint = ''
    this.setData({ officialListLoading: true })
    try {
      const ores = await call('group/official_list', {})
      if (ores && ores.ok) { officialList = ores.data || null; officialListHint = (ores.data && ores.data.note) || '' }
      else officialListHint = (ores && ores.message) || '官方群资料批量获取失败，群列表保持本地事件真值'
    } catch (e: any) {
      officialListHint = '官方群资料批量获取失败：' + ((e && e.message) || '网络错误')
    } finally { this.setData({ officialListLoading: false }) }
    const byId: any = {}
    for (const row of ((officialList && officialList.list) || [])) {
      if (row && row.groupOpenid) byId[String(row.groupOpenid)] = row
    }
    groups = groups.map((g: any) => {
      const gid = String(g.groupOpenid || g.groupId || '')
      const o = byId[gid]
      const raw = o && o.state === 'available' ? (o.official || null) : null
      return {
        ...g,
        officialState: o ? o.state : 'unavailable',
        officialReason: o ? (o.reason || '') : '',
        officialName: raw ? String(raw.group_name || '') : '',
        officialMemberCount: raw ? (Number(raw.group_member_num) || 0) : 0,
        officialTags: raw && Array.isArray(raw.group_tags) ? raw.group_tags : [],
        // 官方核验判定「机器人已不在该群」（资源不存在/群已注销/非群成员）：本轮即从列表剔除，
        // 后端已同步回写 alive=false；不等下次打开才生效。
        botLeft: !!(o && o.botLeft)
      }
    })
    // 机器人已不在的群自动从列表移除（后端 fail-closed 才标记，11253 等权限问题不会误伤）
    const leftNow = groups.filter((g: any) => g.botLeft).length
    if (leftNow > 0) groups = groups.filter((g: any) => !g.botLeft)
    const pickerList = groups.map((g: any) => ({
      name: (g.name || '未命名群') + ' · ' + (g.memberLabel || '平台未提供'),
      id: g.groupOpenid || g.groupId
    }))
    this.setData({ groups, groupPickerList: pickerList, officialList, officialListHint })
    // 待审批角标：只对当前选中群拉一次（官方 30 QPM，避免逐群 N+1）；失败则 -1 不显示
    const sel = (groups as any[]).find((g: any) => g.groupOpenid === this.data.selectedGroupId || g.groupId === this.data.selectedGroupId)
    if (sel) this.loadPendingJoinCount(String(sel.groupOpenid || sel.groupId))
    else this.setData({ pendingJoinCount: -1 })
  },

  async loadPendingJoinCount(gid: string) {
    if (!gid) return this.setData({ pendingJoinCount: -1 })
    try {
      const res = await call('group/join_requests', { groupOpenid: gid })
      // fail-closed：官方 11253 / 无凭据 / 失败一律不显示角标（-1），绝不编造 0 让用户误以为无申请
      this.setData({ pendingJoinCount: (res && res.ok && res.data) ? (Number(res.data.count) >= 0 ? Number(res.data.count) : -1) : -1 })
    } catch (e) { this.setData({ pendingJoinCount: -1 }) }
  },

  selectGroupForDetail(id: string) {
    if (!id) return
    const g = (this.data.groups || []).find((x: any) => x.groupId === id || x.groupOpenid === id)
    const gid = String((g && (g.groupOpenid || g.groupId)) || id)
    const listName = g ? (g.name || '') : ''
    this.applySelectedGroup(gid, listName)
    this.setData({
      listGroupName: listName, groupInfo: null, botState: null,
      officialBotState: null, officialBotError: '',
      activeSection: 'info',
      editGroupId: gid,
      editName: g && g.nameSource !== 'placeholder' ? String(g.name || '') : '',
      editMemberCount: (g && g.memberCountSource === 'manual' && Number(g.memberCount) > 0) ? String(g.memberCount) : '',
      editGroupNumber: String((g && g.groupNumber) || ''),
      editGroupNumber0: String((g && g.groupNumber) || ''),
      editGroupAvatar: String((g && g.avatar) || '')
    }, () => this.refreshGroupDetail())
  },

  onGroupRow(e: any) {
    const id = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (!id) return
    const g = (this.data.groups || []).find((x: any) => x.groupId === id || x.groupOpenid === id)
    const gid = String((g && (g.groupOpenid || g.groupId)) || id)
    this.applySelectedGroup(gid, String((g && g.name) || ''))
    // 切换选中群后刷新该群待审批角标（30 QPM：一次一群，不批量）
    this.loadPendingJoinCount(gid)
  },

  async beginEdit(g: any) {
    if (!g) return
    const gid = String(g.groupOpenid || g.groupId || '')
    // 先用列表已补齐的官方真值即时填一次，避免用户等接口返回才看到内容。
    const cachedName = String(g.officialName || '')
    const cachedCount = Number(g.officialMemberCount) || 0
    const fallbackName = g.nameSource === 'placeholder' ? '' : String(g.name || '')
    const fallbackCount = (g.memberCountSource === 'manual' && Number(g.memberCount) > 0) ? String(g.memberCount) : ''
    this.setData({
      editGroupId: gid,
      editName: cachedName || fallbackName,
      editMemberCount: cachedCount > 0 ? String(cachedCount) : fallbackCount,
      // 群头像：官方接口不返回，只有本地记过「群号」才有真图；回填原始值用于判断有没有改过
      editGroupNumber: String(g.groupNumber || ''),
      editGroupNumber0: String(g.groupNumber || ''),
      editGroupAvatar: String(g.avatar || ''),
      profileAutoHint: (cachedName || cachedCount > 0) ? '已用群列表已获取的官方资料填入，正在按官方文档获取并保存…' : '正在按官方文档获取群名和人数并保存…',
      profileAutoLoading: !!gid,
      profileOfficialApplied: false
    })
    if (!gid) return
    try {
      // 一次调用完成「官方获取 + 平台槽位落库」，避免只填表不保存，也避免重复打官方接口。
      const res = await call('group/official_apply', { groupOpenid: gid })
      const info = officialProfileFromView(res)
      // 用户在等待期间切换了群：丢弃这次旧响应，绝不覆盖新表单。
      if (this.data.editGroupId !== gid) return
      const applied = !!(res && res.ok && info.ok && res.data && res.data.applied)
      if (applied) {
        this.setData({
          editName: info.hasName ? info.name : this.data.editName,
          editMemberCount: info.hasCount ? String(info.count) : this.data.editMemberCount,
          profileOfficialApplied: true,
          profileAutoHint: '已按官方文档获取并保存群名和人数：'
            + (info.hasName ? info.name : '')
            + (info.hasCount ? ' · ' + info.count + ' 人' : '')
            + '（来源：平台群资料，不是手动填写）'
        })
        await this.loadGroups()
      } else {
        const reason = info.reason || (res && res.message) || '官方接口未返回真值'
        this.setData({ profileOfficialApplied: false, profileAutoHint: '官方未返回群名/人数，未保存；保留当前值：' + briefGroupApiError(reason) })
      }
    } catch (e: any) {
      if (this.data.editGroupId !== gid) return
      this.setData({ profileOfficialApplied: false, profileAutoHint: '官方资料获取/保存失败，未改动群资料：' + briefGroupApiError((e && e.message) || e) })
    } finally {
      if (this.data.editGroupId === gid) this.setData({ profileAutoLoading: false })
    }
  },
  onEditNameInput(e: any) { this.setData({ editName: e.target.value, profileOfficialApplied: false }) },
  onEditGroupNumberInput(e: any) { this.setData({ editGroupNumber: e.target.value }) },
  onEditCountInput(e: any) { this.setData({ editMemberCount: e.target.value, profileOfficialApplied: false }) },
  cancelEdit() { this.setData({ editGroupId: '', editName: '', editMemberCount: '', editGroupNumber: '', editGroupNumber0: '', editGroupAvatar: '', profileAutoHint: '', profileAutoLoading: false, profileOfficialApplied: false }) },
  // ── 手动添加群：QQ 官方无群列表接口，按群 OpenID 直接登记 ──
  openAddForm() { this.setData({ showAddForm: true, addGroupOpenid: '', addGroupName: '' }) },
  closeAddForm() { this.setData({ showAddForm: false, addGroupOpenid: '', addGroupName: '' }) },
  onAddOpenidInput(e: any) { this.setData({ addGroupOpenid: e.target.value }) },
  onAddNameInput(e: any) { this.setData({ addGroupName: e.target.value }) },
  async addGroup() {
    const gid = (this.data.addGroupOpenid || '').trim()
    if (!gid) return wx.showToast({ title: '请填写群 OpenID', icon: 'none' })
    if (this.data.addSaving) return
    this.setData({ addSaving: true })
    try {
      const res = await callAuto('group/add', { groupOpenid: gid, name: (this.data.addGroupName || '').trim() }, '添加群...')
      if (res && res.ok) {
        wx.showToast({ title: '已添加群', icon: 'success' })
        this.setData({ showAddForm: false, addGroupOpenid: '', addGroupName: '' })
        await this.loadGroups()
        await this.loadGroupDiag()
      } else {
        wx.showToast({ title: (res && res.message) || '添加失败', icon: 'none' })
      }
    } finally { this.setData({ addSaving: false }) }
  },
  // ── 隐藏群：机器人已不在该群时手动从列表移除（可逆，收到事件会自动恢复）──
  async hideGroup(g: any) {
    const gid = String((g && (g.groupOpenid || g.groupId)) || '')
    if (!gid) return
    const name = (g && g.name) || gid.slice(-6)
    const confirm = await wx.showModal({ title: '隐藏群', content: '将「' + name + '」从群列表隐藏（不删数据；收到该群事件会自动恢复显示）。确定隐藏？' })
    if (!confirm) return
    try {
      const res = await callAuto('group/hide', { groupOpenid: gid }, '隐藏中...')
      if (res && res.ok) {
        wx.showToast({ title: '已隐藏该群', icon: 'success' })
        await this.loadGroups()
      } else {
        wx.showToast({ title: (res && res.message) || '隐藏失败', icon: 'none' })
      }
    } catch (e: any) {
      wx.showToast({ title: '隐藏失败：' + ((e && e.message) || '网络错误'), icon: 'none' })
    }
  },
  async saveGroupProfile() {
    const gid = this.data.editGroupId
    if (!gid) return wx.showToast({ title: '请先选择一个群', icon: 'none' })
    if (this.data.profileSaving) return
    this.setData({ profileSaving: true })
    try {
      // 值仍来自官方自动回填：再按官方重新获取并保存，绝不降级成手动槽位。
      // 用户一旦改动任一输入框，profileOfficialApplied 会被清掉，才走手动保存。
      const res = this.data.profileOfficialApplied
        ? await callAuto('group/official_apply', { groupOpenid: gid }, '重新同步官方群资料...')
        : await callAuto('group/profile_set', { groupOpenid: gid, name: this.data.editName, memberCount: this.data.editMemberCount }, '保存群资料...')
      if (res && res.ok) {
        // 群头像单独一步：官方 OpenAPI 不返回群头像，只有填了「群号」才能按公共 CDN 取到真图。
        // 群号没变就不动它；清空 = 显式回到首字占位（不猜、不留旧图）。
        let avatarNote = ''
        const num = String(this.data.editGroupNumber || '').replace(/[^0-9]/g, '')
        const cur = String(this.data.editGroupNumber0 || '')
        if (num !== cur) {
          const ar = num
            ? await callAuto('group/avatar_set', { groupOpenid: gid, groupNumber: num }, '保存群头像...')
            : await callAuto('group/avatar_set', { groupOpenid: gid, clear: true }, '清除群头像...')
          if (!ar || !ar.ok) wx.showToast({ title: '群资料已保存，群头像未生效：' + ((ar && ar.message) || '未知错误'), icon: 'none' })
          else avatarNote = num ? ' · 群头像已更新' : ' · 群头像已清除'
        }
        wx.showToast({ title: (this.data.profileOfficialApplied ? '已重新同步官方群资料' : '群资料已保存') + avatarNote, icon: 'success' })
        this.setData({ editGroupId: '', editName: '', editMemberCount: '', editGroupNumber: '', editGroupAvatar: '', profileAutoHint: '', profileAutoLoading: false, profileOfficialApplied: false })
        await this.loadGroups()
        if (this.data.selectedGroupId === gid) await this.refreshGroupDetail()
      }
    } finally { this.setData({ profileSaving: false }) }
  },

  async refreshGroupDetail() {
    const gid = this.data.selectedGroupId
    if (!gid) return
    this.setData({ loadingInfo: true, detailError: '' })
    try {
      const [infoRes, stateRes, offStateRes] = await Promise.allSettled([
        call('group/info', { groupOpenid: gid }),
        call('group/bot_state', { groupOpenid: gid }),
        call('group/official_bot_state', { groupOpenid: gid })
      ])
      const errors: string[] = []
      if (infoRes.status === 'fulfilled' && infoRes.value.ok) this.setData({ groupInfo: infoRes.value.data || null })
      else { errors.push('群资料：' + ((infoRes.status === 'fulfilled' && infoRes.value.message) || '读取失败')); this.setData({ groupInfo: null }) }
      if (stateRes.status === 'fulfilled' && stateRes.value.ok) this.setData({ botState: stateRes.value.data || null })
      else { errors.push('机器人状态：' + ((stateRes.status === 'fulfilled' && stateRes.value.message) || '读取失败')); this.setData({ botState: null }) }
      if (offStateRes.status === 'fulfilled' && offStateRes.value.ok) this.setData({ officialBotState: offStateRes.value.data || null, officialBotError: '' })
      else this.setData({ officialBotState: null, officialBotError: '官方群内状态未取到：' + ((offStateRes.status === 'fulfilled' && offStateRes.value.message) || '调用失败') })
      if (errors.length) this.setData({ detailError: errors.join('；') })
    } catch (e: any) {
      this.setData({ detailError: (e && e.message) || '群详情读取异常' })
    } finally { this.setData({ loadingInfo: false }) }
  },

  onOfficialOpenidInput(e: any) { this.setData({ officialOpenid: String((e && e.target && e.target.value) || '') }) },
  useSelectedGroupOpenid() { this.setData({ officialOpenid: this.data.selectedGroupId || '', officialError: '' }) },
  async fetchOfficialGroupInfo() {
    const gid = String(this.data.officialOpenid || this.data.selectedGroupId || '').trim()
    if (!gid) { this.setData({ officialError: '请填写群 OpenID，或先在「群列表」选中一个群', officialInfo: null }); return }
    this.setData({ officialLoading: true, officialError: '' })
    try {
      const res = await call('group/official_info', { groupOpenid: gid })
      if (res && res.ok && res.data) this.setData({ officialInfo: res.data })
      else this.setData({ officialInfo: null, officialError: (res && res.message) || '官方接口调用失败' })
    } catch (e: any) { this.setData({ officialInfo: null, officialError: (e && e.message) || '官方接口调用异常' }) }
    finally { this.setData({ officialLoading: false }) }
  },
  async fetchOfficialBotState() {
    const gid = String(this.data.selectedGroupId || this.data.officialOpenid || '').trim()
    if (!gid) { this.setData({ officialBotState: null, officialBotError: '请先在「群列表」选中一个群' }); return }
    this.setData({ officialBotLoading: true, officialBotError: '' })
    try {
      const res = await call('group/official_bot_state', { groupOpenid: gid })
      if (res && res.ok && res.data) this.setData({ officialBotState: res.data })
      else this.setData({ officialBotState: null, officialBotError: (res && res.message) || '官方接口调用失败' })
    } catch (e: any) { this.setData({ officialBotState: null, officialBotError: (e && e.message) || '官方接口调用异常' }) }
    finally { this.setData({ officialBotLoading: false }) }
  },

  async refreshMute() {
    const gid = this.data.muteForm.groupId || this.data.selectedGroupId
    if (!gid) return
    this.setData({ loadingMute: true, muteSetting: null })
    try {
      const res = await call('group/mute_get', { groupOpenid: gid })
      if (res && res.ok && res.data) this.setData({ muteSetting: res.data, globalMuteMode: res.data.mode || 'none', muteUnavailable: '', muteUnavailableFull: '' })
      else { const full = (res && res.message) || '查询失败'; this.setData({ muteSetting: null, muteUnavailable: briefGroupApiError(full), muteUnavailableFull: full }) }
    } catch (e: any) { const full = (e && e.message) || '查询失败'; this.setData({ muteSetting: null, muteUnavailable: briefGroupApiError(full), muteUnavailableFull: full }) }
    finally { this.setData({ loadingMute: false }) }
  },
  async setGlobalMute(mode: string) {
    const gid = this.data.muteForm.groupId || this.data.selectedGroupId
    if (!gid) return wx.showToast({ title: '请先选择群', icon: 'none' })
    const payload: any = { groupOpenid: gid, mode }
    if (mode === 'always') {
      const secs = parseInt(this.data.globalMuteSeconds) || 0
      if (secs < 300 || secs > 30 * 24 * 3600) return wx.showToast({ title: '官方禁言时长须在 5 分钟～30 天之间', icon: 'none' })
      payload.duration = secs
    }
    const res = await callWithLoading('group/mute_global', payload, mode === 'none' ? '解除中...' : '批量禁言中...')
    if (res.ok) {
      const affected = Number((res.data && res.data.affected) || 0)
      const tip = mode === 'none'
        ? ('已解除 ' + affected + ' 名成员禁言')
        : ('已禁言 ' + affected + ' 名普通成员（回读确认）')
      wx.showToast({ title: tip, icon: 'success', duration: 2500 })
      this.refreshMute()
    } else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 4000 })
  },
  onGlobalMuteSecondsPick(e: any) { this.setData({ globalMuteSeconds: e.target.value }) },
  toggleMuteForm() { this.setData({ showMuteForm: !this.data.showMuteForm }) },
  onMuteGroupPick(e: any) {
    const idx = Number(e.target.value)
    const pick = this.data.groupPickerList[idx]
    if (pick) this.setData({ ['muteForm.groupId']: pick.id, ['muteForm._groupName']: pick.name || pick.id }, () => this.refreshMute())
  },
  onMuteMemberInput(e: any) { this.setData({ ['muteForm.memberId']: e.target.value }) },
  onMuteOpPick(e: any) { this.setData({ ['muteForm.op']: e.target.value }) },
  onMuteDurationPick(e: any) {
    const idx = Number(e.target.value)
    const opt = this.data.muteDurationOptions[idx]
    if (opt) this.setData({ ['muteForm.duration']: opt.value, muteDurationLabel: opt.label })
  },
  async doMute() {
    const f = this.data.muteForm
    if (!f.groupId) return wx.showToast({ title: '请选择群', icon: 'none' })
    if (!f.memberId) return wx.showToast({ title: '请填写成员 OpenID', icon: 'none' })
    const secs = parseInt(f.duration) || 0
    if (secs > 30 * 24 * 3600) return wx.showToast({ title: '官方禁言最长 30 天', icon: 'none' })
    const res = await callAuto('group/mute', { groupOpenid: f.groupId, memberOpenid: f.memberId, op: f.op, duration: secs }, '发送禁言指令...')
    if (res.ok) { this.setData({ showMuteForm: false }); wx.showToast({ title: '已下发禁言指令', icon: 'success' }); this.refreshMute() }
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },

  async loadWelcomes() {
    this.setData({ loadingWelcomes: true })
    try {
      const res = await call('group/welcome_list', {})
      const raw = (res && res.data) || {}
      const list = Array.isArray(raw) ? raw : (raw.list || [])
      const groupMap: any = {}
      for (const g of (this.data.groupPickerList || [])) groupMap[g.id || ''] = g.name || g.id || ''
      const mapped = list.map((it: any) => ({ ...it, _groupName: groupMap[it.groupOpenid || it.groupId || ''] || '群 · ' + String(it.groupOpenid || it.groupId || '').slice(-6) }))
      this.setData({ welcomes: mapped })
    } finally { this.setData({ loadingWelcomes: false }) }
  },
  onWelcomeGroupPick(e: any) {
    const idx = Number(e.target.value)
    const pick = this.data.groupPickerList[idx]
    if (pick) this.setData({ ['welcomeForm.groupId']: pick.id })
  },
  onWelcomeTextInput(e: any) { this.setData({ ['welcomeForm.welcomeText']: e.target.value }) },
  editWelcome(w: any) {
    if (!w) return
    this.setData({ welcomeForm: { groupId: String(w.groupOpenid || w.groupId || ''), welcomeText: String(w.welcomeText || ''), enabled: w.enabled !== false } })
  },
  async saveWelcome() {
    const f = this.data.welcomeForm
    if (!f.groupId) return wx.showToast({ title: '请选择群', icon: 'none' })
    if (!String(f.welcomeText || '').trim()) return wx.showToast({ title: '请填写欢迎词', icon: 'none' })
    if (this.data.welcomeSaving) return
    this.setData({ welcomeSaving: true })
    try {
      const res = await callAuto('group/welcome_save', { groupOpenid: f.groupId, welcomeText: String(f.welcomeText).trim(), enabled: f.enabled }, '保存欢迎词...')
      if (res && res.ok) {
        wx.showToast({ title: '欢迎词已保存', icon: 'success' })
        this.setData({ welcomeForm: { groupId: '', welcomeText: '', enabled: true } })
        await this.loadWelcomes()
      }
    } finally { this.setData({ welcomeSaving: false }) }
  },
  async deleteWelcome(gid: string) {
    if (!gid) return
    const res = await callAuto('group/welcome_delete', { groupOpenid: gid }, '删除欢迎词...')
    if (res && res.ok) await this.loadWelcomes()
  },

  async loadJoinRequests() {
    const gid = this.data.selectedGroupId
    if (!gid) return wx.showToast({ title: '请先在「群列表」选择一个群', icon: 'none' })
    this.setData({ loadingJoin: true })
    try {
      // 官方支持 cursor/limit：只拉第一页，后续由「加载更多」续拉，绝不把 20 条当成全部。
      const res = await call('group/join_requests', { groupOpenid: gid, cursor: '', limit: 20 })
      if (res && res.ok) this.setData({ joinRequests: (res.data && res.data.list) || [], joinCursor: (res.data && res.data.next_cursor) || '', joinUnavailable: '' })
      else this.setData({ joinRequests: [], joinCursor: '', joinUnavailable: (res && res.message) || '读取失败（fail-closed，不编造申请）' })
    } catch (e: any) { this.setData({ joinRequests: [], joinCursor: '', joinUnavailable: (e && e.message) || '读取失败' }) }
    finally { this.setData({ loadingJoin: false }) }
  },
  async loadMoreJoinRequests() {
    const gid = this.data.selectedGroupId
    const cursor = this.data.joinCursor
    if (!gid || !cursor || this.data.loadingJoin) return
    this.setData({ loadingJoin: true })
    try {
      const res = await call('group/join_requests', { groupOpenid: gid, cursor, limit: 20 })
      if (res && res.ok) this.setData({
        joinRequests: this.data.joinRequests.concat((res.data && res.data.list) || []),
        joinCursor: (res.data && res.data.next_cursor) || '', joinUnavailable: ''
      })
      else wx.showToast({ title: briefGroupApiError(res), icon: 'none' })
    } catch (e: any) { wx.showToast({ title: (e && e.message) || '加载更多失败', icon: 'none' }) }
    finally { this.setData({ loadingJoin: false }) }
  },
  async doApproveJoin(req: any, op: string, addToBlacklist?: boolean) {
    const gid = this.data.selectedGroupId
    if (!gid || !req) return
    // 官方文档：op=approve|decline；reject_reason 与 add_to_member_blacklist 仅 decline 时可填。
    const res = await callWithLoading('group/approve_join', {
      groupOpenid: gid,
      memberOpenid: req.memberOpenid || req.member_openid,
      op,
      joinRequestId: req.joinRequestId || req.join_request_id,
      rejectReason: op === 'decline' ? '管理员拒绝' : '',
      addToBlacklist: op === 'decline' && addToBlacklist === true
    }, op === 'approve' ? '通过中...' : '拒绝中...')
    if (res.ok) { wx.showToast({ title: op === 'approve' ? '已通过' : (addToBlacklist ? '已拒绝并拉黑' : '已拒绝'), icon: 'success' }); this.loadJoinRequests() }
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },

  onSendMsgGroupPick(e: any) {
    const idx = Number(e.target.value)
    const pick = this.data.groupPickerList[idx]
    if (pick) this.setData({ ['sendMsgForm.groupId']: pick.id, ['sendMsgForm._groupName']: pick.name || pick.id })
  },
  onSendMsgInput(e: any) { this.setData({ ['sendMsgForm.content']: e.target.value }) },
  onSendMsgIdInput(e: any) { this.setData({ ['sendMsgForm.msgId']: e.target.value }) },
  onSendMsgTypePick(e: any) { this.setData({ ['sendMsgForm.msgType']: Number(e.target.value) || 0 }) },
  async doSendGroupMessage() {
    const f = this.data.sendMsgForm
    if (this.data.sendMsgBusy) return          // 防重复提交：没有遮罩时靠 busy 态兜住
    if (!f.groupId) return wx.showToast({ title: '请选择目标群', icon: 'none' })
    if (!f.content.trim()) return wx.showToast({ title: '请输入消息内容', icon: 'none' })
    this.setData({ sendMsgBusy: true })
    try {
      // 不弹全屏遮罩：这是「发送文字」，结果落在下方结果条，按钮自己有「发送中…」态，
      // 再盖一层遮罩只会把正在看的内容挡住（与消息页输入条同口径）。
      const res = await callWithLoading('group/send_message', {
        groupOpenid: f.groupId, content: f.content.trim(), msgType: f.msgType || 0, msgId: String(f.msgId || '').trim()
      }, '发送中...', { mask: false })
      this.setData({ sendMsgResult: { ok: !!res.ok, messageId: (res.data && res.data.message_id) || '', error: res.ok ? '' : (res.message || '发送失败') } })
      if (res.ok) wx.showToast({ title: '发送成功', icon: 'success' })
    } finally { this.setData({ sendMsgBusy: false }) }
  },
  async doRecall() {
    const f = this.data.recallForm
    if (!f.groupId || !f.messageId) return wx.showToast({ title: '请填写群与消息 ID', icon: 'none' })
    const res = await callWithLoading('group/recall', { groupOpenid: f.groupId, messageId: f.messageId }, '撤回中...')
    this.setData({ recallResult: { ok: !!res.ok, error: res.ok ? '' : (res.message || '撤回失败') } })
    if (res.ok) wx.showToast({ title: '已撤回', icon: 'success' })
  },

  // ── 成员管理：成员列表 / 详情 / 批量移除 / 黑名单 ──
  async loadMembers() {
    const gid = this.data.selectedGroupId
    if (!gid) return wx.showToast({ title: '请先在「群列表」选择群', icon: 'none' })
    this.setData({ loadingMembers: true, memberCursor: '' })
    try {
      const res = await call('group/members', { groupOpenid: gid, cursor: '' })
      if (res && res.ok) this.setData({ memberList: (res.data && res.data.rows) || [], memberUnavailable: '', memberUnavailableFull: '', memberCursor: (res.data && res.data.next_cursor) || '' })
      else { const full = (res && res.message) || '读取失败'; this.setData({ memberList: [], memberUnavailable: briefGroupApiError(full), memberUnavailableFull: full }) }
    } catch (e: any) { const full = (e && e.message) || '读取失败'; this.setData({ memberList: [], memberUnavailable: briefGroupApiError(full), memberUnavailableFull: full }) }
    finally { this.setData({ loadingMembers: false }) }
  },
  async loadMoreMembers() {
    const gid = this.data.selectedGroupId
    const cursor = this.data.memberCursor
    if (!gid || !cursor) return
    const res = await callWithLoading('group/members', { groupOpenid: gid, cursor }, '加载更多...')
    if (res && res.ok) {
      const rows = (res.data && res.data.rows) || []
      this.setData({ memberList: this.data.memberList.concat(rows), memberCursor: (res.data && res.data.next_cursor) || '' })
    }
  },
  async loadMemberDetail(memberOpenid: string) {
    const gid = this.data.selectedGroupId
    if (!gid || !memberOpenid) return
    this.setData({ memberDetailLoading: true, memberDetailOpenid: memberOpenid })
    try {
      const res = await call('group/member_detail', { groupOpenid: gid, memberOpenid })
      if (res && res.ok) this.setData({ memberDetail: res.data || null })
      else { const full = (res && res.message) || '读取失败'; this.setData({ memberDetail: { error: briefGroupApiError(full), errorFull: full } }) }
    } catch (e: any) { const full = (e && e.message) || '读取失败'; this.setData({ memberDetail: { error: briefGroupApiError(full), errorFull: full } }) }
    finally { this.setData({ memberDetailLoading: false }) }
  },
  onBatchRemoveInput(e: any) { this.setData({ ['batchRemoveForm.memberOpenids']: e.target.value }) },
  async doBatchRemove() {
    const f = this.data.batchRemoveForm
    if (!f.groupId) return wx.showToast({ title: '请选择群', icon: 'none' })
    const ids = String(f.memberOpenids || '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean)
    if (!ids.length) return wx.showToast({ title: '请填写成员 OpenID（逗号分隔）', icon: 'none' })
    if (ids.length > 20) return wx.showToast({ title: '单次最多移除 20 个成员（官方限制）', icon: 'none' })
    const res = await callWithLoading('group/batch_remove', { groupOpenid: f.groupId, memberOpenids: ids, addToBlacklist: f.addToBlacklist }, '移除中...')
    if (!res.ok) {
      this.setData({ batchRemoveResult: { ok: false, error: briefGroupApiError(res), errorFull: res.message || '' } })
      return
    }
    const d = res.data || {}
    const tails = (d.removed_tails || []).join('、')
    const bl = d.blacklist
    const blMsg = bl ? (bl.ok
      ? ((bl.fail_openids || []).length ? '；拉黑失败 ' + bl.fail_openids.length + ' 人（尾号 ' + bl.fail_openids.join('、') + '，成员仍在群中时无法拉黑）' : '；已同步加入黑名单')
      : '；加黑失败：' + briefGroupApiError(bl)) : ''
    this.setData({ batchRemoveResult: { ok: true, text: '已移除 ' + (d.requested || ids.length) + ' 人（尾号 ' + tails + '）' + blMsg } })
  },
  async loadBlacklist() {
    const gid = this.data.selectedGroupId
    if (!gid) return wx.showToast({ title: '请先在「群列表」选择群', icon: 'none' })
    this.setData({ loadingBlacklist: true, blacklistCursor: '' })
    try {
      const res = await call('group/blacklist', { groupOpenid: gid, cursor: '' })
      if (res && res.ok) this.setData({ blacklist: (res.data && res.data.rows) || [], blacklistUnavailable: '', blacklistUnavailableFull: '', blacklistCursor: (res.data && res.data.next_cursor) || '' })
      else { const full = (res && res.message) || '读取失败'; this.setData({ blacklist: [], blacklistUnavailable: briefGroupApiError(full), blacklistUnavailableFull: full }) }
    } catch (e: any) { const full = (e && e.message) || '读取失败'; this.setData({ blacklist: [], blacklistUnavailable: briefGroupApiError(full), blacklistUnavailableFull: full }) }
    finally { this.setData({ loadingBlacklist: false }) }
  },
  onBlacklistInput(e: any) { this.setData({ ['blacklistOpForm.memberOpenids']: e.target.value }) },
  async doBlacklistOp() {
    const f = this.data.blacklistOpForm
    if (!f.groupId) return wx.showToast({ title: '请选择群', icon: 'none' })
    const ids = String(f.memberOpenids || '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean)
    if (!ids.length) return wx.showToast({ title: '请填写成员 OpenID（逗号分隔）', icon: 'none' })
    if (ids.length > 20) return wx.showToast({ title: '单次最多操作 20 个成员（官方限制）', icon: 'none' })
    const res = await callWithLoading('group/blacklist_op', { groupOpenid: f.groupId, memberOpenids: ids, op: f.op }, f.op === 'del' ? '移出中...' : '拉黑中...')
    if (!res.ok) return wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
    const d = res.data || {}
    const fails = d.fail_openids || []
    if (fails.length) {
      // 部分失败如实提示，绝不粉饰「全部成功」
      wx.showToast({ title: (f.op === 'del' ? '移出' : '加入') + '黑名单：成功 ' + d.ok_count + ' 人，失败 ' + fails.length + ' 人（尾号 ' + fails.join('、') + '）', icon: 'none', duration: 4000 })
    } else {
      wx.showToast({ title: f.op === 'del' ? '已移出黑名单' : '已加入黑名单', icon: 'success' })
    }
    this.loadBlacklist()
  },

  // ── 加群审批策略 ──
  async loadJoinStrategies() {
    this.setData({ loadingStrategies: true, strategyCursor: '' })
    try {
      const res = await call('group/join_strategies', { cursor: '', limit: 20 })
      if (res && res.ok) this.setData({ joinStrategies: (res.data && res.data.rows) || [], strategyUnavailable: '', strategyCursor: (res.data && res.data.next_cursor) || '' })
      else this.setData({ joinStrategies: [], strategyCursor: '', strategyUnavailable: (res && res.message) || '读取失败' })
    } catch (e: any) { this.setData({ joinStrategies: [], strategyCursor: '', strategyUnavailable: (e && e.message) || '读取失败' }) }
    finally { this.setData({ loadingStrategies: false }) }
  },
  async loadMoreJoinStrategies() {
    const cursor = this.data.strategyCursor
    if (!cursor || this.data.loadingStrategies) return
    this.setData({ loadingStrategies: true })
    try {
      const res = await call('group/join_strategies', { cursor, limit: 20 })
      if (res && res.ok) this.setData({
        joinStrategies: this.data.joinStrategies.concat((res.data && res.data.rows) || []),
        strategyCursor: (res.data && res.data.next_cursor) || '', strategyUnavailable: ''
      })
      else wx.showToast({ title: briefGroupApiError(res), icon: 'none' })
    } catch (e: any) { wx.showToast({ title: (e && e.message) || '加载更多失败', icon: 'none' }) }
    finally { this.setData({ loadingStrategies: false }) }
  },
  onStrategyOpenidsInput(e: any) { this.setData({ ['strategyForm.groupOpenids']: e.target.value }) },
  onStrategyGroupIdsInput(e: any) { this.setData({ ['strategyForm.groupIds']: e.target.value }) },
  async createStrategy() {
    const f = this.data.strategyForm
    const split = (v: string) => String(v || '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean)
    const gos = split(f.groupOpenids)
    const gids = split(f.groupIds)
    // 官方文档：group_openids 与 group_ids 二选一必填且互斥，各 ≤100。
    if (!gos.length && !gids.length) return wx.showToast({ title: '请填写群 OpenID 或 QQ 群号（二选一）', icon: 'none' })
    if (gos.length && gids.length) return wx.showToast({ title: '群 OpenID 与 QQ 群号互斥，只能填一种', icon: 'none', duration: 3000 })
    if (gos.length > 100 || gids.length > 100) return wx.showToast({ title: '官方限制单策略最多关联 100 个群', icon: 'none' })
    if (f.expireAt && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(String(f.expireAt).trim()))
      return wx.showToast({ title: '过期时间须为 RFC3339（如 2027-08-05T15:30:16+08:00）', icon: 'none', duration: 3500 })
    if (this.data.strategySaving) return
    this.setData({ strategySaving: true })
    try {
      const res = await callAuto('group/join_strategy_create', {
        groupOpenids: gos, groupIds: gids, isEnable: f.isEnable, expireAt: String(f.expireAt || '').trim(), remark: f.remark
      }, '创建策略中...')
      if (res && res.ok) {
        wx.showToast({ title: '策略已创建', icon: 'success' })
        this.setData({ strategyForm: { groupOpenids: '', groupIds: '', isEnable: 'on', expireAt: '', remark: '' } })
        this.loadJoinStrategies()
      } else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
    } finally { this.setData({ strategySaving: false }) }
  },
  // 文档 PATCH /join_approval_strategy/{id}：is_enable=on|off 双向启停（旧实现硬编码 off 只能停不能启）。
  async updateStrategy(s: any, enable?: boolean) {
    if (!s) return
    const sid = s.strategyId || (s.fields && s.fields.find((x: any) => x.key === 'strategy_id') && s.fields.find((x: any) => x.key === 'strategy_id').value)
    if (!sid) return
    const isEnable = enable === undefined ? false : enable
    const res = await callWithLoading('group/join_strategy_update', { strategyId: sid, isEnable: isEnable ? 'on' : 'off' }, isEnable ? '启用策略中...' : '停用策略中...')
    if (res.ok) { wx.showToast({ title: isEnable ? '已启用策略' : '已停用策略', icon: 'success' }); this.loadJoinStrategies() }
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },
  async deleteStrategy(s: any) {
    if (!s) return
    const sid = s.strategyId || (s.fields && s.fields.find((x: any) => x.key === 'strategy_id') && s.fields.find((x: any) => x.key === 'strategy_id').value)
    if (!sid) return
    const res = await callWithLoading('group/join_strategy_delete', { strategyId: sid }, '删除策略中...')
    if (res.ok) { wx.showToast({ title: '已删除策略', icon: 'success' }); this.loadJoinStrategies() }
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },
  async executeStrategy(s: any) {
    if (!s) return
    const sid = s.strategyId || (s.fields && s.fields.find((x: any) => x.key === 'strategy_id') && s.fields.find((x: any) => x.key === 'strategy_id').value)
    if (!sid) return
    // 文档：异步执行，约 10 分钟完成——成功只代表「已提交扫描」，不能称「已执行完」
    const res = await callWithLoading('group/join_strategy_execute', { strategyId: sid }, '提交执行中...')
    if (res.ok) wx.showToast({ title: '已提交全量扫描（异步，约 10 分钟完成）', icon: 'success', duration: 3500 })
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },
  onWhitelistUsersInput(e: any) { this.setData({ ['strategyWhitelistForm.whitelistUsers']: e.target.value }) },
  async setStrategyWhitelist() {
    const f = this.data.strategyWhitelistForm
    if (!f.strategyId) return wx.showToast({ title: '请先选择策略（填入策略 ID）', icon: 'none' })
    const ids = String(f.whitelistUsers || '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean)
    if (!ids.length) return wx.showToast({ title: '请填写 QQ 号码（逗号分隔）', icon: 'none' })
    if (ids.length > 10000) return wx.showToast({ title: '单次最多 10000 个号码（官方限制，总量上限 10W）', icon: 'none', duration: 3500 })
    const res = await callWithLoading('group/join_strategy_whitelist', { strategyId: f.strategyId, op: f.op, whitelistUsers: ids }, f.op === 'del' ? '移除白名单中...' : '添加白名单中...')
    if (res.ok) { wx.showToast({ title: '白名单已更新', icon: 'success' }); this.loadJoinStrategies() }
    else wx.showToast({ title: briefGroupApiError(res), icon: 'none', duration: 3500 })
  },

  render(ctx: any) {
    const d = ctx.data
    const secName: any = {}
    for (const s of SECTIONS) secName[s.key] = s.label
    const curName = secName[d.activeSection] || ''

    const rowFields = (rows: any[]) => (
      <table className="grid">
        <thead><tr>{rows[0] ? rows[0].map((f: any, i: number) => <th key={i}>{f.label}</th>) : null}</tr></thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((f: any, fi: number) => (
                <td key={fi}>{f.state === 'available' ? (f.value === null || f.value === undefined || f.value === '' ? '—' : String(Array.isArray(f.value) ? (f.value.length ? f.value.join('、') : '（无）') : f.value)) : <span className="gmg-na">{f.state === 'unavailable' ? '未开放' : '—'}</span>}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )

    const sectionList = (
      <div className="gmg-list">
        <div className="gmg-listhead">
          <div className="gmg-listtitle"><Ico icon="group" size={15} /> 已知群列表 <span className="gmg-count">{d.groups.length}</span></div>
          <div className="gmg-listact">
            <button className="btn mini" onClick={ctx.openAddForm}><Ico icon="plus" size={13} /> 添加群</button>
            <button className="btn mini" onClick={ctx.loadGroups}><Ico icon="refresh" size={13} /> 刷新</button>
            <button className="btn mini" onClick={ctx.syncGroups} disabled={d.syncing}>{d.syncing ? '回填中…' : '从历史事件回填'}</button>
          </div>
          {d.showAddForm && (
            <div className="subform" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 10 }}>
              <input style={{ flex: '2 1 260px' }} placeholder="群 OpenID（长度≥10 的十六进制串）" value={d.addGroupOpenid} onChange={ctx.onAddOpenidInput} />
              <input style={{ flex: '1 1 180px' }} placeholder="群名（可选，留空 = 群·尾号）" value={d.addGroupName} onChange={ctx.onAddNameInput} />
              <button className="btn mini" onClick={ctx.addGroup} disabled={d.addSaving || !d.addGroupOpenid.trim()}>{d.addSaving ? '添加中…' : '确认添加'}</button>
              <button className="btn mini" onClick={ctx.closeAddForm}>取消</button>
              <div className="gmg-tip" style={{ flexBasis: '100%', marginTop: 2 }}>QQ 官方没有「机器人所在群」列表接口，已加入却从未推送过事件的群不会自动出现。把群 OpenID 贴进来即可登记（在群里 @ 机器人一次也能自动登记）。</div>
            </div>
          )}
        </div>
        <div className="gmg-tip">
          群列表来自机器人收到的群事件（QQ 官方没有「机器人所在群」列表接口，群名/总人数也可手动设置）。点击整行即把该群设为操作目标；点「查看详情」进入群信息。
        </div>
        {d.groups.length === 0 && (
          <div className="empty" style={{ textAlign: 'left', lineHeight: 1.8 }}>
            <div>当前没有已登记的群。群会在机器人收到群消息 / 入群事件时自动出现，不需要也不能从平台拉取。</div>
            <div style={{ marginTop: 6 }}>请先在群里 <b>@机器人发一条消息</b>（例如「帮助」），再点上方「从历史事件回填」。</div>
            {d.groupDiag && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-2)' }}>
                <div>本进程已收到事件 {(d.groupDiag.event && d.groupDiag.event.total) || 0} 条，其中群事件 {(d.groupDiag.event && d.groupDiag.event.groupEvents) || 0} 条；网关：{d.groupDiag.gateway ? d.groupDiag.gateway.state : '未启动'}。</div>
                <div style={{ marginTop: 4 }}>{d.groupDiag.hint}</div>
              </div>
            )}
          </div>
        )}
        {!!d.officialListHint && <div className="gmg-hint">{d.officialListHint}</div>}
        {!!d.officialListLoading && <div className="gmg-hint">正在按官方文档补齐群资料…</div>}
        <table className="grid">
          <thead><tr><th>群名 / 群 OpenID</th><th>人数 / 已知成员</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {d.groups.map((g: any) => {
              const gid = String(g.groupOpenid || g.groupId || '')
              // 官方资料未获取：把 11253 应用级未开放的原始长错误收敛成人话短提示（完整原因只在群详情显示）
              const reason = String(g.officialReason || '')
              const notOpen = /11253|平台未向本应用开放|无接口访问权限/.test(reason)
              const officialNa = notOpen ? '官方资料：本应用未开放（11253）'
                : /610009|平台无此接口/.test(reason) ? '官方资料：接口不存在（610009）'
                  : '官方资料：暂未获取'
              const joinBits: string[] = []
              if (g.joinedAt) joinBits.push('入群 ' + g.joinedAt)
              if (g.invitedByShort) joinBits.push('由 ' + g.invitedByShort + ' 邀请')
              return (
                <React.Fragment key={g.groupId}>
                  <tr className={d.selectedGroupId === gid ? 'row-sel' : ''} data-id={gid} onClick={ctx.onGroupRow}>
                    <td>
                      <div className="gmg-gname">
                        {!!g.avatar && (
                          <img src={g.avatar} alt="" style={{ width: 26, height: 26, borderRadius: 8, objectFit: 'cover', marginRight: 8, verticalAlign: '-7px', background: 'var(--bg-2)' }}
                            onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
                        )}
                        {g.name}
                      </div>
                      <div className="gmg-oid"><span>{gid || '—'}</span><button className="link" onClick={() => ctx.copyGroupOpenid(gid)}>复制</button></div>
                      <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{g.nameLabel || (g.nameSource === 'placeholder' ? '待命名' : '已命名')} · 群 {g.shortId || gid.slice(-6)}</div>
                      {g.officialState === 'available' ? (
                        <div className="gmg-official-inline">官方：{g.officialName || '（未返回群名）'}{!!g.officialMemberCount && ' · ' + g.officialMemberCount + ' 人'}{!!(g.officialTags || []).length && ' · ' + g.officialTags.join(' / ')}</div>
                      ) : (
                        <div className="gmg-official-inline na" title={reason || undefined}>{officialNa}</div>
                      )}
                      {joinBits.length > 0 && <div className="gmg-join-inline">{joinBits.join(' · ')}</div>}
                    </td>
                    <td><span className="badge">{g.memberLabel || (g.memberCount || 0)}</span></td>
                    <td>
                      <span className="gmg-flag">{g.lastActive !== false ? '活跃' : '已退出'}</span>
                      {d.selectedGroupId === gid && <span className="gmg-flag on"><Ico icon="checkCircle" size={12} /> 已选中</span>}
                      {d.selectedGroupId === gid && d.pendingJoinCount >= 0 && (
                        <span className="gmg-join-badge">{d.pendingJoinCount > 0 ? (d.pendingJoinCount + ' 待审批') : '无待审批'}</span>
                      )}
                    </td>
                    <td>
                      <button className="link" onClick={() => { window.location.hash = '#/c2c?gid=' + encodeURIComponent(gid) }}>进入聊天</button>
                      <button className="link" onClick={() => ctx.selectGroupForDetail(g.groupId)}>查看详情</button>
                      <button className="link" onClick={() => ctx.beginEdit(g)}>设置群资料</button>
                      <button className="link" onClick={() => ctx.hideGroup(g)}>隐藏此群</button>
                    </td>
                  </tr>
                  {d.editGroupId === gid && (<tr><td colSpan={4}>
                    <div className="subform" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <input style={{ flex: '2 1 220px' }} placeholder="群名（留空 = 恢复「群 · 尾号」）" value={d.editName} onChange={ctx.onEditNameInput} />
                      <input style={{ flex: '1 1 150px' }} placeholder="群人数（留空 = 用已知成员数）" value={d.editMemberCount} onChange={ctx.onEditCountInput} inputMode="numeric" />
                      <input style={{ flex: '1 1 180px' }} placeholder="QQ 群号（填了才显示群头像）" value={d.editGroupNumber} onChange={ctx.onEditGroupNumberInput} inputMode="numeric" />
                      {!!d.editGroupAvatar && (
                        <img src={d.editGroupAvatar} alt="" title="群头像预览"
                          style={{ width: 34, height: 34, borderRadius: 9, objectFit: 'cover', background: 'var(--bg-2)' }}
                          onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
                      )}
                      <button className="btn mini" onClick={ctx.saveGroupProfile} disabled={d.profileSaving}>{d.profileSaving ? '保存中…' : '保存群资料'}</button>
                      <button className="btn mini" onClick={ctx.cancelEdit}>取消</button>
                    </div>
                    <BriefNote tone="info" style={{ marginTop: 6 }}>
                      群头像说明：QQ 官方 OpenAPI <b>不返回群头像</b>（实测 <code>GET /v2/groups/info</code> 只有 7 个字段，无头像），
                      只能填「QQ 群号」按 <code>p.qlogo.cn</code> 公共头像取图 —— 群号是纯数字群号，<b>不是</b>上面那个 32 位 OpenID。留空 = 回到群名首字占位。
                      <br />
                      也可以在那个群里直接发「<b>绑定群号 123456789</b>」（仅群主/管理员）——
                      机器人按消息自带的群标识落库，<b>不会认错群</b>，发完头像立刻生效；发「清除群号」可还原。
                    </BriefNote>
                    {!!(d.profileAutoLoading || d.profileAutoHint) && (
                      <div className="gmg-hint" style={{ marginTop: 6 }}>
                        {d.profileAutoLoading ? '正在按官方文档读取群名和人数…' : d.profileAutoHint}
                      </div>
                    )}
                  </td></tr>)}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
        {d.groups.length > 0 && (
          <div className="gmg-foot"><Ico icon="infoCircle" size={13} /> 点击群可查看「群信息 / 机器人状态」，并作为入群审批、禁言、欢迎词与发消息的操作目标。</div>
        )}
      </div>
    )

    const fieldRowsView = (info: any) => {
      if (!info) return null
      return (
        <div className="gmg-rows">
          {info.fields && info.fields.map((f: any, i: number) => (
            <div className="gmg-row" key={i}><span>{f.label}</span><b className={f.state === 'available' ? '' : 'gmg-na'}>{f.state !== 'available' ? '平台未开放' : (f.value === null || f.value === undefined || f.value === '' ? '—' : String(Array.isArray(f.value) ? (f.value.length ? f.value.join('、') : '（无）') : f.value))}</b></div>
          ))}
          {!!info.reason && <div className="gmg-hint">真实原因：{info.reason}</div>}
          {!!info.hint && <div className="gmg-hint">排查建议：{info.hint}</div>}
        </div>
      )
    }

    const sectionInfo = (
      <div className="gmg-detail">
        {!d.selectedGroupId && (
          <div className="gmg-empty">
            <b>还没有可选的群。</b>群列表来自机器人收到的群事件，不是从平台拉取的。
            <div className="gmg-empty-act">
              <button className="btn mini" onClick={ctx.syncGroups} disabled={d.syncing}>{d.syncing ? '回填中…' : '从历史事件回填'}</button>
              <button className="btn mini" onClick={() => ctx.onSection({ currentTarget: { dataset: { key: 'list' } } })}>去「群列表」</button>
            </div>
          </div>
        )}
        {d.detailError && <div className="gmg-hint">{d.detailError}</div>}
        {d.selectedGroupId && (
          <div className="gmg-cards">
            <div className="gmg-card">
              <div className="gmg-card-title">群信息（本地真值）</div>
              {fieldRowsView(d.groupInfo)}
              {d.groupInfo && d.groupInfo.event_stats && d.groupInfo.event_stats.total ? (
                <div className="gmg-ev">本地事件 {d.groupInfo.event_stats.total} 条 · 群发言 {d.groupInfo.event_stats.msg_send} · 成员加入 {d.groupInfo.event_stats.member_add} / 退出 {d.groupInfo.event_stats.member_remove}{d.groupInfo.event_stats.first_at ? ' · 首条 ' + d.groupInfo.event_stats.first_at : ''}</div>
              ) : null}
            </div>
            <div className="gmg-card">
              <div className="gmg-card-title">机器人在本群状态（本地真值）</div>
              {fieldRowsView(d.botState)}
              {d.botState && d.botState.event_stats && d.botState.event_stats.total ? (
                <div className="gmg-ev">本地事件 {d.botState.event_stats.total} 条 · 机器人入群 {d.botState.event_stats.bot_add} / 退群 {d.botState.event_stats.bot_del}{d.botState.event_stats.last_at ? ' · 最近 ' + d.botState.event_stats.last_at : ''}</div>
              ) : null}
            </div>
          </div>
        )}
        {d.selectedGroupId && (
          <div className="gmg-official">
            <div className="gmg-official-head"><Ico icon="infoCircle" size={14} /> 官方群基本信息 <span className="gmg-official-api">GET /v2/groups/info</span></div>
            <div className="gmg-official-form">
              <input placeholder="填写群 OpenID（群列表为空时也可直接查询）" value={d.officialOpenid || ''} onChange={ctx.onOfficialOpenidInput} />
              {!!d.selectedGroupId && <button className="link" onClick={ctx.useSelectedGroupOpenid}>用当前群</button>}
              <button className="btn mini" onClick={ctx.fetchOfficialGroupInfo} disabled={d.officialLoading}>{d.officialLoading ? '获取中…' : '按官方文档获取'}</button>
            </div>
            {!!d.officialError && <div className="gmg-hint">{d.officialError}</div>}
            {d.officialInfo && fieldRowsView(d.officialInfo)}
          </div>
        )}
        {d.selectedGroupId && (
          <div className="gmg-official">
            <div className="gmg-official-head"><Ico icon="infoCircle" size={14} /> 官方机器人群内状态 <span className="gmg-official-api">GET /v2/groups/bot_state</span></div>
            <div className="gmg-official-form">
              <button className="btn mini" onClick={ctx.fetchOfficialBotState} disabled={d.officialBotLoading}>{d.officialBotLoading ? '获取中…' : '按官方文档获取'}</button>
              <span className="gmg-official-api">当前群：{d.selectedGroupId || '（未选择）'}</span>
            </div>
            {!!d.officialBotError && <div className="gmg-hint">{d.officialBotError}</div>}
            {d.officialBotState && fieldRowsView(d.officialBotState)}
          </div>
        )}
      </div>
    )

    const sectionMembers = (
      <div className="gmg-split">
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="group" size={15} /> 群成员列表</div>
            <div className="gmg-listact"><button className="btn mini" onClick={ctx.loadMembers} disabled={d.loadingMembers}>{d.loadingMembers ? '加载中…' : '刷新'}</button></div></div>
          <BriefNote tone="info" summary="官方成员列表：60 QPM，分页 ≤30；11253 时如实提示" api="GET /members">官方 <code>GET /v2/groups/{'{gid}'}/members</code>（60 QPM，cursor 分页，每页 ≤30，字段：成员 OpenID / 昵称 / 角色 / 机器人 / 入群时间 / 统一标识）。属内邀能力（11253），未开放时如实显示，绝不假成功。</BriefNote>
          {d.memberUnavailable && <div className="gec-hint" title={d.memberUnavailableFull || undefined}>{d.memberUnavailable}</div>}
          {!d.memberUnavailable && d.memberList.length === 0 && <div className="empty">暂无成员数据</div>}
          {d.memberList.length > 0 && (
            <div>
              {rowFields(d.memberList)}
              {!!d.memberCursor && <button className="btn mini" onClick={ctx.loadMoreMembers}>加载更多</button>}
            </div>
          )}
          {d.memberDetail && (
            <div className="gmg-card" style={{ marginTop: 12 }}>
              <div className="gmg-card-title">成员详情 {d.memberDetailOpenid}</div>
              {d.memberDetail.fields ? fieldRowsView(d.memberDetail) : <div className="gec-hint" title={d.memberDetail.errorFull || undefined}>{d.memberDetail.error}</div>}
            </div>
          )}
          <div className="subform" style={{ marginTop: 12 }}>
            <input placeholder="成员 OpenID（点上方行可查详情）" value={d.memberDetailOpenid} onChange={(e: any) => ctx.loadMemberDetail(e.target.value)} />
          </div>
        </div>
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="group" size={15} /> 批量移除成员</div></div>
          <BriefNote tone="info" summary="批量移除：单次 ≤20，仅普通成员；11253 时如实提示" api="POST /batch_remove_members">官方 <code>POST /v2/groups/{'{gid}'}/batch_remove_members</code>（30 QPM，单次 ≤20，仅 <code>member_openids</code>；响应 <code>remove_members_result=success</code> 才算成功）。属内邀能力（11253）。「同时加入黑名单」由移除成功后另调 <code>POST /member_blacklist</code> 实现。</BriefNote>
          <div className="field"><label>目标群</label>
            <select value={d.groupPickerList.findIndex((p: any) => p.id === d.batchRemoveForm.groupId)} onChange={(e: any) => { const p = d.groupPickerList[Number(e.target.value)]; if (p) ctx.applySelectedGroup(p.id, p.name); ctx.setData({ ['batchRemoveForm.groupId']: p.id }) }}>
              <option value={-1}>请选择</option>{d.groupPickerList.map((p: any, i: number) => <option key={p.id} value={i}>{p.name}</option>)}</select></div>
          <textarea placeholder="成员 OpenID，逗号分隔（最多 20 个）" value={d.batchRemoveForm.memberOpenids} onChange={ctx.onBatchRemoveInput} />
          <label style={{ fontSize: 13 }}><input type="checkbox" checked={d.batchRemoveForm.addToBlacklist} onChange={(e: any) => ctx.setData({ ['batchRemoveForm.addToBlacklist']: e.target.checked })} /> 同时加入黑名单（成员须已移出群）</label>
          <div className="btn-row"><button className="btn" onClick={ctx.doBatchRemove}>提交移除</button></div>
          {d.batchRemoveResult && <div className={'gsm-result ' + (d.batchRemoveResult.ok ? 'is-ok' : 'is-err')} title={d.batchRemoveResult.errorFull || undefined}>{d.batchRemoveResult.ok ? d.batchRemoveResult.text : '失败：' + d.batchRemoveResult.error}</div>}
        </div>
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="shield" size={15} /> 群黑名单</div>
            <div className="gmg-listact"><button className="btn mini" onClick={ctx.loadBlacklist} disabled={d.loadingBlacklist}>{d.loadingBlacklist ? '加载中…' : '刷新'}</button></div></div>
          <BriefNote tone="info">官方 <code>GET /v2/groups/{'{gid}'}/member_blacklist</code>（30 QPM，cursor 分页，limit 默认 20/最大 100，字段：统一标识 / 成员 OpenID / 昵称 / 拉黑时间 / 机器人）。写入走 <code>POST</code>（<code>op=add|del</code>，≤20；成员仍在群中时无法加入黑名单）。属内邀能力（11253）。</BriefNote>
          {d.blacklistUnavailable && <div className="gec-hint" title={d.blacklistUnavailableFull || undefined}>{d.blacklistUnavailable}</div>}
          {!d.blacklistUnavailable && d.blacklist.length === 0 && <div className="empty">暂无黑名单数据</div>}
          {d.blacklist.length > 0 && rowFields(d.blacklist)}
          <div className="subform" style={{ marginTop: 12 }}>
            <textarea placeholder="成员 OpenID，逗号分隔" value={d.blacklistOpForm.memberOpenids} onChange={ctx.onBlacklistInput} />
            <div className="btn-row">
              <button className="btn mini" onClick={() => { ctx.setData({ ['blacklistOpForm.op']: 'add' }); ctx.doBlacklistOp() }}>加入黑名单</button>
              <button className="btn mini" onClick={() => { ctx.setData({ ['blacklistOpForm.op']: 'del' }); ctx.doBlacklistOp() }}>移出黑名单</button>
            </div>
          </div>
        </div>
      </div>
    )

    const sectionSettings = (
      <div className="gmg-split">
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="mute" size={15} /> 群禁言设置</div>
            <div className="gmg-listact"><button className="btn mini" onClick={ctx.refreshMute} disabled={d.loadingMute}>{d.loadingMute ? '加载中…' : '刷新'}</button></div></div>
          <BriefNote tone="info" summary="全员禁言按普通成员逐个下发（5–30 分钟）；管理员/机器人自动跳过" api="GET/POST /restrict_chat_setting">官方 <code>GET /v2/groups/{'{gid}'}/restrict_chat_setting</code> 可查询；写入 <code>POST</code> 官方文档只支持 <code>members[] op=add|update|del</code>（60 QPM，单次 ≤20，最长 30 天，只能操作普通成员）。<b>官方没有 global_rule 写入接口</b>，因此「全员禁言」按普通成员逐个下发并回读确认（最短 5 分钟、最长 30 天，自动跳过群主/管理员/机器人；名单取本地已发言成员）。解除只处理本软件记录过的成员。定时/周期规则仅能读取，不能创建。属应用级白名单（11253）。</BriefNote>
          {d.muteUnavailable && <div className="gec-hint" title={d.muteUnavailableFull || undefined}>{d.muteUnavailable}</div>}
          <div className="field"><label>选择群</label>
            <select value={d.groupPickerList.findIndex((p: any) => p.id === d.muteForm.groupId)} onChange={ctx.onMuteGroupPick}>
              <option value={-1}>请选择</option>{d.groupPickerList.map((p: any, i: number) => <option key={p.id} value={i}>{p.name}</option>)}</select></div>
          <div className="field"><label>全员禁言时长（秒）</label>
            <select value={d.globalMuteSeconds} onChange={ctx.onGlobalMuteSecondsPick}>
              {d.globalMuteOptions.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select></div>
          <div className="btn-row">
            <button disabled={d.loadingMute} onClick={() => ctx.setGlobalMute('none')}>解除全员禁言</button>
            <button disabled={d.loadingMute} onClick={() => ctx.setGlobalMute('always')}>按成员全员禁言</button>
          </div>
          {d.muteSetting && (
            <div>
              <div>当前全员禁言模式：<b>{d.muteSetting.mode}</b> · 已禁言成员：{d.muteSetting.memberCount}</div>
              {(d.muteSetting.schedule_rules || []).length > 0 && <div className="gmg-hint">定时规则 {d.muteSetting.schedule_rules.length} 条：{d.muteSetting.schedule_rules.map((r: any, i: number) => <span key={i}>{String(r.start_at || '').slice(0, 16).replace('T', ' ')}~{String(r.end_at || '').slice(0, 16).replace('T', ' ')}{r.enabled === false ? '(已停用)' : ''}{i < d.muteSetting.schedule_rules.length - 1 ? '、' : ''}</span>)}</div>}
              {(d.muteSetting.recurring_rules || []).length > 0 && <div className="gmg-hint">周期规则 {d.muteSetting.recurring_rules.length} 条：{d.muteSetting.recurring_rules.map((r: any, i: number) => <span key={i}>周{(r.weekdays || []).map((d: number) => ['一', '二', '三', '四', '五', '六', '日'][d - 1] || d).join('/')} {r.start_time}-{r.end_time}{String(r.end_time || '') < String(r.start_time || '') ? '(跨天)' : ''}{r.enabled === false ? '(已停用)' : ''}{i < d.muteSetting.recurring_rules.length - 1 ? '、' : ''}</span>)}</div>}
              {(d.muteSetting.members || []).length > 0 && <div className="gmg-hint">禁言中：{d.muteSetting.members.map((m: any) => (m.username || '成员') + '(尾号' + String(m.memberOpenid || '').slice(-4) + '，至' + String(m.muteExpireAt || '').slice(0, 16).replace('T', ' ') + ')').join('、')}</div>}
            </div>
          )}
          <div className="gmg-hint">定时/周期规则由 QQ 端管理，官方未提供写入接口；此处仅展示 GET 已存在的规则，不再提供创建入口。</div>
          <button className="link" onClick={ctx.toggleMuteForm}>{d.showMuteForm ? '收起' : '单成员禁言'}</button>
          {d.showMuteForm && (
            <div className="subform">
              <input placeholder="成员 OpenID" value={d.muteForm.memberId} onChange={ctx.onMuteMemberInput} />
              <div className="btn-row">
                <select value={d.muteForm.op} onChange={ctx.onMuteOpPick}>
                  <option value="add">增加禁言</option><option value="update">改期</option><option value="del">解除禁言</option>
                </select>
                <select value={d.muteDurationOptions.findIndex((o: any) => o.value === d.muteForm.duration)} onChange={ctx.onMuteDurationPick}>
                  {d.muteDurationOptions.map((o: any, i: number) => <option key={o.value} value={i}>{o.label}</option>)}</select>
              </div>
              <button onClick={ctx.doMute}>发送禁言</button>
            </div>
          )}
        </div>
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="checkCircle" size={15} /> 入群审批</div>
            <div className="gmg-listact"><button className="btn mini" onClick={ctx.loadJoinRequests} disabled={d.loadingJoin}>{d.loadingJoin ? '加载中…' : '刷新'}</button></div></div>
          <BriefNote tone="info" summary="需群管理员；通过/拒绝二选一；列表分页 20/50" api="POST /approval_join_request">官方 <code>POST /v2/groups/{'{gid}'}/approval_join_request/{'{mid}'}</code>（60 QPM，需机器人为群管理员；<code>op=approve|decline</code>，拒绝时可带 <code>reject_reason</code> 与 <code>add_to_member_blacklist</code>）。列表走 <code>GET /join_request_list</code>（30 QPM，<code>cursor</code> 分页，limit 默认20/最大50）。若返回 11253 才是应用级未开放（普通机器人无法自助开通），会如实提示。</BriefNote>
          {d.joinUnavailable && <div className="gec-hint" title={d.joinUnavailable}>{d.joinUnavailable}</div>}
          {!d.joinUnavailable && d.joinRequests.length === 0 && <div className="empty">暂无入群申请</div>}
          {d.joinRequests.map((r: any, i: number) => {
            const applyLabel = r.applySource === 'invited' ? '被邀请' : (r.applySource === 'self_apply' ? '主动申请' : (r.applySource || '来源未知'))
            const vf = r.verify_info || {}
            const verifyText = vf.method === 'verify_message' ? (vf.verify_message || '验证消息')
              : vf.method === 'admin_review_qa' && Array.isArray(vf.review_qa_list) && vf.review_qa_list.length
                ? vf.review_qa_list.map((qa: any) => (qa.question || '') + '：' + (qa.answer || '')).join(' / ') : ''
            return (
              <div key={i} className="list-item">
                <div>{r.username}{r.bot ? ' · 机器人账号' : ''} · {applyLabel}
                  {r.apply_at ? ' · ' + String(r.apply_at).slice(0, 16).replace('T', ' ') : ''}</div>
                {verifyText && <div className="gmg-hint">验证：{verifyText}</div>}
                {r.risk_tips && <div className="gmg-hint">安全提示：{r.risk_tips}</div>}
                <button className="link" onClick={() => ctx.doApproveJoin(r, 'approve')}>通过</button>
                <button className="link" onClick={() => ctx.doApproveJoin(r, 'decline')}>拒绝</button>
                <button className="link" onClick={() => ctx.doApproveJoin(r, 'decline', true)}>拒绝并拉黑</button>
              </div>
            )
          })}
          {!!d.joinCursor && <button className="btn mini" onClick={ctx.loadMoreJoinRequests} disabled={d.loadingJoin}>{d.loadingJoin ? '加载中…' : '加载更多申请'}</button>}
        </div>
        <div className="card">
          <div className="gmg-listhead"><div className="gmg-listtitle"><Ico icon="shield" size={15} /> 加群审批策略</div>
            <div className="gmg-listact"><button className="btn mini" onClick={ctx.loadJoinStrategies} disabled={d.loadingStrategies}>{d.loadingStrategies ? '加载中…' : '刷新'}</button></div></div>
          <BriefNote tone="info">官方文档：查询 <code>GET /v2/groups/join_approval_strategy</code>（60 QPM，cursor 分页，limit 默认20/最大50）；创建 <code>POST</code>（<code>group_openids</code> 与 <code>group_ids</code> 二选一互斥，各 ≤100，每机器人 ≤20 策略）；修改 <code>PATCH /{'{id}'}</code>（is_enable / expire_at / group_action / remark）；删除 <code>DELETE</code>；执行 <code>POST /{'{id}'}/execute</code>（异步约 10 分钟）；白名单 <code>POST /{'{id}'}/whitelist_users</code>（op=add|del，单次 ≤10000，总量 10W）。官方要求机器人为群管理员时策略才生效；若返回 11253 表示应用级未开放（普通机器人无法自助开通），会如实提示。</BriefNote>
          {d.strategyUnavailable && <div className="gec-hint" title={d.strategyUnavailable}>{d.strategyUnavailable}</div>}
          {!d.strategyUnavailable && d.joinStrategies.length === 0 && <div className="empty">暂无策略</div>}
          {d.joinStrategies.length > 0 && (<div>{rowFields(d.joinStrategies)}{!!d.strategyCursor && <button className="btn mini" onClick={ctx.loadMoreJoinStrategies} disabled={d.loadingStrategies}>{d.loadingStrategies ? '加载中…' : '加载更多策略'}</button>}</div>)}
          <div className="subform" style={{ marginTop: 12 }}>
            <textarea placeholder="关联群 OpenID，逗号分隔（≤100，与 QQ 群号二选一）" value={d.strategyForm.groupOpenids} onChange={ctx.onStrategyOpenidsInput} />
            <textarea placeholder="或关联 QQ 群号，逗号分隔（≤100，与群 OpenID 二选一）" value={d.strategyForm.groupIds} onChange={ctx.onStrategyGroupIdsInput} />
            <input placeholder="过期时间（RFC3339，如 2027-08-05T15:30:16+08:00；留空默认一年）" value={d.strategyForm.expireAt} onChange={(e: any) => ctx.setData({ ['strategyForm.expireAt']: e.target.value })} />
            <input placeholder="策略备注（≤255 汉字）" value={d.strategyForm.remark} onChange={(e: any) => ctx.setData({ ['strategyForm.remark']: e.target.value })} />
            <div className="btn-row">
              <label>启用<input type="checkbox" checked={d.strategyForm.isEnable === 'on'} onChange={(e: any) => ctx.setData({ ['strategyForm.isEnable']: e.target.checked ? 'on' : 'off' })} /></label>
              <button className="btn mini" onClick={ctx.createStrategy} disabled={d.strategySaving}>{d.strategySaving ? '创建中…' : '创建策略'}</button>
            </div>
          </div>
          <div className="subform" style={{ marginTop: 8 }}>
            <input placeholder="策略 ID（用于白名单/启停/删除）" value={d.strategyWhitelistForm.strategyId} onChange={(e: any) => ctx.setData({ ['strategyWhitelistForm.strategyId']: e.target.value })} />
            <textarea placeholder="白名单 QQ 号码，逗号分隔（单次 ≤10000）" value={d.strategyWhitelistForm.whitelistUsers} onChange={ctx.onWhitelistUsersInput} />
            <div className="btn-row">
              <button className="btn mini" onClick={() => { ctx.setData({ ['strategyWhitelistForm.op']: 'add' }); ctx.setStrategyWhitelist() }}>添加白名单</button>
              <button className="btn mini" onClick={() => { ctx.setData({ ['strategyWhitelistForm.op']: 'del' }); ctx.setStrategyWhitelist() }}>移除白名单</button>
            </div>
          </div>
          {d.joinStrategies.length > 0 && (
            <div className="btn-row" style={{ marginTop: 8 }}>
              {d.joinStrategies.map((s: any, i: number) => {
                const ef = s.fields && s.fields.find((x: any) => x.key === 'is_enable')
                const enabled = String((s.isEnable !== undefined ? s.isEnable : (ef && ef.value)) || 'on') === 'on'
                return (
                <span key={i} className="list-item" style={{ display: 'inline-flex', gap: 6 }}>
                  <button className="link" onClick={() => ctx.updateStrategy(s, !enabled)}>{enabled ? '停用' : '启用'}</button>
                  <button className="link" onClick={() => ctx.deleteStrategy(s)}>删除</button>
                  <button className="link" onClick={() => ctx.executeStrategy(s)}>执行</button>
                </span>
                )
              })}
            </div>
          )}
        </div>
      </div>
    )

    const sectionMessages = (
      <div className="gmg-split">
        <div className="card gsm-card">
          <div className="gsm-title">发送群消息</div>
          <div className="gec-note">官方 <code>POST /v2/groups/{'{gid}'}/messages</code> 真实可用，需要已校验通过的 App Secret；填入收到事件的 <code>msg_id</code> 才是被动回复。</div>
          <div className="gsm-form">
            <div className="gsm-row"><label>目标群</label>
              <select value={d.groupPickerList.findIndex((p: any) => p.id === d.sendMsgForm.groupId)} onChange={ctx.onSendMsgGroupPick}>
                <option value={-1}>请选择</option>{d.groupPickerList.map((p: any, i: number) => <option key={p.id} value={i}>{p.name}</option>)}</select></div>
            <div className="gsm-row"><label>消息类型</label>
              <select value={d.sendMsgForm.msgType} onChange={ctx.onSendMsgTypePick}>
                <option value={0}>文本消息(0)</option><option value={2}>Markdown(2)</option><option value={7}>富媒体/图片(7)</option></select></div>
            <div className="gsm-row"><label>消息内容</label><textarea placeholder="输入要发送到群里的消息内容" value={d.sendMsgForm.content} onChange={ctx.onSendMsgInput} /></div>
            <div className="gsm-row"><label>事件 msg_id</label>
              <div className="gsm-control"><input className="input" placeholder="从「进退记录 → 发言」复制" value={d.sendMsgForm.msgId} onChange={ctx.onSendMsgIdInput} />
                <div className="gsm-help">留空＝主动消息（每日限 4 条）；填入收到的 msg_id 才是被动回复，不计入主动消息额度。</div></div></div>
          </div>
          <div className="gsm-actions"><button className="btn" disabled={d.sendMsgBusy} onClick={ctx.doSendGroupMessage}>{d.sendMsgBusy ? '发送中…' : '发送群消息'}</button>
            <span className="gsm-actions-hint">未收到事件时按主动消息发送，每日 4 条上限</span></div>
          {d.sendMsgResult && <div className={'gsm-result ' + (d.sendMsgResult.ok ? 'is-ok' : 'is-err')}>{d.sendMsgResult.ok ? '已发送：' + d.sendMsgResult.messageId : '失败：' + d.sendMsgResult.error}</div>}
        </div>
        <div className="card gsm-card">
          <div className="gsm-title">撤回群消息</div>
          <BriefNote tone="info">官方 <code>DELETE /v2/groups/{'{gid}'}/messages/{'{msg_id}'}</code>（10 QPS，发送超 2 分钟不可撤回）。群管理员可撤成员消息（ID 取自群事件的 id 字段），普通成员只能撤自己发的（ID 取自发送响应）。</BriefNote>
          <div className="gsm-form">
            <div className="gsm-row"><label>目标群</label>
              <select value={d.groupPickerList.findIndex((p: any) => p.id === d.recallForm.groupId)} onChange={(e: any) => { const p = d.groupPickerList[Number(e.target.value)]; if (p) ctx.setData({ ['recallForm.groupId']: p.id }) }}>
                <option value={-1}>请选择</option>{d.groupPickerList.map((p: any, i: number) => <option key={p.id} value={i}>{p.name}</option>)}</select></div>
            <div className="gsm-row"><label>消息 ID</label><input placeholder="要撤回的消息 ID" value={d.recallForm.messageId} onChange={(e: any) => ctx.setData({ ['recallForm.messageId']: e.target.value })} /></div>
          </div>
          <div className="gsm-actions"><button className="btn" onClick={ctx.doRecall}>撤回消息</button></div>
          {d.recallResult && <div className={'gsm-result ' + (d.recallResult.ok ? 'is-ok' : 'is-err')}>{d.recallResult.ok ? '已撤回' : '失败：' + d.recallResult.error}</div>}
        </div>
      </div>
    )

    const sectionEvents = (
      <div className="gec-card">
        <div className="gec-head">
          <div className="gec-title"><Ico icon="logs" size={16} /> 群进退事件记录</div>
          <div className="gec-head-actions">
            <button className="btn mini" onClick={ctx.toggleShowAllEvents} disabled={d.loadingEvents}>{d.eventsShowAll ? '全部（本账号）' : '仅当前机器人'}</button>
            <button className="btn mini" onClick={ctx.refreshEvents} disabled={d.loadingEvents}><Ico icon="refresh" size={13} /> {d.loadingEvents ? '加载中…' : '刷新'}</button>
          </div>
        </div>
        {d.eventsHint && <div className="gec-hint">{d.eventsHint}</div>}
        <div className="gec-filters">
          <span className="gec-filters-label">筛选：</span>
          {EVENT_FILTERS.map(f => <button key={f.key} className={'gec-chip' + (d.eventFilter === f.key ? ' active' : '')} onClick={() => ctx.setEventFilter(f.key)}>{f.label}</button>)}
          <span className="gec-stat">当前 {d.events.length} 条 / 总 {d.eventsFilteredTotal} 条 · 本进程 {d.eventsRawTotal} 条</span>
        </div>
        {d.events.length === 0 && (
          <div className="gec-empty">
            <div><b>暂无群事件记录。</b>这份列表只读本进程已收到的事件，不会去调平台接口。</div>
            <ol>
              <li>QQ 开放平台 → 机器人 → 事件订阅：勾选「群成员增加 / 减少」等 Intents，并确认沙箱白名单里有该群。</li>
              <li>完全退出并重启 BOTbuddy 客户端与后端，让网关重新建连；确认「群列表」里已出现该群。</li>
              <li>在群里 @ 机器人发一条消息（如「帮助」），或让成员真实加入 / 退出一次，再点上方「刷新」。</li>
            </ol>
            <button className="btn mini" onClick={ctx.diagEvents}>查看链路诊断</button>
            <div className="gec-diagnose">本进程已收到事件 {(d.groupDiag && d.groupDiag.event && d.groupDiag.event.total) || 0} 条，其中群事件 {(d.groupDiag && d.groupDiag.event && d.groupDiag.event.groupEvents) || 0} 条；网关：{(d.groupDiag && d.groupDiag.gateway) ? d.groupDiag.gateway.state : '未启动'}。{d.groupDiag && d.groupDiag.hint ? ('　' + d.groupDiag.hint) : ''}</div>
          </div>
        )}
        {d.events.length > 0 && (
          <div className="gec-list">
            {d.events.map((ev: any, i: number) => (
              <div className="gec-row" key={ev._id || i}>
                <div className="gec-row-main">
                  <div className="gec-row-top">
                    {!!ev.avatar && <img className="gec-avatar" src={ev.avatar} alt="" onError={ctx.onEventAvatarError} />}
                    <span className={'gec-badge t-' + ev.type}>{ev._typeLabel || ev.type}</span>
                    <span className="gec-gname">{ev._gname || '未命名群'}</span>
                    {ev._mname && <span className="gec-mname">{ev._mname}</span>}
                    {ev.memberNickname && ev.memberNickname !== ev.nickname && <span className="gec-tag">群内昵称 {ev.memberNickname}</span>}
                    {ev._unionGroup && <span className="gec-tag">跨应用群</span>}
                    {ev._roleTag && <span className="gec-tag">{ev._roleTag}</span>}
                    {ev._detail && <span className="gec-tag">{ev._detail}</span>}
                  </div>
                  {ev.content && <div className="gec-content">{ev.content}</div>}
                  <div className="gec-detail">群 {ev._groupShort || '—'} · 来源 {ev.source === 'group_messages' ? 'WS 网关' : 'Webhook'}{ev.msgId ? (' · msg_id ' + String(ev.msgId).slice(0, 10) + '…') : ''}{ev.msgId && <button className="link" onClick={() => ctx.copyMsgId(ev.msgId)}>复制 msg_id</button>}</div>
                </div>
                <div className="gec-time">{ev.time || '--'}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    )

    const sectionWelcome = (
      <div className="card">
        <div className="gec-note">欢迎词是<b>本地配置</b>（按账号 + 机器人 + 群隔离），可新增 / 修改 / 删除。入群自动下发需网关侧接线，此处不做「保存即已发送」的假承诺。</div>
        <div className="field"><label>目标群</label>
          <select value={d.groupPickerList.findIndex((p: any) => p.id === d.welcomeForm.groupId)} onChange={ctx.onWelcomeGroupPick}>
            <option value={-1}>请选择</option>{d.groupPickerList.map((p: any, i: number) => <option key={p.id} value={i}>{p.name}</option>)}</select></div>
        <textarea placeholder="欢迎词内容" value={d.welcomeForm.welcomeText} onChange={ctx.onWelcomeTextInput} />
        <div className="btn-row"><button onClick={ctx.saveWelcome} disabled={d.welcomeSaving}>{d.welcomeSaving ? '保存中…' : '保存欢迎词'}</button><button className="link" onClick={() => ctx.editWelcome({})}>清空表单</button></div>
        <div style={{ marginTop: 14 }}>
          {d.loadingWelcomes && <div>加载中…</div>}
          {!d.loadingWelcomes && d.welcomes.length === 0 && <div className="empty">暂无欢迎词，先在上方选择群并填写内容</div>}
          {d.welcomes.map((w: any, i: number) => (
            <div key={i} className="list-item"><b>{w._groupName}</b> · {w.welcomeText || '(空)'} · {w.enabled === false ? '已停用' : '启用'}
              <button className="link" onClick={() => ctx.editWelcome(w)}>编辑</button>
              <button className="link" onClick={() => ctx.deleteWelcome(String(w.groupOpenid || w.groupId || ''))}>删除</button></div>
          ))}
        </div>
      </div>
    )

    const content: any = {
      list: sectionList, info: sectionInfo, members: sectionMembers, settings: sectionSettings,
      messages: sectionMessages, events: sectionEvents, welcome: sectionWelcome
    }

    return (
      <div className="page-group gmg-layout">
        <h2>群管理</h2>
        <div className="gmg-body">
          <aside className="gmg-side">
            <div className="gmg-target">
              <Ico icon="group" size={14} />
              <span>操作目标群：<b>{d.selectedGroupName || '未选择'}</b></span>
              {d.selectedGroupId && <button className="link" onClick={() => ctx.copyGroupOpenid(d.selectedGroupId)}>复制 OpenID</button>}
            </div>
            <nav className="gmg-nav">
              {SECTIONS.map(s => (
                <button key={s.key} className={'gmg-nav-item' + (d.activeSection === s.key ? ' active' : '')} data-key={s.key} onClick={ctx.onSection}>
                  <Ico icon={s.icon} size={16} /><span>{s.label}</span>
                </button>
              ))}
            </nav>
          </aside>
          <main className="gmg-main">
            {content[d.activeSection] || sectionList}
          </main>
        </div>
      </div>
    )
  }
})
