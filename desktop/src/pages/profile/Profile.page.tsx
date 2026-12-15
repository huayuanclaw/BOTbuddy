import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { EMAIL_RE, safeAvatarUrl, profilePatch } from '@/lib/profileForm'
import { loginTypeLabel, loginTypeTitle } from '@/lib/loginType'
import { logout } from '@/lib/session'
import {
  SECURITY_QUESTIONS, emptySecurityForm, validateSecurityForm, securityErrorMessage
} from '@/lib/security'
import { Ico } from '@/components/Icon'
import './Profile.css'

// 个人中心（P3 核心切片）：档案展示与编辑 · 机器人绑定概览 · 消息通知与已读 · 修改密码 · 密保资料。
// 契约对齐小程序 pages/profile/{profile,edit,notifications,security}.js。
// ⚠️ 档案更新只提交白名单字段（昵称/头像/简介/手机），入站绝不携带 role / platformAdmin。
// ⚠️ 密保资料只经 auth/security_get|set 读写；答案在前端只做校验、绝不落本地存储。
function ts(x: any) {
  if (!x) return '--'
  const d = new Date(x)
  return isNaN(d.getTime()) ? String(x).slice(0, 19) : d.toLocaleString('zh-CN')
}

function secTime(x: any) {
  if (!x) return '—'
  const d = new Date(x)
  return isNaN(d.getTime()) ? String(x).slice(0, 19) : d.toLocaleString('zh-CN')
}

