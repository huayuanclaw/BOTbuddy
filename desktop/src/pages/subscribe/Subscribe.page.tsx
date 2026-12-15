import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav, setLastTarget, targetFromQuery } from './shared'
import {
  SUB_TARGET_TYPES, SUB_TYPE_LABELS, SUB_TYPE_ICONS, SUB_TABS,
  DIGEST_TEMPLATES, QUICK_PLATFORM, QUICK_UID_MAX,
  CHANNEL_TIP, CHANNEL_EMPTY_TIP,
  normalizeChannels, channelPickerView, extractQuickUid,
  normalizeQuickUid, quickUidError, countByType, quickFirstMissing, mergeDigestTpls,
  withAllOption
} from './subscribeConfig'
import { Ico } from '@/components/Icon'
import './subscribe.css'

/**
 * 订阅中心（2026-11-19 精简：入口块下线，导航统一走左侧栏 SubNav）
 * ------------------------------------------------------------------
 * 层级：
 *   ① header（标题 + 「+ 添加」= 展开并滚到快捷订阅面板，不跳页）
 *   ② 推送目标：类型 → 频道两级（Guild / 子频道）或群 / 私聊单级 → 错误 / 提示
 *   ③ 快捷订阅折叠面板（默认展开）④ 类型切换页签  ⑤ 订阅列表  ⑥ 空 / 加载态
 *   ⑦ 文章源设置弹窗  ⑧ 每日汇总模板弹窗（6 选 1 + 真实预览）
 *   （原「两行式入口 + 功能分组」与左侧栏重复，已整块下线：
 *     公众号/关键词/定时推送/每日早报走左侧栏，链接解析在后台管理侧栏。
 *     子页目标上下文由 shared.tsx 的 getLastTarget 本地记忆承接，不再拼 query。）
 *
 * 🚨 归属只按 botAppId：列表 / 添加 / 改配置全部走既有 action，本页不直连数据库、不猜机器人。
 * 🚨 群与频道必须用不同字段查（后端 targetSubs 已实现「字段粗筛 + 归一化精筛」）。
 * 🚨 频道两级真值存 id、下标只做展示；所有目标变更统一走 setWithDerived，避免派生值漏刷。
 */
