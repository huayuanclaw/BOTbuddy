// BOTbuddy 个人工作台适配层
// ---------------------------------------------------------------------------
// 把「Electron 桌面应用」的同一份前端构建产物 + 同一份后端 action 挂到单端口
// HTTP 服务上，供 WorkBuddy 内打开、上传并共享给其他用户。
//
// 设计铁律（改这里前请先读）：
//  1. 只在 WORKBENCH_MODE=1 时被 server/src/index.js 条件 require，默认完全不加载；
//  2. 不改 POST /api、POST /webhook/qq、GET /health 任何一个已有 handler，
//     只在它们之前插入「共享策略中间件」，在其之外新增 /workbench/* 只读元接口；
//  3. 桌面专属能力（safeStorage 记住密码 / 主进程拉起后端 / Electron 内嵌页）由
//     workbench-bootstrap.js 做**同契约降级**，页面 TSX 一行都不用改；
//  4. 密码绝不落 localStorage：credentialSet/Get 一律 fail-closed 返回 ok:false；
//  5. 站外跳转 / 代理走服务端下发的最小白名单，不放开任意 URL。

const fs = require('fs')
const path = require('path')
const https = require('https')

const FALLBACK_MANIFEST = {
  schema: 'workbuddy.workbench/v1',
  id: 'botbuddy-personal-workbench',
  name: 'BOTbuddy 个人工作台',
  version: '1.0.0',
  sharing: { mode: 'link', requireLogin: true, allowRegistration: false, denyActions: [] },
  security: { externalHosts: [] }
}

function resolveRoot() {
  // 发布包：由 workbench/index.js 注入 WORKBENCH_ROOT。
  // 本地开发态：server/src/workbench.js → ../.. 即项目根 → workbench/
  return process.env.WORKBENCH_ROOT || path.join(__dirname, '..', '..', 'workbench')
}

function readManifest(root) {
  const p = path.join(root, 'workbuddy.json')
  try {
    if (!fs.existsSync(p)) return { manifest: FALLBACK_MANIFEST, source: 'builtin-default', warnings: ['未找到 workbuddy.json，使用内置最小默认值'] }
    const m = JSON.parse(fs.readFileSync(p, 'utf8'))
    return {
      manifest: Object.assign({}, FALLBACK_MANIFEST, m, {
        sharing: Object.assign({}, FALLBACK_MANIFEST.sharing, m.sharing || {}),
        security: Object.assign({}, FALLBACK_MANIFEST.security, m.security || {})
      }),
      source: p,
      warnings: []
    }
  } catch (e) {
    return { manifest: FALLBACK_MANIFEST, source: 'builtin-default', warnings: ['workbuddy.json 解析失败：' + ((e && e.message) || e)] }
  }
}

function securityWarnings(manifest) {
  const out = []
  if (!process.env.JWT_SECRET) {
    out.push('JWT_SECRET 未注入：当前使用内置开发密钥，公网共享前必须由平台环境变量设置强随机值')
  }
  if (!process.env.DEMO_ADMIN_PASSWORD) {
    out.push('DEMO_ADMIN_PASSWORD 未注入：首次启动会生成公开文档里的演示账号 admin/admin123，公网共享前必须改密或禁用')
  }
  const share = manifest.sharing || {}
  if (share.allowRegistration) {
    out.push('已开放自助注册：任何拿到分享链接的人都能建档，请确认这是预期（项目根目录 README 记录了演示账号）')
  }
  return out
}

// 读取构建好的 index.html，注入同源 Web 垫片与工作台标题。
// 不落盘、不改 desktop/dist：桌面版读到的仍是原始 index.html。
function buildIndexHtml(staticDir, manifest) {
  const p = path.join(staticDir, 'index.html')
  let html = fs.readFileSync(p, 'utf8')
  const tag = '    <script src="/workbench/bootstrap.js"></script>\n'
  if (html.indexOf('/workbench/bootstrap.js') < 0) {
    html = html.replace('</head>', tag + '  </head>')
  }
  html = html.replace(/<title>[^<]*<\/title>/, '<title>' + String(manifest.name || 'BOTbuddy 个人工作台') + '</title>')
  return html
}

