// 取代小程序 utils/request.js：统一调用自托管后端 /api。
// 契约与云端保持一致：{ action, token, ...data } → 后端返回 { code, ok, message, data }。
import { getRouter } from '@/wx/bridge'

const API_BASE = (import.meta as any).env?.VITE_API_BASE || '/api'
const FILE_FALLBACK = 'http://127.0.0.1:3000/api' // file:// 下同源 /api 不存在
const CLOUD_FN = 'qq-bot-api' // 兼容旧常量名，桌面端实际是后端 action 分发

function getToken(): string {
  try { return localStorage.getItem('session_token') || '' } catch { return '' }
}
function setToken(t: string) { try { localStorage.setItem('session_token', t) } catch {} }
function clearSession() {
  try { localStorage.removeItem('session_token'); localStorage.removeItem('user_info') } catch {}
}

// 后端地址优先级：preload 注入（Electron）> 构建期 VITE_API_BASE > file:// 兜底 > 同源 /api
// 顺序不能反：Electron 打包后是 file:// 协议，同源 /api 会指向 file:///api 直接失败。
function apiUrl(): string {
  const injected = (window as any).botApi?.baseUrl
  if (typeof injected === 'string' && injected) return injected
  if (typeof location !== 'undefined' && location.protocol === 'file:') return FILE_FALLBACK
  return API_BASE
}

// 连接级失败（fetch 直接抛错）说明请求根本没到后端 —— 大概率是后端进程不在。
// 这时请主进程把后端拉起来再重试一次：这类重试不会造成重复写入（第一次没送达）。
async function reviveBackend(): Promise<boolean> {
  const fn = (window as any).botApi?.ensureBackend
  if (typeof fn !== 'function') return false
  try {
    const r = await fn()
    return !!(r && r.ok)
  } catch { return false }
}

// 「未知 action: xxx」不是代码写错，而是后端进程还在跑旧的 action 表：
// Node 不热加载，且后端是 detached 独立进程，关窗重开也不会换代码。
// 这里让渲染进程请求主进程安全换版；主进程守护在启动/每 20s 也会自动做。
// 🚨 绝不重放本次请求：写操作可能已送达，重放会造成重复写入。
// 「未知 action」自愈的限流状态。
// ⚠️ 旧实现用「永久 Set 只自愈一次」：一次瞬时 404（如后端正换版中）就会把该 action 毒死，
//    之后整个渲染进程会话里它再也不会重试 —— 用户只看到「操作未执行，请再点一次」却永远不成功。
//    现改为：按 action 记「最近一次尝试时间 + 连续失败次数」，瞬时失败只进冷却、冷却后重试；
//    只有连续失败达到上限才永久放弃（防止后端真缺该 action 时无限重启）。成功则清零失败计数。
const UPGRADED_AT = new Map<string, number>()      // action -> 最近一次自愈尝试时间
const UPGRADED_FAILS = new Map<string, number>()   // action -> 连续失败次数
let backendUpgradeAt = 0
let backendUpgradePromise: Promise<boolean> | null = null
const UPGRADE_COOLDOWN = 60000   // 同 action 两次自愈最小间隔（毫秒）
const UPGRADE_MAX_FAILS = 5      // 连续失败达到此数才永久放弃（瞬时 404 不会触发）

async function requestBackendUpgrade(action: string): Promise<boolean> {
  const fn = (window as any).botApi?.restartBackend
  if (typeof fn !== 'function') return false
  const last = UPGRADED_AT.get(action) || 0
  if (Date.now() - last < UPGRADE_COOLDOWN) return false
  if ((UPGRADED_FAILS.get(action) || 0) >= UPGRADE_MAX_FAILS) return false
  if (backendUpgradePromise) return backendUpgradePromise
  if (Date.now() - backendUpgradeAt < 30000) return false
  UPGRADED_AT.set(action, Date.now())
  backendUpgradeAt = Date.now()
  backendUpgradePromise = Promise.resolve()
    .then(() => fn())
    .then((r: any) => !!(r && r.ok))
    .catch(() => false)
    .then((done: boolean) => {
      backendUpgradePromise = null
      const f = UPGRADED_FAILS.get(action) || 0
      UPGRADED_FAILS.set(action, done ? 0 : f + 1)
      return done
    })
  return backendUpgradePromise
}

function post(bag: any, signal?: AbortSignal): Promise<Response> {
  return fetch(apiUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bag),
    // 可选 signal：AI 对话测试点「停止」时真断开请求（小程序只能靠后端写取消标志，
    // 桌面端 fetch 可直接 abort，既省上游资源也不用等后端轮询）。
    ...(signal ? { signal } : {})
  })
}

