'use strict'
// 通用「文件夹插件」运行时（BOTbuddy 桌面端，Node 侧唯一真源）。
//
// 定位：现有 plugin/* 是数据库里的 JSON 命令包（plugin/import|export|toggle），
//       只能存命令文本，没有可执行入口与资源目录。本模块补上「独立文件夹插件」：
//       复制文件夹 → 扫描 manifest.json → 加载 index.js → 通过统一 envelope 执行。
//       两套机制并存，互不覆盖；plugin/* 的语义一行未改。
//
// 边界（写清楚，不假装做不到的能力）：
//   · 插件是本机 plugins/ 目录下的可信代码，等同本机 Node 模块权限，**不是沙箱**；
//   · 主程序只给 ctx 的四个只读能力（readAsset / readData / config / log），
//     不给 coll（数据库）、不给 qq（平台客户端）、不给 user / token / 凭据，
//     插件不能写库、不能发 QQ 消息、不能读环境变量；
//   · 所有资源读取限定在插件自己的 assets/ 与 data/ 下，拒绝 .. / 绝对路径 / 非法扩展名；
//   · 超时只防「异步永远不返回」，防不住同步死循环（Node 单线程），如实写进方案；
//   · 单个插件加载失败只标 state:'error' 并列在列表里，不影响其它插件与主程序。
//
// 目录：server/plugins/<id>/{manifest.json,index.js,README.md,assets/,data/}
// 入口：module.exports = { run(input, ctx) } 或 module.exports = async function (input, ctx)
// 返回：{ ok:true, data:{...} } 或 { ok:false, error:{ code, message } }
const fs = require('fs')
const path = require('path')

const DEFAULT_ROOT = path.resolve(__dirname, '..', 'plugins')
const API_VERSION = 1
const RUN_TIMEOUT_MS = 3000
const MAX_RESULT_CHARS = 200000
const MAX_ASSET_BYTES = 512 * 1024
const MAX_DATA_BYTES = 1024 * 1024
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const ENTRY_RE = /^[a-z0-9][a-z0-9_./-]{0,63}\.js$/i
const NET_HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i
const NET_PATH_RE = /^\/[a-z0-9_./-]*$/i
const NET_CRED_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/
const ALLOW_ASSET_EXT = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif']
const MIME_BY_EXT = {
  '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif'
}

function rootOf(root) {
  return path.resolve(root || DEFAULT_ROOT)
}

function errorOf(code, message, pluginId) {
  return { ok: false, code, error: { code, message, pluginId: pluginId || '' } }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// 外部网络能力必须显式声明且逐项合法；声明坏掉直接把插件标 error（fail-closed），
// 绝不猜一个默认域名 / 默认凭据，也绝不让插件自己拼任意 URL。
function inspectNetwork(m) {
  if (m.network === undefined || m.network === null) return { value: null, error: '' }
  const n = m.network
  if (!isPlainObject(n)) return { value: null, error: 'manifest.network 必须是对象' }
  if (n.enabled !== true) return { value: { enabled: false }, error: '' }
  const host = String(n.host || '')
  const allowHosts = Array.isArray(n.allowHosts) ? n.allowHosts.map(String) : []
  const allowPaths = Array.isArray(n.allowPaths) ? n.allowPaths.map(String) : []
  const credential = String(n.credential || '')
  const timeoutMs = Number(n.timeoutMs || 0)
  const maxBytes = Number(n.maxBytes || 0)
  if (!NET_HOST_RE.test(host)) return { value: null, error: 'manifest.network.host 不是合法域名' }
  if (!allowHosts.length || allowHosts.some(h => !NET_HOST_RE.test(h)) || allowHosts.indexOf(host) < 0) {
    return { value: null, error: 'manifest.network.allowHosts 必须包含 host 且每项都是合法域名' }
  }
  if (!allowPaths.length || allowPaths.some(p => !NET_PATH_RE.test(p) || p.indexOf('..') >= 0)) {
    return { value: null, error: 'manifest.network.allowPaths 必须是插件目录外的固定路径白名单' }
  }
  if (!NET_CRED_RE.test(credential)) return { value: null, error: 'manifest.network.credential 不合法' }
  if (timeoutMs < 500 || timeoutMs > 15000) return { value: null, error: 'manifest.network.timeoutMs 需在 500~15000 之间' }
  if (maxBytes < 1024 || maxBytes > 2 * 1024 * 1024) return { value: null, error: 'manifest.network.maxBytes 需在 1KB~2MB 之间' }
  return {
    value: { enabled: true, host, allowHosts, allowPaths, credential, timeoutMs, maxBytes },
    error: ''
  }
}

// 只允许「插件目录内」的相对路径：禁绝对路径、禁 ..、禁空段、禁反斜杠穿越。
function safeJoin(base, rel, allowedExt) {
  if (typeof rel !== 'string' || !rel) return null
  const norm = rel.replace(/\\/g, '/')
  if (norm.indexOf('\0') >= 0 || norm.charAt(0) === '/') return null
  const parts = norm.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) return null
  const ext = path.extname(norm).toLowerCase()
  if (allowedExt && allowedExt.indexOf(ext) < 0) return null
  const full = path.resolve(base, ...parts)
  if (full !== base && !full.startsWith(base + path.sep)) return null
  return full
}

