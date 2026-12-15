import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call } from '@/lib/api'
import { Icon } from '@/components/Icon'

// ── 官方文档入口（QQ 机器人开放平台）──────────────────────────────────
// 与 server/src/actions/dashboard.js 的 OFFICIAL_DOCS 同源；作为前端兜底，
// 后端 docs 到位时以后端为准。URL 全部经过官方文档站抓取校验（2026-12-02），
// 且命中 desktop/electron/qqplatform-guard.js 的腾讯白名单，openExternal 可安全打开。
const FALLBACK_DOCS = [
  { key: 'start', title: '启动接入', desc: '账号注册 / AppID·AppSecret 接入票据', url: 'https://bot.q.qq.com/wiki/develop/api-v2/' },
  { key: 'token', title: 'Access Token', desc: '获取凭证 / 有效期与刷新（官方已弃用静态 Token）', url: 'https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html' },
  { key: 'api', title: '接口调用说明', desc: '鉴权与调用规范', url: 'https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html' },
  { key: 'message', title: '消息收发', desc: '消息类型与收发接口', url: 'https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html' },
  { key: 'console', title: '开放平台控制台', desc: '创建机器人 / 事件订阅 / 回调配置', url: 'https://q.qq.com/qqbot/dashboard/' }
]

// 资源概览四张卡的标题（与 server/src/actions/dashboard.js#RESOURCE_META 同键）
const RESOURCE_META: any = {
  subscriptions: '订阅源',
  tasks: '定时任务',
  commands: '自定义命令',
  channels: '已知频道'
}

// 仪表盘页：布局对齐小程序 miniprogram/pages/dashboard/dashboard.js
// 结构：bot 标识卡 → HUD 状态条 → 可视化网格（今日消息/命令带迷你趋势、错误/模块带进度条）
//      → 紧凑 stat 行（活跃用户/群、群发群数、待处理）+ 资源概览四卡 → CTA → 明细弹窗。
// 数据来自 dashboard/overview + dashboard/active_list|modules|messages|commands|resources。
//
// 🚨 弹窗状态唯一真源：任何「打开 / 重置」都必须从这两个工厂取完整字段。
//    旧版 messagesModal 没有 events、commandsModal 没有 scenes，但 render 里写死
//    d.messagesModal.events.total / d.commandsModal.scenes.group ⇒ 一点卡片就
//    TypeError，React 整棵渲染树崩掉（症状：仪表盘点击没有反应）。
//    page 也必须初始化，否则「加载更多」会请求 page=NaN。
function emptyMessagesModal() {
  return {
    visible: false, loading: false, error: '', list: [], total: 0, allTotal: 0,
    hasMore: false, page: 1, scene: 'all', keyword: '',
    scenes: { group: 0, c2c: 0, channel: 0, other: 0 },
    events: { total: 0, byType: [] }
  }
}
function emptyCommandsModal() {
  return {
    visible: false, loading: false, error: '', list: [], total: 0, allTotal: 0,
    hasMore: false, page: 1, scene: 'all', cmd: '', keyword: '', commands: [],
    scenes: { group: 0, c2c: 0, channel: 0, other: 0 }
  }
}
// 资源明细弹窗状态唯一真源：字段缺一个，render 里的 d.resourcesModal.xxx 就会崩树
function emptyResourcesModal() {
  return {
    visible: false, type: '', title: '', loading: false, error: '', empty: false,
    list: [], total: 0, page: 1, hasMore: false
  }
}

