// slice/* + plugin/* actions：插片中心 / 插件管理核心切片（P3）
// 契约对齐小程序 pages/plugins/plugins.js + cloudfunctions/qq-bot-api/index.js 的
// handleSliceList|SetEnabled / handlePluginFullList|Toggle|Export|Import。
//
// 关键：full_list 的 enabled/loaded 必须以「模块开关」单一权威源归一，避免内置卡与第三方卡
//       对同一模块显示相反状态（REFERENCE.md 记录的「切换后重进仍显示关闭」连锁症状）。
// 归属：{ownerUserId, botAppId} 双键隔离；导入/删除/开关均先查归属。
const { BUILTIN_MODULES } = require('./commands')
const { scanPlugins, collectPackFiles, installPluginPack } = require('../pluginRuntime')
const { readDisabled } = require('./pluginRuntime')
const { scope, guard, ok, fail, newId } = require('./_common')

// 插片清单（桌面端首版已实现的导航页；locked 表示常开、不允关闭）
const SLICE_MANIFEST = [
  { id: 'group', name: '群管理', category: '群务', desc: '群列表 / 禁言 / 欢迎词', locked: true, defaultOn: true },
  { id: 'subscribe', name: '订阅中心', category: '群务', desc: '定时推送订阅', defaultOn: true },
  { id: 'channel', name: '频道管理', category: '频道', desc: '子频道 / 论坛 / 权限', defaultOn: true },
  { id: 'media', name: '富媒体', category: '消息', desc: '图 / 视频 / 文件发送', defaultOn: true },
  { id: 'c2c', name: '单聊', category: '消息', desc: '私聊消息与撤回', defaultOn: true },
  { id: 'control', name: '控制面板', category: '系统', desc: '启停 / 日志 / 日报', locked: true, defaultOn: true },
  { id: 'commands', name: '命令库', category: '系统', desc: '命令 / 关键词 / 模板', defaultOn: true },
  { id: 'settings', name: '设置', category: '系统', desc: '机器人绑定 / Intents', locked: true, defaultOn: true },
  { id: 'profile', name: '个人中心', category: '系统', desc: '档案 / 通知', locked: true, defaultOn: true },
  { id: 'plugins', name: '插片中心', category: '系统', desc: '模块开关与插件', locked: true, defaultOn: true },
  { id: 'games', name: '互动游戏', category: '娱乐', desc: '抽卡 / 卧底 / 摇一摇', defaultOn: false },
  { id: 'garden', name: '花园养花', category: '娱乐', desc: '养花子包（P4 平移）', defaultOn: false }
]

function defaultEnabled() {
  const o = {}
  for (const s of SLICE_MANIFEST) o[s.id] = !!s.defaultOn
  return o
}

// 模块卡片的分类筛选只接受「像分类」的短标签（≤12 字）。
// 🚨 内置模块没有真实分类字段，它的 desc 是 30~40 字的用法长句；此前
//    `category: m.desc` 让每个模块各生成一个超长 tab，筛选区被铺成一屏文字墙
//    （用户截图：账号绑定 / 花园游戏 / 我的花园 … 共 16 行）。
//    这里统一收敛：内置模块归「内置模块」，第三方分类过长或为空归「未分类」，
//    绝不把描述当分类。
const CATEGORY_MAX = 12
function categoryOf(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s || s.length > CATEGORY_MAX) return '未分类'
  return s
}

// 导出时的「测试数据」：manifest 里声明的示例 + 用户当前试运行输入（去重，最多 8 条）。
// 只带输入，不带历史返回——返回里可能有上游数据/本地路径，不适合随模板外发。
function buildTests(info, sample) {
  const out = []
  const ex = info && info.input && Array.isArray(info.input.examples) ? info.input.examples : []
  for (const x of ex.slice(0, 8)) {
    const s = String(x == null ? '' : x).trim()
    if (s) out.push({ name: '示例', input: s.slice(0, 200) })
  }
  const cur = String(sample || '').trim().slice(0, 200)
  if (cur && !out.some(t => t.input === cur)) out.unshift({ name: '当前试运行输入', input: cur })
  return out.slice(0, 8)
}

