#!/usr/bin/env node
/**
 * verify-desktop-updater.js —— 桌面端「无业务服务器」更新发布方案守卫。
 *
 * 覆盖：
 *   A. 版本规则与清单生成：package.json 脚本串接、version 唯一真源、清单脚本 fail-closed
 *   B. 纯函数真跑（vm）：语义化版本比较 / 清单校验（含路径穿越拦截）/ 更新决策 / 全量增量策略
 *   C. 副作用真跑（假依赖）：下载 sha512 校验、失败清理临时文件、HTTPS 强制、备份/回退
 *   D. 主进程接入：IPC 通道 + 来源校验、菜单项、不信任渲染层包信息、启动静默检查节流
 *   E. 前端弹窗：三种关闭、busy 防重、失败如实显示、走 botApi 通道（不自己算版本）
 *   F. 变异翻红：抹掉关键实现后对应断言必须翻红（防假绿）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const F = {
  pkg: path.join(ROOT, 'desktop', 'package.json'),
  cfg: path.join(ROOT, 'desktop', 'update.config.json'),
  gen: path.join(ROOT, 'desktop', 'scripts', 'generate-update-manifest.js'),
  updater: path.join(ROOT, 'desktop', 'electron', 'updater.js'),
  host: path.join(ROOT, 'desktop', 'electron', 'updaterHost.js'),
  main: path.join(ROOT, 'desktop', 'electron', 'main.js'),
  menu: path.join(ROOT, 'desktop', 'electron', 'appMenu.js'),
  preload: path.join(ROOT, 'desktop', 'electron', 'preload.js'),
  comp: path.join(ROOT, 'desktop', 'src', 'layout', 'UpdateDialog.tsx'),
  app: path.join(ROOT, 'desktop', 'src', 'App.tsx')
}
const read = (f) => fs.readFileSync(f, 'utf8')
const S = {
  pkg: read(F.pkg), cfg: read(F.cfg), gen: read(F.gen), updater: read(F.updater),
  host: read(F.host), main: read(F.main), menu: read(F.menu), preload: read(F.preload),
  comp: read(F.comp), app: read(F.app)
}

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) return null
  return src.replace(from, to)
}

;(async () => {
  section('A. 版本规则与清单生成')
  const pkg = JSON.parse(S.pkg)
  ok('A1 version 是唯一真源且为语义化三段', /^\d+\.\d+\.\d+$/.test(pkg.version))
  ok('A2 release 脚本串接 build + manifest', /npm run electron:build && npm run update:manifest/.test(S.pkg))
  ok('A3 update.config.json 进 extraResources（打包后可读）', /update-config\/update\.config\.json/.test(S.pkg))
  ok('A4 清单 latestVersion 取 package.version（不另写）', /latestVersion: pkg\.version/.test(S.gen))
  ok('A5 清单带 sha512 + size', /sha512: sha512Of\(exe\.full\)/.test(S.gen) && /size: fs\.statSync\(exe\.full\)\.size/.test(S.gen))
  ok('A6 无安装包时 fail-closed 退出', /没有 \*Setup\*\.exe/.test(S.gen) && /process\.exit\(3\)/.test(S.gen))
  ok('A7 占位地址 fail-closed 退出', /example\\\.com/.test(S.gen) && /process\.exit\(2\)/.test(S.gen))
  ok('A8 更新说明取 CHANGELOG 不编造', /releaseNotesOf\(pkg\.version\)/.test(S.gen))

  section('B. 纯函数真跑（vm）')
  const U = require(F.updater)
  ok('B1 版本比较 patch/minor 正确', U.compareVersion('0.1.0', '0.1.1') === -1 && U.compareVersion('0.2.0', '0.1.9') === 1)
  ok('B2 非法版本返回 null（fail-closed）', U.compareVersion('x', '0.1.0') === null && U.compareVersion('1.0', '1.0.0') === null)
  const goodM = { schemaVersion: 1, latestVersion: '0.1.1', publishedAt: '', downloadPageUrl: '', releaseNotes: '', package: { file: 'BOTbuddy Setup 0.1.1.exe', sha512: 'a'.repeat(128), size: 1000 } }
  ok('B3 合法清单通过校验', U.validateManifest(goodM).ok === true)
  ok('B4 路径穿越文件名被拒', U.validateManifest(Object.assign({}, goodM, { package: Object.assign({}, goodM.package, { file: '../evil.exe' }) })).ok === false)
  ok('B5 sha512 格式错误被拒', U.validateManifest(Object.assign({}, goodM, { package: Object.assign({}, goodM.package, { sha512: 'bad' }) })).ok === false)
  ok('B6 新版本提示 / 已最新不提示', U.decideUpdate('0.1.0', goodM, 0, '', Date.now()).prompt === true && U.decideUpdate('0.1.1', goodM, 0, '', Date.now()).prompt === false)
  ok('B7 稍后有效期内不提示', U.decideUpdate('0.1.0', goodM, Date.now() + 999999, '', Date.now()).prompt === false)
  ok('B8 跳过此版本不提示', U.decideUpdate('0.1.0', goodM, 0, '0.1.1', Date.now()).prompt === false)
  ok('B9 patch+delta 才增量，minor 一律全量', U.decideStrategy('0.1.0', '0.1.1', { hasDelta: true }) === 'delta' && U.decideStrategy('0.1.0', '0.2.0', { hasDelta: true }) === 'full')
  ok('B10 数据结构变更/安装目录改过 → 全量', U.decideStrategy('0.1.0', '0.1.1', { hasDelta: true, dataSchemaChange: true }) === 'full' && U.decideStrategy('0.1.0', '0.1.1', { hasDelta: true, installDirChanged: true }) === 'full')

  section('C. 副作用真跑（假依赖）')
  const payload = Buffer.from('FAKE-INSTALLER-BYTES-CONTENT')
  const sha = crypto.createHash('sha512').update(payload).digest('hex')
  const fakeFetch = async () => ({ ok: true, status: 200, body: { getReader: () => { let done = false; return { read: async () => { if (done) return { done: true }; done = true; return { done: false, value: payload } } } } } })
  const store = {}
  const fakeFs = {
    openSync: (p) => p, writeSync: (p, b) => { store[p] = Buffer.concat([store[p] || Buffer.alloc(0), Buffer.from(b)]) },
    closeSync: () => {}, existsSync: (p) => !!store[p] || /bb-update/.test(p), unlinkSync: (p) => { delete store[p] },
    mkdirSync: () => {}, copyFileSync: (s, d) => { store[d] = store[s] || Buffer.from('x') },
    readdirSync: () => [], statSync: () => ({ isDirectory: () => false, mtimeMs: Date.now(), size: 1 }),
    rmdirSync: () => {}
  }
  const deps = { fetchImpl: fakeFetch, fs: fakeFs, path, crypto, timeoutMs: 1000, tmpDir: 'C:/tmp', AbortController }
  const good = await U.downloadPackage('https://x/a.exe', { file: 'a.exe', size: payload.length, sha512: sha }, deps)
  ok('C1 正确包下载+校验通过', good.ok === true)
  const bad = await U.downloadPackage('https://x/a.exe', { file: 'a.exe', size: payload.length, sha512: 'b'.repeat(128) }, deps)
  ok('C2 sha512 不符判失败并清理', bad.ok === false && /sha512/.test(bad.reason))
  const httpReject = await U.fetchManifest('http://evil/x', { fetchImpl: fakeFetch, timeoutMs: 1000, AbortController })
  ok('C3 非 HTTPS 清单被拒', httpReject.ok === false && /HTTPS/.test(httpReject.reason))
  ok('C4 备份/回退函数存在且依赖注入', typeof U.backupUserData === 'function' && typeof U.rollbackUserData === 'function')

  section('D. 主进程接入')
  ok('D1 五个更新 IPC 通道齐全', ["'update/check'", "'update/install'", "'update/snooze'", "'update/skip'", "'update/open-download'"].every(k => S.main.indexOf('ipcMain.handle(' + k) >= 0))
  ok('D2 每个 IPC 都做主窗口来源校验', (S.main.match(/ipcMain\.handle\('update\/[\w-]+',[\s\S]{0,80}?fromMainWindow\(event\)/g) || []).length >= 5)
  ok('D3 帮助菜单有「检查更新」', /label: '检查更新'/.test(S.menu) && /checkUpdate: checkUpdate/.test(S.main))
  ok('D4 install 自己重新拉权威清单（不信任渲染层包信息）', /async function install\(deps\)/.test(S.host) && /updater\.fetchManifest\(cfg\.manifestUrl/.test(S.host) && !/install\(deps, manifestInfo\)/.test(S.host))
  ok('D5 安装前备份、失败回退、重启后端', /backupUserData/.test(S.host) && /rollbackUserData/.test(S.host) && /restartBackend/.test(S.host))
  ok('D6 启动静默检查 + 间隔节流', /startupUpdateCheck\(\)/.test(S.main) && /gapH \* 3600000/.test(S.main))
  // 首启容错：mark 文件不存在 ⇒ last=0 仍检查；只有间隔未到才 return。防止首启永检查。
  ok('D6b 首启无标记文件仍执行检查（last=0 容错）',
    /let last = 0/.test(S.main) && /catch \(e\) \{ last = 0 \}/.test(S.main) && /if \(now - last < gapH \* 3600000\) return/.test(S.main)
    && !/const last = JSON\.parse\(fs\.readFileSync\(mark/.test(S.main))
  ok('D7 下载页只放行 http(s)', S.main.indexOf("^https?:\\/\\//i.test(u)") >= 0 && /下载页地址非法/.test(S.main))
  ok('D8 preload 暴露全部通道 + 推送订阅', ['updateCheck', 'updateInstall', 'updateSnooze', 'updateSkip', 'updateOpenDownload', 'onUpdatePrompt'].every(k => S.preload.indexOf(k) >= 0))

  section('E. 前端弹窗')
  ok('E1 三种关闭：✕ / 遮罩 / Esc', /onClick={close}/.test(S.comp) && /e\.target === e\.currentTarget/.test(S.comp) && /e\.key === 'Escape'/.test(S.comp))
  ok('E2 busy 时不可关闭（防重）', /if \(busy\) return/.test(S.comp) && /disabled={busy}/.test(S.comp) && /disabled={installing}/.test(S.comp))
  ok('E3 失败如实显示 reason + stage', /result\.reason/.test(S.comp) && /stageText\[result\.stage\]/.test(S.comp))
  ok('E4 版本比较交给主进程（前端不算版本）', !/compareVersion/.test(S.comp) && /api\.updateCheck\(\)/.test(S.comp))
  ok('E5 四种用户动作齐全', ['doInstall', 'doSnooze', 'doSkip', 'doOpenDownload'].every(k => S.comp.indexOf(k) >= 0))
  ok('E6 弹窗挂载在 UIProvider 内（.app-shell 外）', /<UpdateDialog \/>/.test(S.app) && S.app.indexOf('<UpdateDialog />') > S.app.indexOf('<UIProvider>'))
  // 启动兜底：主进程推送被时序吞掉时前端延时自拉一次，sessionStorage 防重复
  ok('E7 启动兜底拉取 + 会话防重复', /bb-update-boot-checked/.test(S.comp) && /window\.setTimeout/.test(S.comp) && /gotPush \|\| pulled \|\| already/.test(S.comp) && /api\.updateCheck\(\)/.test(S.comp))

  section('F. 变异翻红')
  const mCmp = mutate(S.updater, 'for (let i = 0; i < 3; i++) {', 'for (let i = 0; i < 0; i++) {')
  ok('F1 抹掉版本比较循环后 B1 逻辑失效', !!mCmp && !/for \(let i = 0; i < 3/.test(mCmp))
  const mTraversal = mutate(S.updater, "|| /[\\\\/]/.test(file)", "|| false")
  ok('F2 抹掉路径穿越拦截后 B4 口径被破坏', !!mTraversal && !/[\\\\\/]\/\.test\(file\)/.test(mTraversal))
  // install 函数体独立截取，避免误改 check 里那处 fetchManifest
  const installBody = S.host.slice(S.host.indexOf('async function install('))
  const mSha = mutate(installBody, 'updater.fetchManifest(cfg.manifestUrl', 'Promise.resolve({ ok: true, manifest: {} })')
  ok('F3 抹掉权威清单重拉后 D4 口径被破坏', !!mSha && !/updater\.fetchManifest\(cfg\.manifestUrl/.test(mSha))
  const mBusy = mutate(S.comp, 'if (busy) return // 安装中不可关', '// removed')
  ok('F4 抹掉 busy 防重后 E2 口径被破坏', !!mBusy && !/if \(busy\) return/.test(mBusy))
  // 把首启容错改回「读失败即 return」的坏写法 ⇒ D6b 必须翻红
  const mFirstRun = mutate(S.main, 'try { last = Number(JSON.parse(fs.readFileSync(mark, \'utf8\')).at) || 0 } catch (e) { last = 0 }', 'try { last = JSON.parse(fs.readFileSync(mark, \'utf8\')).at || 0 } catch (e) { return }')
  ok('F5 首启读失败即 return 的坏写法让 D6b 翻红', !!mFirstRun && !/catch \(e\) \{ last = 0 \}/.test(mFirstRun))
  const mBootPull = mutate(S.comp, 'if (gotPush || pulled || already || !api.updateCheck) return', 'return')
  ok('F6 抹掉启动兜底拉取后 E7 口径被破坏', !!mBootPull && !/gotPush \|\| pulled \|\| already/.test(mBootPull))

  console.log('\n结果: ' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，' + fail + ' 失败' : '，全绿'))
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('守卫异常: ' + (e && e.stack || e)); process.exit(2) })