function readJsonFile(file, maxBytes) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return { ok: false, error: { code: 'FILE_NOT_FOUND', message: '不是文件: ' + path.basename(file) } }
    if (st.size > maxBytes) return { ok: false, error: { code: 'FILE_TOO_LARGE', message: '文件超过大小上限' } }
    return { ok: true, data: JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, error: { code: 'FILE_NOT_FOUND', message: '文件不存在: ' + path.basename(file) } }
    return { ok: false, error: { code: 'FILE_READ_ERROR', message: String((e && e.message) || e) } }
  }
}

// ── manifest 校验：唯一配置真源，任何一项不合法都逐字回原因，绝不降级猜测 ──
function inspectPlugin(root, id) {
  const base = rootOf(root)
  if (!PLUGIN_ID_RE.test(id || '')) {
    return { id: id || '', dir: '', state: 'error', error: { code: 'PLUGIN_ID_INVALID', message: '插件 ID 不合法（只允许小写字母/数字/下划线/连字符）' } }
  }
  const dir = path.join(base, id)
  let st = null
  try { st = fs.statSync(dir) } catch (e) { st = null }
  if (!st || !st.isDirectory()) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_NOT_FOUND', message: '插件目录不存在: ' + id } }
  }

  const mf = readJsonFile(path.join(dir, 'manifest.json'), 64 * 1024)
  if (!mf.ok) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_MANIFEST_MISSING', message: 'manifest.json 缺失或不可读：' + mf.error.message } }
  }
  const m = mf.data
  if (!isPlainObject(m)) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_MANIFEST_INVALID', message: 'manifest.json 必须是 JSON 对象' } }
  }
  const mid = String(m.id || '').trim()
  if (mid !== id) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_ID_MISMATCH', message: 'manifest.id(' + mid + ') 与目录名(' + id + ') 不一致' } }
  }
  for (const k of ['name', 'version', 'description']) {
    if (typeof m[k] !== 'string' || !m[k].trim()) {
      return { id, dir, state: 'error', error: { code: 'PLUGIN_MANIFEST_INVALID', message: 'manifest.' + k + ' 必须是非空字符串' } }
    }
  }
  if (m.apiVersion !== API_VERSION) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_API_VERSION_UNSUPPORTED', message: 'apiVersion 只支持 ' + API_VERSION + '，当前为 ' + String(m.apiVersion) } }
  }
  const entry = String(m.entry || 'index.js')
  if (!ENTRY_RE.test(entry) || !safeJoin(dir, entry, ['.js'])) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_ENTRY_INVALID', message: 'manifest.entry 必须是插件目录内的 .js 相对路径' } }
  }
  const entryFile = path.join(dir, entry)
  if (!fs.existsSync(entryFile)) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_ENTRY_MISSING', message: '入口文件不存在: ' + entry } }
  }
  const net = inspectNetwork(m)
  if (net.error) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_NETWORK_INVALID', message: net.error } }
  }

  const assets = isPlainObject(m.assets) ? m.assets : {}
  const assetDir = String(assets.dir || 'assets')
  const placeholder = String(assets.placeholder || 'placeholder.svg')
  if (!safeJoin(dir, assetDir, null) || !safeJoin(dir, path.join(assetDir, placeholder), ALLOW_ASSET_EXT)) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_ASSET_CONFIG_INVALID', message: 'assets.dir / assets.placeholder 必须是插件目录内的合法相对路径' } }
  }
  const assetBase = path.resolve(dir, assetDir)
  let assetNames = []
  try {
    const walk = (d, prefix) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name.charAt(0) === '.') continue
        const rel = prefix ? prefix + '/' + ent.name : ent.name
        if (ent.isDirectory()) walk(path.join(d, ent.name), rel)
        else if (ALLOW_ASSET_EXT.indexOf(path.extname(ent.name).toLowerCase()) >= 0) assetNames.push(rel)
      }
    }
    if (fs.existsSync(assetBase) && fs.statSync(assetBase).isDirectory()) walk(assetBase, '')
  } catch (e) {
    return { id, dir, state: 'error', error: { code: 'PLUGIN_ASSET_SCAN_ERROR', message: String((e && e.message) || e) } }
  }
  assetNames.sort()

  return {
    id, dir, state: 'ready', error: null,
    name: m.name, version: m.version, description: m.description,
    category: String(m.category || '未分类'), author: String(m.author || ''),
    builtin: m.builtin === true,
    apiVersion: m.apiVersion, entry,
    capabilities: Array.isArray(m.capabilities) ? m.capabilities.slice(0, 30) : [],
    commands: Array.isArray(m.commands) ? m.commands.slice(0, 50) : [],
    input: isPlainObject(m.input) ? m.input : { type: 'text', param: 'text', required: false, label: '输入' },
    output: isPlainObject(m.output) ? m.output : {},
    config: isPlainObject(m.config) ? m.config : {},
    // QQ 入站消息触发声明：只有 qq.enabled===true 且 qq.claim===true 的插件才参与
    // 消息认领。默认 null ⇒ 不参与，fail-closed，绝不把任意聊天文本交给插件。
    qq: isPlainObject(m.qq) ? m.qq : null,
    // 外部 HTTP 声明：null 表示插件完全拿不到 requestJson，保持 1.0 的零联网边界。
    network: net.value,
    assets: { dir: assetDir, placeholder, allow: ALLOW_ASSET_EXT.slice() },
    assetNames,
    placeholderExists: assetNames.indexOf(placeholder) >= 0,
    hasReadme: fs.existsSync(path.join(dir, 'README.md')),
    enabled: true
  }
}

