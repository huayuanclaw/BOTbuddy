/**
 * verify-bot-gate-sync.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：修复「设置页已有当前激活机器人，业务页仍提示尚未绑定激活机器人」。
 *
 * A. 真源契约：botGate.ts 键名/事件/口径（hasBot，非 res.ok）
 * B. 纯函数真跑：读写落盘、广播、订阅/解绑、失败不编造
 * C. 接线：Guard 订阅式、App 口径、设置页增删切换后同步、旧守卫同批更新
 * D. 竞态真跑：首帧旧值 → 广播新值 → 横幅消失；未检查不误报
 * E. 变异翻红：改回静态快照 / bot.ok 口径 / 去广播 / 放宽校验 都必须翻红
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const LIB_TS = path.join(ROOT, 'desktop/src/lib/botGate.ts')
const ROUTER = path.join(ROOT, 'desktop/src/wx/router.tsx')
const APP = path.join(ROOT, 'desktop/src/App.tsx')
const SETTINGS = path.join(ROOT, 'desktop/src/pages/settings/Settings.page.tsx')
const P8 = path.join(ROOT, 'server/scripts/verify-p8-wiring.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.error('  ✗ ' + name + (extra ? ' → ' + extra : '')) }
}
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点未命中: ' + from.slice(0, 70))
  return src.replace(from, to)
}

const libSrc = fs.readFileSync(LIB_TS, 'utf8')
const routerSrc = fs.readFileSync(ROUTER, 'utf8')
const appSrc = fs.readFileSync(APP, 'utf8')
const setSrc = fs.readFileSync(SETTINGS, 'utf8')
const p8Src = fs.readFileSync(P8, 'utf8')

// ── A. 真源契约 ───────────────────────────────────────────────
console.log('A. 真源：统一门控模块')
ok('A0 真源文件存在且非空', libSrc.length > 1500)
ok('A1 沿用 bot_check_ok 键（兼容既有缓存/守卫）', /BOT_GATE_OK_KEY\s*=\s*'bot_check_ok'/.test(libSrc))
ok('A2 新增 checked 维度（未检查不误报）', /BOT_GATE_DONE_KEY\s*=\s*'bot_check_done'/.test(libSrc) && /checked:\s*boolean/.test(libSrc))
ok('A3 独立广播事件名', /BOT_GATE_EVENT\s*=\s*'botbuddy:bot-gate'/.test(libSrc))
ok('A4 口径以 data.hasBot 为准', /typeof d\.hasBot === 'boolean'\) return d\.hasBot/.test(libSrc) && !/return !!res\.ok/.test(libSrc))
ok('A5 响应异常返回 null（不编造成未绑定）', /res\.ok !== true/.test(libSrc))

// ── B. 纯函数真跑 ─────────────────────────────────────────────
console.log('B. 纯函数真跑：落盘 / 广播 / 订阅 / fail-closed')
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
function loadModule(src) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
  const store = {}
  const dispatched = []
  const listeners = []
  const sandbox = {
    exports: {},
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null },
      setItem(k, v) { store[k] = String(v) },
      removeItem(k) { delete store[k] }
    },
    window: {
      dispatchEvent(e) {
        dispatched.push(e && e.detail)
        for (const fn of listeners) fn()
      },
      addEventListener(t, fn) { if (t === 'botbuddy:bot-gate') listeners.push(fn) },
      removeEventListener(t, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1) }
    },
    CustomEvent: function (type, opt) { this.type = type; this.detail = opt && opt.detail }
  }
  vm.runInNewContext(js, sandbox)
  return { M: sandbox.exports, store, dispatched, listeners }
}
{
  const { M, store, dispatched } = loadModule(libSrc)
  const g0 = M.readBotGate()
  ok('B1 空存储 → checked=false（首帧不误报未绑定）', g0.checked === false && g0.hasBot === false)
  ok('B2 gateFromCheck hasBot=true → true', M.gateFromCheck({ ok: true, data: { hasBot: true } }) === true)
  ok('B3 gateFromCheck hasBot=false → false', M.gateFromCheck({ ok: true, data: { hasBot: false } }) === false)
  ok('B4 activeBot 兼容形状 → true', M.gateFromCheck({ ok: true, data: { activeBot: { isActive: true } } }) === true)
  ok('B5 ok:false 不编造 → null', M.gateFromCheck({ ok: false, data: { hasBot: true } }) === null)
  ok('B6 无 data 不编造 → null', M.gateFromCheck({ ok: true }) === null)
  ok('B7 null 响应不编造 → null', M.gateFromCheck(null) === null)

  const g1 = M.writeBotGate(true)
  ok('B8 写入已绑定 → ok=1/done=1 落盘', g1.hasBot === true && g1.checked === true &&
    store['bot_check_ok'] === '1' && store['bot_check_done'] === '1')
  ok('B9 写入即广播带新状态', dispatched.length === 1 && dispatched[0].hasBot === true)
  const g2 = M.readBotGate()
  ok('B10 回读与写入一致', g2.hasBot === true && g2.checked === true)

  let seen = null
  const un = M.subscribeBotGate((s) => { seen = s })
  M.writeBotGate(false)
  ok('B11 订阅者收到状态更新（竞态修复核心）', !!seen && seen.hasBot === false && seen.checked === true)
  un()
  seen = null
  M.writeBotGate(true)
  ok('B12 解绑后不再收到回调', seen === null)

  M.markBotGateUnchecked()
  ok('B13 检查失败清 done，不残留误报', M.readBotGate().checked === false &&
    Object.prototype.hasOwnProperty.call(store, 'bot_check_done') === false)
}

// ── C. 接线 ───────────────────────────────────────────────────
console.log('C. 接线：Guard / App / 设置页 / 旧守卫')
ok('C1 Guard 用 useState(readBotGate) 订阅式状态', /useState\(readBotGate\)/.test(routerSrc) && /subscribeBotGate\(setGate\)/.test(routerSrc))
ok('C2 Guard 要求「已检查且无机器人」才显示横幅', /gate\.checked && !gate\.hasBot/.test(routerSrc))
ok('C3 Guard 不再直读 bot_check_ok 一次性快照', !/getItem\('bot_check_ok'\)/.test(routerSrc))
ok('C4 App 用 gateFromCheck 解析 check 响应', /gateFromCheck\(bot\)/.test(appSrc))
ok('C5 App 检查失败走 markBotGateUnchecked', /markBotGateUnchecked\(\)/.test(appSrc))
ok('C6 App 不再用 bot.ok 三元口径写缓存', !/bot\.ok \? '1' : '0'/.test(appSrc))
ok('C7 设置页 loadBots 同步门控（覆盖增删/切换）', /import \{ writeBotGate \}/.test(setSrc) && /writeBotGate\(!!active\)/.test(setSrc))
ok('C8 P8 守卫同批改为新口径（不滞后翻红）', /writeBotGate\(/.test(p8Src) && /gateFromCheck\(bot\)/.test(p8Src))

// ── D. 竞态真跑 ───────────────────────────────────────────────
console.log('D. 竞态真跑：首帧旧值 → 广播 → 横幅消失')
const expr = (routerSrc.match(/const botGated = (needsBot && [^\n]+)/) || ['', ''])[1]
ok('D0 门控表达式提取成功', expr.length > 20, expr)
function gated(needsBot, gate) {
  return new Function('needsBot', 'gate', 'return (' + expr + ')')(needsBot, gate)
}
ok('D1 首帧残留旧值确实会显示横幅（复现原缺陷）', gated(true, { hasBot: false, checked: true }) === true)
ok('D2 check 广播后横幅立即消失（修复生效）', gated(true, { hasBot: true, checked: true }) === false)
ok('D3 未检查时不显示横幅（不误报）', gated(true, { hasBot: false, checked: false }) === false)
ok('D4 非机器人页面永不显示横幅', gated(false, { hasBot: false, checked: true }) === false)

// ── E. 变异翻红 ───────────────────────────────────────────────
console.log('E. 变异翻红')
const mC2 = mutate(routerSrc, 'const botGated = needsBot && gate.checked && !gate.hasBot',
  "const botGated = needsBot && localStorage.getItem('bot_check_ok') === '0'")
ok('M1 Guard 改回静态快照 → C2/C3 翻红',
  mC2 !== routerSrc && !/gate\.checked && !gate\.hasBot/.test(mC2) && /getItem\('bot_check_ok'\)/.test(mC2))

const mC4 = mutate(appSrc, 'gateFromCheck(bot)', 'bot.ok ? true : false')
ok('M2 App 改回 bot.ok 口径 → C4 翻红', mC4 !== appSrc && !/gateFromCheck\(bot\)/.test(mC4))

const mLib = mutate(libSrc,
  'window.dispatchEvent(new CustomEvent(BOT_GATE_EVENT, { detail: state }))', 'void 0')
const mb = loadModule(mLib)
let seen2 = null
mb.M.subscribeBotGate((s) => { seen2 = s })
mb.M.writeBotGate(true)
ok('M3 去掉广播 → 订阅者收不到更新（翻红）', seen2 === null)

const mLib2 = mutate(libSrc,
  'if (!res || res.ok !== true || !res.data) return null',
  'if (!res || !res.data) return null')
const mb2 = loadModule(mLib2)
ok('M4 放宽 ok 校验 → ok:false 被误判（翻红）',
  mb2.M.gateFromCheck({ ok: false, data: { hasBot: true } }) === true)

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
