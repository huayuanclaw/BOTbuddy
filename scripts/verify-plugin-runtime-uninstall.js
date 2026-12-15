#!/usr/bin/env node
'use strict'
// 守卫：文件夹插件「卸载」真实删除能力（2026-11-09）。
//
// 真 require 运行时在临时目录真实删除子目录；越界 / 不存在防护；变异翻红。
// 绝不触碰真实 server/plugins：所有真删都在 os.tmpdir() 下的临时 root 进行。
// 铁律：删除前必须 PLUGIN_ID_RE 校验 + 路径越界校验；删除后必须确认目录确实消失。
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-runtime-uninstall.js
const fs = require('fs')
const path = require('path')
const os = require('os')
const ROOT = path.resolve(__dirname, '..')
const RT_PATH = path.join(ROOT, 'server', 'src', 'pluginRuntime.js')
const ACT_PATH = path.join(ROOT, 'server', 'src', 'actions', 'pluginRuntime.js')
const IDX_PATH = path.join(ROOT, 'server', 'src', 'actions', 'index.js')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 320))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const RT_SRC = fs.readFileSync(RT_PATH, 'utf8').replace(/\r\n/g, '\n')
const ACT_SRC = fs.readFileSync(ACT_PATH, 'utf8').replace(/\r\n/g, '\n')
const IDX_SRC = fs.readFileSync(IDX_PATH, 'utf8').replace(/\r\n/g, '\n')
const runtime = require(RT_PATH)

// 把变体源码用 new Function 重新执行，拿到 module.exports.uninstallPlugin（仅依赖 fs/path）。
// 注入 __dirname 是因为 runtime.js 顶层用 path.resolve(__dirname, ...) 计算 DEFAULT_ROOT。
function loadMutated(src) {
  const m = { exports: {} }
  const fn = new Function('module', 'exports', 'require', '__dirname', src)
  fn(m, m.exports, require, path.dirname(RT_PATH))
  return m.exports
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（导出 / 注册 / 门控 / 越界校验）')
ok('A1 运行时导出 uninstallPlugin', typeof runtime.uninstallPlugin === 'function')
ok('A2 卸载 action 注册且登录态门控（reg + guard(user) 门控）',
  ACT_SRC.indexOf("reg('plugin/runtime/uninstall'") >= 0 &&
  /reg\('plugin\/runtime\/uninstall'[\s\S]*?const g = guard\(user\); if \(g\) return g/.test(ACT_SRC))
ok("A3 卸载 action 不进 PUBLIC 入口（带引号形式不得出现）", IDX_SRC.indexOf("'plugin/runtime/uninstall'") < 0)
ok('A4 越界校验与真实删除原语齐全',
  RT_SRC.indexOf('PLUGIN_PATH_FORBIDDEN') >= 0 &&
  RT_SRC.indexOf('fs.rmSync') >= 0 &&
  RT_SRC.indexOf('startsWith(base + path.sep)') >= 0)

/* ═══════════ B. 运行时真删临时目录 ═══════════ */
section('B. 运行时真删临时目录（不碰真实 server/plugins）')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plg-uninst-'))
const base = path.join(tmp, 'plugins')
fs.mkdirSync(base, { recursive: true })
const id = 'demo-plugin'
const dir = path.join(base, id)
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'manifest.json'), '{}')
try {
  const r = runtime.uninstallPlugin(base, id)
  ok('B1 真实删除：目录被移除且返回 ok', r.ok === true && !fs.existsSync(dir))
  const r2 = runtime.uninstallPlugin(base, id)
  ok('B2 已删目录再删返回 PLUGIN_NOT_FOUND，不误删', r2.ok === false && /NOT_FOUND/.test((r2.error && r2.error.code) || ''))
  const r3 = runtime.uninstallPlugin(base, '../escape')
  ok('B3 非法 id（含 ..）被 PLUGIN_ID_INVALID 拒绝', r3.ok === false && /INVALID/.test((r3.error && r3.error.code) || ''))
  const r4 = runtime.uninstallPlugin(base, '/abs/x')
  ok('B4 绝对路径 id 被 PLUGIN_ID_INVALID 拒绝', r4.ok === false && /INVALID/.test((r4.error && r4.error.code) || ''))
  ok('B5 父目录 base 完好（未越界删除）', fs.existsSync(base))
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
}

/* ═══════════ M. 变异翻红 ═══════════ */
section('M. 变异（逐字替换后重编译真跑，必须翻红）')
{
  // M1：把「目录不存在」分支改成「返回成功」——卸载本应失败却成功，护栏失守。
  const a1 = "    return errorOf('PLUGIN_NOT_FOUND', '插件目录不存在，可能已被卸载: ' + id, id)"
  const b1 = "    return { ok: true, data: { id, removed: true } }"
  const m1 = RT_SRC.replace(a1, b1)
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'plg-uninst-m1-'))
  const base2 = path.join(tmp2, 'plugins'); fs.mkdirSync(base2, { recursive: true })
  let mr1 = null
  try { mr1 = loadMutated(m1).uninstallPlugin(base2, 'nope') } catch (e) { mr1 = { ok: false, error: { code: 'THROW' } } }
  ok('M1 把不存在目录当成功删除 → 判据翻红', m1 !== RT_SRC && mr1 && mr1.ok === true)
  try { fs.rmSync(tmp2, { recursive: true, force: true }) } catch (e) {}
}
{
  // M2：删掉「删除后存在性校验」整块——目录没真删也返回成功，假绿。
  const a2 = "  let stillThere = false\n  try { stillThere = fs.existsSync(dir) } catch (e) { stillThere = false }\n  if (stillThere) return errorOf('PLUGIN_UNINSTALL_FAILED', '删除后目录仍存在，卸载未完成', id)"
  const m2 = RT_SRC.replace(a2, '  /* no post-check */')
  ok('M2 移除删除后存在性校验 → 判据翻红', m2 !== RT_SRC && m2.indexOf('stillThere') < 0)
}

console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' 通过 / ' + fail + ' 失败')
if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
