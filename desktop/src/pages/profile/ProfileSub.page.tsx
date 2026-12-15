import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { EMAIL_RE, safeAvatarUrl, profilePatch } from '@/lib/profileForm'
import { loginTypeLabel } from '@/lib/loginType'
import {
  SECURITY_QUESTIONS, emptySecurityForm, validateSecurityForm, securityErrorMessage
} from '@/lib/security'
import { Ico } from '@/components/Icon'
import './Profile.css'

function secTime(x: any) {
  if (!x) return '—'
  const d = new Date(x)
  return isNaN(d.getTime()) ? String(x).slice(0, 19) : d.toLocaleString('zh-CN')
}

// 个人中心三个子页（对齐小程序 pages/profile/{edit,security,notifications}）。
// 三页共用同一套接口：auth/profile_get / auth/profile_update / auth/change_password /
// auth/bind_email / auth/send_code / profile/notifications | notification_read。
//
// 安全边界（与后端白名单一致）：资料接口可改字段只有 nickname / avatar / bio / phone；
// email 走 auth/bind_email；username、passwordHash、platformAdmin 一律不可通过资料接口修改。
//
// 2026-11-09：手机号登录已下线（本机没有短信通道，devCode 只是演示验证码）。
// 「账号安全」页的手机验证码重置密码入口一并隐藏；sendCode / resetPassword 方法与后端
// action 保留代码，只隐藏入口（沿用「不可用能力只隐藏入口、不删代码」），老数据契约不变。
const PHONE_LOGIN_ENABLED = false

function fmtTime(v: any) {
  if (!v) return '—'
  const t = new Date(v)
  return isNaN(t.getTime()) ? '—' : t.toLocaleString('zh-CN')
}

