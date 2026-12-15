// 群号自助绑定（群内指令）
//
// ── 为什么需要这个模块 ───────────────────────────────────────────────
// 群头像只能按「QQ 群号」拼公共 CDN（https://p.qlogo.cn/gh/{群号}/{群号}/100），
// 但**官方任何接口都不返回群号**：
//   · GET /v2/groups/{group_openid}/info 只回 7 个字段（group_openid / group_name /
//     group_finger_memo / group_class_text / group_tags / group_member_num / union_group_openid）；
//   · 群 @ 消息事件的原始报文里 group_id 就是那串 32 位 openid（真库 200 条真实事件实测，
//     全字段扫描「5~12 位纯数字」出现 0 次）。
// ⇒ 平台无法自行推导群号，只能由「知道群号的人」告诉它一次。桌面端已有
//   「群管理 → 设置群资料 → QQ 群号」，但那是离线操作：要人工把「哪个群」对上「哪个号」，
//   对不上就会把 A 群的头像贴到 B 群上。
//
// 本模块把这件事搬到群内：在那个群里发一句「绑定群号 123456789」，
// 归属天然由事件里的 group_openid 决定 —— **不存在填错群的可能**。
//
// ── 铁律 ───────────────────────────────────────────────────────────
// 1. 口令必须**整串正则**：`我的群号是 123456789 帮我改下` 这类自然语言绝不能被劫持。
// 2. 只有群主 / 管理员能绑定（真实事件 author.member_role = owner|admin|member）。
// 3. 落库只走既有的 group/avatar_set（三键归属、群号校验、404/403 全在那一处），
//    本模块不自己拼 update，避免两套口径。
// 4. 失败一律如实回错误码，绝不回「已绑定」。

const BIND_RE = /^\/?\s*(?:绑定群号|设置群号|群号)\s*[:：]?\s*(\d{5,12})\s*$/
const CLEAR_RE = /^\/?\s*(?:清除群号|解绑群号|群号\s*清除)\s*$/

// 可绑定身份：群主 / 管理员。member 明确拒绝；取不到身份也拒绝（fail-closed），
// 但文案给出桌面端兜底路径，不让用户卡死。
const ROLE_OK = { owner: true, admin: true }
const ROLE_TEXT = { owner: '群主', admin: '管理员', member: '普通成员' }

function parseBindCommand(text) {
  const m = BIND_RE.exec(String(text == null ? '' : text).trim())
  if (!m) return null
  return { groupNumber: m[1] }
}

function isClearCommand(text) {
  return CLEAR_RE.test(String(text == null ? '' : text).trim())
}

function roleOf(author) {
  return String((author && author.member_role) || '').trim().toLowerCase()
}

function canBind(role) {
  return ROLE_OK[String(role || '').toLowerCase()] === true
}

function roleTextOf(role) {
  return ROLE_TEXT[String(role || '').toLowerCase()] || '未知身份'
}

// 与 actions/groups.js 的 groupAvatarCdn 同一条路径（那边是唯一真源，这里只做文案展示用；
// 落库的 avatar 仍由 group/avatar_set 计算，绝不在这里写库）。
function avatarCdn(groupNumber) {
  const n = String(groupNumber || '').replace(/[^0-9]/g, '')
  return n ? 'https://p.qlogo.cn/gh/' + n + '/' + n + '/100' : ''
}

function okText(groupNumber) {
  const n = String(groupNumber || '')
  return [
    '✅ 群号已绑定：' + n,
    '群头像：' + avatarCdn(n),
    '',
    '若这不是本群头像，说明群号填错了 —— 重新发「绑定群号 正确群号」即可覆盖。',
    '发「清除群号」可还原成群名首字占位。'
  ].join('\n')
}

function clearText() {
  return '✅ 已清除群号，本群头像回到群名首字占位。\n重新发「绑定群号 123456789」可再次绑定。'
}

function denyText(role) {
  return [
    '⚠️ 只有**群主或管理员**可以绑定群号（当前身份：' + roleTextOf(role) + '）。',
    '也可以让管理员在桌面端「联系人 → 群管理 → 设置群资料」里填写「QQ 群号」。'
  ].join('\n')
}

function noScopeText() {
  return '⚠️ 没找到这台机器人的归属账号，暂时无法绑定群号。请先在桌面端登录一次再试。'
}

function failText(res) {
  const msg = String((res && (res.message || res.error)) || '未知错误')
  const code = res && res.code != null ? '（code ' + res.code + '）' : ''
  return '⚠️ 群号绑定失败：' + msg + code + '\n群头像保持原样，没有做任何改动。'
}

// 主入口：命中返回 { content, source }，不命中返回 null（交回原优先级链）。
// deps = { dispatch, coll }；ctx = { scope, groupOpenid, content, author, openid }
async function resolve(deps, ctx) {
  const d = deps || {}
  const c = ctx || {}
  const text = String(c.content == null ? '' : c.content)
  const clear = isClearCommand(text)
  const parsed = clear ? null : parseBindCommand(text)
  if (!clear && !parsed) return null

  const source = clear ? 'group_number_clear' : 'group_number_bind'
  const scope = c.scope
  if (!scope || !scope.ownerUserId || !scope.botAppId) {
    return { content: noScopeText(), source }
  }
  const role = roleOf(c.author)
  if (!canBind(role)) {
    return { content: denyText(role), source }
  }
  const groupOpenid = String(c.groupOpenid || '')
  if (!groupOpenid) {
    return { content: '⚠️ 这条消息里没有群标识，无法绑定群号。', source }
  }

  const user = { uid: String(scope.ownerUserId), botAppId: String(scope.botAppId) }
  const payload = clear
    ? { groupOpenid, clear: true }
    : { groupOpenid, groupNumber: String(parsed.groupNumber) }
  let res = null
  try {
    res = await d.dispatch('group/avatar_set', { user, payload, coll: d.coll })
  } catch (e) {
    res = { ok: false, code: -1, message: String((e && e.message) || e) }
  }
  if (!res || !res.ok) return { content: failText(res), source }

  // 审计留痕：谁在哪个群绑的（非致命，失败不影响已生效的绑定）
  if (!clear && d.coll && typeof d.coll === 'function') {
    try {
      await d.coll('known_groups').updateOne(
        { ownerUserId: user.uid, botAppId: user.botAppId, groupOpenid },
        { $set: { avatarBoundBy: String(c.openid || ''), avatarBoundAt: new Date(), avatarBoundVia: 'group_chat' } }
      )
    } catch (e) { /* 审计失败不回滚绑定 */ }
  }
  return { content: clear ? clearText() : okText(parsed && parsed.groupNumber), source }
}

module.exports = {
  BIND_RE, CLEAR_RE,
  parseBindCommand, isClearCommand, roleOf, canBind, roleTextOf,
  avatarCdn, okText, clearText, denyText, noScopeText, failText,
  resolve
}
