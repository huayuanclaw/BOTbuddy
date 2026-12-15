import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { allNavGroups } from '@/lib/slices'
import { Icon, Ico } from '@/components/Icon'

// 控制面板（对齐小程序 pages/control/control.js 布局）：
//   应用直达入口卡 → 主控按钮磁贴(3列) → 系统工具宫格 → 结果面板 / 错误面板 / 日报面板 / 配置卡 / 实时日志卡
// 契约与小程序一致：主控全部走云端 control/command；日报由服务端生成，未配置 QQ 凭据时如实标注未投递。
// 🚫 不做完整「功能中心」宫格：工作台/消息运营/智能能力与左侧导航逐项重复（2026-11-19 用户明确）。
//    只保留「系统工具」组——7 项 secondary 入口（定时任务/违禁词/自定义菜单/后台管理/
//    运行日志/环境自检/插片中心）侧栏不显示，删了就再也找不到了（用户随后明确要求保留）。
const CTL_TILES = [
  { cmd: 'start', label: '部署启动', icon: 'rocket', cls: 'ok' },
  { cmd: 'stop', label: '停止下线', icon: 'stop', cls: 'err' },
  { cmd: 'restart', label: '重新部署', icon: 'cloud', cls: 'info' },
  { cmd: 'reload', label: '刷新配置', icon: 'refresh', cls: 'warn' },
  { cmd: 'clear_cache', label: '清除缓存', icon: 'broom', cls: 'accent' },
  { cmd: 'test_connection', label: '测试连接', icon: 'link', cls: 'cyan' },
  { cmd: 'report', label: '生成日报', icon: 'send', cls: 'cyan' },
  { cmd: 'viewErrors', label: '查看错误', icon: 'alert', cls: 'err' },
]

// 系统工具宫格 = 只取 NAV_SECTIONS 的 system 组（secondary 入口唯一收纳处，侧栏不显示它们）
const FEATURE_GROUPS = allNavGroups().filter((g: any) => g.key === 'system')
const FEATURE_TOTAL = FEATURE_GROUPS.reduce((n: number, g: any) => n + g.items.length, 0)

function fmt(x: any): string {
  if (x == null || x === '') return '--'
  const d = new Date(x)
  return isNaN(d.getTime()) ? String(x).slice(0, 19) : d.toLocaleString('zh-CN')
}

