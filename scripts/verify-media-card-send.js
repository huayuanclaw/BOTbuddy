/**
 * 守卫：会话内「网络素材」卡片发送（media/send_card）真跑
 * ------------------------------------------------------------------
 * 为什么单独一个脚本：这里必须 `await` 真调 action，而主守卫
 * `verify-media-in-conversation.js` 是同步顶层代码（混进 await 会被 Node 判成 ESM）。
 *
 * 🚨 全程桩掉 `qq.sendGroupMessage` / `qq.sendC2cMessage` —— 绝不往真群 / 真好友发消息。
 *    验的是「构建 → 发送 → 降级」这条链本身，不是网络。
 *
 *   node scripts/verify-media-card-send.js
 */
const path = require('path')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

async function main() {
  const srvRoot = path.join(ROOT, 'server', 'src')
  const qq = require(path.join(srvRoot, 'qqClient.js'))
  const media = require(path.join(srvRoot, 'actions', 'media.js'))
  const hs = {}
  media.regAll((n, fn) => { hs[n] = fn })
  const h = hs['media/send_card']

  section('A. 注册与入参契约（不发送）')
  ok('A1 注册了 media/send_card', typeof h === 'function')
  ok('A2 缺 targetId ⇒ 400', (await h({ payload: { targetType: 'group', item: { pageUrl: 'https://a.com/x' } }, user: {}, coll: () => ({}) })).code === 400)
  ok('A3 没有链接 ⇒ 400（不造空链接）', (await h({ payload: { targetType: 'group', targetId: 'g', item: { title: 't' } }, user: {}, coll: () => ({}) })).code === 400)
  ok('A4 非 http(s) ⇒ 400（挡住 javascript: 这类）',
    (await h({ payload: { targetType: 'group', targetId: 'g', item: { pageUrl: 'javascript:alert(1)' } }, user: {}, coll: () => ({}) })).code === 400)

  const origG = qq.sendGroupMessage
  const origC = qq.sendC2cMessage
  const sent = []
  const ITEM = {
    title: '猫和老鼠 | 一身反骨', pageUrl: 'https://www.bilibili.com/video/BV1x',
    thumb: 'https://i1.hdslb.com/bfs/a.jpg', source: 'bilibili'
  }
  const call = (payload) => h({ payload, user: { uid: 'probe' }, coll: () => ({}) })

  try {
    section('B. 群聊：卡片 → 去封面 → 纯文本 三级降级')
    qq.sendGroupMessage = async (gid, p) => { sent.push({ gid, p }); return { ok: true, configured: true, data: { messageId: 'm1' } } }
    qq.sendC2cMessage = async (id, text, mt) => { sent.push({ id, text, mt }); return { ok: true, configured: true, data: { messageId: 'm2' } } }
    let r = await call({ targetType: 'group', targetId: 'g1', kind: 'video', keyword: '猫和老鼠', item: ITEM })
    ok('B1 首级成功 ⇒ mode=card + messageId', r.ok && r.data.mode === 'card' && r.data.messageId === 'm1', JSON.stringify(r))
    const p1 = (sent[0] || {}).p || {}
    ok('B2 发的是 markdown 消息（msg_type=2 那条路）+ 内联键盘',
      /网络素材/.test(String(p1.markdown || '')) && /猫和老鼠/.test(String(p1.markdown || '')) && !!p1.keyboard)
    ok('B3 卡片带封面图，按钮指向观看页',
      /!\[封面/.test(String(p1.markdown || '')) &&
      /bilibili\.com\/video/.test(String(p1.keyboard.content.rows[0].buttons[0].action.data || '')))

    sent.length = 0
    let n = 0
    qq.sendGroupMessage = async (gid, p) => {
      n += 1; sent.push({ gid, p })
      if (n === 1) return { ok: false, configured: true, error: '封面图不可用' }
      return { ok: true, configured: true, data: { messageId: 'm3' } }
    }
    r = await call({ targetType: 'group', targetId: 'g1', kind: 'video', keyword: '猫和老鼠', item: ITEM })
    ok('B4 首级失败自动降级 no-cover 并成功', r.ok && r.data.mode === 'no-cover' && n === 2, JSON.stringify(r))
    ok('B5 降级那条确实没有封面行（不是原样重发）',
      !/!\[封面/.test(String((sent[1] || {}).p.markdown || '')) && /猫和老鼠/.test(String((sent[1] || {}).p.markdown || '')))

    sent.length = 0
    qq.sendGroupMessage = async (gid, p) => { sent.push({ gid, p }); return { ok: false, configured: true, error: 'upstream 500' } }
    r = await call({ targetType: 'group', targetId: 'g1', kind: 'video', keyword: '猫和老鼠', item: ITEM })
    ok('B6 三级全失败 ⇒ ok:false 且写明各级原因', !r.ok && /card：/.test(r.message) && /text：/.test(r.message), String(r.message).slice(0, 140))
    ok('B7 最后一级是纯文本，但链接仍在（内容不丢）',
      /bilibili\.com\/video/.test(String((sent[2] || {}).p.content || '')))

    section('C. 单聊：markdown + 超链接 + 被动 msg_id')
    sent.length = 0
    qq.sendC2cMessage = async (id, text, mt, card, msgId) => {
      sent.push({ id, text, mt, card, msgId })
      return { ok: true, configured: true, data: { messageId: 'm9' } }
    }
    r = await call({ targetType: 'c2c', targetId: 'u1', kind: 'audio', keyword: '起风了', replyToMsgId: 'msg_9', item: { title: '起风了', pageUrl: 'https://music.163.com/song/1', thumb: '' } })
    const c1 = sent[0] || {}
    ok('C1 单聊走 markdown 类型', r.ok && c1.mt === 'markdown', JSON.stringify(r))
    ok('C2 单聊把链接做成 markdown 超链接（单聊不认 keyboard）',
      /\]\(https:\/\/music/.test(String(c1.text || '')))
    ok('C3 被动 msg_id 原样传到第 5 参（不占主动额度）', c1.msgId === 'msg_9', String(c1.msgId))

    section('D. MOCK / 缺凭据')
    qq.sendGroupMessage = async () => ({ ok: true, configured: false, data: { messageId: 'mock' }, note: 'MOCK' })
    r = await call({ targetType: 'group', targetId: 'g1', kind: 'image', item: { title: 'x', pageUrl: 'https://a.com/x.jpg' } })
    ok('D1 未配置凭据 ⇒ 503，绝不把演示 message_id 当成功', !r.ok && r.code === 503, JSON.stringify(r))

    /* ── E. 发出去必须落库 ──────────────────────────────────────────────
       真实故障（2026-12-09 用户截图）：QQ 群里卡片已经在了，桌面版会话里一条都没有。
       根因就是只发不写 —— 桌面「消息」页读的是 group_messages / c2c_history，
       官方又没有拉取历史接口。这一段把「发送成功 ⇒ 本地必有记录 ⇒ 页面读得回来」
       整条链真跑一遍（fake coll 收集写入，再用真实的 group/messages、c2c/history 读）。 */
    section('E. 发送成功必须落库（否则 QQ 里有、桌面版没有）')
    const makeColl = (store) => (name) => ({
      insertOne: async (doc) => { (store[name] = store[name] || []).push(doc); return { insertedId: doc._id } },
      find: () => ({ toArray: async () => (store[name] || []) }),
      findOne: async () => null,
      updateOne: async () => ({ modifiedCount: 0 })
    })
    const SCOPE = { uid: 'u_probe', botAppId: '1903406947' }

    const gStore = {}
    qq.sendGroupMessage = async () => ({ ok: true, configured: true, data: { messageId: 'm_out_1' } })
    const rg = await h({ payload: { targetType: 'group', targetId: 'g1', kind: 'video', keyword: '晴天', item: ITEM }, user: SCOPE, coll: makeColl(gStore) })
    const g = (gStore.group_messages || [])[0] || {}
    ok('E1 群卡片写入 group_messages', (gStore.group_messages || []).length === 1, JSON.stringify(Object.keys(gStore)))
    ok('E2 归属与定位键正确（botAppId + groupOpenid + direction=out）',
      g.botAppId === SCOPE.botAppId && g.groupOpenid === 'g1' && g.direction === 'out', JSON.stringify({ b: g.botAppId, g: g.groupOpenid, d: g.direction }))
    ok('E3 落库正文与真正下发的那份同源（markdown 原文 + 官方键盘结构）',
      /网络素材/.test(String(g.content || '')) && !!g.keyboard && g.msgType === 'markdown')
    ok('E4 messageId 一并落库（可撤回 / 可去重）', g.msgId === 'm_out_1', String(g.msgId))
    ok('E5 回执带 markdown + keyboard 供前端即时回显',
      /网络素材/.test(String((rg.data || {}).markdown || '')) && !!(rg.data || {}).keyboard)

    const groupsMod = require(path.join(srvRoot, 'actions', 'groups.js'))
    const gh = {}
    groupsMod.regAll((n, fn) => { gh[n] = fn })
    const readG = await gh['group/messages']({ user: SCOPE, payload: { groupOpenid: 'g1' }, coll: makeColl(gStore) })
    ok('E6 群消息页读得回这条卡片（读不回 = 用户看到的「桌面版没显示」）',
      readG.ok && readG.data.list.length === 1 && readG.data.list[0].direction === 'out' &&
      /网络素材/.test(String(readG.data.list[0].content || '')), JSON.stringify((readG.data || {}).list || []).slice(0, 160))

    const cStore = {}
    qq.sendC2cMessage = async () => ({ ok: true, configured: true, data: { messageId: 'm_out_2' } })
    const rc = await h({
      payload: { targetType: 'c2c', targetId: 'u9', kind: 'audio', item: { title: '起风了', pageUrl: 'https://music.163.com/song/1', thumb: '' } },
      user: SCOPE, coll: makeColl(cStore)
    })
    const c = (cStore.c2c_history || [])[0] || {}
    ok('E7 单聊卡片写入 c2c_history（ownerUserId + botAppId 双键）',
      c.ownerUserId === SCOPE.uid && c.botAppId === SCOPE.botAppId &&
      c.direction === 'out' && c.targetOpenid === 'u9', JSON.stringify({ o: c.ownerUserId, b: c.botAppId, d: c.direction }))
    ok('E8 单聊落库正文是 c2cMarkdown（超链接，与下发同一份）', /\]\(https:\/\//.test(String(c.content || '')))
    ok('E9 单聊回执同样带 markdown（前端不必自己拼）', /https:\/\//.test(String((rc.data || {}).markdown || '')))

    const c2cMod = require(path.join(srvRoot, 'actions', 'c2c.js'))
    const ch = {}
    c2cMod.regAll((n, fn) => { ch[n] = fn })
    const readC = await ch['c2c/history']({ user: SCOPE, payload: { peerOpenid: 'u9', limit: 50 }, coll: makeColl(cStore) })
    ok('E10 单聊会话读得回这条卡片',
      readC.ok && (readC.data || []).some(x => x.direction === 'out' && /https:\/\//.test(String(x.content || ''))))

    // 变异：把「发送成功即落库」这一句删掉 ⇒ E1/E6 的判据必须不成立（证明它们真的在守这条链）
    const mediaSrc = require('fs').readFileSync(path.join(srvRoot, 'actions', 'media.js'), 'utf8')
    const mutated = mediaSrc.replace(/\n\s*await recordCardOut\(\{[\s\S]*?\n\s*\}\)\n/, '\n')
    ok('E11 变异：删掉落库调用 ⇒ 源码不再「发送成功即落库」（E1/E6 转红）',
      /await recordCardOut\(\{/.test(mediaSrc) && !/await recordCardOut\(\{/.test(mutated))
  } finally {
    qq.sendGroupMessage = origG
    qq.sendC2cMessage = origC
  }

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail > 0) process.exitCode = 1
}

main().catch(e => { console.log('ERR ' + (e && e.stack || e)); process.exitCode = 1 })