export const ProfilePage = Page({
  name: 'profile',
  data: {
    profile: null as any,
    editForm: { nickname: '', avatar: '', bio: '', phone: '', email: '' },
    emailOriginal: '',
    avatarUploading: false,
    avatarHint: '',
    // 编辑资料改为弹窗：默认只在资料卡显示摘要，点「修改资料」才展开表单。
    editOpen: false,
    profileMsg: '',
    profileMsgType: 'info' as string,
    botStatus: null as any,
    notifications: [] as any[],
    unread: 0,
    pwForm: { oldPassword: '', newPassword: '' },
    showPw: false,
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
    // 密保资料卡：渲染期引用的字段必须在初始 data 全声明（防黑屏）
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

  onLoad() { this.reloadAll() },
  onShow() { this.reloadAll() },
  reloadAll() { this.loadProfile(); this.loadBotStatus(); this.loadNotifications(); this.loadSecurity() },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },

  async loadProfile() {
    const res: any = await call('auth/profile_get', {})
    if (res && res.ok && res.data) {
      const p = res.data
      const email = String(p.email || '')
      this.setData({
        profile: p,
        editForm: { nickname: p.nickname || '', avatar: p.avatar || '', bio: p.bio || '', phone: p.phone || '', email },
        emailOriginal: email,
        avatarHint: ''
      })
    }
  },
  async loadBotStatus() {
    const res: any = await call('mybot/check', {})
    if (res && res.ok) this.setData({ botStatus: res.data })
  },
  async loadNotifications() {
    const res: any = await call('profile/notifications', {})
    if (res && res.ok) this.setData({ notifications: (res.data && res.data.list) || [], unread: (res.data && res.data.unread) || 0 })
  },

  // 打开编辑弹窗前重新拉取服务端资料，避免把旧值或上次未保存内容带进弹窗。
  async openEdit() {
    await this.loadProfile()
    this.setData({ editOpen: true, profileMsg: '', profileMsgType: 'info' })
  },
  closeEdit() { this.setData({ editOpen: false, profileMsg: '', avatarHint: '' }) },

  onEdit(e: any) {
    const k = e.target.dataset.field
    this.setData({ ['editForm.' + k]: e.target.value })
  },

  // 本地图片选择 → 后端校验落盘 → 头像地址回填表单并立即写入账号资料。
  async uploadAvatar() {
    if (this.data.avatarUploading) return
    const picked: any = await wx.chooseImage({ count: 1 })
    const file = picked && picked.tempFiles && picked.tempFiles[0]
    if (!file) return
    const dataUrl = String(file.base64 || '')
    if (!/^data:image\//i.test(dataUrl)) {
      this.showResult('头像上传失败', 'error', ['未能读取所选图片，请换一张图片重试'])
      return
    }
    this.setData({ avatarUploading: true, avatarHint: '正在上传头像…' })
    try {
      const res: any = await callAuto('profile/avatar_upload', { dataUrl }, '上传头像...')
      if (res && res.ok) {
        const data = res.data || {}
        const url = String(data.url || data.avatar || '')
        if (!safeAvatarUrl(url)) throw new Error('服务端未返回可用头像地址')
        this.setData({
          ['editForm.avatar']: url,
          avatarHint: '头像已上传到本机服务，保存资料时会自动保留；也可以继续修改其他字段。'
        })
      } else {
        this.setData({ avatarHint: '' })
        this.showResult('头像上传失败', 'error', [(res && res.message) || '未知错误'])
      }
    } catch (e: any) {
      this.setData({ avatarHint: '' })
      this.showResult('头像上传失败', 'error', [(e && e.message) || '未知错误'])
    } finally {
      this.setData({ avatarUploading: false })
    }
  },

  async saveProfile() {
    const f = this.data.editForm
    const email = String(f.email || '').trim()
    if (email && !EMAIL_RE.test(email)) {
      this.setData({ profileMsg: '邮箱格式错误，请检查后重试', profileMsgType: 'err' })
      return
    }
    const res: any = await callAuto('auth/profile_update', profilePatch(f), '保存中...')
    if (!res || !res.ok) {
      this.setData({ profileMsg: (res && res.message) || '未知错误', profileMsgType: 'err' })
      return
    }
    const lines: string[] = [res.message || '个人资料已更新']
    let allOk = true
    if (email !== this.data.emailOriginal) {
      if (email) {
        const er: any = await callAuto('auth/bind_email', { email }, '邮箱绑定中...')
        if (er && er.ok) lines.push(er.message || '邮箱已绑定')
        else { allOk = false; lines.push('邮箱绑定失败：' + ((er && er.message) || '未知错误')) }
      } else {
        lines.push('邮箱已留空；本页不提供解绑，原绑定保持不变')
      }
    }
    // 设置完成即收起弹窗；结果留在页面顶部结果条，失败时弹窗保持打开并就地提示。
    this.setData({ editOpen: false, profileMsg: '', avatarHint: '' })
    this.showResult(allOk ? '资料已更新' : '资料已更新，邮箱未绑定', allOk ? 'success' : 'error', lines)
    this.loadProfile()
  },

  async markRead(e: any) {
    const id = e.currentTarget.dataset.id
    const res: any = await call('profile/notification_read', { id })
    if (res && res.ok) this.loadNotifications()
  },
  async markAllRead() {
    for (const n of this.data.notifications) if (!n.read) await call('profile/notification_read', { id: n.id })
    this.loadNotifications()
  },

  onPw(e: any) {
    const k = e.target.dataset.field
    this.setData({ ['pwForm.' + k]: e.target.value })
  },
  async changePassword() {
    const res: any = await callAuto('auth/change_password', this.data.pwForm, '修改中...')
    if (res && res.ok) { this.setData({ pwForm: { oldPassword: '', newPassword: '' }, showPw: false }); this.showResult('密码已修改', 'success', [res.message]) }
    else this.showResult('修改失败', 'error', [(res && res.message) || '未知错误'])
  },

  // ── 密保资料 ──
  // 只回「有没有 + 问题文本」，答案与哈希一律不出后端；失败如实标错误，不显示假状态。
  async loadSecurity() {
    const res: any = await call('auth/security_get', {})
    if (res && res.ok && res.data) {
      const s = res.data
      this.setData({
        secLoaded: true,
        secHas: !!s.hasSecurity,
        secQuestion: String(s.question || ''),
        secUpdatedAt: s.updatedAt || '',
        secHasPassword: s.hasPassword !== false,
        secMsg: '', secMsgType: 'info'
      })
      // 展开编辑时，把当前问题预填进表单，避免用户从空白开始「修改」时误清空问题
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
    // 成功后立刻清空明文答案与身份确认密码，只留状态文本
    const q = String((res.data && res.data.question) || f.question || '')
    this.setData({
      secHas: true, secQuestion: q, secLoaded: true,
      secUpdatedAt: (res.data && res.data.updatedAt) || new Date().toISOString(),
      secForm: emptySecurityForm(),
      secOpen: false,
      secMsg: '密保资料已保存。忘记密码时可用它自助重置，答案不会以明文保存。',
      secMsgType: 'ok'
    })
  },

  // 退出登录（确认 + 服务端作废 + 回登录页，见 lib/session）
  async doLogout() { await logout() },

  render(ctx: any) {
    const d = ctx.data
    const p = d.profile || {}
    const b = d.botStatus || {}
    return (
      <div className="page-profile">
        <h2>个人中心</h2>

        {d.resultVisible && (
          <div className="card">
            <div className="btn-row">
              <b className={d.resultType === 'error' ? 'err' : 'ok'}>{d.resultTitle}</b>
              <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
            </div>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
          </div>
        )}

        {/* 档案卡 */}
        <div className="card">
          <div className="btn-row profile-heading">
            {safeAvatarUrl(p.avatar)
              ? <img className="profile-avatar" src={safeAvatarUrl(p.avatar)} alt="头像"
                  onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
              : <span className="profile-avatar empty">未设头像</span>}
            <b>{p.nickname || p.username || '未登录'}</b><span className="badge" title={loginTypeTitle(p.loginType)}>{loginTypeLabel(p.loginType)}</span>
          </div>
          <div className="meta">账号 {p.username || '--'} · {p.userId || '--'}</div>
          <div className="grid">
            <div className="stat"><span className="meta">机器人绑定</span><b className={b.hasBot ? 'ok' : 'err'}>{b.hasBot ? '已绑定' : '未绑定'}</b></div>
            <div className="stat"><span className="meta">机器人总数</span><b>{b.totalBots == null ? '--' : b.totalBots}</b></div>
            <div className="stat"><span className="meta">当前激活</span><b>{(b.activeBot && b.activeBot.nickname) || '--'}</b></div>
            <div className="stat"><span className="meta">未读通知</span><b>{d.unread}</b></div>
          </div>
          {p.binds && <div className="meta">绑定状态：手机 {p.binds.phone ? '✅' : '—'} · 邮箱 {p.binds.email ? '✅' : '—'}</div>}
        </div>

        {/* 编辑资料：默认只显示摘要，点「修改资料」打开弹窗，保存成功自动关闭 */}
        <div className="card">
          <div className="btn-row">
            <b>编辑资料</b>
            <button className="link" onClick={ctx.openEdit}>修改资料</button>
          </div>
          <div className="meta">{p.nickname || '未设置昵称'} · {p.phone || '未填手机号'} · {p.email || '未绑定邮箱'}</div>
          <div className="hint">头像、简介、手机号与邮箱都在弹窗中修改，保存成功后自动收起。</div>
        </div>

        {d.editOpen && (
          <div className="modal-mask" onClick={ctx.closeEdit}>
            <div className="modal profile-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="modal-head">
                <b>编辑资料</b>
                <span className="modal-close" onClick={ctx.closeEdit} title="关闭">×</span>
              </div>
              <div className="grid">
                <div className="field"><label>昵称</label><input className="input" data-field="nickname" value={d.editForm.nickname} onChange={ctx.onEdit} /></div>
                <div className="field"><label>手机号</label><input className="input" data-field="phone" value={d.editForm.phone} onChange={ctx.onEdit} /></div>
                <div className="field"><label>邮箱</label><input className="input" type="email" data-field="email" value={d.editForm.email} onChange={ctx.onEdit} placeholder="用于接收系统通知" /></div>
                <div className="field"><label>简介</label><input className="input" data-field="bio" value={d.editForm.bio} onChange={ctx.onEdit} /></div>
              </div>
              <div className="field avatar-field">
                <label>头像</label>
                <div className="avatar-editor">
                  <div className="avatar-preview">
                    {safeAvatarUrl(d.editForm.avatar)
                      ? <img src={safeAvatarUrl(d.editForm.avatar)} alt="头像预览"
                          onError={(e: any) => { e.currentTarget.style.visibility = 'hidden' }} />
                      : <span>未设置</span>}
                  </div>
                  <div className="avatar-actions">
                    <button className="btn ghost" disabled={d.avatarUploading} onClick={ctx.uploadAvatar}>
                      {d.avatarUploading ? '上传中…' : (d.editForm.avatar ? '重新上传头像' : '上传头像')}
                    </button>
                    <div className="meta">{d.avatarHint || '选择本地图片后自动上传，支持 PNG / JPG / WebP / GIF，最大 2MB。'}</div>
                  </div>
                </div>
              </div>
              <div className="btn-row">
                <button className="btn" onClick={ctx.saveProfile}>保存资料</button>
                <button className="btn ghost" onClick={ctx.closeEdit}>取消</button>
              </div>
              {d.profileMsg && <div className={'form-msg ' + d.profileMsgType}>{d.profileMsg}</div>}
              <div className="hint">邮箱在保存资料时单独绑定，留空不会解除已有绑定；仅提交白名单字段，角色、管理员标记等敏感字段不接受入站修改。</div>
            </div>
          </div>
        )}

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
            <div className="sec-warn">该账号尚未设置登录密码，请先在下方「账号安全」完成密码设置，再保存密保资料。</div>
          )}

          {d.secMsg && <div className={'sec-msg ' + d.secMsgType}>{d.secMsg}</div>}
        </div>

        {/* 密保表单改为弹窗：保存成功后 saveSecurity 会置 secOpen=false 自动收起 */}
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

        {/* 通知 */}
        <div className="card">
          <div className="btn-row"><b>消息通知（未读 {d.unread}）</b><button className="link" onClick={ctx.markAllRead}>全部标为已读</button><button className="link" onClick={ctx.loadNotifications}>刷新</button></div>
          {d.notifications.length === 0 && <div className="empty">暂无通知</div>}
          {d.notifications.map((n: any) => (
            <div key={n.id} className={'list-item' + (n.read ? '' : ' row-sel')}>
              <div className="btn-row"><b>{n.title}</b><span className="badge">{n.read ? '已读' : '未读'}</span><span className="meta">{ts(n.createdAt)}</span></div>
              <div>{n.content}</div>
              {!n.read && <div className="sub-actions"><button className="link" data-id={n.id} onClick={ctx.markRead}>标为已读</button></div>}
            </div>
          ))}
        </div>

        {/* 安全 */}
        <div className="card">
          <div className="btn-row">
            <b>账号安全</b>
            <button className="link" onClick={() => ctx.setData({ showPw: !d.showPw })}>{d.showPw ? '收起' : '修改密码'}</button>
          </div>
          {d.showPw && (
            <div className="subform">
              <div className="field"><label>原密码</label><input className="input" type="password" data-field="oldPassword" value={d.pwForm.oldPassword} onChange={ctx.onPw} /></div>
              <div className="field"><label>新密码（至少 6 位）</label><input className="input" type="password" data-field="newPassword" value={d.pwForm.newPassword} onChange={ctx.onPw} /></div>
              <button className="btn" onClick={ctx.changePassword}>确认修改</button>
            </div>
          )}
          {/* 退出登录放这里：账号相关的操作都归「账号安全」，不要藏进设置里的某个折叠区 */}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <span className="meta">退出后需重新输入账号密码；本机数据不会删除。</span>
            <button className="btn ghost" onClick={ctx.doLogout}>退出登录</button>
          </div>
        </div>
      </div>
    )
  }
})
