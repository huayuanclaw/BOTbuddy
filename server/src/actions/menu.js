// 自定义菜单 / 指令面板域：menu/* + panel/*（对齐小程序 pages/menu/menu.js）。
//
// 菜单（QQ 群菜单）：{ type:'send_message'|'menu', name, send_message?, sub_menu_items?[] }
// 指令面板（QQ /v2/panels 四场景 c2c|group|channel|dm）：{ type:'command'|'link', name, desc, command?, url? }
//
// 平台硬限制（超限不报错但会被服务端静默截断 ⇒「配了却显示不全」，必须前端+后端双向拦）：
//   菜单名称 ≤ 32 字；面板 name ≤ 32 字、desc ≤ 90 字、单场景 ≤ 20 项。
const { scope, guard, ok, fail, newId } = require('./_common')
const kbd = require('../keyboard')

const SCENES = ['c2c', 'group', 'channel', 'dm']
const PANEL_MAX = 20
const NAME_MAX = 32
const DESC_MAX = 90

function trimName(s) { return String(s == null ? '' : s).trim().slice(0, NAME_MAX) }
function trimDesc(s) { return String(s == null ? '' : s).trim().slice(0, DESC_MAX) }

// 菜单只允许两种类型：发消息 / 二级菜单。类型非法直接拒，避免存进去 QQ 端不认。
function normMenu(buttons) {
  if (!Array.isArray(buttons)) return { error: 'buttons 必须是数组' }
  if (buttons.length > 10) return { error: '一级菜单最多 10 项' }
  const out = []
  for (const b of buttons) {
    const name = trimName(b && b.name)
    if (!name) return { error: '菜单名称不能为空' }
    const type = b.type === 'menu' ? 'menu' : 'send_message'
    if (type === 'menu') {
      const subs = Array.isArray(b.sub_menu_items) ? b.sub_menu_items : []
      if (!subs.length) return { error: '「' + name + '」是二级菜单，但没有任何子项' }
      if (subs.length > 5) return { error: '「' + name + '」子菜单最多 5 项' }
      out.push({
        type, name,
        sub_menu_items: subs.map(s => ({
          type: s && s.type === 'menu' ? 'menu' : 'send_message',
          name: trimName(s && s.name),
          send_message: String((s && s.send_message) || '').slice(0, 200)
        })).filter(s => s.name)
      })
    } else {
      const msg = String((b && b.send_message) || '').trim()
      if (!msg) return { error: '「' + name + '」缺少要发送的指令内容' }
      out.push({ type, name, send_message: msg.slice(0, 200) })
    }
  }
  return { buttons: out }
}

function normPanels(panels) {
  if (!Array.isArray(panels)) return { error: 'panels 必须是数组' }
  if (panels.length > PANEL_MAX) return { error: '单场景最多 ' + PANEL_MAX + ' 项（平台限制）' }
  const out = []
  for (const p of panels) {
    const name = trimName(p && p.name)
    if (!name) return { error: '面板项名称不能为空' }
    const type = p.type === 'link' ? 'link' : 'command'
    if (type === 'command' && !String((p && p.command) || '').trim()) {
      return { error: '「' + name + '」是指令类但没填指令内容' }
    }
    if (type === 'link' && !/^https?:\/\//i.test(String((p && p.url) || ''))) {
      return { error: '「' + name + '」的链接必须以 http(s):// 开头' }
    }
    out.push({
      id: (p && p.id) || newId('pn'),
      type, name, desc: trimDesc(p && p.desc),
      command: type === 'command' ? String(p.command).trim().slice(0, 100) : '',
      url: type === 'link' ? String(p.url).trim().slice(0, 300) : ''
    })
  }
  return { panels: out }
}

async function readConfig(user, coll, type) {
  return coll('bot_config').findOne({ ...scope(user), type })
}
async function writeConfig(user, coll, type, patch) {
  const c = coll('bot_config')
  const row = await readConfig(user, coll, type)
  if (row) {
    await c.updateOne({ ...scope(user), type }, { $set: { ...patch, _updateTime: new Date() } })
    return true
  }
  await c.insertOne({ ...scope(user), type, ...patch, _updateTime: new Date() })
  return true
}