export const DashboardPage = Page({
  name: 'dashboard',
  data: {
    loading: true,
    bot: null as any,
    stats: null as any,
    health: null as any,
    wsChip: null as any,
    wsDetail: null as any,
    wsModal: { visible: false } as any,
    viz: null as any,
    activeModal: { visible: false, type: '', title: '', loading: false, error: '', empty: false, list: [], total: 0, hasMore: false, page: 1 } as any,
    modulesModal: { visible: false, loading: false, error: '', list: [], enabledCount: 0, total: 0 } as any,
    messagesModal: emptyMessagesModal() as any,
    commandsModal: emptyCommandsModal() as any,
    // ── 增量扩展：接入诊断 / 资源概览 / 官方文档 / 快捷操作 ──
    checklist: [] as any,
    checklistIssues: 0 as number,
    resources: null as any,
    docs: FALLBACK_DOCS as any,
    checklistModal: { visible: false } as any,
    docsModal: { visible: false } as any,
    quickBusy: '' as string,
    // 资源概览四张卡的明细弹窗（与 activeModal 同一时序：先同步打开，再异步加载）
    resourcesModal: emptyResourcesModal() as any
  },

  onLoad() {
    this._load()
  },
  onShow() {
    this._startTimer()
  },
  onHide() {
    this._stopTimer()
  },
  onUnload() {
    this._stopTimer()
  },

  _startTimer() {
    this._stopTimer()
    // 30s 轮询（页面不可见时 onHide 会停表，不烧额度）
    ;(this as any)._timer = setInterval(() => this._load(true), 30000)
  },
  _stopTimer() {
    const t = (this as any)._timer
    if (t) { clearInterval(t); (this as any)._timer = null }
  },

  async _load(silent?: boolean) {
    try {
      const r = await call('dashboard/overview')
      if (r.ok && r.data) {
        const d = r.data
        this.setData({
          loading: false,
          bot: d.bot || null,
          stats: d.stats || null,
          health: d.health || null,
          wsChip: d.wsChip || null,
          wsDetail: d.wsDetail || null,
          viz: d.viz || null,
          // 新字段缺失时保持既有兜底，绝不因后端旧版而崩
          checklist: Array.isArray(d.checklist) ? d.checklist : [],
          checklistIssues: Number(d.checklistIssues) || 0,
          resources: d.resources || null,
          docs: Array.isArray(d.docs) && d.docs.length ? d.docs : FALLBACK_DOCS
        })
      } else if (!silent) {
        this.setData({ loading: false })
      }
    } catch (e) {
      if (!silent) this.setData({ loading: false })
    }
  },

  // ── 活跃用户 / 活跃群 明细弹窗 ──
  async showActiveModal(e: any) {
    const type = (e && e.currentTarget && e.currentTarget.dataset) ? e.currentTarget.dataset.type : ''
    if (type !== 'users' && type !== 'groups') return
    const title = type === 'users' ? '👤 活跃用户' : '👥 活跃群'
    this.setData({ activeModal: { visible: true, type, title, loading: true, error: '', empty: false, list: [], total: 0, hasMore: false, page: 1 } })
    await this._loadActive(1)
  },
  hideActiveModal() {
    this.setData({ activeModal: { ...this.data.activeModal, visible: false, loading: false, error: '' } })
  },
  async _loadActive(page: number) {
    const m = this.data.activeModal
    this.setData({ activeModal: { ...m, loading: true, error: '' } })
    try {
      const r = await call('dashboard/active_list', { type: m.type, page, size: 50 })
      if (!r.ok) throw new Error(r.message || '请求失败')
      // 弹窗已关闭 / 已切到另一种明细，就丢掉这份旧响应，别把旧列表写回当前弹窗
      const cur = this.data.activeModal
      if (!cur.visible || cur.type !== m.type) return
      const data = r.data || {}
      const list = page === 1 ? (data.list || []) : cur.list.concat(data.list || [])
      this.setData({ activeModal: { ...this.data.activeModal, loading: false, error: '', empty: list.length === 0, list, total: data.total || 0, page, hasMore: !!data.hasMore } })
    } catch (e: any) {
      this.setData({ activeModal: { ...this.data.activeModal, loading: false, error: (e && e.message) || '加载失败' } })
    }
  },
  loadActiveMore() {
    const m = this.data.activeModal
    if (!m.visible || m.loading || !m.hasMore) return
    this._loadActive(m.page + 1)
  },

  // ── 资源概览明细弹窗（订阅源 / 定时任务 / 自定义命令 / 已知频道）──
  showResourcesModal(e: any) {
    const type = (e && e.currentTarget && e.currentTarget.dataset) ? e.currentTarget.dataset.type : ''
    const title = RESOURCE_META[type]
    if (!title) return                        // 未登记类型不开窗，fail-closed
    this.setData({ resourcesModal: { ...emptyResourcesModal(), visible: true, type, title, loading: true } })
    this._loadResources(1)
  },
  hideResourcesModal() {
    this.setData({ resourcesModal: { ...this.data.resourcesModal, visible: false, loading: false, error: '' } })
  },
  async _loadResources(page: number) {
    const m = this.data.resourcesModal
    this.setData({ resourcesModal: { ...m, loading: true, error: '' } })
    try {
      const r = await call('dashboard/resources', { type: m.type, page, size: 50 })
      if (!r.ok) throw new Error(r.message || '请求失败')
      // 弹窗已关 / 已切类型，丢掉旧响应，别把上一类资源写回当前弹窗
      const cur = this.data.resourcesModal
      if (!cur.visible || cur.type !== m.type) return
      const data = r.data || {}
      const list = page === 1 ? (data.list || []) : cur.list.concat(data.list || [])
      this.setData({ resourcesModal: { ...cur, loading: false, error: '', empty: list.length === 0, list, total: data.total || 0, page, hasMore: !!data.hasMore } })
    } catch (e: any) {
      this.setData({ resourcesModal: { ...this.data.resourcesModal, loading: false, error: (e && e.message) || '加载失败' } })
    }
  },
  loadResourcesMore() {
    const m = this.data.resourcesModal
    if (!m.visible || m.loading || !m.hasMore) return
    this._loadResources(m.page + 1)
  },

  // ── 启用模块明细弹窗 ──
  async showModulesModal() {
    this.setData({ modulesModal: { visible: true, loading: true, error: '', list: [], enabledCount: 0, total: 0 } })
    try {
      const r = await call('dashboard/modules', {})
      if (!r.ok) throw new Error(r.message || '请求失败')
      if (!this.data.modulesModal.visible) return   // 已关闭：不复活弹窗
      const d = r.data || {}
      this.setData({ modulesModal: { ...this.data.modulesModal, loading: false, error: '', list: d.list || [], enabledCount: d.enabledCount || 0, total: d.total || 0 } })
    } catch (e: any) {
      this.setData({ modulesModal: { ...this.data.modulesModal, loading: false, error: (e && e.message) || '加载失败' } })
    }
  },
  hideModulesModal() {
    this.setData({ modulesModal: { ...this.data.modulesModal, visible: false } })
  },

  // ── 今日消息明细弹窗 ──
  showMessagesModal() {
    this.setData({ messagesModal: { ...emptyMessagesModal(), visible: true, loading: true } })
    this._loadMessages(1)
  },
  hideMessagesModal() {
    this.setData({ messagesModal: { ...this.data.messagesModal, visible: false, loading: false, error: '' } })
  },
  // 事件方法统一只接 React 事件 (e)，dataset 从 currentTarget 取；
  // 旧版写成 (ctx, e) 而 JSX 只传 (e) ⇒ scene 永远落回 'all'。
  switchMsgScene(e: any) {
    const scene = (e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.scene : '') || 'all'
    const m = this.data.messagesModal
    if (!m.visible || scene === m.scene) return
    this.setData({ messagesModal: { ...m, scene, loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadMessages(1)
  },
  // 关键词搜索：输入即时重置到第一页；空串等价于不过滤，避免把自然语言误伤
  onMsgKeyword(e: any) {
    const m = this.data.messagesModal
    if (!m.visible) return
    const el = e && e.currentTarget
    const kw = String((el && el.value !== undefined) ? el.value : ((el && el.detail && el.detail.value) || '')).trim()
    if (kw === m.keyword) return
    this.setData({ messagesModal: { ...m, keyword: kw, loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadMessages(1)
  },
  clearMsgKeyword() {
    const m = this.data.messagesModal
    if (!m.visible || !m.keyword) return
    this.setData({ messagesModal: { ...m, keyword: '', loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadMessages(1)
  },
  async _loadMessages(page: number) {
    const m = this.data.messagesModal
    this.setData({ messagesModal: { ...m, loading: true, error: '' } })
    try {
      const r = await call('dashboard/messages', { page, size: 50, scene: m.scene, keyword: m.keyword })
      if (!r.ok) throw new Error(r.message || '请求失败')
      // 旧响应不得覆盖「已关闭」或「已切场景」的弹窗（否则筛选点了又弹回全部）
      const cur = this.data.messagesModal
      if (!cur.visible || cur.scene !== m.scene || cur.keyword !== m.keyword) return
      const d = r.data || {}
      const list = page === 1 ? (d.list || []) : cur.list.concat(d.list || [])
      this.setData({ messagesModal: {
        ...this.data.messagesModal, loading: false, error: '', list,
        total: d.total || 0, allTotal: d.allTotal || 0, hasMore: !!d.hasMore,
        scenes: d.scenes || m.scenes, events: d.events || m.events,
        scene: d.scene || m.scene, page: Number(d.page) || page
      } })
    } catch (e: any) {
      this.setData({ messagesModal: { ...this.data.messagesModal, loading: false, error: (e && e.message) || '加载失败' } })
    }
  },
  loadMsgMore() {
    const m = this.data.messagesModal
    if (!m.visible || m.loading || !m.hasMore) return
    this._loadMessages(m.page + 1)
  },

  // ── 今日命令明细弹窗 ──
  showCommandsModal() {
    this.setData({ commandsModal: { ...emptyCommandsModal(), visible: true, loading: true } })
    this._loadCommands(1)
  },
  hideCommandsModal() {
    this.setData({ commandsModal: { ...this.data.commandsModal, visible: false, loading: false, error: '' } })
  },
  switchCmdScene(e: any) {
    const scene = (e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.scene : '') || 'all'
    const m = this.data.commandsModal
    if (!m.visible || scene === m.scene) return
    this.setData({ commandsModal: { ...m, scene, loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadCommands(1)
  },
  toggleCmdFilter(e: any) {
    const raw = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.cmd : ''
    const cmd = String(raw || '')
    const m = this.data.commandsModal
    if (!m.visible || cmd === m.cmd) return
    this.setData({ commandsModal: { ...m, cmd, loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadCommands(1)
  },
  onCmdKeyword(e: any) {
    const m = this.data.commandsModal
    if (!m.visible) return
    const el = e && e.currentTarget
    const kw = String((el && el.value !== undefined) ? el.value : ((el && el.detail && el.detail.value) || '')).trim()
    if (kw === m.keyword) return
    this.setData({ commandsModal: { ...m, keyword: kw, loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadCommands(1)
  },
  clearCmdKeyword() {
    const m = this.data.commandsModal
    if (!m.visible || !m.keyword) return
    this.setData({ commandsModal: { ...m, keyword: '', loading: true, error: '', list: [], total: 0, hasMore: false, page: 1 } })
    this._loadCommands(1)
  },
  async _loadCommands(page: number) {
    const m = this.data.commandsModal
    this.setData({ commandsModal: { ...m, loading: true, error: '' } })
    try {
      const r = await call('dashboard/commands', { page, size: 50, scene: m.scene, cmd: m.cmd, keyword: m.keyword })
      if (!r.ok) throw new Error(r.message || '请求失败')
      const cur = this.data.commandsModal
      if (!cur.visible || cur.scene !== m.scene || cur.cmd !== m.cmd || cur.keyword !== m.keyword) return
      const d = r.data || {}
      const list = page === 1 ? (d.list || []) : cur.list.concat(d.list || [])
      this.setData({ commandsModal: {
        ...this.data.commandsModal, loading: false, error: '', list,
        total: d.total || 0, allTotal: d.allTotal || 0, hasMore: !!d.hasMore,
        scenes: d.scenes || m.scenes, commands: d.commands || [],
        scene: d.scene || m.scene, cmd: d.cmd || m.cmd,
        page: Number(d.page) || page
      } })
    } catch (e: any) {
      this.setData({ commandsModal: { ...this.data.commandsModal, loading: false, error: (e && e.message) || '加载失败' } })
    }
  },
  loadCmdMore() {
    const m = this.data.commandsModal
    if (!m.visible || m.loading || !m.hasMore) return
    this._loadCommands(m.page + 1)
  },

  // 指标卡跳转：路径只在 data-path 声明，绝不从文本内容反推
  goPage(e: any) {
    const url = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.path : ''
    if (url) wx.navigateTo({ url })
  },
  goSettings() {
    wx.navigateTo({ url: '/settings' })
  },

  // ── 接入诊断弹窗（对照官方文档接入流程，状态来自真值）──
  showChecklistModal() {
    this.setData({ checklistModal: { visible: true } })
  },
  hideChecklistModal() {
    this.setData({ checklistModal: { visible: false } })
  },

  // ── 官方文档弹窗（URL 来自后端 docs，前端 FALLBACK_DOCS 兜底）──
  showDocsModal() {
    this.setData({ docsModal: { visible: true } })
  },
  hideDocsModal() {
    this.setData({ docsModal: { visible: false } })
  },
  // 只打开腾讯官方域名（主进程 checkUrl 白名单前置校验），fail-closed
  async openDoc(e: any) {
    const url = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.url) || '')
    if (!url) return
    const api: any = (window as any).botApi
    let allowed = false
    if (api && api.checkUrl) {
      try { allowed = !!(await api.checkUrl(url)) } catch (err) { allowed = false }
    }
    if (!allowed) {
      wx.showToast({ title: '非官方域名，已拒绝打开', icon: 'none' })
      return
    }
    if (api && api.openExternal) {
      const r: any = await api.openExternal(url)
      if (r && r.ok === false) {
        wx.showToast({ title: '打开失败：' + String(r.reason || '不在允许名单'), icon: 'none' })
        return
      }
    } else if (typeof window !== 'undefined') {
      window.open(url, '_blank')
    }
  },

  // ── 快捷操作：刷新 / 重连网关 ──
  refresh() {
    wx.showToast({ title: '正在刷新…', icon: 'none', duration: 1000 })
    this._load()
  },
  async reconnectGateway() {
    if (this.data.quickBusy) return
    const r = await wx.showModal({
      title: '重连网关', content: '将重建本机 WebSocket 长连接并重新鉴权，期间消息可能短暂中断。确认继续？',
      confirmText: '重连', cancelText: '取消'
    })
    if (!r || !r.confirm) return
    this.setData({ quickBusy: 'reconnect' })
    wx.showLoading({ title: '正在重连…' })
    try {
      const res: any = await call('gateway/restart', {})
      wx.hideLoading()
      if (!res || !res.ok) throw new Error((res && res.message) || '重连失败')
      wx.showToast({ title: '已发起重连', icon: 'success' })
      setTimeout(() => this._load(), 1500)
    } catch (err: any) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '重连失败', icon: 'none' })
    } finally {
      this.setData({ quickBusy: '' })
    }
  },

  // ── WebSocket 连接详情弹窗（官方文档 op 生命周期）──
  showWsModal() {
    this.setData({ wsModal: { visible: true } })
  },
  hideWsModal() {
    this.setData({ wsModal: { visible: false } })
  },

  render(ctx: any) {
    const d = ctx.data
    const bot = d.bot
    const s = d.stats
    const v = d.viz
    const health = d.health
    const wsChip = d.wsChip

    return (
      <div className="page-dashboard">
        <h2>仪表盘{ bot ? ' · ' + bot.botName : '' }</h2>

        {d.loading && <div className="card">加载中…</div>}

        {/* bot 标识卡（按用户隔离） */}
        {bot && (
          <div className="card bot-identity">
            <div className="bot-id-row">
              <span className="bot-id-name">{bot.botName}</span>
              <span className="bot-id-tag tag-user">独立绑定</span>
              <span className={'bot-status-pill ' + (bot.botStatus === 'online' ? 'bsp-online' : bot.botStatus === 'error' ? 'bsp-error' : 'bsp-offline')}>
                {bot.botStatus === 'online' ? '● 在线' : bot.botStatus === 'error' ? '● 异常' : '● 离线'}
              </span>
            </div>
            <div className="bot-id-meta">AppID：{bot.appId}　环境：{bot.environment}</div>
            <div className="bot-id-meta">最后活跃：{bot.lastActive ? ctx.fmtLastActive(bot.lastActive) : '（待事件触发）'}</div>
            {bot.lastError && <div className="bot-id-err">{bot.lastError}</div>}
            <div className="bot-id-hint">以上为本账号绑定的机器人数据，已与其他账号隔离</div>
          </div>
        )}

        {!d.loading && s && (
          <div className="page-enter">
            {/* ① HUD 健康条 */}
            <div className="hud">
              <div className="hud-left">
                <span className={'hud-dot ' + (health ? health.cls : 'mi-c-warn')} />
                <div style={{ minWidth: 0 }}>
                  <div className="hud-title">{health ? health.text : '运行需关注'}</div>
                  <div className="hud-sub">机器人状态 · {ctx.fmtLastActive(s._updateTime)}活跃</div>
                </div>
              </div>
              <div className="hud-chips">
                <span className="hud-chip">模式 {s.mode || 'websocket'}</span>
                <span className={'hud-chip hud-chip-action ' + (wsChip ? wsChip.cls : '')} data-action="ws" onClick={(e: any) => ctx.showWsModal(e)}>
                  {wsChip ? wsChip.text : 'WebSocket --'} ›
                </span>
                <span className="hud-chip">Token {s.tokenAge || '--'}</span>
                <span className={'hud-chip hud-chip-action ' + ((d.checklistIssues || 0) > 0 ? 'hud-chip-warn' : '')} onClick={() => ctx.showChecklistModal()}>
                  接入诊断 {(d.checklistIssues || 0) > 0 ? (d.checklistIssues + ' 项待处理') : '全部正常'} ›
                </span>
              </div>
            </div>

            {/* ② 可视化网格：今日消息 / 今日命令 */}
            <div className="viz-row">
              <div className="viz-card stat-tappable" data-label="今日消息" onClick={() => ctx.showMessagesModal()}>
                <div className="viz-head"><span className="viz-label">今日消息</span><span className="stat-arrow">›</span></div>
                <div className="viz-val"><span className="num-pop">{s.todayMessages || 0}</span><span className="viz-unit">条</span></div>
                <div className="spark">
                  {(v ? v.msgH : []).map((b: any, i: number) => <i key={i} className={b.hot ? '' : 'dim'} style={{ height: b.h + '%' }} />)}
                </div>
              </div>
              <div className="viz-card stat-tappable" data-label="今日命令" onClick={() => ctx.showCommandsModal()}>
                <div className="viz-head"><span className="viz-label">今日命令</span><span className="stat-arrow">›</span></div>
                <div className="viz-val"><span className="num-pop">{s.todayCommands || 0}</span><span className="viz-unit">次</span></div>
                <div className="spark">
                  {(v ? v.cmdH : []).map((b: any, i: number) => <i key={i} className={b.hot ? '' : 'dim'} style={{ height: b.h + '%' }} />)}
                </div>
              </div>
            </div>

            {/* ② 续：错误 / 模块 —— 四张卡全部可点，不再有「看着像按钮却没反应」 */}
            <div className="viz-row">
              <div className="viz-card stat-tappable" data-label="近 1h 错误" data-path="/logs" onClick={(e: any) => ctx.goPage(e)}>
                <div className="viz-head"><span className="viz-label">近 1h 错误</span><span className="stat-arrow">›</span></div>
                <div className="viz-val" style={{ color: (s.errors1h || 0) > 0 ? '#fb7185' : '#34d399' }}>{s.errors1h || 0}</div>
                <div className="meter"><div className="meter-fill" style={{ width: (v ? v.errPct : 3) + '%' }} /></div>
                <div className="meter-cap"><span>错误量</span><span>{(s.errors1h || 0) > 0 ? '需处理' : '平稳'}</span></div>
              </div>
              <div className="viz-card stat-tappable" data-label="启用模块" onClick={() => ctx.showModulesModal()}>
                <div className="viz-head"><span className="viz-label">启用模块</span><span className="stat-arrow">›</span></div>
                <div className="viz-val"><span className="num-pop">{s.modulesEnabled || '0/9'}</span></div>
                <div className="meter"><div className="meter-fill" style={{ width: (v ? v.modulePct : 0) + '%' }} /></div>
                <div className="meter-cap"><span>模块覆盖率</span><span>{(v ? v.modulePct : 0)}%</span></div>
              </div>
            </div>

            {/* ② 续：紧凑 stat 行 —— dataset 由 data-* 提供，事件只传 e */}
            <div className="stats-grid">
              <div className="stat-card stat-tappable" data-label="今日活跃用户" data-type="users" onClick={(e: any) => ctx.showActiveModal(e)}>
                <Icon name="profile" className="stat-icon" />
                <div><div className="stat-label">今日活跃用户</div><div className="stat-value">{s.activeUsers || 0}</div></div>
                <span className="stat-arrow">›</span>
              </div>
              <div className="stat-card stat-tappable" data-label="今日活跃群" data-type="groups" onClick={(e: any) => ctx.showActiveModal(e)}>
                <Icon name="group" className="stat-icon" />
                <div><div className="stat-label">今日活跃群</div><div className="stat-value">{s.activeGroups || 0}</div></div>
                <span className="stat-arrow">›</span>
              </div>
              <div className="stat-card stat-tappable" data-label="群发群数" data-path="/subscribe" onClick={(e: any) => ctx.goPage(e)}>
                <Icon name="subscribe" className="stat-icon" />
                <div><div className="stat-label">群发群数</div><div className="stat-value">{s.broadcastGroups || 0}</div></div>
                <span className="stat-arrow">›</span>
              </div>
              <div className="stat-card stat-tappable" data-label="待处理" data-path="/tasks" onClick={(e: any) => ctx.goPage(e)}>
                <Icon name="tasks" className="stat-icon" />
                <div><div className="stat-label">待处理</div><div className="stat-value" style={{ color: (s.pendingEvents || 0) > 0 ? 'var(--warn-text)' : 'var(--ok-text)' }}>{s.pendingEvents || 0}</div></div>
                <span className="stat-arrow">›</span>
              </div>
            </div>

            {/* ② 续：资源概览 —— 真实集合计数，按 scope 隔离，读不到显示 0 */}
            {d.resources && (
              <div className="stats-grid dash-resources">
                <div className="stat-card stat-tappable" data-label="订阅源" data-type="subscriptions" onClick={(e: any) => ctx.showResourcesModal(e)}>
                  <Icon name="subscribe" className="stat-icon" />
                  <div><div className="stat-label">订阅源</div><div className="stat-value">{d.resources.subscriptions || 0}</div></div>
                  <span className="stat-arrow">›</span>
                </div>
                <div className="stat-card stat-tappable" data-label="定时任务" data-type="tasks" onClick={(e: any) => ctx.showResourcesModal(e)}>
                  <Icon name="tasks" className="stat-icon" />
                  <div><div className="stat-label">定时任务</div><div className="stat-value">{d.resources.tasks || 0}</div></div>
                  <span className="stat-arrow">›</span>
                </div>
                <div className="stat-card stat-tappable" data-label="自定义命令" data-type="commands" onClick={(e: any) => ctx.showResourcesModal(e)}>
                  <Icon name="commands" className="stat-icon" />
                  <div><div className="stat-label">自定义命令</div><div className="stat-value">{d.resources.commands || 0}</div></div>
                  <span className="stat-arrow">›</span>
                </div>
                <div className="stat-card stat-tappable" data-label="已知频道" data-type="channels" onClick={(e: any) => ctx.showResourcesModal(e)}>
                  <Icon name="channel" className="stat-icon" />
                  <div><div className="stat-label">已知频道</div><div className="stat-value">{d.resources.channels || 0}</div></div>
                  <span className="stat-arrow">›</span>
                </div>
              </div>
            )}

            {/* ③ CTA：数据更新时间 + 快捷操作（刷新/重连/官方文档/管理设置） */}
            <div className="card dash-cta">
              <span>数据更新于 {ctx.fmtUpdateTime(s._updateTime)}</span>
              <span className="dash-quick-actions">
                <span className="dash-quick" onClick={() => ctx.refresh()}>刷新数据</span>
                <span className={'dash-quick ' + (d.quickBusy ? 'dash-quick-busy' : '')} onClick={() => ctx.reconnectGateway()}>重连网关</span>
                <span className="dash-quick dash-quick-doc" onClick={() => ctx.showDocsModal()}>官方文档</span>
                <span className="dash-cta-link" onClick={() => ctx.goSettings()}>管理设置 ›</span>
              </span>
            </div>
          </div>
        )}

        {/* 活跃用户 / 群 明细弹窗 */}
        {d.activeModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideActiveModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">{d.activeModal.title}</span>
                <span className="active-modal-close" onClick={() => ctx.hideActiveModal()}>×</span>
              </div>
              {d.activeModal.loading && d.activeModal.list.length === 0 && <div className="active-modal-status">正在加载明细…</div>}
              {d.activeModal.error && <div className="active-modal-status active-modal-error">{d.activeModal.error}<div className="active-modal-retry" data-type={d.activeModal.type} onClick={(e: any) => ctx.showActiveModal(e)}>重新加载</div></div>}
              {!d.activeModal.loading && !d.activeModal.error && d.activeModal.empty && <div className="active-modal-status active-modal-empty">今日暂无{d.activeModal.type === 'users' ? '活跃用户' : '活跃群'}</div>}
              {!d.activeModal.empty && (
                <div className="active-modal-body">
                  {d.activeModal.list.map((it: any, i: number) => (
                    <div className="active-item" key={i}>
                      <div className="active-item-main">
                        <div className="active-item-name">{it.name}</div>
                        <div className="active-item-meta">
                          {it.msgCount > 0 && <span>{it.msgCount} 条</span>}
                          {it.updateTime && it.updateTime !== '--' && <span>最近 {it.updateTime}</span>}
                        </div>
                      </div>
                      <div className="active-item-id">{it.id}</div>
                    </div>
                  ))}
                  {d.activeModal.hasMore && <div className="active-modal-loadmore" onClick={() => ctx.loadActiveMore()}>加载更多…</div>}
                  {!d.activeModal.hasMore && d.activeModal.list.length > 0 && <div className="active-modal-nomore">已加载全部</div>}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 资源概览（订阅源/定时任务/自定义命令/已知频道）明细弹窗 */}
        {d.resourcesModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideResourcesModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">{d.resourcesModal.title} · 共 {d.resourcesModal.total} 项</span>
                <span className="active-modal-close" onClick={() => ctx.hideResourcesModal()}>×</span>
              </div>
              {d.resourcesModal.loading && d.resourcesModal.list.length === 0 && <div className="active-modal-status">正在加载{d.resourcesModal.title}…</div>}
              {d.resourcesModal.error && <div className="active-modal-status active-modal-error">{d.resourcesModal.error}<div className="active-modal-retry" data-type={d.resourcesModal.type} onClick={(e: any) => ctx.showResourcesModal(e)}>重新加载</div></div>}
              {!d.resourcesModal.loading && !d.resourcesModal.error && d.resourcesModal.empty && <div className="active-modal-status active-modal-empty">暂无{d.resourcesModal.title}</div>}
              {!d.resourcesModal.empty && (
                <div className="active-modal-body">
                  {d.resourcesModal.list.map((it: any, i: number) => (
                    <div className="active-item res-item" key={i}>
                      <div className="active-item-main">
                        <div className="active-item-name">{it.title}<span className={'res-status res-status-' + it.status}>{it.statusText}</span></div>
                        <div className="active-item-meta">
                          {it.subtitle && <span>{it.subtitle}</span>}
                          {it.detail && <span>{it.detail}</span>}
                          {it.time && <span>更新 {it.time}</span>}
                        </div>
                      </div>
                      <div className="active-item-id">{it.id}</div>
                    </div>
                  ))}
                  {d.resourcesModal.hasMore && <div className="active-modal-loadmore" onClick={() => ctx.loadResourcesMore()}>加载更多…</div>}
                  {!d.resourcesModal.hasMore && d.resourcesModal.list.length > 0 && <div className="active-modal-nomore">已加载全部 {d.resourcesModal.total} 项</div>}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 启用模块 明细弹窗 */}
        {d.modulesModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideModulesModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">启用模块 ({d.modulesModal.enabledCount}/{d.modulesModal.total})</span>
                <span className="active-modal-close" onClick={() => ctx.hideModulesModal()}>×</span>
              </div>
              {d.modulesModal.loading && d.modulesModal.list.length === 0 && <div className="active-modal-status">正在加载模块…</div>}
              {d.modulesModal.error && <div className="active-modal-status active-modal-error">{d.modulesModal.error}</div>}
              {!d.modulesModal.loading && !d.modulesModal.error && (
                <div className="active-modal-body">
                  {d.modulesModal.list.map((m: any, i: number) => (
                    <div className="module-item" key={i}>
                      <Icon name={m.icon} className="module-icon" />
                      <div className="module-main"><div className="module-name">{m.name}</div><div className="module-desc">{m.desc}</div></div>
                      <div className={'module-badge ' + (m.enabled ? 'on' : 'off')}>{m.enabled ? '已启用' : '未启用'}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 今日消息 明细弹窗 */}
        {d.messagesModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideMessagesModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">今日消息</span>
                <span className="active-modal-close" onClick={() => ctx.hideMessagesModal()}>×</span>
              </div>
              <div className="msg-summary">
                <div className="msg-sum-item"><span className="msg-sum-num">{d.messagesModal.allTotal}</span><span className="msg-sum-cap">消息</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.messagesModal.scenes ? d.messagesModal.scenes.group : 0}</span><span className="msg-sum-cap">群聊</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.messagesModal.scenes ? d.messagesModal.scenes.c2c : 0}</span><span className="msg-sum-cap">单聊</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.messagesModal.events ? d.messagesModal.events.total : 0}</span><span className="msg-sum-cap">运行与入站事件</span></div>
              </div>
              <div className="msg-tabs">
                <div className={'msg-tab ' + (d.messagesModal.scene === 'all' ? 'on' : '')} data-scene="all" onClick={(e: any) => ctx.switchMsgScene(e)}>全部</div>
                <div className={'msg-tab ' + (d.messagesModal.scene === 'group' ? 'on' : '')} data-scene="group" onClick={(e: any) => ctx.switchMsgScene(e)}>群聊</div>
                <div className={'msg-tab ' + (d.messagesModal.scene === 'c2c' ? 'on' : '')} data-scene="c2c" onClick={(e: any) => ctx.switchMsgScene(e)}>单聊</div>
              </div>
              <div className="modal-search">
                <Icon name="search" className="modal-search-icon" />
                <input
                  className="modal-search-input"
                  value={d.messagesModal.keyword}
                  onChange={(e: any) => ctx.onMsgKeyword(e)}
                  placeholder="搜索消息内容 / 来源…"
                  aria-label="搜索消息"
                />
                {d.messagesModal.keyword && <span className="modal-search-clear" onClick={() => ctx.clearMsgKeyword()}>×</span>}
              </div>
              <div className="msg-scope-note">统计近 24 小时的消息、入站事件与运行事件，与卡片数字同源；运行事件是本机操作留痕，不是 QQ 聊天消息。</div>
              {d.messagesModal.loading && d.messagesModal.list.length === 0 && <div className="active-modal-status">正在加载近 24 小时消息与事件…</div>}
              {d.messagesModal.error && <div className="active-modal-status active-modal-error">{d.messagesModal.error}</div>}
              {!d.messagesModal.loading && !d.messagesModal.error && d.messagesModal.list.length === 0 && <div className="active-modal-status active-modal-empty">近 24 小时暂无消息与事件</div>}
              {!d.messagesModal.loading && !d.messagesModal.error && d.messagesModal.list.length > 0 && (
                <div className="active-modal-body">
                  {d.messagesModal.list.map((m: any, i: number) => (
                    <div className="msg-item" key={i}>
                      <div className="msg-time">{m.timeText}</div>
                      <div className="msg-main">
                        <span className={'msg-tag msg-tag-' + m.scene}>{m.scene === 'group' ? '群' : m.scene === 'c2c' ? '私' : m.scene === 'runtime' ? '运行' : '事件'}</span>
                        <span className="msg-text">{m.text}</span>
                      </div>
                    </div>
                  ))}
                  {d.messagesModal.hasMore && <div className="active-modal-loadmore" onClick={() => ctx.loadMsgMore()}>加载更多…</div>}
                  {!d.messagesModal.hasMore && <div className="active-modal-nomore">已加载全部（{d.messagesModal.total} 条）</div>}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 今日命令 明细弹窗 */}
        {d.commandsModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideCommandsModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">今日命令</span>
                <span className="active-modal-close" onClick={() => ctx.hideCommandsModal()}>×</span>
              </div>
              <div className="msg-summary">
                <div className="msg-sum-item"><span className="msg-sum-num">{d.commandsModal.allTotal}</span><span className="msg-sum-cap">命令</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.commandsModal.scenes ? d.commandsModal.scenes.group : 0}</span><span className="msg-sum-cap">群聊</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.commandsModal.scenes ? d.commandsModal.scenes.c2c : 0}</span><span className="msg-sum-cap">单聊</span></div>
                <div className="msg-sum-item"><span className="msg-sum-num">{d.commandsModal.commands.length}</span><span className="msg-sum-cap">命令种类</span></div>
              </div>
              {d.commandsModal.commands.length > 0 && (
                <div className="cmd-chips">
                  <span className={'cmd-chip ' + (d.commandsModal.cmd === '' ? 'on' : '')} data-cmd="" onClick={(e: any) => ctx.toggleCmdFilter(e)}>全部</span>
                  {d.commandsModal.commands.map((c: any, i: number) => (
                    <span key={i} className={'cmd-chip ' + (d.commandsModal.cmd === c.name ? 'on' : '')} data-cmd={c.name} onClick={(e: any) => ctx.toggleCmdFilter(e)}>
                      <span className="cmd-chip-name">/{c.name}</span><span className="cmd-chip-num">{c.count}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="msg-tabs">
                <div className={'msg-tab ' + (d.commandsModal.scene === 'all' ? 'on' : '')} data-scene="all" onClick={(e: any) => ctx.switchCmdScene(e)}>全部</div>
                <div className={'msg-tab ' + (d.commandsModal.scene === 'group' ? 'on' : '')} data-scene="group" onClick={(e: any) => ctx.switchCmdScene(e)}>群聊</div>
                <div className={'msg-tab ' + (d.commandsModal.scene === 'c2c' ? 'on' : '')} data-scene="c2c" onClick={(e: any) => ctx.switchCmdScene(e)}>单聊</div>
              </div>
              <div className="modal-search">
                <Icon name="search" className="modal-search-icon" />
                <input
                  className="modal-search-input"
                  value={d.commandsModal.keyword}
                  onChange={(e: any) => ctx.onCmdKeyword(e)}
                  placeholder="搜索命令 / 参数…"
                  aria-label="搜索命令"
                />
                {d.commandsModal.keyword && <span className="modal-search-clear" onClick={() => ctx.clearCmdKeyword()}>×</span>}
              </div>
              {d.commandsModal.loading && d.commandsModal.list.length === 0 && <div className="active-modal-status">正在加载今日命令…</div>}
              {d.commandsModal.error && <div className="active-modal-status active-modal-error">{d.commandsModal.error}</div>}
              {!d.commandsModal.loading && !d.commandsModal.error && d.commandsModal.list.length === 0 && <div className="active-modal-status active-modal-empty">{d.commandsModal.cmd ? '该命令今日暂无记录' : '今日暂无命令记录'}</div>}
              {!d.commandsModal.loading && !d.commandsModal.error && d.commandsModal.list.length > 0 && (
                <div className="active-modal-body">
                  {d.commandsModal.list.map((c: any, i: number) => (
                    <div className="active-item cmd-item" key={i}>
                      <div className="active-item-main">
                        <div className="cmd-item-head">
                          <span className="cmd-item-name">{c.cmd}</span>
                          <span className={'msg-tag msg-tag-' + c.scene}>{c.scene === 'group' ? '群' : c.scene === 'c2c' ? '私' : '其他'}</span>
                        </div>
                        {c.args && <div className="cmd-item-args">{c.args}</div>}
                      </div>
                      <div className="cmd-item-time">{c.timeText}</div>
                    </div>
                  ))}
                  {d.commandsModal.hasMore && <div className="active-modal-loadmore" onClick={() => ctx.loadCmdMore()}>加载更多…</div>}
                  {!d.commandsModal.hasMore && <div className="active-modal-nomore">已加载全部（{d.commandsModal.total} 条）</div>}
                </div>
              )}
            </div>
          </div>
        )}
        {/* 接入诊断弹窗（对照官方文档接入流程，逐项来自真值） */}
        {d.checklistModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideChecklistModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">接入诊断</span>
                <span className="active-modal-close" onClick={() => ctx.hideChecklistModal()}>×</span>
              </div>
              <div className="active-modal-body">
                <div className="checklist-note">对照 QQ 机器人官方文档接入流程逐项核验；状态取自本机网关与绑定信息，未取得即如实标记，不伪造在线。</div>
                {(d.checklist || []).map((c: any, i: number) => (
                  <div className="checklist-item" key={i}>
                    <span className={'checklist-mark ' + (c.ok ? 'ok' : (c.info ? 'info' : 'warn'))}>{c.ok ? '✓' : (c.info ? 'i' : '!')}</span>
                    <div className="checklist-main">
                      <div className="checklist-label">{c.label}</div>
                      <div className="checklist-hint">{c.hint}</div>
                    </div>
                  </div>
                ))}
                {(!d.checklist || !d.checklist.length) && <div className="active-modal-status active-modal-empty">暂无诊断数据，请刷新后重试</div>}
              </div>
            </div>
          </div>
        )}

        {/* 官方文档弹窗（腾讯官方域名，白名单校验后系统浏览器打开） */}
        {d.docsModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideDocsModal()}>
            <div className="active-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">官方文档 · QQ 机器人开放平台</span>
                <span className="active-modal-close" onClick={() => ctx.hideDocsModal()}>×</span>
              </div>
              <div className="active-modal-body">
                <div className="checklist-note">以下链接均为腾讯官方页面，点击后经白名单校验并在系统浏览器打开。</div>
                {(d.docs || []).map((doc: any, i: number) => (
                  <div className="doc-item" key={i} data-url={doc.url} onClick={(e: any) => ctx.openDoc(e)}>
                    <Icon name="external" className="doc-icon" />
                    <div className="doc-main">
                      <div className="doc-title">{doc.title}</div>
                      <div className="doc-desc">{doc.desc}</div>
                      <div className="doc-url">{doc.url}</div>
                    </div>
                  </div>
                ))}
                {(!d.docs || !d.docs.length) && <div className="active-modal-status active-modal-empty">暂无文档入口</div>}
              </div>
            </div>
          </div>
        )}

        {/* WebSocket 连接详情弹窗（官方文档 op 生命周期状态机） */}
        {d.wsModal.visible && (
          <div className="active-modal-mask" onClick={() => ctx.hideWsModal()}>
            <div className="active-modal ws-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="active-modal-head">
                <span className="active-modal-title">WebSocket 连接状态</span>
                <span className="active-modal-close" onClick={() => ctx.hideWsModal()}>×</span>
              </div>
              {(() => {
                const w = d.wsDetail || {}
                const rows = [
                  { k: '连接阶段', v: w.phase || '—', hint: '官方 op 状态机' },
                  { k: '当前状态', v: w.stateText || '未接入', hint: w.desc || '' },
                  { k: '会话 ID', v: w.sessionId || '--', hint: 'op0 READY 下发 session_id' },
                  { k: '事件序列号', v: (w.seq === undefined ? '--' : w.seq), hint: '心跳 op1 携带的 s' },
                  { k: '心跳周期', v: w.heartbeat || '--', hint: 'op10 Hello heartbeat_interval' },
                  { k: '事件订阅', v: (w.intents === undefined ? '--' : w.intents) + (w.intentsText ? ' · ' + w.intentsText : ''), hint: 'op2 Identify intents；群/单聊✗ 表示收不到私聊与群@消息' },
                  { k: '重连次数', v: String(w.attempts || 0), hint: '退避重试计数' },
                  { k: '状态持续', v: w.stateFor || '--', hint: '进入当前状态时长' }
                ]
                return (
                  <div className="active-modal-body">
                    <div className={'ws-modal-banner ' + (w.degraded ? 'ws-warn' : (w.connected ? 'ws-ok' : 'ws-warn'))}>
                      <span className="ws-modal-dot" />
                      <span>{w.desc || '未取得连接状态'}</span>
                    </div>
                    {w.degraded && (
                      <div className="ws-modal-err">
                        ⚠️ 连接在线但收不到消息：单聊/群@事件订阅（bit25）未生效。
                        到「QQ 开放平台 → 机器人 → 事件订阅」确认已勾选「单聊消息 / 群聊@消息」，
                        若已勾选仍失败，请确认机器人具备单聊/群聊能力后点仪表盘的「重连」。
                        {w.degradedReason ? ('（原因：' + w.degradedReason + '）') : ''}
                      </div>
                    )}
                    {rows.map((r: any, i: number) => (
                      <div className="ws-kv" key={i}>
                        <div className="ws-kv-k">{r.k}<span className="ws-kv-hint">{r.hint}</span></div>
                        <div className="ws-kv-v">{r.v}</div>
                      </div>
                    ))}
                    {w.lastError && <div className="ws-modal-err">最近错误：{w.lastError}</div>}
                    <div className="ws-modal-note">数据取自本机网关实时连接状态；断线/重连/鉴权失败均如实显示，不伪造在线。文档：QQ 机器人 WebSocket 事件推送。</div>
                  </div>
                )
              })()}
            </div>
          </div>
        )}
      </div>
    )
  },

  // 时间格式化（与小程序 _fmtLastActive / _fmtUpdateTime 同口径：北京时间友好描述）
  fmtLastActive(ts: any) {
    const ms = new Date((ts && ts.$date) ? ts.$date : ts).getTime()
    if (!ms || isNaN(ms)) return '--'
    const diff = Date.now() - ms
    if (diff < 60000) return '刚刚'
    if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前'
    if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前'
    return Math.floor(diff / 86400000) + '天前'
  },
  fmtUpdateTime(ts: any) {
    const ms = new Date((ts && ts.$date) ? ts.$date : ts).getTime()
    if (!ms || isNaN(ms)) return '--'
    const d = new Date(ms)
    const p = (n: number) => (n < 10 ? '0' + n : '' + n)
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }
})
