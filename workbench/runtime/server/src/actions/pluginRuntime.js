'use strict'
// plugin/runtime/* —— 文件夹插件的 action 边界（与数据库型 plugin/* 并存，互不覆盖）。
//
// 四个 action 全部要求登录态（guard(user)），绝不进 PUBLIC：
//   list    扫描插件目录 + 合并按 {ownerUserId, botAppId} 隔离的启用状态
//   toggle  切换启用状态，写 bot_config(type=plugin_runtime_state)
//   rescan  重新扫描（每次调用本来就是实时读盘，此处给出明确语义与时间戳）
//   query   执行插件入口，返回统一 envelope；停用插件拒绝执行
//
// 统一响应沿用 _common 的 ok/fail；执行类错误额外带 error:{code,message,pluginId}，
// 前端逐字展示，不把插件错误包装成「查询成功」。
const runtime = require('../pluginRuntime')
const pluginHttp = require('../pluginHttp')
const creds = require('../pluginCredentials')
const { scope, guard, ok, fail } = require('./_common')

const STATE_TYPE = 'plugin_runtime_state'
const SHOWAPI = { host: 'route.showapi.com', path: '/1164-2', timeoutMs: 6500, maxBytes: 512 * 1024 }

// 执行在线插件时把「受控 HTTP + 凭据读取器」交给运行时；插件只拿到
// ctx.requestJson，拿不到 coll / 明文 AppKey / 原始网络模块。
function runOpts(user, coll, disabled) {
  return {
    disabled: disabled === true,
    http: pluginHttp,
    credentialFor: name => creds.valueFor(coll, user, name)
  }
}

async function readDisabled(user, coll) {
  try {
    const row = await coll('bot_config').findOne({ ...scope(user), type: STATE_TYPE })
    const d = row && row.disabled
    return { disabled: (d && typeof d === 'object' && !Array.isArray(d)) ? d : {}, persisted: true, error: '' }
  } catch (e) {
    // 只读目录不依赖数据库；状态读不出来时如实标未持久化，绝不假装开关已保存。
    return { disabled: {}, persisted: false, error: '启用状态读取失败：' + String((e && e.message) || e) }
  }
}

function publicInfo(p, enabled) {
  return {
    id: p.id, name: p.name || p.id, version: p.version || '', description: p.description || '',
    category: p.category || '未分类', author: p.author || '',
    builtin: !!p.builtin,
    state: p.state, error: p.error || null, enabled: !!enabled,
    entry: p.entry || '', capabilities: p.capabilities || [], commands: p.commands || [],
    input: p.input || {}, output: p.output || {}, config: p.config || {},
    assetNames: p.assetNames || [], placeholderExists: !!p.placeholderExists,
    hasReadme: !!p.hasReadme,
    imageSource: (p.config && p.config.imageSource) || 'local',
    network: p.network ? { enabled: !!p.network.enabled, host: String(p.network.host || ''),
      allowPaths: (p.network.allowPaths || []).slice() } : null,
    root: p.dir || ''
  }
}

