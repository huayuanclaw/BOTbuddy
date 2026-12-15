'use strict'
// 开机自启：Electron 官方 setLoginItemSettings 的可注入封装。
// ---------------------------------------------------------------------------
// 为什么封装：Electron 的 get/setLoginItemSettings 在不同平台行为不一致，
// 开发态(process.execPath=electron.exe)与打包态(getPath('exe')=安装后的 exe)路径不同。
// 直接裸调极易出现「开关显示已开启，开机却没启动」的假状态。
// 本模块把「算参数 → 写入 → 回读确认 → 返回真实状态」做成可注入 app 的纯逻辑，
// 守卫能在裸 Node 里用假 app 真跑，不写注册表、不误改用户机器。
//
// 铁律：
//   ① 写入后必须回读 getLoginItemSettings().openAtLogin 才报成功（fail-closed）。
//   ② Linux 上 Electron 不支持登录项，supported=false，界面如实提示，不假装成功。
//   ③ 开发态自启指向 electron.exe + <appDir>，与 launch 链路一致；打包态用安装 exe。

/** 平台是否支持登录项（Electron 只在 win32 / darwin 实现）。 */
function isSupported(platform) { return platform === 'win32' || platform === 'darwin' }

// ⚠️ 真源：Electron 新版本的 getLoginItemSettings() 返回结构已变。
// 实测（electron 38 / win32 / 开发态自定义 path）：
//   { launchItems:[{name,path,args,scope,enabled:true}], executableWillLaunchAtLogin:true, openAtLogin:false }
// 旧的 openAtLogin 在「自定义 path + args」场景下恒为 false，只读它会把"已写入成功"
// 误判成"系统拒绝"，用户越点越写、界面越显示失败——正是"开启不了"的根因。
// 判定顺序：launchItems 按 path 精确匹配 → executableWillLaunchAtLogin → openAtLogin（旧版兜底）。
function samePath(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '')
  return !!norm(a) && norm(a) === norm(b)
}

function readOpenAtLogin(read, ctx) {
  const r = read && typeof read === 'object' ? read : {}
  const c = ctx || {}
  const items = Array.isArray(r.launchItems) ? r.launchItems : []
  if (items.length && c.execPath) {
    const hit = items.find((it) => it && samePath(it.path, c.execPath))
    if (hit) return hit.enabled === true
  }
  if (typeof r.executableWillLaunchAtLogin === 'boolean') return r.executableWillLaunchAtLogin === true
  if (items.length) return items.some((it) => it && it.enabled === true && !c.execPath)
  return r.openAtLogin === true
}

/**
 * 计算 setLoginItemSettings 的参数。
 * @param {object} o { enabled, platform, packaged, execPath, appDir }
 * @returns {object} { supported, settings, reason }
 */
function buildLoginSettings(o) {
  const opt = o || {}
  const enabled = opt.enabled === true
  const platform = String(opt.platform || process.platform)
  if (!isSupported(platform)) {
    return {
      supported: false,
      settings: { openAtLogin: false },
      reason: '当前系统（' + platform + '）不支持开机自启，请改用系统自带的启动项管理'
    }
  }
  const packaged = opt.packaged === true
  const settings = { openAtLogin: enabled }
  if (!packaged) {
    // 开发态：electron.exe 需要显式带上应用目录参数，否则开机只起一个空 Electron。
    const execPath = String(opt.execPath || '')
    const appDir = String(opt.appDir || '')
    if (!execPath || !appDir) {
      return {
        supported: true, settings: { openAtLogin: false },
        reason: '开发态缺少 Electron 可执行文件 / 应用目录路径，未启用自启'
      }
    }
    settings.path = execPath
    settings.args = [appDir]
  }
  return { supported: true, settings, reason: '' }
}

/**
 * 写入并回读确认。app 可注入（守卫传假 app），不碰真实注册表。
 * @returns {Promise<{ok, enabled, supported, reason}>}
 */
function applyLoginItem(app, enabled, ctx) {
  const c = ctx || {}
  const platform = String(c.platform || (app && app.platform) || process.platform)
  const built = buildLoginSettings({
    enabled, platform,
    packaged: c.packaged === true,
    execPath: String(c.execPath || ''),
    appDir: String(c.appDir || '')
  })
  if (!built.supported) return { ok: false, enabled: false, supported: false, reason: built.reason }
  if (!app || typeof app.setLoginItemSettings !== 'function' || typeof app.getLoginItemSettings !== 'function') {
    return { ok: false, enabled: false, supported: true, reason: '当前环境未提供登录项接口（非桌面客户端）' }
  }
  try {
    app.setLoginItemSettings(built.settings)
    // 回读确认：写入不等于生效（权限 / 策略 / 企业管控都可能静默拒绝）。
    const read = app.getLoginItemSettings() || {}
    const actual = readOpenAtLogin(read, c)
    if (actual !== (enabled === true)) {
      return {
        ok: false, enabled: actual, supported: true,
        reason: enabled ? '系统未允许写入开机自启（可能被安全软件或组策略拦截）' : '系统仍保留开机自启，请检查启动项管理'
      }
    }
    return { ok: true, enabled: actual, supported: true, reason: '' }
  } catch (e) {
    return { ok: false, enabled: false, supported: true, reason: String((e && e.message) || e) }
  }
}

/** 只读当前自启状态（进设置页回显用），不写任何东西。 */
function readLoginItem(app, ctx) {
  const c = ctx || {}
  const platform = String(c.platform || (app && app.platform) || process.platform)
  if (!isSupported(platform)) {
    return { ok: true, enabled: false, supported: false, reason: '当前系统不支持开机自启' }
  }
  if (!app || typeof app.getLoginItemSettings !== 'function') {
    return { ok: false, enabled: false, supported: true, reason: '当前环境未提供登录项接口（非桌面客户端）' }
  }
  try {
    return { ok: true, enabled: readOpenAtLogin(app.getLoginItemSettings(), c), supported: true, reason: '' }
  } catch (e) {
    return { ok: false, enabled: false, supported: true, reason: String((e && e.message) || e) }
  }
}

module.exports = { isSupported, buildLoginSettings, applyLoginItem, readLoginItem, readOpenAtLogin }
