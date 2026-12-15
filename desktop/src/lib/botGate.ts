// 桌面端「机器人绑定门控」统一真源。
//
// 历史缺陷（本次修复）：
//   1) Guard 只读 localStorage.bot_check_ok 的一次性快照，App 启动时才异步写一次；
//      首帧 Guard 先于写入渲染，读到上一次残留的 '0' 后路由不变就不再刷新，
//      于是「设置页明明有当前激活机器人，业务页却提示尚未绑定激活机器人」。
//   2) 写入口径误用 bot.ok（查询接口调用成功），而非 data.hasBot（确有激活机器人）。
//   3) 设置页 switch/add/delete 机器人后从不同步这个缓存，状态长期过期。
//
// 本模块把读写 / 广播 / 订阅 / 口径解析收敛到一处，供 App / Guard / Settings 共用。
// 注意：这只是「是否显示提示横幅」的 UI 状态，不是业务归属判权真源；
//       真正的归属仍由服务端按 botAppId 判定，本模块不参与任何鉴权。
export const BOT_GATE_OK_KEY = 'bot_check_ok'
export const BOT_GATE_DONE_KEY = 'bot_check_done'
export const BOT_GATE_AT_KEY = 'bot_check_at'
export const BOT_GATE_EVENT = 'botbuddy:bot-gate'

export interface BotGateState {
  hasBot: boolean
  // 是否已完成一次有效检查。未检查时不显示「未绑定」横幅，避免首帧误报；
  // 各页面本来就有空态，漏一次提示不会造成「全站空白却不知道原因」。
  checked: boolean
}

export function readBotGate(): BotGateState {
  try {
    return {
      hasBot: localStorage.getItem(BOT_GATE_OK_KEY) === '1',
      checked: localStorage.getItem(BOT_GATE_DONE_KEY) === '1'
    }
  } catch (_) {
    return { hasBot: false, checked: false }
  }
}

// 唯一写入口：口径必须是「确实有激活机器人」，不是「查询接口返回 ok」。
export function writeBotGate(hasBot: any): BotGateState {
  const v = !!hasBot
  try {
    localStorage.setItem(BOT_GATE_OK_KEY, v ? '1' : '0')
    localStorage.setItem(BOT_GATE_DONE_KEY, '1')
    localStorage.setItem(BOT_GATE_AT_KEY, String(Date.now()))
  } catch (_) { /* 隐私模式下忽略存储失败 */ }
  const state: BotGateState = { hasBot: v, checked: true }
  broadcast(state)
  return state
}

// 检查失败 / 尚未完成：标记「未确认」，不误报「未绑定」。
export function markBotGateUnchecked(): BotGateState {
  try { localStorage.removeItem(BOT_GATE_DONE_KEY) } catch (_) { /* 忽略 */ }
  const state: BotGateState = { hasBot: readBotGate().hasBot, checked: false }
  broadcast(state)
  return state
}

// mybot/check 响应 → 门控口径。
// 返回 null 只代表「响应异常/未确认」，由调用方走 markBotGateUnchecked，
// 绝不把网络失败编造成「未绑定机器人」。
export function gateFromCheck(res: any): boolean | null {
  if (!res || res.ok !== true || !res.data) return null
  const d: any = res.data
  if (typeof d.hasBot === 'boolean') return d.hasBot
  if (d.activeBot && typeof d.activeBot.isActive === 'boolean') return !!d.activeBot.isActive
  return null
}

// 订阅门控变化。一律从缓存回读，不信任外部 detail，避免两条状态真源。
export function subscribeBotGate(cb: (s: BotGateState) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = () => cb(readBotGate())
  window.addEventListener(BOT_GATE_EVENT, handler)
  return () => window.removeEventListener(BOT_GATE_EVENT, handler)
}

function broadcast(state: BotGateState) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(BOT_GATE_EVENT, { detail: state }))
}
