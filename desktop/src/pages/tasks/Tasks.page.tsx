import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'

// 定时任务（对齐小程序 pages/tasks/tasks.js）：
// 多群 / 私聊 / 子频道目标、周重复、重试次数、启停、立即执行、执行日志、统计。
// 与小程序一致的两条硬约束：
//   ① 编辑内容只改 source/content，不能顺手覆盖目标群（避免「改文案把群弄丢」）；
//   ② 手动执行必须如实回报「是否真的发出去了」——QQ 凭据缺失时是 ran:false，不是成功。
const WEEK = [
  { n: 1, label: '一' }, { n: 2, label: '二' }, { n: 3, label: '三' }, { n: 4, label: '四' },
  { n: 5, label: '五' }, { n: 6, label: '六' }, { n: 7, label: '日' }
]
const LOG_RANGES = [
  { key: 'all', label: '全部', days: 0 },
  { key: '1d', label: '近 1 天', days: 1 },
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 }
]

function emptyForm() {
  return {
    name: '', hour: '08', minute: '00', weekdays: [] as number[],
    content: '', targetGroups: [] as string[], targetC2C: [] as string[],
    retryCount: 0, enabled: true
  }
}

export const TasksPage = Page({
  name: 'tasks',
  data: {
    tasks: [] as any[],
    stats: { total: 0, active: 0, paused: 0, successRate: 0, runs: 0 },
    groups: [] as any[],
    c2c: [] as any[],
    form: emptyForm(),
    editingId: '',
    showEditor: false,
    loading: false,
    // 日志
    showLogs: false,
    logTaskId: '',
    logs: [] as any[],
    logStats: null as any,
    logRange: 'all',
    logHasMore: false,
    logSkip: 0,
    msg: '',
    msgType: 'info'
  },

  onLoad() {
    this.reload()
    this.loadTargets()
  },

  async reload() {
    this.setData({ loading: true })
    const [listRes, statsRes] = await Promise.all([call('task/list', {}), call('task/stats', {})])
    const patch: any = { loading: false }
    if (listRes && listRes.ok) patch.tasks = listRes.data || []
    if (statsRes && statsRes.ok) patch.stats = statsRes.data || this.data.stats
    this.setData(patch)
    if (listRes && !listRes.ok) this.say('任务加载失败：' + (listRes.message || ''), 'error')
  },

  async loadTargets() {
    const [g, c] = await Promise.all([call('group/list', {}), call('task/c2c_targets', {})])
    const patch: any = {}
    if (g && g.ok) patch.groups = g.data || []
    if (c && c.ok) patch.c2c = c.data || []
    this.setData(patch)
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  // ── 编辑区 ──
  openCreate() {
    this.setData({ showEditor: true, editingId: '', form: emptyForm() })
  },
  openEdit(e: any) {
    const id = e.currentTarget.dataset.id
    const t = this.data.tasks.find((x: any) => x.id === id)
    if (!t) return
    this.setData({
      showEditor: true, editingId: id,
      form: {
        name: t.name, hour: String(t.hour).padStart(2, '0'), minute: String(t.minute).padStart(2, '0'),
        weekdays: t.weekdays || [], content: t.content || (t.source && t.source.content) || '',
        targetGroups: t.targetGroups || [], targetC2C: t.targetC2C || [],
        retryCount: t.retryCount || 0, enabled: t.enabled !== false
      }
    })
  },
  closeEditor() { this.setData({ showEditor: false }) },

  onForm(e: any) {
    const k = e.target.dataset.field
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    const form = { ...this.data.form, [k]: v }
    this.setData({ form })
  },
  toggleWeek(e: any) {
    const n = Number(e.currentTarget.dataset.n)
    const cur = this.data.form.weekdays || []
    const next = cur.indexOf(n) >= 0 ? cur.filter((x: number) => x !== n) : cur.concat([n])
    this.setData({ form: { ...this.data.form, weekdays: next } })
  },
  toggleTargetGroup(e: any) {
    const id = e.currentTarget.dataset.id
    const cur = this.data.form.targetGroups || []
    const next = cur.indexOf(id) >= 0 ? cur.filter((x: string) => x !== id) : cur.concat([id])
    this.setData({ form: { ...this.data.form, targetGroups: next } })
  },
  toggleTargetC2C(e: any) {
    const id = e.currentTarget.dataset.id
    const cur = this.data.form.targetC2C || []
    const next = cur.indexOf(id) >= 0 ? cur.filter((x: string) => x !== id) : cur.concat([id])
    this.setData({ form: { ...this.data.form, targetC2C: next } })
  },

  async save() {
    const f = this.data.form
    if (!String(f.name).trim()) { this.say('任务名称不能为空', 'error'); return }
    if (!String(f.content).trim()) { this.say('文本内容不能为空', 'error'); return }
    // 时刻必须在前端先校验：旧版 Number('') / Number('全角') = NaN，
    // 后端 clampInt 会静默兜成 08:00，用户以为设的是别的时间。
    const hh = String(f.hour).trim(), mm = String(f.minute).trim()
    if (!/^\d{1,2}$/.test(hh) || Number(hh) > 23) { this.say('执行时间的「时」必须是 0~23 的整数', 'error'); return }
    if (!/^\d{1,2}$/.test(mm) || Number(mm) > 59) { this.say('执行时间的「分」必须是 0~59 的整数', 'error'); return }
    if (!(f.targetGroups as string[]).length && !(f.targetC2C as string[]).length) {
      this.say('请至少选择一个目标（群或私聊用户）', 'error'); return
    }
    const payload: any = {
      name: String(f.name).trim(),
      hour: Number(hh), minute: Number(mm),
      weekdays: f.weekdays, content: String(f.content),
      source: { type: 'text', content: String(f.content) },
      targetGroups: f.targetGroups, targetC2C: f.targetC2C,
      retryCount: Number(f.retryCount) || 0, enabled: f.enabled !== false
    }
    if (this.data.editingId) payload.id = this.data.editingId
    const res: any = await callAuto(this.data.editingId ? 'task/update' : 'task/create', payload, '保存中...')
    if (res && res.ok) {
      this.setData({ showEditor: false })
      this.say(res.message || '已保存', 'success')
      this.reload()
    } else this.say('保存失败：' + ((res && res.message) || '未知错误'), 'error')
  },

  async toggle(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await callAuto('task/toggle', { id }, '切换中...')
    if (res && res.ok) this.reload()
    else this.say('切换失败：' + ((res && res.message) || ''), 'error')
  },

  async remove(e: any) {
    const id = e.currentTarget.dataset.id
    const ok = await wx.showModal({ title: '删除任务', content: '删除后不可恢复，执行日志会保留。确定删除？' })
    if (!ok || !ok.confirm) return
    const res: any = await callAuto('task/delete', { id }, '删除中...')
    if (res && res.ok) { this.say(res.message || '已删除', 'success'); this.reload() }
    else this.say('删除失败：' + ((res && res.message) || ''), 'error')
  },

  async run(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await callAuto('task/run', { id }, '执行中...')
    if (res && res.ok) {
      const d = res.data || {}
      this.say((res.message || '') + '（耗时 ' + (d.durationMs || 0) + 'ms）', d.ran ? 'success' : 'warn')
      this.reload()
      if (this.data.showLogs) this.loadLogs(true)
    } else this.say('执行失败：' + ((res && res.message) || ''), 'error')
  },

  // ── 执行日志 ──
  async openLogs(e: any) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || ''
    this.setData({ showLogs: true, logTaskId: id, logs: [], logSkip: 0, logHasMore: false })
    await this.loadLogs(true)
    const ls: any = await call('task/logStats', {})
    if (ls && ls.ok) this.setData({ logStats: ls.data })
  },
  closeLogs() { this.setData({ showLogs: false }) },

  async loadLogs(reset: boolean) {
    const range = LOG_RANGES.find(r => r.key === this.data.logRange) || LOG_RANGES[0]
    const startTime = range.days ? Date.now() - range.days * 86400000 : 0
    const skip = reset ? 0 : this.data.logSkip
    const res: any = await call('task/logs', { limit: 30, skip, startTime })
    if (!res || !res.ok) { this.say('日志加载失败：' + ((res && res.message) || ''), 'error'); return }
    const d = res.data || {}
    const page = d.list || []
    const flat = reset ? page : this.data.logs.concat(page)
    this.setData({
      logs: flat, logHasMore: !!d.hasMore, logSkip: skip + page.length,
      logStats: Object.assign({}, this.data.logStats, d.stats || {})
    })
  },
  onRange(e: any) { this.setData({ logRange: e.currentTarget.dataset.key }, () => this.loadLogs(true)) },
  loadMore() { if (this.data.logHasMore) this.loadLogs(false) },

  async clearLogs() {
    const ok = await wx.showModal({ title: '清空执行日志', content: '将删除本账号全部任务执行日志，不可恢复。' })
    if (!ok || !ok.confirm) return
    const res: any = await callAuto('task/logClear', { all: true }, '清理中...')
    if (res && res.ok) { this.say(res.message || '已清空', 'success'); this.loadLogs(true) }
  },

  groupName(id: string) {
    const g = this.data.groups.find((x: any) => (x.id === id || x.groupOpenid === id || x.groupId === id))
    return g ? g.name : ('未知群(' + String(id).slice(-6) + ')')
  },
  c2cName(id: string) {
    const u = this.data.c2c.find((x: any) => x.id === id)
    return u ? u.name : ('QQ用户·' + String(id).slice(-4).toUpperCase())
  },

  render(ctx: any) {
    const d = ctx.data
    const s = d.stats || {}
    const f = d.form
    return (
      <div className="page-tasks">
        <h2>定时任务</h2>
        <div className="hint">共 {s.total || 0} 个 · 启用 {s.active || 0} · 暂停 {s.paused || 0} · 成功率 {s.successRate || 0}%（累计执行 {s.runs || 0} 次）</div>

        {d.msg && (
          <div className="card">
            <div className="btn-row">
              <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
              <button className="link" onClick={ctx.clearMsg}>关闭</button>
            </div>
          </div>
        )}

        <div className="card">
          <div className="btn-row">
            <button className="btn" onClick={ctx.openCreate}>新建任务</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新</button>
            <button className="btn ghost" onClick={ctx.openLogs}>执行日志</button>
          </div>
        </div>

        {d.showEditor && (
          <div className="card">
            <b>{d.editingId ? '编辑任务' : '新建任务'}</b>
            <div className="grid">
              <div className="field"><label>任务名称</label>
                <input className="input" data-field="name" value={f.name} onChange={ctx.onForm} placeholder="如：每日养护日报" />
              </div>
              <div className="field"><label>执行时间（时:分）</label>
                <div className="btn-row">
                  <input className="input" data-field="hour" value={f.hour} onChange={ctx.onForm} placeholder="08" />
                  <input className="input" data-field="minute" value={f.minute} onChange={ctx.onForm} placeholder="00" />
                </div>
              </div>
              <div className="field"><label>重试次数</label>
                <input className="input" data-field="retryCount" value={String(f.retryCount)} onChange={ctx.onForm} />
              </div>
            </div>

            <div className="field">
              <label>重复（不选=每天）</label>
              <div className="btn-row wrap">
                {WEEK.map(w => (
                  <button key={w.n} className={'badge ' + ((f.weekdays || []).indexOf(w.n) >= 0 ? '' : 'bad')}
                    data-n={w.n} onClick={ctx.toggleWeek}>周{w.label}</button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>目标群（{((f.targetGroups || []) as string[]).length} 已选）</label>
              <div className="btn-row wrap">
                {d.groups.length === 0 && <span className="meta">暂无可用群</span>}
                {d.groups.map((g: any) => (
                  <button key={g.id} className={'badge ' + ((f.targetGroups || []).indexOf(g.id) >= 0 ? '' : 'bad')}
                    data-id={g.id} onClick={ctx.toggleTargetGroup}>{g.name}</button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>私聊目标（{((f.targetC2C || []) as string[]).length} 已选）</label>
              <div className="btn-row wrap">
                {d.c2c.length === 0 && <span className="meta">暂无单聊历史，无法选择私聊目标</span>}
                {d.c2c.map((u: any) => (
                  <button key={u.id} className={'badge ' + ((f.targetC2C || []).indexOf(u.id) >= 0 ? '' : 'bad')}
                    data-id={u.id} onClick={ctx.toggleTargetC2C}>{u.name}</button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>文本内容</label>
              <textarea data-field="content" value={f.content} onChange={ctx.onForm} placeholder="到点发送的正文" />
            </div>

            <label className="check">
              <input type="checkbox" data-field="enabled" checked={f.enabled} onChange={ctx.onForm} /> 启用
            </label>

            <div className="btn-row">
              <button className="btn" onClick={ctx.save}>保存</button>
              <button className="link" onClick={ctx.closeEditor}>取消</button>
            </div>
          </div>
        )}

        {d.showLogs && (
          <div className="card">
            <div className="btn-row">
              <b>执行日志</b>
              <button className="link" onClick={ctx.closeLogs}>关闭</button>
              <button className="link danger" onClick={ctx.clearLogs}>清空</button>
            </div>
            <div className="meta">
              统计：执行 {((d.logStats || {}) as any).runs || 0} 次 / 成功 {((d.logStats || {}) as any).success || 0} / 失败 {((d.logStats || {}) as any).fail || 0} · 平均 {((d.logStats || {}) as any).avgDuration || 0}ms
            </div>
            <div className="btn-row wrap">
              {LOG_RANGES.map(r => (
                <button key={r.key} className={'badge ' + (d.logRange === r.key ? '' : 'bad')} data-key={r.key} onClick={ctx.onRange}>{r.label}</button>
              ))}
            </div>
            {d.logs.length === 0 && <div className="empty">该时间范围内暂无执行记录</div>}
            {d.logs.map((l: any) => (
              <div key={l.id} className="list-item">
                <div className="btn-row">
                  <b>{l.taskName || l.taskId}</b>
                  <span className="badge">{l.trigger === 'manual' ? '手动触发' : '定时触发'}</span>
                  <span className={'badge ' + (l.failCount ? 'bad' : '')}>成功 {l.successCount} / 失败 {l.failCount}</span>
                  <span className="meta">{new Date(l._createTime).toLocaleString('zh-CN')} · {l.durationMs}ms</span>
                </div>
                {(l.results || []).map((r: any, i: number) => (
                  <div key={i} className="meta">
                    {r.type === 'group' ? '群 ' : (r.type === 'c2c' ? '私聊 ' : '频道 ')}
                    {r.type === 'group' ? ctx.groupName(r.id) : (r.type === 'c2c' ? ctx.c2cName(r.id) : r.id)}
                    {' · '}{r.ok ? '已发送' : '未发送'}{r.reason ? '（' + r.reason + '）' : ''}
                  </div>
                ))}
              </div>
            ))}
            {d.logHasMore && <button className="btn ghost" onClick={ctx.loadMore}>加载更多</button>}
          </div>
        )}

        {d.tasks.length === 0 && !d.loading && <div className="card empty">还没有定时任务，点「新建任务」创建第一个</div>}

        {d.tasks.map((t: any) => (
          <div key={t.id} className="card">
            <div className="btn-row">
              <b>{t.timeText} · {t.name}</b>
              <span className="badge">{t.repeatText}</span>
              <span className={'badge ' + (t.enabled ? '' : 'bad')}>{t.enabled ? '启用' : '暂停'}</span>
              <span className="badge">{t.sourceText}</span>
            </div>
            <div className="meta">目标：{t.targetGroups.map((g: string) => ctx.groupName(g)).concat(t.targetC2C.map((c: string) => '👤' + ctx.c2cName(c))).join('、') || '无'}</div>
            <div className="meta">内容：{t.summary || '（空）'}</div>
            <div className="meta">累计执行 {t.runCount} 次 · 成功 {t.successCount} · 失败 {t.failCount}{t.lastRunAt ? ' · 上次 ' + new Date(t.lastRunAt).toLocaleString('zh-CN') : ''}</div>
            <div className="sub-actions">
              <button className="link" data-id={t.id} onClick={ctx.run}>立即执行</button>
              <button className="link" data-id={t.id} onClick={ctx.toggle}>{t.enabled ? '暂停' : '启用'}</button>
              <button className="link" data-id={t.id} onClick={ctx.openEdit}>编辑</button>
              <button className="link" data-id={t.id} onClick={ctx.openLogs}>日志</button>
              <button className="link danger" data-id={t.id} onClick={ctx.remove}>删除</button>
            </div>
          </div>
        ))}
      </div>
    )
  }
})
