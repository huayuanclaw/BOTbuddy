/**
 * QQ 端「订阅中心」真数据面板（2026-11-18）
 *
 * 背景：主人要求「除了在软件里设置，用户使用中也能在 QQ 端 / QQ 群自主订阅，
 * 订阅数据同步到软件端，推送目标增加私聊」。截图里的订阅中心 / 管理订阅卡片
 * 是旧云函数 cloudfunctions/qq-bot-webhook/group_tools.js 的效果；本地 server 此前
 * 只有 commandDefs 的静态引导文案，点「订阅中心」永远回同一段文字，没有任何 CRUD。
 *
 * 本模块把那套 UX 原样搬到本地，但**不直接读写数据库**：
 *   - 一律走 actions.dispatch('subscribe/bot_*')（bot_* 用服务端查 user_bots 反推归属，
 *     绕开 guard() 的登录态要求；判权仍只有 botAppId 一个键）；
 *   - 与桌面端读写同一个 subscribe_sources，QQ 订阅天然出现在软件端，无需同步层；
 *   - 推送目标从事件现场推导：群里=本群（group），私聊=该用户自己（c2c）。
 *
 * 铁律：读不到 / 写失败 ⇒ 如实报错，绝不编造列表；口令整串匹配，绝不误伤自然语言。
 */

const SUB_PER_PAGE = 3   // 二级管理每页 3 条：3 条各 1 行 + 分页 + 返回，刚好 ≤5 行

function subIcon(type) {
  return type === 'weibo' ? '🧣' : (type === 'wechatMp' ? '📢' : '📺')
}
function subName(x) {
  const n = String((x && (x.name || x.targetName)) || '').trim()
  return n ? n.slice(0, 20) : '未命名'
}
function subUid(x) { return String((x && (x.uid || x.targetId)) || '—') }

// 从任意文本抠 B 站 UID：纯数字 / space.bilibili.com/<数字> / 带参数主页链接
function extractBiliUid(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^\d+$/.test(s)) return s
  const m = s.match(/space\.bilibili\.com\/(\d+)/i) || s.match(/(\d{4,})/)
  return m ? m[1] : ''
}

/**
 * 整串口令。顺序很关键：带参的（启停/删除/批量）必须排在通用「订阅 <arg>」之前，
 * 否则「订阅暂停」「订阅启停 2」会被当成搜「暂停 / 启停 2」的订阅源。
 */
