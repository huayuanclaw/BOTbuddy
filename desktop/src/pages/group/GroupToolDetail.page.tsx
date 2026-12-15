import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { GROUP_TOOL_CATEGORIES, toolById, ToolItem, ToolCategory } from '@/data/groupTools'
import { Ico } from '@/components/Icon'
import './group-tools.css'

// 群工具通用配置页（/group/tool?id=xxx）——对齐小程序分类详情页的「详情 + 配置」思路。
// 所有配置 / 试运行 / 交互记录都走后端真实 action：
//   grouptool/config_get / config_set / dispatch / logs / logs_clear
// 接口不可用或能力未实现时如实显示错误 / note，绝不写死假数据假装成功。

type FieldType = 'text' | 'number' | 'switch' | 'select'
interface ConfigField {
  key: string
  label: string
  type: FieldType
  options?: any[]
  min?: number
  max?: number
  step?: number
  note?: string
  value: any
}

function normType(t: any): FieldType {
  const s = String(t || '').toLowerCase()
  if (s === 'number' || s === 'int' || s === 'integer' || s === 'float') return 'number'
  if (s === 'switch' || s === 'bool' || s === 'boolean' || s === 'toggle') return 'switch'
  if (s === 'select' || s === 'enum' || s === 'choice') return 'select'
  return 'text'
}
function inferType(v: any): FieldType {
  if (typeof v === 'boolean') return 'switch'
  if (typeof v === 'number') return 'number'
  return 'text'
}
function defaultFor(t: FieldType): any {
  return t === 'number' ? 0 : t === 'switch' ? false : ''
}

// 兼容后端多种返回形态：{ config, schema } / { values, fields } / 直接值对象。
function buildFields(res: any): { fields: ConfigField[]; form: Record<string, any>; raw: any } {
  const d = res && res.ok ? (res.data || {}) : {}
  let config: any = {}
  if (d.config && typeof d.config === 'object') config = d.config
  else if (d.values && typeof d.values === 'object') config = d.values
  else config = d
  const schema: any[] = Array.isArray(d.schema) ? d.schema : Array.isArray(d.fields) ? d.fields : []
  const fields: ConfigField[] = []
  if (schema.length) {
    for (const s of schema) {
      const key = String(s.key || s.name || s.field || '')
      if (!key) continue
      const type = normType(s.type)
      fields.push({
        key, label: String(s.label || key), type,
        options: Array.isArray(s.options) ? s.options : undefined,
        min: typeof s.min === 'number' ? s.min : undefined,
        max: typeof s.max === 'number' ? s.max : undefined,
        step: typeof s.step === 'number' ? s.step : undefined,
        note: s.note || s.hint || '',
        value: config[key] !== undefined ? config[key] : (s.value !== undefined ? s.value : defaultFor(type))
      })
    }
  } else {
    for (const key of Object.keys(config)) {
      if (key === 'toolId' || key === 'ok' || key === 'message') continue
      fields.push({ key, label: key, type: inferType(config[key]), value: config[key] })
    }
  }
  const form: Record<string, any> = {}
  for (const f of fields) form[f.key] = f.value
  return { fields, form, raw: d }
}

function cmdList(tool: ToolItem): string[] {
  return String(tool.cmd || '').split(/[\/／、,，|]+/).map(s => s.trim()).filter(Boolean)
}

function fmtTime(t: any): string {
  if (!t) return '-'
  const dt = new Date(t)
  return isNaN(dt.getTime()) ? String(t) : dt.toLocaleString('zh-CN', { hour12: false })
}