// ── 扫描：单点故障隔离，坏插件只进 errors，不让整页挂掉 ──
function scanPlugins(root) {
  const base = rootOf(root)
  let names = []
  try {
    names = fs.readdirSync(base, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name.charAt(0) !== '.')
      .map(e => e.name).sort()
  } catch (e) {
    return { root: base, scannedAt: new Date().toISOString(), plugins: [], errors: [],
      count: 0, errorCount: 0, rootError: '插件目录不可读：' + String((e && e.message) || e) }
  }
  const plugins = [], errors = []
  for (const id of names) {
    const info = inspectPlugin(base, id)
    if (info.state === 'error') errors.push({ id, error: info.error })
    plugins.push(info)
  }
  return {
    root: base, scannedAt: new Date().toISOString(), plugins, errors,
    count: plugins.length, errorCount: errors.length, rootError: ''
  }
}

// ── 卸载：真实删除 plugins/<id>/ 整个目录（带路径越界校验）──
// 触发方：插件中心「卸载」按钮（前端二次确认后调用 plugin/runtime/uninstall）。
// 安全边界：id 先过 PLUGIN_ID_RE（禁 .. / 斜杠 / 绝对路径），dir 必须严格位于 root 之内，
// 否则拒绝删除，绝不碰 plugins 之外的任何文件；删除后再次确认目录已消失才返回成功。
function uninstallPlugin(root, id) {
  if (!PLUGIN_ID_RE.test(id || '')) {
    return errorOf('PLUGIN_ID_INVALID', '插件 ID 不合法，拒绝删除', id)
  }
  const base = rootOf(root)
  const dir = path.resolve(base, id)
  if (dir !== base && !dir.startsWith(base + path.sep)) {
    return errorOf('PLUGIN_PATH_FORBIDDEN', '插件目录路径越界，拒绝删除', id)
  }
  let st = null
  try { st = fs.statSync(dir) } catch (e) { st = null }
  if (!st || !st.isDirectory()) {
    return errorOf('PLUGIN_NOT_FOUND', '插件目录不存在，可能已被卸载: ' + id, id)
  }
  try {
    fs.rmSync(dir, { recursive: true, force: false })
  } catch (e) {
    return errorOf('PLUGIN_UNINSTALL_FAILED', '删除插件目录失败：' + String((e && e.message) || e), id)
  }
  let stillThere = false
  try { stillThere = fs.existsSync(dir) } catch (e) { stillThere = false }
  if (stillThere) return errorOf('PLUGIN_UNINSTALL_FAILED', '删除后目录仍存在，卸载未完成', id)
  return { ok: true, data: { id, removed: true } }
}

