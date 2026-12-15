#!/usr/bin/env node
/**
 * 键盘按钮「点击即发送」守卫（桌面端）
 * ─────────────────────────────────────────────────────────────
 * 事故（主人 2026-11-17 截图）：点歌卡「🎵 点歌」点下去**不触发**，只把「点歌」两个字
 * 塞进输入框，等用户补歌名；候选页的序号按钮同理。
 *
 * 根因：songCard / petCard 这两处是**手搓官方 keyboard 结构**，按钮没有 `id`
 *   （QQ 官方文档里按钮 id 必填、同一 keyboard 内唯一），action 也缺 permission / enter。
 *   缺 id 的指令按钮（type=2）在客户端会退化成「只把 data 填进输入框」，不再自动发送；
 *   凡经过简写数组（toOfficialButton）或 groupItemCards / replyCatalog 的按钮都自带 id，
 *   所以全项目只有这两张卡中招。
 *
 * 修法（最后一公里统一兜底，不动任何人调好的版式）：keyboard.normalizeOfficial() 在
 *   发送前补齐 id / permission / unsupport_tips / reply / enter；qqClient 三个发送口
 *   （sendRichMessage / sendGroupMessage ×2）再兜一次，连插件的路径也覆盖到。
 *
 * 断言分组：
 *   A 规范化契约：补 id / enter 缺省 true / 显式 false 不动 / type:0 不带 enter /
 *     幂等 / 不污染入参 / 行宽行数不改 / visited_label 等补齐
 *   B 逐钮体检：点歌 4 张卡 + 养成卡 + 群工具 41 个功能项键盘 + 命令库全部带键盘命令
 *     —— 每钮必须有 id、id 唯一、type=2 时 enter===true 且 data 非空、permission 存在
 *   C 真 payload：桩掉 fetch 抓 QQ 发送体，确认**真正发出去的** body.keyboard 里每钮都有 id
 *     （包含有人手搓无 id 键盘的极端情况，发送层也必须补上）
 *   D 变异翻红：把 toOfficial 的规范化调用删掉 → C/B 必须变红
 */
'use strict'

const path = require('path')
const fs = require('fs')
const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'server/src')
const KB_PATH = path.join(SRC, 'keyboard.js')
const SONG_PATH = path.join(SRC, 'songCard.js')
const QQ_PATH = path.join(SRC, 'qqClient.js')

function fresh(p) {
  delete require.cache[require.resolve(p)]
  return require(p)
}

const KB = fresh(KB_PATH)
const SONG = fresh(path.join(SRC, 'songCard.js'))
const PET = fresh(path.join(SRC, 'petCard.js'))
const GIC = fresh(path.join(SRC, 'data/groupItemCards.js'))
const GMC = fresh(path.join(SRC, 'data/groupMenuCategories.js'))
const DEFS = fresh(path.join(SRC, 'data/commandDefs.js'))
const TASKPUSH = fresh(path.join(SRC, 'qqTaskPush.js'))

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; return true }
  fails.push(name + (extra ? ' → ' + extra : ''))
  return false
}

// ── 通用：把任意键盘转官方结构后摊平按钮 ────────────────
function btnsOf(keyboard) {
  const k = KB.toOfficial(keyboard)
  if (!k || !k.content || !Array.isArray(k.content.rows)) return []
  const out = []
  for (const row of k.content.rows) for (const b of (row.buttons || [])) out.push(b)
  return out
}
// 逐钮体检：返回问题清单（空 = 全绿）
// strictEnter=true 时额外校验 enter 语义；命令库里历史按钮有「带空格参数模板但没尾随空格」
// 的写法（如 `/删除花卉 植物名称`），那类只在 lenient 模式下放行。
function auditButtons(keyboard, strictEnter) {
  const strict = strictEnter !== false
  const list = btnsOf(keyboard)
  if (!list.length) return ['键盘为空 / 无法转换']
  const ids = Object.create(null)
  const bad = []
  for (const b of list) {
    const label = (b.render_data && b.render_data.label) || '?'
    const a = b.action || {}
    if (!b.id) bad.push(label + ' 缺 id')
    else if (ids[b.id]) bad.push(b.id + ' id 重复')
    else ids[b.id] = 1
    const type = Number(a.type)
    if (type === 0) continue                      // 跳转按钮：不走指令语义
    if (type !== 2) { bad.push(label + ' type=' + a.type); continue }
    const data = String(a.data == null ? '' : a.data)
    if (!data.trim()) bad.push(label + ' action.data 为空')
    if (!a.permission) bad.push(label + ' 缺 permission')
    if (!strict) continue
    // 约定：data 以空格收尾 = 「填前缀、用户补参数」按钮（如 `绑定 ` / `设置欢迎语 `），
    // 这类**必须** enter:false（点一下只把前缀填进输入框）；其余一律 enter:true（点击即发送）。
    if (/\s$/.test(data)) {
      if (a.enter !== false) bad.push(label + ' 补参按钮应 enter:false')
    } else if (/\s/.test(data)) {
      // 参数模板（`/删除花卉 植物名称`）：填给用户改，enter 两种都合法，不判
    } else if (a.enter !== true) {
      bad.push(label + ' enter≠true（点了只会填输入框）')
    }
  }
  return bad
}

