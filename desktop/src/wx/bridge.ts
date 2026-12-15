// 桥接单例：wx 仿真层在调用时委托给 React 侧的路由/UI 实例。
// 这样 wx 对象本身不依赖 React，页面可在任意时刻 import。
export interface RouterBridge {
  navigate(opts: { url: string }): void
  redirect(opts: { url: string }): void
  reLaunch(opts: { url: string }): void
  back(opts?: { delta?: number }): void
  currentRoute(): string
  pushLoginFrom(url: string): void
  onSessionExpired(): void
}

export interface UIBridge {
  toast(opts: { title: string; icon?: string; duration?: number }): void
  modal(opts: { title?: string; content: string; showCancel?: boolean; confirmText?: string; cancelText?: string }): Promise<{ confirm: boolean }>
  loading(show: boolean, title?: string): void
  actionSheet(opts: { itemList: string[]; itemColor?: string }): Promise<{ tapIndex: number }>
  chooseImage(opts: { count?: number; sourceType?: string[] }): Promise<{ tempFiles: { path: string; base64?: string }[] }>
  previewImage(opts: { urls: string[]; current?: string }): void
}

let _router: RouterBridge | null = null
let _ui: UIBridge | null = null

export function setRouter(r: RouterBridge) { _router = r }
export function getRouter(): RouterBridge | null { return _router }
export function setUI(u: UIBridge) { _ui = u }
export function getUI(): UIBridge | null { return _ui }

// 未实现 API 的统一占位（便于 verify-wx-shim 统计覆盖）
export function stub(name: string) {
  return function (...args: any[]) {
    console.warn('[wx.stub] 未实现: wx.' + name, args)
  }
}
