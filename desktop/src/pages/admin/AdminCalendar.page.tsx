import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, fmtTime, fmtDay, MsgBar, Empty } from './shared'

// 群日历（对齐小程序 pages/admin/calendar）：月历网格 + 当日日程 + 创建/编辑 + 统计/历史。
// 关键点：
//  · 报名三态（参加 / 待定 / 请假），人数上限只在「参加」时校验；
//  · 循环日程由服务端展开（列表里带 isRepeat），前端不自己算重复；
//  · 日历格子的「已报名」只认 myStatus === 'going'（待定不算参加）。

const WEEK = ['日', '一', '二', '三', '四', '五', '六']
const TYPES: any = {
  game: { name: '游戏', icon: '🎮' }, meeting: { name: '会议', icon: '📋' },
  study: { name: '学习', icon: '📚' }, entertainment: { name: '娱乐', icon: '🎬' },
  sports: { name: '运动', icon: '⚽' }, other: { name: '其他', icon: '📌' },
}
const STATUS: any = { pending: '待开始', ongoing: '进行中', ended: '已结束', cancelled: '已取消' }

function emptyForm() {
  return {
    title: '', desc: '', type: 'other', location: '', link: '',
    startDate: '', startHM: '20:00', durMin: '60',
    repeatType: 'none', maxParticipants: '0', remindMinutes: '30',
  }
}

