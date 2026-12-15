import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'

// 单聊 C2C：发送（文本/Markdown/图文卡片/输入中/富媒体/流式）· 最近联系人 · 收件箱 · 发送历史 · 撤回 · 被动回复。
// 契约对齐 QQ 官方文档（2026-11 核对）：
//   POST /v2/users/{openid}/messages — msg_type 0文本/2Markdown/6输入中/7富媒体/8图文卡片；
//     msg_id（来自 C2C_MESSAGE_CREATE 的 d.id）为被动回复，60 分钟内每条最多 4 次；
//     主动消息：认证 10 QPS、未认证 5 QPS 且 30 QPM；单关系 20 QPM、每好友每天 1000 条。
//   POST /v2/users/{openid}/stream_messages — 流式首片返回 stream_msg_id（响应 id），后续分片携带；
//     input_state 1生成中/10生成结束、index 从0递增、content_type text/markdown、input_mode replace/append。
//   POST /v2/users/{openid}/files — 富媒体先上传拿 file_info（srv_send_msg=false 不占主动频次）；
//     URL 直传 / base64 二进制直传（受官方单次上传上限约束）；file_type 1图/2视频/3语音/4文件。
//     更大文件的分片上传为独立后续能力，当前链路不做，超限如实失败不编造。
//   DELETE /v2/users/{openid}/messages/{id} — 发送超 2 分钟不可撤回。
//   markdown/card 下 content 必须空（22006）；card 一条同时出图与文 ⇒ 必须清空 imageUrl，否则退回双发。
//   昵称由云端反查，查不到用「QQ用户·尾4位」，绝不裸露 openid。
const MSG_TYPES = [
  { value: 'text', label: '文本（msg_type=0）', hint: '纯文本，content 为全文；URL 以裸链接显示，无超链接能力' },
  { value: 'markdown', label: 'Markdown（msg_type=2）', hint: '支持 # 标题、**加粗**、> 引用；官方要求 content 留空，否则 22006' },
  { value: 'card', label: '图文卡片（msg_type=8）', hint: '标题 1~50、描述 1~200，链接与配图必须 https；一条同时出图与文' },
  { value: 'input', label: '输入中（msg_type=6）', hint: '官方 input_notify：input_type=1、input_second 1~60 秒。对方看到"正在输入"状态，不显示正文；状态到时自动消失，无需单独关闭' },
  { value: 'media', label: '富媒体（msg_type=7）', hint: '先上传拿 file_info 再发（srv_send_msg=false 不占主动频次）。图片/视频/语音/文件均可；本地文件单次直传或公网 URL 直传，超限如实失败' },
  { value: 'stream', label: '流式消息（stream_messages）', hint: '按分片逐段发出，首片响应 id 即 stream_msg_id、后续分片携带，index 从 0 递增。replace=每片带全量前缀（已下发前缀不可改），append=每片只带增量。末片 input_state=10 结束' }
]
const TYPE_LABEL: any = {
  text: '文本', markdown: 'Markdown', card: '图文卡片', input: '输入中', media: '富媒体', stream: '流式'
}
const FILE_TYPES = [
  { value: 1, label: '图片 png/jpg' }, { value: 2, label: '视频 mp4' },
  { value: 3, label: '语音 silk' }, { value: 4, label: '文件' }
]

// 官方文档频控规则（发送单聊消息页 + C2C_MESSAGE_CREATE 事件页），逐条如实展示，不编造
const RATE_RULES = [
  '被动回复：收到消息后 60 分钟内、每条最多回复 4 次（msg_id 取自 C2C 事件 d.id）',
  '主动消息：认证 10 QPS；未认证 5 QPS 且 30 QPM',
  '单关系：20 QPM，每个好友每天最多接收 1000 条',
  '互动召回：用户对话后 30 天内 4 个周期各可下发 1 条（is_wakeup）',
  '撤回：发送超过 2 分钟的消息不可撤回'
]
const PASSIVE_WINDOW_MS = 60 * 60 * 1000  // 被动回复有效窗口：官方 60 分钟

