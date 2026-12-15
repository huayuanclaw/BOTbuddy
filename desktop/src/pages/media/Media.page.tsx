import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'

// 富媒体（P2 核心切片）：网上搜索 / URL 发送 / 本地上传 / file_info 发送 / B站内嵌。
// 契约对齐小程序 media.js：media/search 返回 {list,hasMore,canDirectSend,note}，
// 目标场景 value 必须是云端认的 'group' / 'c2c'（写成 'user' 会被当群聊，隐性 bug）。
// 官方软硬限：1图20MB / 2视频30MB / 3语音20MB / 4文件200MB，超软限平台自动降级为文件卡片。
const SEARCH_TYPES = [
  { value: 'image', label: '图片', hint: '360 + Bing' },
  { value: 'video', label: '视频', hint: 'B站可内嵌' },
  { value: 'audio', label: '音频', hint: '点歌同源' }
]
const SCENES = [{ value: 'group', label: '群聊' }, { value: 'c2c', label: '单聊' }]
const URL_TYPES = [
  { v: 'image', l: '图片', ft: 1 }, { v: 'video', l: '视频', ft: 2 },
  { v: 'audio', l: '语音', ft: 3 }, { v: 'file', l: '文件', ft: 4 }
]

export const MediaPage = Page({
  name: 'media',
  data: {
    activeTab: 'search',
    // ── 目标选择 ──
    sceneIndex: 0,
    groups: [] as any[],
    groupIndex: -1,
    targetOpenid: '',
    // ── 搜索 ──
    searchType: 'image',
    searchKeyword: '',
    searching: false,
    searchResults: [] as any[],
    searchNote: '',
    searchError: '',
    searchTip: '',
    // ── 点歌发送（音频结果专用，防重复点击）──
    sendingOrder: '' as string,
    // ── URL 发送 ──
    urlForm: { type: 'image', url: '', srvSendMsg: false },
    // ── 本地上传（桌面端用「文件名 + 体积」模拟，不做真实分片）──
    localForm: { fileName: '', fileType: 'image', fileSizeText: '', srvSendMsg: false },
    // ── file_info ──
    fileInfoForm: { fileInfo: '' },
    // ── 结果 ──
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
  },

  onLoad() { this.loadGroups() },

  async loadGroups() {
    try {
      const res = await call('group/list', {})
      const groups = ((res && res.data) || []).filter((g: any) => g.alive !== false)
        .map((g: any) => ({ openid: g.groupOpenid || g.groupId || g.openid, name: g.name || '未知群' }))
      this.setData({
        groups, groupIndex: groups.length ? 0 : -1,
        targetOpenid: groups.length ? groups[0].openid : ''
      })
    } catch (e) { /* 群列表失败不阻塞搜索 */ }
  },

  switchTab(e: any) {
    this.setData({ activeTab: e.currentTarget.dataset.tab, resultVisible: false })
  },

  onScenePick(e: any) {
    const idx = Number(e.target.value)
    const scene = SCENES[idx] ? SCENES[idx].value : 'group'
    // 群聊用选中的群 openid；单聊需手填目标 openid
    const g = this.data.groups[this.data.groupIndex]
    this.setData({ sceneIndex: idx, targetOpenid: scene === 'group' ? (g ? g.openid : '') : '' })
  },
  onGroupPick(e: any) {
    const idx = Number(e.target.value)
    const g = this.data.groups[idx]
    if (g) this.setData({ groupIndex: idx, targetOpenid: g.openid })
  },
  onTargetInput(e: any) { this.setData({ targetOpenid: e.target.value.trim() }) },

  currentScene() { return (SCENES[this.data.sceneIndex] || SCENES[0]).value },

  // ── 搜索 ──
  onSearchTypeClick(type: string) { this.setData({ searchType: type, searchResults: [], searchError: '', searchTip: '' }) },
  onKeywordInput(e: any) { this.setData({ searchKeyword: e.target.value }) },

  async doSearch() {
    const kw = this.data.searchKeyword.trim()
    if (!kw) return wx.showToast({ title: '请输入搜索关键词', icon: 'none' })
    this.setData({ searching: true, searchError: '', searchTip: '' })
    try {
      const res = await call('media/search', { type: this.data.searchType, keyword: kw, page: 1 })
      if (!res.ok) { this.setData({ searchResults: [], searchError: res.message || '搜索失败' }); return }
      const d = res.data || {}
      this.setData({ searchResults: d.list || [], searchNote: d.note || '', searchError: (d.list || []).length ? '' : '没有找到结果' })
    } finally { this.setData({ searching: false }) }
  },

  // 回填到 URL 表单（视频只有观看页链接时提示「只能复制」）
  onPickResult(item: any) {
    this.setData({ ['urlForm.url']: item.url || '', activeTab: 'url', searchTip: '已回填到 URL 表单：' + (item.title || '') })
  },

  // 直接点歌发送：复用 music/get_url 取真实音频流（base64 内联）→ media/send_url 以语音(fileType=3)上传
  async onOrderSend(item: any) {
    if (!this.data.targetOpenid) return wx.showToast({ title: '请先选择发送目标', icon: 'none' })
    const key = item.songId || item.url
    if (!key) return wx.showToast({ title: '该结果缺少歌曲标识，无法点歌', icon: 'none' })
    this.setData({ sendingOrder: key })
    try {
      const g = await call('music/get_url', { songId: item.songId || '', source: item.source || '', name: item.title || '' })
      if (!g.ok) { this.showResult('点歌失败', 'error', [g.message || '解析音频流失败']); return }
      const d2 = g.data || {}
      if (!d2.fileData) { this.showResult('点歌失败', 'error', ['未解析到音频数据']); return }
      const res = await callAuto('media/send_url', {
        targetType: this.currentScene(), targetId: this.data.targetOpenid,
        fileType: 3, fileData: d2.fileData
      }, '发送中...')
      const okTitle = res.ok ? ('已点歌《' + (d2.songName || item.title) + '》') : '发送失败'
      this.showResult(okTitle, res.ok ? 'success' : 'error',
        res.ok ? ['语音消息已提交至 ' + (this.currentScene() === 'group' ? '群' : '单聊'), '歌曲：' + (d2.songName || item.title) + (d2.singer ? ' - ' + d2.singer : '')] : [res.message || '未知错误'])
    } finally { this.setData({ sendingOrder: '' }) }
  },

  // ── URL 发送 ──
  onUrlTypeClick(v: string) { this.setData({ ['urlForm.type']: v }) },
  onUrlInput(e: any) { this.setData({ ['urlForm.url']: e.target.value.trim() }) },
  onSrvToggle() { this.setData({ ['urlForm.srvSendMsg']: !this.data.urlForm.srvSendMsg }) },

  async doSendUrl() {
    const f = this.data.urlForm
    if (!/^https?:\/\//.test(f.url)) return wx.showToast({ title: 'URL 必须以 http(s):// 开头', icon: 'none' })
    if (!this.data.targetOpenid) return wx.showToast({ title: '请选择发送目标', icon: 'none' })
    const ft = (URL_TYPES.find(t => t.v === f.type) || URL_TYPES[0]).ft
    const res = await callAuto('media/send_url', {
      targetType: this.currentScene(), targetId: this.data.targetOpenid,
      url: f.url, fileType: ft, srvSendMsg: f.srvSendMsg
    }, '发送中...')
    this.showResult(res.ok ? 'URL 发送' : '发送失败', res.ok ? 'success' : 'error',
      res.ok ? ['file_uuid: ' + ((res.data && res.data.file_uuid) || ''), String((res.data && res.data.note) || '已提交')] : [res.message || '未知错误'])
  },

  // ── 本地上传（桌面端核心切片：以文件名+体积走同一契约）──
  onLocalNameInput(e: any) { this.setData({ ['localForm.fileName']: e.target.value }) },
  onLocalSizeInput(e: any) { this.setData({ ['localForm.fileSizeText']: e.target.value }) },
  onLocalTypeClick(v: string) { this.setData({ ['localForm.fileType']: v }) },

  async doUploadRich() {
    const f = this.data.localForm
    if (!f.fileName.trim()) return wx.showToast({ title: '请填写文件名', icon: 'none' })
    if (!this.data.targetOpenid) return wx.showToast({ title: '请选择发送目标', icon: 'none' })
    const ft = (URL_TYPES.find(t => t.v === f.fileType) || URL_TYPES[0]).ft
    // 体积文案 → 字节（仅演示换算；真实由主进程读文件 stat）
    const m = String(f.fileSizeText || '').match(/^([\d.]+)\s*(MB|KB|GB)?$/i)
    let size = 0
    if (m) { const n = parseFloat(m[1]); const u = (m[2] || 'KB').toUpperCase(); size = Math.round(n * (u === 'GB' ? 1073741824 : u === 'MB' ? 1048576 : 1024)) }
    const res = await callAuto('media/upload_rich', {
      targetType: this.currentScene(), targetId: this.data.targetOpenid,
      fileType: ft, fileName: f.fileName.trim(), fileSize: size
    }, '上传中...')
    this.showResult(res.ok ? '上传完成' : '上传失败', res.ok ? 'success' : 'error',
      res.ok ? ['file_uuid: ' + ((res.data && res.data.file_uuid) || ''), String((res.data && res.data.note) || '')] : [res.message || '未知错误'])
  },

  // ── file_info 发送 ──
  onFileInfoInput(e: any) { this.setData({ ['fileInfoForm.fileInfo']: e.target.value }) },
  async doSendFileInfo() {
    if (!this.data.fileInfoForm.fileInfo.trim()) return wx.showToast({ title: '请填写 file_info', icon: 'none' })
    if (!this.data.targetOpenid) return wx.showToast({ title: '请选择发送目标', icon: 'none' })
    const res = await callAuto('media/send_fileinfo', {
      targetType: this.currentScene(), targetId: this.data.targetOpenid, fileInfo: this.data.fileInfoForm.fileInfo.trim()
    }, '发送中...')
    this.showResult(res.ok ? '已发送' : '发送失败', res.ok ? 'success' : 'error',
      res.ok ? ['message_id: ' + ((res.data && res.data.message_id) || ''), String((res.data && res.data.note) || '')] : [res.message || '未知错误'])
  },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },

  render(ctx: any) {
    const d = ctx.data
    const scene = ctx.currentScene()
    const tabs = [{ key: 'search', name: '网上搜索' }, { key: 'url', name: 'URL 发送' }, { key: 'local', name: '本地上传' }, { key: 'fileinfo', name: 'file_info' }]
    return (
      <div className="page-media">
        <h2>富媒体</h2>
        {/* 本页已从导航下线（NAV_META.media.hidden）：日常发图/发文件请用消息页输入条与频道页，
            这里保留 file_info / 分片上传等高级能力，旧深链仍可用，不做 404。 */}
        <BriefNote tone="info" style={{ marginBottom: 10 }}>
          本页已并入会话：单聊 / 群聊在输入条点「🌐 网络素材」即可搜索或填直链，频道在图片模式点「从网络找图」。
          这里只保留 file_info、分片上传等高级能力。
        </BriefNote>

        {/* 目标选择：所有发送动作共用 */}
        <div className="card">
          <div className="field">
            <label>场景</label>
            <select value={d.sceneIndex} onChange={ctx.onScenePick}>
              {SCENES.map((s, i) => <option key={s.value} value={i}>{s.label}</option>)}
            </select>
          </div>
          {scene === 'group' ? (
            <div className="field">
              <label>目标群</label>
              <select value={d.groupIndex} onChange={ctx.onGroupPick}>
                {d.groups.length === 0 && <option value={-1}>(暂无群)</option>}
                {d.groups.map((g: any, i: number) => <option key={g.openid} value={i}>{g.name}</option>)}
              </select>
            </div>
          ) : (
            <div className="field">
              <label>用户 OpenID</label>
              <input className="input" placeholder="单聊目标 openid" value={d.targetOpenid} onChange={ctx.onTargetInput} />
            </div>
          )}
          <div className="hint">官方软限：图片 20MB / 视频 30MB / 语音 20MB / 文件 200MB。超软限平台会自动降级为文件卡片（硬限一律 200MB）。</div>
        </div>

        <div className="tabs">
          {tabs.map(t => (
            <button key={t.key} className={'tab' + (d.activeTab === t.key ? ' active' : '')} data-tab={t.key} onClick={ctx.switchTab}>{t.name}</button>
          ))}
        </div>

        {/* 网上搜索 */}
        {d.activeTab === 'search' && (
          <div className="card">
            <div className="btn-row">
              {SEARCH_TYPES.map(t => (
                <button key={t.value} className={'tab' + (d.searchType === t.value ? ' active' : '')} onClick={() => ctx.onSearchTypeClick(t.value)}>{t.label}<span className="meta"> · {t.hint}</span></button>
              ))}
            </div>
            <div className="field">
              <input className="input" placeholder="输入关键词" value={d.searchKeyword} onChange={ctx.onKeywordInput} />
              <button className="btn" onClick={ctx.doSearch} disabled={d.searching}>{d.searching ? '搜索中…' : '搜索'}</button>
            </div>
            {d.searchNote && <div className="hint">{d.searchNote}</div>}
            {d.searchError && <div className="err">{d.searchError}</div>}
            {d.searchTip && <div className="ok">{d.searchTip}</div>}
            {d.searchResults.map((it: any) => (
              <div key={it._id || it.url || it.songId} className="list-item">
                <b>{it.title}</b> <span className="meta">· {it.source}{it.duration ? ' · ' + it.duration : ''}{it.artist ? ' · ' + it.artist : ''}</span>
                <div className="meta">{it.url}</div>
                <div className="btn-row">
                  {d.searchType === 'audio' && (
                    <button className="link" disabled={d.sendingOrder === (it.songId || it.url)} onClick={() => ctx.onOrderSend(it)}>
                      {d.sendingOrder === (it.songId || it.url) ? '点歌发送中…' : '🎵 直接点歌发送'}
                    </button>
                  )}
                  <button className="link" onClick={() => ctx.onPickResult(it)}>回填到 URL 表单</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* URL 发送 */}
        {d.activeTab === 'url' && (
          <div className="card">
            <div className="btn-row">
              {URL_TYPES.map(t => (
                <button key={t.v} className={'tab' + (d.urlForm.type === t.v ? ' active' : '')} onClick={() => ctx.onUrlTypeClick(t.v)}>{t.l}</button>
              ))}
            </div>
            <div className="field">
              <label>文件 URL</label>
              <input className="input" placeholder="https://..." value={d.urlForm.url} onChange={ctx.onUrlInput} />
            </div>
            <label className="meta"><input type="checkbox" checked={d.urlForm.srvSendMsg} onChange={ctx.onSrvToggle} /> 上传后直接由服务端发出</label>
            <div className="btn-row"><button className="btn" onClick={ctx.doSendUrl}>发送</button></div>
          </div>
        )}

        {/* 本地上传 */}
        {d.activeTab === 'local' && (
          <div className="card">
            <div className="btn-row">
              {URL_TYPES.map(t => (
                <button key={t.v} className={'tab' + (d.localForm.fileType === t.v ? ' active' : '')} onClick={() => ctx.onLocalTypeClick(t.v)}>{t.l}</button>
              ))}
            </div>
            <div className="field"><label>文件名</label><input className="input" placeholder="例如 garden.jpg" value={d.localForm.fileName} onChange={ctx.onLocalNameInput} /></div>
            <div className="field"><label>体积</label><input className="input" placeholder="例如 2.4MB / 860KB" value={d.localForm.fileSizeText} onChange={ctx.onLocalSizeInput} /></div>
            <div className="hint">桌面端首版以文件名 + 体积走同一上传契约；真实分片读取由 Electron 主进程补齐（见 docs/desktop-migration-plan.md）。</div>
            <div className="btn-row"><button className="btn" onClick={ctx.doUploadRich}>上传</button></div>
          </div>
        )}

        {/* file_info */}
        {d.activeTab === 'fileinfo' && (
          <div className="card">
            <div className="field"><label>file_info</label><input className="input" placeholder="上传接口返回的 file_info" value={d.fileInfoForm.fileInfo} onChange={ctx.onFileInfoInput} /></div>
            <div className="btn-row"><button className="btn" onClick={ctx.doSendFileInfo}>发送</button></div>
          </div>
        )}

        {/* 结果面板 */}
        {d.resultVisible && (
          <div className="card">
            <b className={d.resultType === 'error' ? 'err' : 'ok'}>{d.resultTitle}</b>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
            <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
          </div>
        )}
      </div>
    )
  }
})