function intentOf(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return null
  const t = raw.replace(/^\//, '').replace(/\s+/g, ' ').trim()

  if (/^(订阅中心|订阅)$/.test(t)) return { kind: 'menu', arg: '' }
  if (/^(订阅暂停|订阅启用)$/.test(t)) return { kind: 'toggleAll', enabled: /启用$/.test(t) }
  const sp = t.match(/^订阅启停\s+(\d{1,3})$/)
  if (sp) return { kind: 'toggleOne', no: parseInt(sp[1], 10) }
  const del = t.match(/^(?:取消订阅|删除订阅)\s+(.+)$/)
  if (del) return { kind: 'remove', arg: String(del[1]).trim() }
  const mg = t.match(/^(?:管理订阅|订阅管理)(?:\s+(\d{1,3}))?$/)
  if (mg) return { kind: 'manage', page: parseInt(mg[1], 10) || 1 }
  const add = t.match(/^订阅\s+([\s\S]+)$/)
  if (add) return { kind: 'add', arg: String(add[1]).trim() }
  return null
}

// 简写按钮 → keyboard.toOfficial 统一补 id / permission / enter（QQ 客户端硬要求）
function navKeyboard() {
  return [
    [{ label: '🔄 重试', data: '订阅中心' }],
    [{ label: '⬅️ 返回群聊助手', data: '菜单 群工具' }, { label: '🏠 主菜单', data: '帮助' }]
  ]
}
function mainKeyboard(hasAny) {
  const rows = [[
    { label: '➕ 添加订阅', data: '订阅 ', enter: false },
    { label: '🗂 管理订阅', data: '管理订阅' }
  ]]
  if (hasAny) rows.push([
    { label: '⏸ 全部暂停', data: '订阅暂停' },
    { label: '▶️ 全部启用', data: '订阅启用' }
  ])
  rows.push([{ label: '🔄 刷新', data: '订阅中心' }, { label: '📤 定时推送', data: '定时任务' }])
  rows.push([{ label: '⬅️ 返回群聊助手', data: '菜单 群工具' }, { label: '🏠 主菜单', data: '帮助' }])
  return rows
}

// 当前会话的推送目标：群里=本群，私聊=发起会话的人自己。绝不猜群、绝不跨目标订阅。
function targetOf(ctx) {
  const c = ctx || {}
  const openid = String(c.openid || '').trim()
  if (c.scene === 'c2c') {
    return { pushTargetType: 'c2c', pushTargetId: openid, userOpenid: openid, pushTargetLabel: String(c.nick || '') }
  }
  const gid = String(c.groupId || '').trim()
  if (!gid) return null
  return { pushTargetType: 'group', pushTargetId: gid, groupId: gid, pushTargetLabel: '' }
}

function whereOf(ctx) {
  return ctx && ctx.scene === 'c2c' ? '私聊' : '本群'
}

/**
 * 主入口。命中返回 { content, keyboard, source }，否则 null。
 * ctx: { botAppId, groupId, openid, scene:'group'|'c2c'|'channel', nick }
 */
async function resolve(db, text, ctx) {
  const it = intentOf(text)
  if (!it) return null
  if (!db || typeof db.collection !== 'function') return null
  const c = ctx || {}
  const botAppId = String(c.botAppId || '').trim()
  if (!botAppId) return null
  const target = targetOf(c)
  if (!target) {
    return {
      content: '📡 **订阅中心**\n\n⚠️ 当前会话没有可识别的推送目标（群里=本群，私聊=你自己）。',
      keyboard: navKeyboard(), source: 'qq_subscribe'
    }
  }
  // 频道场景走另一套 channel API，不能被本模块当成群 openid 误写
  if (c.scene === 'channel') {
    return {
      content: '📡 **订阅中心**\n\n⚠️ 子频道订阅请在软件端「订阅中心 → QQ频道」里设置。',
      keyboard: navKeyboard(), source: 'qq_subscribe'
    }
  }

  const coll = (n) => db.collection(n)
  const call = async function (action, payload) {
    try {
      return await require('./actions').dispatch(action, {
        user: { uid: '', botAppId: botAppId },
        payload: Object.assign({ botAppId: botAppId }, target, payload || {}),
        coll: coll
      })
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) }
    }
  }
  const errCard = function (title, r) {
    return {
      content: title + '\n\n⚠️ ' + String((r && r.message) || '操作失败'),
      keyboard: navKeyboard(), source: 'qq_subscribe'
    }
  }
  const fetchList = async function () {
    const r = await call('subscribe/bot_list', {})
    if (!r || !r.ok) return { ok: false, r: r }
    return { ok: true, data: (r.data && r.data.list) || [] }
  }

  // ── 主面板 ──
  async function menu(tip) {
    const f = await fetchList()
    if (!f.ok) return errCard('📡 **订阅中心**', f.r)
    const list = f.data
    const on = list.filter(function (x) { return x.enabled }).length
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('📡 **订阅中心** · ' + whereOf(c))
    lines.push('')
    if (!list.length) {
      lines.push('📭 当前' + whereOf(c) + '还没有订阅。')
      lines.push('')
      lines.push('点「➕ 添加订阅」把 UID 填进输入框，或直接发 `订阅 123456`。')
    } else {
      lines.push('共 **' + list.length + '** 条　✅ 推送中 ' + on + ' · ⭕ 已暂停 ' + (list.length - on))
      lines.push('')
      lines.push(list.slice(0, 8).map(function (x, i) {
        return (x.enabled ? '✅' : '⭕') + ' ' + (i + 1) + '. ' + subIcon(x.type) + ' ' + subName(x) + '（UID ' + subUid(x) + '）'
      }).join('\n'))
      if (list.length > 8) lines.push('…… 另有 ' + (list.length - 8) + ' 条，点「🗂 管理订阅」翻页')
    }
    lines.push('')
    lines.push('➕ **添加**：`订阅 123456`（B站）／`订阅 微博 7890`／直接粘贴主页链接')
    lines.push('⏱ **定时推送**：点「📤 定时推送」直接在本群配定时任务（选源/模块/时间），也可私聊给自己配')
    lines.push('')
    lines.push('📌 UP 主更新后由机器人自动推送到' + whereOf(c) + '；暂停后不再推送。')
    return { content: lines.join('\n'), keyboard: mainKeyboard(list.length > 0), source: 'qq_subscribe' }
  }

  // ── 管理订阅（按序号逐条启停）──
  async function manage(page, tip) {
    const f = await fetchList()
    if (!f.ok) return errCard('🗂 **管理订阅**', f.r)
    const list = f.data
    if (!list.length) {
      return {
        content: '🗂 **管理订阅**\n\n📭 当前' + whereOf(c) + '还没有订阅。点「➕ 添加订阅」开始吧～',
        keyboard: mainKeyboard(false), source: 'qq_subscribe'
      }
    }
    const totalPages = Math.max(1, Math.ceil(list.length / SUB_PER_PAGE))
    const p = Math.min(Math.max(1, page || 1), totalPages)
    const slice = list.slice((p - 1) * SUB_PER_PAGE, p * SUB_PER_PAGE)
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('🗂 **管理订阅**（第 ' + p + '/' + totalPages + ' 页 · 共 ' + list.length + ' 条）')
    lines.push('')
    slice.forEach(function (x, i) {
      const no = (p - 1) * SUB_PER_PAGE + i + 1
      lines.push((x.enabled ? '✅' : '⭕') + ' ' + no + '. ' + subIcon(x.type) + ' ' + subName(x))
      lines.push('　　🆔 ' + subUid(x) + '　' + (x.enabled ? '推送中' : '已暂停'))
    })
    lines.push('')
    lines.push('点下方按钮切换启用状态；删除请发 `取消订阅 <UID>`。')
    const rows = slice.map(function (x, i) {
      const no = (p - 1) * SUB_PER_PAGE + i + 1
      return [{ label: (x.enabled ? '⏸ 暂停 ' : '▶️ 启用 ') + no + '. ' + subName(x).slice(0, 8), data: '订阅启停 ' + no }]
    })
    if (totalPages > 1) {
      rows.push([
        { label: '⬅️ 上一页', data: '管理订阅 ' + (p > 1 ? p - 1 : totalPages) },
        { label: '下一页 ➡️', data: '管理订阅 ' + (p < totalPages ? p + 1 : 1) }
      ])
    }
    rows.push([{ label: '⬅️ 返回订阅中心', data: '订阅中心' }, { label: '🏠 主菜单', data: '帮助' }])
    return { content: lines.join('\n'), keyboard: rows.slice(0, 5), source: 'qq_subscribe' }
  }

  if (it.kind === 'menu') return await menu('')

  if (it.kind === 'manage') return await manage(it.page, '')

  if (it.kind === 'toggleOne') {
    const f = await fetchList()
    if (!f.ok) return errCard('⚠️ 订阅服务暂不可用', f.r)
    const one = f.data[it.no - 1]
    if (!one) {
      return {
        content: '⚠️ 没有第 ' + it.no + ' 条订阅（共 ' + f.data.length + ' 条）。',
        keyboard: navKeyboard(), source: 'qq_subscribe'
      }
    }
    const r = await call('subscribe/bot_toggle', { id: one.id || one._id })
    if (!r || !r.ok) return errCard('⚠️ 切换失败', r)
    return await manage(Math.ceil(it.no / SUB_PER_PAGE), '✅ ' + (r.message || '已更新') + '：' + subName(one))
  }

  if (it.kind === 'remove') {
    const a = it.arg
    const f = await fetchList()
    if (!f.ok) return errCard('⚠️ 订阅服务暂不可用', f.r)
    const list = f.data
    const byNum = /^\d{1,2}$/.test(a) ? list[parseInt(a, 10) - 1] : null
    const hit = list.filter(function (x) { return subUid(x) === a })[0] || byNum
    if (!hit) {
      return {
        content: '⚠️ 当前' + whereOf(c) + '没有 UID 为 `' + a + '` 的订阅。',
        keyboard: navKeyboard(), source: 'qq_subscribe'
      }
    }
    const r = await call('subscribe/bot_delete', { id: hit.id || hit._id })
    if (!r || !r.ok) return errCard('⚠️ 取消订阅失败', r)
    return await menu('🗑 ' + (r.message || '已取消订阅') + '：' + subName(hit))
  }

  if (it.kind === 'toggleAll') {
    const r = await call('subscribe/bot_toggle_all', { enabled: it.enabled })
    if (!r || !r.ok) return errCard('⚠️ 批量操作失败', r)
    return await menu((it.enabled ? '▶️ ' : '⏸ ') + (r.message || '已更新'))
  }

  // ── 添加：`订阅 123456` / `订阅 微博 7890` / `订阅 <主页链接>` ──
  let type = 'bilibili'
  let rest = it.arg
  const pm = rest.match(/^(weibo|bilibili|微博|b站|B站|🧣|📺)\s*([\s\S]*)$/)
  if (pm) {
    const tag = String(pm[1]).toLowerCase()
    type = (tag === 'weibo' || tag === '微博' || tag === '🧣') ? 'weibo' : 'bilibili'
    rest = String(pm[2] || '').trim()
  }
  if (!rest) {
    return {
      content: '➕ **添加订阅**\n\n把 ID 补在「订阅 」后面发送：\n' +
        '• B站：`订阅 123456`（或粘贴 space.bilibili.com/123456）\n' +
        '• 微博：`订阅 微博 7890`',
      keyboard: navKeyboard(), source: 'qq_subscribe'
    }
  }
  let uid = rest
  let name = ''
  if (type === 'bilibili') {
    uid = extractBiliUid(rest)
    if (!uid) {
      return {
        content: '⚠️ 没识别出 B 站 UID。\n\n请发纯数字 UID（如 `订阅 123456`），或粘贴 UP 主主页链接。',
        keyboard: navKeyboard(), source: 'qq_subscribe'
      }
    }
  } else {
    const ps = rest.split(/\s+/).filter(Boolean)
    uid = ps[ps.length - 1] || ''
    name = ps.length > 1 ? ps.slice(0, -1).join(' ') : ''
    if (!uid) {
      return {
        content: '⚠️ 请附上微博博主 ID，如 `订阅 微博 7890`。',
        keyboard: navKeyboard(), source: 'qq_subscribe'
      }
    }
  }
  // 🚨 统一积分扣费（2026-11-19）：群成员/私聊用户自助添加订阅消耗 subscribe_add 配置积分。
  //    扣费在真订阅落库之前（fail-closed，绝不赊账）；软件端主人管理订阅走桌面 UI，不在此链路，不扣。
  const hub = require('./pointsHub')
  let costNote = ''
  const subCost = await hub.getCost(coll, botAppId, 'subscribe_add')
  const actor = String(c.openid || '').trim()
  if (subCost > 0 && actor && actor !== 'anon') {
    const pr = await hub.spend(coll, botAppId, actor, String(c.nick || ''), subCost, '自助添加订阅',
      { src: 'subscribe', groupId: String(c.groupId || target.pushTargetId || '') })
    if (!pr.ok) {
      return {
        content: '⚠️ ' + pr.message + '\n\n💡 发「签到」赚积分：每日签到 / 群签到 / 官方广告奖励都行',
        keyboard: navKeyboard(), source: 'qq_subscribe'
      }
    }
    costNote = '\n💰 本次订阅消耗 ' + subCost + ' 积分（余额 ' + pr.balance + '）'
  }
  const r = await call(type === 'weibo' ? 'subscribe/bot_add_weibo' : 'subscribe/bot_add_bili',
    { uid: uid, name: name })
  if (!r || !r.ok) {
    // 扣费成功但订阅落库失败：如实把积分退回去（决不让用户白扣）
    if (subCost > 0 && actor && actor !== 'anon') {
      await hub.earn(coll, botAppId, actor, String(c.nick || ''), subCost, '订阅失败退还',
        { src: 'subscribe_refund', groupId: String(c.groupId || '') })
    }
    return errCard('⚠️ 订阅失败', r)
  }
  const item = (r.data && (r.data.item || r.data)) || {}
  const nm = item.name || name || ('UID ' + uid)
  return await menu('✅ ' + (r.message || '订阅成功') + '：' + subIcon(type) + ' ' + nm + costNote)
}

module.exports = {
  SUB_PER_PAGE, subIcon, subName, subUid, extractBiliUid,
  intentOf, targetOf, navKeyboard, mainKeyboard, resolve
}
