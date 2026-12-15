import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, fmtTime, MsgBar, Empty } from './shared'

// 群公告（对齐小程序 pages/admin/announcement）：列表 + 新建（可定时）+ 发布 + 模板 + 到点扫描。
// 🚨 「发布」在桌面端**只标记已发布并回传正文**，不会自动推到群 —— 这是刻意的：
//    群发要走「定时任务 / 群管理-发消息」，避免点一下就把公告轰到所有群。
//    页面上必须把这点写清楚，否则用户会以为点完就发出去了。
export const AdminAnnouncementPage = Page({
  name: 'admin-announcement',
  data: {
    loading: true,
    groups: [] as any[],
    groupId: '',
    status: 'all',
    list: [] as any[],
    templates: [] as any[],
    showForm: false,
    form: { title: '', content: '', scheduleAt: '' },
    publishText: '',
    msg: '',
    msgType: 'info',
  },

  onLoad() { this.loadGroups() },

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
  onStatus(e: any) { this.setData({ status: e.target.value }, () => this.reload()) },

  async reload() {
    if (!this.data.groupId) { this.setData({ loading: false }); return }
    this.setData({ loading: true })
    const [l, t] = await Promise.all([
      call('announcement/list', { groupId: this.data.groupId, status: this.data.status }),
      call('announcement/templates', { groupId: this.data.groupId }),
    ])
    const patch: any = { loading: false }
    if (l.ok) patch.list = l.data || []
    else this.say('加载公告失败：' + (l.message || ''), 'error')
    if (t.ok) patch.templates = t.data || []
    this.setData(patch)
  },

  openCreate() {
    this.setData({ showForm: true, form: { title: '', content: '', scheduleAt: '' } })
  },
  closeForm() { this.setData({ showForm: false }) },
  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: Object.assign({}, this.data.form, { [k]: e.target.value }) })
  },
  useTpl(e: any) {
    const id = e.currentTarget.dataset.id
    const t = (this.data.templates || []).filter((x: any) => (x.id || x._id) === id)[0]
    if (!t) return
    this.setData({ showForm: true, form: { title: t.title, content: t.content, scheduleAt: '' } })
  },

  async save() {
    const f = this.data.form
    if (!String(f.title).trim()) { this.say('标题不能为空', 'error'); return }
    if (!String(f.content).trim()) { this.say('正文不能为空', 'error'); return }
    let scheduleTime: number | null = null
    if (String(f.scheduleAt).trim()) {
      const m = String(f.scheduleAt).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/)
      if (!m) { this.say('定时时间格式应为 YYYY-MM-DD HH:mm', 'error'); return }
      scheduleTime = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - 8 * 3600 * 1000
    }
    const r: any = await callAuto('announcement/create', {
      groupId: this.data.groupId, title: f.title, content: f.content, scheduleTime: scheduleTime,
    })
    if (!r.ok) { this.say('保存失败：' + (r.message || ''), 'error'); return }
    this.setData({ showForm: false })
    this.say(scheduleTime ? '已设为定时公告（到点由「检查定时公告」标记为已发布）' : '已创建并标记为已发布', 'ok')
    this.reload()
  },

  async publish(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('announcement/publish', { announcementId: id })
    if (!r.ok) { this.say('发布失败：' + (r.message || ''), 'error'); return }
    this.setData({ publishText: r.data.text || '' })
    this.say('已标记为已发布。正文已放到下方文本框，可复制到「群管理-发消息」或建一条定时任务推送。', 'ok')
    this.reload()
  },

  async saveTpl() {
    const f = this.data.form
    if (!String(f.title).trim()) { this.say('先把标题填上再存模板', 'error'); return }
    const r: any = await callAuto('announcement/saveTemplate', { groupId: this.data.groupId, title: f.title, content: f.content })
    if (!r.ok) { this.say('存模板失败：' + (r.message || ''), 'error'); return }
    this.say(r.data.overwritten ? '同名模板已覆盖' : '已存为模板', 'ok')
    this.reload()
  },

  async remove(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('announcement/delete', { announcementId: id })
    if (!r.ok) { this.say('删除失败：' + (r.message || ''), 'error'); return }
    this.say('已删除', 'ok')
    this.reload()
  },

  async checkScheduled() {
    const r: any = await callAuto('announcement/checkScheduled', {})
    if (!r.ok) { this.say('检查失败：' + (r.message || ''), 'error'); return }
    this.setData({ publishText: (r.data.list || []).map(function (x: any) { return x.text }).join('\n\n') })
    this.say(r.data.count ? ('有 ' + r.data.count + ' 条定时公告到点，正文已放到下方') : '没有到点的定时公告', 'ok')
    this.reload()
  },

  render(ctx: any) {
    const d = ctx.data
    const ST: any = { published: '已发布', scheduled: '待发布' }
    return (
      <div className="page-admin">
        <h2>群公告</h2>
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
          <div className="field">
            <span>状态</span>
            <select className="input" value={d.status} onChange={ctx.onStatus}>
              <option value="all">全部</option><option value="published">已发布</option><option value="scheduled">待发布</option>
            </select>
          </div>
          <div className="btn-row wrap">
            <button className="btn" disabled={!d.groupId} onClick={ctx.openCreate}>＋ 新建公告</button>
            <button className="btn ghost" disabled={!d.groupId} onClick={ctx.checkScheduled}>检查定时公告</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新</button>
          </div>
          <div className="hint">
            「发布」只标记状态并回传正文，**不会自动发到群**。要让机器人群发，请把正文复制到「群管理 → 发消息」，
            或在「定时内容推送」里建一条任务。
          </div>
        </div>

        <div className="card">
          <div className="card-title">公告列表（{d.list.length}）</div>
          {d.loading && <div className="meta">加载中…</div>}
          {!d.loading && d.list.length === 0 && <Empty text="这个群还没有公告。" />}
          {d.list.map(function (a: any) {
            return (
              <div key={a.id || a._id} className="sub-card">
                <div className="sub-name">
                  {a.title}
                  <span className={'badge ' + (a.status === 'published' ? 'ok' : 'warn')}>{ST[a.status] || a.status}</span>
                </div>
                <div className="sub-meta">
                  创建 {fmtTime(new Date(a.createdAt || 0).getTime())}
                  {a.scheduleTime ? (' · 定时 ' + fmtTime(a.scheduleTime)) : ''}
                  {a.publishCount ? (' · 已发布 ' + a.publishCount + ' 次') : ''}
                </div>
                <div className="meta">{a.summary}</div>
                <div className="btn-row wrap">
                  <button className="btn ghost" onClick={ctx.publish} data-id={a.id || a._id}>发布 / 取正文</button>
                  <button className="btn ghost" onClick={ctx.remove} data-id={a.id || a._id}>删除</button>
                </div>
              </div>
            )
          })}
        </div>

        <div className="card">
          <div className="card-title">模板（{d.templates.length}）</div>
          {d.templates.length === 0 && <Empty text="还没有模板。新建公告时点「存为模板」即可保存一份。" />}
          {d.templates.map(function (t: any) {
            return (
              <div key={t.id || t._id} className="list-item">
                {t.title}
                <button className="btn ghost" onClick={ctx.useTpl} data-id={t.id || t._id}>套用</button>
              </div>
            )
          })}
        </div>

        {d.publishText && (
          <div className="card">
            <div className="card-title">可直接发送的正文</div>
            <pre className="pre">{d.publishText}</pre>
          </div>
        )}

        {d.showForm && (
          <div className="card">
            <div className="card-title">新建公告</div>
            <div className="field"><span>标题</span><input className="input" data-field="title" value={d.form.title} onChange={ctx.onForm} placeholder="如：停水通知" /></div>
            <div className="field"><span>定时</span><input className="input" data-field="scheduleAt" value={d.form.scheduleAt} onChange={ctx.onForm} placeholder="留空=立即标记已发布；如 2026-11-05 08:00" /></div>
            <div className="field"><span>正文</span></div>
            <textarea className="input" data-field="content" value={d.form.content} onChange={ctx.onForm} rows={6} placeholder="公告正文（支持换行）"></textarea>
            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.save}>保存</button>
              <button className="btn ghost" onClick={ctx.saveTpl}>存为模板</button>
              <button className="btn ghost" onClick={ctx.closeForm}>取消</button>
            </div>
          </div>
        )}
      </div>
    )
  },
})
