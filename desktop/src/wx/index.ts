// ★ wx.* 仿真对象（迁移核心）
// 目标：让现有小程序页面的 wx.* 调用在桌面端有等价实现。
// 纯逻辑（storage/clipboard/theme）直接实现；导航/UI 委托给 React 侧单例（见 bridge.ts）。
import { getRouter, getUI, stub } from './bridge'
import { call as apiCall } from '@/lib/api'

function lsGet(k: string): any {
  try { const v = localStorage.getItem(k); return v == null ? undefined : JSON.parse(v) } catch { return undefined }
}
function lsSet(k: string, v: any) {
  try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)) } catch {}
}
function lsRemove(k: string) { try { localStorage.removeItem(k) } catch {} }

export const wx = {
  // ── 存储（等价 wx.getStorageSync/setStorageSync/removeStorageSync）──
  getStorageSync: lsGet,
  setStorageSync: lsSet,
  removeStorageSync: lsRemove,

  // ── 剪贴板 ──
  setClipboardData(opts: { data: string; success?: () => void; fail?: () => void }) {
    navigator.clipboard.writeText(opts.data).then(() => opts.success && opts.success()).catch(() => opts.fail && opts.fail())
  },
  getClipboardData(opts: { success?: (r: { data: string }) => void }) {
    navigator.clipboard.readText().then(t => opts.success && opts.success({ data: t }))
  },

  // ── 系统信息 / 主题（等价 getSystemInfoSync / getAppBaseInfo / onThemeChange）──
  getSystemInfoSync() {
    return {
      platform: 'windows',
      theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight
    }
  },
  getAppBaseInfo() {
    return { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }
  },
  getWindowInfo() {
    return { windowWidth: window.innerWidth, windowHeight: window.innerHeight, pixelRatio: window.devicePixelRatio || 1 }
  },
  onThemeChange(cb: (e: { theme: string }) => void) {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const handler = (e: MediaQueryListEvent) => cb({ theme: e.matches ? 'dark' : 'light' })
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  },

  // ── 导航（委托路由单例；等价 navigateTo/redirectTo/reLaunch/switchTab/navigateBack）──
  navigateTo(opts: { url: string }) { getRouter()?.navigate(opts) },
  redirectTo(opts: { url: string }) { getRouter()?.redirect(opts) },
  reLaunch(opts: { url: string }) { getRouter()?.reLaunch(opts) },
  switchTab(opts: { url: string }) { getRouter()?.navigate(opts) },
  navigateBack(opts?: { delta?: number }) { getRouter()?.back(opts) },

  // ── UI 反馈（委托 UI 单例；等价 showToast/showModal/showLoading/hideLoading/showActionSheet）──
  showToast(opts: { title: string; icon?: string; duration?: number }) { getUI()?.toast(opts) },
  showModal(opts: any) {
    return (getUI()?.modal(opts) || Promise.resolve({ confirm: false })) as Promise<any>
  },
  showLoading(opts: { title?: string }) { getUI()?.loading(true, opts && opts.title) },
  hideLoading() { getUI()?.loading(false) },
  hideToast() { /* 桌面 Toast 自动消失，无需实现 */ },
  showActionSheet(opts: { itemList: string[]; itemColor?: string }) {
    return (getUI()?.actionSheet(opts) || Promise.resolve({ tapIndex: -1 })) as Promise<any>
  },

  // ── 云函数（等价 wx.cloud.callFunction → 走自托管 /api）──
  cloud: {
    callFunction(opts: { name: string; data: any; success?: (r: any) => void; fail?: (e: any) => void }) {
      apiCall(opts.data && opts.data.action ? opts.data.action : opts.name, opts.data || {})
        .then(r => opts.success && opts.success({ result: r }))
        .catch(e => opts.fail && opts.fail(e))
    }
  },

  // ── 网络（等价 wx.request）──
  request(opts: any) {
    const { url, method = 'GET', data, header, success, fail } = opts
    fetch(url, { method, headers: header, body: data ? JSON.stringify(data) : undefined })
      .then(r => r.text().then(t => success && success({ statusCode: r.status, data: t })))
      .catch(e => fail && fail(e))
  },

  // ── 媒体（等价 chooseImage/chooseMedia/previewImage）──
  chooseImage(opts: any) { return (getUI()?.chooseImage(opts) || Promise.resolve({ tempFiles: [] })) as any },
  chooseMedia(opts: any) { return (getUI()?.chooseImage(opts) || Promise.resolve({ tempFiles: [] })) as any },
  previewImage(opts: { urls: string[]; current?: string }) { getUI()?.previewImage(opts) },

  // ── 音频（等价 createInnerAudioContext）──
  createInnerAudioContext() {
    let el: HTMLAudioElement | null = null
    return {
      src: '',
      play() { if (!el) el = new Audio(); el.src = this.src; el.play() },
      pause() { el && el.pause() },
      stop() { if (el) { el.pause(); el.currentTime = 0 } },
      destroy() { el = null },
      onError() {}, onEnded() {}, onPlay() {}, onPause() {}, onStop() {}
    }
  },

  // ── 振动（桌面不支持，安全降级）──
  vibrateShort() { if (navigator.vibrate) navigator.vibrate(15) },
  vibrateLong() { if (navigator.vibrate) navigator.vibrate(40) },

  // ── 占位：以下 API 在桌面端暂无需实现，统一 warn，便于守卫统计 ──
  createSelectorQuery: stub('createSelectorQuery'),
  pageScrollTo: stub('pageScrollTo'),
  getRecorderManager: stub('getRecorderManager'),
  requestAnimationFrame: (cb: any) => requestAnimationFrame(cb),
  stopPullDownRefresh: stub('stopPullDownRefresh'),
  setNavigationBarTitle: stub('setNavigationBarTitle'),
  shareFileMessage: stub('shareFileMessage'),
  saveFileToDisk: stub('saveFileToDisk'),
  getFileSystemManager: stub('getFileSystemManager'),
  getFileInfo: stub('getFileInfo'),
}

// 提供与小程序一致的全局别名
export function getApp(): any {
  return (window as any).__botApp || null
}
export function getCurrentPages(): any[] {
  return getRouter() ? [getRouter()!.currentRoute()] : []
}

export default wx
