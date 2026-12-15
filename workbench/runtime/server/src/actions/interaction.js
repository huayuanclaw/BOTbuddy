// 按钮配置与点击响应的 action 层：把 interactionEngine / keyboard 的能力暴露给桌面端界面。
// 对齐小程序「自定义菜单 / 指令面板」与 QQ Markdown 内嵌键盘的按钮契约。
//
// 诚实边界：QQ 平台的「常驻自定义菜单」需要单独的菜单 API 权限，桌面端当前没有该接口，
// 因此 menu/set 只生成官方键盘结构并如实标 pushed:false；真正能下发的是 button/send
// ——用一条带 keyboard 的 Markdown 消息把按钮送到群里，点击后由 interactionEngine 接住。
const { guard, ok, fail } = require('./_common')
const engine = require('../interactionEngine')
const kbd = require('../keyboard')
const qq = require('../qqClient')

// actions 的 ctx 只给 coll(name)，interactionEngine 需要 db.collection(name)
function dbOf(coll) { return { collection: (n) => coll(n) } }
function credOf(user) { return { appId: String(user.botAppId || ''), source: 'api' } }

function regAll(reg) {
  reg('button/config_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ configured: false, keyboard: null, note: '未绑定激活机器人' })
    const cfg = await engine.getButtonConfig(dbOf(coll), credOf(user))
    return ok({ configured: !!(cfg && cfg.keyboard), config: cfg || null, keyboard: (cfg && cfg.keyboard) || null })
  })

  reg('button/config_set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法配置按钮', 400)
    const preview = engine.previewKeyboard(payload && payload.keyboard)
    if (!preview.validation.ok) {
      return fail('按钮配置不合法：' + preview.validation.errors.join('；'), 400)
    }
    const saved = await engine.saveButtonConfig(dbOf(coll), credOf(user), {
      keyboard: preview.keyboard,
      menu: (payload && payload.menu) || null,
      panel: (payload && payload.panel) || null
    })
    return ok({ keyboard: saved && saved.keyboard, validation: preview.validation }, '按钮配置已保存')
  })

  reg('button/preview', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const preview = engine.previewKeyboard(payload && payload.keyboard)
    return ok(preview, preview.validation.ok ? '键盘结构合法' : '键盘结构不合法')
  })

  // 真下发：把带按钮的 Markdown 消息送到群/单聊。platform 侧回调由 webhook/网关接住。
  reg('button/send', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法下发按钮', 400)
    const isC2C = payload && payload.isC2C === true
    const target = String((payload && (isC2C ? payload.openid : payload.groupOpenid)) || '').trim()
    if (!target) return fail('缺少下发目标（群聊传 groupOpenid，单聊传 openid 且 isC2C=true）', 400)

    const cfg = await engine.getButtonConfig(dbOf(coll), credOf(user))
    const brief = payload && payload.keyboard
    const official = brief ? kbd.toOfficial(brief) : (cfg && cfg.keyboard) || null
    const v = kbd.validate(official)
    if (!v.ok) return fail('键盘不合法：' + v.errors.join('；'), 400)

    const content = String((payload && payload.content) || '请点击下方按钮选择功能：')
    try {
      const out = await qq.sendRichMessage({
        isC2C, target, content, keyboard: official, msgType: 'markdown'
      })
      const good = out && out.ok !== false && out.configured !== false
      return ok({ pushed: !!good, messageId: (out && (out.message_id || out.messageId)) || '', target, buttons: v.buttons },
        good ? '按钮消息已下发' : '下发未成功：' + ((out && (out.error || out.note)) || '平台未响应'))
    } catch (e) {
      return fail('下发失败：' + ((e && e.message) || e), 500)
    }
  })

  reg('button/logs', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ logs: [], note: '未绑定激活机器人' })
    const logs = await engine.listLogs(dbOf(coll), credOf(user), Number((payload && payload.limit) || 30))
    return ok({ logs })
  })

  // 模拟一次点击：界面上用来验证「按钮 data → 命令 → 回复」链路是否通
  reg('button/click_test', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人', 400)
    const data = String((payload && payload.data) || '').trim()
    if (!data) return fail('缺少按钮 data', 400)
    const fakeEvent = { d: { data: { resolved: { button_data: data, button_id: 'test' } } } }
    const r = await engine.handleInteraction({
      db: dbOf(coll), cred: credOf(user), event: fakeEvent,
      ctx: { botAppId: user.botAppId, nick: '' }
    })
    return ok(r, r.handled ? '点击已命中命令' : '按钮未命中任何命令')
  })
}

module.exports = { regAll }
