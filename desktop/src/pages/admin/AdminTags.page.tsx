import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, MsgBar, Empty } from './shared'
import { iconNode } from '@/components/Icon'

// 成员标签（对齐小程序 pages/admin/tags）：标签 CRUD + 一键预设 + 打标/取消 + 成员搜索 + 统计。
// 关键点：
//  · 标签改名会同步关系表（服务端做的），页面保存后必须重新拉列表，不能只用本地拼；
//  · 「打标」需要 tagName（不是 tagId），因为关系表存的是名字 —— 这是云端既有契约，别改。
//  · 统计里的 userCount 由服务端按关系表重算，页面不自己累加。

const CATS: any = {
  role: { name: '角色', icon: '👑' }, interest: { name: '兴趣', icon: '🎯' },
  activity: { name: '活跃度', icon: '📊' }, custom: { name: '自定义', icon: '🏷️' },
}

export const AdminTagsPage = Page({
  name: 'admin-tags',
  data: {
    loading: true,
    groups: [] as any[],
    groupId: '',
    tags: [] as any[],
    stats: null as any,
    tab: 'tags',
    showCreate: false,
    form: { name: '', category: 'custom', color: '#e17055', icon: '🏷️', description: '' },
    editingId: '',
    // 打标
    tagName: '',
    userInput: '',
    nickInput: '',
    members: [] as any[],
    searchKw: '',
    searchTags: '',
    exportText: '',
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

  async reload() {
    if (!this.data.groupId) { this.setData({ loading: false }); return }
    this.setData({ loading: true })
    const r: any = await call('tags/list', { groupId: this.data.groupId })
    if (!r.ok) { this.setData({ loading: false }); this.say('加载标签失败：' + (r.message || ''), 'error'); return }
    const tags = r.data || []
    const firstTag = (tags[0] && tags[0].name) || ''
    this.setData({
      tags: tags, loading: false,
      tagName: tags.some((t: any) => t.name === this.data.tagName) ? this.data.tagName : firstTag,
    })
    if (this.data.tab === 'stats') this.loadStats()
  },

  onTab(e: any) {
    const t = String(e.currentTarget.dataset.key || 'tags')
    this.setData({ tab: t })
    if (t === 'stats') this.loadStats()
    if (t === 'members') this.search()
  },

  async loadStats() {
    if (!this.data.groupId) return
    const r: any = await call('tags/stats', { groupId: this.data.groupId })
    if (r.ok) this.setData({ stats: r.data })
  },

  openCreate() {
    this.setData({ showCreate: true, editingId: '', form: { name: '', category: 'custom', color: '#e17055', icon: '🏷️', description: '' } })
  },
  openEdit(e: any) {
    const name = e.currentTarget.dataset.name
    const t = (this.data.tags || []).filter((x: any) => x.name === name)[0]
    if (!t) return
    this.setData({
      showCreate: true, editingId: t.id || t._id,
      form: { name: t.name, category: t.category || 'custom', color: t.color || '#e17055', icon: t.icon || '🏷️', description: t.description || '' },
    })
  },
  closeCreate() { this.setData({ showCreate: false }) },
  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: Object.assign({}, this.data.form, { [k]: e.target.value }) })
  },

  async save() {
    const f = this.data.form
    if (!String(f.name).trim()) { this.say('标签名不能为空', 'error'); return }
    const r: any = this.data.editingId
      ? await callAuto('tags/update', { tagId: this.data.editingId, updates: { name: f.name, category: f.category, color: f.color, icon: f.icon, description: f.description } })
      : await callAuto('tags/create', { groupId: this.data.groupId, name: f.name, category: f.category, color: f.color, icon: f.icon, description: f.description })
    if (!r.ok) { this.say('保存失败：' + (r.message || ''), 'error'); return }
    this.setData({ showCreate: false })
    this.say(this.data.editingId ? '已保存（改过名会同步到成员标签）' : '已创建', 'ok')
    this.reload()
  },

  async initPreset() {
    const r: any = await callAuto('tags/initPreset', { groupId: this.data.groupId })
    if (!r.ok) { this.say('初始化失败：' + (r.message || ''), 'error'); return }
    this.say(r.message || '已初始化', 'ok')
    this.reload()
  },

  async remove(e: any) {
    const id = e.currentTarget.dataset.id
    const name = e.currentTarget.dataset.name
    const r: any = await callAuto('tags/delete', { groupId: this.data.groupId, tagId: id })
    if (!r.ok) { this.say('删除失败：' + (r.message || ''), 'error'); return }
    this.say('已删除标签「' + name + '」（同时移除成员上的该标签）', 'ok')
    this.reload()
  },

  onForm2(e: any) {
    const k = e.target.dataset.field
    const patch: any = {}
    patch[k] = e.target.value
    this.setData(patch)
  },

  async addTag() {
    const uid = String(this.data.userInput || '').trim()
    const tagName = String(this.data.tagName || '').trim()
    if (!uid) { this.say('请填成员 ID（openid / userId）', 'error'); return }
    if (!tagName) { this.say('请先选一个标签', 'error'); return }
    const r: any = await callAuto('tags/addUserTag', {
      groupId: this.data.groupId, userId: uid, tagName: tagName,
      nickname: String(this.data.nickInput || '').trim() || uid,
    })
    if (!r.ok) { this.say('打标失败：' + (r.message || ''), 'error'); return }
    this.say('已给 ' + uid + ' 打上「' + tagName + '」', 'ok')
  },

  async removeTag() {
    const uid = String(this.data.userInput || '').trim()
    const tagName = String(this.data.tagName || '').trim()
    if (!uid || !tagName) { this.say('请填成员 ID 并选标签', 'error'); return }
    const r: any = await callAuto('tags/removeUserTag', { groupId: this.data.groupId, userId: uid, tagName: tagName })
    if (!r.ok) { this.say('移除失败：' + (r.message || ''), 'error'); return }
    this.say('已移除「' + tagName + '」', 'ok')
  },

  async search() {
    const tagFilter = String(this.data.searchTags || '').split(/[,，\s]+/).filter(Boolean)
    const r: any = await call('tags/search', {
      groupId: this.data.groupId, keyword: String(this.data.searchKw || '').trim(), tagFilter: tagFilter,
    })
    if (!r.ok) { this.say('搜索失败：' + (r.message || ''), 'error'); return }
    this.setData({ members: r.data || [] })
  },

  async autoAssign() {
    const r: any = await callAuto('tags/autoAssign', { groupId: this.data.groupId })
    if (!r.ok) { this.say('智能打标失败：' + (r.message || ''), 'error'); return }
    this.say(r.message || '完成', 'ok')
    this.reload()
  },

  async doExport(e: any) {
    const tagName = e.currentTarget.dataset.name
    const r: any = await call('tags/export', { groupId: this.data.groupId, tagName: tagName })
    if (!r.ok) { this.say('导出失败：' + (r.message || ''), 'error'); return }
    this.setData({ exportText: r.data.text || '' })
    this.say('已导出 ' + r.data.count + ' 行（见下方文本框，可直接复制）', 'ok')
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-admin">
        <h2>成员标签</h2>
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
          <div className="btn-row wrap">
            <button className="btn ghost" onClick={ctx.onTab} data-key="tags">标签</button>
            <button className="btn ghost" onClick={ctx.onTab} data-key="members">成员查询</button>
            <button className="btn ghost" onClick={ctx.onTab} data-key="stats">统计</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新</button>
          </div>
        </div>

        {d.tab === 'tags' && (
          <div className="card">
            <div className="btn-row wrap">
              <button className="btn" disabled={!d.groupId} onClick={ctx.openCreate}>＋ 新建标签</button>
              <button className="btn ghost" disabled={!d.groupId} onClick={ctx.initPreset}>一键初始化预设（10 个）</button>
              <button className="btn ghost" disabled={!d.groupId} onClick={ctx.autoAssign}>按近 7 天发言智能打标</button>
            </div>
            {d.loading && <div className="meta">加载中…</div>}
            {!d.loading && (d.tags || []).length === 0 && (
              <Empty text="这个群还没有标签。点「一键初始化预设」立刻拿到 10 个常用标签。" />
            )}
            {(d.tags || []).map(function (t: any) {
              const c = CATS[t.category] || CATS.custom
              return (
                <div key={t.id || t.name} className="sub-card">
                  <div className="sub-name">
                    {t.icon} {t.name}
                    <span className="badge">{iconNode(c.icon, 15)} {c.name}</span>
                    {t.isPreset && <span className="badge warn">预设</span>}
                    <span className="badge ok">{t.userCount} 人</span>
                  </div>
                  {t.description && <div className="meta">{t.description}</div>}
                  <div className="btn-row wrap">
                    <button className="btn ghost" onClick={ctx.openEdit} data-name={t.name}>编辑</button>
                    <button className="btn ghost" onClick={ctx.doExport} data-name={t.name}>导出名单</button>
                    <button className="btn ghost" onClick={ctx.remove} data-id={t.id || t._id} data-name={t.name}>删除</button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {d.tab === 'tags' && (
          <div className="card">
            <div className="card-title">给成员打标 / 取消</div>
            <div className="field"><span>标签</span>
              <select className="input" data-field="tagName" value={d.tagName} onChange={ctx.onForm2}>
                {(d.tags || []).map(function (t: any) { return <option key={t.name} value={t.name}>{t.icon} {t.name}</option> })}
              </select>
            </div>
            <div className="field"><span>成员 ID</span>
              <input className="input" data-field="userInput" value={d.userInput} onChange={ctx.onForm2} placeholder="openid / userId" />
            </div>
            <div className="field"><span>昵称</span>
              <input className="input" data-field="nickInput" value={d.nickInput} onChange={ctx.onForm2} placeholder="可留空（默认用 ID）" />
            </div>
            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.addTag}>打上标签</button>
              <button className="btn ghost" onClick={ctx.removeTag}>取消标签</button>
            </div>
            {d.exportText && (
              <div>
                <div className="meta">导出结果（可直接复制）</div>
                <pre className="pre">{d.exportText}</pre>
              </div>
            )}
          </div>
        )}

        {d.tab === 'members' && (
          <div className="card">
            <div className="card-title">成员查询（标签为「同时满足」）</div>
            <div className="field"><span>昵称关键词</span>
              <input className="input" data-field="searchKw" value={d.searchKw} onChange={ctx.onForm2} placeholder="可留空" />
            </div>
            <div className="field"><span>标签筛选</span>
              <input className="input" data-field="searchTags" value={d.searchTags} onChange={ctx.onForm2} placeholder="多个用逗号分隔，如：活跃分子,话痨" />
            </div>
            <div className="btn-row"><button className="btn" onClick={ctx.search}>查询</button></div>
            {(d.members || []).length === 0 && (
              <Empty text="没有匹配的成员。若从没同步过群成员，这里会是空的（成员表由群消息落库产生）。" />
            )}
            {(d.members || []).map(function (m: any) {
              return (
                <div key={m.userId} className="list-item">
                  {m.nickname || m.userId}
                  {(m.tags || []).map(function (t: string) { return <span key={t} className="badge">{t}</span> })}
                </div>
              )
            })}
          </div>
        )}

        {d.tab === 'stats' && (
          <div className="card">
            <div className="card-title">标签统计</div>
            {!d.stats && <div className="meta">加载中…</div>}
            {d.stats && (
              <div>
                <div className="cards">
                  <div className="card"><div className="card-big">{d.stats.totalMembers}</div><div className="card-title">群成员</div></div>
                  <div className="card"><div className="card-big">{d.stats.taggedMembers}</div><div className="card-title">已打标</div></div>
                  <div className="card"><div className="card-big">{d.stats.relations}</div><div className="card-title">标签关系</div></div>
                </div>
                <div className="meta">各标签人数</div>
                {(d.stats.tags || []).length === 0 && <Empty text="还没有标签。" />}
                {(d.stats.tags || []).map(function (t: any) {
                  return <div key={t.name} className="list-item">{t.icon} {t.name}：{t.count} 人</div>
                })}
                <div className="meta">分类分布</div>
                {Object.keys(d.stats.categoryStats || {}).map(function (k: string) {
                  return <div key={k} className="list-item">{k}：{d.stats.categoryStats[k]} 人次</div>
                })}
              </div>
            )}
          </div>
        )}

        {d.showCreate && (
          <div className="card">
            <div className="card-title">{d.editingId ? '编辑标签' : '新建标签'}</div>
            <div className="field"><span>名称</span><input className="input" data-field="name" value={d.form.name} onChange={ctx.onForm} placeholder="如：核心成员" /></div>
            <div className="field"><span>分类</span>
              <select className="input" data-field="category" value={d.form.category} onChange={ctx.onForm}>
                {Object.keys(CATS).map(function (k) { return <option key={k} value={k}>{CATS[k].icon} {CATS[k].name}</option> })}
              </select>
            </div>
            <div className="field"><span>图标</span><input className="input" data-field="icon" value={d.form.icon} onChange={ctx.onForm} /></div>
            <div className="field"><span>颜色</span><input className="input" data-field="color" value={d.form.color} onChange={ctx.onForm} /></div>
            <div className="field"><span>说明</span><input className="input" data-field="description" value={d.form.description} onChange={ctx.onForm} placeholder="可留空" /></div>
            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.save}>保存</button>
              <button className="btn ghost" onClick={ctx.closeCreate}>取消</button>
            </div>
          </div>
        )}
      </div>
    )
  },
})