export const ControlPage = Page({
  name: 'control',
  data: {
    status: null as any,
    loadingCmd: '',
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as any[],
    configText: '',
    showConfig: false,
    logs: [] as any[],
    errors: [] as any[],
    errorPanelVisible: false,
    errorCount: 0,
    errorWindowHours: 1,
    reportPanel: false,
    reportScope: 'group',
    reportScopeOptions: [{ value: 'group', label: '群聊' }, { value: 'c2c', label: '单聊' }],
    reportTarget: '',
    groups: [] as any[],
  },

  onLoad() {
    this.loadStatus()
    this.loadTargets()
    this.loadLogs()
    this.loadErrors()
  },

  async loadStatus() {
    const res = await call('control/status', {})
    if (res && res.ok) this.setData({ status: res.data })
  },

  async loadTargets() {
    const res = await call('group/list', {})
    if (res && res.ok) {
      const list = (res.data || []) as any[]
      this.setData({ groups: list, reportGroups: list })
    }
  },

  async loadLogs() {
    const res = await call('log/recent', { limit: 30 })
    if (res && res.ok) this.setData({ logs: (res.data || []) as any[] })
  },

  async loadErrors() {
    const res = await call('log/errors', { hours: this.data.errorWindowHours, limit: 50 })
    if (res && res.ok) {
      const d = res.data || {}
      this.setData({
        errors: d.errors || [],
        errorCount: d.errors ? d.errors.length : 0,
        errorWindowHours: d.windowHours || 1,
      })
    }
  },

  // ── 应用入口卡跳转：无 path 早退、自 /control 不跳 ──
  goFeature(e: any) {
    const path = e?.currentTarget?.dataset?.path
    if (!path || path === '/control') return
    getRouter()?.navigate({ url: path })
  },

  showResult(title: string, type: string, lines: any[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
    // 结果面板渲染在页面底部，点击磁贴后易落在视口外；显示后自动滚入视口，避免「点了没反应」的观感
    this.reveal('.result-area')
  },

  // 把指定选择器对应的面板平滑滚入可视区域（桌面端 .content 滚动容器）
  reveal(sel: string) {
    setTimeout(() => {
      try {
        const el = (globalThis as any).document?.querySelector(sel)
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } catch { /* 忽略：非浏览器环境 */ }
    }, 80)
  },

  // ── 主控磁贴分发（测试连接 / 日报 / 错误 走特殊分支）──
  async sendCmd(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset
    const cmd = (ds && ds.cmd) || (typeof e === 'string' ? e : '')
    if (!cmd) return
    if (cmd === 'test_connection') return this.doTestConnection()
    if (cmd === 'report') return this.toggleReportPanel()
    if (cmd === 'viewErrors') {
      await this.loadErrors()
      this.setData({ errorPanelVisible: true })
      this.reveal('.error-area')
      return
    }
    if (this.data.loadingCmd) return
    this.setData({ loadingCmd: cmd })
    try {
      const res: any = await callAuto('control/command', { command: cmd }, '执行中...')
      if (res && res.ok) {
        const d = res.data || {}
        const lines = (d.actions || []).map((a: string) => ({ icon: 'checkCircle', text: a }))
        if (!d.configured) lines.push({ icon: 'alert', text: 'QQ 凭据未配置：仅完成本地状态切换，未触发真实平台操作' })
        if (cmd === 'stop') lines.push({ icon: 'infoCircle', text: '消息和群变动将被忽略，直到点击「部署启动」恢复' })
        this.showResult('指令执行成功', d.paused ? 'info' : 'success',
          lines.length ? lines : [{ icon: 'checkCircle', text: res.message || '已完成' }])
      } else {
        this.showResult('操作失败', 'error', [{ icon: 'errorCircle', text: (res && (res.message || res.msg)) || '未知错误' }])
      }
      this.loadStatus(); this.loadLogs()
    } catch (err: any) {
      this.showResult('操作失败', 'error', [{ icon: 'errorCircle', text: (err && err.message) || '网络异常' }])
    } finally {
      this.setData({ loadingCmd: '' })
    }
  },

  async doTestConnection() {
    this.showResult('测试连接', 'info', [{ icon: 'tasks', text: '正在检测连接状态…' }])
    try {
      const [st, tk] = await Promise.all([call('control/status', {}), call('settings/token_info', {})])
      const s = (st && st.data) || {}
      const lines = [
        { icon: s.online ? 'checkCircle' : 'alert', text: s.online ? '机器人运行中（WebSocket 模式）' : '机器人已暂停（不响应 QQ 事件）' },
        { icon: 'subscribe', text: '接入群：' + (s.groupCount || 0) + ' 个' },
        { icon: 'search', text: 'QQ Token：' + (tk && tk.data && tk.data.configured ? `有效（长度 ${tk.data.secretLength}，前缀 ${tk.data.secretPrefix}）` : '未配置') },
        { icon: 'cloud', text: 'CloudBase 网关：● 可达' },
      ]
      this.showResult('测试连接结果', tk && tk.data && tk.data.configured ? 'success' : 'info', lines)
    } catch (e) { this.showResult('测试连接失败', 'error', [{ icon: 'errorCircle', text: '无法连接到服务' }]) }
  },

  toggleReportPanel() {
    const open = !this.data.reportPanel
    this.setData({ reportPanel: open })
    if (open) {
      if (this.data.reportScope === 'group' && this.data.groups.length === 0) this.loadTargets()
      this.reveal('.report-card')
    }
  },

  onReportScopeChange(e: any) {
    this.setData({ reportScope: e.target.value, reportTarget: '' })
  },

  onReportTargetChange(e: any) {
    this.setData({ reportTarget: e.target.value })
  },

  async generateReport(e?: any) {
    const send = e?.currentTarget?.dataset?.send === true || e?.currentTarget?.dataset?.send === 'true' || e === true
    const scope = this.data.reportScope
    const target = this.data.reportTarget
    if (send && !target) { this.showResult('运行日报', 'info', [{ icon: 'alert', text: '请先选择或输入目标 OpenID' }]); return }
    const payload: any = scope === 'group' ? { groupOpenid: send ? target : '' } : { targetOpenid: send ? target : '' }
    this.showResult('今日运行日报', 'info', [{ icon: 'tasks', text: send ? '正在生成并投递…' : '正在生成…' }])
    const res: any = await callAuto('report/generate', payload, send ? '生成并投递中…' : '生成中…')
    if (res && res.ok) {
      const d = res.data || {}
      const report = d.report || ''
      const head = send
        ? [{ icon: 'checkCircle', text: '已生成并写入发送队列，机器人将自动投递到' + (scope === 'group' ? '群聊' : '单聊') }]
        : [{ icon: 'file', text: '日报已生成（仅预览，未发送）' }]
      const lines = report.split('\n').map((t: string) => ({ icon: '', text: t }))
      this.showResult('今日运行日报', 'report', head.concat(lines))
    } else {
      this.showResult('日报生成失败', 'error', [{ icon: 'errorCircle', text: (res && res.message) || '未知错误' }])
    }
  },

  closeResult() { this.setData({ resultVisible: false }) },
  closeErrorPanel() { this.setData({ errorPanelVisible: false }) },

  async loadConfig() {
    const res = await call('config/read', {})
    if (res && res.ok) {
      const d = res.data || {}
      const content = d.prodYamlContent || d.yamlContent || '（空）'
      const source = d._source || ''
      const label = source === 'db' ? '（来自数据库）' : source === 'file' ? '（来自配置文件）' : ''
      this.setData({ configText: content + (label ? '\n\n── 数据源：' + label + ' ──' : ''), showConfig: true })
    }
  },

  onHoursChange(e: any) {
    this.setData({ errorWindowHours: Number(e.target.value) || 1 }, () => this.loadErrors())
  },

  copyErrors() {
    const { errors, errorCount, errorWindowHours } = this.data
    if (!errors.length) return
    const lines = errors.map((e: any, i: number) => {
      const t = e._createTime ? `[${fmt(e._createTime)}] ` : ''
      const src = e.action ? `<${e.action}> ` : ''
      return `${i + 1}. ${t}${src}${e.message || '(空)'}`
    })
    const text = [`BOTbuddy 错误报告（近 ${errorWindowHours}h）`, `共 ${errorCount} 条`, '─'.repeat(30), ...lines].join('\n')
    ;(globalThis as any).navigator?.clipboard?.writeText?.(text)
    this.showResult('已复制', 'success', [{ icon: 'copy', text: '已复制 ' + errorCount + ' 条错误到剪贴板' }])
  },

  copyLogs() {
    const { logs } = this.data
    if (!logs.length) return
    const lines = logs.map((l: any, i: number) => {
      const t = l._createTime ? `[${fmt(l._createTime)}]` : '[--]'
      const lvl = (l.level || 'INFO').toUpperCase()
      const src = l.action ? ` <${l.action}>` : ''
      return `${i + 1}. ${t} ${lvl}${src} ${l.message || '(空)'}`
    })
    const text = [`BOTbuddy 实时日志（共 ${logs.length} 条）`, '─'.repeat(30), ...lines].join('\n')
    ;(globalThis as any).navigator?.clipboard?.writeText?.(text)
    this.showResult('已复制', 'success', [{ icon: 'copy', text: '已复制 ' + logs.length + ' 条日志到剪贴板' }])
  },

  render(ctx: any) {
    const d = ctx.data
    const s = d.status || {}
    return (
      <div className="page-control">
        {/* 应用直达入口（对齐小程序花园/服务双入口，桌面端对应真实页）
            entry-row：两张入口卡并排一行，纵向高度减半；窄窗由 CSS 回退单列 */}
        <div className="entry-row">
          <div className="card entry-card svc-entry" onClick={(e: any) => ctx.goFeature(e)} data-path="/services">
            <div className="entry-left">
              <div className="entry-title"><Ico icon="bell" size={18} />服务应用</div>
              <div className="entry-desc">快递查询 · 地图等扩展服务，一键启停</div>
            </div>
            <div className="entry-go">进入 ›</div>
          </div>
          <div className="card entry-card huahua-entry" onClick={(e: any) => ctx.goFeature(e)} data-path="/group/tools">
            <div className="entry-left">
              <div className="entry-title"><Ico icon="grid" size={18} />群工具中心</div>
              <div className="entry-desc">4 分类 23 项 · 互动娱乐 / 群务管理 / 数据标签 / 定时订阅</div>
            </div>
            <div className="entry-go">进入 ›</div>
          </div>
        </div>

        {/* 主控按钮磁贴 */}
        <div className="card">
          <div className="card-title"><b>主控按钮</b><span className="muted">纯云端版</span></div>
          <div className="ctl-tiles">
            {CTL_TILES.map(t => (
              <div key={t.cmd}
                className={'ctl-tile' + (d.loadingCmd === t.cmd ? ' is-busy' : '')}
                onClick={(e: any) => ctx.sendCmd(e)} data-cmd={t.cmd}>
                <Icon name={t.icon} className={'ctl-tile-ico c-' + t.cls} />
                <div className="ctl-tile-txt">{t.label}</div>
              </div>
            ))}
          </div>
          <div className="hint center">提示：所有按钮均为实时操作，无需前往控制台</div>
        </div>

        {/* 系统工具宫格：secondary 入口唯一收纳处（侧栏不显示，其余组与侧栏重复已删）*/}
        {FEATURE_GROUPS.map(g => (
          <div key={g.key} className="card feature-center">
            <div className="card-title"><b>{g.name}</b><span className="muted">共 {FEATURE_TOTAL} 项 · 侧栏未收纳的入口都在这里</span></div>
            <div className="feature-grid">
              {g.items.map((f: any) => (
                <div key={f.key} className="feature-btn" onClick={(e: any) => ctx.goFeature(e)} data-path={f.path}>
                  <Icon name={f.icon} className="feature-icon" />
                  <div className="feature-text">{f.name}</div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {/* 结果面板 */}
        {d.resultVisible && (
          <div className="card">
            <div className="card-title">
              <b>{d.resultTitle}</b>
              <button className="link" onClick={ctx.closeResult}><Ico icon="close" size={12} />关闭</button>
            </div>
            <div className={'result-area ' + d.resultType}>
              {d.resultLines.map((l: any, i: number) => (
                <div key={i} className="result-line">
                  <span className="result-icon"><Ico icon={l.icon} size={14} /></span>
                  <span className="result-text">{l.text}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 错误面板 */}
        {d.errorPanelVisible && (
          <div className="card">
            <div className="card-title">
              <b>最近错误（{d.errorWindowHours} 小时窗口）</b>
              {d.errorCount > 0 && <span className="error-count-badge">{d.errorCount}</span>}
              <button className="link" onClick={ctx.copyErrors}><Ico icon="copy" size={13} />复制报告</button>
              <button className="link" onClick={ctx.closeErrorPanel}><Ico icon="close" size={12} />关闭</button>
            </div>
            <div className="error-area">
              {d.errors.length > 0 ? d.errors.map((l: any, i: number) => (
                <div key={i} className="error-line">
                  {l._createTime && <span className="error-time">[{fmt(l._createTime)}]</span>}
                  {l.action && <span className="error-source">{l.action}</span>}
                  <span className="error-msg">{l.message || '(空)'}</span>
                </div>
              )) : <div className="log-empty">（暂无错误）近 {d.errorWindowHours}h 系统运行稳定，未检测到错误记录</div>}
            </div>
          </div>
        )}

        {/* 日报面板 */}
        {d.reportPanel && (
          <div className="card report-card">
            <div className="card-title"><b>日报生成</b></div>
            <div className="field-row">
              <label>发送目标</label>
              <select value={d.reportScope} onChange={ctx.onReportScopeChange}>
                {d.reportScopeOptions.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {d.reportScope === 'group' ? (
              <div className="field-row">
                <label>选择群</label>
                <select value={d.reportTarget} onChange={ctx.onReportTargetChange}>
                  <option value="">请选择群</option>
                  {d.groups.map((g: any) => <option key={g.groupOpenid || g.id} value={g.groupOpenid || g.id}>{g.name}</option>)}
                </select>
              </div>
            ) : (
              <div className="field-row">
                <label>OpenID</label>
                <input value={d.reportTarget} placeholder="输入单聊 OpenID" onChange={ctx.onReportTargetChange} />
              </div>
            )}
            <div className="control-grid control-grid-2">
              <button className="btn btn-success" data-send={true} onClick={ctx.generateReport}><Ico icon="send" size={14} />生成并发送到 QQ</button>
              <button className="btn btn-info" data-send={false} onClick={ctx.generateReport}><Ico icon="search" size={14} />仅预览</button>
            </div>
            <button className="link" onClick={ctx.toggleReportPanel}>收起面板</button>
          </div>
        )}

        {/* 配置文件卡 */}
        <div className="card">
          <div className="card-title">
            <b>配置文件 (config.prod.yaml)</b>
            <button className="link" onClick={ctx.loadConfig}>{d.showConfig ? '刷新' : '查看'}</button>
          </div>
          {d.showConfig && <pre className="log-area">{d.configText}</pre>}
        </div>

        {/* 实时日志 */}
        <div className="card">
          <div className="card-title">
            <b>实时日志</b>
            <button className="link" onClick={ctx.copyLogs}><Ico icon="copy" size={13} />复制全部</button>
            <button className="link" onClick={ctx.loadLogs}>刷新</button>
          </div>
          <div className="log-area">
            {d.logs.length > 0 ? d.logs.map((l: any, i: number) => (
              <div key={i} className={'log-line lvl-' + String(l.level || 'info').toLowerCase()}>
                {l._createTime && <span className="log-time">[{fmt(l._createTime)}]</span>}
                <span className={'log-lvl tag-' + String(l.level || 'info').toLowerCase()}>{l.level || 'INFO'}</span>
                {l.action && <span className="log-src">{l.action}</span>}
                <span className="log-msg">{l.message || '(空)'}</span>
              </div>
            )) : <div className="log-empty">点击「刷新」加载日志</div>}
          </div>
        </div>
      </div>
    )
  }
})
