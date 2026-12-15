'use strict'
// 桌面端更新引擎（无业务服务器版）。
//
// 信源只有一个：软件平台静态目录上的 version.json（由 scripts/generate-update-manifest.js 生成）。
// 本文件分两层：
//   1) 纯函数层（compareVersion / validateManifest / decideUpdate / decideStrategy / verifySha512）
//      —— 不碰 fs / https / electron，守卫脚本可在裸 Node vm 里真跑 + 变异翻红。
//   2) 副作用层（fetchManifest / downloadPackage / installPackage / backupUserData）
//      —— 依赖全部函数参数注入，便于测试时替换假 fs / 假 http，主进程只注入真实现。
//
// 铁律：无清单 / 清单非法 / 校验失败 / 下载失败 —— 一律 fail-closed，如实返回失败，
//       绝不假装「已是最新」或编造版本号。

// ───────────────────────── 纯函数层 ─────────────────────────

// 版本号合法性：只接受 a.b.c 形式的三段数字（可带 -beta.1 预发布后缀，比较时忽略）。
function isValidVersion(v) {
  return typeof v === 'string' && /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(v.trim())
}

// 取版本主段 [major, minor, patch]，忽略预发布/构建元数据。
function coreOf(v) {
  return String(v).split(/[-+]/)[0].split('.').map(n => parseInt(n, 10) || 0)
}

// 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0。非法版本一律返回 null（fail-closed）。
function compareVersion(a, b) {
  if (!isValidVersion(a) || !isValidVersion(b)) return null
  const x = coreOf(a), y = coreOf(b)
  for (let i = 0; i < 3; i++) {
    if (x[i] > y[i]) return 1
    if (x[i] < y[i]) return -1
  }
  return 0
}

// 清单结构校验：任何字段缺失/类型错/文件名可疑都判非法（fail-closed）。
// 返回 { ok:true, manifest } 或 { ok:false, reason }。
function validateManifest(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: '清单不是对象' }
  if (raw.schemaVersion !== 1) return { ok: false, reason: '清单架构版本不支持' }
  if (!isValidVersion(raw.latestVersion)) return { ok: false, reason: '最新版本号非法' }
  if (!raw.package || typeof raw.package !== 'object') return { ok: false, reason: '清单缺少安装包信息' }
  const file = raw.package.file
  // 安装包文件名必须是纯文件名，禁路径穿越（../、盘符、分隔符）。
  if (typeof file !== 'string' || !/\.exe$/i.test(file) || /[\\/]/.test(file) || /^\.\./.test(file) || /[<>:"|?*]/.test(file)) {
    return { ok: false, reason: '安装包文件名非法' }
  }
  if (!/^[0-9a-f]{128}$/i.test(String(raw.package.sha512 || ''))) return { ok: false, reason: 'sha512 缺失或格式错误' }
  if (!(Number(raw.package.size) > 0)) return { ok: false, reason: '安装包大小非法' }
  return { ok: true, manifest: raw }
}

// 是否应当提示更新：纯决策。
// 入参：current 本地版本、manifest 已校验清单、snoozeUntil 稍后时间戳(ms)、skipped 跳过版本串、now 当前时间戳。
// 返回 { prompt:boolean, reason }。无新版本 / 被稍后 / 被跳过 都不提示。
function decideUpdate(current, manifest, snoozeUntil, skipped, now) {
  const c = compareVersion(current, manifest.latestVersion)
  if (c === null) return { prompt: false, reason: '版本号非法' }
  if (c >= 0) return { prompt: false, reason: '已是最新版本' }
  if (skipped && String(skipped) === String(manifest.latestVersion)) return { prompt: false, reason: '用户已跳过此版本' }
  if (Number(snoozeUntil) > 0 && Number(now) < Number(snoozeUntil)) return { prompt: false, reason: '稍后再说有效期内' }
  return { prompt: true, reason: '发现新版本' }
}