// ── 模板包：把单个插件目录打成可分享 JSON（含源码 / 资源 / 数据），导入即安装 ──
// 用途：插件中心每张卡片上的「导出」，导出的文件直接给别人 / 换台机器导入就能用，
//       不再只是「命令文本 + 描述」——没有源码和资源的包导入后跑不起来，那是假备份。
// 边界：只读本插件目录内的白名单文件；凭据（plugin_credentials 里的 AppKey）绝不进包，
//       包里没有明文密钥，导入侧也不需要密钥就能装上。
const PACK_MAX_FILES = 200
const PACK_MAX_BYTES = 8 * 1024 * 1024
const PACK_MAX_FILE_BYTES = 2 * 1024 * 1024
const PACK_ALLOW_EXT = ['.js', '.json', '.md', '.txt'].concat(ALLOW_ASSET_EXT)

function walkFiles(base, prefix, out) {
  let ents = []
  try { ents = fs.readdirSync(base, { withFileTypes: true }) } catch (e) { return }
  for (const ent of ents) {
    if (ent.name.charAt(0) === '.') continue
    const rel = prefix ? prefix + '/' + ent.name : ent.name
    if (ent.isDirectory()) walkFiles(path.join(base, ent.name), rel, out)
    else if (PACK_ALLOW_EXT.indexOf(path.extname(ent.name).toLowerCase()) >= 0) out.push(rel)
  }
}

// 收集单个插件的可导出文件（manifest / 入口 / README / assets / data）
function collectPackFiles(root, id, opts) {
  const o = opts || {}
  const info = inspectPlugin(root, id)
  if (info.state === 'error') return errorOf(info.error.code, info.error.message, id)
  const rels = []
  rels.push('manifest.json')
  if (rels.indexOf(info.entry) < 0) rels.push(info.entry)
  if (info.hasReadme && rels.indexOf('README.md') < 0) rels.push('README.md')
  for (const name of info.assetNames) {
    const rel = info.assets.dir + '/' + name
    if (rels.indexOf(rel) < 0) rels.push(rel)
  }
  if (o.includeData !== false) {
    const extra = []
    walkFiles(path.join(info.dir, 'data'), '', extra)
    for (const name of extra) {
      const rel = 'data/' + name
      if (rels.indexOf(rel) < 0) rels.push(rel)
    }
  }
  const files = []
  let total = 0
  for (const rel of rels) {
    const full = safeJoin(info.dir, rel, PACK_ALLOW_EXT)
    if (!full) return errorOf('PACK_PATH_FORBIDDEN', '插件内文件路径不合法：' + rel, id)
    let st = null
    try { st = fs.statSync(full) } catch (e) { st = null }
    if (!st || !st.isFile()) {
      // manifest / 入口缺失是硬错误；资源被删掉不算致命，跳过该文件
      if (rel === 'manifest.json' || rel === info.entry) {
        return errorOf('PACK_FILE_MISSING', '插件文件缺失：' + rel, id)
      }
      continue
    }
    if (st.size > PACK_MAX_FILE_BYTES) {
      return errorOf('PACK_FILE_TOO_LARGE', '文件超过 2MB 上限：' + rel, id)
    }
    if (files.length >= PACK_MAX_FILES) {
      return errorOf('PACK_TOO_MANY_FILES', '文件数超过 ' + PACK_MAX_FILES + ' 个上限', id)
    }
    total += st.size
    if (total > PACK_MAX_BYTES) {
      return errorOf('PACK_TOO_LARGE', '模板包超过 8MB 上限（资源图过多），请精简 assets/ 后再导出', id)
    }
    try {
      files.push({ path: rel, bytes: st.size, base64: fs.readFileSync(full).toString('base64') })
    } catch (e) {
      return errorOf('FILE_READ_ERROR', '读取失败：' + rel + '：' + String((e && e.message) || e), id)
    }
  }
  return { ok: true, data: { files, bytes: total, entry: info.entry } }
}