function regAll(reg) {
  // ── 群菜单 ──
  reg('menu/query', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ buttons: [], configured: false, note: '未绑定激活机器人' })
    const row = await readConfig(user, coll, 'menu')
    return ok({ buttons: (row && row.buttons) || [], configured: !!(row && row.buttons && row.buttons.length), _updateTime: row ? row._updateTime : null })
  })

  reg('menu/set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法配置菜单', 400)
    const r = normMenu(payload.buttons)
    if (r.error) return fail(r.error)
    await writeConfig(user, coll, 'menu', { buttons: r.buttons })
    const back = await readConfig(user, coll, 'menu')
    if (!back) return fail('保存失败，请重试', 500)
    // P8：把菜单配置转成 QQ 官方内联键盘，供 button/send 随 Markdown 消息真下发。
    // 「常驻自定义菜单」需要平台单独的菜单 API 权限，桌面端未接 ⇒ pushed 仍如实为 false。
    const official = kbd.toOfficial({ items: back.buttons })
    const v = kbd.validate(official)
    return ok({
      buttons: back.buttons, keyboard: official, validation: v, pushed: false,
      note: '平台常驻菜单 API 未开放；已生成可随消息下发的官方键盘（按钮配置页可下发）'
    }, '菜单已保存（键盘已生成，未下发到平台菜单）')
  })

  reg('menu/clear', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload || payload.confirm !== true) return fail('需要显式 confirm=true 才能清空菜单')
    await writeConfig(user, coll, 'menu', { buttons: [] })
    return ok({ cleared: true }, '菜单已清空')
  })

  // ── 指令面板（四场景）──
  reg('panel/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const scene = SCENES.indexOf(payload.scene) >= 0 ? payload.scene : 'group'
    if (!user.botAppId) return ok({ scene, panels: [], limit: PANEL_MAX, note: '未绑定激活机器人' })
    const row = await readConfig(user, coll, 'panel_' + scene)
    return ok({ scene, panels: (row && row.panels) || [], limit: PANEL_MAX, nameMax: NAME_MAX, descMax: DESC_MAX })
  })

  reg('panel/set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法配置面板', 400)

    // 兼容两种真实契约（小程序里由两个页面分别调用，云端 handlePanelSet 也按 payload 形状分派）：
    // ① 命令库页下发 QQ 官方指令面板：{ items, scene, pinned } —— 严格档 名称 ≤8、总数 ≤24
    // ② 菜单页编辑场景面板：{ scene, panels } —— 平台档 名称 ≤32、说明 ≤90、单场景 ≤20
    // 两者共用同一个 action 名，因此必须在**同一个 handler**里分派；
    // 分开注册会静默互相覆盖（后注册者生效），属于最难查的那类 bug。
    if (Array.isArray(payload.items)) {
      const items = payload.items
      if (items.length > 24) return fail('指令面板总数不得超过 24 个（当前 ' + items.length + '）')
      const over = items.filter(i => String(i.name || '').length > 8)
      if (over.length) return fail('以下指令名超过 8 个字：' + over.map(i => i.name).join('、'))
      await writeConfig(user, coll, 'panel_config', {
        items, scene: SCENES.indexOf(payload.scene) >= 0 ? payload.scene : 'group',
        pinned: Array.isArray(payload.pinned) ? payload.pinned : []
      })
      return ok({ total: items.length, scene: payload.scene || 'group', mode: 'items' }, '面板配置已保存')
    }

    const scene = SCENES.indexOf(payload.scene) >= 0 ? payload.scene : ''
    if (!scene) return fail('场景非法（c2c / group / channel / dm）')
    const r = normPanels(payload.panels)
    if (r.error) return fail(r.error)
    await writeConfig(user, coll, 'panel_' + scene, { scene, panels: r.panels })
    const back = await readConfig(user, coll, 'panel_' + scene)
    if (!back) return fail('保存失败，请重试', 500)
    return ok({ scene, panels: back.panels, pushed: false, mode: 'panels' }, '面板已保存（QQ 端下发接口待接入）')
  })

  reg('panel/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少面板项 id')
    const scenes = SCENES.slice()
    for (const scene of scenes) {
      const row = await readConfig(user, coll, 'panel_' + scene)
      if (!row || !Array.isArray(row.panels)) continue
      const next = row.panels.filter(p => p.id !== payload.id)
      if (next.length === row.panels.length) continue
      await writeConfig(user, coll, 'panel_' + scene, { scene, panels: next })
      return ok({ deleted: 1, scene }, '已删除')
    }
    return fail('面板项不存在', 404)
  })

  // ── 场景元信息（前端渲染用，避免前端再抄一份常量）──
  reg('panel/scenes', async () => ok({
    scenes: [
      { key: 'c2c', name: '单聊' },
      { key: 'group', name: '群聊' },
      { key: 'channel', name: '频道' },
      { key: 'dm', name: '频道私信' }
    ],
    limits: { panelMax: PANEL_MAX, nameMax: NAME_MAX, descMax: DESC_MAX }
  }))
}

module.exports = { regAll }