// 全量 / 增量策略：纯判断。
// 规则：跨 minor/major、数据结构变更、安装目录被改过、无增量包 —— 一律全量；
//       仅 patch 级且具备可信增量包且数据/目录未变 —— 才允许增量。
function decideStrategy(current, latest, opts) {
  const c = compareVersion(current, latest)
  if (c === null) return 'full'
  const o = opts || {}
  const x = coreOf(current), y = coreOf(latest)
  const minorOrMajorJump = x[0] !== y[0] || x[1] !== y[1]
  if (minorOrMajorJump) return 'full'
  if (o.dataSchemaChange) return 'full'
  if (o.installDirChanged) return 'full'
  if (!o.hasDelta) return 'full'
  return 'delta'
}

// sha512 校验（纯：给定 buffer 与期望 hex）。副作用层下载时按块喂给 crypto，这里提供整段校验供测试。
function verifySha512Buf(crypto, buffer, expectedHex) {
  const actual = crypto.createHash('sha512').update(buffer).digest('hex')
  return actual.toLowerCase() === String(expectedHex || '').toLowerCase()
}

// ───────────────────────── 副作用层 ─────────────────────────

// 拉取静态清单：HTTP(S) GET + 超时 + 大小上限，失败返回 fail-closed 结果。
async function fetchManifest(url, deps) {
  const { fetchImpl, timeoutMs } = deps
  const t = Number(timeoutMs) > 0 ? Number(timeoutMs) : 10000
  if (!/^https:\/\//i.test(String(url || ''))) return { ok: false, reason: '清单地址必须用 HTTPS' }
  const ctrl = deps.AbortController ? new deps.AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), t) : null
  try {
    const init = ctrl ? { signal: ctrl.signal } : {}
    const res = await fetchImpl(url, init)
    if (!res || !res.ok) return { ok: false, reason: '清单请求失败：HTTP ' + (res && res.status) }
    const text = await res.text()
    if (text.length > 1024 * 256) return { ok: false, reason: '清单过大' }
    let raw
    try { raw = JSON.parse(text) } catch (e) { return { ok: false, reason: '清单不是合法 JSON' } }
    return validateManifest(raw)
  } catch (e) {
    return { ok: false, reason: '清单请求异常：' + String(e && e.message || e) }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 下载安装包：流式写入临时文件 + 逐块算 sha512 + 的大小上限保护。
// 成功返回 { ok:true, tempPath, size, sha512 }，失败 fail-closed 并清理临时文件。
async function downloadPackage(url, expected, deps) {
  const { fetchImpl, fs, path, crypto, timeoutMs, tmpDir, AbortController } = deps
  if (!/^https:\/\//i.test(String(url || ''))) return { ok: false, reason: '下载地址必须用 HTTPS' }
  const t = Number(timeoutMs) > 0 ? Number(timeoutMs) : 180000
  const ctrl = AbortController ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), t) : null
  const tmp = path.join(tmpDir, 'bb-update-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.exe')
  let written = 0
  let success = false
  try {
    const res = await fetchImpl(url, ctrl ? { signal: ctrl.signal } : {})
    if (!res || !res.ok) return { ok: false, reason: '下载失败：HTTP ' + (res && res.status) }
    const hash = crypto.createHash('sha512')
    const fd = fs.openSync(tmp, 'w')
    try {
      const reader = res.body && res.body.getReader ? res.body.getReader() : null
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const buf = Buffer.from(value)
          written += buf.length
          if (written > Number(expected.size)) return { ok: false, reason: '下载体积超出清单声明' }
          hash.update(buf)
          fs.writeSync(fd, buf)
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer())
        written = buf.length
        if (written > Number(expected.size)) return { ok: false, reason: '下载体积超出清单声明' }
        hash.update(buf)
        fs.writeSync(fd, buf)
      }
    } finally { fs.closeSync(fd) }
    if (written !== Number(expected.size)) return { ok: false, reason: '下载大小与清单不符' }
    const sha = hash.digest('hex')
    if (sha.toLowerCase() !== String(expected.sha512).toLowerCase()) return { ok: false, reason: 'sha512 校验失败，已丢弃安装包' }
    success = true
    return { ok: true, tempPath: tmp, size: written, sha512: sha }
  } catch (e) {
    return { ok: false, reason: '下载异常：' + String(e && e.message || e) }
  } finally {
    if (timer) clearTimeout(timer)
    // 失败路径一律清理临时文件，绝不留下半截包；成功路径保留供安装
    if (!success) { try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch (e) {} }
  }
}