// 安装模板包：先全量校验（路径 / 大小 / manifest / 入口），再一次性落盘；
// 任何一步失败都回滚目录，绝不留半装状态的坏插件。
function installPluginPack(root, pack) {
  const p = pack && typeof pack === 'object' ? pack : {}
  const id = String(p.id || '').trim()
  if (!PLUGIN_ID_RE.test(id)) {
    return errorOf('PLUGIN_ID_INVALID', '插件 ID 不合法（只允许小写字母/数字/下划线/连字符，≤48 位）', id)
  }
  const base = rootOf(root)
  const dir = path.resolve(base, id)
  if (!dir.startsWith(base + path.sep)) {
    return errorOf('PLUGIN_PATH_FORBIDDEN', '插件目录路径越界，拒绝安装', id)
  }
  let exists = false
  try { exists = fs.existsSync(dir) } catch (e) { exists = false }
  if (exists) {
    return errorOf('PLUGIN_EXISTS', '同 ID 插件已存在（' + id + '），请先卸载或改名后再导入', id)
  }
  const files = Array.isArray(p.files) ? p.files : []
  if (!files.length) return errorOf('PACK_EMPTY', '模板包里没有文件，无法安装', id)
  if (files.length > PACK_MAX_FILES) return errorOf('PACK_TOO_MANY_FILES', '文件数超过 ' + PACK_MAX_FILES + ' 个上限', id)
  const planned = []
  let total = 0
  for (const f of files) {
    const rel = String((f && f.path) || '')
    const full = safeJoin(dir, rel, PACK_ALLOW_EXT)
    if (!full) return errorOf('PACK_PATH_FORBIDDEN', '模板包内路径不合法：' + rel, id)
    if (planned.some(x => x.rel === rel)) return errorOf('PACK_PATH_DUPLICATE', '模板包内路径重复：' + rel, id)
    const raw = String((f && f.base64) || '')
    if (!raw) return errorOf('PACK_FILE_EMPTY', '模板包内文件内容为空：' + rel, id)
    let buf = null
    try { buf = Buffer.from(raw, 'base64') } catch (e) { buf = null }
    if (!buf || !buf.length) return errorOf('PACK_FILE_EMPTY', '模板包内文件内容无法解码：' + rel, id)
    if (buf.length > PACK_MAX_FILE_BYTES) return errorOf('PACK_FILE_TOO_LARGE', '文件超过 2MB 上限：' + rel, id)
    total += buf.length
    if (total > PACK_MAX_BYTES) return errorOf('PACK_TOO_LARGE', '模板包超过 8MB 上限', id)
    planned.push({ rel, full, buf })
  }
  const mf = planned.filter(x => x.rel === 'manifest.json')[0]
  if (!mf) return errorOf('PACK_MANIFEST_MISSING', '模板包缺少 manifest.json，导入后无法运行', id)
  let manifest = null
  try { manifest = JSON.parse(mf.buf.toString('utf8')) } catch (e) {
    return errorOf('PACK_MANIFEST_INVALID', 'manifest.json 不是合法 JSON', id)
  }
  if (!isPlainObject(manifest)) return errorOf('PACK_MANIFEST_INVALID', 'manifest.json 必须是 JSON 对象', id)
  if (String(manifest.id || '') !== id) {
    return errorOf('PLUGIN_ID_MISMATCH', 'manifest.id(' + String(manifest.id || '') + ') 与模板包 id(' + id + ') 不一致', id)
  }
  if (manifest.apiVersion !== API_VERSION) {
    return errorOf('PLUGIN_API_VERSION_UNSUPPORTED', '模板包 apiVersion 只支持 ' + API_VERSION + '，当前为 ' + String(manifest.apiVersion), id)
  }
  const entry = String(manifest.entry || 'index.js')
  if (!planned.some(x => x.rel === entry)) {
    return errorOf('PACK_ENTRY_MISSING', '模板包缺少入口文件：' + entry, id)
  }
  try {
    fs.mkdirSync(dir, { recursive: false })
    for (const x of planned) {
      fs.mkdirSync(path.dirname(x.full), { recursive: true })
      fs.writeFileSync(x.full, x.buf)
    }
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e2) { /* 回滚失败也不掩盖原始错误 */ }
    return errorOf('PACK_INSTALL_FAILED', '写入插件目录失败：' + String((e && e.message) || e), id)
  }
  // 装完复检：manifest / 入口 / 网络声明有任何一项不合格，当场删掉，绝不留坏插件
  const after = inspectPlugin(base, id)
  if (after.state === 'error') {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e2) { /* 同上 */ }
    return errorOf(after.error.code, '模板包装好后仍不可用：' + after.error.message, id)
  }
  return { ok: true, data: { id, files: planned.length, bytes: total, name: after.name, version: after.version } }
}