// ── A. 规范化契约 ─────────────────────────────────────────
const rawNoId = {
  content: {
    rows: [
      { buttons: [{ render_data: { label: '点歌' }, action: { type: 2, data: '点歌' } }] },
      { buttons: [{ render_data: { label: '队列' }, action: { type: 2, data: '队列' } }, { render_data: { label: '榜单' }, action: { type: 2, data: '点歌榜' } }] }
    ]
  }
}
const norm = KB.toOfficial(rawNoId)
const n0 = norm.content.rows[0].buttons[0]
const n1 = norm.content.rows[1].buttons[0]
ok('A1 缺 id 的官方按钮被补上唯一 id', !!n0.id && n0.id === 'btn_r0c0', String(n0.id))
ok('A2 缺 enter 默认 true（点击即发送）', n0.action && n0.action.enter === true, JSON.stringify(n0.action))
ok('A3 action.permission 补齐', n0.action && n0.action.permission && n0.action.permission.type === 2, JSON.stringify(n0.action && n0.action.permission))
ok('A4 unsupport_tips 补齐', !!(n0.action && n0.action.unsupport_tips), String(n0.action && n0.action.unsupport_tips))
ok('A5 render_data.visited_label / style 补齐',
  n0.render_data.visited_label === '点歌' && n0.render_data.style === 1, JSON.stringify(n0.render_data))

const rawFill = {
  content: {
    rows: [{ buttons: [{ id: 'f1', render_data: { label: '填歌名' }, action: { type: 2, data: '点歌 ', enter: false } }] }]
  }
}
const f1 = KB.toOfficial(rawFill).content.rows[0].buttons[0]
ok('A6 显式 enter:false 保持 false（补参数按钮不被改坏）', f1.action.enter === false, JSON.stringify(f1.action))
ok('A7 已有的 id 原样保留', f1.id === 'f1', String(f1.id))

const linkKb = { content: { rows: [{ buttons: [{ render_data: { label: '看原文' }, action: { type: 0, data: 'https://example.com/a', reply: true } }] }] } }
const lk = KB.toOfficial(linkKb).content.rows[0].buttons[0]
ok('A8 type:0 链接按钮不带 enter（带了客户端跳转失败）', !('enter' in lk.action), JSON.stringify(lk.action))
ok('A9 行宽 / 行数不被改动（2 钮一行仍是 2 个）', norm.content.rows[1].buttons.length === 2, String(norm.content.rows[1].buttons.length))
ok('A10 幂等：二次规范化结果一致', JSON.stringify(KB.toOfficial(norm)) === JSON.stringify(norm))
ok('A11 不污染入参（原始对象仍无 id）', rawNoId.content.rows[0].buttons[0].id === undefined,
  String(rawNoId.content.rows[0].buttons[0].id))
// A12 故意造一行 4 钮（replyPaging 用 4 列），会触发 keyboard.js 的「超限」告警——
// 那是**预期**的（证明规范化只补字段、不裁剪版式），这里临时静音避免刷屏误导。
const _warn = console.warn
console.warn = function () {}
const fourCol = KB.toOfficial({ content: { rows: [{ buttons: [1, 2, 3, 4].map(i => ({ render_data: { label: 'b' + i }, action: { type: 2, data: 'c' + i } })) }] } })
console.warn = _warn
ok('A12 4 钮一行不被裁掉（replyPaging 用 4 列）', fourCol.content.rows[0].buttons.length === 4, String(fourCol.content.rows[0].buttons.length))

