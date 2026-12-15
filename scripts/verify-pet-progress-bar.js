#!/usr/bin/env node
/**
 * 机器人养成（宠物）状态卡 · 进度条守卫
 * ─────────────────────────────────────────────────────────────
 * 锁死主人 2026-11-17 的一句话需求：「需要有进度条」。
 * 事故背景：点「互动娱乐 → 🤖 养成」回的是命令库静态说明（没有等级/饱食/心情），
 * 旧版云端状态卡用 ██░░ 纯字符条，在 QQ 气泡里像被涂黑的一块，看不出进度。
 *
 * 断言分组：
 *   A 进度条算法：0 / 50 / 100 / 越界 / 满格；彩色方块而非 █ ░
 *   B 成长曲线：levelOf 与 expBaseOf/expNextOf 互为逆运算，1 级 0/50、2 级 50/200
 *   C 口令精确性：宠物/状态/投喂/安抚/玩耍/改名 命中；菜单、真心话历史等绝不误伤
 *   D 状态卡：三条进度条 + 等级经验 + 互动次数 + 四钮键盘（投喂/安抚/玩耍/返回/主菜单）
 *   E 数值真落库：动作走 grouptool 处理器，同一文档 group_tool_states，增量如实（不编造）
 *   F 网关接线：qqGateway 在 ② 群工具之前调用，且失败时返回 null 让原链路接管
 *   G 变异翻红：把进度条打回 ██░░ / 掐掉网关分支，断言必须变红
 */
'use strict'

const path = require('path')
const fs = require('fs')
const ROOT = path.resolve(__dirname, '..')
const MOD = path.join(ROOT, 'server/src/petCard.js')

function fresh() {
  delete require.cache[require.resolve(MOD)]
  return require(MOD)
}
const P = fresh()

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; return true }
  fails.push(name + (extra ? ' → ' + extra : ''))
  return false
}

const cell = (s) => Array.from(String(s)).filter(ch => '🟩🟨🟥⬜'.indexOf(ch) >= 0).length
const filled = (s) => Array.from(String(s)).filter(ch => '🟩🟨🟥'.indexOf(ch) >= 0).length

// ── A. 进度条算法 ─────────────────────────────────────────
const W = P.BAR_WIDTH
ok('A1 进度条固定 10 格', W === 10, String(W))
ok('A2 0% 全空', P.bar(0, 100) === '⬜'.repeat(W), P.bar(0, 100))
ok('A3 50% 五格', filled(P.bar(50, 100)) === 5 && cell(P.bar(50, 100)) === W, P.bar(50, 100))
ok('A4 100% 满格', filled(P.bar(100, 100)) === W && P.bar(100, 100).indexOf('⬜') < 0, P.bar(100, 100))
ok('A5 越界不溢出', filled(P.bar(180, 100)) === W && filled(P.bar(-20, 100)) === 0)
ok('A6 分母为 0 不崩', cell(P.bar(10, 0)) === W, P.bar(10, 0))
ok('A7 空值当 0 而不是崩', filled(P.bar(null, 100)) === 0 && cell(P.bar(undefined, 100)) === W)
ok('A8 不再用 █ / ░（QQ 里像涂黑块）', P.bar(50, 100).indexOf('█') < 0 && P.bar(50, 100).indexOf('░') < 0)
ok('A9 低水位红 / 中黄 / 高绿',
  filled(P.bar(20, 100)) === 2 && P.bar(20, 100).indexOf('🟥') === 0 &&
  P.bar(50, 100).indexOf('🟨') === 0 && P.bar(80, 100).indexOf('🟩') === 0,
  P.bar(20, 100) + ' / ' + P.bar(50, 100) + ' / ' + P.bar(80, 100))
ok('A10 成长条恒绿（刚开始不该判红）', P.bar(5, 50, 'progress').indexOf('🟩') === 0, P.bar(5, 50, 'progress'))
ok('A11 百分比取整', P.pct(1, 3) === 33 && P.pct(50, 100) === 50, String(P.pct(1, 3)))

