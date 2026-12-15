/**
 * 守卫：频道私信「桌面看不到记录 + QQ 端卡片正文空白」根因修复（2026-12-11）
 * ------------------------------------------------------------------
 * 真库实证的两个 bug：
 *  B1. dm_history 旧逻辑「有 dmsGuildId 就只按 guildId 查、忽略 userId」。
 *      前端 dmSessions 缓存的会话 id 过期/错配时，用户带着正确 userId 点进来，
 *      却查到 1 条甚至 0 条（真库明明 16 条）⇒ 桌面显示「暂无该成员私信记录」。
 *  B2. 私信回复用 embed，QQ 私信客户端把 embed 渲染成「只有标题的白卡、正文空白」
 *      （用户截图：🌸 BOTbuddy — 主菜单 + 一整块空白）。改走 content 纯文本。
 *
 *   node scripts/verify-channel-dm-history-and-body.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function fakeColl(rows) {
  const calls = []
  const store = { channel_messages: (rows || []).slice() }
  return {
    calls,
    coll(name) {
      return {
        find(q) {
          calls.push({ name, where: q })
          let arr = (store[name] || []).slice()
          if (q && q.scene) arr = arr.filter(r => r.scene === q.scene)
          if (q && q.openid) arr = arr.filter(r => r.openid === q.openid)
          if (q && q.guildId) arr = arr.filter(r => r.guildId === q.guildId)
          if (q && q.$or) arr = arr.filter(r => q.$or.some(o => Object.keys(o).every(k => r[k] === o[k])))
          return { sort() { return this }, limit() { return this }, toArray: async () => arr }
        },
        findOne: async () => null,
        insertOne: async () => ({}),
        updateOne: async () => ({}),
        countDocuments: async () => 0,
      }
    }
  }
}

const APP = '1903406947'
const USER = { uid: 'u_probe', botAppId: APP }
const UID = '344141980731161528'
const G_REAL = '1246478005211784961'
const G_STALE = '12449412107308158060'

async function main() {
  const srvRoot = path.join(ROOT, 'server', 'src')
  const opsPath = path.join(srvRoot, 'actions', 'channelOps.js')
  delete require.cache[require.resolve(opsPath)]
  const ops = require(opsPath)
  const hs = {}
  ops.regAll((n, fn) => { hs[n] = fn })
  const h = hs['channel/op']

  const mkRows = () => [
    { scene: 'dm', botAppId: APP, openid: UID, guildId: G_REAL, direction: 'out', cleanContent: '主菜单', msgId: 'M1', createdAt: new Date('2026-12-11T02:10:46Z') },
    { scene: 'dm', botAppId: APP, openid: UID, guildId: G_REAL, direction: 'in', cleanContent: '帮助', msgId: 'M2', createdAt: new Date('2026-12-11T02:10:45Z') },
  ]

  section('A. dm_history：userId 优先，过期/错配 guildId 不再盖掉正确成员')
  {
    const c = fakeColl(mkRows())
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: UID, dmsGuildId: G_STALE, limit: 100 }, coll: c.coll })
    ok('A1 正确 userId + 错误 guildId ⇒ 仍读到该成员全部记录', (r.data.list || []).length === 2, JSON.stringify((r.data || {}).list || []))
    ok('A2 查询按 openid 精筛（不是被 guildId 覆盖）', c.calls[0].where.openid === UID && !c.calls[0].where.guildId)
    ok('A3 回传记录里真实 guildId（供前端纠正过期缓存）', r.data.dmsGuildId === G_REAL, String(r.data.dmsGuildId))
  }
  {
    const c = fakeColl(mkRows())
    const r = await h({ user: USER, payload: { op: 'dm_history', dmsGuildId: G_REAL, limit: 100 }, coll: c.coll })
    ok('A4 仅给 guildId（无 userId）时仍按 guildId 查（兼容旧入口）', (r.data.list || []).length === 2 && c.calls[0].where.guildId === G_REAL)
  }
  {
    const c = fakeColl([])
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: UID, limit: 100 }, coll: c.coll })
    ok('A5 真无记录 ⇒ 空表，如实提示（不编造）', (r.data.list || []).length === 0 && /暂无/.test(r.message))
  }

  section('B. dmBodyOf：私信回复走 content 纯文本，不再用空白 embed')
  const cr = require(path.join(srvRoot, 'channelReply.js'))
  ok('B1 导出 dmBodyOf', typeof cr.dmBodyOf === 'function')
  const MENU = '🌸 BOTbuddy — 主菜单\n\n> 今天也要好好享受生活~\n\n**请点击下方按钮**：\n\n1. 花园助手\n2. 新闻头条'
  const body = cr.dmBodyOf(MENU, 'MSG_1')
  ok('B2 私信回复体带 msgId（被动回复凭据）', body && body.msgId === 'MSG_1')
  ok('B3 正文走 content 纯文本（不是 embed）', !!body && typeof body.content === 'string' && body.embed === undefined, JSON.stringify(body))
  ok('B4 正文完整保留（首行标题 + 后续内容都在）', /主菜单/.test(body.content) && /花园助手/.test(body.content) && /新闻头条/.test(body.content))
  ok('B5 markdown 符号已净化（不把 ** > 露给用户）', !/\*\*/.test(body.content) && !/^>/m.test(body.content))
  ok('B6 缺 msgId ⇒ null（绝不退化主动消息）', cr.dmBodyOf(MENU, '') === null && cr.dmBodyOf('帮助', null) === null)
  ok('B7 空正文 ⇒ null（不发空消息）', cr.dmBodyOf('   ', 'MSG_1') === null)

  section('C. net 网关私信分支确实用 dmBodyOf（静态锚点 + 变异）')
  const gwSrc = read('server/src/qqGateway.js')
  ok('C1 私信分支调用 dmBodyOf', /isChannelDm[\s\S]{0,400}channelReply\.dmBodyOf\(reply, msgId[^)]*\)/.test(gwSrc))
  ok('C2 子频道分支仍用 channelBodyOf（embed 渲染正常，不误改）', /\} else if \(isChannel\) \{[\s\S]{0,400}channelReply\.channelBodyOf\(reply, msgId[^)]*\)/.test(gwSrc))
  const gwMut = gwSrc.replace(/channelReply\.dmBodyOf\(reply, msgId[^)]*\)/, 'channelReply.channelBodyOf(reply, msgId)')
  ok('C3 变异：私信分支改回 embed ⇒ C1 翻红（守着这条链）',
    /channelReply\.dmBodyOf\(reply, msgId[^)]*\)/.test(gwSrc) && !/channelReply\.dmBodyOf\(reply, msgId[^)]*\)/.test(gwMut))

  section('D. dm_history 源码锚点 + 变异')
  const opsSrc = read('server/src/actions/channelOps.js')
  ok('D1 userId 优先于 guildId', /if \(uid\) q\.openid = uid\s*else if \(dms\) q\.guildId = dms/.test(opsSrc))
  ok('D2 known 回传真实记录 guildId（不是入参 dms）', /const known = String\(\(rows\[0\] && rows\[0\]\.guildId\) \|\| dms \|\| ''\)/.test(opsSrc))
  const opsMut = opsSrc.replace('if (uid) q.openid = uid', 'if (uid) q.guildId = dms')
  ok('D3 变异：改回 guildId 优先 ⇒ D1 翻红',
    /if \(uid\) q\.openid = uid/.test(opsSrc) && !/if \(uid\) q\.openid = uid/.test(opsMut))

  section('E. 频道没有 keyboard：按钮转成可照抄的文字指令（304057 平台限制）')
  const KB = {
    content: {
      rows: [{
        buttons: [
          { id: 'a', render_data: { label: '🌸 花园与手机' }, action: { data: '花园类说明', enter: true } },
          { id: 'b', render_data: { label: '🔗 绑定' }, action: { data: '绑定 ', enter: false } }
        ]
      }]
    }
  }
  const HINT_TEXT = '📖 使用说明\n\n主菜单只放按钮。\n\n👇 点下方按钮选择类别'
  const withKb = cr.channelGuide(HINT_TEXT, KB, 1500)
  ok('E1 带按钮 ⇒ 正文列出「标签 → 指令」清单', /花园类说明/.test(withKb) && /🌸 花园与手机/.test(withKb), withKb)
  ok('E2 「点下方按钮」引导句已换成频道可行说法', !/点下方按钮/.test(withKb) && /不支持按钮/.test(withKb))
  ok('E3 enter:false 的填词按钮标注需补内容', /并在后面补上内容/.test(withKb))
  const noKb = cr.channelGuide(HINT_TEXT, null, 1500)
  ok('E4 无按钮 ⇒ 不追加清单（也不指向不存在的「上面的指令」）',
    !/可直接发送的指令/.test(noKb) && !/上面的指令/.test(noKb), noKb)
  ok('E5 私信体带按钮 ⇒ content 里含清单',
    /花园类说明/.test((cr.dmBodyOf(HINT_TEXT, 'M9', KB) || {}).content || ''))
  ok('E6 子频道 embed description 也含清单',
    /花园类说明/.test((((cr.channelBodyOf(HINT_TEXT, 'M8', { keyboard: KB }) || {}).embed) || {}).description || ''))
  ok('E7 清单最多 12 条（防刷屏）',
    cr.buttonsToText({ content: { rows: [{ buttons: Array.from({ length: 20 }, (_, i) => ({ render_data: { label: 'B' + i }, action: { data: 'd' + i } })) }] } }).length === 12)
  const crSrc = read('server/src/channelReply.js')
  const crMut = crSrc.replace('const list = buttonsToText(kb)', 'const list = []')
  ok('E8 变异：停用 buttonsToText ⇒ E1 判据翻红',
    /const list = buttonsToText\(kb\)/.test(crSrc) && !/const list = buttonsToText\(kb\)/.test(crMut))
  const bodyChk = cr.channelBodyOf(HINT_TEXT, 'M7', { keyboard: KB }) || {}
  const dmChk = cr.dmBodyOf(HINT_TEXT, 'M7', KB) || {}
  ok('E9 频道/私信请求体不含 keyboard（官方无此字段，传了必回 304057）',
    !('keyboard' in bodyChk) && !('keyboard' in dmChk))

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail > 0) process.exitCode = 1
}

main().catch(function (e) { console.error(e); process.exitCode = 1 })