// ── B. 真实卡片逐钮体检 ────────────────────────────────────
const fakeList = []
for (let i = 1; i <= 9; i++) fakeList.push({ title: '歌' + i, singer: '歌手' + i, duration: 200, songId: 's' + i, source: 'netease' })
const CARDS = [
  ['B1 点歌·帮助卡', SONG.helpCard().keyboard],
  ['B2 点歌·候选卡', SONG.searchCard('晴天', fakeList, 1).keyboard],
  ['B3 点歌·队列卡', SONG.queueCard(fakeList.slice(0, 3), 1).keyboard],
  ['B4 点歌·榜单卡', SONG.rankCard([{ name: '小明', count: 3 }]).keyboard],
  ['B5 养成·状态卡', PET.keyboard()],
  ['B5b 养成·种类选择卡', PET.speciesKeyboard()],
  ['B5d 定时推送·导航卡', TASKPUSH.navKeyboard()]
]
for (const [name, kb] of CARDS) {
  const bad = auditButtons(kb)
  ok(name, bad.length === 0, bad.slice(0, 4).join(' / '))
}
const petBtns = btnsOf(PET.keyboard())
const petRename = petBtns.find(b => /改名/.test((b.render_data || {}).label || ''))
ok('B5c 改名是补参钮：data 尾随空格且 enter:false',
  !!petRename && petRename.action.enter === false && /\s$/.test(String(petRename.action.data)),
  JSON.stringify(petRename && { data: petRename.action.data, enter: petRename.action.enter }))
// B6：点歌帮助卡必须有可直接点的真实示例（点了就真搜，不是死按钮）
const helpBtns = btnsOf(SONG.helpCard().keyboard)
const samples = helpBtns.filter(b => /^点歌\s+\S+/.test(String(b.action.data || '')))
ok('B6 帮助卡带「点歌 <歌名>」示例按钮（≥1）', samples.length >= 1 && samples.every(b => b.action.enter === true), String(samples.length))

// B7：群工具 41 个功能项键盘
let itemBad = [], itemCount = 0
for (const cat of GMC.CATEGORIES) {
  for (const it of (cat.items || [])) {
    const kb = GIC.buildKeyboard(it.data)
    if (!kb) continue
    itemCount += 1
    const bad = auditButtons(kb)
    if (bad.length) itemBad.push(it.data + '：' + bad.slice(0, 2).join('/'))
  }
}
ok('B7 群工具功能项键盘逐钮合规', itemCount >= 41 && itemBad.length === 0, '共 ' + itemCount + ' 项；' + itemBad.slice(0, 3).join(' | '))

// B8：默认命令库里所有带键盘的命令
const defs = DEFS.COMMAND_DEFS || DEFS.DEFS || []
let defBad = [], defCount = 0
for (const d of defs) {
  if (!d || !d.k) continue
  defCount += 1
  const bad = auditButtons(d.k)
  if (bad.length) defBad.push(String(d.n) + '：' + bad.slice(0, 2).join('/'))
}
ok('B8 命令库带键盘命令逐钮合规', defCount > 0 && defBad.length === 0, '共 ' + defCount + ' 条；' + defBad.slice(0, 3).join(' | '))

// B9：主人 2026-11-17 二次纠偏——点「🎵 点歌」不要自动发「点歌」两个字，
// 只把 `点歌 ` 前缀填进输入框。规范化（normalizeOfficial）必须保留这个 enter:false。
const hBtns = btnsOf(SONG.helpCard().keyboard)
const fillBtns = hBtns.filter(b => /点歌/.test(b.render_data.label) && /^点歌\s*$/.test(String(b.action.data)))
ok('B9 帮助卡「🎵 点歌」= data「点歌 」+ enter:false（只填框不发送）',
  fillBtns.length === 1 && fillBtns[0].action.data === '点歌 ' && fillBtns[0].action.enter === false && !!fillBtns[0].id,
  JSON.stringify(fillBtns.map(b => ({ id: b.id, d: b.action.data, e: b.action.enter }))))
ok('B10 点歌各卡无裸 data「点歌」',
  [SONG.helpCard(), SONG.searchCard('x', fakeList, 1), SONG.queueCard([], 1), SONG.rankCard([])].every(card =>
    btnsOf(card.keyboard).every(b => String(b.action.data) !== '点歌')))

// ── C. 真 payload（桩 fetch 抓发送体）──────────────────────
function jsonResp(obj) {
  return Promise.resolve({
    status: 200,
    ok: true,
    json: () => Promise.resolve(obj),
    text: () => Promise.resolve(JSON.stringify(obj))
  })
}
function payloadAudit(bodies) {
  const bad = []
  if (!bodies.length) return ['没有抓到发送体']
  for (const b of bodies) {
    const kb = b && b.keyboard
    if (!kb || !kb.content || !Array.isArray(kb.content.rows)) { bad.push('payload 无 keyboard'); continue }
    for (const row of kb.content.rows) {
      for (const btn of (row.buttons || [])) {
        if (!btn.id) bad.push('payload 按钮缺 id')
        if (btn.action && Number(btn.action.type) === 2) {
          const data = String(btn.action.data == null ? '' : btn.action.data)
          // 尾随空格 = 填框按钮，必须 enter:false；其余点击即发，必须 enter:true
          if (/\s$/.test(data)) { if (btn.action.enter !== false) bad.push(btn.id + ' payload 填框钮 enter≠false') }
          else if (btn.action.enter !== true) bad.push(btn.id + ' payload enter≠true')
        }
      }
    }
  }
  return bad
}