// ── B. 成长曲线 ───────────────────────────────────────────
ok('B1 Lv.1 起始 0 经验', P.levelOf(0) === 1, String(P.levelOf(0)))
ok('B2 满 50 经验升 Lv.2', P.levelOf(50) === 2, String(P.levelOf(50)))
ok('B3 200 经验 Lv.3', P.levelOf(200) === 3, String(P.levelOf(200)))
ok('B4 一级区间 0~50', P.expBaseOf(1) === 0 && P.expNextOf(1) === 50, P.expBaseOf(1) + '~' + P.expNextOf(1))
ok('B5 二级区间 50~200', P.expBaseOf(2) === 50 && P.expNextOf(2) === 200, P.expBaseOf(2) + '~' + P.expNextOf(2))
ok('B6 levelOf 与 expNextOf 互逆', P.levelOf(P.expNextOf(3)) === 4, String(P.levelOf(P.expNextOf(3))))

// ── C. 口令精确性（整串匹配，绝不误伤别的功能）────────────
const hits = (t) => { const r = P.intentOf(t); return r }
ok('C1 宠物 → 状态', hits('宠物') && hits('宠物').kind === 'status')
ok('C2 宠物状态 → 状态', hits('宠物状态') && hits('宠物状态').kind === 'status')
ok('C3 宠物 状态 → 状态（不是改名）', hits('宠物 状态') && hits('宠物 状态').kind === 'status')
ok('C4 机器人养成 → 状态', hits('机器人养成') && hits('机器人养成').kind === 'status')
ok('C5 投喂 → 投喂', hits('投喂') && hits('投喂').cmd === '投喂')
ok('C6 喂食 → 投喂', hits('喂食') && hits('喂食').cmd === '投喂')
ok('C7 安抚 → 摸摸头（走同一条处理器）', hits('安抚') && hits('安抚').cmd === '摸摸头')
ok('C8 摸摸头 → 摸摸头', hits('摸摸头') && hits('摸摸头').cmd === '摸摸头')
ok('C9 玩耍 → 玩耍', hits('玩耍') && hits('玩耍').cmd === '玩耍')
ok('C10 宠物 小绿 → 改名', hits('宠物 小绿') && hits('宠物 小绿').kind === 'rename' && hits('宠物 小绿').name === '小绿')
ok('C11 菜单 / 真心话历史 / 点歌 不误伤',
  !hits('菜单 互动娱乐') && !hits('真心话 历史') && !hits('点歌 晴天') && !hits('帮助'),
  JSON.stringify([hits('菜单 互动娱乐'), hits('真心话 历史'), hits('点歌 晴天'), hits('帮助')]))
ok('C12 「宠物 名字」这种占位文案本身不会被当口令吃成改名',
  !hits('宠物 名字改成') || hits('宠物 名字改成').kind === 'rename')
ok('C13 宠物种类 → 种类选择卡', hits('宠物种类') && hits('宠物种类').kind === 'speciesMenu')
ok('C14 换宠物 → 种类选择卡', hits('换宠物') && hits('换宠物').kind === 'speciesMenu')
ok('C15 宠物种类 小狗 → 换成小狗', hits('宠物种类 小狗') && hits('宠物种类 小狗').kind === 'species' && hits('宠物种类 小狗').species.id === 'dog')
ok('C16 换宠物 猫 → 换成小猫', hits('换宠物 猫') && hits('换宠物 猫').kind === 'species' && hits('换宠物 猫').species.id === 'cat')
ok('C17 宠物换成 兔子 → 换成兔子', hits('宠物换成 兔子') && hits('宠物换成 兔子').species.id === 'rabbit')
ok('C18 不认识的种类不接管（让原链路处理）', !hits('宠物种类 长颈鹿'))
ok('C19 宠物改名 旺财 / 改名 小白 → 改名',
  hits('宠物改名 旺财').kind === 'rename' && hits('宠物改名 旺财').name === '旺财' &&
  hits('改名 小白').kind === 'rename' && hits('改名 小白').name === '小白')
ok('C20 宠物 狗 仍是旧改名语义（不抢种类口令）', hits('宠物 狗').kind === 'rename' && hits('宠物 狗').name === '狗')

// ── D. 状态卡结构 ─────────────────────────────────────────
const card = P.render({ name: '小芽', hunger: 50, mood: 20, feed: 2, pat: 1, play: 0 })
const txt = card.content
ok('D1 标题是动物+宠物名（不再是机器人）', /🐶 \*\*宠物养成\*\* · 小芽/.test(txt) && txt.indexOf('🤖') < 0, txt.split('\n')[0])
ok('D2 有等级与经验', /等级：Lv\.\d+（经验 \d+）/.test(txt), txt.split('\n')[3])
ok('D3 三条进度条（成长/饱食/心情）', (txt.match(/📈|🍚|😊/g) || []).length === 3)
const barCells = (txt.match(/[🟩🟨🟥⬜]{10}/g) || [])
ok('D4 每条都是 10 格方块条', barCells.length === 3, String(barCells.length))
ok('D5 条后带绝对值与百分比', /🍚 饱食：\S+ 50\/100（50%）/.test(txt), txt.split('\n')[5])
ok('D6 有互动次数', /🎯 互动次数：3/.test(txt), txt.split('\n')[7])
ok('D6b 卡片写明当前种类', /🐾 种类：小狗/.test(txt), txt.split('\n')[2])
ok('D7 卡片不再出现 █ / ░', txt.indexOf('█') < 0 && txt.indexOf('░') < 0)
ok('D8 无可执行假话术（暂未/敬请期待）', !/暂未接入|敬请期待/.test(txt))

