import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { AdminNav, MsgBar, fmtTime } from './shared'

// 后台管理 · 平台机器人：覆盖全工作平台所有已注册机器人（管理员权限服务端判定）。
// appSecret 只回掩码、永不回传明文。可改 nickname / isActive / environment。
export const AdminBotsPage = Page({
  name: 'admin-bots',
  data: {
    loading: true,
    list: [] as any[],
    total: 0,
    msg: '',
    msgType: '',
    editingId: '' as string,
    editNickname: '',
    editActive: true,
    editEnv: 'production',
  },

  onLoad() { this._load() },

  async _load() {
    this.setData({ loading: true })
    const r: any = await call('admin/platform/bots', {})
    if (r.ok) this.setData({ list: r.data.list || [], total: r.data.total || 0, loading: false })
    else {
      this.setData({ loading: false, msg: r.message || '加载失败', msgType: 'error' })
      if (r.code === 403) wx.showToast({ title: '仅平台管理员可访问', icon: 'none' })
    }
  },

  beginEdit(e: any) {
    const b = e.currentTarget.dataset.bot
    this.setData({
      editingId: b._id, editNickname: b.nickname || '',
      editActive: !!b.isActive, editEnv: b.environment || 'production', msg: ''
    })
  },
  cancelEdit() { this.setData({ editingId: '', msg: '' }) },
  onNickname(e: any) { this.setData({ editNickname: e.detail ? e.detail.value : (e.currentTarget && e.currentTarget.value) || '' }) },
  onEnv(e: any) { this.setData({ editEnv: e.detail ? e.detail.value : (e.currentTarget && e.currentTarget.value) || 'production' }) },
  onActiveToggle(e: any) {
    this.setData({ editActive: !!(e.detail ? e.detail.value : e.currentTarget && e.currentTarget.checked) })
  },

  async save(e: any) {
    const id = e.currentTarget.dataset.id || this.data.editingId
    if (!id) return
    const r: any = await callAuto('admin/platform/bot-update', {
      id, nickname: this.data.editNickname,
      isActive: this.data.editActive, environment: this.data.editEnv
    })
    this.setData({ msg: r.message || (r.ok ? '已保存' : '保存失败'), msgType: r.ok ? 'ok' : 'error' })
    if (r.ok) { this.setData({ editingId: '' }); this._load() }
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-admin">
        <h2>后台管理 · 平台机器人</h2>
        <AdminNav active="/admin/bots" />
        <MsgBar msg={d.msg} type={d.msgType} />
        <div className="card">
          <div className="card-title">全平台已注册机器人（共 {d.total} 个）</div>
          <div className="hint">此处为平台全局数据，覆盖所有账号绑定的机器人（含系统/演示机器人）；AppSecret 仅显示掩码、不可在此修改。</div>
          {d.loading && <div className="meta">加载中…</div>}
          {!d.loading && d.list.length === 0 && <div className="meta">暂无机器人数据。</div>}
          {!d.loading && d.list.length > 0 && (
            <table className="grid">
              <thead><tr>
                <th>机器人</th><th>botAppId</th><th>归属用户</th><th>状态</th><th>启用</th><th>密钥</th><th>操作</th>
              </tr></thead>
              <tbody>
                {d.list.map((b: any) => (
                  <tr key={b._id}>
                    <td>
                      {d.editingId === b._id
                        ? <input className="input" value={d.editNickname} onChange={ctx.onNickname} placeholder="昵称" />
                        : <b>{b.nickname || '未命名'}</b>}
                      {b.isSystem ? <span className="badge" style={{ marginLeft: 6 }}>系统</span> : null}
                      <div className="sub-meta">注册 {b.createdAt ? fmtTime(new Date(b.createdAt).getTime()) : '—'}</div>
                    </td>
                    <td className="sub-meta">{b.botAppId || b.appId || '—'}</td>
                    <td className="sub-meta">{b.ownerUserId || '—'}</td>
                    <td>
                      <span className={'badge ' + (b.status === 'online' ? 'ok' : 'warn')}>{b.status || '未知'}</span>
                      {b.lastError ? <div className="sub-meta err">{b.lastError}</div> : null}
                    </td>
                    <td>
                      {d.editingId === b._id
                        ? <label><input type="checkbox" checked={d.editActive} onChange={ctx.onActiveToggle} /> 启用</label>
                        : (b.isActive ? '启用' : '停用')}
                    </td>
                    <td className="sub-meta">{b.appSecretMask || '—'}</td>
                    <td>
                      {d.editingId === b._id
                        ? <span className="btn-row">
                            <button className="btn" data-id={b._id} onClick={ctx.save}>保存</button>
                            <button className="btn ghost" onClick={ctx.cancelEdit}>取消</button>
                          </span>
                        : <button className="btn ghost" data-bot={b} onClick={ctx.beginEdit}>编辑</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    )
  },
})