;(async () => {
  const QQ = fresh(QQ_PATH)
  const bodies = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async function (url, init) {
    const u = String(url)
    if (/getAppAccessToken/.test(u)) return jsonResp({ access_token: 'tk_guard', expires_in: 7200 })
    if (/\/messages/.test(u)) {
      try { bodies.push(JSON.parse(init && init.body ? init.body : '{}')) } catch (e) { bodies.push({}) }
      return jsonResp({ id: 'm_guard', message_id: 'm_guard', timestamp: '1' })
    }
    return jsonResp({})
  }
  try {
    await QQ.withBotCredential({ appId: 'guard_app', secret: 'guard_secret', botAppId: 'guard_app' }, async () => {
      // ① 正常链路：点歌帮助卡（已带 id）
      await QQ.sendRichMessage({ target: 'group_guard', isC2C: false, msgType: 'markdown', content: '🎵 点歌', keyboard: SONG.helpCard().keyboard })
      // ② 极端链路：有人手搓了无 id 键盘，发送层也必须补
      await QQ.sendRichMessage({ target: 'group_guard', isC2C: false, msgType: 'markdown', content: 'raw', keyboard: rawNoId })
      // ③ sendGroupMessage 的 markdown 分支
      await QQ.sendGroupMessage('group_guard', { markdown: '# raw', keyboard: rawNoId })
    })
  } catch (e) {
    ok('C0 发送链路可跑通（桩 fetch）', false, e && e.message)
  } finally {
    globalThis.fetch = origFetch
  }
  ok('C1 抓到 3 次发送体', bodies.length === 3, String(bodies.length))
  const cBad = payloadAudit(bodies)
  ok('C2 真 payload：id 齐全、补参钮 enter:false、其余 enter:true', cBad.length === 0, cBad.slice(0, 4).join(' / '))
  const sample = bodies[0] && bodies[0].keyboard && bodies[0].keyboard.content.rows[0].buttons[0]
  ok('C3 点歌帮助卡首钮落到 payload 里是「点歌 」填框钮',
    !!(sample && sample.id && sample.action && sample.action.data === '点歌 ' && sample.action.enter === false),
    JSON.stringify(sample && { id: sample.id, data: sample.action && sample.action.data, enter: sample.action && sample.action.enter }))

  // ── D. 变异翻红：删掉 toOfficial 的规范化调用 → 必须变红 ──
  const kbSrc = fs.readFileSync(KB_PATH, 'utf8')
  const anchor = "if (keyboard.content && Array.isArray(keyboard.content.rows)) return normalizeOfficial(keyboard)"
  ok('D1 变异锚点存在（toOfficial 规范化调用）', kbSrc.indexOf(anchor) >= 0)
  try {
    fs.writeFileSync(KB_PATH, kbSrc.replace(anchor, 'if (keyboard.content && Array.isArray(keyboard.content.rows)) return keyboard'))
    let red = false
    try {
      const M = fresh(KB_PATH)
      const out = M.toOfficial(rawNoId)
      const btn = out && out.content && out.content.rows[0].buttons[0]
      red = !(btn && btn.id && btn.action && btn.action.enter === true)
    } catch (e) { red = true }
    ok('D2 变异翻红：去掉规范化后按钮又缺 id', red)
  } finally {
    fs.writeFileSync(KB_PATH, kbSrc)
    fresh(KB_PATH)
  }

  // D3/D4：把填框按钮的 enter:false 改成 true → B9 必须翻红
  // （防止后来有人「顺手统一」把所有按钮都改成自动发送，又把「点歌 」两个字发出去）
  const songSrc = fs.readFileSync(SONG_PATH, 'utf8')
  const fillAnchor = 'b.action.enter = false'
  ok('D3 变异锚点存在（fillBtn 只填框）', songSrc.indexOf(fillAnchor) >= 0)
  try {
    fs.writeFileSync(SONG_PATH, songSrc.replace(fillAnchor, 'b.action.enter = true'))
    let red = false
    try {
      const M = fresh(SONG_PATH)
      const first = KB.toOfficial(M.helpCard().keyboard).content.rows[0].buttons[0]
      red = !(first && first.action && first.action.enter === false)
    } catch (e) { red = true }
    ok('D4 变异翻红：点歌按钮变成自动发送', red)
  } finally {
    fs.writeFileSync(SONG_PATH, songSrc)
    fresh(SONG_PATH)
  }

  console.log('[verify-keyboard-auto-send] pass=' + pass + ' fail=' + fails.length)
  if (fails.length) {
    for (const f of fails.slice(0, 40)) console.log('  ✗ ' + f)
    process.exit(1)
  }
})()