export const AdminCalendarPage = Page({
  name: 'admin-calendar',
  data: {
    loading: true,
    groups: [] as any[],
    groupId: '',
    curYear: 0,
    curMonth: 0,
    cells: [] as any[],
    events: [] as any[],
    selectedDate: '',
    dayEvents: [] as any[],
    showForm: false,
    editingId: '',
    form: emptyForm(),
    stats: null as any,
    history: [] as any[],
    tab: 'calendar',
    myUserId: 'me',
    msg: '',
    msgType: 'info',
  },

  onLoad() {
    const now = new Date(Date.now() + 8 * 3600 * 1000)
    this.setData({ curYear: now.getUTCFullYear(), curMonth: now.getUTCMonth() + 1 })
    this.loadGroups()
  },

  async loadGroups() {
    const gs = await loadGroups()
    const first = (gs[0] && (gs[0].groupId || gs[0].groupOpenid)) || ''
    this.setData({ groups: gs, groupId: this.data.groupId || first }, () => {
      if (this.data.groupId) this.reload()
      else this.setData({ loading: false })
    })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },

  onGroup(e: any) { this.setData({ groupId: e.target.value }, () => this.reload()) },

  async reload() {
    const gid = this.data.groupId
    if (!gid) { this.setData({ loading: false }); return }
    this.setData({ loading: true })
    const r: any = await call('calendar/list', { groupId: gid, actionUserId: this.data.myUserId })
    if (!r.ok) {
      this.setData({ loading: false })
      this.say('加载日程失败：' + (r.message || ''), 'error')
      return
    }
    const list = r.data || []
    this.setData({ events: list, loading: false })
    this.buildCalendar(list)
    // 默认选中今天
    const today = fmtDay(Date.now())
    this.setData({ selectedDate: today }, () => this.pickDay(today))
  },

  // 月历格子：先排空位，再逐日标「有没有日程 / 是不是今天」
  buildCalendar(list: any[]) {
    const y = this.data.curYear
    const m = this.data.curMonth
    const pad = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const today = fmtDay(Date.now())
    const countByDay: any = {}
    for (const ev of (list || [])) {
      const k = fmtDay(ev.startTime)
      if (!k) continue
      countByDay[k] = (countByDay[k] || 0) + 1
    }
    const cells: any[] = []
    for (let i = 0; i < pad; i++) cells.push({ day: '', date: '', count: 0, isToday: false, empty: true })
    for (let d = 1; d <= daysInMonth; d++) {
      const key = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
      cells.push({ day: d, date: key, count: countByDay[key] || 0, isToday: key === today, empty: false })
    }
    this.setData({ cells: cells })
  },

  pickDay(date: string) {
    const list = (this.data.events || []).filter((ev: any) => fmtDay(ev.startTime) === date)
    let picked = date
    if (typeof date !== 'string') picked = String(date) // 事件传 dataset
    this.setData({ selectedDate: picked, dayEvents: list })
  },
  onCell(e: any) {
    const d = e.currentTarget.dataset.date
    if (!d) return
    this.setData({ selectedDate: d }, () => this.pickDay(d))
  },
  prevMonth() {
    let y = this.data.curYear
    let m = this.data.curMonth - 1
    if (m < 1) { m = 12; y -= 1 }
    this.setData({ curYear: y, curMonth: m }, () => this.buildCalendar(this.data.events))
  },
  nextMonth() {
    let y = this.data.curYear
    let m = this.data.curMonth + 1
    if (m > 12) { m = 1; y += 1 }
    this.setData({ curYear: y, curMonth: m }, () => this.buildCalendar(this.data.events))
  },

  onTab(e: any) {
    const t = String(e.currentTarget.dataset.key || 'calendar')
    this.setData({ tab: t })
    if (t === 'stats') this.loadStats()
    if (t === 'history') this.loadHistory()
  },

  async loadStats() {
    if (!this.data.groupId) return
    const r: any = await call('calendar/stats', { groupId: this.data.groupId, days: 30 })
    if (r.ok) this.setData({ stats: r.data })
    else this.say('统计失败：' + (r.message || ''), 'error')
  },
  async loadHistory() {
    if (!this.data.groupId) return
    const r: any = await call('calendar/history', { groupId: this.data.groupId, limit: 20 })
    if (r.ok) this.setData({ history: r.data || [] })
    else this.say('历史失败：' + (r.message || ''), 'error')
  },

  openCreate() {
    const f = emptyForm()
    f.startDate = this.data.selectedDate || fmtDay(Date.now())
    this.setData({ showForm: true, editingId: '', form: f })
  },
  openEdit(e: any) {
    const id = e.currentTarget.dataset.id
    const ev = (this.data.events || []).filter((x: any) => x.id === id || x._id === id)[0]
    if (!ev) return
    // 循环展开出来的副本带 _N 后缀，编辑要落回原始 id（否则会改到不存在的记录）
    const baseId = String(ev._id || ev.id).replace(/_\d+$/, '')
    const st = new Date(Number(ev.startTime) + 8 * 3600 * 1000)
    const p = function (n: number) { return String(n).padStart(2, '0') }
    this.setData({
      showForm: true, editingId: baseId,
      form: {
        title: ev.title || '', desc: ev.desc || '', type: ev.type || 'other',
        location: ev.location || '', link: ev.link || '',
        startDate: fmtDay(ev.startTime),
        startHM: p(st.getUTCHours()) + ':' + p(st.getUTCMinutes()),
        durMin: String(Math.max(1, Math.round((Number(ev.endTime) - Number(ev.startTime)) / 60000))),
        repeatType: ev.repeatType || 'none',
        maxParticipants: String(ev.maxParticipants || 0),
        remindMinutes: String(ev.remindMinutes || 30),
      },
    })
  },
  closeForm() { this.setData({ showForm: false }) },
  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: Object.assign({}, this.data.form, { [k]: e.target.value }) })
  },

  async save() {
    const f = this.data.form
    if (!this.data.groupId) { this.say('请先选择群', 'error'); return }
    if (!String(f.title).trim()) { this.say('标题不能为空', 'error'); return }
    const startMs = this._msOf(f.startDate, f.startHM)
    if (!startMs) { this.say('开始时间格式不对（需要 YYYY-MM-DD + HH:mm）', 'error'); return }
    const up: any = {
      title: String(f.title).trim(), desc: f.desc, type: f.type, location: f.location, link: f.link,
      startTime: startMs, endTime: startMs + Math.max(1, Number(f.durMin) || 60) * 60000,
      repeatType: f.repeatType, maxParticipants: Number(f.maxParticipants) || 0,
      remindMinutes: Number(f.remindMinutes) || 30,
    }
    const r: any = this.data.editingId
      ? await callAuto('calendar/update', { eventId: this.data.editingId, userId: this.data.myUserId, updates: up })
      : await callAuto('calendar/create', Object.assign({ groupId: this.data.groupId, creatorId: this.data.myUserId, creatorName: '我' }, up))
    if (!r.ok) { this.say('保存失败：' + (r.message || ''), 'error'); return }
    this.setData({ showForm: false })
    this.say(this.data.editingId ? '已保存' : '已创建', 'ok')
    this.reload()
  },

  _msOf(dateStr: string, hm: string): number {
    const dm = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
    const tm = String(hm || '').match(/^(\d{1,2}):(\d{2})$/)
    if (!dm || !tm) return 0
    return Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2])) - 8 * 3600 * 1000
  },

  async join(e: any) {
    const id = e.currentTarget.dataset.id
    const status = e.currentTarget.dataset.status || 'going'
    const r: any = await callAuto('calendar/toggleParticipate', { eventId: String(id).replace(/_\d+$/, ''), userId: this.data.myUserId, nickname: '我', status: status })
    if (!r.ok) { this.say('操作失败：' + (r.message || ''), 'error'); return }
    this.say(status === 'going' ? '已报名' : (status === 'maybe' ? '已设为待定' : '已请假'), 'ok')
    this.reload()
  },

  async remove(e: any) {
    const id = String(e.currentTarget.dataset.id || '').replace(/_\d+$/, '')
    if (!id) return
    const r: any = await callAuto('calendar/delete', { eventId: id })
    if (!r.ok) { this.say('删除失败：' + (r.message || ''), 'error'); return }
    this.say('已删除', 'ok')
    this.reload()
  },

  render(ctx: any) {
    const d = ctx.data
    const evs = d.dayEvents || []
    return (
      <div className="page-admin">
        <h2>群日历</h2>
        <AdminNav />
        <MsgBar msg={d.msg} type={d.msgType} />

        <div className="card">
          <div className="field">
            <span>群</span>
            <select className="input" value={d.groupId} onChange={ctx.onGroup}>
              <option value="">请选择群</option>
              {d.groups.map(function (g: any) {
                return <option key={g.groupId || g.groupOpenid} value={g.groupId || g.groupOpenid}>{g.name}</option>
              })}
            </select>
          </div>
          {d.groups.length === 0 && (
            <div className="hint">还没有同步到任何群：先到「群管理」页同步一次，群日历才有归属。</div>
          )}
          <div className="btn-row wrap">
            <button className="btn" disabled={!d.groupId} onClick={ctx.openCreate}>＋ 新建日程</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新</button>
            <button className="btn ghost" onClick={ctx.onTab} data-key="calendar">月历</button>
            <button className="btn ghost" onClick={ctx.onTab} data-key="stats">统计</button>
            <button className="btn ghost" onClick={ctx.onTab} data-key="history">历史</button>
          </div>
        </div>

        {d.tab === 'calendar' && (
          <div className="card">
            <div className="btn-row">
              <button className="btn ghost" onClick={ctx.prevMonth}>‹ 上月</button>
              <div className="card-title" style={{ flex: 1, textAlign: 'center' }}>{d.curYear} 年 {d.curMonth} 月</div>
              <button className="btn ghost" onClick={ctx.nextMonth}>下月 ›</button>
            </div>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(7, 1fr)' }}>
              {WEEK.map(function (w) { return <div key={w} className="meta" style={{ textAlign: 'center' }}>{w}</div> })}
              {(d.cells || []).map(function (c: any, i: number) {
                if (c.empty) return <div key={'e' + i} />
                const on = c.date === d.selectedDate
                return (
                  <div key={c.date} onClick={ctx.onCell} data-date={c.date}
                    className={'card' + (on ? ' ok' : '')}
                    style={{ cursor: 'pointer', textAlign: 'center', padding: '6px 2px', minHeight: 46 }}>
                    <div className="card-big" style={{ fontSize: 15 }}>{c.day}</div>
                    {c.count > 0 && <div className="card-sub">{c.count} 个日程</div>}
                    {c.isToday && <div className="badge warn">今天</div>}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {d.tab === 'calendar' && (
          <div className="card">
            <div className="card-title">{d.selectedDate || '选一天'} 的日程（{evs.length}）</div>
            {evs.length === 0 && <Empty text="这一天还没有日程。点上方「＋ 新建日程」创建。" />}
            {evs.map(function (ev: any) {
              const ti = TYPES[ev.type] || TYPES.other
              return (
                <div key={ev._id || ev.id} className="sub-card">
                  <div className="sub-name">
                    {ti.icon} {ev.title}
                    {ev.isRepeat && <span className="badge">循环</span>}
                    <span className={'badge ' + (ev.status === 'pending' ? 'warn' : 'ok')}>{ev.statusLabel || STATUS[ev.status]}</span>
                  </div>
                  <div className="sub-meta">
                    时间：{fmtTime(ev.startTime)} ~ {fmtTime(ev.endTime)}
                    {ev.location ? (' · 地点：' + ev.location) : ''}
                    {ev.repeatLabel && ev.repeatLabel !== '不重复' ? (' · ' + ev.repeatLabel) : ''}
                  </div>
                  <div className="sub-meta">
                    参加 {ev.goingCount} · 待定 {ev.maybeCount} · 请假 {ev.notGoingCount}
                    {ev.maxParticipants > 0 ? ('（上限 ' + ev.maxParticipants + '）') : ''}
                    {ev.myStatus ? (' · 我的状态：' + ({ going: '参加', maybe: '待定', not_going: '请假' }[ev.myStatus] || ev.myStatus)) : ''}
                  </div>
                  {ev.desc && <div className="meta">{ev.desc}</div>}
                  <div className="btn-row wrap">
                    <button className="btn ghost" onClick={ctx.join} data-id={ev._id || ev.id} data-status="going">参加</button>
                    <button className="btn ghost" onClick={ctx.join} data-id={ev._id || ev.id} data-status="maybe">待定</button>
                    <button className="btn ghost" onClick={ctx.join} data-id={ev._id || ev.id} data-status="not_going">请假</button>
                    <button className="btn ghost" onClick={ctx.openEdit} data-id={ev._id || ev.id}>编辑</button>
                    <button className="btn ghost" onClick={ctx.remove} data-id={ev._id || ev.id}>删除</button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {d.tab === 'stats' && (
          <div className="card">
            <div className="card-title">近 30 天统计</div>
            {!d.stats && <div className="meta">加载中…</div>}
            {d.stats && (
              <div>
                <div className="cards">
                  <div className="card"><div className="card-big">{d.stats.totalEvents}</div><div className="card-title">活动总数</div></div>
                  <div className="card"><div className="card-big">{d.stats.attendanceRate}%</div><div className="card-title">出勤率</div></div>
                  <div className="card"><div className="card-big">{d.stats.upcomingEvents}</div><div className="card-title">待开始</div></div>
                </div>
                <div className="meta">类型分布</div>
                {(d.stats.typeStats || []).length === 0 && <Empty text="这段时间还没有活动记录。" />}
                {(d.stats.typeStats || []).map(function (t: any) {
                  return <div key={t.type} className="list-item">{t.icon} {t.name}：{t.count} 个</div>
                })}
                <div className="meta">出勤排行</div>
                {(d.stats.topAttendees || []).length === 0 && <Empty text="还没有人报名过活动。" />}
                {(d.stats.topAttendees || []).map(function (a: any, i: number) {
                  return <div key={a.userId} className="list-item">#{i + 1} {a.nickname}：{a.count} 次</div>
                })}
              </div>
            )}
          </div>
        )}

        {d.tab === 'history' && (
          <div className="card">
            <div className="card-title">已结束的活动</div>
            {(d.history || []).length === 0 && <Empty text="还没有已结束的日程（需要先把状态置为 ended，目前页面不提供该操作）。" />}
            {(d.history || []).map(function (h: any) {
              return (
                <div key={h._id} className="list-item">
                  {(h.typeInfo && h.typeInfo.icon) || '📌'} {h.title} · 结束于 {h.endTimeStr} · 参加 {h.goingCount} 人
                </div>
              )
            })}
          </div>
        )}

        {d.showForm && (
          <div className="card">
            <div className="card-title">{d.editingId ? '编辑日程' : '新建日程'}</div>
            <div className="field"><span>标题</span><input className="input" data-field="title" value={d.form.title} onChange={ctx.onForm} placeholder="例如：周会" /></div>
            <div className="field"><span>类型</span>
              <select className="input" data-field="type" value={d.form.type} onChange={ctx.onForm}>
                {Object.keys(TYPES).map(function (k) { return <option key={k} value={k}>{TYPES[k].icon} {TYPES[k].name}</option> })}
              </select>
            </div>
            <div className="field"><span>开始</span>
              <input className="input" data-field="startDate" value={d.form.startDate} onChange={ctx.onForm} placeholder="2026-11-05" />
              <input className="input" data-field="startHM" value={d.form.startHM} onChange={ctx.onForm} placeholder="20:00" />
            </div>
            <div className="field"><span>时长(分)</span><input className="input" data-field="durMin" value={d.form.durMin} onChange={ctx.onForm} /></div>
            <div className="field"><span>地点</span><input className="input" data-field="location" value={d.form.location} onChange={ctx.onForm} placeholder="可留空" /></div>
            <div className="field"><span>人数上限</span><input className="input" data-field="maxParticipants" value={d.form.maxParticipants} onChange={ctx.onForm} placeholder="0 = 不限" /></div>
            <div className="field"><span>重复</span>
              <select className="input" data-field="repeatType" value={d.form.repeatType} onChange={ctx.onForm}>
                <option value="none">不重复</option><option value="daily">每日</option>
                <option value="weekly">每周</option><option value="monthly">每月</option>
              </select>
            </div>
            <div className="field"><span>说明</span><input className="input" data-field="desc" value={d.form.desc} onChange={ctx.onForm} placeholder="可留空" /></div>
            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.save}>保存</button>
              <button className="btn ghost" onClick={ctx.closeForm}>取消</button>
            </div>
          </div>
        )}
      </div>
    )
  },
})
