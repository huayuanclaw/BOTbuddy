import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call } from '@/lib/api'

// 运行日志（对齐小程序 pages/logs/logs.js）。
// 与小程序的两处刻意差异：
//   ① 小程序是 10s 定时轮询、且只在 onUnload 停表 ⇒ 切页不销毁，持续烧云函数配额（-501003）。
//      桌面端是本地后端、没有调用配额，改成「默认开启 10s 自动刷新」，
//      并在 onHide / onUnload 双重停表，切到其他页面绝不后台空转。
//   ② 后端 log/recent 已聚合网关消息 / 回调事件 / AI 调用 / 发送失败（见 actions/control.js
//      collectLogEntries），所以这里显示的是真实运行流水，而不是只有两条旧命令。
const REFRESH_MS = 10000

const LEVELS = [
  { key: 'all', label: '全部' },
  { key: 'info', label: '信息' },
  { key: 'warn', label: '警告' },
  { key: 'error', label: '错误' }
]

const SRC_LABEL: any = {
  bot_logs: '控制台', live: '实时', webhook_events: '回调',
  group_messages: '群消息', c2c_messages: '私聊', ai_logs: 'AI'
}

function timeText(v: any) {
  const t = new Date(v).getTime()
  if (!Number.isFinite(t) || t <= 0) return '—'
  const abs = new Date(t).toLocaleString('zh-CN')
  const diff = Math.max(0, Date.now() - t)
  if (diff < 60000) return '刚刚 · ' + abs
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前 · ' + abs
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前 · ' + abs
  return abs
}

function clockText(d: Date) {
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}

function logKey(r: any) {
  return String(r.key || (r.source || 'db') + '|' + (r._createTime || '') + '|' + (r.message || ''))
}

