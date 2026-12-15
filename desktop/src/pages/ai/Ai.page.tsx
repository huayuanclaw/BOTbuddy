import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { getRouter } from '@/wx/bridge'
import { call, callAuto } from '@/lib/api'

// AI 助手独立设置页（桌面端 /ai）——对齐小程序 pages/ai「大模型设置」的功能与交互。
//
// 对应关系：
//   小程序 provider-bar（picker 选完立即持久化）→ 本页 Provider 下拉 + 总开关
//   小程序 6 张服务卡片（密码框 + 行内明文切换 + 单卡保存）→ 服务商配置卡片
//   小程序 SERVICE_CARDS 里的高德 / 百度 / 快递100 三张第三方卡 → 「第三方 API Keys」Tab
//     （字段 key / label / secret / hint 逐字对齐 ai.js，卡片布局对齐 ai.wxml 的
//       card-top + card-save-btn + card-eye-btn + card-desc + field-row + eye-toggle）
//   小程序 自定义大模型 CRUD / 切换为当前 → 自定义模型区
//   小程序 AI 对话测试（生成中可停止）→ 对话测试台（用 AbortController 真中断）
//   小程序 机器人隔离门控横幅 → needBot 横幅
//   小程序 结果面板 → 保存/测试反馈面板
// 桌面端增强：系统提示词与触发规则、真实连通性测试、按机器人的调用留痕与统计。
//
// 安全边界：服务端只回 Key 掩码；本页输入框留空表示「不修改已保存的 Key」。
export const AiPage = Page({
  name: 'ai',
  data: {
    loading: true,
    needBot: false,
    botAppId: '',
    tab: 'models' as string,

    aiEnabled: false,
    activeProvider: 'off',
    options: [] as any[],
    providers: {} as any,
    customModels: [] as any[],
    configured: false,
    statusReason: '',
    presets: {} as any,
    triggers: [] as string[],

    systemPrompt: '',
    defaultSystem: '',
    temperature: 0.7,
    maxTokens: 500,
    trigger: 'always',
    prefix: '/ai',
    historyTurns: 6,

    revealed: {} as any,      // '<provider>' -> bool：行内明文显示
    clearKeys: {} as any,     // '<provider>' -> bool：显式清空已存 Key
    revealLoading: {} as any, // '<provider>' -> bool：正在回显明文

    customForm: { name: '', provider: 'openai', model: '', baseUrl: '', apiKey: '' },
    editingIdx: null as any,  // null=未编辑 / -1=新增 / >=0=编辑下标

    chatMessages: [] as any[],
    chatInput: '',
    chatGenerating: false,

    logs: [] as any[],
    stats: { total: 0, ok: 0, avgMs: 0 } as any,
    result: { visible: false, title: '', type: 'info', lines: [] as string[] },
    lastCall: null as any,
    // 「设置成功但群里没生效」的链路自检（只读，不触发大模型 / 平台接口）
    diag: null as any,
    diagLoading: false,
    busy: false,

    // ── 第三方 API Keys（高德 / 百度 / 快递100）──
    // 服务端只回掩码；输入框留空表示「不修改已保存的 Key」；keyClear 才显式清空。
    keysLoading: false,
    keyCards: [] as any[],
    keyValues: {} as any,
    keyRevealed: {} as any,
    keyClear: {} as any,
    keyRevealLoading: {} as any, // '<field>' -> bool：正在回显明文
    keyHidden: {} as any,
    keyNeedBot: false,
    keyBusy: '' as string,
    keyCity: '',
    keyStatus: {} as any,

    // ── 在线数据源凭据（ShowAPI AppKey）──
    // 与「模块与插件 → 在线数据源」共用同一份 plugin_credentials，按 {ownerUserId, botAppId} 隔离。
    // 服务端只回掩码；输入框留空表示不修改；plgCredClear 才显式清空；保存后立即清掉明文。
    // 这张卡用独立的 ak-plg-* 类，不复用 ai-keys-* 的结构计数契约。
    plgCredLoading: false,
    plgCred: null as any,
    plgCredInput: '',
    plgCredReveal: false,
    plgCredClear: false,
    plgCredFold: false,
    plgCredBusy: '' as string,
    plgCredError: ''
  },

  onLoad() { this.load(); this.loadKeys(); this.loadPlgCred() },

  async load() {
    this.setData({ loading: true })
    const res: any = await call('ai/config/get', {})
    if (!res || !res.ok) {
      this.setData({ loading: false, statusReason: (res && res.message) || '配置加载失败' })
      return
    }
    const d = res.data || {}
    const providers: any = {}
    for (const k of Object.keys(d.presets || {})) {
      const saved = (d.providers && d.providers[k]) || {}
      const preset = d.presets[k] || {}
      // 没保存过就先用预设值填表（不写库），用户点保存时才有完整三件套
      providers[k] = {
        apiKey: '', hasKey: !!saved.hasKey, apiKeyMask: saved.apiKeyMask || '',
        apiKeyLength: saved.apiKeyLength || 0,
        baseUrl: saved.baseUrl || preset.baseUrl || '',
        model: saved.model || preset.model || ''
      }
    }
    this.setData({
      loading: false,
      needBot: !!d.needBot,
      botAppId: d.botAppId || '',
      aiEnabled: !!d.aiEnabled,
      activeProvider: d.activeProvider || 'off',
      options: d.options || [],
      providers,
      customModels: d.customModels || [],
      configured: !!d.configured,
      statusReason: d.statusReason || '',
      presets: d.presets || {},
      triggers: d.triggers || [],
      systemPrompt: d.systemPrompt || '',
      defaultSystem: d.defaultSystem || '',
      temperature: d.temperature,
      maxTokens: d.maxTokens,
      trigger: d.trigger || 'always',
      prefix: d.prefix || '/ai',
      historyTurns: d.historyTurns,
      revealed: {}, clearKeys: {}
    })
    this.loadLogs()
  },

  async loadLogs() {
    const res: any = await call('ai/logs', { limit: 30 })
    if (res && res.ok) this.setData({ logs: (res.data && res.data.logs) || [], stats: (res.data && res.data.stats) || { total: 0, ok: 0, avgMs: 0 } })
  },

  // 链路自检：把「配置 / 网关 / 最近事件 / AI 调用结果」一次列清，
  // 避免「页面显示已开启、群里却回菜单」时只能靠猜。
  async runDiagnose() {
    this.setData({ diagLoading: true })
    try {
      const res: any = await call('ai/diagnose', {})
      if (!res || !res.ok) {
        this.showResult('链路自检失败', 'error', [(res && res.message) || '服务端未响应'])
        return
      }
      const v = (res.data && res.data.verdict) || 'warn'
      this.setData({ diag: res.data })
      this.showResult('链路自检完成', v === 'ok' ? 'success' : v === 'error' ? 'error' : 'info',
        [res.message || '已读取链路状态', '诊断卡片已展开在页面上方，逐条给出可执行的排查项。'])
    } finally { this.setData({ diagLoading: false }) }
  },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ result: { visible: true, title, type, lines } })
  },

  switchTab(e: any) { this.setData({ tab: e.currentTarget.dataset.tab }) },

  goSettings() { getRouter()?.navigate({ url: '/settings' }) },
  goServices() { getRouter()?.navigate({ url: '/services' }) },

  // 当前表单 → 可提交 payload（apiKey 留空 = 不修改；clearKeys 才显式清空）
  formPayload() {
    const d = this.data
    const providers: any = {}
    for (const k of Object.keys(d.providers || {})) {
      const p = d.providers[k] || {}
      providers[k] = {
        baseUrl: String(p.baseUrl || '').trim(),
        model: String(p.model || '').trim(),
        apiKey: String(p.apiKey || '').trim(),
        clearKey: !!d.clearKeys[k]
      }
    }
    return {
      aiEnabled: !!d.aiEnabled,
      activeProvider: d.activeProvider,
      providers,
      customModels: d.customModels || [],
      systemPrompt: d.systemPrompt,
      temperature: d.temperature,
      maxTokens: d.maxTokens,
      trigger: d.trigger,
      prefix: d.prefix,
      historyTurns: d.historyTurns
    }
  },

  async save(payload: any, title: string) {
    const res: any = await callAuto('ai/config/set', payload, '保存中...')
    if (!res || !res.ok) {
      this.showResult('保存失败', 'error', [(res && res.message) || '服务端未响应'])
      return false
    }
    this.showResult(title, 'success', [
      res.message || '配置已保存',
      '配置按机器人隔离，仅对当前激活的机器人生效；网关会自动读取最新配置，无需重启。'
    ])
    await this.load()
    return true
  },

  // Provider 选完立即持久化（对齐小程序 _autoPersist）：
  // 否则「界面显示已关闭、网关仍按旧配置调大模型」这种状态漂移会静默发生。
  async onProviderChange(e: any) {
    const v = e.target.value
    const on = v !== 'off'
    this.setData({ activeProvider: v, aiEnabled: on })
    const res: any = await call('ai/config/set', { activeProvider: v, aiEnabled: on })
    if (!res || !res.ok) {
      wx.showModal({ title: '切换失败', content: (res && res.message) || '云端未生效', showCancel: false })
      await this.load()
      return
    }
    await this.load()
  },

  async toggleEnabled() {
    const on = !this.data.aiEnabled
    const res: any = await callAuto('ai/toggle', { enabled: on }, on ? '开启中...' : '关闭中...')
    if (!res || !res.ok) {
      this.showResult(on ? '无法开启' : '关闭失败', 'error', [
        (res && res.message) || '服务端未响应',
        '开启前会真实校验当前 Provider 的 API Key / Base URL / 模型名是否齐全。'
      ])
      return
    }
    this.showResult(on ? 'AI 助手已开启' : 'AI 助手已关闭', 'success', [res.message || '', '「服务开关」页的 AI 卡片状态会同步变化。'])
    await this.load()
  },

  onField(e: any) {
    const p = e.currentTarget.dataset.provider
    const f = e.currentTarget.dataset.field
    this.setData({ ['providers.' + p + '.' + f]: e.target.value })
  },

  onNumber(e: any) {
    const f = e.currentTarget.dataset.field
    this.setData({ [f]: Number(e.target.value) })
  },

  // 「显示 / 隐藏」：默认 get 只回掩码，输入框值恒为空，所以单纯切换 type 看不到内容。
  // 这里改成：点「显示」时若输入框还没明文（说明是已保存的 Key），主动向后端要一次明文
  // （ai/config/reveal，仅本次、登录 + 机器人隔离作用域）；点「隐藏」立即把明文从内存清掉。
  async toggleReveal(e: any) {
    const k = e.currentTarget.dataset.key
    const revealing = !this.data.revealed[k]
    if (!revealing) {
      // 隐藏：立刻清掉内存里的明文，避免明文长期停留在输入框 / 状态里
      this.setData({ ['providers.' + k + '.apiKey']: '', ['revealed.' + k]: false })
      return
    }
    const p = this.data.providers[k] || {}
    // 输入框里已经有明文（用户正在新敲 Key）→ 直接切换可见，不触发回显请求
    if (String(p.apiKey || '')) { this.setData({ ['revealed.' + k]: true }); return }
    if (!p.hasKey) { wx.showToast({ title: '该 Provider 尚未配置 Key', icon: 'none' }); return }
    this.setData({ ['revealLoading.' + k]: true })
    try {
      const res: any = await call('ai/config/reveal', { provider: k })
      if (!res || !res.ok) { wx.showToast({ title: (res && res.message) || '无法显示', icon: 'none' }); return }
      this.setData({ ['providers.' + k + '.apiKey']: res.data.apiKey, ['revealed.' + k]: true })
    } finally {
      this.setData({ ['revealLoading.' + k]: false })
    }
  },

  clearKey(e: any) {
    const p = e.currentTarget.dataset.provider
    this.setData({ ['providers.' + p + '.apiKey']: '', ['providers.' + p + '.hasKey']: false, ['clearKeys.' + p]: true })
  },

  async saveCard(e: any) {
    const id = e.currentTarget.dataset.provider
    const p = this.data.providers[id] || {}
    const payload: any = {
      providers: {
        [id]: { baseUrl: p.baseUrl || '', model: p.model || '', apiKey: p.apiKey || '', clearKey: !!this.data.clearKeys[id] }
      }
    }
    await this.save(payload, '服务商配置已保存')
  },

  saveAll() { return this.save(this.formPayload(), '全部配置已保存') },
  reload() { this.load(); this.showResult('已重新加载', 'info', ['配置与调用记录已从服务端刷新']) },

  resetSystem() {
    this.setData({ systemPrompt: this.data.defaultSystem })
    this.showResult('已恢复默认人设', 'info', ['点「保存规则」后才会写入服务端'])
  },

  // 真实连通性测试：允许带还没保存的表单，避免逼用户先保存再测
  async testConn(e: any) {
    const id = e.currentTarget.dataset.provider || this.data.activeProvider
    const draft = this.formPayload()
    draft.activeProvider = (id && id !== 'off') ? id : 'deepseek'
    draft.aiEnabled = true
    this.setData({ busy: true })
    const res: any = await callAuto('ai/test', { draft }, '正在连接大模型...')
    this.setData({ busy: false })
    if (!res || !res.ok) {
      this.showResult('连接失败', 'error', [(res && res.message) || '服务端未响应', '常见原因：Key 无效 / Base URL 少了 /v1 / 模型名不对 / 本机网络不通 / 额度用尽。'])
      return
    }
    this.setData({ lastCall: res.data })
    this.showResult('连接成功', 'success', [
      'Provider：' + (res.data.provider || '-') + '　模型：' + (res.data.model || '-'),
      '耗时：' + (res.data.ms || 0) + ' ms',
      '模型回包：' + String(res.data.reply || '').slice(0, 160)
    ])
    this.loadLogs()
  },

  // ── 自定义模型（对齐小程序 addCustomModel / editCustomModel / deleteCustomModel / pickCustomModel）──
  addModel() {
    this.setData({ editingIdx: -1, customForm: { name: '', provider: 'openai', model: '', baseUrl: '', apiKey: '' } })
  },
  editModel(e: any) {
    const i = Number(e.currentTarget.dataset.idx)
    const m = this.data.customModels[i] || {}
    this.setData({
      editingIdx: i,
      customForm: { name: m.name || '', provider: m.provider || 'openai', model: m.model || '', baseUrl: m.baseUrl || '', apiKey: '' }
    })
  },
  async delModel(e: any) {
    const i = Number(e.currentTarget.dataset.idx)
    const m = this.data.customModels[i] || {}
    const r: any = await wx.showModal({ title: '确认删除', content: '确定删除模型「' + (m.name || '') + '」？' })
    if (!r || !r.confirm) return
    const list = this.data.customModels.slice()
    list.splice(i, 1)
    const patch: any = { customModels: list }
    // 若当前 Provider 指向被删模型，回退到 deepseek（对齐小程序 deleteCustomModel）
    if (this.data.activeProvider === 'custom:' + m.name) patch.activeProvider = 'deepseek'
    this.setData({ customModels: list, editingIdx: null })
    await this.save(patch, '模型已删除')
  },
  onCustomField(e: any) {
    const f = e.currentTarget.dataset.field
    this.setData({ ['customForm.' + f]: e.target.value })
  },
  submitModel() {
    const f = this.data.customForm
    if (!f.name || !f.model) { wx.showToast({ title: '名称和模型必填', icon: 'none' }); return }
    const list = this.data.customModels.slice()
    const old = this.data.editingIdx >= 0 ? list[this.data.editingIdx] : null
    const entry: any = {
      name: String(f.name).trim(), provider: String(f.provider || 'openai').trim(),
      model: String(f.model).trim(), baseUrl: String(f.baseUrl || '').trim()
    }
    if (String(f.apiKey || '').trim()) entry.apiKey = String(f.apiKey).trim()
    else if (old && old.hasKey) entry.clearKey = false   // 没改 Key：服务端按 name 保留原值
    if (this.data.editingIdx === -1) list.push(entry)
    else list[this.data.editingIdx] = entry
    this.setData({ customModels: list, editingIdx: null })
    wx.showToast({ title: '已加入列表，点「保存模型列表」生效', icon: 'none' })
  },
  cancelModel() { this.setData({ editingIdx: null }) },
  async pickModel(e: any) {
    const m = this.data.customModels[Number(e.currentTarget.dataset.idx)] || {}
    if (!m.hasKey && !m.apiKey) {
      wx.showModal({ title: '无法切换', content: '模型「' + (m.name || '') + '」尚未配置 API Key，请先编辑补全', showCancel: false })
      return
    }
    this.setData({ activeProvider: 'custom:' + m.name, aiEnabled: true })
    const res: any = await call('ai/config/set', { activeProvider: 'custom:' + m.name, aiEnabled: true })
    if (!res || !res.ok) { wx.showModal({ title: '切换失败', content: (res && res.message) || '', showCancel: false }) }
    await this.load()
  },
  saveModels() { return this.save({ customModels: this.data.customModels }, '模型列表已保存') },

  // ── 对话测试台（可停止）──
  onChatInput(e: any) { this.setData({ chatInput: e.target.value }) },
  async sendChat() {
    if (this.data.chatGenerating) return
    if (this.data.needBot) {
      wx.showModal({ title: '无法使用 AI', content: '请先绑定并激活一个机器人，再为其配置大模型。', showCancel: false })
      return
    }
    const text = String(this.data.chatInput || '').trim()
    if (!text) { wx.showToast({ title: '请输入内容', icon: 'none' }); return }
    const history = this.data.chatMessages
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
      .map((m: any) => ({ role: m.role, content: m.content }))
    history.push({ role: 'user', content: text })

    this.setData({
      chatMessages: this.data.chatMessages.concat([{ role: 'user', content: text }]),
      chatInput: '', chatGenerating: true
    })
    const ctl = new AbortController()
    ;(this as any)._abort = ctl
    try {
      const res: any = await call('ai/chat', { messages: history }, { signal: ctl.signal })
      if (!res || !res.ok) {
        if (res && res.message === '已停止生成') return   // stopChat 已反馈，不重复加消息
        this.setData({
          chatGenerating: false,
          chatMessages: this.data.chatMessages.concat([{ role: 'system', content: '[失败] ' + ((res && res.message) || 'AI 对话失败') }])
        })
        return
      }
      this.setData({
        chatGenerating: false,
        chatMessages: this.data.chatMessages.concat([{ role: 'assistant', content: (res.data && res.data.reply) || '(无内容返回)' }]),
        lastCall: res.data
      })
      this.loadLogs()
    } catch (err: any) {
      if (!(ctl.signal.aborted)) {
        this.setData({
          chatGenerating: false,
          chatMessages: this.data.chatMessages.concat([{ role: 'system', content: '[网络错误] ' + ((err && err.message) || '请求失败') }])
        })
      }
    } finally {
      ;(this as any)._abort = null
    }
  },
  stopChat() {
    if (!(this as any)._abort) return
    ;(this as any)._abort.abort()
    ;(this as any)._abort = null
    this.setData({
      chatGenerating: false,
      chatMessages: this.data.chatMessages.concat([{ role: 'system', content: '已停止生成（请求已中断，上游连接同时释放）' }])
    })
  },
  clearChat() {
    if ((this as any)._abort) this.stopChat()
    this.setData({ chatMessages: [], chatInput: '', chatGenerating: false })
  },

  async clearLogs() {
    const r: any = await wx.showModal({ title: '确认清空', content: '清空当前机器人的全部 AI 调用记录？' })
    if (!r || !r.confirm) return
    const res: any = await callAuto('ai/logs/clear', {}, '清空中...')
    if (res && res.ok) { this.setData({ logs: [], stats: { total: 0, ok: 0, avgMs: 0 } }); this.showResult('已清空', 'success', ['调用记录已清空']) }
  },

  // ── 第三方 API Keys：高德 / 百度 / 快递100 三张服务卡片 ──
  // 卡片字段与小程序 ai.js 的 SERVICE_CARDS 逐字一致；布局对齐 ai.wxml。
  async loadKeys() {
    this.setData({ keysLoading: true })
    const res: any = await call('ai/api-keys/get', {})
    if (!res || !res.ok) {
      this.setData({ keysLoading: false })
      this.showResult('服务密钥加载失败', 'error', [(res && res.message) || '服务端未响应'])
      return
    }
    const v = res.data || {}
    const values: any = {}
    const cleared: any = {}
    for (const card of v.cards || []) {
      for (const f of card.fields || []) {
        // secret 字段服务端只回掩码 ⇒ 输入框永远留空；非 secret 才回显真值。
        values[f.key] = f.secret ? '' : (f.value || '')
        cleared[f.key] = false
      }
    }
    this.setData({
      keysLoading: false,
      keyNeedBot: !!v.needBot,
      keyCards: v.cards || [],
      keyCity: v.city || '',
      keyStatus: v.status || {},
      keyValues: values,
      keyClear: cleared,
      keyRevealed: {}
    })
  },

  onKeyField(e: any) {
    const k = e.currentTarget.dataset.field
    this.setData({ ['keyValues.' + k]: e.target.value, ['keyClear.' + k]: false })
  },

  keyFieldMeta(k: string) {
    for (const card of (this.data.keyCards || [])) {
      for (const f of (card.fields || [])) {
        if (f.key === k) return f
      }
    }
    return null
  },

  // 与 toggleReveal 同理：默认 get 只回掩码，secret 字段输入框值恒为空；
  // 点「显示」时向后端要一次明文（ai/api-keys/reveal），点「隐藏」立即清除。
  async toggleKeyReveal(e: any) {
    const k = e.currentTarget.dataset.field
    const revealing = !this.data.keyRevealed[k]
    if (!revealing) {
      this.setData({ ['keyValues.' + k]: '', ['keyRevealed.' + k]: false })
      return
    }
    if (String((this.data.keyValues || {})[k] || '')) { this.setData({ ['keyRevealed.' + k]: true }); return }
    const meta = this.keyFieldMeta(k)
    if (!meta || !meta.secret || !meta.hasValue) { wx.showToast({ title: '该字段尚未配置', icon: 'none' }); return }
    this.setData({ ['keyRevealLoading.' + k]: true })
    try {
      const res: any = await call('ai/api-keys/reveal', { field: k })
      if (!res || !res.ok) { wx.showToast({ title: (res && res.message) || '无法显示', icon: 'none' }); return }
      this.setData({ ['keyValues.' + k]: res.data.value, ['keyRevealed.' + k]: true })
    } finally {
      this.setData({ ['keyRevealLoading.' + k]: false })
    }
  },

  toggleKeyCard(e: any) {
    const id = e.currentTarget.dataset.card
    this.setData({ ['keyHidden.' + id]: !this.data.keyHidden[id] })
  },

  toggleKeyClear(e: any) {
    const k = e.currentTarget.dataset.field
    const on = !this.data.keyClear[k]
    const patch: any = { ['keyClear.' + k]: on }
    if (on) patch['keyValues.' + k] = ''
    this.setData(patch)
  },

  async saveKeyCard(e: any) {
    const id = e.currentTarget.dataset.card
    const card = (this.data.keyCards || []).filter((c: any) => c.id === id)[0]
    if (!card) return
    const values: any = {}
    const clear: string[] = []
    for (const f of card.fields || []) {
      const val = String((this.data.keyValues || {})[f.key] || '').trim()
      if (val) values[f.key] = val
      if (this.data.keyClear[f.key]) clear.push(f.key)
    }
    if (!Object.keys(values).length && !clear.length) {
      this.showResult('没有需要保存的改动', 'info',
        ['输入框留空表示不修改已保存的值；要删除已存 Key 请点「清空」后再保存。'])
      return
    }
    this.setData({ keyBusy: id })
    const res: any = await call('ai/api-keys/set', { card: id, values, clear })
    this.setData({ keyBusy: '' })
    if (!res || !res.ok) {
      this.showResult('保存失败', 'error', [(res && res.message) || '服务端未响应'])
      return
    }
    const temp = !!(res.data && res.data.persisted === false)
    this.showResult(card.name + (temp ? ' 暂存成功' : ' 已保存'), temp ? 'warn' : 'success', [
      res.message || '配置已保存',
      '密钥按机器人隔离保存在本机，页面只显示掩码；高德 Key 会被早报天气与地理编码真调用。'
    ])
    await this.loadKeys()
  },

  async testKeyCard(e: any) {
    const id = e.currentTarget.dataset.card
    if (id !== 'amap') {
      this.showResult('暂无可自检的接口', 'info', ['桌面端当前没有该服务的上游调用入口，不会发起外部请求。'])
      return
    }
    this.setData({ keyBusy: id })
    const res: any = await call('ai/api-keys/test', { card: id })
    this.setData({ keyBusy: '' })
    if (!res || !res.ok) {
      this.showResult('高德连通性检查未通过', 'error', [
        (res && res.message) || '服务端未响应',
        '常见原因：Key 无效 / 未开通 Web 服务类型 / 本机网络不通。'
      ])
      return
    }
    const v = res.data || {}
    this.showResult('高德连通性检查通过', 'success', [
      res.message || '地理编码已返回真实地址',
      v.address ? ('解析地址：' + v.address) : '',
      v.location ? ('坐标：' + v.location) : ''
    ].filter(Boolean))
  },

  // ── 在线数据源（ShowAPI AppKey）──
  // 与「模块与插件 → 在线数据源」共用 plugin_credentials 唯一真源；三个 action 全为登录态。
  // 页面只展示后端返回的掩码，明文只存在于输入框，保存后立即清空。
  async loadPlgCred() {
    this.setData({ plgCredLoading: true, plgCredError: '' })
    const res: any = await call('plugin/runtime/credential/get', {})
    if (!res || !res.ok) {
      this.setData({ plgCredLoading: false, plgCredError: (res && res.message) || '在线数据源凭据加载失败' })
      return
    }
    this.setData({
      plgCredLoading: false, plgCred: res.data || null,
      plgCredInput: '', plgCredReveal: false, plgCredClear: false
    })
  },

  onPlgCredField(e: any) {
    this.setData({ plgCredInput: e.target.value, plgCredClear: false })
  },

  // 与 toggleReveal 同理：默认 get 只回掩码，输入框值恒为空；
  // 点「显示」时向后端要一次明文（plugin/runtime/credential/reveal），点「隐藏」立即清除。
  async togglePlgCredReveal() {
    const revealing = !this.data.plgCredReveal
    if (!revealing) {
      this.setData({ plgCredReveal: false, plgCredInput: '' })
      return
    }
    if (String(this.data.plgCredInput || '')) { this.setData({ plgCredReveal: true }); return }
    const plgField = ((this.data.plgCred && this.data.plgCred.fields) || [])
      .filter((f: any) => f.key === 'showapiAppKey')[0] || null
    if (!(plgField && plgField.hasValue)) { wx.showToast({ title: '尚未配置 AppKey', icon: 'none' }); return }
    this.setData({ plgCredBusy: 'reveal' })
    try {
      const res: any = await call('plugin/runtime/credential/reveal', {})
      if (!res || !res.ok) { wx.showToast({ title: (res && res.message) || '无法显示', icon: 'none' }); return }
      this.setData({ plgCredInput: res.data.value, plgCredReveal: true })
    } finally {
      this.setData({ plgCredBusy: '' })
    }
  },

  togglePlgCredClear() {
    const on = !this.data.plgCredClear
    const patch: any = { plgCredClear: on }
    if (on) patch.plgCredInput = ''
    this.setData(patch)
  },

  togglePlgCredFold() {
    this.setData({ plgCredFold: !this.data.plgCredFold })
  },

  async savePlgCred() {
    const val = String(this.data.plgCredInput || '').trim()
    const clear = this.data.plgCredClear ? ['showapiAppKey'] : []
    if (!val && !clear.length) {
      this.showResult('没有需要保存的改动', 'info',
        ['输入框留空表示不修改已保存的 AppKey；要删除已存 Key 请点「清空」后再保存。'])
      return
    }
    this.setData({ plgCredBusy: 'save' })
    const res: any = await call('plugin/runtime/credential/set', {
      values: val ? { showapiAppKey: val } : {}, clear
    })
    // 成败都要立刻清掉明文，避免它一直留在页面内存里。
    this.setData({ plgCredBusy: '', plgCredInput: '', plgCredClear: false })
    if (!res || !res.ok) {
      this.showResult('保存失败', 'error', [(res && res.message) || '服务端未响应'])
      return
    }
    const temp = !!(res.data && res.data.persisted === false)
    this.showResult(temp ? 'AppKey 已暂存（未持久化）' : 'AppKey 已保存', temp ? 'warn' : 'success', [
      res.message || '配置已保存',
      '密钥按机器人隔离保存在本机，页面只显示掩码；QQ 里说出菜名会用它真查菜谱大全。'
    ])
    await this.loadPlgCred()
  },

  async testPlgCred() {
    this.setData({ plgCredBusy: 'test' })
    const res: any = await call('plugin/runtime/credential/test', {})
    this.setData({ plgCredBusy: '' })
    if (!res || !res.ok) {
      this.showResult('ShowAPI 连通性检查未通过', 'error', [
        (res && res.message) || '服务端未响应',
        '常见原因：AppKey 无效 / 未开通菜谱大全 / 本机网络不通。没有保存 Key 时不会发起请求。'
      ])
      return
    }
    const v = res.data || {}
    this.showResult('ShowAPI 连通性检查通过', 'success', [
      res.message || '分类接口已返回真实数据',
      v.categoryCount !== undefined ? ('一级分类 ' + v.categoryCount + ' 个 · ' + v.ms + 'ms') : ''
    ].filter(Boolean))
  },

  render(ctx: any) {
    const d = ctx.data
    // ShowAPI 凭据字段只从后端 publicView 的 fields 里取，页面自己不拼任何明文。
    const plgField = ((d.plgCred && d.plgCred.fields) || [])
      .filter((f: any) => f.key === 'showapiAppKey')[0] || null
    const plgConfigured = !!(plgField && plgField.hasValue)
    const plgNeedBot = d.keyNeedBot || !!(d.plgCred && d.plgCred.needBot)
    const TABS: any[] = [
      { key: 'models', name: '服务商配置' },
      { key: 'keys', name: '第三方 API Keys' },
      { key: 'custom', name: '自定义模型' },
      { key: 'rules', name: '人设与触发' },
      { key: 'chat', name: '对话测试' },
      { key: 'logs', name: '调用记录' }
    ]
    const fmt = (t: any) => {
      if (!t) return '-'
      const dt = new Date(t)
      return isNaN(dt.getTime()) ? String(t) : dt.toLocaleString('zh-CN', { hour12: false })
    }
    const statusBadge = (on: boolean) => <span className={'badge ' + (on ? 'ok' : 'bad')}>{on ? '已开启' : '已关闭'}</span>

    return (
      <div className="page-ai">
        <h2>AI 助手</h2>
        <BriefNote tone="info">集中管理大模型 Provider、API Keys 与自定义模型；配置按机器人隔离，网关自动读取最新配置，无需重启。命令精确命中时优先返回固定文案，未命中才交给 AI。</BriefNote>

        {d.needBot && (
          <div className="card ai-gate">
            <b>尚未绑定 / 激活机器人</b>
            <div className="meta">每个机器人的大模型配置彼此隔离、互不共享。请先在「设置 → 我的机器人」绑定并激活，再回来配置；未配置的机器人不会使用任何大模型能力。</div>
            <div className="btn-row"><button className="btn ghost" onClick={ctx.goSettings}>前往「设置」绑定机器人</button></div>
          </div>
        )}

        {/* 顶部状态栏：总开关 + Provider 即时切换 + 四项概览 */}
        <div className="card">
          <div className="btn-row">
            <b>AI 助手</b>
            {statusBadge(d.aiEnabled)}
            <span className={'badge ' + (d.configured ? 'ok' : 'warn')}>{d.configured ? '配置齐全' : '待配置'}</span>
            <span className="meta">当前机器人 {d.botAppId || '—'}</span>
            <button className="btn ghost" onClick={ctx.toggleEnabled} disabled={d.needBot || d.busy}>
              {d.aiEnabled ? '关闭 AI' : '启用 AI'}
            </button>
            <button className="btn ghost" onClick={ctx.runDiagnose} disabled={d.needBot || d.diagLoading}>
              {d.diagLoading ? '自检中…' : '链路自检'}
            </button>
          </div>
          <div className="meta">{d.loading ? '加载中…' : (d.statusReason || '—')}</div>
          <div className="field">
            <label>当前 Provider</label>
            <select value={d.activeProvider} onChange={ctx.onProviderChange} disabled={d.needBot}>
              {(d.options || []).map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <span className="meta">切换后立即保存到服务端，网关同步生效</span>
          </div>
          <div className="cards">
            <div className="stat"><span className="meta">当前模型</span><b>{d.configured ? d.activeProvider : '未配置'}</b></div>
            <div className="stat"><span className="meta">触发方式</span><b>{d.trigger === 'always' ? '直接回复' : d.trigger === 'prefix' ? '前缀触发' : '仅群内被@'}</b></div>
            <div className="stat"><span className="meta">最近调用</span><b>{d.stats.total || 0} 条（成功 {d.stats.ok || 0}）</b></div>
            <div className="stat"><span className="meta">平均耗时</span><b>{d.stats.avgMs || 0} ms</b></div>
          </div>
        </div>

        {/* 群回复链路自检：只读结果，逐条给可执行的排查项 */}
        {d.diag && (
          <div className="card">
            <div className="btn-row">
              <b>群回复链路自检</b>
              <span className={'badge ' + (d.diag.verdict === 'ok' ? 'ok' : d.diag.verdict === 'warn' ? 'warn' : 'bad')}>
                {d.diag.verdict === 'ok' ? '正常' : d.diag.verdict === 'warn' ? '需留意' : '异常'}
              </span>
              <span className="meta">机器人 {d.diag.botAppId || '—'}</span>
              <button className="btn ghost" onClick={ctx.runDiagnose} disabled={d.diagLoading}>重新自检</button>
              <button className="link" onClick={() => ctx.setData({ diag: null })}>关闭</button>
            </div>
            <div className="meta">只读检查：配置 / 网关 / 最近消息 / 自动回复调用记录，不会触发大模型或平台接口。</div>
            {(d.diag.findings || []).map((f: string, i: number) => <div className="meta" key={i}>• {f}</div>)}
          </div>
        )}

        <div className="tabs">
          {TABS.map((t: any) => (
            <button key={t.key} className={'tab ' + (d.tab === t.key ? 'active' : '')} data-tab={t.key} onClick={ctx.switchTab}>{t.name}</button>
          ))}
        </div>

        {/* ── 服务商配置 ── */}
        {d.tab === 'models' && (
          <div>
            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.saveAll} disabled={d.needBot}>保存全部配置</button>
              <button className="btn ghost" onClick={ctx.reload}>重新加载</button>
              <button className="btn ghost" onClick={ctx.goServices}>查看服务开关</button>
            </div>
            {Object.keys(d.presets || {}).map((id: string) => {
              const p = d.providers[id] || {}
              const preset = d.presets[id] || {}
              const revealed = !!d.revealed[id]
              return (
                <div className="card" key={id}>
                  <div className="btn-row">
                    <b>{preset.name || id}</b>
                    <span className={'badge ' + (p.hasKey ? 'ok' : 'warn')}>{p.hasKey ? 'Key 已保存' : 'Key 未配置'}</span>
                    {d.activeProvider === id && <span className="badge ok">当前使用中</span>}
                  </div>
                  <div className="meta">OpenAI 兼容接口 /chat/completions。Base URL 需以 /v1 结尾（按服务商文档）。</div>
                  <div className="field"><label>Base URL</label>
                    <input className="input" data-provider={id} data-field="baseUrl" value={p.baseUrl || ''} placeholder={preset.baseUrl || 'https://.../v1'} onChange={ctx.onField} disabled={d.needBot} />
                  </div>
                  <div className="field"><label>模型名</label>
                    <input className="input" data-provider={id} data-field="model" value={p.model || ''} placeholder={preset.model || 'model-name'} onChange={ctx.onField} disabled={d.needBot} />
                  </div>
                  <div className="field"><label>API Key</label>
                    <input className="input" type={revealed ? 'text' : 'password'} data-provider={id} data-field="apiKey" value={p.apiKey || ''}
                      placeholder={p.hasKey ? ('已保存 ' + (p.apiKeyMask || '****') + '（留空不修改）') : 'sk-...'}
                      onChange={ctx.onField} disabled={d.needBot} />
                    <button className="link" data-key={id} onClick={ctx.toggleReveal} disabled={d.revealLoading && d.revealLoading[id]}>{revealed ? '隐藏' : '显示'}</button>
                    {(p.hasKey || p.apiKey) && <button className="link danger" data-provider={id} onClick={ctx.clearKey}>清空</button>}
                  </div>
                  <div className="sub-actions">
                    <button className="btn ghost" data-provider={id} onClick={ctx.saveCard} disabled={d.needBot}>保存本卡片</button>
                    <button className="btn ghost" data-provider={id} onClick={ctx.testConn} disabled={d.needBot || d.busy}>测试连接</button>
                  </div>
                </div>
              )
            })}
            <div className="card">
              <b>安全提示</b>
              <div className="meta">API Key 仅保存在本机数据库，默认只显示掩码（前 4 位 + 后 4 位）；点「显示」会向后端要一次明文临时查看，隐藏后立即从内存清除，绝不写日志或落盘明文。请勿在他人面前展示或截图录屏。</div>
            </div>
          </div>
        )}

        {/* ── 第三方 API Keys：对齐小程序 ai.js SERVICE_CARDS / ai.wxml 卡片布局 ── */}
        {d.tab === 'keys' && (
          <div className="ai-keys">
            <div className="card ai-keys-intro">
              <div className="btn-row wrap">
                <b><Ico icon="eye" size={16} />第三方 API Keys</b>
                <button className="btn ghost" onClick={ctx.loadKeys} disabled={d.keysLoading}>
                  {d.keysLoading ? '加载中…' : '重新加载'}
                </button>
              </div>
              <div className="meta">按小程序 pages/ai 的服务卡片布局：逐卡保存、行内明文切换、可折叠。密钥按机器人隔离保存在本机，页面只显示掩码（输入框留空表示不修改）。</div>
              <div className="meta">当前状态：高德 {d.keyStatus.amap && d.keyStatus.amap.configured ? '已配置' : '未配置'} · 百度 {d.keyStatus.baidu && d.keyStatus.baidu.configured ? '已配置' : '未配置'} · 快递100 {d.keyStatus.kuaidi && d.keyStatus.kuaidi.configured ? '已配置' : '未配置'} · 菜谱大全（ShowAPI） {plgConfigured ? '已配置' : '未配置'} · 默认城市 {d.keyCity || '上海'}</div>
              {d.keyNeedBot && <div className="meta ai-keys-warn">尚未绑定 / 激活机器人：服务密钥按机器人隔离，请先到「设置 → 我的机器人」绑定后再保存。</div>}
            </div>

            {(d.keyCards || []).map((card: any) => {
              const folded = !!d.keyHidden[card.id]
              const busy = d.keyBusy === card.id
              return (
                <div className={'card ai-keys-card ai-keys-' + card.color + (folded ? ' is-fold' : '')} key={card.id}>
                  <div className="ai-keys-top">
                    <b>{card.name}</b>
                    <span className={'badge ' + (card.complete ? 'ok' : 'warn')}>
                      {card.complete ? '已配置' : ('未配置' + (card.missing && card.missing.length ? '（缺 ' + card.missing.join(' / ') + '）' : ''))}
                    </span>
                    <div className="ai-keys-actions">
                      <button className="btn ghost mini" data-card={card.id} onClick={ctx.saveKeyCard}
                        disabled={d.keyNeedBot || busy}>{busy ? '保存中…' : '保存本卡片'}</button>
                      {card.id === 'amap' && (
                        <button className="btn ghost mini" data-card={card.id} onClick={ctx.testKeyCard}
                          disabled={d.keyNeedBot || busy}>检查连通</button>
                      )}
                      <button className="link" data-card={card.id} onClick={ctx.toggleKeyCard}>
                        {folded ? '展开' : '收起'}
                      </button>
                    </div>
                  </div>
                  {!folded && (
                    <div className="ai-keys-body">
                      <div className="meta ai-keys-desc">{card.desc}</div>
                      <div className="ai-keys-grid">
                        {(card.fields || []).map((f: any) => {
                          const revealed = !!d.keyRevealed[f.key]
                          const clearPending = !!d.keyClear[f.key]
                          return (
                            <div className="ai-keys-row" key={f.key}>
                              <label>{f.label}</label>
                              <div className="ai-keys-input-wrap">
                                <input className={'input' + (f.secret ? ' ai-keys-secret' : '')}
                                  type={f.secret && !revealed ? 'password' : 'text'}
                                  data-field={f.key}
                                  value={d.keyValues[f.key] || ''}
                                  placeholder={f.secret && f.hasValue
                                    ? ('已保存 ' + (f.mask || '****') + '（留空不修改）')
                                    : f.hint}
                                  onChange={ctx.onKeyField}
                                  disabled={d.keyNeedBot || clearPending} />
                                {f.secret && (
                                  <button className="ai-keys-eye" data-field={f.key}
                                    onClick={ctx.toggleKeyReveal} disabled={d.keyRevealLoading && d.keyRevealLoading[f.key]}
                                    title={revealed ? '隐藏' : '显示'}>
                                    <Ico icon={revealed ? 'eyeOff' : 'eye'} size={15} />
                                  </button>
                                )}
                              </div>
                              {f.hasValue && (
                                <button className={'link ' + (clearPending ? '' : 'danger')}
                                  data-field={f.key} onClick={ctx.toggleKeyClear}>
                                  {clearPending ? '撤销清空' : '清空'}
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                      <div className="meta ai-keys-usage">{card.usage}</div>
                    </div>
                  )}
                </div>
              )
            })}

            {/* 在线数据源：ShowAPI AppKey。独立 ak-plg-* 结构，不改动上面三张服务卡的渲染契约 */}
            <div className={'card ak-plg-card' + (d.plgCredFold ? ' ak-plg-fold' : '')}>
              <div className="ak-plg-top">
                <b>ShowAPI · 15 个在线插件共用一把 AppKey</b>
                {/* 推荐有礼：官方邀请链接，双方各得 15000 积分。原生 <a> 外链：网页版新标签打开，
                    Electron 由主进程 setWindowOpenHandler 转系统浏览器（不走 QQ 平台白名单）。 */}
                <a className="ak-plg-referral" href="https://www.showapi.com/from/1a20b1abf47" target="_blank" rel="noopener noreferrer" title="打开 ShowAPI 官方推荐有礼页面（邀请好友双方各得 15000 积分）">🎁 推荐有礼</a>
                <span className={'badge ' + (plgConfigured ? 'ok' : 'warn')}>
                  {plgConfigured ? '已配置' : '未配置'}
                </span>
                <div className="ak-plg-actions">
                  <button className="btn ghost mini" onClick={ctx.savePlgCred}
                    disabled={plgNeedBot || !!d.plgCredBusy}>
                    {d.plgCredBusy === 'save' ? '保存中…' : '保存凭据'}
                  </button>
                  <button className="btn ghost mini" onClick={ctx.testPlgCred}
                    disabled={plgNeedBot || !!d.plgCredBusy}>检查连通</button>
                  <button className="link" onClick={ctx.togglePlgCredFold}>
                    {d.plgCredFold ? '展开' : '收起'}
                  </button>
                </div>
              </div>
              {!d.plgCredFold && (
                <div className="ak-plg-body">
                  <div className="meta">配置 ShowAPI 的 appKey；只需 appKey，应用 id 不用填。还没有 AppKey？点上方「🎁 推荐有礼」通过推荐链接注册，好友完成注册并实名认证后，双方各得 15,000 平台积分，可用于升级免费接口权益等级。插件中心当前 15 个在线插件（藏头诗生成、在线疾病查询、周公解梦、健康知识、在线星座配对、在线星座运势、在线热搜、网络搜索热词排行、黄历查询、在线新闻、号码吉凶测算、在线诗词、毒鸡汤生成、在线菜谱、生肖运势查询）共用同一把 AppKey（鉴权都是 query 参数 appKey），填一次即可十五用；未保存 Key 时这 15 个在线插件都不会发起请求，也不会返回演示数据。</div>
                  <div className="ak-plg-row">
                    <label>AppKey</label>
                    <div className="ak-plg-input-wrap">
                      <input className="input ak-plg-secret"
                        type={d.plgCredReveal ? 'text' : 'password'}
                        value={d.plgCredInput || ''}
                        placeholder={plgConfigured
                          ? ('已保存 ' + (plgField.mask || '****') + '（留空不修改）')
                          : '在 www.showapi.com 控制台 → 我的应用 查看 appKey'}
                        onChange={ctx.onPlgCredField}
                        disabled={plgNeedBot || d.plgCredClear} />
                      <button className="ak-plg-eye" onClick={ctx.togglePlgCredReveal}
                        title={d.plgCredReveal ? '隐藏' : '显示'}>
                        <Ico icon={d.plgCredReveal ? 'eyeOff' : 'eye'} size={15}></Ico>
                      </button>
                    </div>
                    {plgConfigured && (
                      <button className={'link ' + (d.plgCredClear ? '' : 'danger')}
                        onClick={ctx.togglePlgCredClear}>
                        {d.plgCredClear ? '撤销清空' : '清空'}
                      </button>
                    )}
                  </div>
                  {d.plgCredError && <div className="meta ak-plg-err">{d.plgCredError}</div>}
                  <div className="meta ak-plg-usage">这份 AppKey 与「模块与插件 → 在线数据源」是同一份凭据，按机器人隔离保存在本机；插件中心全部 15 个 ShowAPI 在线插件都只读这一个字段，没有第二把 Key。在 QQ 里说出本地未收录的菜名会真查菜谱大全，说出新闻意图（如「科技新闻」「热搜」）会真查新闻 109，说出健康意图（如「养生知识」）会真查健康知识 90，说出解梦意图（如「梦见蛇」「周公解梦 考试」）会真查周公解梦 1601，说出疾病名称（如「感冒」「高血压」「糖尿病的症状」）会真查疾病查询 546，说出「热搜」「微博热搜」「今日热搜榜」会真查热搜 3628，说出朝代 / 诗人 / 诗词名（如「唐诗」「李白」「静夜思」）会真查唐诗宋词元曲 1620；其余 8 个插件（藏头诗、星座运势、星座配对、热词排行、黄历、号码吉凶、毒鸡汤、生肖运势）同样共用这一把 Key，无需另行填写。「检查连通」真调分类接口并逐字回上游错误，通过即代表这把 Key 已生效；各接口是否另有权限以上游返回为准。</div>
                </div>
              )}
            </div>

            <div className="card">
              <b>安全提示</b>
              <div className="meta">第三方密钥仅保存在本机数据库，按机器人隔离；默认只显示掩码。点「显示」眼睛会向后端要一次明文临时查看，隐藏后立即从内存清除，不会明文回传或落盘。百度 / 快递100 目前在桌面端没有上游调用入口，保存后不会被假调用，状态命令会如实显示配置情况。ShowAPI AppKey 由主程序注入请求，插件本身拿不到明文。</div>
            </div>
          </div>
        )}

        {/* ── 自定义模型 ── */}
        {d.tab === 'custom' && (
          <div className="card">
            <div className="btn-row"><b>自定义大模型</b><span className="meta">OpenAI 兼容通道，按名称切换为当前 Provider</span></div>
            {(d.customModels || []).length === 0 && <div className="empty">暂无自定义模型，点「新增模型」添加。</div>}
            {(d.customModels || []).map((m: any, i: number) => (
              <div className="list-item" key={m.name + i}>
                <div className="btn-row">
                  <b>{m.name}</b>
                  <span className="meta">{m.provider} / {m.model}</span>
                  <span className={'badge ' + (m.hasKey || m.apiKey ? 'ok' : 'warn')}>{(m.hasKey || m.apiKey) ? 'Key 已配置' : 'Key 未配置'}</span>
                  {d.activeProvider === 'custom:' + m.name && <span className="badge ok">当前</span>}
                </div>
                <div className="sub-actions">
                  <button className="link" data-idx={i} onClick={ctx.pickModel}>切换为当前</button>
                  <button className="link" data-idx={i} onClick={ctx.editModel}>编辑</button>
                  <button className="link danger" data-idx={i} onClick={ctx.delModel}>删除</button>
                </div>
              </div>
            ))}
            <div className="btn-row wrap">
              <button className="btn ghost" onClick={ctx.addModel}>新增模型</button>
              <button className="btn" onClick={ctx.saveModels} disabled={d.needBot}>保存模型列表</button>
            </div>
            {d.editingIdx !== null && (
              <div className="subform ai-form">
                <b>{d.editingIdx === -1 ? '新增模型' : '编辑模型'}</b>
                {[['name', '名称'], ['provider', 'Provider'], ['model', '模型名'], ['baseUrl', 'Base URL'], ['apiKey', 'API Key']].map(([f, label]: any) => (
                  <div className="field" key={f}><label>{label}</label>
                    <input className="input" type={f === 'apiKey' ? 'password' : 'text'} data-field={f}
                      value={(d.customForm as any)[f] || ''}
                      placeholder={f === 'apiKey' && d.editingIdx >= 0 ? '留空表示不修改已保存的 Key' : ''}
                      onChange={ctx.onCustomField} />
                  </div>
                ))}
                <div className="btn-row">
                  <button className="btn" onClick={ctx.submitModel}>提交到列表</button>
                  <button className="btn ghost" onClick={ctx.cancelModel}>取消</button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── 人设与触发 ── */}
        {d.tab === 'rules' && (
          <div className="card">
            <b>人设 / 系统提示词</b>
            <div className="meta">所有 AI 回复（群内、单聊、对话测试）共用这一份提示词。</div>
            <textarea value={d.systemPrompt} onChange={(e: any) => ctx.setData({ systemPrompt: e.target.value })} disabled={d.needBot} />
            <div className="btn-row"><button className="btn ghost" onClick={ctx.resetSystem}>恢复默认人设</button></div>

            <div className="field"><label>触发方式</label>
              <select value={d.trigger} onChange={(e: any) => ctx.setData({ trigger: e.target.value })}>
                <option value="always">直接回复（单聊全部 / 群内被@）</option>
                <option value="prefix">带前缀才回复（群里不刷屏）</option>
                <option value="mention">仅群内被@（单聊不回）</option>
              </select>
            </div>
            {d.trigger === 'prefix' && (
              <div className="field"><label>前缀</label>
                <input className="input" value={d.prefix} onChange={(e: any) => ctx.setData({ prefix: e.target.value })} placeholder="/ai" />
              </div>
            )}
            <div className="field"><label>温度</label>
              <input className="input" type="number" min="0" max="2" step="0.1" data-field="temperature" value={d.temperature} onChange={ctx.onNumber} />
              <span className="meta">0 = 严谨，2 = 发散</span>
            </div>
            <div className="field"><label>最大 tokens</label>
              <input className="input" type="number" min="32" max="4000" data-field="maxTokens" value={d.maxTokens} onChange={ctx.onNumber} />
            </div>
            <div className="field"><label>上下文轮数</label>
              <input className="input" type="number" min="0" max="20" data-field="historyTurns" value={d.historyTurns} onChange={ctx.onNumber} />
              <span className="meta">0 = 不带历史；每条消息都会带上最近若干轮对话</span>
            </div>
            <div className="btn-row"><button className="btn" onClick={ctx.saveAll} disabled={d.needBot}>保存规则</button></div>
          </div>
        )}

        {/* ── 对话测试 ── */}
        {d.tab === 'chat' && (
          <div className="card">
            <div className="btn-row"><b>AI 对话测试</b><span className="meta">用当前 Provider 真实调用；生成中可停止</span></div>
            <div className="ai-chat-msgs">
              {(d.chatMessages || []).length === 0 && <div className="empty">在下方输入消息开始测试。当前 Provider：{d.activeProvider}</div>}
              {(d.chatMessages || []).map((m: any, i: number) => (
                <div className={'ai-chat-msg ai-chat-' + m.role} key={i}>
                  <span className="meta">{m.role === 'user' ? '我' : m.role === 'assistant' ? 'AI' : '系统'}</span>
                  <div className="pre">{m.content}</div>
                </div>
              ))}
            </div>
            {d.lastCall && <div className="meta">最近一次：{d.lastCall.model || '-'} · {d.lastCall.ms || 0} ms</div>}
            <textarea value={d.chatInput} placeholder="输入消息测试当前 Provider…" onChange={ctx.onChatInput} disabled={d.chatGenerating || d.needBot} />
            <div className="btn-row">
              {!d.chatGenerating
                ? <button className="btn" onClick={ctx.sendChat} disabled={d.needBot}>发送</button>
                : <button className="btn ghost" onClick={ctx.stopChat}>停止生成</button>}
              <button className="btn ghost" onClick={ctx.clearChat}>清空</button>
            </div>
          </div>
        )}

        {/* ── 调用记录 ── */}
        {d.tab === 'logs' && (
          <div className="card">
            <div className="btn-row">
              <b>调用记录</b>
              <span className="meta">最近 {d.logs.length} 条 · 成功 {d.stats.ok || 0} · 平均 {d.stats.avgMs || 0} ms</span>
              <button className="btn ghost" onClick={ctx.loadLogs}>刷新</button>
              <button className="link danger" onClick={ctx.clearLogs}>清空</button>
            </div>
            {d.logs.length === 0 && <div className="empty">暂无调用记录。配置好 Key 后点「测试连接」，或让机器人在 QQ 里回一条消息。</div>}
            {d.logs.length > 0 && (
              <table className="grid">
                <thead><tr><th>时间</th><th>来源</th><th>Provider</th><th>结果</th><th>耗时</th><th>输入 / 输出 / 错误</th></tr></thead>
                <tbody>
                  {d.logs.map((l: any) => (
                    <tr key={l.id}>
                      <td>{fmt(l.time)}</td>
                      <td>{l.source}</td>
                      <td>{l.provider || '-'}<div className="meta">{l.model || ''}</div></td>
                      <td><span className={'badge ' + (l.ok ? 'ok' : 'bad')}>{l.ok ? '成功' : '失败'}</span></td>
                      <td>{l.ok ? (l.ms + ' ms') : '-'}</td>
                      <td><div className="pre">{l.ok ? (l.input + ' → ' + l.output) : (l.error || '-')}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* 结果面板（对齐小程序 showResult） */}
        {d.result.visible && (
          <div className="card">
            <div className="btn-row">
              <b>{d.result.title}</b>
              <span className={'badge ' + (d.result.type === 'success' ? 'ok' : d.result.type === 'error' ? 'bad' : 'warn')}>
                {d.result.type === 'success' ? '成功' : d.result.type === 'error' ? '失败' : '提示'}
              </span>
              <button className="link" onClick={() => ctx.setData({ result: { visible: false, title: '', type: 'info', lines: [] } })}>关闭</button>
            </div>
            {d.result.lines.map((line: string, i: number) => <div className="meta" key={i}>• {line}</div>)}
          </div>
        )}
      </div>
    )
  }
})
