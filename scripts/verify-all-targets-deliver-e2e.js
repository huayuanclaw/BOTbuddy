/**
 * 端到端真跑：公众号订阅 deliver 对「全部群聊 / 全部私聊」哨兵的展开投递。
 * 用 mock qqClient（require.cache 注入）真发计数，mock coll 提供真实群/私聊名单。
 * 校验：
 *   · 全部群 → 展开为 N 个群各发 1 次；none ⇒ fail-closed
 *   · 全部私聊 → 展开为 N 个用户各发 1 次
 *   · 单目标 → 只发 1 次，行为与改造前一致
 *   · MOCK（configured=false）一律判失败
 */
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const qqPath = require.resolve(path.join(ROOT, 'server/src/qqClient'))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const sent = []
function mockQQ(configured) {
  return {
    sendGroupMessage: async function (id, opts) { sent.push({ type: 'group', id }); return { ok: true, configured: configured !== false, data: { message_id: 'm_' + sent.length } } },
    sendC2cMessage: async function (id) { sent.push({ type: 'c2c', id }); return { ok: true, configured: configured !== false, data: { noContent: true } } },
    sendChannelMessage: async function (id) { sent.push({ type: 'channel', id }); return { ok: true, configured: configured !== false, data: { message_id: 'm_' + sent.length } } },
    currentCred: function () { return { appId: 'app1', secret: 'x' } },
    auditNoteOf: function () { return '' },
    withBotCredential: async function (cred, fn) { return await fn() }
  }
}
function mockColl(data) {
  return function (name) {
    return {
      find: function (q) {
        return { toArray: async function () {
          let rows = (data[name] || []).slice()
          q = q || {}
          if (q.botAppId) rows = rows.filter(r => (r.botAppId || '__NO_BOT__') === q.botAppId || !r.botAppId)
          if (q.alive && q.alive.$ne !== undefined) rows = rows.filter(r => r.alive !== q.alive.$ne)
          return rows
        } }
      },
      findOne: async function (q) { return null }
    }
  }
}
const card = { markdown: '**标题**\n内容', plain: '标题 内容' }

;(async function () {
  const sub = require(path.join(ROOT, 'server/src/actions/subscribe'))
  const recBase = { botAppId: 'app1', pushTargetType: 'group', pushTargetId: '__all__', pushTargetLabel: '全部群聊' }

  // 1) 全部群：3 个真实群（含 1 个退群应排除）→ 发 2 次
  sent.length = 0
  require.cache[qqPath] = { id: qqPath, filename: qqPath, loaded: true, exports: mockQQ(true) }
  const coll1 = mockColl({ known_groups: [
    { groupId: 'G1', name: '群一' }, { groupId: 'G2', name: '群二' }, { groupId: 'GD', alive: false }
  ] })
  const r1 = await sub.deliver(null, recBase, card, coll1)
  ok('E1 全部群：展开为 2 个真实群各发 1 次（退群排除）',
    r1.ok && sent.length === 2 && sent.map(x => x.id).join(',') === 'G1,G2',
    JSON.stringify({ ok: r1.ok, sent: sent.map(x => x.id) }))
  ok('E2 全部群：聚合 note 带目标数', /2 个目标|全部 2/.test(r1.note || ''), r1.note)

  // 2) 全部私聊
  sent.length = 0
  const coll2 = mockColl({ c2c_history: [
    { direction: 'in', fromOpenid: 'U1' }, { direction: 'in', fromOpenid: 'U2' }
  ] })
  const recC2c = Object.assign({}, recBase, { pushTargetType: 'c2c', pushTargetId: '__all__', pushTargetLabel: '全部私聊' })
  const r2 = await sub.deliver(null, recC2c, card, coll2)
  ok('E3 全部私聊：展开为 2 个用户各发 1 次',
    r2.ok && sent.length === 2 && sent.every(x => x.type === 'c2c'),
    JSON.stringify({ ok: r2.ok, sent }))

  // 3) 空名单 fail-closed
  sent.length = 0
  const r3 = await sub.deliver(null, recBase, card, mockColl({}))
  ok('E4 全部群名单为空 ⇒ 失败且不发送', !r3.ok && sent.length === 0, JSON.stringify({ ok: r3.ok, err: r3.err, sent: sent.length }))

  // 4) 单目标路径不变
  sent.length = 0
  const recOne = Object.assign({}, recBase, { pushTargetId: 'G_ONE', pushTargetLabel: '某群' })
  const r4 = await sub.deliver(null, recOne, card, mockColl({}))
  ok('E5 单目标仍只发 1 次（行为不变）', r4.ok && sent.length === 1 && sent[0].id === 'G_ONE', JSON.stringify({ ok: r4.ok, sent }))

  // 5) MOCK 凭据一律失败
  sent.length = 0
  require.cache[qqPath] = { id: qqPath, filename: qqPath, loaded: true, exports: mockQQ(false) }
  const r5 = await sub.deliver(null, recBase, card, coll1)
  ok('E6 MOCK（configured=false）全部群判失败', !r5.ok, JSON.stringify({ ok: r5.ok, err: r5.err }))

  // 6) subTarget 展示标签
  ok('E7 subTarget 对哨兵给出「全部群聊 / 全部私聊」标签',
    sub.subTarget(recBase).label === '全部群聊' && sub.subTarget(recC2c).label === '全部私聊' &&
    sub.subTarget(recBase).all === true)

  delete require.cache[qqPath]
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(function (e) {
  console.error('异常：' + String((e && e.stack) || e))
  process.exit(1)
})