function shortTime(ts: any) {
  if (!ts) return '--'
  const d = new Date(ts)
  if (isNaN(d.getTime())) return String(ts).slice(0, 16)
  const p = (n: number) => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export const C2cPage = Page({
  name: 'c2c',
  data: {
    // 发送表单
    form: {
      targetOpenid: '', content: '', msgType: 'text',
      card: { title: '', description: '', url: '', picUrl: '' },
      replyToMsgId: '',   // 被动回复：C2C 事件 d.id（inbox 记录的 srcMsgId），为空则是主动消息
      // 官方新增能力字段
      inputSecond: 5,                      // msg_type=6 输入中持续秒数（1~60）
      fileType: 1,                         // 富媒体类型 1图/2视频/3语音/4文件
      mediaUrl: '', fileData: '', fileName: '', fileInfo: '',  // 富媒体：URL / 本地 base64 / 已上传 file_info
      chunkSize: 120, chunkInterval: 0,    // 流式：每片字数（1~1000）/ 间隔毫秒（0~5000）
      inputMode: 'replace', contentType: 'markdown'  // 流式：replace|append / text|markdown
    },
    replyToLabel: '',   // 「正在回复 XXX 的消息」提示；空表示主动消息
    // 官方 11-16 新增：GET /v2/users/{user_openid}/info 用户基本信息（fail-closed）
    userInfo: null as any,
    userInfoLoading: false,
    userInfoError: '',
    // 官方 生成分享链接：POST /v2/generate_url_link → data.url（邀请用户添加机器人为好友，fail-closed）
    shareCallbackData: '',
    shareLink: null as any,
    shareLinkLoading: false,
    shareLinkError: '',
    typeIndex: 0,
    typeHint: MSG_TYPES[0].hint,
    rateRules: RATE_RULES,
    helpVisible: false,   // 官方频控规则默认收起，点「使用说明」才展开（不常驻占版面）
    recentUsers: [] as any[],
    userIndex: -1,
    userHint: '',
    // 收件箱
    inbox: [] as any[],
    selectedInboxIdx: -1,
    // 发送历史
    history: [] as any[],
    selectedHistoryIdx: -1,
    // 结果面板
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
    loading: false,
  },

  onLoad() {
    this.loadRecentUsers()
    this.loadHistory()
    this.loadInbox()
  },
  onShow() { this.loadHistory(); this.loadInbox() },

  async loadRecentUsers() {
    try {
      const res = await call('c2c/history', { limit: 100, direction: 'all' })
      const list = (res && res.data) || []
      const map: any = {}
      for (const it of list) {
        const oid = it._peerOpenid || ''
        if (!oid || map[oid]) continue
        map[oid] = { openid: oid, label: (it._name || '未知用户') + (it._time ? '（' + shortTime(it._time) + '）' : ''), lastTime: it._time }
      }
      const users = Object.values(map).slice(0, 15)
      this.setData({
        recentUsers: users, userIndex: users.length ? 0 : -1,
        userHint: users.length ? '已加载 ' + users.length + ' 个最近用户' : '',
        'form.targetOpenid': users.length ? (users[0] as any).openid : ''
      })
    } catch (e) { /* 用户列表失败不阻塞 */ }
  },

  async loadHistory() {
    try {
      const res = await call('c2c/history', { limit: 5, direction: 'out' })
      const list = ((res && res.data) || []).map((it: any) => ({
        ...it,
        _typeLabel: TYPE_LABEL[it.msgType] || it.msgType,
        _timeShort: shortTime(it._time),
        _contentPreview: String(it.content || '').slice(0, 60)
      }))
      this.setData({ history: list })
    } catch (e) { /* ignore */ }
  },

  async loadInbox() {
    try {
      const res = await call('c2c/inbox', { limit: 5 })
      const list = ((res && res.data) || []).map((it: any) => {
        const ageMs = it.receiveTime ? (Date.now() - new Date(it.receiveTime).getTime()) : -1
        const canPassive = !!it.srcMsgId && ageMs >= 0 && ageMs <= PASSIVE_WINDOW_MS
        return {
          ...it, _typeLabel: TYPE_LABEL[it.msgType] || it.msgType,
          _timeShort: shortTime(it._time), _contentPreview: String(it.content || '').slice(0, 50),
          _canPassive: canPassive,
          _passiveHint: !it.srcMsgId ? '无事件ID' : canPassive
            ? ('可被动回复 · 剩余 ' + Math.max(1, Math.round((PASSIVE_WINDOW_MS - ageMs) / 60000)) + ' 分钟')
            : '已超 60 分钟窗口'
        }
      })
      this.setData({ inbox: list })
    } catch (e) { /* ignore */ }
  },

  // ── 表单交互 ──
  onUserPick(e: any) {
    const idx = Number(e.target.value)
    const u: any = this.data.recentUsers[idx]
    if (u) this.setData({ userIndex: idx, ['form.targetOpenid']: u.openid, userInfo: null, userInfoError: '' })
  },
  onTargetInput(e: any) { this.setData({ ['form.targetOpenid']: e.target.value.trim(), userIndex: -1, userInfo: null, userInfoError: '' }) },

  // 官方 11-16 新增接口：只展示服务端真实响应；40184001 / 无凭据 / 空体一律 fail-closed
  async fetchOfficialUserInfo() {
    const uid = String(this.data.form.targetOpenid || '').trim()
    if (!uid) return wx.showToast({ title: '请先选择或输入目标 OpenID', icon: 'none' })
    this.setData({ userInfo: null, userInfoError: '', userInfoLoading: true })
    try {
      const res = await call('c2c/official_info', { userOpenid: uid })
      if (res && res.ok && res.data) this.setData({ userInfo: res.data })
      else this.setData({ userInfoError: (res && res.message) || '官方接口未返回真值（fail-closed）' })
    } catch (e: any) {
      this.setData({ userInfoError: (e && e.message) || '官方接口调用异常' })
    } finally {
      this.setData({ userInfoLoading: false })
    }
  },

  // 平台头像偶发过期/403：隐藏坏图，不影响文字信息
  onAvatarError(e: any) {
    const el = e && (e.currentTarget || e.target)
    if (el && el.style) el.style.display = 'none'
  },
  onContentInput(e: any) { this.setData({ ['form.content']: e.target.value }) },
  onTypePick(e: any) {
    const idx = Number(e.target.value)
    const t = MSG_TYPES[idx] || MSG_TYPES[0]
    this.setData({ typeIndex: idx, ['form.msgType']: t.value, typeHint: t.hint })
  },
  onCardInput(e: any) {
    const field = e.currentTarget.dataset.field
    if (field) this.setData({ ['form.card.' + field]: e.target.value })
  },
  onFormInput(e: any) {
    const field = e.currentTarget.dataset.field
    if (field) this.setData({ ['form.' + field]: e.target.value })
  },
  onFileTypePick(e: any) { this.setData({ ['form.fileType']: Number(e.target.value) || 1 }) },
  async onPickMediaFile(e: any) {
    const f = e && e.target && e.target.files && e.target.files[0]
    if (!f) return
    if (f.size > 5 * 1024 * 1024) {
      return this.showResult('文件过大', 'error', ['本地单次直传限 5MB（官方硬限制），请压缩后重试或改用公网 URL'])
    }
    try {
      const dataUrl = await new Promise<string>((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(String(r.result || ''))
        r.onerror = () => rej(new Error('读取文件失败'))
        r.readAsDataURL(f)
      })
      // 按扩展名猜 file_type，用户下拉可覆盖
      const ext = String(f.name || '').split('.').pop() || ''
      const guess = /^(png|jpe?g|gif)$/i.test(ext) ? 1 : /^mp4$/i.test(ext) ? 2 : /^silk$/i.test(ext) ? 3 : 4
      this.setData({
        ['form.fileData']: dataUrl, ['form.fileName']: f.name,
        ['form.fileType']: guess, ['form.mediaUrl']: '', ['form.fileInfo']: ''
      })
      wx.showToast({ title: '已选 ' + f.name + '（' + FILE_TYPES[guess - 1].label + '）', icon: 'none' })
    } catch (err: any) { this.showResult('读取文件失败', 'error', [String(err && err.message || err)]) }
  },

  // ── 发送 ──
  async sendMsg() {
    const f = this.data.form
    if (!f.targetOpenid) return wx.showToast({ title: '请选择或输入目标 OpenID', icon: 'none' })
    // 本地预校验（与云端 validateSend 同口径，避免白花一次请求）
    if (f.msgType === 'card') {
      const c = f.card
      if (!c.title.trim() || c.title.length > 50) return this.showResult('还不能发送', 'error', ['图文卡片标题须 1~50 字'])
      if (!c.description.trim() || c.description.length > 200) return this.showResult('还不能发送', 'error', ['图文卡片描述须 1~200 字'])
      if (!/^https:\/\//.test(c.url)) return this.showResult('还不能发送', 'error', ['卡片链接必须是 https'])
      if (c.picUrl && !/^https:\/\//.test(c.picUrl)) return this.showResult('还不能发送', 'error', ['卡片配图必须是 https'])
    } else if (f.msgType === 'input') {
      const sec = Number(f.inputSecond) || 5
      if (sec < 1 || sec > 60) return this.showResult('还不能发送', 'error', ['输入中持续时长须 1~60 秒'])
    } else if (f.msgType === 'media') {
      const hasFile = !!f.fileInfo.trim()
      const hasUpload = !!f.fileData || !!f.mediaUrl.trim()
      if (!hasFile && !hasUpload) return this.showResult('还不能发送', 'error', ['富媒体需要本地文件、媒体 URL 或已上传的 file_info'])
      if (f.mediaUrl.trim() && !/^https?:\/\//.test(f.mediaUrl.trim())) return this.showResult('还不能发送', 'error', ['媒体 URL 须以 http(s) 开头'])
    } else if (f.msgType === 'stream') {
      if (!f.content.trim()) return this.showResult('还不能发送', 'error', ['流式消息内容不能为空'])
      const size = Number(f.chunkSize) || 120
      if (size < 1 || size > 1000) return this.showResult('还不能发送', 'error', ['分片大小须 1~1000 字'])
    } else if (!f.content.trim()) {
      return this.showResult('还不能发送', 'error', ['消息内容不能为空'])
    }

    this.setData({ loading: true, resultVisible: false })
    try {
      const payload: any = {
        targetOpenid: f.targetOpenid, content: f.content, msgType: f.msgType,
        replyToMsgId: f.replyToMsgId || ''   // 被动回复 msg_id；空则主动消息
      }
      if (f.msgType === 'card') payload.card = { content: { ...f.card } }
      if (f.msgType === 'input') payload.inputSecond = Number(f.inputSecond) || 5
      if (f.msgType === 'media') Object.assign(payload, {
        fileType: Number(f.fileType) || 1, mediaUrl: f.mediaUrl, fileData: f.fileData,
        fileName: f.fileName, fileInfo: f.fileInfo
      })
      if (f.msgType === 'stream') Object.assign(payload, {
        chunkSize: Number(f.chunkSize) || 120, chunkInterval: Number(f.chunkInterval) || 0,
        inputMode: f.inputMode, contentType: f.contentType
      })
      // 控制台发送同样不弹全屏遮罩：按钮已有 d.loading「发送中…」态，结果落在下方结果面板，
      // 再盖一层遮罩只是把正在看的历史记录挡住（与聊天输入条同口径）。
      const res = await callAuto('c2c/send', payload, '发送中...', { mask: false })
      const summary = f.msgType === 'card' ? f.card.title
        : f.msgType === 'input' ? '输入中 ' + f.inputSecond + 's'
          : f.msgType === 'media' ? (f.fileName || f.mediaUrl || f.fileInfo || '富媒体').slice(0, 60)
            : f.msgType === 'stream' ? String(f.content).slice(0, 40) + '…（流式）' : f.content
      if (res.ok) {
        const d = res.data || {}
        const sendMode = d.passive ? '被动回复（不占主动配额）' : '主动消息'
        const extra: string[] = []
        if (d.chunks) extra.push('流式分片: ' + d.chunks + ' 片 · stream_msg_id=' + String(d.streamMsgId || '').slice(0, 24))
        if (f.msgType === 'media' && d.fileInfo) extra.push('file_info=' + String(d.fileInfo).slice(0, 24) + (d.ttl ? '（有效期 ' + d.ttl + 's）' : ''))
        if (d.inputSecond) extra.push('状态持续 ' + d.inputSecond + 's')
        this.showResult('消息发送', 'success', [
          '目标: ' + f.targetOpenid,
          '类型: ' + (MSG_TYPES[this.data.typeIndex] || MSG_TYPES[0]).label,
          '模式: ' + sendMode,
          '内容: ' + String(summary).slice(0, 80),
          d.messageId ? '消息ID: ' + d.messageId : '',
          ...extra,
          d.note || '状态: 已发送'
        ].filter(Boolean))
        this.setData({ ['form.content']: '', ['form.replyToMsgId']: '', replyToLabel: '' })
        this.loadHistory(); this.loadRecentUsers()
      } else {
        this.showResult('发送失败', 'error', [res.message || '未知错误'])
      }
    } finally { this.setData({ loading: false }) }
  },

  // ── 收件箱 ──
  onSelectInbox(idx: number) { this.setData({ selectedInboxIdx: idx === this.data.selectedInboxIdx ? -1 : idx }) },
  onReplySelected() {
    const it = this.data.inbox[this.data.selectedInboxIdx]
    if (!it) return wx.showToast({ title: '请先点击消息行选中', icon: 'none' })
    // 官方文档：被动回复必须用 C2C 事件的 d.id（此处 srcMsgId），且 60 分钟内有效。
    // 超时或缺 id ⇒ 降级为主动消息，不谎称"被动回复"，并明确提示配额影响。
    const replyToMsgId = it._canPassive ? it.srcMsgId : ''
    this.setData({
      ['form.targetOpenid']: it._peerOpenid || '', ['form.content']: '',
      ['form.replyToMsgId']: replyToMsgId,
      replyToLabel: replyToMsgId
        ? '被动回复「' + (it._name || '该用户') + '」的消息（不占主动配额，60 分钟内每条最多 4 次）'
        : '该消息已超被动回复窗口，将按主动消息发送（占用每日 1000 条配额）',
      userIndex: -1, selectedInboxIdx: -1
    })
    wx.showToast({ title: replyToMsgId ? '已填入目标 · 被动回复' : '已填入目标 · 主动消息', icon: 'none' })
  },
  onClearInbox() { this.setData({ inbox: [], selectedInboxIdx: -1 }) },

  // ── 历史 / 撤回 ──
  onSelectHistory(idx: number) { this.setData({ selectedHistoryIdx: idx === this.data.selectedHistoryIdx ? -1 : idx }) },
  async onRecallSelected() {
    const it = this.data.history[this.data.selectedHistoryIdx]
    if (!it) return wx.showToast({ title: '请先选中一条记录', icon: 'none' })
    if (!it._canRecall) return wx.showToast({ title: '该消息不可撤回（超过2分钟或已撤回）', icon: 'none' })
    const res = await callAuto('c2c/recall', { id: it.id || it._id }, '撤回中...')
    if (res.ok) { wx.showToast({ title: '已撤回', icon: 'success' }); this.setData({ selectedHistoryIdx: -1 }); this.loadHistory() }
  },

  // ── 官方生成分享链接（POST /v2/generate_url_link）──
  onShareCallbackInput(e: any) { this.setData({ shareCallbackData: e.target.value }) },
  async generateShareLink() {
    this.setData({ shareLinkLoading: true, shareLinkError: '', shareLink: null })
    try {
      const res = await call('c2c/official_share_link', { callbackData: this.data.shareCallbackData })
      const data = res && res.data
      const okLink = !!(res && res.ok && data && data.state === 'available' && /^https?:\/\//.test(String(data.url || '')))
      this.setData({
        shareLink: data || null,
        shareLinkError: okLink ? '' : ((data && (data.reason || data.hint)) || (res && res.message) || '生成失败：官方未返回链接')
      })
    } catch (e) {
      this.setData({ shareLinkError: '生成失败：' + String((e && (e as any).message) || e) })
    } finally {
      this.setData({ shareLinkLoading: false })
    }
  },
  copyShareLink() {
    const url = this.data.shareLink && this.data.shareLink.url
    if (!url) return
    wx.setClipboardData({ data: String(url), success: () => wx.showToast({ title: '已复制分享链接', icon: 'success' }) })
  },

  toggleHelp() { this.setData({ helpVisible: !this.data.helpVisible }) },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-c2c">
        <div className="c2c-heading">
          <h2>单聊</h2>
          <button className="link" data-action="help" onClick={ctx.toggleHelp}>{d.helpVisible ? '收起使用说明' : '使用说明'}</button>
        </div>
        {d.helpVisible && (
          <div className="rate-rules">
            <div className="rate-rules-title">官方频控规则</div>
            {d.rateRules.map((r: string, i: number) => <div key={i} className="rate-rule">· {r}</div>)}
          </div>
        )}

        {/* 发送区 */}
        <div className="card">
          <b>发送消息</b>
          {d.replyToLabel && <div className="passive-banner">{d.replyToLabel}</div>}
          <div className="field">
            <label>最近用户</label>
            <select value={d.userIndex} onChange={ctx.onUserPick}>
              {d.recentUsers.length === 0 && <option value={-1}>(暂无最近联系人)</option>}
              {d.recentUsers.map((u: any, i: number) => <option key={u.openid} value={i}>{u.label}</option>)}
            </select>
            <span className="meta">{d.userHint}</span>
          </div>
          <div className="field">
            <label>目标 OpenID</label>
            <input className="input" placeholder="选择最近用户或手动输入" value={d.form.targetOpenid} onChange={ctx.onTargetInput} />
          </div>
          <div className="field">
            <label>官方用户资料</label>
            <button className="btn mini" onClick={ctx.fetchOfficialUserInfo} disabled={d.userInfoLoading}>{d.userInfoLoading ? '获取中…' : '按官方文档获取'}</button>
            <span className="meta">GET /v2/users/{'{user_openid}'}/info · 10 QPS</span>
          </div>
          {!!d.userInfoError && <div className="c2c-user-err">{d.userInfoError}</div>}
          {d.userInfo && (
            <div className="c2c-user-info">
              {d.userInfo.fields && d.userInfo.fields.map((f: any, i: number) => (
                <div key={i} className="c2c-user-row">
                  <span>{f.label}</span>
                  {f.state === 'available' && f.key === 'avatar' && /^https?:\/\//.test(String(f.value || ''))
                    ? <img className="c2c-user-avatar" src={f.value} alt="用户头像" onError={ctx.onAvatarError} />
                    : <b>{f.state !== 'available' || f.value === null || f.value === undefined || f.value === ''
                        ? '—' : (f.key === 'allow_proactive_msg' ? (f.value ? '是' : '否') : String(f.value))}</b>}
                </div>
              ))}
              {!!d.userInfo.reason && <div className="meta">真实原因：{d.userInfo.reason}</div>}
              {!!d.userInfo.hint && <div className="meta">排查建议：{d.userInfo.hint}</div>}
            </div>
          )}
          <div className="field">
            <label>类型</label>
            <select value={d.typeIndex} onChange={ctx.onTypePick}>
              {MSG_TYPES.map((t, i) => <option key={t.value} value={i}>{t.label}</option>)}
            </select>
          </div>
          <div className="hint">{d.typeHint}</div>

          {d.form.msgType === 'card' ? (
            <div className="subform">
              <input className="input" placeholder="标题（1~50）" data-field="title" value={d.form.card.title} onChange={ctx.onCardInput} />
              <input className="input" placeholder="描述（1~200）" data-field="description" value={d.form.card.description} onChange={ctx.onCardInput} />
              <input className="input" placeholder="链接 https://..." data-field="url" value={d.form.card.url} onChange={ctx.onCardInput} />
              <input className="input" placeholder="配图 https://...（可选）" data-field="picUrl" value={d.form.card.picUrl} onChange={ctx.onCardInput} />
            </div>
          ) : d.form.msgType === 'input' ? (
            <div className="subform">
              <label className="meta">状态持续秒数（1~60，到时自动消失）</label>
              <input className="input" type="number" min="1" max="60" data-field="inputSecond" value={d.form.inputSecond} onChange={ctx.onFormInput} />
            </div>
          ) : d.form.msgType === 'media' ? (
            <div className="subform">
              <label className="meta">媒体类型（file_type）</label>
              <select value={d.form.fileType} onChange={ctx.onFileTypePick}>
                {FILE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <label className="meta">本地文件（直传 ≤5MB，发送时自动上传）</label>
              <input className="plg-file" type="file" accept="image/*,video/mp4,audio/*,.silk" onChange={ctx.onPickMediaFile} />
              {d.form.fileName && <span className="passive-ok">已选：{d.form.fileName}</span>}
              <label className="meta">或公网 URL（平台下载转存，无 5MB 限制）</label>
              <input className="input" placeholder="https://... / http://..." data-field="mediaUrl" value={d.form.mediaUrl} onChange={ctx.onFormInput} />
              <label className="meta">或已上传的 file_info（可跳过上传）</label>
              <input className="input" placeholder="粘贴 file_info（可选）" data-field="fileInfo" value={d.form.fileInfo} onChange={ctx.onFormInput} />
            </div>
          ) : d.form.msgType === 'stream' ? (
            <div className="subform">
              <div className="btn-row">
                <label className="meta">input_mode</label>
                <select value={d.form.inputMode} onChange={(e: any) => ctx.setData({ ['form.inputMode']: e.target.value })}>
                  <option value="replace">replace（每片全量前缀）</option>
                  <option value="append">append（每片只发增量）</option>
                </select>
                <label className="meta">content_type</label>
                <select value={d.form.contentType} onChange={(e: any) => ctx.setData({ ['form.contentType']: e.target.value })}>
                  <option value="markdown">markdown</option>
                  <option value="text">text</option>
                </select>
              </div>
              <div className="btn-row">
                <label className="meta">每片字数（1~1000）</label>
                <input className="input" type="number" min="1" max="1000" data-field="chunkSize" value={d.form.chunkSize} onChange={ctx.onFormInput} />
                <label className="meta">间隔毫秒（0~5000）</label>
                <input className="input" type="number" min="0" max="5000" data-field="chunkInterval" value={d.form.chunkInterval} onChange={ctx.onFormInput} />
              </div>
              <textarea placeholder="流式正文（自动按上方字数切片，末片 input_state=10 结束）" value={d.form.content} onChange={ctx.onContentInput} />
            </div>
          ) : (
            <textarea placeholder="消息内容" value={d.form.content} onChange={ctx.onContentInput} />
          )}
          <button className="btn" onClick={ctx.sendMsg} disabled={d.loading}>{d.loading ? '发送中…' : '发送'}</button>
        </div>

        {/* 生成分享链接：官方 POST /v2/generate_url_link，邀请用户添加机器人为好友 */}
        <div className="card">
          <div className="btn-row"><b>生成分享链接</b><span className="meta">POST /v2/generate_url_link · 50 QPS · 邀请用户添加机器人为好友</span></div>
          <div className="field">
            <label>callback_data（可选）</label>
            <input className="input" placeholder="用户通过链接加好友时回传给后台的数据，≤32 字节" value={d.shareCallbackData} onChange={ctx.onShareCallbackInput} />
          </div>
          <button className="btn mini" onClick={ctx.generateShareLink} disabled={d.shareLinkLoading}>
            {d.shareLinkLoading ? '生成中…' : '按官方文档生成'}
          </button>
          {!!d.shareLinkError && <div className="c2c-user-err">{d.shareLinkError}</div>}
          {d.shareLink && (
            <div className="c2c-share-result">
              {(d.shareLink.fields || []).map((f: any, i: number) => (
                <div key={i} className="c2c-user-row">
                  <span>{f.label}</span>
                  {f.state === 'available' && f.value ? <b className="c2c-share-url">{String(f.value)}</b> : <b>—</b>}
                </div>
              ))}
              {!!d.shareLink.reason && <div className="meta">真实原因：{d.shareLink.reason}</div>}
              {!!d.shareLink.hint && <div className="meta">排查建议：{d.shareLink.hint}</div>}
              {d.shareLink.state === 'available' && d.shareLink.url && (
                <div className="btn-row">
                  <button className="link" onClick={ctx.copyShareLink}>复制链接</button>
                  <a className="link" href={d.shareLink.url} target="_blank" rel="noopener noreferrer">打开链接</a>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 结果面板 */}
        {d.resultVisible && (
          <div className="card">
            <b className={d.resultType === 'error' ? 'err' : 'ok'}>{d.resultTitle}</b>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
            <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
          </div>
        )}

        {/* 收件箱 */}
        <div className="card">
          <div className="btn-row"><b>收件箱（最近 5 条）</b><button className="link" onClick={() => ctx.loadInbox()}>刷新</button><button className="link danger" onClick={ctx.onClearInbox}>清空显示</button></div>
          {d.inbox.length === 0 && <div className="empty">暂无收到的私聊</div>}
          {d.inbox.map((it: any, i: number) => (
            <div key={it.id || i} className={'list-item' + (d.selectedInboxIdx === i ? ' row-sel' : '')} onClick={() => ctx.onSelectInbox(i)}>
              {!!it.avatar && <img className="c2c-msg-avatar" src={it.avatar} alt="" onError={ctx.onAvatarError} />}
              <b>{it._name}</b> <span className="meta">· {it._typeLabel} · {it._timeShort}</span>
              <div>{it._contentPreview}</div>
              <div className={it._canPassive ? 'passive-ok' : 'passive-off'}>{it._passiveHint}</div>
            </div>
          ))}
          {d.selectedInboxIdx >= 0 && <button className="link" onClick={ctx.onReplySelected}>
            {d.inbox[d.selectedInboxIdx] && d.inbox[d.selectedInboxIdx]._canPassive ? '被动回复选中消息' : '回复选中消息（主动）'}
          </button>}
        </div>

        {/* 发送历史 */}
        <div className="card">
          <div className="btn-row"><b>发送历史（最近 5 条）</b><button className="link" onClick={() => ctx.loadHistory()}>刷新</button></div>
          {d.history.length === 0 && <div className="empty">暂无发送记录</div>}
          {d.history.map((it: any, i: number) => (
            <div key={it.id || i} className={'list-item' + (d.selectedHistoryIdx === i ? ' row-sel' : '')} onClick={() => ctx.onSelectHistory(i)}>
              {!!it.avatar && <img className="c2c-msg-avatar" src={it.avatar} alt="" onError={ctx.onAvatarError} />}
              <b>{it._name}</b> <span className="meta">· {it._typeLabel} · {it._timeShort} · {it.status}</span>
              <div>{it._contentPreview}</div>
            </div>
          ))}
          {d.selectedHistoryIdx >= 0 && <button className="link danger" onClick={ctx.onRecallSelected}>撤回选中消息</button>}
        </div>
      </div>
    )
  }
})