// 文件夹插件的启用状态写 bot_config(type=plugin_runtime_state)，
// 与 plugin/runtime/toggle 同一个权威源；导入时若要「装完即停用」就写这里。
async function setRuntimeDisabled(user, coll, id, disabled) {
  const s = scope(user)
  const c = coll('bot_config')
  const row = await c.findOne({ ...s, type: 'plugin_runtime_state' })
  const cur = (row && row.disabled) || {}
  const next = { ...cur }
  if (disabled) next[id] = true
  else delete next[id]
  if (row) await c.updateOne({ ...s, type: 'plugin_runtime_state' }, { $set: { disabled: next, _updateTime: new Date() } })
  else await c.insertOne({ ...s, type: 'plugin_runtime_state', disabled: next, _updateTime: new Date() })
}

function regAll(reg) {
  // ── 插片开关 ──
  reg('slice/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const row = await coll('slice_enabled').findOne(scope(user))
    return ok({ enabled: Object.assign(defaultEnabled(), (row && row.enabled) || {}), loggedIn: true, manifest: SLICE_MANIFEST })
  })

  reg('slice/set_enabled', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const incoming = payload.enabled
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return fail('缺少 enabled 对象')
    // 只接受清单内的 id，且常开插片强制保持开启（避免把设置/个人中心关掉后无处恢复）
    const merged = Object.assign(defaultEnabled(), (await readEnabled(user, coll)))
    for (const k of Object.keys(incoming)) {
      if (!Object.prototype.hasOwnProperty.call(merged, k)) continue
      const meta = SLICE_MANIFEST.find(s => s.id === k)
      merged[k] = meta && meta.locked ? true : !!incoming[k]
    }
    const s = scope(user)
    const c = coll('slice_enabled')
    const row = await c.findOne(s)
    if (row) await c.updateOne(s, { $set: { enabled: merged, _updateTime: new Date() } })
    else await c.insertOne({ ...s, appId: user.botAppId || '', enabled: merged, _updateTime: new Date() })
    return ok({ enabled: merged }, '插片开关已保存')
  })

  async function readEnabled(user, coll) {
    const row = await coll('slice_enabled').findOne(scope(user))
    return (row && row.enabled) || {}
  }

  // ── 插件 / 模块统一列表 ──
  reg('plugin/full_list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const state = await coll('bot_config').findOne({ ...s, type: 'modules_override' })
    const moduleState = (state && state.moduleEnabled) || {}
    const builtins = BUILTIN_MODULES.map(m => ({
      _id: 'builtin_' + m.id, id: m.id, name: m.name, category: '内置模块',
      description: m.desc, isBuiltin: true, isThirdParty: false,
      enabled: moduleState[m.id] !== false, loaded: true,
      commandCount: m.commands.length, commands: m.commands, manifest: null
    }))
    // 「内置模板」文件夹插件（server/plugins/<id>/manifest.json 带 builtin:true）：
    // 与 BUILTIN_MODULES 并列进入「内置模块」网格，但绝不进 BUILTIN_MODULES 本身
    // （BUILTIN_MODULES 同时喂 QQ 命令库，混进去会让菜单里出现重复模块）。
    // 它们带「内置模板」标记，且**可参与启用/停用开关（与下方文件夹区共用同一开关状态）**，
    // 也可在下方文件夹区「卸载」（卸载会真实删除目录）。enabled 取自
    // plugin_runtime_state.disabled（单一权威源），与 plugin/runtime/toggle 一致。
    let fpBuiltins = []
    try {
      const scan = scanPlugins()
      const rt = await readDisabled(user, coll)
      const disabledMap = (rt && rt.disabled) || {}
      fpBuiltins = scan.plugins
        .filter(p => p.state === 'ready' && p.builtin === true)
        .map(p => ({
          _id: 'fp_builtin_' + p.id, id: p.id, name: p.name, category: categoryOf(p.category),
          description: p.description, isBuiltin: true, isThirdParty: false,
          builtinFolder: true, locked: false, enabled: disabledMap[p.id] !== true, loaded: true,
          commandCount: (p.commands || []).length, commands: (p.commands || []),
          tests: buildTests(p, ''),
          version: p.version, manifest: null
        }))
    } catch (e) { fpBuiltins = [] }
    const allBuiltins = builtins.concat(fpBuiltins)
    const rows = await coll('plugins').find(s).toArray()
    // 按业务 id 去重；与内置模块 id 碰撞时，enabled 一律以 moduleState 单一权威源归一
    const seen = new Map()
    for (const p of rows) {
      const id = String((p.manifest && p.manifest.id) || p.id || p._id || '')
      if (!id) continue
      const collide = Object.prototype.hasOwnProperty.call(moduleState, id)
      const normEnabled = collide ? !!moduleState[id] : (p.enabled !== false)
      seen.set(id, {
        ...p, _id: id, id, category: categoryOf(p.category), isBuiltin: false, isThirdParty: true,
        loaded: normEnabled, enabled: normEnabled,
        commandCount: Number(p.commandCount || 0), commands: p.commands || []
      })
    }
    const thirdParty = Array.from(seen.values())
    const cats = Array.from(new Set(allBuiltins.map(x => x.category).concat(thirdParty.map(x => x.category))))
    const categories = ['全部'].concat(cats.filter(c => c && c !== '全部'))
    return ok({
      list: allBuiltins.concat(thirdParty), builtins: allBuiltins, thirdParty, categories,
      totalBuiltins: allBuiltins.length, totalThirdParty: thirdParty.length,
      thirdPartyOnCount: thirdParty.filter(p => p.enabled).length
    })
  })

  reg('plugin/toggle', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.pluginId || '')
    if (!id) return fail('缺少插件 ID')
    const s = scope(user)
    // 内置模块开关写 bot_config.modules_override；第三方写 plugins.enabled
    const builtin = BUILTIN_MODULES.find(m => m.id === id)
    if (builtin) {
      const state = await coll('bot_config').findOne({ ...s, type: 'modules_override' })
      const moduleState = (state && state.moduleEnabled) || {}
      const next = payload.enabled === undefined ? moduleState[id] === false : !!payload.enabled
      moduleState[id] = next
      if (state) await coll('bot_config').updateOne({ ...s, type: 'modules_override' }, { $set: { moduleEnabled: moduleState } })
      else await coll('bot_config').insertOne({ ...s, type: 'modules_override', moduleEnabled: moduleState })
      return ok({ id, enabled: next, isBuiltin: true }, '模块开关已保存')
    }
    const p = await coll('plugins').findOne({ ...s, id })
    if (!p) return fail('插件不存在或无权修改', 404)
    const next = payload.enabled === undefined ? !(p.enabled !== false) : !!payload.enabled
    await coll('plugins').updateOne({ ...s, id }, { $set: { enabled: next, _updateTime: new Date() } })
    return ok({ id, enabled: next, isBuiltin: false }, next ? '插件已启用' : '插件已停用')
  })

  reg('plugin/delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const ids = Array.isArray(payload.ids) ? payload.ids : (payload.id ? [payload.id] : [])
    if (!ids.length) return fail('缺少插件 ID')
    if (ids.some(i => BUILTIN_MODULES.some(m => m.id === i))) return fail('内置模块不可删除，只能停用', 400)
    const s = scope(user)
    let deleted = 0
    for (const id of ids) {
      const p = await coll('plugins').findOne({ ...s, id })
      if (!p) continue
      await coll('plugins').deleteOne({ ...s, id }); deleted++
    }
    return ok({ deleted }, '已删除 ' + deleted + ' 个插件')
  })

  // ── 导出：三种形态共用一套包格式（version 2）──
  //   单卡导出（payload.id）＝ 完整模板包：folder 插件连源码/资源/data 一起打进去，
  //     导入到另一台机器即可直接运行；db 插件带命令 + 设置 + 测试用例。
  //   全量导出（无 id/ids）＝ 清单级备份：不夹带 folder 插件的大资源，避免几十 MB 的包。
  //   内置模块（BUILTIN_MODULES）只导出配置快照，导入侧必跳过（随程序发布，不覆盖）。
  //   任何形态都不导出归属键、内部 _id、凭据明文。
  reg('plugin/export', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const p0 = payload && typeof payload === 'object' ? payload : {}
    const single = String(p0.id || p0.pluginId || '').trim()
    const ids = Array.isArray(p0.ids) ? p0.ids.map(String) : (single ? [single] : null)
    const sample = String(p0.sample || '').slice(0, 200)
    const includeData = p0.includeData !== false

    const moduleRow = await coll('bot_config').findOne({ ...s, type: 'modules_override' })
    const moduleState = (moduleRow && moduleRow.moduleEnabled) || {}
    const rt = await readDisabled(user, coll)
    const disabledMap = (rt && rt.disabled) || {}
    const scan = scanPlugins()
    const folderMap = new Map(scan.plugins.map(p => [p.id, p]))
    const rows = await coll('plugins').find(s).toArray()
    const dbMap = new Map()
    for (const row of rows) {
      const id = String((row.manifest && row.manifest.id) || row.id || '')
      if (id) dbMap.set(id, row)
    }

    const wanted = ids || Array.from(new Set(
      BUILTIN_MODULES.map(m => m.id).concat(Array.from(folderMap.keys())).concat(Array.from(dbMap.keys()))
    ))
    const out = []
    const skipped = []
    for (const id of wanted) {
      const bm = BUILTIN_MODULES.find(m => m.id === id)
      if (bm) {
        out.push({
          id, kind: 'builtin', name: bm.name, category: '内置模块', description: bm.desc, version: '',
          commands: bm.commands || [], manifest: null,
          settings: { enabled: moduleState[id] !== false },
          tests: sample ? [{ name: '当前试运行输入', input: sample }] : [],
          note: '内置模块随程序发布，这里是配置快照；导入时会被跳过，不会覆盖程序内置实现'
        })
        continue
      }
      const fp = folderMap.get(id)
      if (fp && fp.state === 'ready') {
        const item = {
          id, kind: 'folder', name: fp.name, category: categoryOf(fp.category), description: fp.description,
          version: fp.version || '', commands: fp.commands || [], manifest: null,
          settings: {
            enabled: disabledMap[id] !== true,
            config: fp.config || {}, input: fp.input || {}, output: fp.output || {}
          },
          tests: buildTests(fp, sample)
        }
        // 只有单卡导出才夹带源码/资源；全量导出保持轻量
        if (single) {
          const pack = collectPackFiles(null, id, { includeData })
          if (pack.ok) { item.files = pack.data.files; item.bytes = pack.data.bytes }
          else skipped.push(id + '（' + pack.error.message + '）')
        }
        out.push(item)
        continue
      }
      const p = dbMap.get(id)
      if (p) {
        const mf = p.manifest && typeof p.manifest === 'object' ? p.manifest : { id }
        out.push({
          id, kind: 'db', name: p.name || id, category: p.category || '', description: p.description || '',
          version: String(mf.version || ''), commands: p.commands || [], manifest: mf,
          settings: {
            enabled: p.enabled !== false,
            config: (mf && mf.config && typeof mf.config === 'object') ? mf.config : {}
          },
          tests: Array.isArray(p.tests) && p.tests.length
            ? p.tests.slice(0, 8)
            : (sample ? [{ name: '当前试运行输入', input: sample }] : [])
        })
        continue
      }
      skipped.push(id + '（不存在或不可读）')
    }

    const pack = {
      version: 2,
      kind: 'botbuddy-plugin-pack',
      exportedAt: new Date().toISOString(),
      note: '不含归属键 / 内部 _id / 任何凭据明文；单卡导出（每张卡片上的「导出」）会连源码与资源一起打包，导入即安装可用；此处全量导出只是清单级备份',
      plugins: out
    }
    return ok({
      json: JSON.stringify(pack, null, 2),
      count: out.length,
      ids: out.map(x => x.id),
      kinds: out.reduce((a, x) => { a[x.kind] = (a[x.kind] || 0) + 1; return a }, {}),
      hasFiles: out.some(x => Array.isArray(x.files) && x.files.length),
      skipped
    })
  })

  reg('plugin/import', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    let parsed = payload && payload.data
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed) } catch (e) { return fail('JSON 解析失败: ' + e.message) } }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.plugins) ? parsed.plugins : null)
    if (!list || !list.length) return fail('导入内容为空或格式不正确（应为插件数组或 {plugins:[...]}）')
    const s = scope(user)
    let added = 0, updated = 0, installed = 0, skipped = 0
    const failed = []
    for (const raw of list) {
      const row = raw && typeof raw === 'object' ? raw : {}
      const id = String(row.id || (row.manifest && row.manifest.id) || '').trim()
      if (!id) { failed.push('有条目缺少 id，已跳过'); continue }
      const kind = String(row.kind || '')
      // 内置模块随程序发布，导入绝不覆盖（只导出快照，回来时如实跳过）
      if (kind === 'builtin' || BUILTIN_MODULES.some(m => m.id === id)) { skipped++; continue }

      // folder 模板包：带 files 即按「安装插件目录」处理，装完就能被扫描到并直接运行
      if (kind === 'folder' || (Array.isArray(row.files) && row.files.length)) {
        const r = installPluginPack(null, row)
        if (!r.ok) { failed.push(id + '：' + r.error.message); continue }
        installed++
        const wantOn = !(row.settings && row.settings.enabled === false)
        if (!wantOn) {
          try { await setRuntimeDisabled(user, coll, id, true) } catch (e) {
            failed.push(id + '：已安装但启用状态保存失败：' + String((e && e.message) || e))
          }
        }
        continue
      }

      // DB 型插件：命令文本 + 设置 + 测试用例（导入后即可被 plugin/* 与命令库使用）
      const exist = await coll('plugins').findOne({ ...s, id })
      const doc = {
        name: String(row.name || id), category: String(row.category || '未分类'),
        description: String(row.description || ''), commands: Array.isArray(row.commands) ? row.commands : [],
        enabled: !(row.settings && row.settings.enabled === false) && row.enabled !== false,
        commandCount: Array.isArray(row.commands) ? row.commands.length : 0,
        settings: (row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)) ? row.settings : {},
        tests: Array.isArray(row.tests) ? row.tests.slice(0, 8) : [],
        manifest: row.manifest || { id }, _updateTime: new Date()
      }
      if (exist) { await coll('plugins').updateOne({ ...s, id }, { $set: doc }); updated++ }
      else { await coll('plugins').insertOne({ ...s, ...doc, id, _id: id, createdAt: new Date() }); added++ }
    }
    const msg = '导入完成：安装插件 ' + installed + ' / 新增 ' + added + ' / 更新 ' + updated +
      (skipped ? ' / 跳过内置 ' + skipped : '') + (failed.length ? ' / 失败 ' + failed.length : '')
    return ok({ added, updated, installed, skipped, failed, total: added + updated + installed }, msg)
  })
}

module.exports = { regAll, SLICE_MANIFEST }
