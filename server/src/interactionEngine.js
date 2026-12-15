// 按钮点击交互引擎（桌面端「按钮配置及点击响应」独立引擎层）
// 只提供可被调用的纯函数 / 异步处理器；webhook 事件注册、网关接线由主 agent 完成。
// 严格按 cred.appId 隔离，缺 botAppId 时 fail-closed，绝不回退演示数据。
const kb = require('./keyboard')

const CFG_TYPE = 'button_config'
const COL_LOGS = 'interaction_logs'
const COL_CFG = 'bot_config'

// 需要主 agent 注册到 webhook / gateway 的事件类型（后几个是容错别名）
const INTERACTION_EVENTS = [
  'INTERACTION_CREATE',
  'BUTTON_CLICK',
  'MESSAGE_BUTTON_CLICK',
  'C2C_INTERACTION_CREATE',
  'GROUP_INTERACTION_CREATE'
]
function isInteractionEvent(t) {
  return typeof t === 'string' && INTERACTION_EVENTS.indexOf(t) >= 0
}

// ── 防御性 require ──
// replyCatalog.js 由并行任务提供，可能尚未生成。逐级降级：
//   ./replyCatalog → ./data/commandDefs → 云函数命令定义表 → 空实现
// 保证 replyCatalog.js 缺席时本模块仍能独立运行，绝不因缺文件崩溃。
function resolveFromDefs(text, defs) {
  const t = String(text == null ? '' : text).trim()
  if (!t) return null
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i] || {}
    const names = [d.n].concat(Array.isArray(d.a) ? d.a : [])
    for (let j = 0; j < names.length; j++) {
      const n = names[j] == null ? '' : String(names[j])
      if (!n) continue
      // 精确命中主名 / 别名，或「命令 + 空格参数」前缀
      if (t === n || t.indexOf(n + ' ') === 0) {
        return { content: String(d.r || ''), keyboard: kb.toOfficial(d.k || null), msgType: 0 }
      }
    }
  }
  return null
}

let _catalog = null
function getReplyCatalog() {
  if (_catalog) return _catalog
  const tries = [
    './replyCatalog',
    './data/commandDefs',
    '../../cloudfunctions/qq-bot-api/command_defs'
  ]
  for (let i = 0; i < tries.length; i++) {
    try {
      const m = require(tries[i])
      if (m && typeof m.resolve === 'function') {
        _catalog = { source: tries[i], resolve: m.resolve, fallback: false, defsCount: 0 }
        return _catalog
      }
      const defs = m && (m.COMMAND_DEFS || (Array.isArray(m) ? m : null))
      if (Array.isArray(defs) && defs.length) {
        _catalog = {
          source: tries[i],
          resolve: function (text) { return resolveFromDefs(text, defs) },
          fallback: true,
          defsCount: defs.length
        }
        return _catalog
      }
    } catch (e) {
      // 文件不存在或依赖缺失：继续下一级
    }
  }
  _catalog = { source: 'none', resolve: function () { return null }, fallback: true, defsCount: 0 }
  return _catalog
}

// 把 replyCatalog.resolve 的多种返回形态归一化为 { content, keyboard, msgType }
function normalizeResolved(r) {
  if (r == null || typeof r === 'boolean' || typeof r === 'number') return null
  if (typeof r === 'string') {
    return r.trim() ? { content: r, keyboard: null, msgType: 0 } : null
  }
  if (typeof r !== 'object') return null
  if (r.ok === false || r.handled === false) return null
  const content = r.content != null ? r.content
    : (r.text != null ? r.text
      : (r.reply != null ? r.reply
        : (r.markdown != null ? r.markdown
          : (r.r != null ? r.r : ''))))
  const keyboard = r.keyboard != null ? r.keyboard : (r.k != null ? r.k : null)
  const text = String(content == null ? '' : content)
  if (!text.trim() && !keyboard) return null
  return {
    content: text,
    keyboard: keyboard ? kb.toOfficial(keyboard) : null,
    msgType: r.msgType != null ? r.msgType : 0
  }
}

// 优先 replyCatalog.resolve(data, db, ctx)；ctx.resolve / ctx.replyCatalog.resolve 可作显式注入
async function resolveReply(text, db, ctx) {
  const c = ctx || {}
  const injected = c.resolve || (c.replyCatalog && c.replyCatalog.resolve)
  const fn = injected || getReplyCatalog().resolve
  let r = null
  try {
    r = await fn(text, db, c)
  } catch (e) {
    return null // 目录解析失败不得影响点击链路
  }
  return normalizeResolved(r)
}

function appIdOf(cred) {
  const v = cred && (cred.botAppId || cred.appId)
  return v ? String(v) : ''
}
function ownerOf(cred, ctx) {
  const c = ctx || {}
  return c.ownerUserId || c.uid || (cred && (cred.ownerUserId || cred.uid)) || ''
}