function serveBootstrap(req, res, manifest) {
  const p = path.join(__dirname, 'workbench-bootstrap.js')
  if (!fs.existsSync(p)) return res.status(500).type('js').send('/* bootstrap missing */')
  const hosts = JSON.stringify((manifest.security && manifest.security.externalHosts) || [])
  // 🚨 必须全局替换：源文件里注释也会提到该占位符，只替换第一处会换掉注释、
  //    真正代码里的占位符反而漏到浏览器 → bootstrap.js 直接 SyntaxError（冒烟第 6 项抓到过）。
  const src = fs.readFileSync(p, 'utf8').replace(/__WB_ALLOWED_HOSTS__/g, hosts)
  res.type('application/javascript').set('Cache-Control', 'no-store').send(src)
}

// 受控站外代理：仅 https + 显式 host 白名单 + GET + 512KB + 10s 超时。
// 对齐 server/src/pluginHttp.js 的最小权限思路，避免把工作台变成任意 URL 的跳板。
function installProxy(app, manifest) {
  const hosts = (manifest.security && manifest.security.externalHosts) || []
  app.get('/workbench/proxy', (req, res) => {
    let u
    try { u = new URL(String(req.query.url || '')) } catch (e) {
      return res.status(400).json({ ok: false, message: '非法 URL' })
    }
    if (u.protocol !== 'https:' || hosts.indexOf(u.hostname) < 0) {
      return res.status(403).json({ ok: false, message: '目标不在允许名单内' })
    }
    const r = https.get(u, { timeout: 10000 }, (up) => {
      if (up.statusCode >= 400) { up.resume(); return res.status(up.statusCode).json({ ok: false, message: '上游返回 ' + up.statusCode }) }
      let size = 0
      const chunks = []
      up.on('data', (c) => {
        size += c.length
        if (size > 512 * 1024) { up.destroy(); if (!res.headersSent) res.status(413).json({ ok: false, message: '响应超过 512KB' }); return }
        chunks.push(c)
      })
      up.on('end', () => {
        if (!res.headersSent) res.type(up.headers['content-type'] || 'application/octet-stream').send(Buffer.concat(chunks))
      })
    })
    r.on('timeout', () => r.destroy(new Error('timeout')))
    r.on('error', (e) => { if (!res.headersSent) res.status(502).json({ ok: false, message: '代理请求失败：' + e.message }) })
  })
}

/**
 * 安装工作台能力。必须在 app.post('/api') 注册之前调用。
 * @param {import('express').Express} app
 * @param {{BUILD_ID?:string, STARTED_AT?:number}} ctx
 */