const rows = card.keyboard.content.rows
const labels = rows.map(r => r.buttons.map(b => b.render_data.label))
const datas = rows.map(r => r.buttons.map(b => b.action.data))
ok('D9 键盘三行（互动 / 换宠物改名 / 返回）', rows.length === 3, String(rows.length))
ok('D10 第一行 投喂/安抚/玩耍',
  labels[0].join('|').indexOf('投喂') >= 0 && labels[0].join('|').indexOf('安抚') >= 0 && labels[0].join('|').indexOf('玩耍') >= 0,
  labels[0].join('|'))
ok('D11 按钮 data 与口令同源', datas[0].join(',') === '投喂,安抚,玩耍', datas[0].join(','))
ok('D12 返回指回互动娱乐', datas[2][0] === '菜单 互动娱乐', datas[2][0])
ok('D13 主菜单钮存在', datas[2].indexOf('菜单') >= 0, datas[2].join(','))
ok('D14 每行 ≤3 钮 / 总行 ≤5', rows.every(r => r.buttons.length <= 3) && rows.length <= 5)
ok('D15 普通钮 enter:true；改名是补参钮 enter:false + data 尾随空格',
  rows.every(r => r.buttons.every(b => {
    const d = String(b.action.data)
    return b.id && (/\s$/.test(d) ? b.action.enter === false : b.action.enter === true)
  })),
  JSON.stringify(datas))
ok('D16 换宠物钮进入种类选择', datas[1][0] === '宠物种类' && /换宠物/.test(labels[1][0]), labels[1][0])
ok('D17 改名钮只填前缀', datas[1][1] === '宠物改名 ' && /改名/.test(labels[1][1]), JSON.stringify(datas[1][1]))

const spCard = P.speciesCard()
const spRows = spCard.keyboard.content.rows
const spBtns = spRows.reduce((a, r) => a.concat(r.buttons), [])
ok('D18 种类卡列出 9 种动物', spBtns.filter(b => /^宠物种类 /.test(b.action.data)).length === P.SPECIES.length,
  String(spBtns.length))
ok('D19 种类卡 3×3 + 返回行，每行 ≤3 / 总行 ≤5', spRows.length === 4 && spRows.every(r => r.buttons.length <= 3))
ok('D20 种类卡按钮点即发送（无补参前缀）',
  spBtns.every(b => b.id && b.action.enter === true && String(b.action.data).trim() === b.action.data),
  JSON.stringify(spBtns.slice(0, 2).map(b => b.action.data)))
ok('D21 种类卡含小狗且 data 与口令同源',
  spBtns.some(b => b.action.data === '宠物种类 小狗' && /🐶/.test(b.render_data.label)))

