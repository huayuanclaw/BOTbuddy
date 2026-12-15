import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, setToken } from '@/lib/api'
import { securityErrorMessage } from '@/lib/security'
import './Login.css'

// 登录 / 注册 / 找回密码页（桌面版本机账号体系）。
// 2026-11-09 改造：
// - 手机号+验证码登录下线：本机没有短信通道，后端回传的 devCode 只是演示验证码，
//   不能当成一种可用的登录方式。前端移除方式切换、手机号/验证码输入、注册手机号；
//   后端 auth/send_code / auth/qq_verify_login / auth/reset_password 代码保留但不再暴露入口
//   （沿用「不可用能力只隐藏入口、不删代码」铁律，避免破坏老数据契约）。
// - 账号密码登录保持不变；新增「记住密码」→ 走主进程 safeStorage 加密，绝不写明文。
// - 新增「找回密码」：注册时设密保问题+答案，凭答案自助重置；升级前的老账号没有密保，
//   如实说明并给「本机重置」二次确认路径（本机数据、无云端身份验证，风险写清楚）。
//
// 关键约定：render 期引用的字段必须在 data 里全量声明；setData 同步可见；
// 事件方法只接 (e)、dataset 走 data-*；保存/重置失败一律如实提示，不静默降级、不假成功。
//
// 2026-12-10 按 QQ 登录窗口的视觉语言重排界面；同日按用户要求收敛为「只留登录表单」：
// - 淡紫渐变底 + 一张居中的白色单栏卡片，卡片外不放顶栏、右栏或任何旁侧装饰；
// - 账号框带首字徽标与「最近登录账号」下拉（只列本机真实登录过的账号）；
// - 密码框内嵌锁定图标与找回入口，胶囊输入框 + 蓝色渐变主按钮；
// - 注册入口由卡片内的 seg 页签承担，不再在窗口角落另摆一个。
// 🚨 边界：本机账号体系没有扫码/短信通道，绝不摆点不动的假二维码或假登录方式；
//    「自动登录」没有后端支持，不做假勾选。登录/注册/找回逻辑与文案契约保持原样。