function install(app, ctx) {
  const root = resolveRoot()
  const { manifest, source, warnings } = readManifest(root)
  const staticDir = process.env.WORKBENCH_STATIC_DIR || path.join(root, 'public')
  const hasStatic = fs.existsSync(path.join(staticDir, 'index.html'))
  const warns = warnings.concat(securityWarnings(manifest))
  if (!hasStatic) warns.push('未找到前端构建产物 ' + staticDir + '/index.html，请先跑 node scripts/sync.js')

  console.log('[workbench] 已挂载：' + manifest.name + ' v' + manifest.version + '（配置 ' + source + '）')
  warns.forEach(w => console.warn('[workbench][安全/配置提示] ' + w))

  const meta = {
    schema: manifest.schema, id: manifest.id, name: manifest.name,
    version: manifest.version, entry: '/', api: '/api',
    capabilities: manifest.capabilities || {}, sharing: manifest.sharing || {},
    runtime: manifest.runtime || {}, configSource: source
  }

  // ── 1. 工作台元接口（只读，不碰任何业务集合）──
  app.get('/workbench/manifest.json', (_req, res) => res.type('json').set('Cache-Control', 'no-store').send(JSON.stringify(meta, null, 2)))
  app.get('/workbench/bootstrap.js', (req, res) => serveBootstrap(req, res, manifest))
  app.get('/workbench/health', (_req, res) => res.json({
    ok: true, mode: 'workbench', id: manifest.id, name: manifest.name, version: manifest.version,
    build: (ctx && ctx.BUILD_ID) || '', pid: process.pid, startedAt: (ctx && ctx.STARTED_AT) || 0,
    frontend: hasStatic ? 'ready' : 'missing',
    storage: {
      mode: process.env.MONGO_URI ? 'mongodb' : 'file-json',
      persistDir: process.env.BOTBUDDY_PERSIST_DIR || '',
      persistColls: process.env.BOTBUDDY_PERSIST_COLLS || 'users'
    },
    sharing: manifest.sharing || {},
    securityWarnings: warns
  }))
  installProxy(app, manifest)

  // 出站 WebSocket 连通性探针（只读诊断）：判断沙箱能否承载 QQ 机器人长连接。
  // 不读凭据、不写库、不发 Identify；超时上限由 wsProbe 内部控制（<= 20s）。
  app.get('/workbench/ws-probe', async (req, res) => {
    try {
      const probe = require('./wsProbe')
      const holdMs = Number(req.query.holdMs) || 5000
      const r = await probe.probe({ holdMs })
      return res.set('Cache-Control', 'no-store').json(r)
    } catch (e) {
      return res.status(502).json({ ok: false, error: '探针执行失败', detail: String((e && e.message) || e).slice(0, 200) })
    }
  })

  // 云服务只读自检：只回布尔状态与模型数量，不回传 endpoint / publishableKey / 内部 ID。
  let cloudMod = null
  try { cloudMod = require('./workbuddyCloud') } catch (e) {
    console.warn('[workbench] 云适配层未找到，/workbench/cloud/health 返回未启用')
  }
  app.get('/workbench/cloud/health', async (_req, res) => {
    if (!cloudMod || !cloudMod.enabled()) {
      return res.json({ ok: false, enabled: false, reason: '云服务仅在工作台模式启用' })
    }
    try {
      return res.set('Cache-Control', 'no-store').json(await cloudMod.health())
    } catch (e) {
      return res.status(502).json({ ok: false, enabled: true, error: cloudMod.describeError(e) })
    }
  })

  // ── 2. 共享策略门控（先于 POST /api 的业务 handler）──
  // 是否开放自助注册完全由 workbuddy.json 的 sharing.allowRegistration 决定；
  // 读不到配置时用内置 FALLBACK_MANIFEST 的 false（fail-closed）。改配置即可一键
  // 开启/回退，不必改 PUBLIC 白名单，也不影响任何原有 action。
  const share = manifest.sharing || {}
  app.use('/api', (req, res, next) => {
    const action = req.body && req.body.action
    if (share.requireLogin === false) return next()
    if (action === 'auth/register' && !share.allowRegistration) {
      return res.json({ ok: false, code: 403, message: share.registerDeniedMessage || '本工作台未开放自助注册，请联系工作台主人分配账号' })
    }
    const deny = Array.isArray(share.denyActions) ? share.denyActions : []
    if (deny.indexOf(action) >= 0) {
      return res.json({ ok: false, code: 403, message: '该操作已被工作台主人禁用：' + action })
    }
    return next()
  })

  // ── 3. 静态托管：把同一份 desktop/dist 挂到根路径 ──
  if (hasStatic) {
    let indexHtml = ''
    try { indexHtml = buildIndexHtml(staticDir, manifest) }
    catch (e) { console.warn('[workbench] index.html 注入失败：' + ((e && e.message) || e)) }
    const sendIndex = (_req, res) => res.type('html').set('Cache-Control', 'no-store').send(indexHtml)
    app.get('/', sendIndex)
    app.get('/index.html', sendIndex)
    app.use(require('express').static(staticDir, { index: false, maxAge: '1h' }))
    // HashRouter 下深链本就落在 '/'，此处只兜底未知 GET（排除已有 API/webhook/health）。
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next()
      if (/^\/(api|webhook|health|workbench)(\/|$)/.test(req.path)) return next()
      if (path.extname(req.path)) return next()
      return sendIndex(req, res)
    })
  }
}

module.exports = { install, readManifest, securityWarnings, buildIndexHtml }
