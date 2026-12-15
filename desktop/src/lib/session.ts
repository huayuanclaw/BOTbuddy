// 统一登出：服务端作废 token → 清本地 → 回登录页。
//
// 🚨 顺序不能反：先清 localStorage 就拿不到 token 去调 auth/logout，
//    结果只能是「本机忘了这张票」，而票在 7 天内仍然能调通所有需要登录的接口。
// 🚨 服务端注销失败也必须完成本地退出（用户点了退出就不能卡在登录态），
//    但要把「只退了本机」如实说出来，而不是假装成功。
import { call, clearSession, getToken } from './api'
import { getRouter, getUI } from '@/wx/bridge'

export interface LogoutResult {
  cancelled?: boolean
  revoked: boolean      // 服务端是否真的作废了该 token
  localOnly: boolean    // true = 只在本地退出，票还活着
  message: string
}

export async function logout(opts: { confirm?: boolean } = {}): Promise<LogoutResult> {
  const ui = getUI()

  if (opts.confirm !== false) {
    const r = ui
      ? await ui.modal({
          title: '退出登录',
          content: '退出后需要重新输入账号和密码。本机数据（机器人配置、订阅、日志）不会被删除。',
          showCancel: true,
          confirmText: '退出登录',
          cancelText: '取消'
        })
      : { confirm: true }
    if (!r || !r.confirm) return { cancelled: true, revoked: false, localOnly: false, message: '已取消' }
  }

  const hadToken = !!getToken()
  let res: any = null
  let err = ''
  if (hadToken) {
    try { res = await call('auth/logout', {}) } catch (e: any) { err = (e && e.message) || '请求失败' }
  }

  const revoked = !!(res && res.ok && res.data && res.data.revoked)
  clearSession()
  // 桌面端：通知主进程把带菜单的主窗口收起、显示紧凑登录小窗。
  // 非桌面预览没有该通道，静默跳过，登出流程照旧。
  const api: any = (typeof window !== 'undefined' ? (window as any).botApi : null)
  if (api && typeof api.authChanged === 'function') {
    try { api.authChanged(false) } catch { /* 浏览器预览无此通道 */ }
  }
  getRouter()?.reLaunch({ url: '/login' })

  let message: string
  if (!hadToken) message = '本地本来就没有登录凭证，已回到登录页'
  else if (revoked) message = '已退出登录，服务端令牌已作废'
  else if (res && res.ok && res.data && res.data.revoked === false) message = '已退出登录（' + (res.data.reason || '凭证本就无效') + '）'
  else message = '已在本机退出；服务端令牌未能作废：' + ((res && res.message) || err || '未知原因') + '，它会在有效期结束后自然失效'

  if (ui) ui.toast({ title: message, icon: revoked ? 'success' : 'none', duration: 2600 })
  return { revoked, localOnly: hadToken && !revoked, message }
}