// ── 资料编辑 ──
export const ProfileEditPage = Page({
  name: 'profile-edit',
  data: {
    form: { nickname: '', avatar: '', bio: '', phone: '', email: '' },
    emailOriginal: '',
    avatarUploading: false,
    avatarHint: '',
    profile: null as any,
    loading: true,
    saving: false,
    msg: ''
  },

  onLoad() { this.load() },

  async load() {
    const res: any = await call('auth/profile_get', {})
    if (res && res.ok) {
      const p = res.data || {}
      const email = String(p.email || '')
      this.setData({
        profile: p, loading: false,
        form: { nickname: p.nickname || '', avatar: p.avatar || '', bio: p.bio || '', phone: p.phone || '', email },
        emailOriginal: email,
        avatarHint: ''
      })
    } else this.setData({ loading: false, msg: '资料加载失败：' + ((res && res.message) || '') })
  },

  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: { ...this.data.form, [k]: e.target.value } })
  },

  async uploadAvatar() {
    if (this.data.avatarUploading) return
    const picked: any = await wx.chooseImage({ count: 1 })
    const file = picked && picked.tempFiles && picked.tempFiles[0]
    if (!file) return
    const dataUrl = String(file.base64 || '')
    if (!/^data:image\//i.test(dataUrl)) { this.setData({ msg: '未能读取所选图片，请换一张图片重试' }); return }
    this.setData({ avatarUploading: true, avatarHint: '正在上传头像…', msg: '' })
    try {
      const res: any = await callAuto('profile/avatar_upload', { dataUrl }, '上传头像...')
      if (res && res.ok) {
        const data = res.data || {}
        const url = String(data.url || data.avatar || '')
        if (!safeAvatarUrl(url)) throw new Error('服务端未返回可用头像地址')
        this.setData({ ['form.avatar']: url, avatarHint: '头像已上传到本机服务，保存资料时会自动保留。' })
      } else this.setData({ avatarHint: '', msg: '头像上传失败：' + ((res && res.message) || '') })
    } catch (e: any) {
      this.setData({ avatarHint: '', msg: '头像上传失败：' + ((e && e.message) || '') })
    } finally {
      this.setData({ avatarUploading: false })
    }
  },

  async save() {
    const f = this.data.form
    const email = String(f.email || '').trim()
    if (String(f.nickname || '').trim().length > 20) { this.setData({ msg: '昵称最多 20 字' }); return }
    if (f.phone && !/^1\d{10}$/.test(String(f.phone))) { this.setData({ msg: '手机号格式错误' }); return }
    if (email && !EMAIL_RE.test(email)) { this.setData({ msg: '邮箱格式错误' }); return }
    this.setData({ saving: true, msg: '' })
    const res: any = await callAuto('auth/profile_update', profilePatch(f), '保存中...')
    if (!res || !res.ok) {
      this.setData({ saving: false, msg: '保存失败：' + ((res && res.message) || '') })
      return
    }
    const lines: string[] = [res.message || '已保存']
    let allOk = true
    if (email !== this.data.emailOriginal) {
      if (email) {
        const er: any = await callAuto('auth/bind_email', { email }, '邮箱绑定中...')
        if (er && er.ok) lines.push(er.message || '邮箱已绑定')
        else { allOk = false; lines.push('邮箱绑定失败：' + ((er && er.message) || '')) }
      } else lines.push('邮箱已留空；本页不提供解绑，原绑定保持不变')
    }
    this.setData({ saving: false, msg: (allOk ? '' : '部分未保存：') + lines.join('；') })
    if (allOk) wx.showToast({ title: '已保存', icon: 'success' })
    this.load()
  },

  render(ctx: any) {
    const d = ctx.data
    const f = d.form
    return (
      <div className="page-profile-edit">
        <h2>编辑资料</h2>
        <div className="hint">可修改昵称 / 头像 / 简介 / 手机号 / 邮箱；账号名与权限字段不开放修改。</div>
        {d.msg && <div className="card"><b className="err">{d.msg}</b></div>}

        <div className="card">
          <div className="grid">
            <div className="field"><label>昵称</label><input className="input" data-field="nickname" value={f.nickname} onChange={ctx.onForm} /></div>
            <div className="field"><label>手机号</label><input className="input" data-field="phone" value={f.phone} onChange={ctx.onForm} /></div>
            <div className="field"><label>邮箱</label><input className="input" type="email" data-field="email" value={f.email} onChange={ctx.onForm} placeholder="用于接收系统通知" /></div>
          </div>
          <div className="field"><label>简介</label><textarea data-field="bio" value={f.bio} onChange={ctx.onForm} placeholder="一句话介绍" /></div>
          <div className="field avatar-field">
            <label>头像</label>
            <div className="avatar-editor">
              <div className="avatar-preview">
                {safeAvatarUrl(f.avatar)
                  ? <img src={safeAvatarUrl(f.avatar)} alt="头像预览"
                      onError={(e: any) => { e.currentTarget.style.visibility = 'hidden' }} />
                  : <span>未设置</span>}
              </div>
              <div className="avatar-actions">
                <button className="btn ghost" disabled={d.avatarUploading} onClick={ctx.uploadAvatar}>
                  {d.avatarUploading ? '上传中…' : (f.avatar ? '重新上传头像' : '上传头像')}
                </button>
                <div className="meta">{d.avatarHint || '选择本地图片后自动上传，支持 PNG / JPG / WebP / GIF，最大 2MB。'}</div>
              </div>
            </div>
          </div>
          <button className="btn" disabled={d.saving} onClick={ctx.save}>{d.saving ? '保存中…' : '保存'}</button>
        </div>

        {d.profile && (
          <div className="card">
            <b>账号信息</b>
            <div className="meta">账号：{d.profile.username}（不可修改）</div>
            <div className="meta">登录方式：{loginTypeLabel(d.profile.loginType)} · 是否已设密码：{d.profile.hasPassword ? '是' : '否'}</div>
            <div className="meta">绑定：手机 {d.profile.binds && d.profile.binds.phone ? '✓' : '✗'} · 邮箱 {d.profile.binds && d.profile.binds.email ? '✓' : '✗'}</div>
            <div className="meta">最近登录：{fmtTime(d.profile.lastLogin)}</div>
          </div>
        )}
      </div>
    )
  }
})