const CRED_KEY = 'login_remember'
const RECENT_KEY = 'login_recent'
const ICON_USER = (<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="3.6" /><path d="M4.8 20c0-3.6 3.1-5.6 7.2-5.6s7.2 2 7.2 5.6" /></svg>)
const ICON_LOCK = (<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="10.5" width="14" height="9.5" rx="2.2" /><path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" /></svg>)
const ICON_HELP = (<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="8.4" /><path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .9-1 1.7" /><circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none" /></svg>)
const ICON_KEY = (<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M6.2 17.8 15.8 8.2l2.4 2.4-9.6 9.6H6.2z" /><path d="M14.4 6.8 16.2 5l3 3-1.8 1.8" /></svg>)
const SECURITY_QUESTIONS = [
  '我养的第一盆植物是什么？',
  '我最常去的城市是哪里？',
  '我给花园起的名字是什么？'
]

type CredApi = {
  credentialGet: () => Promise<any>
  credentialSet: (cred: { username: string, password: string }) => Promise<any>
  credentialClear: () => Promise<any>
}

// 浏览器预览里没有主进程桥：返回 null，由调用方如实说明「保存密码需桌面客户端」。
function credApi(): CredApi | null {
  const api = (typeof window !== 'undefined' ? (window as any).botApi : null)
  if (!api || typeof api.credentialGet !== 'function' ||
    typeof api.credentialSet !== 'function' || typeof api.credentialClear !== 'function') return null
  return api as CredApi
}

export const LoginPage = Page({
  name: 'login',
  data: {
    tab: 'login' as 'login' | 'register' | 'recover',
    username: '',
    password: '',
    password2: '',
    securityQuestion: '',
    securityAnswer: '',
    remember: false,
    recentUsers: [] as string[],
    recentOpen: false,
    // compact = 独立登录小窗（frameless / 透明 / 无菜单）模式；普通页面仍是原来的单栏卡。
    compact: false,
    loading: false,
    notice: '',
    noticeType: 'info' as string,
    redirect: '/c2c',
    // 找回密码视图
    recoverUsername: '',
    recoverChecked: false,
    recoverCheckedUsername: '',
    recoverHasSecurity: false,
    recoverQuestion: '',
    recoverAnswer: '',
    recoverPassword: '',
    recoverPassword2: ''
  },

  onLoad(query: any) {
    if (query && query.redirect) this.setData({ redirect: decodeURIComponent(query.redirect) })
    // 登录小窗由主进程以 #/login?compact=1 载入；普通 /login 路由不受影响。
    if (query && query.compact === '1') this.setData({ compact: true })
    const saved = wx.getStorageSync('user_info')
    if (saved && saved.username) this.setData({ username: saved.username, recoverUsername: saved.username })
    let recent: string[] = []
    try {
      const raw = wx.getStorageSync(RECENT_KEY)
      if (Array.isArray(raw)) recent = raw.filter(x => typeof x === 'string' && x.trim()).slice(0, 5)
    } catch { /* 存储不可用按无历史账号处理 */ }
    if (recent.length) this.setData({ recentUsers: recent })
    let remember = false
    try { remember = wx.getStorageSync(CRED_KEY) === true } catch { /* 存储不可用按未勾选处理 */ }
    if (remember) { this.setData({ remember: true }); this._loadCredential() }
    this._fitWindow()
  },

  // 紧凑登录小窗：把表单真实高度报给主进程，切到注册/找回视图时窗口自动伸缩，
  // 不留下「卡片外一大片白」。浏览器预览没有这些通道时静默跳过，不影响页面。
  _fitWindow() {
    const api: any = (typeof window !== 'undefined' ? (window as any).botApi : null)
    if (typeof document === 'undefined' || !api || typeof api.loginResize !== 'function') return
    const el = document.querySelector('.login-wrap')
    if (!el) return
    const report = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 0) { try { api.loginResize(h) } catch { /* 非桌面客户端 */ } }
    }
    // onLoad 里 setData({compact:true}) 要等下一帧才把紧凑类写进 DOM，
    // 立刻量会量到旧的 100vh 外壳 ⇒ 窗口偏高、卡片下方留一截空白。
    // 下一帧复测 + ResizeObserver 持续纠正，保证窗口高度贴住表单。
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(report)
    else report()
    const RO: any = (window as any).ResizeObserver
    if (typeof RO === 'function') {
      try {
        const ro = new RO(report)
        ro.observe(el)
        ;(this as any)._loginObserver = ro
      } catch { /* 观察器不可用时至少保留首次测量 */ }
    }
    // 兜底复测：窗口尺寸变化/字体加载完成后再对齐一次，避免留下空白边。
    if (typeof setTimeout === 'function') setTimeout(report, 240)
    // 透明窗口必须连 html/body 的底色一起清掉，否则卡片外仍是一整块白。
    try {
      document.documentElement.classList.add('login-compact-win')
      if (document.body) document.body.classList.add('login-compact-win')
    } catch { /* 忽略 */ }
  },

  // 登录成功 / 退出登录时通知主进程切窗口（小窗 ↔ 主窗口）。
  _notifyAuth(loggedIn: boolean, token: string) {
    const api: any = (typeof window !== 'undefined' ? (window as any).botApi : null)
    if (!api || typeof api.authChanged !== 'function') return
    try { api.authChanged(!!loggedIn, String(token || '')) }
    catch { /* 浏览器预览无此通道，不影响登录结果 */ }
  },

  // 无边框小窗没有系统关闭按钮，右上角自绘一个 ×；点击等同退出应用。
  onClose() {
    const api: any = (typeof window !== 'undefined' ? (window as any).botApi : null)
    if (!api || typeof api.loginClose !== 'function') return
    try { api.loginClose() } catch { /* 忽略 */ }
  },

  async _loadCredential() {
    const api = credApi()
    if (!api) {
      this.setData({ remember: false, notice: '当前不是桌面客户端，无法读取已保存的密码' })
      try { wx.setStorageSync(CRED_KEY, false) } catch { /* 忽略 */ }
      return
    }
    let r: any
    try { r = await api.credentialGet() }
    catch (e: any) { r = { ok: false, reason: String((e && e.message) || e) } }
    if (r && r.ok && r.data && r.data.username) {
      this.setData({ username: String(r.data.username), password: String(r.data.password || ''), remember: true })
    } else if (r && !r.ok) {
      this.setData({ remember: false, notice: '读取已保存密码失败：' + String(r.reason || '本机加密不可用') })
      try { wx.setStorageSync(CRED_KEY, false) } catch { /* 忽略 */ }
    }
  },

  onTab(e: any) {
    const tab = e.currentTarget.dataset.tab
    if (tab === this.data.tab) return
    this.setData({ tab, loading: false, notice: '' })
  },
  onGoRecover() {
    this.setData({
      tab: 'recover', loading: false, notice: '', noticeType: 'info',
      recoverChecked: false, recoverCheckedUsername: '', recoverHasSecurity: false, recoverQuestion: '',
      recoverAnswer: '', recoverPassword: '', recoverPassword2: '',
      recoverUsername: this.data.recoverUsername || this.data.username
    })
  },
  onBackLogin() { this.setData({ tab: 'login', loading: false, notice: '', recentOpen: false }) },
  onGoRegister() { this.setData({ tab: 'register', loading: false, notice: '', recentOpen: false }) },
  onGoLogin() { this.setData({ tab: 'login', loading: false, notice: '', recentOpen: false }) },
  onToggleRecent() { this.setData({ recentOpen: !this.data.recentOpen }) },
  onCloseRecent() { this.setData({ recentOpen: false }) },
  onPickRecent(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const name = String(ds.name || '').trim()
    if (!name) return
    this.setData({ username: name, recentOpen: false, notice: '' })
  },
  onRemember(e: any) { this.setData({ remember: !!e.target.checked }) },
  onUsername(e: any) { this.setData({ username: e.target.value }) },
  onPassword(e: any) { this.setData({ password: e.target.value }) },
  onPassword2(e: any) { this.setData({ password2: e.target.value }) },
  onSecurityQuestion(e: any) { this.setData({ securityQuestion: e.target.value }) },
  onSecurityAnswer(e: any) { this.setData({ securityAnswer: e.target.value }) },
  onRecoverUsername(e: any) { this.setData({ recoverUsername: e.target.value }) },
  onRecoverAnswer(e: any) { this.setData({ recoverAnswer: e.target.value }) },
  onRecoverPassword(e: any) { this.setData({ recoverPassword: e.target.value }) },
  onRecoverPassword2(e: any) { this.setData({ recoverPassword2: e.target.value }) },

  async onSubmit() {
    if (this.data.loading) return
    const d = this.data

    // ① 注册
    if (d.tab === 'register') {
      if (!d.username.trim()) { wx.showToast({ title: '请输入账号', icon: 'none' }); return }
      if (d.password.length < 6) { wx.showToast({ title: '密码至少 6 位', icon: 'none' }); return }
      if (d.password !== d.password2) { wx.showToast({ title: '两次密码不一致', icon: 'none' }); return }
      if (!d.securityQuestion.trim()) { wx.showToast({ title: '请填写密保问题', icon: 'none' }); return }
      if (d.securityAnswer.trim().length < 2) { wx.showToast({ title: '密保答案至少 2 个字', icon: 'none' }); return }
      this.setData({ loading: true })
      const r = await call('auth/register', {
        username: d.username.trim(), password: d.password,
        securityQuestion: d.securityQuestion.trim(), securityAnswer: d.securityAnswer.trim()
      })
      this.setData({ loading: false })
      if (!r.ok) { wx.showModal({ title: '注册失败', content: r.message || '请稍后再试', showCancel: false }); return }
      return this._finishLogin(r, d.username.trim())
    }

    // ② 登录：账号 + 密码（唯一登录方式）
    if (!d.username.trim() || !d.password) { wx.showToast({ title: '请输入账号和密码', icon: 'none' }); return }
    this.setData({ loading: true })
    const r = await call('auth/login', { username: d.username.trim(), password: d.password })
    this.setData({ loading: false })
    if (!r.ok) {
      const tip = r.code === 401 && /不存在/.test(r.message || '') ? r.message + '，请先注册' : (r.message || '请稍后再试')
      wx.showModal({ title: '登录失败', content: tip, showCancel: false })
      return
    }
    // 必须 return：_finishLogin 里 await 了加密保存，不返回会让调用方在保存完成前就断言
    return this._finishLogin(r, d.username.trim())
  },

  async _finishLogin(r: any, fallbackName: string) {
    if (!r.data || !r.data.token) { wx.showModal({ content: '后端未返回登录凭证', showCancel: false }); return }
    setToken(r.data.token)
    wx.setStorageSync('user_info', r.data.user || { username: fallbackName })
    this._rememberRecent(fallbackName)
    await this._persistCredential(fallbackName)
    this._notifyAuth(true, r.data.token)
    wx.showToast({ title: '登录成功', icon: 'success' })
    // 紧凑小窗由主进程直接切到主窗口，别在小窗里再渲染一帧主界面残影；
    // 普通 /login（浏览器预览 / 兜底）仍按原契约 reLaunch 到 redirect。
    if (!this.data.compact) wx.reLaunch({ url: this.data.redirect || '/c2c' })
  },

  // 只把「账号名」留在本地，供下次一键点选；密码一律不进这个列表。
  _rememberRecent(name: string) {
    const clean = String(name || '').trim()
    if (!clean) return
    try {
      const raw = wx.getStorageSync(RECENT_KEY)
      const list = Array.isArray(raw) ? raw.filter(x => typeof x === 'string' && x.trim()) : []
      const next = [clean].concat(list.filter(x => x !== clean)).slice(0, 5)
      wx.setStorageSync(RECENT_KEY, next)
      this.setData({ recentUsers: next })
    } catch { /* 存储不可用不影响登录结果 */ }
  },

  // 勾选时通过主进程系统级加密保存；不勾选或保存失败都如实处理，绝不留明文。
  async _persistCredential(username: string) {
    const remember = !!this.data.remember
    try { wx.setStorageSync(CRED_KEY, remember) } catch { /* 忽略 */ }
    const api = credApi()
    if (!api) {
      if (remember) {
        try { wx.setStorageSync(CRED_KEY, false) } catch { /* 忽略 */ }
        this.setData({ remember: false, notice: '密码未保存：保存密码需要 BOTbuddy 桌面客户端（当前为浏览器预览）' })
        wx.showToast({ title: '密码未保存（非桌面客户端）', icon: 'none' })
      }
      return
    }
    if (!remember) {
      try { await api.credentialClear() } catch { /* 清除失败不强报，登录本身已成功 */ }
      return
    }
    let res: any
    try { res = await api.credentialSet({ username, password: String(this.data.password || '') }) }
    catch (e: any) { res = { ok: false, reason: String((e && e.message) || e) } }
    if (!res || !res.ok) {
      try { wx.setStorageSync(CRED_KEY, false) } catch { /* 忽略 */ }
      this.setData({ remember: false, notice: '密码未保存：' + String((res && res.reason) || '本机加密不可用') })
      wx.showToast({ title: '密码未保存', icon: 'none' })
    }
  },

  // ── 找回密码 ──
  async onRecoverCheck() {
    if (this.data.loading) return
    const username = this.data.recoverUsername.trim()
    if (!username) { wx.showToast({ title: '请输入要找回的账号', icon: 'none' }); return }
    if (!/^\S{3,32}$/.test(username)) {
      wx.showToast({ title: '账号需为 3-32 位且不含空格', icon: 'none' }); return
    }
    this.setData({ loading: true, notice: '', noticeType: 'info' })
    let r: any
    try {
      r = await call('auth/security_question', { username })
    } catch (err: any) {
      r = { ok: false, code: -1, message: '网络请求失败：' + String((err && err.message) || err) }
    }
    this.setData({ loading: false })
    if (!r || !r.ok) {
      this.setData({
        recoverChecked: false, recoverCheckedUsername: '',
        recoverHasSecurity: false, recoverQuestion: '',
        recoverAnswer: '', recoverPassword: '', recoverPassword2: '',
        notice: securityErrorMessage(r, '查询密保问题失败'), noticeType: 'err'
      })
      return
    }
    const dd = r.data || {}
    this.setData({
      recoverChecked: true,
      recoverCheckedUsername: username,
      recoverHasSecurity: !!dd.hasSecurity,
      recoverQuestion: String(dd.question || '')
    })
  },

  async onRecoverSubmit() {
    if (this.data.loading) return
    const d = this.data
    if (!d.recoverChecked) { wx.showToast({ title: '请先查询账号的密保问题', icon: 'none' }); return }
    const username = d.recoverUsername.trim()
    if (!username) { wx.showToast({ title: '请输入要找回的账号', icon: 'none' }); return }
    if (!/^\S{3,32}$/.test(username)) {
      wx.showToast({ title: '账号需为 3-32 位且不含空格', icon: 'none' }); return
    }
    // 查完 A 账号的密保问题、又把账号改成 B 再提交，等于拿 A 的答案去重置 B：
    // 必须重新查询，否则就是跨账号串号。夹具未设置该字段时按「未记录」放行（兼容旧状态）。
    if (d.recoverCheckedUsername && d.recoverCheckedUsername !== username) {
      wx.showToast({ title: '账号已变更，请重新查询密保问题', icon: 'none' })
      this.setData({ recoverChecked: false, recoverHasSecurity: false, recoverQuestion: '', recoverAnswer: '', notice: '', noticeType: 'info' })
      return
    }
    if (d.recoverPassword.length < 6) { wx.showToast({ title: '新密码至少 6 位', icon: 'none' }); return }
    if (d.recoverPassword.length > 64) { wx.showToast({ title: '新密码最长 64 位', icon: 'none' }); return }
    if (d.recoverPassword !== d.recoverPassword2) { wx.showToast({ title: '两次新密码不一致', icon: 'none' }); return }
    if (d.recoverHasSecurity && d.recoverAnswer.trim().length > 80) {
      wx.showToast({ title: '密保答案最长 80 个字符', icon: 'none' }); return
    }

    if (!d.recoverHasSecurity) {
      // 本机重置不做云端身份校验，必须二次确认并把风险逐字说清
      const c = await wx.showModal({
        title: '本机重置密码',
        content: '该账号是升级前的老账号，未设置密保问题，无法自助验证身份。本机账号只存在这台电脑，继续将直接把该账号密码改为你输入的新密码（不验证原密码、不联网）。共用电脑请勿使用。',
        confirmText: '确认重置', cancelText: '返回'
      })
      if (!c || !c.confirm) return
    } else if (d.recoverAnswer.trim().length < 2) {
      wx.showToast({ title: '请填写密保答案', icon: 'none' }); return
    }

    this.setData({ loading: true, notice: '', noticeType: 'info' })
    let r: any
    try {
      r = d.recoverHasSecurity
        ? await call('auth/reset_by_security', { username, securityAnswer: d.recoverAnswer.trim(), password: d.recoverPassword })
        : await call('auth/reset_local', { username, password: d.recoverPassword, confirm: true })
    } catch (err: any) {
      r = { ok: false, code: -1, message: '网络请求失败：' + String((err && err.message) || err) }
    }
    this.setData({ loading: false })
    if (!r || !r.ok) {
      const tip = securityErrorMessage(r, '重置失败，请稍后再试')
      // 失败保留已填内容与查询状态，只把原因写进页面提示，不清空表单逼用户重填
      this.setData({ notice: tip, noticeType: 'err' })
      wx.showModal({ title: '重置失败', content: tip, showCancel: false })
      return
    }

    // 旧密码已失效：立刻清掉保存的密码，避免下次自动填错
    const api = credApi()
    if (api) { try { await api.credentialClear() } catch { /* 忽略 */ } }
    try { wx.setStorageSync(CRED_KEY, false) } catch { /* 忽略 */ }
    this.setData({
      tab: 'login', username, password: '', password2: '', remember: false,
      recoverChecked: false, recoverCheckedUsername: '', recoverHasSecurity: false, recoverQuestion: '',
      recoverAnswer: '', recoverPassword: '', recoverPassword2: '',
      notice: '密码已重置，请用新密码登录', noticeType: 'ok'
    })
    wx.showToast({ title: '密码已重置', icon: 'success' })
  },

  render(ctx: any) {
    const d = ctx.data
    const isReg = d.tab === 'register'
    const isRec = d.tab === 'recover'
    const initial = String(d.username || 'B').trim().slice(0, 1).toUpperCase()
    const recentOn = !isReg && d.recentOpen && d.recentUsers.length > 0
    return (
      <div className={'login-wrap' + (d.compact ? ' login-compact' : '')}>
        <div className="login-panel">
          {d.compact && <button className="login-close" onClick={ctx.onClose} aria-label="关闭登录窗口">×</button>}
          <section className="login-main">
            <div className="login-logo" aria-hidden="true">BOTbuddy</div>
            <h2>BOTbuddy 智能工作平台</h2>

            {!isRec && (
              <div className="seg tab">
                <span className={'seg-item ' + (!isReg ? 'on' : '')} data-tab="login" onClick={ctx.onTab}>账密登录</span>
                <span className={'seg-item ' + (isReg ? 'on' : '')} data-tab="register" onClick={ctx.onTab}>注册账号</span>
              </div>
            )}

            {isRec ? (
              <div className="login-recover">
                <div className="login-subtitle">找回密码</div>
                <div className="login-field">
                  <span className="login-field-ico" aria-hidden="true">{ICON_USER}</span>
                  <input className="input" placeholder="要找回的账号" value={d.recoverUsername} onChange={ctx.onRecoverUsername} />
                </div>
                <button className="btn ghost login-check" disabled={d.loading} onClick={ctx.onRecoverCheck}>查询密保问题</button>

                {d.recoverChecked && d.recoverHasSecurity && (
                  <div className="login-question">密保问题：{d.recoverQuestion}</div>
                )}
                {d.recoverChecked && d.recoverHasSecurity && (
                  <div className="login-field">
                    <span className="login-field-ico" aria-hidden="true">{ICON_KEY}</span>
                    <input className="input" placeholder="密保答案" value={d.recoverAnswer} onChange={ctx.onRecoverAnswer} />
                  </div>
                )}
                {d.recoverChecked && !d.recoverHasSecurity && (
                  <div className="login-warn">该账号未设置密保问题（升级前的老账号）。本机账号只存这台电脑，可用「本机重置」直接设置新密码；共用电脑请勿使用。</div>
                )}

                {d.recoverChecked && (
                  <React.Fragment>
                    <div className="login-field">
                      <span className="login-field-ico" aria-hidden="true">{ICON_LOCK}</span>
                      <input className="input" type="password" placeholder="新密码（至少 6 位）" value={d.recoverPassword} onChange={ctx.onRecoverPassword} />
                    </div>
                    <div className="login-field">
                      <span className="login-field-ico" aria-hidden="true">{ICON_LOCK}</span>
                      <input className="input" type="password" placeholder="确认新密码" value={d.recoverPassword2} onChange={ctx.onRecoverPassword2} />
                    </div>
                    <button className="btn submit" disabled={d.loading} onClick={ctx.onRecoverSubmit}>
                      {d.loading ? '处理中…' : (d.recoverHasSecurity ? '重置密码' : '本机重置密码')}
                    </button>
                  </React.Fragment>
                )}
                <button className="login-link login-back" onClick={ctx.onBackLogin}>← 返回登录</button>
              </div>
            ) : (
              <React.Fragment>
                <div className={'login-field' + (recentOn ? ' is-open' : '')}>
                  <span className="login-avatar" aria-hidden="true">{initial}</span>
                  <input className="input" placeholder={isReg ? '账号（3-32 位，不含空格）' : '账号'} value={d.username} onChange={ctx.onUsername} />
                  {!isReg && d.recentUsers.length > 0 && (
                    <button className="login-field-more" onClick={ctx.onToggleRecent} aria-label="选择最近登录账号">⌄</button>
                  )}
                  {recentOn && (
                    <div className="login-recent">
                      <div className="login-recent-title">最近登录的账号</div>
                      {d.recentUsers.map((u: string) => (
                        <button className="login-recent-item" key={u} data-name={u} onClick={ctx.onPickRecent}>
                          <span className="login-recent-avatar">{String(u).slice(0, 1).toUpperCase()}</span>{u}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="login-field">
                  <span className="login-field-ico" aria-hidden="true">{ICON_LOCK}</span>
                  <input className="input" type="password" placeholder="密码" value={d.password} onChange={ctx.onPassword} />
                  {!isReg && <button className="login-field-link" onClick={ctx.onGoRecover}>忘记密码？</button>}
                </div>

                {isReg && (
                  <React.Fragment>
                    <div className="login-field">
                      <span className="login-field-ico" aria-hidden="true">{ICON_LOCK}</span>
                      <input className="input" type="password" placeholder="确认密码" value={d.password2} onChange={ctx.onPassword2} />
                    </div>
                    <div className="login-field">
                      <span className="login-field-ico" aria-hidden="true">{ICON_HELP}</span>
                      <input className="input" list="login-security-questions" placeholder="密保问题（用于找回密码）" value={d.securityQuestion} onChange={ctx.onSecurityQuestion} />
                      <datalist id="login-security-questions">
                        {SECURITY_QUESTIONS.map(q => <option key={q} value={q} />)}
                      </datalist>
                    </div>
                    <div className="login-field">
                      <span className="login-field-ico" aria-hidden="true">{ICON_KEY}</span>
                      <input className="input" placeholder="密保答案（至少 2 个字）" value={d.securityAnswer} onChange={ctx.onSecurityAnswer} />
                    </div>
                    <div className="login-note">密保问题只用于本机找回密码；答案加盐哈希保存，不存明文。</div>
                  </React.Fragment>
                )}

                {!isReg && (
                  <div className="login-row login-options">
                    <label className="login-remember">
                      <input type="checkbox" checked={d.remember} onChange={ctx.onRemember} /> 记住密码
                    </label>
                    <span className="login-secure-note">密码经系统加密后仅存本机</span>
                  </div>
                )}

                <button className="btn submit" disabled={d.loading} onClick={ctx.onSubmit}>
                  {d.loading ? '处理中…' : (isReg ? '注册并登录' : '登录')}
                </button>
              </React.Fragment>
            )}

            {d.notice && <div className={'login-notice ' + (d.noticeType === 'err' ? 'err' : (d.noticeType === 'ok' ? 'ok' : ''))}>{d.notice}</div>}

            <div className="login-agree">本机账号体系 · 账号与数据仅保存在这台电脑</div>
            <p className="login-hint">
              {isRec
                ? '重置成功后请用新密码登录；已保存的旧密码会自动清除'
                : (isReg ? '注册后直接登录；机器人请在「设置」里填入真实 AppID' : '本机演示账号 admin，初始密码 admin123；也可直接注册新账号')}
            </p>
          </section>
        </div>

        {recentOn && <button className="login-recent-mask" onClick={ctx.onCloseRecent} aria-label="关闭最近账号列表" />}
      </div>
    )
  }
})