// 统一返回 { handled, content, keyboard, msgType, note? }
async function handleInteraction(args) {
  const a = args || {}
  const db = a.db
  const cred = a.cred || {}
  const event = a.event
  const ctx = a.ctx || {}
  const base = { handled: false, content: '', keyboard: null, msgType: 0 }

  // fail-closed：缺 botAppId 直接拒绝，绝不回退演示数据
  const appId = appIdOf(cred)
  if (!appId) {
    return Object.assign({}, base, { note: '未绑定激活机器人' })
  }

  const hit = kb.buttonDataOf(event)
  let out
  let replySource
  if (!hit || !hit.data) {
    out = Object.assign({}, base, { note: '未解析到按钮数据' })
    replySource = 'unparsed'
  } else if (kb.isLink(hit.data)) {
    out = { handled: true, content: '请在浏览器打开链接：' + hit.data, keyboard: null, msgType: 0 }
    replySource = 'link'
  } else if (hit.enter === false) {
    // 点了不自动发送：只给前缀提示，不执行命令，避免误触发
    out = { handled: true, content: '已为你填好指令前缀，请补上参数后发送：' + hit.data, keyboard: null, msgType: 0 }
    replySource = 'enter_false'
  } else {
    const resolved = await resolveReply(hit.data, db, ctx)
    if (resolved) {
      out = { handled: true, content: resolved.content, keyboard: resolved.keyboard, msgType: resolved.msgType }
      replySource = 'replyCatalog'
    } else {
      out = Object.assign({}, base) // 未命中 → 让上层走普通消息链路
      replySource = 'miss'
    }
  }

  // 所有点击真落库；写入失败不得影响回复
  try {
    if (db && db.collection) {
      await db.collection(COL_LOGS).insertOne({
        botAppId: appId,
        ownerUserId: ownerOf(cred, ctx),
        buttonId: hit ? (hit.buttonId || '') : '',
        data: hit ? hit.data : '',
        createdAt: new Date(),
        handled: out.handled,
        replySource: replySource
      })
    }
  } catch (e) {
    // 落库失败不影响回复
  }
  return out
}

// 内存模式兼容：全量 toArray 后 JS 排序 + slice，不用 sort / limit
async function listLogs(db, cred, limit) {
  const appId = appIdOf(cred)
  if (!appId || !db || !db.collection) return []
  let rows = []
  try {
    const r = await db.collection(COL_LOGS).find({ botAppId: appId }).toArray()
    rows = Array.isArray(r) ? r.slice() : []
  } catch (e) {
    return []
  }
  // 双保险：某些内存实现可能忽略查询条件，按 appId 再过滤一次
  const mine = rows.filter(function (x) { return x && x.botAppId === appId })
  mine.sort(function (x, y) {
    return new Date(y.createdAt || 0).getTime() - new Date(x.createdAt || 0).getTime()
  })
  const n = (limit == null) ? 50 : Math.max(0, parseInt(limit, 10) || 0)
  return mine.slice(0, n)
}

// 按钮配置存 bot_config 的 type:'button_config' 分区（findOne + updateOne / insertOne）
// 不自己注册 action，主 agent 会接。返回官方键盘结构。
async function saveButtonConfig(db, cred, patch) {
  const appId = appIdOf(cred)
  if (!appId || !db || !db.collection) return null
  const keyboard = kb.fromMenuConfig(patch)
  const c = db.collection(COL_CFG)
  const scope = { botAppId: appId, type: CFG_TYPE }
  const row = await c.findOne(scope)
  const set = { keyboard: keyboard, config: patch == null ? null : patch, _updateTime: new Date() }
  if (row) {
    await c.updateOne(scope, { $set: set })
  } else {
    await c.insertOne(Object.assign({}, scope, { ownerUserId: ownerOf(cred, null) }, set))
  }
  return keyboard
}
async function getButtonConfig(db, cred) {
  const appId = appIdOf(cred)
  if (!appId || !db || !db.collection) return null
  const row = await db.collection(COL_CFG).findOne({ botAppId: appId, type: CFG_TYPE })
  if (!row || row.botAppId !== appId) return null // 双保险隔离
  if (row.keyboard) return kb.toOfficial(row.keyboard)
  return kb.fromMenuConfig(row.config)
}

function previewKeyboard(config) {
  const keyboard = kb.fromMenuConfig(config)
  return { keyboard: keyboard, validation: kb.validate(keyboard) }
}

module.exports = {
  INTERACTION_EVENTS: INTERACTION_EVENTS,
  isInteractionEvent: isInteractionEvent,
  handleInteraction: handleInteraction,
  listLogs: listLogs,
  saveButtonConfig: saveButtonConfig,
  getButtonConfig: getButtonConfig,
  previewKeyboard: previewKeyboard,
  getReplyCatalog: getReplyCatalog
}
