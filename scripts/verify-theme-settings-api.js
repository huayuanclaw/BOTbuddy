/**
 * verify-theme-settings-api.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：主题设置页的 API 宿主必须真实存在（2026-10-22 线上 TypeError 修复）。
 *
 * 事故原样（真机/开发者工具控制台）：
 *   [主题设置] 调用 app.switchTheme: cyan
 *   TypeError: app.switchTheme is not a function
 *     at switchTheme (subpackages/huahua/user/themeSettings/themeSettings.js:455)
 *
 * 根因：该页从原「花园小助手」项目移植时，把主题能力当成挂在 app 上，
 *   写了 4 处 `app.switchTheme(...)` / `app.resetToSeasonalTheme()` /
 *   `app.registerCustomTheme(...)`，主包 app.js 一个都没有实现：
 *     · 3 处 switchTheme + 1 处 resetToSeasonalTheme ⇒ **直接 TypeError**，切主题必崩；
 *     · registerCustomTheme 有 `if (app.xxx)` 守卫 ⇒ 静默跳过，自定义主题只进 storage
 *       不进 ThemeColors，紧随其后的自动切换报「主题不存在」。
 *   而颜色主题的真实宿主是子包 utils/themeManager.js（方法名 resetToSeasonal，
 *   返回结构 { success, theme, themeInfo, message } 与本页期望完全一致）。
 *   `app.setThemeMode(mode)` 确实是主包的职责（明/暗模式）但也没实现 ⇒ 一并补上。
 *
 * 验证方式（6 组）：
 *   A. 反向锁：themeSettings.js 不再出现 app.switchTheme / app.resetToSeasonalTheme /
 *      app.registerCustomTheme（剔注释后扫 + 探测器正对照自证）。
 *   B. 正向：改调 ThemeManager.switchTheme / resetToSeasonal / registerCustomTheme，
 *      且返回结构三字段仍被消费（契约不能悄悄改）。
 *   C. app.js：定义 setThemeMode(mode) + _applyTheme 写 themeModeClass
 *      + 广播/注入两处下发（子包 themeMixin 读 globalData.themeModeClass，此前从未被写入）。
 *   D. 行为：vm 真跑 setThemeMode 四用例（light/dark/system/非法值）。
 *   E. 三份 themeManager 同源（md5 一致）且各自定义 registerCustomTheme。
 *   F. 行为：require 真跑 registerCustomTheme 两用例（正常注册 / 参数缺失）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const crypto = require('crypto')

const MP = path.resolve(__dirname, '../miniprogram')
const APP_JS = path.join(MP, 'app.js')
const TS_JS = path.join(MP, 'subpackages/huahua/user/themeSettings/themeSettings.js')
const TM_DIRS = ['huahua', 'garden', 'flowerAdmin']
const TM_PATHS = TM_DIRS.map(d => path.join(MP, 'subpackages', d, 'utils/themeManager.js'))

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

function extractFnBody(src, name) {
  const re = new RegExp('[^\\w.$]' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

const appSrc = fs.readFileSync(APP_JS, 'utf8')
const tsSrc = fs.readFileSync(TS_JS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 反向锁：主题设置页不得再调主包不存在的 app.* 主题方法')
const tsCode = stripComments(tsSrc)
assert(tsSrc.length - tsCode.length > 100 && tsCode.length > 3000,
  '自证：剔注释生效（原文 ' + tsSrc.length + ' → 剔后 ' + tsCode.length + '，防「剔太狠恒真」）')
const GHOST = /\bapp\.(switchTheme|resetToSeasonalTheme|registerCustomTheme|applyTheme)\s*\(/g
const ghosts = tsCode.match(GHOST) || []
assert(ghosts.length === 0, 'themeSettings.js 零处幻觉 API 调用（实际 ' + ghosts.length + '：' + ghosts.join(',') + '）')
// 探测器正对照：对事故原样字符串必须命中（防正则写错导致上面恒绿）
assert(/\bapp\.(switchTheme|resetToSeasonalTheme|registerCustomTheme|applyTheme)\s*\(/.test('const r = app.switchTheme(themeKey)'),
  '自证：幻觉 API 探测器对事故原样代码返回 true')

// ═══════════════════════════════════════════════════════════════
console.log('B. 正向：改调子包 ThemeManager + 返回结构契约不变')
const swHits = (tsCode.match(/ThemeManager\.switchTheme\s*\(/g) || []).length
assert(swHits >= 3, 'ThemeManager.switchTheme 至少 3 处调用（切换 / 关闭自动切换回滚 / 重置默认，实际 ' + swHits + '）')
assert(/ThemeManager\.resetToSeasonal\s*\(/.test(tsCode),
  'ThemeManager.resetToSeasonal() 生效（原写 app.resetToSeasonalTheme，方法名也跟着错）')
assert(/ThemeManager\.registerCustomTheme\s*\(/.test(tsCode),
  'ThemeManager.registerCustomTheme() 生效（原 if(app.registerCustomTheme) 静默跳过）')
assert(/result\.success/.test(tsCode) && /result\.themeInfo/.test(tsCode),
  '仍消费 result.success / result.themeInfo（ThemeManager 返回结构契约）')
assert(/ThemeManager\.ThemeColors\[themeKey\]/.test(tsCode),
  'switchTheme 前置校验仍读 ThemeManager.ThemeColors[themeKey]（宿主一致，校验才有效）')

// ═══════════════════════════════════════════════════════════════
console.log('C. app.js：补齐 setThemeMode + themeModeClass 全局维护')
const appCode = stripComments(appSrc)
assert(/^\s{2}setThemeMode\s*\(mode\)\s*\{/m.test(appCode),
  'app.js 定义公开 setThemeMode(mode)（页面 L259 一直调它，此前不存在 ⇒ 必然 TypeError）')
assert(/globalData\.themeModeClass\s*=/.test(appCode),
  'app.js 写入 globalData.themeModeClass（子包 themeMixin / themeSettings 都读它）')
assert(/theme-light/.test(appCode) && /theme-dark/.test(appCode),
  '_applyTheme 产出 theme-light / theme-dark 两个类名（与页面根视图 class 契约一致）')
assert((appCode.match(/themeModeClass/g) || []).length >= 3,
  'themeModeClass 至少 3 处（_applyTheme 写入 + 广播下发 + onLoad 注入，实际 ' +
  (appCode.match(/themeModeClass/g) || []).length + '）')
assert(/p\.setData\(\{[^}]*themeModeClass/.test(appCode),
  '_broadcastAppearance 把 themeModeClass 广播到所有已打开页（不必 reLaunch 才生效）')

// ═══════════════════════════════════════════════════════════════
console.log('D. 行为：vm 真跑 setThemeMode 四用例')
const applyBody = extractFnBody(appSrc, '_applyTheme')
const setBody = extractFnBody(appSrc, 'setThemeMode')
assert(!!applyBody && !!setBody, '能提取 _applyTheme / setThemeMode 函数体（大括号配平）')
if (applyBody && setBody) {
  const makeCtx = () => {
    const ctx = {
      globalData: { themeMode: 'system', fontScaleIndex: 0, fontFamilyIndex: 0 },
      _systemIsLight() { return true },
      _broadcastAppearance() { this._broadcast = (this._broadcast || 0) + 1 },
      _setAppearance(mode) {
        this.globalData.themeMode = mode
        this._applyTheme()
        this._broadcastAppearance()
      }
    }
    ctx._applyTheme = vm.runInNewContext('(function () ' + applyBody + ')', {})
    ctx.setThemeMode = vm.runInNewContext('(function (mode) ' + setBody + ')', {})
    return ctx
  }
  {
    const ctx = makeCtx()
    const cls = ctx.setThemeMode('light')
    assert(cls === 'theme-light', 'vm 真跑：setThemeMode("light") → "theme-light"（实际 ' + JSON.stringify(cls) + '）')
    assert(ctx.globalData.themeMode === 'light', 'vm 真跑：light 已写进 globalData.themeMode')
    assert(ctx.globalData.themeModeClass === 'theme-light', 'vm 真跑：globalData.themeModeClass 同步')
    assert(ctx._broadcast === 1, 'vm 真跑：light 触发一次全局广播（其他页立即变浅色）')
  }
  {
    const ctx = makeCtx()
    const cls = ctx.setThemeMode('dark')
    assert(cls === 'theme-dark', 'vm 真跑：setThemeMode("dark") → "theme-dark"（实际 ' + JSON.stringify(cls) + '）')
    assert(ctx.globalData.isLight === false, 'vm 真跑：dark ⇒ isLight === false（rootClass 不加 day）')
  }
  {
    const ctx = makeCtx()
    const cls = ctx.setThemeMode('system')
    assert(cls === '', 'vm 真跑：setThemeMode("system") → ""（交给 @media，不硬挂牌）')
    assert(ctx.globalData.systemLight === true, 'vm 真跑：system 模式仍记录系统当前亮暗（供页面展示）')
  }
  {
    const ctx = makeCtx()
    ctx.globalData.themeMode = 'dark'
    ctx._applyTheme()
    const before = ctx.globalData.themeMode
    const cls = ctx.setThemeMode('bogus')
    assert(ctx.globalData.themeMode === before, 'vm 真跑：非法模式不改偏好（fail-safe，不抛错）')
    assert(cls === 'theme-dark', 'vm 真跑：非法模式返回当前类名而非崩溃（实际 ' + JSON.stringify(cls) + '）')
    assert(!ctx._broadcast, 'vm 真跑：非法模式不触发广播（不制造无意义重渲染）')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('E. 三份 themeManager 同源 + 各自实现 registerCustomTheme')
const md5s = TM_PATHS.map(p => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex'))
assert(new Set(md5s).size === 1,
  'huahua / garden / flowerAdmin 三份 themeManager.js 字节一致（同源，实际 md5 ' + md5s[0].slice(0, 8) + '…）')
TM_PATHS.forEach((p, i) => {
  const src = fs.readFileSync(p, 'utf8')
  assert(/^\s{2}registerCustomTheme\s*\(themeKey,\s*themeConfig\)\s*\{/m.test(src),
    TM_DIRS[i] + '/themeManager.js 定义 registerCustomTheme(themeKey, themeConfig)')
})

// ═══════════════════════════════════════════════════════════════
console.log('F. 行为：require 真跑 registerCustomTheme 两用例')
// 模块内方法用到 wx（storage），Node 里给个最小 mock
const store = {}
global.wx = {
  setStorageSync(k, v) { store[k] = v },
  getStorageSync(k) { return store[k] === undefined ? '' : store[k] },
  removeStorageSync(k) { delete store[k] }
}
const TM = require(TM_PATHS[0])
assert(typeof TM.registerCustomTheme === 'function', 'require 后 ThemeManager.registerCustomTheme 可调用')
assert(!!TM.ThemeColors.default, '自证：ThemeColors.default 存在（继承基线可用）')
{
  const bad = TM.registerCustomTheme('', null)
  assert(bad && bad.success === false, 'vm 真跑：参数缺失 ⇒ { success:false }（不抛错）')
}
{
  const key = 'custom_1700000000000'
  const cfg = {
    name: '我的青蓝',
    icon: '🎨',
    colors: { primary: '#123456', secondary: '#00CED1', accent: '#123456' }
  }
  const r = TM.registerCustomTheme(key, cfg)
  assert(r && r.success === true && r.theme === key, 'vm 真跑：正常注册 ⇒ success:true 且 theme === 入参 key')
  assert(!!TM.ThemeColors[key], 'vm 真跑：ThemeColors 里真的多了该自定义主题（否则切过去必报「主题不存在」）')
  assert(TM.ThemeColors[key].primary === '#123456', 'vm 真跑：primary 采用用户自选色')
  assert(TM.ThemeColors[key].textPrimary === TM.ThemeColors.default.textPrimary,
    'vm 真跑：未提供的字段继承 default（文字色可读，不会黑底黑字）')
  assert(TM.currentTheme === key, 'vm 真跑：currentTheme 指向新主题')
  assert(store.app_theme === key, 'vm 真跑：app_theme 已持久化（下次冷启动可恢复）')
  assert(!!r.themeInfo && r.themeInfo.name === '我的青蓝', 'vm 真跑：返回 themeInfo.name 正确')
}

console.log('')
if (failures === 0) { console.log('✅ verify-theme-settings-api: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-theme-settings-api: ' + failures + ' 项失败'); process.exit(1) }
