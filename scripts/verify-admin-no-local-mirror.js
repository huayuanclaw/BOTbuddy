#!/usr/bin/env node
/**
 * 守卫：命令库「云端按需拉取」瘦包（2026-11）
 *
 * 背景：admin 页曾随包携带 328KB 静态镜像 admin-cmd-modules.js（由 gen_command_mirror.py
 *       从 qq_bot 源码 COMMAND_DEFS 生成），仅 local / merged 模式用作基线。
 *       现改为 command/list 一次返回 modules（完整）与 builtinModules（内置基线，零 DB），
 *       三种模式均云端按需渲染，成功响应写入本地缓存以保留断网降级能力。
 *       本守卫防止：① 328KB 镜像文件被重新加回包内；② 客户端残留对包内镜像的引用；
 *       ③ 云端忘记返回内置基线。
 *
 * 用法：node scripts/verify-admin-no-local-mirror.js      EXIT 0 = 全通过
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const ADMIN_JS = path.join(ROOT, 'miniprogram', 'pages', 'admin', 'admin.js')
const API_JS = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')
const MIRROR = path.join(ROOT, 'miniprogram', 'pages', 'admin', 'admin-cmd-modules.js')

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)

/* ── A. 包内镜像文件必须已删除 ── */
sec('A. 包内镜像文件已删除（瘦包核心）')
ok(!fs.existsSync(MIRROR), 'admin-cmd-modules.js 不存在（328KB 静态镜像已从包内移除）')

/* ── B. 客户端无残留引用 ── */
sec('B. 客户端无残留引用')
const admin = fs.readFileSync(ADMIN_JS, 'utf8')
ok(!/require\(['"]\.\/admin-cmd-modules/.test(admin), "admin.js 不再 require('./admin-cmd-modules.js')（注释中的删除说明属正常）")
ok(!/_cmdModulesLocal\s*\(/.test(admin), 'admin.js 不再调用 _cmdModulesLocal()')
ok(!/_cmdModulesLocalCache/.test(admin), 'admin.js 不再定义 _cmdModulesLocalCache')
ok(!/_fallbackToLocal\s*\(/.test(admin), 'admin.js 不再调用 _fallbackToLocal()（已改为云端降级 _loadCmdFromCacheOrError）')
ok(/_renderCmdByMode\s*\(/.test(admin), 'admin.js 存在 _renderCmdByMode（三模式统一渲染）')
ok(/cmdCatalogCache/.test(admin), 'admin.js 将成功响应写入本地缓存 cmdCatalogCache（断网降级）')

/* ── C. 云端返回内置基线 ── */
sec('C. 云端 command/list 返回内置基线（零 DB）')
const api = fs.readFileSync(API_JS, 'utf8')
ok(/function _buildBuiltinCatalog\s*\(/.test(api), 'qq-bot-api/index.js 定义 _buildBuiltinCatalog()（仅遍历 COMMAND_DEFS，零 DB）')
// _buildCommandCatalog 的返回对象应含 builtinModules
const m = api.match(/async function _buildCommandCatalog[\s\S]*?\n  return \{[^}]*\}/)
ok(!!m && /builtinModules/.test(m[0]), '_buildCommandCatalog 返回对象含 builtinModules')
// _buildStaticCatalog（DB 降级兜底）也应含 builtinModules
const s = api.match(/function _buildStaticCatalog[\s\S]*?\n  return \{[^}]*\}/)
ok(!!s && /builtinModules/.test(s[0]), '_buildStaticCatalog（DB 异常降级）同样返回 builtinModules')
ok(/handleCommandList[\s\S]*?_buildCommandCatalog/.test(api), 'handleCommandList 走 _buildCommandCatalog（baseline 随响应下发）')

/* ── 汇总 ── */
console.log('\n' + (fails === 0
  ? '✅ verify-admin-no-local-mirror：全部通过（命令库已云端按需拉取，包内不再携带 328KB 镜像）'
  : '❌ verify-admin-no-local-mirror：' + fails + ' 项失败'))
process.exit(fails === 0 ? 0 : 1)