export async function call(action: string, data: Record<string, any> = {}, opts: { signal?: AbortSignal } = {}): Promise<any> {
  const payload: any = { ...data }
  const tk = getToken()
  if (tk) payload.token = tk
  const tkSnapshot = tk
  const bag = { action, ...payload }

  let result: any
  try {
    const res = await post(bag, opts.signal)
    result = await res.json().catch(() => ({}))
  } catch (err: any) {
    // 主动中断不是故障：绝不触发 reviveBackend（否则点「停止」会把后端重启一遍）
    if (opts.signal && opts.signal.aborted) {
      return { code: -1, ok: false, data: null, message: '已停止生成' }
    }
    if (await reviveBackend()) {
      try {
        const res2 = await post({ ...bag }, opts.signal)
        result = await res2.json().catch(() => ({}))
      } catch { result = null }
    } else { result = null }
    if (!result) {
      return {
        code: -1, ok: false, data: null,
        message: '网络请求失败：后端服务未运行（已尝试自动重启）。请点「重试」，或看 data\\backend-supervisor.log'
      }
    }
  }

  if (typeof result.ok === 'undefined') result.ok = (result.code === 0 || result.code === 200)

  // 登录态失效（仅认 401 / 明确的会话失效文案，沿用 request.js 铁律）
  if (_isSessionExpired(action, result)) {
    if (tkSnapshot !== getToken()) {
      // 旧会话迟到 401：忽略（用户已重新登录）
      result.__authHandled = true
      return result
    }
    clearSession()
    getRouter()?.onSessionExpired()
    result.__authHandled = true
    return result
  }

  // 404「未知 action」= 后端进程是旧版本。做一次用户可见的即时换版，
  // 但本次请求已失败、不重放，提示用户再点一次（callAuto 会把 message toast 出来）。
  const rawMsg = String((result && result.message) || '')
  if (result && result.code === 404 && rawMsg.indexOf('未知 action:') >= 0) {
    const upgraded = await requestBackendUpgrade(action)
    result.message = upgraded
      ? '后端已更新到当前代码并重启，刚才的操作未执行，请再点一次'
      : (rawMsg + '。后端仍是旧版本，请完全退出 BOTbuddy（托盘 → 退出）后重新打开')
  }
  return result
}

function _isSessionExpired(action: string, result: any): boolean {
  // 登出本身也在这个名单里：它返回 401 说明票本来就失效了，
  // 不该再触发一次「会话失效 → 清 token → 跳登录」的连锁（登出流程自己会跳）。
  // 🚨 找回密码的三个 action 必须在这里：auth/reset_by_security 用 401 表示「密保答案不正确」，
  //    那是业务错误不是会话失效；漏掉会被 _isSessionExpired 误判成登录过期并跳回登录页。
  const AUTH_FLOW = [
    'auth/login', 'auth/register', 'auth/qq_verify_login', 'auth/send_code', 'auth/reset_password', 'auth/logout',
    'auth/security_question', 'auth/reset_by_security', 'auth/reset_local'
  ]
  if (AUTH_FLOW.indexOf(action) >= 0) return false
  if (result && result.code === 401) return true
  const msg = String((result && result.message) || '')
  // 排除机器人/平台接口语境
  if (/access[_\s-]?token|bot[_\s-]?(token|secret)|api[_\s-]?permission|授权|接口权限/i.test(msg)) return false
  return /未登录|登录已过期|登录态(已)?(失效|过期|无效)|请重新登录|重新登录后重试/.test(msg)
}

export async function callWithLoading(action: string, data: any, title = '处理中...', opts: { mask?: boolean } = {}) {
  const ui = (window as any).__botUI
  const useMask = opts.mask !== false
  if (ui && useMask) ui.loading(true, title)
  try { return await call(action, data) }
  finally { if (ui && useMask) ui.loading(false) }
}

// 等价小程序 api.callAuto：带 loading 的写操作（自动弹「处理中」），出错自动 toast
// opts.mask=false：不弹全屏遮罩。聊天输入条这类「自己已有发送中状态、且要求不打断打字」的场景必须传它
// —— 发一条消息就盖一层全屏遮罩，既打断阅读也会把正在输入的焦点抢走。
export async function callAuto(action: string, data: any, title = '处理中...', opts: { mask?: boolean } = {}) {
  const ui = (window as any).__botUI
  const useMask = opts.mask !== false
  if (ui && useMask) ui.loading(true, title)
  try {
    const r = await call(action, data)
    if (!r.ok) {
      const msg = (r && r.message) ? r.message : '操作失败'
      // 🚨 必须是对象入参：bridge 的 toast 是 ({ title, icon }) => ...，
      //    传 (msg, 'none') 会被解构成 title=undefined ⇒ 弹出空白 toast（错误信息等于丢失）。
      if (ui) ui.toast({ title: msg, icon: 'none' })
    }
    return r
  } catch (e: any) {
    const msg = (e && e.message) ? e.message : '网络异常'
    if (ui) ui.toast({ title: msg, icon: 'none' })
    return { ok: false, code: -1, message: msg }
  } finally {
    if (ui && useMask) ui.loading(false)
  }
}

export const CLOUD_FN_NAME = CLOUD_FN
export { setToken, getToken, clearSession }