// ── 资源能力：只读、白名单、内联 dataUrl，不需要额外静态路由，也不联网 ──
function readAsset(root, id, manifest, name) {
  const info = isPlainObject(manifest) && manifest.id === id ? manifest : inspectPlugin(root, id)
  if (info.state === 'error') return errorOf(info.error.code, info.error.message, id)
  const a = info.assets
  const base = path.resolve(info.dir, a.dir)
  const full = safeJoin(base, name, ALLOW_ASSET_EXT)
  if (!full) return errorOf('ASSET_PATH_FORBIDDEN', '资源路径不合法（只允许 assets/ 下的图片相对路径）', id)
  try {
    const st = fs.statSync(full)
    if (!st.isFile()) return errorOf('ASSET_NOT_FOUND', '资源不存在: ' + name, id)
    if (st.size > MAX_ASSET_BYTES) return errorOf('FILE_TOO_LARGE', '资源超过 512KB 上限', id)
    const ext = path.extname(full).toLowerCase()
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream'
    const buf = fs.readFileSync(full)
    return {
      ok: true, data: {
        name: String(name), mime, bytes: buf.length,
        dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64')
      }
    }
  } catch (e) {
    if (e && e.code === 'ENOENT') return errorOf('ASSET_NOT_FOUND', '资源不存在: ' + name, id)
    return errorOf('FILE_READ_ERROR', String((e && e.message) || e), id)
  }
}

function readData(root, id, name) {
  if (!PLUGIN_ID_RE.test(id || '')) return errorOf('PLUGIN_ID_INVALID', '插件 ID 不合法', id)
  const dir = path.join(rootOf(root), id)
  const full = safeJoin(path.resolve(dir, 'data'), name, ['.json'])
  if (!full) return errorOf('DATA_PATH_FORBIDDEN', '数据路径不合法（只允许 data/ 下的 .json 相对路径）', id)
  const r = readJsonFile(full, MAX_DATA_BYTES)
  if (!r.ok) return errorOf(r.error.code, r.error.message, id)
  return { ok: true, data: r.data }
}