// 备份 userData 关键目录（配置/凭据/数据库）——安装前调用，用于失败回退。
// 只备份白名单名字，绝不整目录盲拷（避免把安装包/日志也卷进去）。
function backupUserData(deps) {
  const { fs, path, userDataDir, backupRoot, names } = deps
  const stamp = Date.now()
  const dest = path.join(backupRoot, 'before-update-' + stamp)
  try {
    fs.mkdirSync(dest, { recursive: true })
    const copied = []
    for (const name of (names || [])) {
      const src = path.join(userDataDir, name)
      if (!fs.existsSync(src)) continue
      const dst = path.join(dest, name)
      if (fs.statSync(src).isDirectory()) copyDirRecursive(fs, path, src, dst)
      else fs.copyFileSync(src, dst)
      copied.push(name)
    }
    // 只保留最近 2 份备份，防磁盘膨胀
    pruneBackups(fs, path, backupRoot, 2, dest)
    return { ok: true, backupPath: dest, copied }
  } catch (e) {
    return { ok: false, reason: '备份用户数据失败：' + String(e && e.message || e) }
  }
}

function copyDirRecursive(fs, path, src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  for (const ent of fs.readdirSync(src)) {
    const s = path.join(src, ent), d = path.join(dst, ent)
    if (fs.statSync(s).isDirectory()) copyDirRecursive(fs, path, s, d)
    else fs.copyFileSync(s, d)
  }
}

function pruneBackups(fs, path, root, keep, exclude) {
  try {
    const dirs = fs.readdirSync(root)
      .filter(n => /^before-update-\d+$/.test(n))
      .map(n => path.join(root, n))
      .filter(p => p !== exclude)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    for (const old of dirs.slice(keep)) rmDirRecursive(fs, path, old)
  } catch (e) {}
}

function rmDirRecursive(fs, path, dir) {
  try {
    for (const ent of fs.readdirSync(dir)) {
      const p = path.join(dir, ent)
      if (fs.statSync(p).isDirectory()) rmDirRecursive(fs, path, p)
      else fs.unlinkSync(p)
    }
    fs.rmdirSync(dir)
  } catch (e) {}
}

// 回退：从最近一次备份恢复 userData（安装失败但已动过数据时调用）。
function rollbackUserData(deps) {
  const { fs, path, userDataDir, backupRoot } = deps
  try {
    const dirs = fs.readdirSync(backupRoot)
      .filter(n => /^before-update-\d+$/.test(n))
      .map(n => path.join(backupRoot, n))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    if (!dirs.length) return { ok: false, reason: '没有可回退的备份' }
    const latest = dirs[0]
    for (const name of fs.readdirSync(latest)) {
      const s = path.join(latest, name), d = path.join(userDataDir, name)
      if (fs.statSync(s).isDirectory()) { rmDirRecursive(fs, path, d); copyDirRecursive(fs, path, s, d) }
      else fs.copyFileSync(s, d)
    }
    return { ok: true, from: latest }
  } catch (e) {
    return { ok: false, reason: '回退失败：' + String(e && e.message || e) }
  }
}

module.exports = {
  // 纯函数
  isValidVersion, coreOf, compareVersion, validateManifest, decideUpdate, decideStrategy, verifySha512Buf,
  // 副作用（依赖注入）
  fetchManifest, downloadPackage, backupUserData, rollbackUserData, copyDirRecursive, pruneBackups, rmDirRecursive
}