// ── 账号安全 ──
export const ProfileSecurityPage = Page({
  name: 'profile-security',
  data: {
    profile: null as any,
    oldPassword: '', newPassword: '', newPassword2: '',
    phone: '', code: '', email: '',
    msg: '',
    // 密保资料卡（与主页面共用 lib/security 校验真源，不另起判据）
    secLoaded: false,
    secHas: false,
    secQuestion: '',
    secUpdatedAt: '' as any,
    secHasPassword: true,
    secOpen: false,
    // 密保答案默认明文可见（输入内容不能被掩码圆点吞掉），公共场合可一键隐藏。
    secHideAnswer: false,
    secSaving: false,
    secMsg: '',
    secMsgType: 'info' as string,
    secForm: emptySecurityForm()
  },

  onLoad() { this.load(); this.loadSecurity() },

  async load() {
    const res: any = await call('auth/profile_get', {})
    if (res && res.ok) this.setData({ profile: res.data, phone: (res.data && res.data.phone) || '' })
  },

  onInput(e: any) {
    const k = e.target.dataset.field
    this.setData({ [k]: e.target.value })
  },

  async changePassword() {
    const d = this.data
    if (!d.oldPassword || !d.newPassword) { this.setData({ msg: '请填写原密码与新密码' }); return }
    if (d.newPassword.length < 6) { this.setData({ msg: '新密码至少 6 位' }); return }
    if (d.newPassword !== d.newPassword2) { this.setData({ msg: '两次新密码不一致' }); return }
    const res: any = await callAuto('auth/change_password', { oldPassword: d.oldPassword, newPassword: d.newPassword }, '提交中...')
    if (res && res.ok) {
      this.setData({ msg: '密码已修改', oldPassword: '', newPassword: '', newPassword2: '' })
      wx.showToast({ title: '密码已修改', icon: 'success' })
    } else this.setData({ msg: '修改失败：' + ((res && res.message) || '') })
  },

  async sendCode() {
    if (!/^1\d{10}$/.test(this.data.phone)) { this.setData({ msg: '请填写正确的手机号' }); return }
    const res: any = await call('auth/send_code', { phone: this.data.phone })
    if (res && res.ok && res.data && res.data.devCode) {
      this.setData({ code: String(res.data.devCode), msg: '演示验证码：' + res.data.devCode + '（未接短信通道，已自动填入）' })
    } else if (res && res.ok) this.setData({ msg: '验证码已发送' })
    else this.setData({ msg: '发送失败：' + ((res && res.message) || '') })
  },

  async bindEmail() {
    const email = String(this.data.email || '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { this.setData({ msg: '邮箱格式错误' }); return }
    const res: any = await callAuto('auth/bind_email', { email }, '绑定中...')
    if (res && res.ok) { this.setData({ msg: '邮箱已绑定', email: '' }); this.load() }
    else this.setData({ msg: '绑定失败：' + ((res && res.message) || '') })
  },

  async resetPassword() {
    const d = this.data
    if (!/^\d{6}$/.test(d.code)) { this.setData({ msg: '请输入 6 位验证码' }); return }
    if (d.newPassword.length < 6) { this.setData({ msg: '新密码至少 6 位' }); return }
    const res: any = await callAuto('auth/reset_password', { phone: d.phone, code: d.code, password: d.newPassword }, '重置中...')
    if (res && res.ok) this.setData({ msg: '密码已重置，请用新密码登录' })
    else this.setData({ msg: '重置失败：' + ((res && res.message) || '') })
  },

  // ── 密保资料（与主页面同一套 action / 校验判据）──
  async loadSecurity() {
    const res: any = await call('auth/security_get', {})
    if (res && res.ok && res.data) {
      const s = res.data
      this.setData({
        secLoaded: true, secHas: !!s.hasSecurity,
        secQuestion: String(s.question || ''), secUpdatedAt: s.updatedAt || '',
        secHasPassword: s.hasPassword !== false, secMsg: '', secMsgType: 'info'
      })
      if (this.data.secOpen && !this.data.secForm.question) {
        this.setData({ secForm: { ...this.data.secForm, question: String(s.question || '') } })
      }
    } else {
      this.setData({ secLoaded: false, secMsg: securityErrorMessage(res, '密保资料加载失败'), secMsgType: 'err' })
    }
  },

  onSecToggle() {
    const open = !this.data.secOpen
    this.setData({ secOpen: open, secMsg: '', secMsgType: 'info' })
    if (open) this.loadSecurity()
  },

  onSecInput(e: any) {
    const k = e.target.dataset.field
    this.setData({ secForm: { ...this.data.secForm, [k]: e.target.value }, secMsg: '', secMsgType: 'info' })
  },

  onSecEye() {
    this.setData({ secHideAnswer: !this.data.secHideAnswer })
  },

  onSecPreset(e: any) {
    const q = e.currentTarget.dataset.q
    this.setData({ secForm: { ...this.data.secForm, question: String(q || '') }, secMsg: '', secMsgType: 'info' })
  },

  async saveSecurity() {
    if (this.data.secSaving) return
    const f = this.data.secForm
    const v = validateSecurityForm(f)
    if (!v.ok) { this.setData({ secMsg: v.message, secMsgType: 'err' }); return }

    this.setData({ secSaving: true, secMsg: '', secMsgType: 'info' })
    let res: any
    try {
      res = await call('auth/security_set', {
        securityQuestion: String(f.question || '').trim(),
        securityAnswer: String(f.answer || '').trim(),
        securityAnswer2: String(f.answer2 || '').trim(),
        currentPassword: String(f.currentPassword || '')
      })
    } catch (err: any) {
      res = { ok: false, code: -1, message: '网络请求失败：' + String((err && err.message) || err) }
    }
    this.setData({ secSaving: false })
    if (!res || !res.ok) {
      this.setData({ secMsg: securityErrorMessage(res, '密保资料保存失败'), secMsgType: 'err' })
      return
    }
    this.setData({
      secHas: true, secQuestion: String((res.data && res.data.question) || f.question || ''),
      secLoaded: true, secUpdatedAt: (res.data && res.data.updatedAt) || new Date().toISOString(),
      secForm: emptySecurityForm(), secOpen: false,
      secMsg: '密保资料已保存。忘记密码时可用它自助重置，答案不会以明文保存。',
      secMsgType: 'ok'
    })
  },

  render(ctx: any) {
    const d = ctx.data
    const p = d.profile || {}
    return (
      <div className="page-profile-security">
        <h2>账号安全</h2>
        {d.msg && <div className="card"><b className="err">{d.msg}</b></div>}

        <div className="card">
          <b>修改密码</b>
          <div className="grid">
            <div className="field"><label>原密码</label><input className="input" type="password" data-field="oldPassword" value={d.oldPassword} onChange={ctx.onInput} /></div>
            <div className="field"><label>新密码</label><input className="input" type="password" data-field="newPassword" value={d.newPassword} onChange={ctx.onInput} /></div>
            <div className="field"><label>确认新密码</label><input className="input" type="password" data-field="newPassword2" value={d.newPassword2} onChange={ctx.onInput} /></div>
          </div>
          <button className="btn" onClick={ctx.changePassword}>修改密码</button>
          {!p.hasPassword && <div className="meta">当前账号未设置密码，请到登录页点「忘记密码？」重置。</div>}
        </div>

        {/* 密保资料：账号自助找回密码的唯一凭据 */}
        <div className="card sec-card">
          <div className="btn-row">
            <b>密保资料</b>
            <span className={'sec-state ' + (d.secHas ? 'set' : '')}>{d.secHas ? '已设置' : '未设置'}</span>
            <button className="link" onClick={ctx.onSecToggle}>
              {d.secOpen ? '收起' : (d.secHas ? '修改密保资料' : '设置密保资料')}
            </button>
          </div>
          <div className="hint">忘记密码时用「密保问题 + 答案」自助重置；答案加密保存，界面与日志都不显示明文。</div>

          {!d.secLoaded && <div className="sec-warn">密保状态加载失败，请稍后重试或重新登录后再查看。</div>}
          {d.secLoaded && (
            <div className="sec-current">
              <span>当前问题</span><b>{d.secQuestion || '尚未设置'}</b>
              <span>最近更新</span><span>{secTime(d.secUpdatedAt)}</span>
            </div>
          )}
          {d.secLoaded && !d.secHas && (
            <div className="sec-warn">该账号还没有密保资料，忘记密码时无法自助找回，只能走「本机重置」。建议现在设置。</div>
          )}
          {d.secLoaded && !d.secHasPassword && (
            <div className="sec-warn">该账号尚未设置登录密码，请先完成上方密码设置，再保存密保资料。</div>
          )}

          {d.secMsg && <div className={'sec-msg ' + d.secMsgType}>{d.secMsg}</div>}
        </div>

        {/* 密保表单弹窗：保存成功后 saveSecurity 置 secOpen=false 自动收起 */}
        {d.secOpen && (
          <div className="modal-mask" onClick={ctx.onSecToggle}>
            <div className="modal profile-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="modal-head">
                <b>{d.secHas ? '修改密保资料' : '设置密保资料'}</b>
                <span className="modal-close" onClick={ctx.onSecToggle} title="关闭">×</span>
              </div>
              <div className="sec-form">
                <div className="sec-presets">
                  {SECURITY_QUESTIONS.map((q: string) => (
                    <button key={q} className={'sec-preset ' + (d.secForm.question === q ? 'on' : '')}
                      data-q={q} onClick={ctx.onSecPreset}>{q}</button>
                  ))}
                </div>
                <div className="sec-answer-tools">
                  <span>答案默认明文显示，方便核对两次输入；公共场合可隐藏。</span>
                  <button type="button" className="link sec-eye" onClick={ctx.onSecEye}
                    title={d.secHideAnswer ? '显示密保答案' : '隐藏密保答案'}>
                    <Ico icon={d.secHideAnswer ? 'eye' : 'eyeOff'} size={15}></Ico>
                    {d.secHideAnswer ? '显示答案' : '隐藏答案'}
                  </button>
                </div>
                <div className="sec-grid">
                  <label>密保问题</label>
                  <input className="input" data-field="question" value={d.secForm.question}
                    onChange={ctx.onSecInput} placeholder="可点上方常用问题，也可自己填写" />
                  <label>密保答案</label>
                  <input className="input" type={d.secHideAnswer ? 'password' : 'text'} data-field="answer" value={d.secForm.answer}
                    onChange={ctx.onSecInput} placeholder="至少 2 个字符，不区分大小写" />
                  <label>确认答案</label>
                  <input className="input" type={d.secHideAnswer ? 'password' : 'text'} data-field="answer2" value={d.secForm.answer2}
                    onChange={ctx.onSecInput} placeholder="再输入一次密保答案" />
                  <label>当前登录密码</label>
                  <input className="input" type="password" data-field="currentPassword" value={d.secForm.currentPassword}
                    onChange={ctx.onSecInput} placeholder="保存前需确认身份" />
                </div>
                <div className="btn-row">
                  <button className="btn" disabled={d.secSaving} onClick={ctx.saveSecurity}>
                    {d.secSaving ? '保存中…' : '保存密保资料'}
                  </button>
                  <button className="btn ghost" onClick={ctx.onSecToggle}>取消</button>
                </div>
                <div className="hint">保存会覆盖原密保资料；答案不能与问题或登录密码相同。修改后请牢记新答案。</div>
              </div>
            </div>
          </div>
        )}

        {PHONE_LOGIN_ENABLED && (
          <div className="card">
            <b>手机验证码</b>
            <div className="grid">
              <div className="field"><label>手机号</label><input className="input" data-field="phone" value={d.phone} onChange={ctx.onInput} /></div>
              <div className="field"><label>验证码</label>
                <div className="code-row">
                  <input className="input" data-field="code" value={d.code} onChange={ctx.onInput} />
                  <button className="btn code-btn" onClick={ctx.sendCode}>获取</button>
                </div>
              </div>
            </div>
            <button className="btn" onClick={ctx.resetPassword}>用验证码重置密码</button>
          </div>
        )}

        <div className="card">
          <b>绑定邮箱</b>
          <div className="field"><label>邮箱</label><input className="input" data-field="email" value={d.email} onChange={ctx.onInput} placeholder="用于接收系统通知" /></div>
          <button className="btn" onClick={ctx.bindEmail}>绑定邮箱</button>
          <div className="meta">当前绑定：{p.email || '未绑定'}</div>
        </div>
      </div>
    )
  }
})

// ── 通知 ──
export const ProfileNotificationsPage = Page({
  name: 'profile-notifications',
  data: { list: [] as any[], unread: 0, loading: true },

  onLoad() { this.load() },

  async load() {
    const res: any = await call('profile/notifications', {})
    if (res && res.ok) {
      this.setData({ list: (res.data && res.data.list) || [], unread: (res.data && res.data.unread) || 0, loading: false })
    } else this.setData({ loading: false })
  },

  async read(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await callAuto('profile/notification_read', { id }, '标记中...')
    if (res && res.ok) this.load()
  },

  async readAll() {
    for (const n of this.data.list) {
      if (!n.read) await call('profile/notification_read', { id: n.id })
    }
    this.load()
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-profile-notifications">
        <h2>消息通知</h2>
        <div className="hint">未读 {d.unread} 条 · 含面向全部用户的系统通知</div>
        <div className="card">
          <div className="btn-row">
            <button className="btn ghost" onClick={ctx.load}>刷新</button>
            <button className="btn ghost" onClick={ctx.readAll}>全部标记已读</button>
          </div>
        </div>
        {d.loading && <div className="card empty">加载中…</div>}
        {!d.loading && d.list.length === 0 && <div className="card empty">暂无通知</div>}
        {d.list.map((n: any) => (
          <div key={n.id} className="card">
            <div className="btn-row">
              <b>{n.title}</b>
              <span className={'badge ' + (n.read ? '' : 'bad')}>{n.read ? '已读' : '未读'}</span>
              <span className="badge">{n.type}</span>
              <span className="meta">{fmtTime(n.createdAt)}</span>
            </div>
            <div className="meta">{n.content}</div>
            {!n.read && <div className="sub-actions"><button className="link" data-id={n.id} onClick={ctx.read}>标记已读</button></div>}
          </div>
        ))}
      </div>
    )
  }
})