// ── 受控外部 HTTP：只有声明了 network 的插件才拿得到 ctx.requestJson ──
// 插件能给的只有 { path, method, form, query, credential }：
//   host / 端口 / 协议 / 域名白名单 / 路径白名单 / 超时 / 大小上限全部由主程序固定，
//   凭据由 opts.credentialFor 读出后直接注入请求，插件侧永远看不到明文。
function makeRequestJson(manifest, opts, logs) {
  const net = manifest && manifest.network
  const why = (code, message) => ({ ok: false, error: { code, message } })
  return async spec => {
    const s = spec && typeof spec === 'object' ? spec : {}
    const pathName = String(s.path || '')
    if (!net || net.enabled !== true) return why('HTTP_NOT_DECLARED', '插件未声明外部网络能力')
    if (net.allowPaths.indexOf(pathName) < 0) {
      return why('HTTP_PATH_FORBIDDEN', '请求路径不在插件声明的白名单内：' + (pathName || '（空）'))
    }
    if (String(s.credential || '') !== net.credential) {
      return why('HTTP_CREDENTIAL_FORBIDDEN', '凭据名与 manifest.network.credential 不一致')
    }
    const o = opts || {}
    if (!o.http || typeof o.http.requestJson !== 'function' || typeof o.credentialFor !== 'function') {
      return why('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，插件不能自行联网')
    }
    let key = ''
    try { key = await o.credentialFor(net.credential) } catch (e) { key = '' }
    if (!key) return why('SHOWAPI_CREDENTIAL_MISSING', '尚未配置在线数据源凭据，请到插件中心「在线数据源」保存 AppKey 后再查询')
    let out = null
    try {
      out = await o.http.requestJson({
        host: net.host, allowHosts: net.allowHosts, allowPaths: net.allowPaths,
        path: pathName, method: s.method === 'GET' ? 'GET' : 'POST',
        form: isPlainObject(s.form) ? s.form : {},
        query: isPlainObject(s.query) ? s.query : {},
        appKey: key, timeoutMs: net.timeoutMs, maxBytes: net.maxBytes,
        scheme: 'https', port: 443
      })
    } catch (e) {
      out = why('HTTP_TRANSPORT', '外部请求异常：' + String((e && e.message) || e))
    }
    // 日志只记路径与结果码，绝不记录凭据与响应正文。
    logs.push({ level: out && out.ok ? 'info' : 'warn',
      message: ('外部请求 ' + pathName + ' → ' + (out && out.ok ? 'ok' : String((out && out.error && out.error.code) || 'error'))).slice(0, 300) })
    return out
  }
}

function makeContext(root, id, manifest, logs, opts) {
  const config = Object.freeze({ ...(manifest.config || {}) })
  const ctx = {
    pluginId: id,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    config,
    now: new Date().toISOString(),
    readAsset: name => readAsset(root, id, manifest, name),
    readData: name => readData(root, id, name),
    log: (level, message) => { logs.push({ level: String(level || 'info'), message: String(message || '').slice(0, 300) }) }
  }
  if (manifest.network && manifest.network.enabled === true) {
    ctx.requestJson = makeRequestJson(manifest, opts, logs)
  }
  return Object.freeze(ctx)
}

function loadEntry(info) {
  const file = path.join(info.dir, info.entry)
  // 允许「覆盖文件后重新扫描」生效：Node 的 require 缓存按路径缓存，不清会一直跑旧代码。
  try { delete require.cache[require.resolve(file)] } catch (e) { /* 首次加载没有缓存，正常 */ }
  let mod = null
  try { mod = require(file) } catch (e) {
    return { ok: false, error: { code: 'PLUGIN_ENTRY_LOAD_ERROR', message: String((e && e.message) || e) } }
  }
  const fn = typeof mod === 'function' ? mod : (isPlainObject(mod) && typeof mod.run === 'function' ? mod.run : null)
  if (!fn) return { ok: false, error: { code: 'PLUGIN_ENTRY_INVALID', message: '入口必须导出 run(input, ctx) 函数' } }
  const claim = isPlainObject(mod) && typeof mod.claim === 'function' ? mod.claim : null
  return { ok: true, fn, claim }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const e = new Error('插件执行超时（' + ms + 'ms）')
      e.code = 'PLUGIN_TIMEOUT'
      reject(e)
    }, ms)
    Promise.resolve(promise).then(
      v => { clearTimeout(timer); resolve(v) },
      e => { clearTimeout(timer); reject(e) }
    )
  })
}

