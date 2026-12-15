/**
 * 守卫：定时 / 自动推送「QQ 有、桌面没有」根因修复（2026-12-11）
 * ------------------------------------------------------------------
 * 真实故障（用户截图）：定时推送的音乐卡片 QQ 端有（🕒 推送 12-11 10:00 · 音乐），
 * 但桌面 BOTbuddy 单聊和群聊都没有。根因 = 定时侧只 qq.send* 不写本地库，
 * 而桌面「消息」页唯一数据源是 group_messages / c2c_history（官方无历史拉取）。
 *
 * 本守卫：
 *   A. 真跑 pushRecord.recordPushOut：群 / 单聊落库字段、归属双键、正文/键盘保真；
 *   B. 成功才写、失败不写、MOCK 不写（由调用方判定，helper 本身不做假成功）；
 *   C. 群/单聊页面用真实 group/messages、c2c/history 读得回；
 *   D. 五条推送路径（tasks/songPush/daily/keyword/subscribe）都在成功分支接入 helper；
 *   E. 变异翻红：任一切断接入 → 判据不成立。
 *
 *   全程 fake coll（内存），不连真库、不往真群/真好友发任何消息。
 *   node scripts/verify-push-local-record.js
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

function makeColl(store) {
  return (name) => ({
    insertOne: async (doc) => { (store[name] = store[name] || []).push(doc); return { insertedId: doc._id } },
    find: () => ({ toArray: async () => (store[name] || []).slice() }),
    findOne: async (q) => {
      const arr = store[name] || []
      return arr.find(function (d) {
        return Object.keys(q || {}).every(function (k) { return String(d[k]) === String(q[k]) })
      }) || null
    },
    updateOne: async () => ({ modifiedCount: 0 }),
  })
}

async function main() {
  const srvRoot = path.join(ROOT, 'server', 'src')
  const pr = require(path.join(srvRoot, 'pushRecord.js'))

  section('A. 群聊落库（group_messages）')
  const gStore = {}
  const BOT = '1903406947'
  const MD = '🎵 轻音乐\n**《爱情故事》 - 轻音乐**\n![封面](https://x.com/c.jpg)\n🕒 推送 12-11 10:00 · 音乐'
  const KB = { content: { rows: [{ buttons: [{ action: { data: 'https://y.qq.com/s/1' }, label: '▶ 播放音乐' }] }] } }
  const rg = await pr.recordPushOut({
    coll: makeColl(gStore), botAppId: BOT, ownerUserId: 'u_owner',
    targetType: 'group', targetId: 'g_123', body: MD, keyboard: KB,
    mode: 'card', msgId: 'm_1', url: 'https://y.qq.com/s/1',
  })
  const g = (gStore.group_messages || [])[0] || {}
  ok('A1 recordPushOut 返回成功', rg.ok === true)
  ok('A2 群卡片写入 group_messages', (gStore.group_messages || []).length === 1)
  ok('A3 归属/定位键正确（botAppId + groupOpenid + direction=out）',
    g.botAppId === BOT && g.groupOpenid === 'g_123' && g.direction === 'out')
  ok('A4 正文与键盘同源保真（markdown 原文 + 官方 keyboard 结构）',
    g.content === MD && g.keyboard === KB && g.msgType === 'markdown')
  ok('A5 messageId / 卡片标记 / 主链接一并留档',
    g.msgId === 'm_1' && g.card === true && g.cardUrl === 'https://y.qq.com/s/1')
  ok('A6 cleanContent 与 content 一致（群消息页读的是 cleanContent）', g.cleanContent === MD)

  section('B. 单聊落库（c2c_history，双键归属）')
  const cStore = {}
  const C2CMD = MD + '\n[▶ 播放音乐](https://y.qq.com/s/1)'
  await pr.recordPushOut({
    coll: makeColl(cStore), botAppId: BOT, ownerUserId: 'u_owner',
    targetType: 'c2c', targetId: 'openid_9', body: C2CMD, mode: 'card', msgId: 'm_2',
  })
  const c = (cStore.c2c_history || [])[0] || {}
  ok('B1 单聊写入 c2c_history', (cStore.c2c_history || []).length === 1)
  ok('B2 双键正确（ownerUserId + botAppId + targetOpenid + direction=out）',
    c.ownerUserId === 'u_owner' && c.botAppId === BOT &&
    c.targetOpenid === 'openid_9' && c.direction === 'out')
  ok('B3 单聊正文是 c2cMarkdown（超链接，与下发同一份）',
    /\]\(https:\/\//.test(String(c.content)))
  ok('B4 有 _createTime / sendTime / status=sent（好友列表与时间轴依赖）',
    !!c._createTime && !!c.sendTime && c.status === 'sent')

  section('C. ownerUserId 缺省时按 botAppId 反查归属（QQ 自助订阅无 uid）')
  const rStore = {}
  rStore.user_bots = [{ appId: BOT, botAppId: BOT, ownerUserId: 'u_resolved', appSecret: 'x' }]
  await pr.recordPushOut({
    coll: makeColl(rStore), botAppId: BOT, ownerUserId: '',
    targetType: 'c2c', targetId: 'openid_x', body: 'hi', mode: 'text',
  })
  const rc = (rStore.c2c_history || [])[0] || {}
  ok('C1 缺省归属按 botAppId 反查到 owner', rc.ownerUserId === 'u_resolved', String(rc.ownerUserId))
  const rStore2 = {}
  await pr.recordPushOut({
    coll: makeColl(rStore2), botAppId: BOT, ownerUserId: '',
    targetType: 'c2c', targetId: 'openid_y', body: 'hi', mode: 'text',
  })
  ok('C2 查不到归属时留空，绝不编造', (rStore2.c2c_history || [])[0].ownerUserId === '')

  section('D. 群/单聊页面真实读回（读不回 = 用户看到的桌面没显示）')
  const groupsMod = require(path.join(srvRoot, 'actions', 'groups.js'))
  const gh = {}
  groupsMod.regAll((n, fn) => { gh[n] = fn })
  const readG = await gh['group/messages']({
    user: { uid: 'u_owner', botAppId: BOT },
    payload: { groupOpenid: 'g_123' }, coll: makeColl(gStore),
  })
  ok('D1 群消息页读得回这条卡片',
    readG.ok && readG.data.list.length === 1 && readG.data.list[0].direction === 'out' &&
    /爱情故事/.test(String(readG.data.list[0].content)), JSON.stringify((readG.data || {}).list || []).slice(0, 160))
  ok('D2 读回记录带 keyboard（前端渲染播放按钮）', !!readG.data.list[0].keyboard)
  const c2cMod = require(path.join(srvRoot, 'actions', 'c2c.js'))
  const ch = {}
  c2cMod.regAll((n, fn) => { ch[n] = fn })
  const readC = await ch['c2c/history']({
    user: { uid: 'u_owner', botAppId: BOT },
    payload: { peerOpenid: 'openid_9', limit: 50 }, coll: makeColl(cStore),
  })
  ok('D3 单聊会话读得回这条卡片（双键命中）',
    readC.ok && (readC.data || []).some(x => x.direction === 'out' && /爱情故事/.test(String(x.content || ''))),
    JSON.stringify(readC.data || []).slice(0, 160))

  section('E. helper 边界：缺参/无 coll 不写')
  const eStore = {}
  ok('E1 无 coll ⇒ 不写', !(await pr.recordPushOut({ botAppId: BOT, targetId: 'g', body: 'x' })).ok)
  ok('E2 缺 targetId ⇒ 不写', !(await pr.recordPushOut({ coll: makeColl(eStore), botAppId: BOT, body: 'x' })).ok)
  ok('E3 边界调用未产生任何落库', !(eStore.group_messages || []).length && !(eStore.c2c_history || []).length)

  section('F. 五条推送路径都在「成功分支」接入落库（静态锚点）')
  const FILES = {
    'tasks.js（定时早报/音乐/新闻推送）': ['server/src/actions/tasks.js', /ok3\(r\) && winnerTr && t\.type !== 'channel'[\s\S]{0,900}recordPushOut\(/],
    'songPush.js（点歌卡片）': ['server/src/actions/songPush.js', /if \(good\) \{[\s\S]{0,700}recordPushOut\(/],
    'daily.js（定时早报）': ['server/src/actions/daily.js', /if \(!\(r\.data && r\.data\.message_id\)\)[\s\S]{0,700}recordPushOut\(/],
    'keyword.js（关键词快讯）': ['server/src/actions/keyword.js', /r\.data\.noContent\) && t\.type !== 'channel'\)[\s\S]{0,600}recordPushOut\(/],
    'subscribe.js（订阅动态推送）': ['server/src/actions/subscribe.js', /if \(!r\.pending && target\.type !== 'channel'\)[\s\S]{0,700}recordPushOut\(/],
  }
  const sources = {}
  for (const name of Object.keys(FILES)) {
    const [rel, re] = FILES[name]
    const src = read(rel)
    sources[name] = { src: src, re: re }
    ok('F·' + name + ' 已接入成功落库', re.test(src))
  }
  // 每条都要「先确认成功再落库」：不能有「无条件/失败分支」直接 recordPushOut
  ok('F6 所有入口都 require 了共享 helper',
    Object.values(sources).every(function (v) { return /require\('\.\.\/pushRecord'\)/.test(v.src) }))

  section('G. 变异翻红（切断任一接入点 → 判据不成立）')
  for (const name of Object.keys(sources)) {
    const { src, re } = sources[name]
    const mutated = src.replace(/recordPushOut\(/g, 'recordPushOutX(') // 调用点改名 ⇒ F 判据必须失配
    ok('G·' + name + ' 变异后失配（证明 F 判据真的守着这条链）',
      re.test(src) && !re.test(mutated))
  }

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail > 0) process.exitCode = 1
}

main().catch(function (e) { console.error(e); process.exitCode = 1 })