function regAll(reg) {
  reg('plugin/runtime/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const state = await readDisabled(user, coll)
    const scan = runtime.scanPlugins()
    const plugins = scan.plugins.map(p => publicInfo(p, state.disabled[p.id] !== true))
    return ok({
      plugins, root: scan.root, scannedAt: scan.scannedAt,
      count: scan.count, errorCount: scan.errorCount, errors: scan.errors,
      rootError: scan.rootError, statePersisted: state.persisted, stateError: state.error
    })
  })

  reg('plugin/runtime/rescan', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const state = await readDisabled(user, coll)
    const scan = runtime.scanPlugins()
    const plugins = scan.plugins.map(p => publicInfo(p, state.disabled[p.id] !== true))
    return ok({
      plugins, root: scan.root, scannedAt: scan.scannedAt,
      count: scan.count, errorCount: scan.errorCount, errors: scan.errors,
      rootError: scan.rootError, statePersisted: state.persisted, stateError: state.error,
      rescanned: true
    }, '已重新扫描插件目录：' + scan.count + ' 个插件' + (scan.errorCount ? '（' + scan.errorCount + ' 个异常）' : ''))
  })

  reg('plugin/runtime/toggle', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String((payload && (payload.id || payload.pluginId)) || '')
    if (!id) return fail('缺少插件 ID')
    const info = runtime.inspectPlugin(null, id)
    if (info.state === 'error') return fail('插件不可用：' + info.error.message, 422)
    const state = await readDisabled(user, coll)
    const current = state.disabled[id] !== true
    const next = payload.enabled === undefined ? !current : !!payload.enabled
    const disabled = { ...state.disabled }
    if (next) delete disabled[id]
    else disabled[id] = true
    try {
      const s = scope(user)
      const c = coll('bot_config')
      const row = await c.findOne({ ...s, type: STATE_TYPE })
      if (row) await c.updateOne({ ...s, type: STATE_TYPE }, { $set: { disabled, _updateTime: new Date() } })
      else await c.insertOne({ ...s, type: STATE_TYPE, disabled, _updateTime: new Date() })
    } catch (e) {
      return fail('启用状态保存失败：' + String((e && e.message) || e))
    }
    return ok({ id, enabled: next }, next ? '插件已启用' : '插件已停用')
  })

  reg('plugin/runtime/query', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String((payload && (payload.id || payload.pluginId)) || '')
    if (!id) return fail('缺少插件 ID')
    const state = await readDisabled(user, coll)
    const r = await runtime.runPlugin(null, id, payload.input, runOpts(user, coll, state.disabled[id] === true))
    if (!r.ok) {
      // 业务错误（如「未收录该菜名」）按原样逐字回，保留 error.code 供前端分层提示。
      return {
        ok: false, code: r.code, message: r.error.message,
        data: { pluginId: id, error: r.error, meta: r.meta, payload: r.data }
      }
    }
    return ok({ pluginId: id, result: r.data, meta: r.meta })
  })

  // ── 卸载：真实删除该插件目录（前端二次确认后调用）；登录态门控 ──
  reg('plugin/runtime/uninstall', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String((payload && (payload.id || payload.pluginId)) || '')
    if (!id) return fail('缺少插件 ID')
    const r = runtime.uninstallPlugin(null, id)
    if (!r.ok) return fail(r.error.message, 422)
    // 顺手清掉 bot_config 里该插件的禁用标记，避免同名重新导入后误显「已停用」。
    try {
      const state = await readDisabled(user, coll)
      if (state.disabled && state.disabled[id] === true) {
        const disabled = { ...state.disabled }
        delete disabled[id]
        const s = scope(user)
        const c = coll('bot_config')
        const row = await c.findOne({ ...s, type: STATE_TYPE })
        if (row) await c.updateOne({ ...s, type: STATE_TYPE }, { $set: { disabled, _updateTime: new Date() } })
        else await c.insertOne({ ...s, type: STATE_TYPE, disabled, _updateTime: new Date() })
      }
    } catch (e) { /* 目录已删；状态清理失败只记录，不阻断卸载成功 */ }
    return ok({ id, removed: true }, '插件「' + id + '」已卸载（目录已删除，点「重新扫描」刷新列表）')
  })

  // ── 在线数据源凭据：只回掩码，留空不修改，显式 clear 才清空 ──
  reg('plugin/runtime/credential/get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) {
      return ok(creds.publicView(null, user), '未绑定激活机器人，在线数据源凭据按机器人隔离')
    }
    const row = await creds.read(coll, user)
    return ok(creds.publicView(row, user), row ? '已读取在线数据源凭据（仅掩码）' : '尚未配置在线数据源凭据')
  })

  reg('plugin/runtime/credential/set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法保存在线数据源凭据', 400)
    const saved = await creds.save(coll, user, payload || {})
    if (saved.error) return fail(saved.error, 400)
    const bits = []
    if (saved.changed.length) bits.push('已更新 ' + saved.changed.join(' / '))
    if (saved.cleared.length) bits.push('已清空 ' + saved.cleared.join(' / '))
    if (!bits.length) bits.push('没有需要写入的改动（留空表示不修改已保存的值）')
    // 内存兜底不是持久化成功，必须如实标注，不能把「保存成功」当假绿。
    if (!saved.persisted) bits.push('⚠ 本机数据库写入失败，本次仅暂存于内存，重启后会丢失')
    return ok(Object.assign({ changed: saved.changed, cleared: saved.cleared,
      persisted: saved.persisted }, creds.publicView(saved.row, user)), bits.join('；'))
  })

  // 真自检：拿已保存的 AppKey 真调 1164-2「菜谱分类」，上游错误逐字回。
  // 没有 AppKey 时一律不发请求（fail-closed），绝不拿演示数据冒充连通成功。
  reg('plugin/runtime/credential/test', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法检查在线数据源', 400)
    const row = await creds.read(coll, user)
    const key = String((row && row.values && row.values.showapiAppKey) || '')
    if (!key) return fail('尚未保存 ShowAPI AppKey：请先在「在线数据源」填入并保存，再检查连通', 400)
    const r = await pluginHttp.requestJson({
      host: SHOWAPI.host, allowHosts: [SHOWAPI.host], allowPaths: [SHOWAPI.path],
      path: SHOWAPI.path, method: 'POST', form: {}, appKey: key,
      timeoutMs: SHOWAPI.timeoutMs, maxBytes: SHOWAPI.maxBytes,
      scheme: 'https', port: 443
    })
    if (!r.ok) return fail('ShowAPI 连通性检查失败：' + r.error.message, 502)
    const d = r.data || {}
    if (Number(d.showapi_res_code) !== 0) {
      return fail('ShowAPI 返回错误 ' + String(d.showapi_res_code) + '：' +
        String(d.showapi_res_error || '（上游未给出原因）'), 502)
    }
    const body = (d.showapi_res_body && typeof d.showapi_res_body === 'object') ? d.showapi_res_body : {}
    if (String(body.ret_code || '0') !== '0') {
      return fail('ShowAPI 业务失败：' + String(body.msg || body.remark || '（上游未给出原因）'), 502)
    }
    const cats = Object.keys(body).filter(k => k !== 'remark' && k !== 'ret_code' &&
      body[k] && typeof body[k] === 'object' && !Array.isArray(body[k]))
    return ok({ checked: true, host: SHOWAPI.host, path: SHOWAPI.path,
      categoryCount: cats.length, bytes: r.bytes, ms: r.ms,
      resId: String(d.showapi_res_id || '') },
      'ShowAPI AppKey 可用 · 分类接口返回 ' + cats.length + ' 个一级分类 · ' + r.ms + 'ms')
  })

  // ── 显式明文回显：仅用户点「显示」时返回 ShowAPI AppKey 明文 ──
  // 「明文绝不回传」的受控例外：默认 get 仍只回掩码；明文只在用户主动点击、
  // 登录 + 按机器人隔离作用域内一次性返回，前端显示后立即清除。
  reg('plugin/runtime/credential/reveal', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人', 400)
    const row = await creds.read(coll, user)
    const val = String((row && row.values && row.values.showapiAppKey) || '')
    if (!val) return fail('尚未配置 ShowAPI AppKey', 400)
    return ok({ key: 'showapiAppKey', value: val }, '已返回明文（仅本次显示，隐藏后立即清除）')
  })
}

// readDisabled 同时供 QQ 入站桥接层（server/src/pluginMessage.js）复用：
// 启用状态只在这里读一次，避免主程序出现第二套「谁启用了插件」的判据。
module.exports = { regAll, STATE_TYPE, publicInfo, readDisabled }