export const SubscribePage = Page({
  name: 'subscribe',
  data: {
    loading: true,
    msg: '', msgType: 'info',

    // ── ① 推送目标 ──
    groups: [] as any[],
    channels: [] as any[],       // normalizeChannels 之后：本机器人可主动推送的子频道
    c2cUsers: [] as any[],       // 私聊用户候选（c2c_history 里真说过话的人）
    guilds: [] as any[],         // 两级联动第一级（Guild）
    subNames: [] as any[],       // 当前 Guild 下的子频道
    subDisabled: false,
    tType: 'group',              // 'group' | 'channel' | 'c2c'
    tId: '',                     // 群目标真值
    c2cId: '',                   // 私聊目标真值（openid）
    guildId: '',                 // 频道目标第一级真值
    channelId: '',               // 频道目标第二级真值
    groupError: '',
    channelError: '',
    c2cError: '',
    hiddenChannelCount: 0,       // 被「不可推类型」过滤掉的数量（如实提示，不静默隐藏）

    // ── ② 动态订阅列表 ──
    subscribes: [] as any[],
    filteredSubscribes: [] as any[],
    currentTab: 'all',
    counts: { all: 0, bilibili: 0, weibo: 0, wechatMp: 0 },

    // ── ③ 快捷订阅（只保留 B站；微博/公众号表单已下线，存量数据仍可管理）──
    kbOpen: true,
    quickType: 'bilibili',
    quickUid: '',
    quickUidError: '',
    quickName: '',
    quickNameAuto: false,
    quickFace: '',
    quickNeedName: false,
    quickResolving: false,
    quickBusy: false,
    quickHint: '',

    // ── ④ 文章源设置弹窗 ──
    mpCfgOpen: false,
    mpCfgBase: '',
    mpCfgToken: '',
    mpCfgHasToken: false,
    mpCfgEnabled: true,
    mpCfgBusy: false,
    mpCfgHint: '',
    mpCfgLoaded: false,

    // ── ⑤ 每日汇总模板弹窗 ──
    tplOpen: false,
    tplSubId: '',
    tplKey: 'plain',
    tplList: DIGEST_TEMPLATES.slice() as any[],
    tplPreview: '',
    tplFrom: '',
    tplEmpty: false,
    tplBusy: false,
    tplSaving: false,
    tplHint: ''
  },

  onLoad(query: any) {
    const t = targetFromQuery(query || {})
    this.setData({
      tType: t.pushTargetType,
      tId: t.pushTargetType === 'group' ? t.pushTargetId : '',
      c2cId: t.pushTargetType === 'c2c' ? t.pushTargetId : '',
      guildId: '',
      channelId: t.pushTargetType === 'channel' ? t.pushTargetId : ''
    })
    this.loadTargets()
    this.loadTpls()
  },

  // 桌面端切页 = 组件卸载后重建（page-runtime 的 onShow 只在挂载跑一次），
  // 因此这里不再额外定义 onShow 重复拉列表：loadTargets 完成后统一触发 loadSubscribes。

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  /** 所有目标变更的唯一入口：一次 setData 把两级派生值一起算好，杜绝「先读后写」时序坑。 */
  setWithDerived(patch: any, cb?: () => void) {
    const d = this.data
    const nextType = patch.tType !== undefined ? patch.tType : d.tType
    const nextChans = patch.channels !== undefined ? patch.channels : d.channels
    const nextGuildId = patch.guildId !== undefined ? patch.guildId : d.guildId
    const nextChannelId = patch.channelId !== undefined ? patch.channelId : d.channelId
    const v = channelPickerView(nextChans, nextGuildId, nextChannelId,
      { autoSoleGuild: true, autoFirst: true })
    this.setData({
      ...patch,
      guilds: v.guilds,
      guildId: nextType === 'channel' ? v.guildId : '',
      channelId: nextType === 'channel' ? v.channelId : '',
      subNames: v.subs.map(s => ({ id: s.id, name: s.name })),
      subDisabled: v.subDisabled
    }, cb)
  },

  /** 当前推送目标真值：频道取 channelId，私聊取 c2cId，群取 tId。列表查询与入口跳转都只认它。 */
  curTarget(): any {
    const d = this.data
    if (d.tType === 'channel') {
      const c = (d.channels || []).filter((x: any) => x.id === d.channelId)[0]
      return c ? { type: 'channel', id: c.id, label: c.name || c.label || c.id } : null
    }
    if (d.tType === 'c2c') {
      const u = (d.c2cUsers || []).filter((x: any) => x.id === d.c2cId)[0]
      return u ? { type: 'c2c', id: u.id, label: u.name } : null
    }
    const g = (d.groups || []).filter((x: any) => x.id === d.tId)[0]
    return g ? { type: 'group', id: g.id, label: g.name || '未命名群' } : null
  },

  targetText(): string {
    const t = this.curTarget()
    return t ? t.label : '（先在上方选目标）'
  },

  async loadTargets() {
    this.setData({ loading: true, groupError: '', channelError: '', c2cError: '' })
    const [g, c, p] = await Promise.all([
      call('group/list', {}).catch(() => null),
      call('channel/list', {}).catch(() => null),
      call('task/c2c_targets', {}).catch(() => null)
    ])

    // 群：后端 group/list 直接返回数组（shared.tsx 同口径）
    let groups: any[] = []
    let groupError = ''
    if (g && g.ok) {
      const raw = Array.isArray(g.data) ? g.data : ((g.data && g.data.list) || [])
      groups = (Array.isArray(raw) ? raw : [])
        .filter(x => x && x.alive !== false && (x.groupId || x.groupOpenid || x.id))
        .map(x => ({
          id: String(x.groupId || x.groupOpenid || x.id),
          name: String(x.name || '未命名群'),
          memberCount: Number(x.memberCount || x.member_count || 0)
        }))
      if (!groups.length) groupError = '暂无可用群，请先在「群管理」里同步群列表'
    } else groupError = (g && g.message) || '加载群列表失败'

    // 子频道：只留可主动推送类型（文字 0 / 论坛 10007），过滤掉的数量要如实说出来
    let channels: any[] = []
    let hiddenChannelCount = 0
    let channelError = ''
    if (c && c.ok) {
      const raw = (c.data && c.data.list) || []
      const all = (Array.isArray(raw) ? raw : []).filter(x => x && x.id && x.guildId && String(x.type) !== 'guild')
      channels = normalizeChannels(raw)
      hiddenChannelCount = Math.max(0, all.length - channels.length)
      if (!channels.length) channelError = CHANNEL_EMPTY_TIP
    } else channelError = (c && c.message) || '加载频道列表失败'

    // 私聊候选：只有真给机器人发过消息的人才会出现（网关镜像的 c2c_history）
    let c2cUsers: any[] = []
    let c2cError = ''
    if (p && p.ok) {
      c2cUsers = (Array.isArray(p.data) ? p.data : [])
        .filter(x => x && x.id)
        .map(x => ({ id: String(x.id), name: String(x.name || ('QQ用户·' + String(x.id).slice(-4))) }))
      if (!c2cUsers.length) c2cError = '暂无私聊用户：请先给机器人发一条私聊消息，再来订阅'
    } else c2cError = (p && p.message) || '加载私聊用户失败'

    // 群 / 私聊各前置一个「全部」虚拟项（动态展开，非快照）；频道不支持「全部」。
    // 🚨 计数/错误提示/自动选择仍按**真实群**判断，不把「全部」当成真实目标统计。
    const groupOpts = withAllOption(groups, 'group')
    const c2cOpts = withAllOption(c2cUsers, 'c2c')
    const patch: any = {
      groups: groupOpts, channels, c2cUsers: c2cOpts, hiddenChannelCount,
      groupError, channelError, c2cError, loading: false
    }
    // 只有一个真实候选时自动选上；多个强制用户确认，绝不悄悄替用户选一个
    if (this.data.tType === 'group' && !this.data.tId && groups.length === 1) patch.tId = groups[0].id
    if (this.data.tType === 'c2c' && !this.data.c2cId && c2cUsers.length === 1) patch.c2cId = c2cUsers[0].id
    this.setWithDerived(patch, () => this.loadSubscribes())
  },

  async loadSubscribes() {
    const t = this.curTarget()
    if (!t) {
      this.setData({
        loading: false, subscribes: [], filteredSubscribes: [], counts: countByType([])
      })
      return
    }
    this.setData({ loading: true })
    const r = await call('subscribe/list', { pushTargetType: t.type, pushTargetId: t.id })
    const list = (r && r.ok && r.data && r.data.list) || []
    const counts = countByType(list)
    const tab = this.data.currentTab
    this.setData({
      subscribes: list,
      counts,
      filteredSubscribes: tab === 'all' ? list : list.filter((s: any) => s.type === tab),
      loading: false
    })
    if (r && !r.ok) this.say('订阅列表加载失败：' + (r.message || ''), 'error')
  },

  // ── 目标选择器事件 ──
  pickTargetType(e: any) {
    const v = String(e.target.value || '')
    const t = v === 'channel' ? 'channel' : (v === 'c2c' ? 'c2c' : 'group')
    this.setWithDerived({
      tType: t, currentTab: 'all',
      subscribes: [], filteredSubscribes: [], counts: countByType([])
    }, () => this.loadSubscribes())
  },
  pickTarget(e: any) {
    const id = String(e.target.value || '')
    setLastTarget({ pushTargetType: 'group' as any, pushTargetId: id, label: '' })
    this.setData({ tId: id }, () => this.loadSubscribes())
  },
  pickC2C(e: any) {
    const id = String(e.target.value || '')
    setLastTarget({ pushTargetType: 'c2c', pushTargetId: id, label: '' })
    this.setData({ c2cId: id }, () => this.loadSubscribes())
  },
  pickGuild(e: any) {
    // 换 Guild 后清空子频道，channelPickerView 的 autoFirst 会带出该 Guild 第一个子频道
    this.setWithDerived({ guildId: String(e.target.value || ''), channelId: '' }, () => this.loadSubscribes())
  },
  pickChannel(e: any) {
    const id = String(e.target.value || '')
    const t: any = { pushTargetType: 'channel', pushTargetId: id, label: '' }
    setLastTarget(t)
    this.setWithDerived({ channelId: id }, () => this.loadSubscribes())
  },

  // ── 页签 / 列表操作 ──
  switchTab(e: any) {
    this.setData({ currentTab: e.currentTarget.dataset.tab }, () => this.filterSubscribes())
  },
  filterSubscribes() {
    const list = this.data.subscribes || []
    const tab = this.data.currentTab
    this.setData({ filteredSubscribes: tab === 'all' ? list : list.filter((s: any) => s.type === tab) })
  },
  async toggleSubscribe(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('subscribe/toggle', { id }, '切换中...')
    if (r && r.ok) this.loadSubscribes()
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },
  async deleteSubscribe(e: any) {
    const id = e.currentTarget.dataset.id
    const box = await wx.showModal({ title: '确认取消订阅', content: '确定要取消这个订阅吗？' })
    if (!box || !box.confirm) return
    const r: any = await callAuto('subscribe/delete', { id }, '删除中...')
    if (r && r.ok) { this.say(r.message || '已取消', 'success'); this.loadSubscribes() }
    else this.say('取消失败：' + ((r && r.message) || ''), 'error')
  },

  // ── ④ 快捷订阅面板 ──
  toggleKeypad() { this.setData({ kbOpen: !this.data.kbOpen }) },
  openQuickAdd() {
    this.setData({ kbOpen: true }, () => {
      try {
        const el: any = document.querySelector('.subc-kb-card')
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } catch {
        // 滚动只是增强能力：失败时如实落到提示行，绝不静默吞错
        this.setData({ quickHint: '面板已展开，可直接在下方填写 UID' })
      }
    })
  },
  onQuickUidInput(e: any) { this.applyQuickUid(e.target.value, '') },
  applyQuickUid(raw: any, hint: string) {
    const n = normalizeQuickUid(raw)
    this.setData({
      quickUid: n.uid,
      quickUidError: n.truncated ? ('UID 最多 ' + QUICK_UID_MAX + ' 位，已自动截断') : quickUidError(n.uid),
      quickName: '', quickNameAuto: false, quickFace: '',
      quickHint: hint || ''
    })
  },
  onQuickNameInput(e: any) { this.setData({ quickName: String(e.target.value || '').trim() }) },
  onQuickClear() {
    this.setData({
      quickUid: '', quickUidError: '', quickName: '', quickNameAuto: false,
      quickFace: '', quickNeedName: false, quickHint: ''
    })
  },
  onQuickFaceErr() { this.setData({ quickFace: '' }) },

  async onQuickPaste() {
    let raw = ''
    try { raw = String((await navigator.clipboard.readText()) || '').trim() }
    catch { raw = '' }
    if (!raw) { this.setData({ quickHint: '剪贴板是空的（或没有读取权限）：请先复制主页链接，或直接填纯数字 UID' }); return }
    const hit = extractQuickUid(raw)
    if (!hit) { this.setData({ quickHint: '没能从剪贴板里认出 UID：请在输入框里直接填纯数字 UID' }); return }
    if (hit.isFeed) {
      // 微博入口已下线，聚合源地址不再自动切换 ⇒ 如实提示而不是静默忽略
      this.setData({ quickHint: '微博订阅已下线，聚合源地址暂时用不上了；公众号文章请走左侧栏「公众号」页' })
      return
    }
    const type = hit.type || this.data.quickType
    this.setData({ quickType: type, quickNeedName: type === 'weibo' })
    const label = type === 'bilibili' ? 'B站 UID ' : '微博 UID '
    this.applyQuickUid(hit.uid, '已提取 ' + label + hit.uid + (type === 'weibo' ? '（微博需手填名称）' : ''))
    if (type === 'bilibili') this.onQuickResolve()   // 顺手取昵称，少点一次
  },

  async onQuickResolve() {
    if (this.data.quickResolving) return
    const type = this.data.quickType
    const uid = String(this.data.quickUid || '').trim()
    if (!uid) { this.setData({ quickHint: '请先输入 UID' }); return }
    if (type === 'weibo') {
      this.setData({ quickNeedName: true, quickHint: '微博接口需登录态：昵称请手填；博主动态同样无法自动抓取' })
      return
    }
    if (!/^\d+$/.test(uid)) {
      this.setData({ quickUidError: 'B站 UID 应为纯数字', quickNeedName: true })
      return
    }
    this.setData({ quickResolving: true, quickHint: '' })
    const r = await call('subscribe/resolve', { type, uid })
    if (r && r.ok && r.data && r.data.resolved) {
      this.setData({
        quickResolving: false, quickName: String(r.data.name || ''), quickNameAuto: true,
        quickFace: String(r.data.face || ''), quickNeedName: false,
        quickHint: '已识别：' + String(r.data.name || '')
      })
    } else {
      this.setData({
        quickResolving: false, quickNeedName: true,
        quickHint: ((r && r.message) || '未能自动识别') + ' ⇒ 请手动填写名称'
      })
    }
  },

  async submitQuickSubscribe() {
    if (this.data.quickBusy) return
    const t = this.curTarget()
    const type = this.data.quickType
    const uid = String(this.data.quickUid || '')
    const missing = quickFirstMissing({
      targetType: this.data.tType, target: t, uid, type,
      name: this.data.quickName,
      groupCount: (this.data.groups || []).length,
      channelCount: (this.data.channels || []).length,
      c2cCount: (this.data.c2cUsers || []).length
    })
    if (missing) { this.setData({ quickHint: String(missing) }); return }
    this.setData({ quickBusy: true, quickHint: '' })
    // 契约：pushTargetType + pushTargetId 是唯一目标字段；群额外带 groupId/groupName
    const payload = {
      pushTargetType: t.type,
      pushTargetId: t.id,
      pushTargetLabel: t.label || '',
      groupId: t.type === 'group' ? t.id : '',
      groupName: t.type === 'group' ? (t.label || '') : '',
      userOpenid: t.type === 'c2c' ? t.id : '',
      userNickname: t.type === 'c2c' ? (t.label || '') : '',
      uid, name: String(this.data.quickName || '').trim(), type
    }
    const r: any = await callAuto(type === 'bilibili' ? 'subscribe/add_bili' : 'subscribe/add_weibo', payload, '订阅中...')
    this.setData({ quickBusy: false })
    if (r && r.ok) {
      this.setData({
        quickUid: '', quickUidError: '', quickName: '', quickNameAuto: false,
        quickFace: '', quickNeedName: false, quickHint: (r.message || '订阅成功')
      })
      this.loadSubscribes()
    } else this.setData({ quickHint: ((r && r.message) || '订阅失败，请检查 ID') })
  },

  // ── ⑤ 文章源设置弹窗 ──
  async loadMpCfg() {
    const r = await call('subscribe/wechatmp_cfg_get', {})
    const c = (r && r.data && r.data.cfg) || null
    this.setData({
      mpCfgLoaded: true,
      mpCfgBase: c ? String(c.baseUrl || '') : '',
      mpCfgHasToken: !!(c && c.hasToken),
      mpCfgEnabled: c ? c.enabled !== false : true,
      mpCfgToken: ''   // 令牌永不回显（云端只给掩码），留空 = 保存时不改动
    })
  },
  openMpCfg() {
    this.setData({ mpCfgOpen: true, mpCfgHint: '' })
    if (!this.data.mpCfgLoaded) this.loadMpCfg()
  },
  closeMpCfg() { this.setData({ mpCfgOpen: false }) },
  noop() { /* 遮罩吃掉穿透点击 */ },
  onMpCfgBaseInput(e: any) { this.setData({ mpCfgBase: String(e.target.value || '').trim() }) },
  onMpCfgTokenInput(e: any) { this.setData({ mpCfgToken: String(e.target.value || '') }) },
  async saveMpCfg() {
    if (this.data.mpCfgBusy) return
    const base = String(this.data.mpCfgBase || '').trim().replace(/\/+$/, '')
    if (base && !/^https?:\/\//i.test(base)) {
      this.setData({ mpCfgHint: '服务地址要以 http:// 或 https:// 开头' })
      return
    }
    this.setData({ mpCfgBusy: true, mpCfgHint: '' })
    const r: any = await callAuto('subscribe/wechatmp_cfg_set', {
      baseUrl: base,
      token: this.data.mpCfgToken,
      enabled: this.data.mpCfgEnabled !== false
    }, '保存中...')
    this.setData({ mpCfgBusy: false })
    if (r && r.ok) {
      const c = (r.data && r.data.cfg) || {}
      this.setData({ mpCfgHasToken: !!c.hasToken, mpCfgToken: '', mpCfgOpen: false })
      this.say(base ? '文章源已保存：到公众号首页右上「订阅管理 · 文章源」里查看与配置' : '已清空文章源（公众号账号搜索与手动添加入口暂未开放）', 'success')
    } else this.setData({ mpCfgHint: ((r && r.message) || '保存失败') })
  },

  // ── ⑥ 每日汇总模板弹窗（6 选 1 + 云端真实预览）──
  async loadTpls() {
    const r = await call('subscribe/digest_tpls', {})
    this.setData({ tplList: mergeDigestTpls(r && r.data && r.data.list) })
  },
  openDigestTpl(e: any) {
    const ds = e.currentTarget.dataset
    const id = String(ds.id || '')
    const cur = String(ds.tpl || 'plain')
    if (!id) return
    const list = this.data.tplList || DIGEST_TEMPLATES
    const hit = list.filter((t: any) => t.key === cur)[0]
    this.setData({
      tplOpen: true, tplSubId: id, tplKey: hit ? hit.key : 'plain',
      tplPreview: '', tplFrom: '', tplEmpty: false, tplHint: ''
    })
    this.loadDigestPreview(false)
  },
  closeDigestTpl() { this.setData({ tplOpen: false, tplBusy: false, tplSaving: false }) },
  onTplPick(e: any) {
    const key = String(e.currentTarget.dataset.key || 'plain')
    if (key === this.data.tplKey) return
    this.setData({ tplKey: key })
    this.loadDigestPreview(false)
  },
  onTplPreviewLive() { if (!this.data.tplBusy) this.loadDigestPreview(true) },
  async loadDigestPreview(live: boolean) {
    if (!this.data.tplSubId) return
    this.setData({ tplBusy: true, tplHint: '' })
    const r = await call('subscribe/digest_preview', {
      subId: this.data.tplSubId, digestTpl: this.data.tplKey, live: !!live
    })
    const x = (r && r.data) || {}
    if (r && r.ok) {
      const empty = !!x.empty
      this.setData({
        tplBusy: false, tplEmpty: empty,
        tplFrom: String(x.from || ''),
        tplPreview: String(x.plain || x.markdown || ''),
        tplHint: empty
          ? String(x.hint || '还没有攒到待发内容')
          : (x.from === 'live' ? '已用源里最新的 ' + (x.count || 0) + ' 篇渲染' : '')
      })
    } else {
      this.setData({
        tplBusy: false, tplEmpty: true, tplPreview: '', tplFrom: '',
        tplHint: ((r && r.message) || '预览失败')
      })
    }
  },
  async saveDigestTpl() {
    if (this.data.tplSaving) return
    if (!this.data.tplSubId) return
    const list = this.data.tplList || DIGEST_TEMPLATES
    const meta = list.filter((t: any) => t.key === this.data.tplKey)[0] || list[0]
    this.setData({ tplSaving: true })
    const r: any = await callAuto('subscribe/digest_tpl_set', {
      subId: this.data.tplSubId, digestTpl: this.data.tplKey
    }, '保存中...')
    this.setData({ tplSaving: false, tplOpen: false })
    if (r && r.ok) { this.say('已切换为「' + (meta ? meta.name : this.data.tplKey) + '」', 'success'); this.loadSubscribes() }
    else this.say('模板保存失败：' + ((r && r.message) || ''), 'error')
  },

  render(ctx: any) {
    const d = ctx.data
    const t = ctx.curTarget()
    const hasTarget = !!(t && t.id)
    const targetText = ctx.targetText()
    const options: any[] = d.tType === 'channel' ? d.channels : d.groups
    const counts = d.counts || countByType([])
    const tabs = (SUB_TABS || []).filter((x: any) => !x.onlyIfData || (counts[x.key] || 0) > 0)
    const list = d.filteredSubscribes || []
    const tip = d.tType === 'channel' ? CHANNEL_TIP : ''
    const hiddenTip = d.hiddenChannelCount > 0
      ? ('已隐藏 ' + d.hiddenChannelCount + ' 个不支持主动推送的子频道（QQ 只支持「文字」与「论坛」两类）')
      : ''

    return (
      <div className="subc-page">
        {/* ① 顶部：标题 + 「+ 添加」= 展开并滚到快捷订阅面板（不跳不存在的 add 页） */}
        <div className="subc-header">
          <div className="subc-t-head"><span className="subc-sig" /><h2>订阅中心</h2></div>
          <button className="subc-add-btn" onClick={ctx.openQuickAdd}>+ 添加</button>
        </div>
        {/* 页头两行说明：与其他四个子页统一形态，切换左侧栏时头部不跳变 */}
        <BriefNote tone="info">
          <span className="subnav-hint-line">先在上方选好推送目标（群 / 频道 / 私聊），点「+ 添加」或在快捷订阅里粘贴主页链接一键订阅。</span>
          <span className="subnav-hint-line">公众号 / 关键词 / 定时推送 / 每日早报在左侧栏切换；列表里可随时启停或取消订阅。</span>
        </BriefNote>

        {/* 订阅中心子页导航：左侧栏布局（children=本页内容，桌面端等价参考页顶部 nav-scroll） */}
        <SubNav active="/subscribe">

        {d.msg && (
          <div className={'subc-msg ' + (d.msgType === 'error' ? 'is-err' : (d.msgType === 'success' ? 'is-ok' : ''))}>
            <span>{d.msg}</span>
            <button className="subc-msg-close" onClick={ctx.clearMsg}><Ico icon="close" size={12} /></button>
          </div>
        )}
        {d.loading && <div className="subc-loading">正在加载该目标下的订阅…</div>}

        {/* ② 推送目标：类型 → 频道两级 / 群单级 → 错误与提示 */}
        <div className="subc-picker">
          <span className="subc-gp-label"><Ico icon="send" size={15} />推送目标</span>
          <select className="subc-select" value={d.tType} onChange={ctx.pickTargetType}>
            {SUB_TARGET_TYPES.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>

        {d.tType === 'channel' ? (
          <React.Fragment>
            <div className="subc-picker">
              <span className="subc-gp-label"><Ico icon="channel" size={15} />频道</span>
              <select className="subc-select" value={d.guildId} onChange={ctx.pickGuild}>
                <option value="">选择频道</option>
                {(d.guilds || []).map((g: any) => <option key={g.id} value={g.id}>{g.label}</option>)}
              </select>
            </div>
            <div className="subc-picker">
              <span className="subc-gp-label subc-gp-label-sub">↳ 子频道</span>
              <select className="subc-select" value={d.channelId} onChange={ctx.pickChannel} disabled={d.subDisabled}>
                <option value="">{hasTarget ? targetText : (d.subDisabled ? '请选择子频道' : '请选择子频道')}</option>
                {(d.subNames || []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          </React.Fragment>
        ) : d.tType === 'c2c' ? (
          <div className="subc-picker">
            <span className="subc-gp-label"><Ico icon="group" size={15} />私聊用户</span>
            <select className="subc-select" value={d.c2cId} onChange={ctx.pickC2C} disabled={!d.c2cUsers.length}>
              <option value="">{hasTarget ? targetText : (d.c2cUsers.length ? '请选择私聊用户' : '暂无私聊用户')}</option>
              {(d.c2cUsers || []).map((u: any) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="subc-picker">
            <span className="subc-gp-label"><Ico icon="group" size={15} />目标群</span>
            <select className="subc-select" value={d.tId} onChange={ctx.pickTarget} disabled={!d.groups.length}>
              <option value="">{hasTarget ? targetText : (d.groups.length ? '请选择目标群' : '正在加载群…')}</option>
              {(d.groups || []).map((g: any) => (
                <option key={g.id} value={g.id}>{g.name}（{g.memberCount}人）</option>
              ))}
            </select>
          </div>
        )}
        {(d.tType === 'channel' ? d.channelError : (d.tType === 'c2c' ? d.c2cError : d.groupError))
          ? <div className="subc-gp-err"><Ico icon="alert" size={14} />{d.tType === 'channel' ? d.channelError : (d.tType === 'c2c' ? d.c2cError : d.groupError)}</div>
          : (hiddenTip || tip)
            ? <div className="subc-gp-hint"><Ico icon="infoCircle" size={14} />{hiddenTip || tip}</div>
            : null}

        {/* ③ 快捷订阅：折叠面板，默认展开；只保留 B站（微博/公众号表单已下线） */}
        <div className="subc-kb-card">
          <div className="subc-kb-head" onClick={ctx.toggleKeypad}>
            <span className="subc-kb-icon"><Ico icon="bolt" size={17} /></span>
            <div className="subc-kb-head-text">
              <span className="subc-kb-title">快捷订阅</span>
              <span className="subc-kb-sub">
                {d.kbOpen ? '填 UID 或粘贴主页链接，一键订阅到上面选的目标' : '点这里展开，直接订阅'}
              </span>
            </div>
            <span className="subc-kb-caret">{d.kbOpen ? '▴' : '▾'}</span>
          </div>

          {d.kbOpen && (
            <div className="subc-kb-body">
              <div className="subc-kb-plats"><span className="on"><Ico icon={QUICK_PLATFORM.icon} size={14} />{QUICK_PLATFORM.label}</span></div>
              <div className="subc-kb-plat-tip">
                {d.quickType === 'bilibili' ? 'B站可自动识别昵称' : '微博：需手填名称，动态无法自动抓取'}
              </div>

              <div className="subc-kb-uid-row">
                <span className="subc-kb-uid-label">{d.quickType === 'bilibili' ? 'UP主 UID' : '博主 UID'}</span>
                <input
                  className="subc-input subc-kb-uid-input" value={d.quickUid}
                  placeholder="纯数字 UID" maxLength={QUICK_UID_MAX}
                  onChange={ctx.onQuickUidInput}
                />
                <button className="subc-kb-paste" onClick={ctx.onQuickPaste}><Ico icon="copy" size={13} />粘贴</button>
              </div>
              {d.quickUidError && <div className="subc-kb-err"><Ico icon="alert" size={13} />{d.quickUidError}</div>}

              {d.quickNameAuto && d.quickName && (
                <div className="subc-kb-preview">
                  {d.quickFace
                    ? <img className="subc-kb-face" src={d.quickFace} alt="" onError={ctx.onQuickFaceErr} />
                    : <span className="subc-kb-face-ph"><Ico icon="image" size={22} /></span>}
                  <div className="subc-kb-preview-txt">
                    <span className="subc-kb-preview-name">{d.quickName}</span>
                    <span className="subc-kb-preview-tag"><Ico icon="checkCircle" size={13} />已按 UID 自动识别</span>
                  </div>
                </div>
              )}
              {d.quickNeedName && (
                <div className="subc-kb-name-row">
                  <input className="subc-input" value={d.quickName} maxLength={24}
                    placeholder="未能识别 → 请手动填写名称" onChange={ctx.onQuickNameInput} />
                </div>
              )}

              <div className="subc-kb-ops">
                <button className="subc-kb-op" onClick={ctx.onQuickClear}>清空</button>
                <button className={'subc-kb-op' + (d.quickResolving ? ' is-busy' : '')} onClick={ctx.onQuickResolve} disabled={d.quickResolving}>
                  {d.quickResolving ? '识别中…' : <React.Fragment><Ico icon="search" size={13} />识别昵称</React.Fragment>}
                </button>
              </div>
              <button className={'subc-kb-submit' + (d.quickBusy ? ' is-busy' : '')}
                onClick={ctx.submitQuickSubscribe} disabled={d.quickBusy}>
                {d.quickBusy ? '订阅中…' : <React.Fragment><Ico icon="checkCircle" size={14} />订阅到本群</React.Fragment>}
              </button>
              {d.quickHint && <div className="subc-kb-hint">{d.quickHint}</div>}
              <div className="subc-kb-foot">
                <Ico icon="infoCircle" size={13} />UID 就在主页链接里：B站 space.bilibili.com/&lt;数字&gt;。复制主页链接后点「粘贴」，会自动提取 UID 并识别昵称。
                找单篇微信文章发到群，请走左侧栏「公众号」页的「搜文章 · 解析 · 发送」；公众号账号订阅入口暂未开放。
              </div>
            </div>
          )}
        </div>

        {/* ④ 类型切换页签（微博仅在有存量订阅时出现，保证旧数据仍可管理） */}
        <div className="subc-tabs">
          {tabs.map((tab: any) => (
            <button key={tab.key}
              className={'subc-tab' + (d.currentTab === tab.key ? ' active' : '')}
              data-tab={tab.key} onClick={ctx.switchTab}>
              {tab.icon && <Ico icon={tab.icon} size={13} />}{tab.label} ({counts[tab.key] || 0})
            </button>
          ))}
        </div>

        {/* ⑤ 订阅列表 / ⑥ 空状态 */}
        {list.length > 0 ? (
          <div className="subc-list">
            {list.map((s: any) => {
              const sid = s.id || s._id
              return (
                <div key={sid} className="subc-item">
                  <div className="subc-item-left">
                    <div className="subc-item-icon"><Ico icon={SUB_TYPE_ICONS[s.type] || 'subscribe'} size={20} /></div>
                    <div className="subc-item-info">
                      <div className="subc-item-name">{s.targetName || s.name || '（未命名）'}</div>
                      <div className="subc-item-id">{s.type === 'wechatMp' ? '标识: ' : 'ID: '}{s.targetId || s.uid}</div>
                      <div className="subc-item-type">
                        {SUB_TYPE_LABELS[s.type] || '订阅源'} · 推到{s.pushTargetTypeName || '群'}：{s.pushTargetLabel || '—'}
                      </div>
                      <div className={'subc-item-status' + (s.lastFeedError ? ' is-err' : '')}>
                        {s.pushStatusText || '—'}
                      </div>
                      {s.type === 'wechatMp' && s.lastFeedError && (
                        <button className="subc-item-fix" onClick={ctx.openMpCfg}><Ico icon="settings" size={13} />去配置文章源 ›</button>
                      )}
                      {s.type === 'wechatMp' && s.digest && (
                        <React.Fragment>
                          <div className="subc-item-mp">
                            <Ico icon="file" size={13} />每日汇总：{s.digestHour}:00 发 · 队列 {s.pendingCount || 0} 篇 · {s.digestTplName}
                          </div>
                          <button className="subc-item-tpl" data-id={sid} data-tpl={s.digestTpl || 'plain'}
                            onClick={ctx.openDigestTpl}><Ico icon="layers" size={13} />换模板 / 预览 ›</button>
                        </React.Fragment>
                      )}
                    </div>
                  </div>
                  <div className="subc-item-right">
                    <label className="subc-switch" title={s.enabled ? '点击暂停' : '点击启用'}>
                      <input type="checkbox" checked={!!s.enabled} data-id={sid} onChange={ctx.toggleSubscribe} />
                      <span className="subc-switch-track" />
                    </label>
                    <button className="subc-del" data-id={sid} onClick={ctx.deleteSubscribe} title="取消订阅"><Ico icon="close" size={12} /></button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="subc-empty">
            <div className="subc-empty-icon"><Ico icon="subscribe" size={30} /></div>
            <div className="subc-empty-title">暂无订阅</div>
            <div className="subc-empty-desc">
              {hasTarget ? '用上方「快捷订阅」订阅第一个 UP主 / 博主' : '请先在上方选择推送目标（群 / 频道 / 私聊）'}
            </div>
          </div>
        )}

        {/* ⑦ 文章源设置弹窗：令牌只上传、永不回显 */}
        {d.mpCfgOpen && (
          <div className="subc-mask" onClick={ctx.closeMpCfg}>
            <div className="subc-modal" onClick={ctx.noop}>
              <div className="subc-modal-t"><Ico icon="settings" size={16} />公众号文章源</div>
              <div className="subc-modal-d">
                填自建抓取服务（wechat-download-api 风格）的地址后，才能「搜号 + 拉文章」。不填也能订阅，但要改用该公众号的 RSS 地址。
                服务需常驻且已用公众号管理员微信扫码登录（登录态约 4 天过期，过期要重新扫码）。
              </div>
              <div className="subc-field"><label>服务地址</label>
                <input className="subc-input" value={d.mpCfgBase}
                  placeholder="https://wechat.example.com（留空＝只用 RSS）" onChange={ctx.onMpCfgBaseInput} />
              </div>
              <div className="subc-field"><label>访问令牌（可选）</label>
                <input className="subc-input" type="password" value={d.mpCfgToken}
                  placeholder={d.mpCfgHasToken ? '已保存过令牌，留空则不改动' : '可留空'} onChange={ctx.onMpCfgTokenInput} />
              </div>
              <div className="subc-modal-ops">
                <button className="subc-modal-op" onClick={ctx.closeMpCfg}>取消</button>
                <button className="subc-modal-op is-main" onClick={ctx.saveMpCfg} disabled={d.mpCfgBusy}>
                  {d.mpCfgBusy ? '保存中…' : <React.Fragment><Ico icon="cloud" size={14} />保存</React.Fragment>}
                </button>
              </div>
              {d.mpCfgHint && <div className="subc-modal-hint">{d.mpCfgHint}</div>}
            </div>
          </div>
        )}

        {/* ⑧ 每日汇总模板弹窗：6 选 1 + 云端同一条渲染函数的真实预览 */}
        {d.tplOpen && (
          <div className="subc-mask" onClick={ctx.closeDigestTpl}>
            <div className="subc-modal is-wide" onClick={ctx.noop}>
              <div className="subc-modal-t"><Ico icon="layers" size={16} />汇总模板</div>
              <div className="subc-modal-d">
                选一种排版，到点推送就长这样。预览由云端用与推送同一条渲染函数生成 —— 看到什么就发什么。
              </div>
              <div className="subc-tpl-grid">
                {(d.tplList || DIGEST_TEMPLATES).map((tpl: any) => (
                  <div key={tpl.key}
                    className={'subc-tpl-card' + (d.tplKey === tpl.key ? ' on' : '')}
                    data-key={tpl.key} onClick={ctx.onTplPick}>
                    <span className="subc-tpl-icon"><Ico icon={tpl.icon} size={18} /></span>
                    <span className="subc-tpl-name">{tpl.name}</span>
                    <span className="subc-tpl-desc">{tpl.desc}</span>
                  </div>
                ))}
              </div>
              <div className="subc-tpl-preview">
                <div className="subc-tpl-preview-hd">
                  <span className="subc-tpl-preview-t">
                    <Ico icon="search" size={13} />效果预览{d.tplFrom === 'live' ? '（真实最新）' : (d.tplFrom === 'queue' ? '（队列真实）' : '')}
                  </span>
                  <button className="subc-tpl-preview-act" onClick={ctx.onTplPreviewLive} disabled={d.tplBusy}>
                    {d.tplBusy ? '取中…' : <React.Fragment><Ico icon="refresh" size={13} />拉真实最新</React.Fragment>}
                  </button>
                </div>
                {!d.tplEmpty
                  ? <pre className="subc-tpl-preview-body">{d.tplPreview}</pre>
                  : <div className="subc-tpl-preview-empty">{d.tplHint || '还没有攒到待发内容'}</div>}
              </div>
              <div className="subc-modal-ops">
                <button className="subc-modal-op" onClick={ctx.closeDigestTpl}>取消</button>
                <button className="subc-modal-op is-main" onClick={ctx.saveDigestTpl} disabled={d.tplSaving}>
                  {d.tplSaving ? '保存中…' : <React.Fragment><Ico icon="cloud" size={14} />用这个模板</React.Fragment>}
                </button>
              </div>
              {d.tplHint && !d.tplEmpty && <div className="subc-modal-hint">{d.tplHint}</div>}
            </div>
          </div>
        )}
        </SubNav>
      </div>
    )
  }
})