// ── QQ 入站消息认领（通用）：只有插件显式声明并自己确认，主程序才执行它 ──
// 为什么必须单独一步：QQ 里绝大多数消息与插件无关，直接 run 会把「你好」
// 变成「未收录菜名」之类的业务错误回复，等于劫持整条聊天链路。
// 认领失败（坏插件 / 未声明 / 已停用 / 入口无 claim / 抛错 / 超时）一律返回
// claimed:false，让网关继续走 AI / 兜底，绝不吞掉消息也绝不假装插件成功。
async function claimPlugin(root, id, text, opts) {
  const o = opts || {}
  const info = inspectPlugin(root, id)
  if (info.state === 'error') return { ok: true, claimed: false, pluginId: id, reason: 'plugin-error' }
  if (!info.qq || info.qq.enabled !== true || info.qq.claim !== true) {
    return { ok: true, claimed: false, pluginId: id, reason: 'not-declared' }
  }
  if (o.disabled === true) return { ok: true, claimed: false, pluginId: id, reason: 'disabled' }
  const loaded = loadEntry(info)
  if (!loaded.ok || !loaded.claim) return { ok: true, claimed: false, pluginId: id, reason: 'no-claim' }

  const logs = []
  const ctx = makeContext(root, id, info, logs, o)
  let hit = false
  let reason = 'not-matched'
  try {
    hit = !!(await withTimeout(Promise.resolve().then(() => loaded.claim(String(text || ''), ctx)), RUN_TIMEOUT_MS))
    if (hit) reason = 'claimed'
  } catch (e) {
    reason = 'claim-error:' + String((e && e.message) || e).slice(0, 120)
  }
  return { ok: true, claimed: hit, pluginId: id, reason, logs }
}

// ── 执行：统一 envelope，插件自己的业务错误原样保留，绝不包装成 ok:true ──
async function runPlugin(root, id, input, opts) {
  const o = opts || {}
  const info = inspectPlugin(root, id)
  if (info.state === 'error') return errorOf(info.error.code, info.error.message, id)
  if (o.disabled === true) return errorOf('PLUGIN_DISABLED', '插件已停用，请先在插件中心启用', id)
  const loaded = loadEntry(info)
  if (!loaded.ok) return errorOf(loaded.error.code, loaded.error.message, id)

  const logs = []
  const ctx = makeContext(root, id, info, logs, o)
  // 联网插件要等上游响应，预算取 manifest.network.timeoutMs + 1.5s 余量；
  // 纯本地插件仍用 3000ms 的硬上限，超时常量本身不变。
  const budget = info.network && info.network.enabled === true
    ? Number(info.network.timeoutMs || 6500) + 1500 : RUN_TIMEOUT_MS
  const started = Date.now()
  let raw = null
  try {
    raw = await withTimeout(Promise.resolve().then(() => loaded.fn(input, ctx)), budget)
  } catch (e) {
    const code = (e && e.code) === 'PLUGIN_TIMEOUT' ? 'PLUGIN_TIMEOUT' : 'PLUGIN_RUNTIME_ERROR'
    return errorOf(code, code === 'PLUGIN_TIMEOUT'
      ? '插件执行超时（' + budget + 'ms），已停止等待'
      : '插件执行异常：' + String((e && e.message) || e), id)
  }
  const durationMs = Date.now() - started
  if (!isPlainObject(raw) || typeof raw.ok !== 'boolean') {
    return errorOf('PLUGIN_RESULT_INVALID', '插件返回值必须是 { ok:boolean, data|error }', id)
  }
  const size = JSON.stringify(raw).length
  if (size > MAX_RESULT_CHARS) return errorOf('PLUGIN_RESULT_TOO_LARGE', '插件返回数据超过上限', id)
  const meta = { pluginId: id, version: info.version, apiVersion: info.apiVersion, durationMs, bytes: size, logs }
  if (!raw.ok) {
    const err = isPlainObject(raw.error) ? raw.error : { message: String(raw.message || '插件未说明原因') }
    return {
      ok: false,
      code: typeof raw.code === 'number' ? raw.code : 400,
      error: { code: String(err.code || 'PLUGIN_BUSINESS_ERROR'), message: String(err.message || '插件执行失败'), pluginId: id },
      data: raw.data === undefined ? null : raw.data,
      meta
    }
  }
  return { ok: true, code: 0, data: raw.data === undefined ? null : raw.data, error: null, meta }
}

module.exports = {
  DEFAULT_ROOT, API_VERSION, RUN_TIMEOUT_MS, MAX_RESULT_CHARS, ALLOW_ASSET_EXT,
  PACK_MAX_FILES, PACK_MAX_BYTES, PACK_ALLOW_EXT,
  rootOf, inspectPlugin, inspectNetwork, scanPlugins, readAsset, readData,
  collectPackFiles, installPluginPack,
  uninstallPlugin, makeContext, makeRequestJson, runPlugin, claimPlugin, errorOf, safeJoin
}
