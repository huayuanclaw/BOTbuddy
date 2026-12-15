'use strict'
// 更新引擎的主进程侧编排层：把真实 fs / https / shell / backend 注入 updater.js 的纯逻辑。
// main.js 只负责注册 IPC 与菜单，所有更新业务都在这里，便于守卫用假依赖真跑。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const updater = require('./updater')

// 备份白名单：用户数据（配置/凭据/数据库）都在 userData，绝不能被安装覆盖。
const BACKUP_NAMES = ['data', 'mongodb', 'desk-features.json', 'login-credential.bin']

function readConfig(deps) {
  const { fs, path, configPath } = deps
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    if (!cfg || !cfg.manifestUrl || /example\.com/.test(cfg.manifestUrl)) return null
    return cfg
  } catch (e) { return null }
}

// 稍后/跳过 的偏好文件（与登录凭据同目录，纯时间戳/版本串，无敏感信息）。
function prefsPath(deps) { return path.join(deps.userDataDir, 'update-prefs.json') }
function readPrefs(deps) {
  try { return JSON.parse(deps.fs.readFileSync(prefsPath(deps), 'utf8')) || {} } catch (e) { return {} }
}
function writePrefs(deps, data) {
  try { deps.fs.writeFileSync(prefsPath(deps), JSON.stringify(data || {}, null, 2), 'utf8'); return true }
  catch (e) { return false }
}

// 检查更新：拉清单 → 决策 → 返回给渲染层。全程 fail-closed。
async function check(deps) {
  const cfg = readConfig(deps)
  if (!cfg) return { ok: false, reason: '未配置更新地址（未启用自动更新）' }
  const fetched = await updater.fetchManifest(cfg.manifestUrl, {
    fetchImpl: deps.fetchImpl, AbortController: deps.AbortController, timeoutMs: 10000
  })
  if (!fetched.ok) return { ok: false, reason: fetched.reason }
  const m = fetched.manifest
  const prefs = readPrefs(deps)
  const decision = updater.decideUpdate(deps.currentVersion, m, prefs.snoozeUntil, prefs.skippedVersion, Date.now())
  const strategy = updater.decideStrategy(deps.currentVersion, m.latestVersion, {
    dataSchemaChange: !!m.dataSchemaChange, installDirChanged: !!prefs.installDirChanged, hasDelta: !!m.delta
  })
  return {
    ok: true,
    prompt: decision.prompt,
    reason: decision.reason,
    currentVersion: deps.currentVersion,
    latestVersion: m.latestVersion,
    releaseNotes: m.releaseNotes || '',
    downloadPageUrl: m.downloadPageUrl || cfg.downloadPageUrl || '',
    publishedAt: m.publishedAt || '',
    strategy,
    size: m.package.size,
    hasInstaller: !!deps.hasInstaller
  }
}

// 用户点「稍后」：24 小时内不再提示。
function snooze(deps, hours) {
  const prefs = readPrefs(deps)
  prefs.snoozeUntil = Date.now() + (Number(hours) > 0 ? Number(hours) : 24) * 3600000
  return { ok: writePrefs(deps, prefs), snoozeUntil: prefs.snoozeUntil }
}

// 用户点「跳过此版本」：记住版本号，不再提示该版本。
function skip(deps, version) {
  const prefs = readPrefs(deps)
  prefs.skippedVersion = String(version || '')
  // 新版发布后 compareVersion 变化，skipped 只对同版本生效，无需额外清理。
  return { ok: writePrefs(deps, prefs), skippedVersion: prefs.skippedVersion }
}

// 安装：重新拉权威清单 → 下载 → 校验 → 备份 → 停后端 → 拉起安装器。
// 🚨 不信任渲染层传来的任何包信息（版本/URL/sha512），一切以主进程重新拉取的清单为准，
//    否则前端被篡改就能让主进程下载并安装任意文件。前端只传一个「确认安装」信号。
async function install(deps) {
  const cfg = readConfig(deps)
  if (!cfg) return { ok: false, reason: '未配置更新地址', stage: 'config' }

  // 1) 重新拉取并校验权威清单
  const fetched = await updater.fetchManifest(cfg.manifestUrl, {
    fetchImpl: deps.fetchImpl, AbortController: deps.AbortController, timeoutMs: 10000
  })
  if (!fetched.ok) return { ok: false, reason: '安装前校验清单失败：' + fetched.reason, stage: 'manifest' }
  const m = fetched.manifest
  const cmp = updater.compareVersion(deps.currentVersion, m.latestVersion)
  if (cmp === null || cmp >= 0) return { ok: false, reason: '本地已是最新版本，无需安装', stage: 'uptodate' }

  // 2) 下载并校验安装包（文件名由清单给定，禁路径穿越已由 validateManifest 保证）
  const base = cfg.manifestUrl.replace(/\/[^/]*$/, '/')
  const url = base + encodeURIComponent(m.package.file)
  const dl = await updater.downloadPackage(url, m.package, {
    fetchImpl: deps.fetchImpl, AbortController: deps.AbortController, timeoutMs: 180000,
    fs: deps.fs, path, crypto, tmpDir: deps.userDataDir
  })
  if (!dl.ok) return { ok: false, reason: dl.reason, stage: 'download' }

  // 3) 校验通过后才备份用户数据（避免下载失败留一堆无用备份），失败即中止绝不裸装
  const backup = updater.backupUserData({
    fs: deps.fs, path,
    userDataDir: deps.userDataDir,
    backupRoot: path.join(deps.userDataDir, 'update-backups'),
    names: BACKUP_NAMES
  })
  if (!backup.ok) {
    try { deps.fs.unlinkSync(dl.tempPath) } catch (e) {}
    return { ok: false, reason: backup.reason, stage: 'backup' }
  }

  // 4) 停后端 → 交给安装器（真实进程由 main.js 注入的 spawnInstaller 执行）
  let stopped = false
  try { if (deps.stopBackend) { await deps.stopBackend(); stopped = true } } catch (e) {}
  let launched
  try {
    launched = await deps.spawnInstaller(dl.tempPath)
  } catch (e) {
    // 安装器拉起失败：回退用户数据 + 通知后端重启，保证旧版可继续用
    const rb = updater.rollbackUserData({
      fs: deps.fs, path, userDataDir: deps.userDataDir,
      backupRoot: path.join(deps.userDataDir, 'update-backups')
    })
    try { if (stopped && deps.restartBackend) await deps.restartBackend() } catch (e) {}
    return { ok: false, reason: '安装器启动失败：' + String(e && e.message || e), stage: 'install', rollback: rb, backupPath: backup.backupPath }
  }
  return { ok: true, launched: !!launched, version: m.latestVersion, backupPath: backup.backupPath, tempPath: dl.tempPath }
}

module.exports = { BACKUP_NAMES, readConfig, check, snooze, skip, install, readPrefs, writePrefs, prefsPath }
