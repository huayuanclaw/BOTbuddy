import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav, loadTargetOptions, targetFromQuery, go, fmtTime } from './shared'
import { iconNode, Ico } from '@/components/Icon'
import './push.css'
import './daily.css'

// 📰 每日早报（等价小程序 pages/subscribe/daily）
// 承载：总开关 · 多时段（早/午/晚/自定义）· 每段模块勾选 · 版式 / 城市 / 补充说明
//      · 预览（后端同一构建器 daily_report2/generate）· 立即发送（三级判定，MOCK 判失败）· 发送日志
// 🚨 配置按 groupId 存（每群各自一份），保存后立即回读；发送仅认「ok + configured + message_id」。
// 版式：复用 push.css 的 .psh-* 网格 + daily.css 的 .sdl-* 页面专属样式。
//      不复用全局 .field/.grid——单行 flex / table 皮肤会把模块分组挤成竖条，
//      详见 push.css / daily.css 文件头。只改渲染层，data / methods / action 契约不变。
export const SubscribeDailyPage = Page({
  name: 'subscribe-daily',
  data: {
    loading: false,
    msg: '', msgType: 'info',
    groups: [] as any[],
    gId: '', gName: '',
    cfg: { enabled: true, periods: [] as any[] } as any,
    modulesMeta: [] as any[],
    templatesMeta: [] as any[],
    cities: [] as string[],
    presets: [] as any[],
    previews: {} as Record<string, any>,
    previewingKey: '',
    activeKey: '',
    logs: [] as any[]
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    this.setData({ gId: t.pushTargetType === 'group' ? t.pushTargetId : '', gName: t.label || '' })
    this.loadTargets().then(() => this.loadCfg())
  },

  async loadTargets() {
    const { groups } = await loadTargetOptions()
    const patch: any = { groups }
    if (!this.data.gId && groups.length === 1) { patch.gId = groups[0].id; patch.gName = groups[0].name }
    this.setData(patch)
  },

  async loadCfg() {
    this.setData({ loading: true })
    const r = await call('daily_report2/get', { groupId: this.data.gId, groupName: this.data.gName })
    if (!r || !r.ok) {
      this.setData({ loading: false })
      this.say('早报配置加载失败：' + ((r && r.message) || ''), 'error')
      return
    }
    const d = r.data || {}
    const cfg = { enabled: d.enabled !== false, periods: d.periods || [] }
    this.setData({
      loading: false,
      cfg, cfgRaw: d,
      modulesMeta: d.modulesMeta || [], templatesMeta: d.templatesMeta || [],
      cities: d.cities || [], presets: d.presets || [],
      activeKey: (cfg.periods[0] || {}).key || '',
      groupLabel: d.groupName || this.data.gName
    })
    this.loadLogs()
  },

  async loadLogs() {
    const r = await call('daily_report2/logs', { groupId: this.data.gId, limit: 20 })
    // 🚨 该 action 的 data 是**数组**（与小程序 daily 页契约一致），不是 { list }：
    //    写成 data.list 会永远「暂无记录」，把「发过但失败」误报成「没发过」。
    if (r && r.ok) this.setData({ logs: Array.isArray(r.data) ? r.data : ((r.data && r.data.list) || []) })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  onGroup(e: any) {
    const id = e.target.value
    const g = this.data.groups.filter((x: any) => x.id === id)[0]
    this.setData({ gId: id, gName: g ? g.name : '', previews: {} }, () => this.loadCfg())
  },

  toggleMaster(e: any) {
    this.setData({ 'cfg.enabled': e.target.checked })
  },
  pickActive(e: any) { this.setData({ activeKey: e.currentTarget.dataset.key }) },

  // ── 时段 ──
  addPeriod(e: any) {
    const key = e.currentTarget.dataset.key
    const preset = this.data.presets.filter((p: any) => p.key === key)[0]
    if (!preset) return
    const periods = (this.data.cfg.periods || []).slice()
    if (periods.filter((p: any) => p.key === key).length) { this.say('该时段已存在，直接编辑它即可', 'warn'); return }
    periods.push({
      key: key, name: preset.name, icon: preset.icon, time: preset.time, enabled: true,
      modules: (preset.modules || []).slice(), template: preset.template || 'simple',
      city: '北京', customText: ''
    })
    this.setData({ 'cfg.periods': periods, activeKey: key })
  },
  removePeriod(e: any) {
    const key = e.currentTarget.dataset.key
    const periods = (this.data.cfg.periods || []).filter((p: any) => p.key !== key)
    this.setData({ 'cfg.periods': periods, activeKey: (periods[0] || {}).key || '' })
  },
  togglePeriodEnabled(e: any) {
    const key = e.currentTarget.dataset.key
    const periods = (this.data.cfg.periods || []).map((p: any) => p.key === key ? Object.assign({}, p, { enabled: !(p.enabled !== false) }) : p)
    this.setData({ 'cfg.periods': periods })
  },
  onPeriodField(e: any, keyArg?: string) {
    const key = keyArg || e.currentTarget.dataset.key
    const f = e.target.dataset.field
    const v = e.target.value
    const periods = (this.data.cfg.periods || []).map((p: any) => p.key === key ? Object.assign({}, p, { [f]: v }) : p)
    this.setData({ 'cfg.periods': periods })
  },
  // 每个时段字段的 onChange（渲染层不用拼假事件对象）
  periodHandler(key: string) {
    const inst = this
    return function (e: any) { inst.onPeriodField(e, key) }
  },
  toggleMod(e: any) {
    const key = e.currentTarget.dataset.key
    const m = e.currentTarget.dataset.mod
    const periods = (this.data.cfg.periods || []).map((p: any) => {
      if (p.key !== key) return p
      const cur: string[] = p.modules || []
      const next = cur.indexOf(m) >= 0 ? cur.filter((x: string) => x !== m) : cur.concat([m])
      return Object.assign({}, p, { modules: next })
    })
    this.setData({ 'cfg.periods': periods })
  },
  setAllMods(e: any) {
    const key = e.currentTarget.dataset.key
    const all = String(e.currentTarget.dataset.all) === '1'
    const periods = (this.data.cfg.periods || []).map((p: any) =>
      p.key === key ? Object.assign({}, p, { modules: all ? (this.data.modulesMeta || []).map((m: any) => m.key) : [] }) : p)
    this.setData({ 'cfg.periods': periods })
  },

  async save() {
    if (!this.data.gId) { this.say('请先选择目标群', 'error'); return }
    const cfg = this.data.cfg
    if (cfg.enabled && !(cfg.periods || []).length) { this.say('至少要有一个推送时段', 'error'); return }
    for (const p of (cfg.periods || [])) {
      // 与后端 actions/daily.js validTime 同口径：只校验位数会放过 25:99，
      // 前端放行→后端归一成空 ⇒ 用户以为保存成功，到点却不推。
      const tm = /^(\d{1,2}):(\d{2})$/.exec(String(p.time || ''))
      if (!tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) {
        this.say('时段「' + p.name + '」的时间格式应为 HH:MM（00:00–23:59）', 'error'); return
      }
      if (!(p.modules || []).length) { this.say('时段「' + p.name + '」一个模块都没选，到点只会发一条空早报', 'error'); return }
    }
    const r: any = await callAuto('daily_report2/save', {
      groupId: this.data.gId, groupName: this.data.gName,
      config: { enabled: cfg.enabled, periods: cfg.periods }
    }, '保存中...')
    if (r && r.ok) {
      this.say(r.message || '配置已保存', 'success')
      const nc = (r.data && r.data.config) || null
      if (nc) this.setData({ cfg: { enabled: nc.enabled !== false, periods: nc.periods || [] } })
    } else this.say('保存失败：' + ((r && r.message) || ''), 'error')
  },

  async preview(e: any) {
    const key = e.currentTarget.dataset.key
    this.setData({ previewingKey: key })
    const r = await call('daily_report2/generate', { groupId: this.data.gId, periodKey: key })
    this.setData({ previewingKey: '' })
    if (!r || !r.ok) { this.say('生成失败：' + ((r && r.message) || ''), 'error'); return }
    const prev = Object.assign({}, this.data.previews)
    prev[key] = { text: (r.data && r.data.text) || '', ts: Date.now(), sections: (r.data && r.data.sections) || [] }
    this.setData({ previews: prev })
    this.say('已生成「' + ((r.data && r.data.periodName) || key) + '」正文（未发送）', 'success')
  },

  async sendNow(e: any) {
    const key = e.currentTarget.dataset.key
    const p = (this.data.cfg.periods || []).filter((x: any) => x.key === key)[0]
    const ok = await wx.showModal({
      title: '立即发送早报',
      content: '将把「' + ((p && p.name) || key) + '」按当前模块实时生成并发送到该群。确定发送？'
    })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('daily_report2/send', { groupId: this.data.gId, groupName: this.data.gName, periodKey: key }, '发送中...')
    if (r && r.ok) {
      this.say(r.message || '发送成功', 'success')
      const prev = Object.assign({}, this.data.previews)
      prev[key] = { text: (r.data && r.data.text) || '', ts: Date.now(), sections: (r.data && r.data.sections) || [] }
      this.setData({ previews: prev })
      this.loadLogs()
    } else this.say('发送失败：' + ((r && r.message) || '未知错误'), 'error')
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const cfg = d.cfg || { enabled: true, periods: [] }
    const periods: any[] = cfg.periods || []
    const meta: any[] = d.modulesMeta || []
    const byCat: Record<string, any[]> = {}
    meta.forEach((m: any) => { const c = m.category || '其他'; if (!byCat[c]) byCat[c] = []; byCat[c].push(m) })
    const existing = periods.map((p: any) => p.key)

    return (
      <div className="page-subscribe-daily">
        <h2><Ico icon="news" size={18} />每日早报</h2>
        <div className="hint psh-hint">
          <span className="psh-hint-line">按群配置多个推送时段；每个时段的模块、版式、天气城市可独立设置。</span>
          <span className="psh-hint-line">预览与到点推送走同一个生成器，时间/模块以服务端回读为准（保存后会回读校验）。</span>
        </div>
        <SubNav active="/subscribe/daily">

        {d.msg && (
          <div className={'psh-msg ' + (d.msgType === 'error' ? 'is-err' : (d.msgType === 'success' ? 'is-ok' : ''))}>
            <span className="psh-msg-text">{d.msg}</span>
            <button type="button" className="link psh-msg-close" onClick={ctx.clearMsg}>关闭</button>
          </div>
        )}

        <div className="card sdl-card">
          <div className="psh-card-head">
            <span className="psh-card-title">配置范围</span>
            <span className="psh-card-sub">早报配置按群各存一份</span>
          </div>
          <div className="psh-grid">
            <div className="psh-row">
              <label>目标群</label>
              <div className="psh-control">
                <select className="input" value={d.gId} onChange={ctx.onGroup}>
                  <option value="">请选择群</option>
                  {d.groups.map((g: any) => <option key={g.id} value={g.id}>{g.name}（{g.memberCount}人）</option>)}
                </select>
              </div>
            </div>
            <div className="psh-row">
              <label>总开关</label>
              <div className="psh-control">
                <label className="check sdl-switch">
                  <input type="checkbox" checked={cfg.enabled !== false} onChange={ctx.toggleMaster} /> 启用每日早报
                </label>
              </div>
            </div>
          </div>
          {d.groups.length === 0 && <div className="psh-help">暂无可用群：请确认已绑定激活机器人并在「群管理」同步一次。</div>}
          {!d.gId && <div className="psh-help">未选群时看到的是默认配置；保存前必须先选群（配置按群各存一份）。</div>}
          <div className="psh-actions">
            <button type="button" className="btn" onClick={ctx.save}>保存配置</button>
          </div>
        </div>

        <div className="card sdl-card">
          <div className="psh-card-head">
            <span className="psh-card-title">推送时段（{periods.length}）</span>
            <span className="psh-card-sub">同一时段只允许一条</span>
          </div>
          <div className="psh-row">
            <label>添加预设</label>
            <div className="psh-control">
              <div className="psh-chips">
                {d.presets.map((p: any) => (
                  <button key={p.key} type="button"
                    className={'psh-chip ' + (existing.indexOf(p.key) >= 0 ? 'is-added' : '')}
                    data-key={p.key} onClick={ctx.addPeriod}>{p.icon} + {p.name}</button>
                ))}
              </div>
              <div className="psh-help">已存在的预设会弱化显示，再点只会给出提示，避免同一时刻重复推送。</div>
            </div>
          </div>
        </div>

        {d.loading && <div className="psh-loading">加载中…</div>}
        {!d.loading && periods.length === 0 && <div className="psh-empty">还没有时段，点上面的预设按钮添加一个</div>}

        {periods.map((p: any) => {
          const pv = d.previews[p.key]
          const picked: string[] = p.modules || []
          return (
            <div key={p.key} className="card sdl-period">
              <div className="psh-card-head">
                <span className="psh-card-title">{p.icon} {p.name}</span>
                <div className="psh-card-tools">
                  <span className={'psh-tag ' + (p.enabled !== false ? 'is-on' : 'is-off')}>{p.enabled !== false ? '启用' : '暂停'}</span>
                  <span className="psh-tag">{p.time}</span>
                  <span className="psh-tag">{picked.length} 模块 · {p.template}</span>
                </div>
              </div>

              <div className="psh-section-title">基本参数</div>
              <div className="psh-grid">
                <div className="psh-row">
                  <label>名称</label>
                  <div className="psh-control">
                    <input className="input" data-field="name" value={p.name} onChange={ctx.periodHandler(p.key)} />
                  </div>
                </div>
                <div className="psh-row">
                  <label>时间</label>
                  <div className="psh-control">
                    <input className="input" data-field="time" value={p.time} onChange={ctx.periodHandler(p.key)} />
                    <div className="psh-help">24 小时制，格式 HH:MM</div>
                  </div>
                </div>
                <div className="psh-row">
                  <label>版式</label>
                  <div className="psh-control">
                    <select className="input" data-field="template" value={p.template} onChange={ctx.periodHandler(p.key)}>
                      {(d.templatesMeta.length ? d.templatesMeta : [{ key: 'simple', label: '简约' }]).map((t: any) => (
                        <option key={t.key} value={t.key}>{t.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="psh-row">
                  <label>天气城市</label>
                  <div className="psh-control">
                    <select className="input" data-field="city" value={p.city} onChange={ctx.periodHandler(p.key)}>
                      {(d.cities.length ? d.cities : ['北京']).map((c: string) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div className="psh-row">
                <label>补充说明</label>
                <div className="psh-control">
                  <input className="input" data-field="customText" value={p.customText || ''} onChange={ctx.periodHandler(p.key)} placeholder="如：今天下午 3 点群活动" />
                  <div className="psh-help">附在正文末尾，可选</div>
                </div>
              </div>

              <div className="psh-section-title">内容模块</div>
              <div className="psh-row">
                <label>模块</label>
                <div className="psh-control">
                  <div className="psh-mods">
                    <div className="psh-mods-head">
                      <span className="psh-mods-count">已选 {picked.length} / {meta.length} 项</span>
                      <div className="psh-mods-ops">
                        <button type="button" className="psh-chip is-mini" data-key={p.key} data-all="1" onClick={ctx.setAllMods}>全选</button>
                        <button type="button" className="psh-chip is-mini" data-key={p.key} data-all="0" onClick={ctx.setAllMods}>全不选</button>
                      </div>
                    </div>
                    {meta.length === 0 && <div className="psh-help">模块清单加载中…（若长时间为空，说明后端 daily_report2/get 不可用）</div>}
                    {Object.keys(byCat).map(cat => (
                      <div key={cat} className="psh-cat">
                        <span className="psh-cat-name">{cat}</span>
                        <div className="psh-chips">
                          {byCat[cat].map((m: any) => (
                            <button key={m.key} type="button"
                              className={'psh-chip ' + (picked.indexOf(m.key) >= 0 ? 'is-on' : '')}
                              data-key={p.key} data-mod={m.key} onClick={ctx.toggleMod}>{iconNode(m.icon, 15)} {m.label}</button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="psh-task-ops">
                <button type="button" className="link" data-key={p.key} onClick={ctx.preview}>{d.previewingKey === p.key ? '生成中…' : '预览正文'}</button>
                <button type="button" className="link" data-key={p.key} onClick={ctx.sendNow}>立即发送</button>
                <button type="button" className="link" data-key={p.key} onClick={ctx.togglePeriodEnabled}>{p.enabled !== false ? '暂停该时段' : '启用该时段'}</button>
                <button type="button" className="link danger" data-key={p.key} onClick={ctx.removePeriod}>删除时段</button>
              </div>

              {pv && (
                <div className="sdl-preview">
                  <div className="sdl-preview-head">
                    <span>正文预览</span>
                    <span>{fmtTime(pv.ts)} · {String(pv.text || '').length} 字</span>
                  </div>
                  <pre className="pre psh-pre">{pv.text || '（空正文）'}</pre>
                </div>
              )}
            </div>
          )
        })}

        <div className="card sdl-card">
          <div className="psh-card-head">
            <span className="psh-card-title">发送日志（近 {d.logs.length} 条）</span>
            <div className="psh-card-tools">
              <button type="button" className="link" onClick={ctx.loadLogs}>刷新</button>
            </div>
          </div>
          {d.logs.length === 0 && <div className="psh-empty">暂无发送记录</div>}
          {d.logs.map((l: any) => (
            <div key={l.id} className="sdl-log">
              <div className="sdl-log-row">
                <b className="sdl-log-name">{l.periodName || l.periodKey || '—'}</b>
                <span className={'psh-tag ' + (l.status === 'ok' ? 'is-on' : 'is-err')}>{l.status === 'ok' ? '发送成功' : '发送失败'}</span>
                <span className="psh-tag">{l.trigger === 'manual' ? '手动' : '定时'}</span>
                <span className="psh-card-sub">{fmtTime(l.sentAt)}</span>
              </div>
              {l.error && <div className="psh-msg is-err"><span className="psh-msg-text">失败原因：{l.error}</span></div>}
            </div>
          ))}
        </div>
        </SubNav>
      </div>
    )
  }
})
