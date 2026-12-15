import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { AdminNav, MsgBar, fmtTime } from './shared'

// 后台管理 · 平台用户：覆盖全工作平台所有已注册用户（管理员权限服务端判定）。
// 只展示脱敏字段；密码哈希 / 密保答案永不回传前端。可改 phone / platformAdmin。
export const AdminUsersPage = Page({
  name: 'admin-users',
  data: {
    loading: true,
    list: [] as any[],
    total: 0,
    msg: '',
    msgType: '',
    editingId: '' as string,
    editPhone: '',
    editAdmin: false,
  },

  onLoad() { this._load() },

  async _load() {
    this.setData({ loading: true })
    const r: any = await call('admin/platform/users', {})
    if (r.ok) this.setData({ list: r.data.list || [], total: r.data.total || 0, loading: false })
    else {
      this.setData({ loading: false, msg: r.message || '加载失败', msgType: 'error' })
      if (r.code === 403) wx.showToast({ title: '仅平台管理员可访问', icon: 'none' })
    }
  },

  beginEdit(e: any) {
    const u = e.currentTarget.dataset.user
    this.setData({ editingId: u._id, editPhone: u.phone || '', editAdmin: !!u.platformAdmin, msg: '' })
  },

  cancelEdit() { this.setData({ editingId: '', msg: '' }) },

  onPhone(e: any) { this.setData({ editPhone: e.detail ? e.detail.value : (e.currentTarget && e.currentTarget.value) || '' }) },
  onAdminToggle(e: any) {
    this.setData({ editAdmin: !!(e.detail ? e.detail.value : e.currentTarget && e.currentTarget.checked) })
  },

  async save(e: any) {
    const id = e.currentTarget.dataset.id || this.data.editingId
    if (!id) return
    const r: any = await callAuto('admin/platform/user-update', {
      id, phone: this.data.editPhone, platformAdmin: this.data.editAdmin
    })
    this.setData({ msg: r.message || (r.ok ? '已保存' : '保存失败'), msgType: r.ok ? 'ok' : 'error' })
    if (r.ok) { this.setData({ editingId: '' }); this._load() }
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-admin">
        <h2>后台管理 · 平台用户</h2>
        <AdminNav active="/admin/users" />
        <MsgBar msg={d.msg} type={d.msgType} />
        <div className="card">
          <div className="card-title">全平台已注册用户（共 {d.total} 名）</div>
          <div className="hint">此处为平台全局数据，覆盖所有已注册账号；密码与密保答案永不回传。仅平台管理员可查看与修改。</div>
          {d.loading && <div className="meta">加载中…</div>}
          {!d.loading && d.list.length === 0 && <div className="meta">暂无用户数据。</div>}
          {!d.loading && d.list.length > 0 && (
            <table className="grid">
              <thead><tr>
                <th>用户名</th><th>注册来源</th><th>手机</th><th>管理员</th><th>注册时间</th><th>操作</th>
              </tr></thead>
              <tbody>
                {d.list.map((u: any) => (
                  <tr key={u._id}>
                    <td>
                      <b>{u.username}</b>
                      {u.platformAdmin ? <span className="badge ok" style={{ marginLeft: 6 }}>管理员</span> : null}
                      <div className="sub-meta">{u.hasPassword ? '已设密码' : '无密码'} · {u.hasSecurityQuestion ? '已设密保' : '无密保'}</div>
                    </td>
                    <td>{u.registeredFrom || '—'}</td>
                    <td>
                      {d.editingId === u._id
                        ? <input className="input" value={d.editPhone} onChange={ctx.onPhone} placeholder="手机号" />
                        : (u.phone || '—')}
                    </td>
                    <td>
                      {d.editingId === u._id
                        ? <label><input type="checkbox" checked={d.editAdmin} onChange={ctx.onAdminToggle} /> 设为管理员</label>
                        : (u.platformAdmin ? '是' : '否')}
                    </td>
                    <td className="sub-meta">{u.createdAt ? fmtTime(new Date(u.createdAt).getTime()) : '—'}</td>
                    <td>
                      {d.editingId === u._id
                        ? <span className="btn-row">
                            <button className="btn" data-id={u._id} onClick={ctx.save}>保存</button>
                            <button className="btn ghost" onClick={ctx.cancelEdit}>取消</button>
                          </span>
                        : <button className="btn ghost" data-user={u} onClick={ctx.beginEdit}>编辑</button>}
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
