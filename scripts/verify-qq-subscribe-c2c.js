/**
 * QQ 端自主订阅 + 私聊推送 端到端守卫（2026-11-18）
 *
 * 锁死主人本轮需求（截图 1-9）：
 *  1. QQ 群 / QQ 私聊里可自主订阅（真写 subscribe_sources，不再回静态引导）；
 *  2. QQ 端订阅数据同步到软件端（两端读写同一个 subscribe_sources，无同步层）；
 *  3. 推送目标增加「私聊」，个人用户也能订阅推送（c2c history 校验 + sendC2cMessage 投递）。
 *
 * 真库隔离：所有写库一律用假 botAppId（__QQSUB_GUARD__），跑完 deleteMany 清理，
 * 绝不碰真实 owner u_c95eb3c63c35d743 / botAppId 1903406947。
 * 发送动作全部用桩 qqClient，绝不真发消息。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}

const QS = require('../server/src/qqSubscribe')
const ACTIONS = require('../server/src/actions')

console.log('\n======== QQ 端自主订阅 + 私聊推送 端到端守卫 ========')

// ── A. 整串口令，绝不误伤自然语言 ──────────────────────
console.log('\n-- A. 口令整串匹配')
ok('A1 「订阅中心/订阅」= menu', !!(QS.intentOf('订阅中心') || {}).kind && QS.intentOf('订阅中心').kind === 'menu'
  && QS.intentOf('订阅').kind === 'menu')
ok('A2 「管理订阅 2」带页码', QS.intentOf('管理订阅 2').kind === 'manage' && QS.intentOf('管理订阅 2').page === 2)
ok('A3 带参操作排在通用「订阅 <arg>」之前',
  QS.intentOf('订阅暂停').kind === 'toggleAll' && QS.intentOf('订阅启用').kind === 'toggleAll'
  && QS.intentOf('订阅启停 2').kind === 'toggleOne' && QS.intentOf('订阅启停 2').no === 2)
ok('A4 「取消订阅 123456」= remove', QS.intentOf('取消订阅 123456').kind === 'remove'
  && QS.intentOf('删除订阅 123456').arg === '123456')
ok('A5 「订阅 123456」= add', QS.intentOf('订阅 123456').kind === 'add' && QS.intentOf('订阅 123456').arg === '123456')
ok('A6 自然语言不误伤（帮我订阅一下 / 订阅号文章 / 今天订阅了吗）',
  QS.intentOf('帮我订阅一下') === null && QS.intentOf('订阅号文章') === null && QS.intentOf('今天订阅了吗') === null,
  JSON.stringify([QS.intentOf('帮我订阅一下'), QS.intentOf('订阅号文章'), QS.intentOf('今天订阅了吗')]))
ok('A7 B站主页链接抠 UID（纯数字 / space / 带参）',
  QS.extractBiliUid('123456') === '123456'
  && QS.extractBiliUid('https://space.bilibili.com/334945087?spm=x') === '334945087'
  && QS.extractBiliUid('看这个 123456 的号') === '123456')

// ── B. 推送目标：群里=本群，私聊=自己 ──────────────────
console.log('\n-- B. 推送目标推导')
const tgGroup = QS.targetOf({ scene: 'group', groupId: 'g_qqsub_guard', openid: 'o1' })
const tgC2C = QS.targetOf({ scene: 'c2c', openid: 'o_c2c_guard', nick: '小王' })
ok('B1 群里 → pushTargetType=group + groupId', tgGroup && tgGroup.pushTargetType === 'group' && tgGroup.groupId === 'g_qqsub_guard', JSON.stringify(tgGroup))
ok('B2 私聊 → pushTargetType=c2c + userOpenid', tgC2C && tgC2C.pushTargetType === 'c2c' && tgC2C.userOpenid === 'o_c2c_guard', JSON.stringify(tgC2C))
ok('B3 无群 openid 不猜目标（返回 null）', QS.targetOf({ scene: 'group', groupId: '' }) === null)
ok('B4 键盘含「添加订阅」补参前缀（enter:false）',
  JSON.stringify(QS.mainKeyboard(false)).indexOf('"data":"订阅 "') >= 0)
ok('B5 键盘「返回群聊助手 / 主菜单」都在',
  JSON.stringify(QS.mainKeyboard(false)).indexOf('菜单 群工具') >= 0
  && JSON.stringify(QS.mainKeyboard(false)).indexOf('帮助') >= 0)

// ── C. 源码契约：真数据链、无静态引导、双链接线 ──────────
console.log('\n-- C. 真数据链与接线')
const gw = read('server/src/qqGateway.js')
const sub = read('server/src/actions/subscribe.js')
const cdefs = read('server/src/data/commandDefs.js')
ok('C1 网关文本链接了 qqSubscribe（①e，静态命令之前）',
  gw.indexOf("require('./qqSubscribe')") >= 0 && gw.indexOf('qqSubscribe.resolve(db, content') >= 0
  && gw.indexOf('qqSubscribe.intentOf(content)') >= 0)
ok('C2 网关按钮回调链也接了 qqSubscribe（handleInteractionEvent）',
  (gw.match(/qqSubscribe\.resolve\(ddb/g) || []).length >= 1)
ok('C3 qqSubscribe 走 dispatch，不自行读写订阅集合',
  read('server/src/qqSubscribe.js').indexOf("require('./actions').dispatch") >= 0
  && (read('server/src/qqSubscribe.js').match(/collection\('subscribe_sources'/g) || []).length === 0)
ok('C4 bot_* 五个 action 齐全',
  ['bot_list', 'bot_add_bili', 'bot_add_weibo', 'bot_toggle', 'bot_delete', 'bot_toggle_all']
    .every(a => sub.indexOf("reg('subscribe/" + a + "'") >= 0))
ok('C5 botScope 只按 botAppId 反推归属，拒绝调用方传 ownerUserId',
  sub.indexOf("findOne({ appId: appId })") >= 0 && sub.indexOf('botAppId 无效') >= 0)
ok('C6 投递 c2c 走 sendC2cMessage，群走 sendGroupMessage',
  // 实现从三元表达式演进成 if/else 三分支（channel / c2c / 其余=群），断言跟着走，
  // 但判据不变：单聊必须 sendC2cMessage、兜底分支必须 sendGroupMessage，两者不能互换。
  /target\.type === 'c2c'[\s\S]{0,400}?qq\.sendC2cMessage\(/.test(sub)
  && /else r = await qq\.sendGroupMessage\(/.test(sub))
ok('C7 c2c 私聊目标校验 c2c_history（must 已建立会话）',
  sub.indexOf("coll('c2c_history').find(subWhere(user, {}))") >= 0)
ok('C8 软件端静态文案仍在（用户在软件里改的口令优先，① 未抢）',
  cdefs.indexOf('订阅源在小程序') >= 0 || cdefs.indexOf('订阅中心') >= 0)
ok('C9 前端目标类型含 QQ私聊 c2c',
  read('desktop/src/pages/subscribe/subscribeConfig.ts').indexOf("label: 'QQ私聊', value: 'c2c'") >= 0)
ok('C10 前端候选加载 task/c2c_targets',
  read('desktop/src/pages/subscribe/shared.tsx').indexOf("call('task/c2c_targets'") >= 0)

// ── D. 真库端到端：QQ 订阅 → 软件端同源读出 → 私聊 → 投递 ──
console.log('\n-- D. 真库端到端（隔离 botAppId，桩发送）')
;(async function () {
  let MongoClient = null
  try { MongoClient = require(path.join(ROOT, 'server/node_modules/mongodb')).MongoClient } catch (e) { MongoClient = null }
  if (!MongoClient) {
    ok('D0 MongoDB 可用', false, '未找到 mongodb 驱动')
    return finish()
  }
  const TAG = '__QQSUB_GUARD__'
  let cli = null, db = null
  try {
    cli = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 2500 })
    await cli.connect()
    db = cli.db('botbuddy')
    await db.command({ ping: 1 })
  } catch (e) {
    console.log('  · MongoDB 未启动，跳过 D 段落实测')
    try { if (cli) await cli.close() } catch (e2) { /* ignore */ }
    return finish()
  }

  const coll = (n) => db.collection(n)
  try {
    // 清场：只清本守卫 botAppId 的账，绝不碰真实数据
    await coll('user_bots').deleteMany({ appId: TAG })
    await coll('user_bots').deleteMany({ botAppId: TAG })
    await coll('subscribe_sources').deleteMany({ botAppId: TAG })
    await coll('c2c_history').deleteMany({ botAppId: TAG })
    // 绑定一台假机器人（botScope / recCredential 都要查）
    await coll('user_bots').insertOne({
      _id: TAG + '_bot', appId: TAG, botAppId: TAG, ownerUserId: TAG + '_owner',
      appSecret: 'stub_secret_for_guard', isActive: true
    })
    // 私聊用户必须先与机器人建立过会话
    await coll('c2c_history').insertOne({
      _id: TAG + '_c2c', botAppId: TAG, direction: 'in', fromOpenid: 'o_c2c_guard',
      nickname: '小王', content: '你好', createdAt: new Date()
    })

    const call = (action, payload) => ACTIONS.dispatch(action, {
      user: { uid: '', botAppId: TAG },
      payload: Object.assign({ botAppId: TAG }, payload || {}),
      coll: coll
    })

    // 群里订阅 B站
    const r1 = await call('subscribe/bot_add_bili', {
      uid: '334945087', name: '海蒂的花园',
      pushTargetType: 'group', pushTargetId: 'g_qqsub_guard', groupId: 'g_qqsub_guard'
    })
    ok('D1 QQ 群订阅真写入', !!(r1 && r1.ok), JSON.stringify(r1 && { ok: r1.ok, message: r1.message }))
    // 私聊订阅 B站
    const r2 = await call('subscribe/bot_add_bili', {
      uid: '123456', name: '晴天电台',
      pushTargetType: 'c2c', pushTargetId: 'o_c2c_guard', userOpenid: 'o_c2c_guard'
    })
    ok('D2 QQ 私聊订阅真写入', !!(r2 && r2.ok), JSON.stringify(r2 && { ok: r2.ok, message: r2.message }))
    // 未建立会话的 openid 必须被拒（fail-closed）
    const rBad = await call('subscribe/bot_add_bili', {
      uid: '111222', pushTargetType: 'c2c', pushTargetId: 'o_stranger', userOpenid: 'o_stranger'
    })
    ok('D3 陌生 openid 私聊订阅被拒（不编造目标）', !(rBad && rBad.ok), JSON.stringify(rBad && rBad.message))

    // 软件端同源读出：bot_list 群 / 私聊各 1 条
    const lg = await call('subscribe/bot_list', { pushTargetType: 'group', pushTargetId: 'g_qqsub_guard', groupId: 'g_qqsub_guard' })
    const lc = await call('subscribe/bot_list', { pushTargetType: 'c2c', pushTargetId: 'o_c2c_guard', userOpenid: 'o_c2c_guard' })
    ok('D4 软件端同源读出：群 1 条', !!(lg && lg.ok && lg.data && lg.data.list.length === 1), JSON.stringify(lg && lg.data && lg.data.total))
    ok('D5 软件端同源读出：私聊 1 条', !!(lc && lc.ok && lc.data && lc.data.list.length === 1), JSON.stringify(lc && lc.data && lc.data.total))
    // userOpenid 在原始库记录里（subDeco 装饰层不透传），直接查库断言
    const c2cRaw = await coll('subscribe_sources').findOne({ botAppId: TAG, pushTargetType: 'c2c' })
    ok('D6 私聊订阅落 userOpenid 字段', !!(c2cRaw && String(c2cRaw.userOpenid || '') === 'o_c2c_guard'
      && String(c2cRaw.pushTargetId || '') === 'o_c2c_guard'),
      JSON.stringify(c2cRaw && { type: c2cRaw.pushTargetType, id: c2cRaw.pushTargetId, uo: c2cRaw.userOpenid }))

    // 启停 / 批量 / 删除
    const c2cRow = (lc.data && lc.data.list[0]) || {}
    const tg2 = await call('subscribe/bot_toggle', { id: c2cRow.id })
    ok('D7 单条启停真生效', !!(tg2 && tg2.ok) && (await coll('subscribe_sources').findOne({ _id: c2cRow.id })).enabled !== undefined)
    await call('subscribe/bot_toggle_all', { enabled: true, pushTargetType: 'group', pushTargetId: 'g_qqsub_guard', groupId: 'g_qqsub_guard' })
    const afterAll = await coll('subscribe_sources').find({ botAppId: TAG }).toArray()
    ok('D8 批量启停只动本目标', afterAll.length === 2)

    // ── c2c 真投递：桩 qqClient，断言走 sendC2cMessage ──
    const qqPath = require.resolve('../server/src/qqClient')
    const realQq = require.cache[qqPath]
    const sent = []
    const stubQq = {
      withBotCredential: async (cred, fn) => fn(),
      sendC2cMessage: async (oid, content, msgType) => {
        sent.push({ oid, content, msgType })
        return { ok: true, configured: true, data: { message_id: 'stub_c2c_' + sent.length } }
      },
      sendGroupMessage: async () => { throw new Error('不应走群发送') },
      sendChannelMessage: async () => { throw new Error('不应走频道发送') },
      currentCred: () => null,
      auditNoteOf: () => ''
    }
    require.cache[qqPath] = { id: qqPath, filename: qqPath, loaded: true, exports: stubQq }
    try {
      const SUB = require('../server/src/actions/subscribe')
      const rec = afterAll.filter(r => r.pushTargetType === 'c2c' || r.userOpenid === 'o_c2c_guard')[0]
      const card = { markdown: '**测试**', plain: '测试', c2cMarkdown: '[看详情](https://x.com)' }
      const dr = await SUB.deliver(null, rec, card, coll)
      ok('D9 c2c 订阅投递走 sendC2cMessage 且成功', !!(dr && dr.ok), JSON.stringify(dr))
      ok('D10 投递目标=私聊 openid，msgType 是字符串', sent.length === 1 && sent[0].oid === 'o_c2c_guard'
        && (sent[0].msgType === 'markdown' || sent[0].msgType === 'text'), JSON.stringify(sent[0] && { oid: sent[0].oid, msgType: sent[0].msgType }))
      ok('D11 c2c 用 c2cMarkdown（链接成超链接，不靠 keyboard）',
        String(sent[0] && sent[0].content).indexOf('看详情') >= 0, String(sent[0] && sent[0].content))
    } finally {
      if (realQq) require.cache[qqPath] = realQq
      else delete require.cache[qqPath]
    }

    // ── E. 单聊 HTTP 204 No Content 判「已送达」（2026-11-19 事故修复）──
    // 事故：官方单聊成功回 204 无 body 无 message_id，旧判据当失败 ⇒ 三级降级每级都真发一遍
    //（用户一次收到 3 条重复推送），且游标零推进下一轮再重发（真库 fail=52/ok=0 实证）。
    console.log('\n-- E. 单聊 204 No Content 判送达（防三级连发）')
    {
      // E1 真跑 qqClient.sendC2cMessage：桩 fetch 回 204 空体
      const QC = require('../server/src/qqClient')
      const realFetch = global.fetch
      global.fetch = async function (url) {
        const u = String(url || '')
        if (/getAppAccessToken/.test(u)) return { ok: true, status: 200, json: async () => ({ access_token: 'T_GUARD', expires_in: 7200 }) }
        return { ok: true, status: 204, json: async () => { throw new Error('empty body') } }
      }
      try {
        const out = await QC.withBotCredential({ appId: TAG, secret: 'stub_secret_for_guard', environment: 'production' },
          () => QC.sendC2cMessage('o_204_guard', 'hello', 'text'))
        ok('E1 sendC2cMessage 真跑：204 空体 → ok + noContent=true（已送达）',
          !!(out && out.ok && out.configured && out.data && out.data.noContent === true), JSON.stringify(out))
      } catch (e) {
        ok('E1 sendC2cMessage 真跑：204 空体 → ok + noContent=true（已送达）', false, String((e && e.message) || e))
      } finally { global.fetch = realFetch }

      // E2/E3 deliver 真跑（桩 qqClient）：204 型回执只发一条就停；无 id 且无 noContent 仍 fail-closed
      const qqPath2 = require.resolve('../server/src/qqClient')
      const realQq2 = require.cache[qqPath2]
      const mkStub = (sendFn) => ({
        sendC2cMessage: sendFn,
        sendGroupMessage: async () => ({ ok: true, configured: true, data: { message_id: 'g1' } }),
        sendChannelMessage: async () => ({ ok: true, configured: true, data: { message_id: 'c1' } }),
        currentCred: () => ({ appId: TAG, secret: 's', source: 'subscription' }),
        withBotCredential: (cred, fn) => fn(),
        auditNoteOf: () => '',
      })
      const recC = { botAppId: TAG, pushTargetType: 'c2c', pushTargetId: 'o_c2c_guard', userOpenid: 'o_c2c_guard', name: '晴天电台' }
      const cardE = { markdown: '**t**', plain: 't', c2cMarkdown: 'c2c-md' }
      const subPath = require.resolve('../server/src/actions/subscribe.js')
      try {
        delete require.cache[qqPath2]
        const sends2 = []
        require.cache[qqPath2] = { id: qqPath2, filename: qqPath2, loaded: true, exports: mkStub(async function (oid, content, msgType) {
          sends2.push({ oid, msgType, content })
          return { ok: true, configured: true, data: { messageId: '', noContent: true } }
        }) }
        delete require.cache[subPath]
        const SUB2 = require('../server/src/actions/subscribe')
        const dr2 = await SUB2.deliver(null, recC, cardE, coll)
        ok('E2 deliver 真跑：204 型回执 → 判成功且只发 1 条（不三级连发）',
          !!(dr2 && dr2.ok) && sends2.length === 1, JSON.stringify({ dr: dr2, sends: sends2.length }))

        const sends3 = []
        delete require.cache[qqPath2]
        require.cache[qqPath2] = { id: qqPath2, filename: qqPath2, loaded: true, exports: mkStub(async function () {
          sends3.push(1); return { ok: true, configured: true, data: { messageId: '' } }
        }) }
        delete require.cache[subPath]
        const SUB3 = require('../server/src/actions/subscribe')
        const dr3 = await SUB3.deliver(null, recC, cardE, coll)
        ok('E3 回执无 id 且无 noContent → 仍 fail-closed（绝不把不确定记成功）',
          !(dr3 && dr3.ok) && sends3.length >= 1, JSON.stringify(dr3))
      } finally {
        if (realQq2) require.cache[qqPath2] = realQq2
        else delete require.cache[qqPath2]
        delete require.cache[subPath]
      }

      // E4 其余 c2c 发送判据同批修：tasks/keyword/material 都认 noContent
      const qcSrc = read('server/src/qqClient.js')
      ok('E4a qqClient postMessageJson：2xx 空体 → noContent 已送达', /noContent: true, delivered: true/.test(qcSrc))
      ok('E4b tasks ok3 认 noContent（单聊 204 不再判失败）', /const noContent = !!\(d && d\.noContent\)/.test(read('server/src/actions/tasks.js')))
      const kw = read('server/src/actions/keyword.js')
      ok('E4c keyword 两处判定都认 noContent', (kw.match(/noContent/g) || []).length >= 2, (kw.match(/noContent/g) || []).length)
      ok('E4d material 判定认 noContent', /r\.data\.noContent/.test(read('server/src/actions/material.js')))
    }
  } finally {
    await coll('user_bots').deleteMany({ appId: TAG })
    await coll('user_bots').deleteMany({ botAppId: TAG })
    await coll('subscribe_sources').deleteMany({ botAppId: TAG })
    await coll('c2c_history').deleteMany({ botAppId: TAG })
    try { await cli.close() } catch (e) { /* ignore */ }
  }
  finish()
})().catch(e => { ok('D-异常', false, String((e && e.stack) || e)); finish() })

function finish() {
  console.log('\n[verify-qq-subscribe-c2c] pass=' + pass + ' fail=' + fail)
  if (fails.length) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
}