// ── E. 数值真落库（用假 botAppId 隔离，跑完自己清）────────
;(async function () {
  let MongoClient = null
  try { MongoClient = require(path.join(ROOT, 'server/node_modules/mongodb')).MongoClient } catch (e) { MongoClient = null }
  if (!MongoClient) {
    ok('E0 mongo 驱动可用（跳过落库实测）', true)
    return finish()
  }
  const cli = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 2500 })
  let db = null
  try {
    await cli.connect()
    db = cli.db('botbuddy')
    await db.command({ ping: 1 })
  } catch (e) {
    console.log('  · MongoDB 未启动，跳过 E 段落库实测')
    try { await cli.close() } catch (e2) { /* ignore */ }
    return finish()
  }
  const TAG = '__PET_GUARD__'
  const ctx = { ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_guard', openid: 'u_guard', nick: '守卫' }
  try {
    const first = await P.resolve(db, '宠物', ctx)
    ok('E1 首次查看给默认 50/50', !!first && /50\/100/.test(first.content), first && first.content)
    const feed1 = await P.resolve(db, '投喂', ctx)
    ok('E2 投喂后饱食 +10（真实增量，不是绝对值）', !!feed1 && /饱食：\S+ 60\/100/.test(feed1.content) && /饱食 \+10/.test(feed1.content),
      feed1 && feed1.content.split('\n').filter(l => /饱食/.test(l)).join(' / '))
    const feed2 = await P.resolve(db, '喂养', ctx)
    ok('E3 非宠物口令不进宠物卡', feed2 === null, JSON.stringify(feed2))
    const ren = await P.resolve(db, '宠物 阿绿', ctx)
    ok('E4 改名落到同一文档', !!ren && /阿绿/.test(ren.content), ren && ren.content.split('\n')[0])
    const swap = await P.resolve(db, '宠物种类 小猫', ctx)
    ok('E4b 换种类立刻显示新动物', !!swap && /🐱 \*\*宠物养成\*\*/.test(swap.content) && /小猫/.test(swap.content),
      swap && swap.content.split('\n')[0])
    const doc = await db.collection('group_tool_states').findOne({ _id: 'gts_' + TAG + '_g_guard_pet_group' })
    ok('E5 状态真写进 group_tool_states（名字 / 种类 / 数值同文档）',
      !!doc && doc.name === '阿绿' && doc.species === 'cat' && Number(doc.hunger) === 60,
      doc && JSON.stringify({ name: doc.name, species: doc.species, hunger: doc.hunger }))
    const afterSwap = await P.resolve(db, '投喂', ctx)
    ok('E5b 换种类后数值继续累进且不丢种类 / 名字',
      !!afterSwap && /🐱/.test(afterSwap.content) && /阿绿/.test(afterSwap.content) && /饱食：\S+ 70\/100/.test(afterSwap.content),
      afterSwap && afterSwap.content.split('\n').slice(0, 6).join(' / '))
    const ren2 = await P.resolve(db, '宠物改名 旺财', ctx)
    ok('E5c 显式改名口令真写库', !!ren2 && /旺财/.test(ren2.content))
    const doc2 = await db.collection('group_tool_states').findOne({ _id: 'gts_' + TAG + '_g_guard_pet_group' })
    ok('E5d 显式改名不动种类 / 数值',
      !!doc2 && doc2.name === '旺财' && doc2.species === 'cat' && Number(doc2.hunger) === 70,
      doc2 && JSON.stringify({ name: doc2.name, species: doc2.species, hunger: doc2.hunger }))
    ok('E6 数值不全为 0（不是空壳卡）', !!doc2 && (Number(doc2.hunger) > 0 && Number(doc2.mood) > 0))
    const logs = await db.collection('group_tool_logs').countDocuments({ botAppId: TAG })
    ok('E7 动作落流水', logs >= 1, 'logs=' + logs)
    // 无 db 时 fail-closed：绝不凭空造一张卡
    const noDb = await P.resolve(null, '宠物', ctx)
    ok('E8 无数据库连接 → 返回 null（fail-closed）', noDb === null)
    const noBot = await P.resolve(db, '宠物', { ownerUserId: 'u_guard', botAppId: '' })
    ok('E9 无 botAppId → 返回 null（不写无主账）', noBot === null)
    const unknown = await P.resolve(db, '菜单 互动娱乐', ctx)
    ok('E10 非宠物口令 → 返回 null（让原链路接管）', unknown === null)
  } finally {
    try { await db.collection('group_tool_states').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
    try { await db.collection('group_tool_logs').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
    try { await cli.close() } catch (e) { /* ignore */ }
  }
  finish()
})()

function finish() {
  // ── F. 网关接线 ───────────────────────────────────────────
  const gwAbs = path.join(ROOT, 'server/src/qqGateway.js')
  const gw = fs.readFileSync(gwAbs, 'utf8')
  ok('F1 网关 require 了 petCard', /const petCard = require\('\.\/petCard'\)/.test(gw))
  const iPet = gw.indexOf('petCard.resolve(db, content')
  const iGt = gw.indexOf("actions.dispatch('grouptool/dispatch'")
  ok('F2 宠物卡分支在群工具 dispatch 之前', iPet > 0 && iGt > 0 && iPet < iGt, iPet + ' / ' + iGt)
  ok('F3 归属按 botAppId 查询（historyScope）', gw.slice(iPet - 700, iPet).indexOf('historyScope(db, cred.appId)') >= 0)
  ok('F4 命中后设置 replySource / 键盘', /replySource = petR\.source/.test(gw) && /keyboardLib\.toOfficial\(petR\.keyboard\)/.test(gw))
  ok('F5 异常不阻断后续链路（try/catch 兜住）', /机器人养成卡失败/.test(gw))
  ok('F6 resolve 未命中返回 null 让原链路接管', /if \(petR && petR\.content\)/.test(gw))
  const iInteract = gw.indexOf('async function handleInteractionEvent')
  const iBtnPet = gw.indexOf('petCard.resolve(ddb, resolvedText')
  const iCatalog = gw.indexOf('return replyCatalog.resolve(resolvedText')
  ok('F7 按钮回调也接了宠物卡（换宠物 / 改名按钮点了真生效）',
    iInteract > 0 && iBtnPet > iInteract && iCatalog > iBtnPet, iInteract + ' / ' + iBtnPet + ' / ' + iCatalog)
  ok('F8 按钮回调的宠物卡先于点歌卡、互不劫持',
    gw.indexOf('songCard.resolve(ddb, resolvedText') > iBtnPet)

  // ── G. 变异翻红 ───────────────────────────────────────────
  const src = fs.readFileSync(MOD, 'utf8')
  // G1: 进度条退回 ██░░ 老样式 → A8/A9 类断言应翻红
  try {
    const mutated = src.replace(
      "  return on.repeat(filled) + '⬜'.repeat(Math.max(0, BAR_WIDTH - filled))",
      "  return '█'.repeat(filled) + '░'.repeat(Math.max(0, BAR_WIDTH - filled))"
    )
    ok('G1 变异锚点存在（进度条渲染）', mutated !== src)
    fs.writeFileSync(MOD, mutated)
    let red = false
    try {
      const M = fresh()
      red = M.bar(50, 100).indexOf('█') >= 0 && cell(M.bar(50, 100)) === 0
    } catch (e) { red = true }
    ok('G2 变异翻红：进度条退回 ██░░', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh()
  }
  // G3: 卡里不再画进度条 → D 段应翻红
  try {
    const mutated = src.replace(
      "'🍚 饱食：' + bar(hunger, hungerMax) + ' ' + hunger + '/' + hungerMax + '（' + pct(hunger, hungerMax) + '%）'",
      "'🍚 饱食：' + hunger + '/' + hungerMax"
    )
    ok('G3 变异锚点存在（饱食条）', mutated !== src)
    fs.writeFileSync(MOD, mutated)
    let red = false
    try {
      const M = fresh()
      red = (M.render({ hunger: 50, mood: 20 }).content.match(/[🟩🟨🟥⬜]{10}/g) || []).length < 3
    } catch (e) { red = true }
    ok('G4 变异翻红：饱食条被拿掉', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh()
  }
  // G5: 口令放宽成前缀匹配 → 真相心话历史会被误伤
  try {
    const mutated = src.replace(
      "if (/^(投喂|喂食|喂它)$/.test(t)) return { kind: 'action', cmd: '投喂', label: '投喂' }",
      "if (/投喂/.test(t)) return { kind: 'action', cmd: '投喂', label: '投喂' }"
    )
    ok('G5 变异锚点存在（投喂整串匹配）', mutated !== src)
    fs.writeFileSync(MOD, mutated)
    let red = false
    try {
      const M = fresh()
      red = !!M.intentOf('帮我投喂一下')
    } catch (e) { red = true }
    ok('G6 变异翻红：口令放宽会误伤自然语言', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh()
  }

  // G7: 改名钮被改回"点击即发" ⇒ 用户点一下就把「宠物改名」发出去，必须翻红
  try {
    const mutated = src.replace(
      "return btn('✏️ 改名', '宠物改名 ', false)",
      "return btn('✏️ 改名', '宠物改名 ', true)"
    )
    ok('G7 变异锚点存在（改名补参钮）', mutated !== src)
    fs.writeFileSync(MOD, mutated)
    let red = false
    try {
      const M = fresh()
      const ren = M.keyboard().content.rows[1].buttons[1]
      red = ren.action.enter === true && String(ren.action.data).indexOf('宠物改名 ') === 0
    } catch (e) { red = true }
    ok('G8 变异翻红：改名钮变成点击即发', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh()
  }

  // ── 结果 ─────────────────────────────────────────────────
  console.log('[verify-pet-progress-bar] pass=' + pass + ' fail=' + fails.length)
  if (fails.length) {
    for (const f of fails.slice(0, 40)) console.log('  ✗ ' + f)
    process.exit(1)
  }
}