export const LogsPage = Page({
  name: 'logs',
  data: {
    logs: [] as any[],
    all: [] as any[],
    filter: 'all',
    levels: LEVELS,
    autoRefresh: true,
    loading: false,
    botLabel: '',
    errorHours: '24',
    errorCount: 0,
    lastRefreshText: '',
    newCount: 0,
    loadError: ''
  },

  onLoad() {
    const info = wx.getStorageSync('user_info')
    this.setData({ botLabel: info && info.username ? info.username + ' 的运行日志' : '' })
    ;(this as any)._seen = null
    this.refresh()
    this.startTimer()
  },

  // 切页 = 组件卸载重建，两个钩子都停表，避免留下后台定时器
  onHide() { this.stopTimer() },
  onUnload() { this.stopTimer() },

  stopTimer() {
    if ((this as any)._timer) { clearInterval((this as any)._timer); (this as any)._timer = null }
  },
  startTimer() {
    this.stopTimer()
    ;(this as any)._timer = setInterval(() => { if (this.data.autoRefresh) this.refresh() }, REFRESH_MS)
  },
  toggleAuto() {
    const next = !this.data.autoRefresh
    this.setData({ autoRefresh: next })
    if (next) {
      this.startTimer()
      this.refresh()
      wx.showToast({ title: '已恢复自动刷新（每 10 秒）', icon: 'none' })
    } else {
      this.stopTimer()
      wx.showToast({ title: '已暂停自动刷新', icon: 'none' })
    }
  },

  async refresh() {
    const self = this as any
    // 10s 轮询与手动刷新可能撞在一起：并发去重，避免旧响应覆盖新响应
    if (self._refreshing) return
    self._refreshing = true
    this.setData({ loading: true, loadError: '' })
    try {
      const res: any = await call('log/recent', { limit: 120 })
      if (res && res.ok) {
        const first = !self._seen
        const seen: Set<string> = self._seen || new Set<string>()
        const all = (res.data || []).map((r: any) => {
          const key = logKey(r)
          return {
            ...r,
            key,
            timeText: timeText(r._createTime),
            level: String(r.level || 'info').toUpperCase(),
            sourceLabel: SRC_LABEL[r.source] || r.source || '日志',
            // 首次加载不高亮；此后只把「本次新出现」的条目标出来
            isNew: !first && !seen.has(key)
          }
        })
        self._seen = new Set(all.map((r: any) => r.key))
        this.setData({
          all,
          logs: this.applyFilter(all, this.data.filter),
          loading: false,
          loadError: '',
          lastRefreshText: clockText(new Date()),
          newCount: first ? 0 : all.filter((r: any) => r.isNew).length
        })
      } else {
        // 失败不弹模态框：日志页会自动重试，弹窗只会反复打断用户
        this.setData({ loading: false, loadError: (res && res.message) || '后端无响应' })
      }
    } catch (e: any) {
      this.setData({ loading: false, loadError: String((e && e.message) || e) })
    } finally {
      self._refreshing = false
    }
  },

  applyFilter(all: any[], level: string) {
    if (!level || level === 'all') return all
    const want = level.toUpperCase()
    return all.filter((r: any) => r.level === want || (want === 'ERROR' && r.level === 'ERR'))
  },

  onFilter(e: any) {
    const key = e.currentTarget.dataset.key
    this.setData({ filter: key, logs: this.applyFilter(this.data.all, key) })
  },

  async loadErrors() {
    const res: any = await call('log/errors', { hours: Number(this.data.errorHours) || 24, limit: 50 })
    if (res && res.ok) {
      const d = res.data || {}
      this.setData({ errorCount: d.count || 0 })
      wx.showModal({
        title: '近 ' + (d.windowHours || 24) + ' 小时错误',
        content: (d.errors || []).slice(0, 5).map((x: any) => x.message).join('\n') || '窗口内无错误记录',
        showCancel: false
      })
    }
  },

  onErrorHours(e: any) { this.setData({ errorHours: e.target.value }) },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-logs">
        <h2>运行日志</h2>
        <div className="hint">{d.botLabel || '当前账号的运行日志'} · 只展示本账号所属机器人的记录（按 botAppId 隔离）</div>

        <div className="card">
          <div className="btn-row wrap">
            {d.levels.map((l: any) => (
              <button key={l.key} className={'badge ' + (d.filter === l.key ? 'ok' : '')} data-key={l.key} onClick={ctx.onFilter}>{l.label}</button>
            ))}
            <button className="btn ghost" onClick={ctx.refresh}>{d.loading ? '刷新中…' : '立即刷新'}</button>
            <button className="btn ghost" onClick={ctx.toggleAuto}>{d.autoRefresh ? '暂停自动刷新' : '恢复自动刷新'}</button>
          </div>
          <div className="btn-row">
            <input className="input" value={d.errorHours} onChange={ctx.onErrorHours} placeholder="窗口小时数" style={{ maxWidth: 120 }} />
            <button className="btn ghost" onClick={ctx.loadErrors}>查看错误汇总</button>
            {d.errorCount > 0 && <span className="badge bad">错误 {d.errorCount} 条</span>}
          </div>
          <div className="logs-status">
            <span className={'logs-dot ' + (d.autoRefresh ? 'live' : 'paused')} />
            <span>{d.autoRefresh ? '自动刷新中 · 每 10 秒' : '自动刷新已暂停'}</span>
            <span className="meta">最后更新 {d.lastRefreshText || '—'}</span>
            {d.newCount > 0 && <span className="badge ok">新增 {d.newCount} 条</span>}
          </div>
          {d.loadError && <div className="logs-error">加载失败：{d.loadError}（会自动重试）</div>}
          <div className="meta">刷新只在本页打开期间生效，切到其他页面即停止；日志来自网关消息、回调事件、AI 调用与控制台操作。</div>
        </div>

        {d.logs.length === 0 && <div className="card empty">{d.loading ? '加载中…' : (d.loadError ? '日志加载失败' : '暂无日志记录')}</div>}

        {d.logs.map((r: any, i: number) => (
          <div key={r.key || i} className={'list-item' + (r.isNew ? ' is-new' : '')}>
            <div className="btn-row">
              <span className={'badge ' + (r.level === 'ERROR' || r.level === 'ERR' ? 'bad' : (r.level === 'WARN' ? 'warn' : ''))}>{r.level}</span>
              <span className="meta">{r.timeText}</span>
              {r.action && <span className="badge">{r.action}</span>}
              {r.sourceLabel && <span className="badge src">{r.sourceLabel}</span>}
            </div>
            <div className="meta logs-msg">{r.message}</div>
          </div>
        ))}
      </div>
    )
  }
})