export const GroupToolDetailPage = Page({
  name: 'group-tool-detail',
  data: {
    toolId: '',
    notFound: false,
    loading: true,
    error: '',
    // 配置表单
    configFields: [] as ConfigField[],
    form: {} as Record<string, any>,
    configRaw: null as any,
    configLoaded: false,
    saveResult: { visible: false, ok: false, lines: [] as string[] },
    // 试运行
    dispatching: false,
    dispatchResult: null as any,
    // 交互记录
    logs: [] as any[],
    logsLoaded: false,
    logsError: ''
  },

  onLoad(query: any) {
    // id 优先取路由 query，其次 props，再退本地存储（部分路由实现会丢弃 url 上的 query）。
    let id = ''
    try {
      id = String((query && (query.id || query.toolId)) || (this.props && this.props.query && this.props.query.id) || '')
    } catch (e) { id = '' }
    if (!id) {
      try { id = String(wx.getStorageSync('grouptool.activeId') || '') } catch (e) { id = '' }
    }
    this.setData({ toolId: id })
    this.load(id)
  },

  async load(id: string) {
    const tool = toolById(id)
    if (!tool) {
      this.setData({ notFound: true, loading: false, error: '' })
      return
    }
    this.setData({ loading: true, error: '' })
    let res: any = null
    try { res = await call('grouptool/config_get', { toolId: id }) } catch (e: any) { res = { ok: false, message: e && e.message } }
    if (!res || !res.ok) {
      // 配置接口不可用：如实显示错误，表单留空，不写默认值假装成功
      this.setData({
        loading: false, configLoaded: false, configFields: [], form: {},
        error: 'grouptool/config_get 不可用：' + ((res && res.message) || '后端无响应')
      })
    } else {
      const built = buildFields(res)
      this.setData({
        loading: false, configLoaded: true,
        configFields: built.fields, form: built.form, configRaw: built.raw,
        error: ''
      })
    }
    this.loadLogs()
  },

  reload() { this.load(this.data.toolId) },
  goTools() { getRouter()?.navigate({ url: '/group/tools' }) },

  onField(e: any) {
    const key = e.currentTarget.dataset.key
    const type = e.currentTarget.dataset.type
    let v: any = e.target.value
    if (type === 'number') v = e.target.value === '' ? '' : Number(e.target.value)
    else if (type === 'switch') v = !!e.target.checked
    this.setData({ ['form.' + key]: v })
  },

  async save() {
    const res: any = await callAuto('grouptool/config_set', { toolId: this.data.toolId, config: this.data.form }, '保存中...')
    const lines: string[] = []
    const ok = !!(res && res.ok)
    if (!ok) {
      lines.push((res && res.message) || 'grouptool/config_set 保存失败')
      this.setData({ saveResult: { visible: true, ok: false, lines } })
      return
    }
    const d = (res.data || {})
    lines.push(res.message || '配置已保存')
    // 回显服务端校验结果：越界被 clamp（收敛）/ 拒绝都要显示出来，不能悄悄吞掉
    if (d.clamped) lines.push('服务端已按范围收敛（clamp）：' + JSON.stringify(d.clamped))
    if (d.clamp) lines.push('服务端已按范围收敛（clamp）：' + JSON.stringify(d.clamp))
    if (d.rejected) lines.push('服务端拒绝的字段：' + JSON.stringify(d.rejected))
    if (d.errors) lines.push('校验错误：' + JSON.stringify(d.errors))
    if (d.warnings) lines.push('校验警告：' + JSON.stringify(d.warnings))
    // 用服务端回包覆盖表单，体现 clamp 后的真实值
    const serverConfig = d.config || d.values
    if (serverConfig && typeof serverConfig === 'object') {
      const next = { ...this.data.form, ...serverConfig }
      this.setData({ form: next })
    }
    this.setData({ saveResult: { visible: true, ok: true, lines } })
  },

  async tryCmd(e: any) {
    const cmd = String(e.currentTarget.dataset.cmd || '')
    if (!cmd) return
    this.setData({ dispatching: true, dispatchResult: null })
    let res: any = null
    try { res = await call('grouptool/dispatch', { toolId: this.data.toolId, cmd }) } catch (err: any) { res = { ok: false, message: err && err.message } }
    this.setData({ dispatching: false })
    if (!res || !res.ok) {
      this.setData({ dispatchResult: { ok: false, cmd, content: '', note: (res && res.message) || 'grouptool/dispatch 不可用', implemented: false } })
      return
    }
    const d = res.data || {}
    const content = d.content != null ? String(d.content) : ''
    const note = d.note != null ? String(d.note) : ''
    // 未实现时显示 note，不许假成功；有 content 才展示真实返回内容
    const implemented = d.implemented !== false && (content !== '' || (note === '' && Object.keys(d).length > 0))
    this.setData({ dispatchResult: { ok: true, cmd, content, note, implemented } })
  },

  async loadLogs() {
    let res: any = null
    try { res = await call('grouptool/logs', { toolId: this.data.toolId, limit: 30 }) } catch (e: any) { res = { ok: false, message: e && e.message } }
    if (res && res.ok) {
      const d = res.data || {}
      const list = Array.isArray(d) ? d : (d.logs || d.list || d.records || [])
      this.setData({ logs: Array.isArray(list) ? list : [], logsLoaded: true, logsError: '' })
    } else {
      this.setData({ logs: [], logsLoaded: false, logsError: (res && res.message) || 'grouptool/logs 加载失败' })
    }
  },

  async clearLogs() {
    const r: any = await wx.showModal({ title: '确认清空', content: '清空该工具的交互记录？' })
    if (!r || !r.confirm) return
    const res: any = await callAuto('grouptool/logs_clear', { toolId: this.data.toolId }, '清空中...')
    if (res && res.ok) {
      this.setData({ logs: [], logsLoaded: true, logsError: '' })
    } else {
      this.setData({ logsError: (res && res.message) || 'grouptool/logs_clear 清空失败' })
    }
  },

  render(ctx: any) {
    const d = ctx.data
    const tool: ToolItem | undefined = toolById(d.toolId)
    const cat: ToolCategory | undefined = tool
      ? GROUP_TOOL_CATEGORIES.find(c => (c.items || []).some(i => i.id === tool.id))
      : undefined

    if (d.notFound) {
      return (
        <div className="page-group-tool-detail">
          <div className="card">
            <span className="badge bad">未找到工具</span>
            <div className="meta" style={{ marginTop: 10 }}>
              工具 id「{d.toolId || '(空)'}」不存在于群工具清单（共 23 项），无法打开配置。请从群工具中心重新进入。
            </div>
            <div className="btn-row"><button className="btn ghost" onClick={ctx.goTools}>返回群工具中心</button></div>
          </div>
        </div>
      )
    }

    return (
      <div className="page-group-tool-detail">
        <div className="btn-row" style={{ alignItems: 'center' }}>
          <button className="link" onClick={ctx.goTools}><Ico icon="arrowLeft" size={13} />返回群工具中心</button>
          <button className="btn ghost" onClick={ctx.reload} disabled={d.loading} style={{ marginLeft: 'auto' }}>重新加载</button>
        </div>

        {tool && (
          <div className="card gt-detail-head">
            <div className="gt-detail-head-top">
              <span className="gt-ico is-lg"><Ico icon={tool.emoji} size={21} /></span>
              <b>{tool.name}</b>
              <span className="badge">{cat ? cat.name : '群工具'}</span>
              <span className="gt-meta">第 {tool.page} 页</span>
            </div>
            <div className="gt-detail-text">{tool.detail}</div>
            <div className="gt-meta">{tool.desc}</div>
            <div className="gt-meta">原小程序页面：<span className="gt-path">{tool.path}</span></div>
            <ul>
              {(tool.highlights || []).map((h: string, i: number) => <li key={i}>{h}</li>)}
            </ul>
          </div>
        )}

        {d.loading && <div className="card empty">加载中…正在读取 grouptool/config_get 配置…</div>}
        {d.error && <div className="card"><span className="badge bad">接口不可用</span><span className="meta"> {d.error}</span></div>}

        {/* ── 配置表单：按后端字段渲染文本 / 数字 / 开关 / 下拉 ── */}
        <div className="card">
          <div className="btn-row"><b>配置</b><span className="meta">{d.configLoaded ? '来自 grouptool/config_get' : '配置未加载'}</span></div>
          {d.configLoaded && d.configFields.length === 0 && <div className="empty">该工具暂无可配置字段。</div>}
          {!d.configLoaded && !d.loading && <div className="empty">配置未加载，无法编辑。</div>}
          {d.configFields.map((f: ConfigField) => (
            <div className="field" key={f.key}>
              <label>{f.label}</label>
              {f.type === 'switch' ? (
                <input type="checkbox" checked={!!d.form[f.key]} data-key={f.key} data-type="switch" onChange={ctx.onField} />
              ) : f.type === 'select' ? (
                <select value={String(d.form[f.key] == null ? '' : d.form[f.key])} data-key={f.key} data-type="select" onChange={ctx.onField}>
                  {(f.options || []).map((o: any, i: number) => {
                    const val = o && typeof o === 'object' ? (o.value != null ? o.value : o) : o
                    const label = o && typeof o === 'object' ? (o.label != null ? o.label : o.value) : o
                    return <option key={i} value={String(val)}>{String(label)}</option>
                  })}
                </select>
              ) : (
                <input className="input" type={f.type === 'number' ? 'number' : 'text'}
                  min={f.min} max={f.max} step={f.step}
                  value={d.form[f.key] == null ? '' : d.form[f.key]}
                  data-key={f.key} data-type={f.type} onChange={ctx.onField} />
              )}
              {f.note && <span className="meta">{f.note}</span>}
            </div>
          ))}
          <div className="btn-row">
            <button className="btn" onClick={ctx.save} disabled={!d.configLoaded || d.loading}>保存配置（grouptool/config_set）</button>
          </div>
          {d.saveResult.visible && (
            <div className="card" style={{ marginTop: 10 }}>
              <div className="btn-row"><span className={'badge ' + (d.saveResult.ok ? 'ok' : 'bad')}>{d.saveResult.ok ? '保存结果' : '保存失败'}</span></div>
              {d.saveResult.lines.map((line: string, i: number) => <div className="gt-line" key={i}>{line}</div>)}
            </div>
          )}
        </div>

        {/* ── 群内指令 + 试运行：如实展示 content，未实现时显示 note，不许假成功 ── */}
        <div className="card">
          <div className="btn-row"><b>群内指令 · 试运行</b><span className="meta">调用 grouptool/dispatch</span></div>
          {tool && cmdList(tool).map((c: string) => (
            <div className="list-item" key={c}>
              <div className="btn-row" style={{ alignItems: 'center' }}>
                <code className="pre" style={{ margin: 0, flex: 1 }}>{c}</code>
                <button className="btn ghost" data-cmd={c} onClick={ctx.tryCmd} disabled={d.dispatching}>试运行</button>
              </div>
            </div>
          ))}
          {d.dispatching && <div className="empty">试运行中…</div>}
          {d.dispatchResult && (
            <div className="card" style={{ marginTop: 10 }}>
              <div className="btn-row">
                <span className={'badge ' + (d.dispatchResult.ok && d.dispatchResult.implemented ? 'ok' : d.dispatchResult.ok ? 'warn' : 'bad')}>
                  {!d.dispatchResult.ok ? '调用失败' : d.dispatchResult.implemented ? '已返回' : '未实现'}
                </span>
                <span className="meta">指令：{d.dispatchResult.cmd}</span>
              </div>
              {d.dispatchResult.implemented && d.dispatchResult.content
                ? <div className="pre">{d.dispatchResult.content}</div>
                : <div className="meta">{d.dispatchResult.note || '该功能尚未实现（后端未返回 content）'}</div>}
              {!d.dispatchResult.ok && <div className="meta">{d.dispatchResult.note}</div>}
            </div>
          )}
        </div>

        {/* ── 交互记录 ── */}
        <div className="card">
          <div className="btn-row">
            <b>交互记录</b>
            <span className="meta">最近 {d.logs.length} 条</span>
            <button className="btn ghost" onClick={ctx.loadLogs}>刷新</button>
            <button className="link danger" onClick={ctx.clearLogs}>清空（grouptool/logs_clear）</button>
          </div>
          {d.logsError && <div className="hint">{d.logsError}</div>}
          {!d.logsLoaded && !d.logsError && <div className="empty">交互记录未加载。</div>}
          {d.logsLoaded && d.logs.length === 0 && <div className="empty">暂无交互记录。</div>}
          {d.logs.length > 0 && (
            <table className="grid">
              <thead><tr><th>时间</th><th>指令 / 动作</th><th>结果</th><th>内容</th></tr></thead>
              <tbody>
                {d.logs.map((l: any, i: number) => (
                  <tr key={l.id || i}>
                    <td>{fmtTime(l.time || l.ts || l.createdAt)}</td>
                    <td>{l.cmd || l.action || '-'}</td>
                    <td><span className={'badge ' + (l.ok === false ? 'bad' : 'ok')}>{l.ok === false ? '失败' : '成功'}</span></td>
                    <td><div className="pre">{String(l.content != null ? l.content : (l.note || l.error || '-'))}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    )
  }
})
