/**
 * 机器人养成（宠物）状态卡 —— 带进度条的真数据卡
 *
 * 背景（主人 2026-11-17 截图）：点「互动娱乐 → 🤖 养成」回的是命令库里的静态说明，
 * 没有等级 / 饱食 / 心情，也没有进度条；而云端老版本的状态卡只有 ██░░ 这种纯字符条，
 * 在黑底气泡里像被涂黑的一块，看不出「进度」。
 *
 * 本模块职责：
 *   1. 解析「宠物 / 宠物状态 / 投喂 / 安抚 / 玩耍 / 宠物种类 [动物] / 宠物改名 <名字>」精确口令（整串匹配，绝不误伤）；
 *   2. 数值真读写 group_tool_states（与 grouptool 的 pet 处理器同一文档，绝不另开一套假账）；
 *   3. 渲染成带彩色进度条的状态卡：成长 / 饱食 / 心情 三条条 + 百分比 + 等级经验；
 *   4. 产出 投喂 / 安抚 / 玩耍 / 换宠物 / 改名 / 返回 按钮；换种类走独立的 9 宫格选择卡。
 *
 * 铁律：读不到 / 写失败 ⇒ 返回 null 让网关原链路接管，绝不编造数值。
 */

const STATE_COLL = 'group_tool_states'
const hub = require('./pointsHub')   // 统一积分钱包：换种类 / 改名扣费（2026-11-19）
const PET_NAME_DEFAULT = '小芽'
const BAR_WIDTH = 10
const NAME_MAX = 12

/**
 * 宠物种类（主人 2026-11-17 需求：别再只有"机器人养成"，要能挑动物）。
 * id 落进同一份 group_tool_states.species；缺省 dog —— 老状态没这个字段也自动变成小狗。
 * emoji 直接进卡片标题，选完立刻看得见；口令只认同名/常见别名，绝不模糊吃自然语言。
 */
const SPECIES = [
  { id: 'dog', name: '小狗', emoji: '🐶', aliases: ['狗', '狗狗', '小狗', 'dog'] },
  { id: 'cat', name: '小猫', emoji: '🐱', aliases: ['猫', '猫咪', '小猫', 'cat'] },
  { id: 'rabbit', name: '兔子', emoji: '🐰', aliases: ['兔', '兔子', '小白兔', 'rabbit'] },
  { id: 'panda', name: '熊猫', emoji: '🐼', aliases: ['熊猫', 'panda'] },
  { id: 'fox', name: '狐狸', emoji: '🦊', aliases: ['狐狸', '小狐狸', 'fox'] },
  { id: 'hamster', name: '仓鼠', emoji: '🐹', aliases: ['仓鼠', 'hamster'] },
  { id: 'penguin', name: '企鹅', emoji: '🐧', aliases: ['企鹅', 'penguin'] },
  { id: 'dragon', name: '小龙', emoji: '🐉', aliases: ['龙', '小龙', 'dragon'] },
  { id: 'unicorn', name: '独角兽', emoji: '🦄', aliases: ['独角兽', 'unicorn'] }
]
const SPECIES_DEFAULT = SPECIES[0]
// 严格查找：认不出来返回 null（口令层据此让位，绝不把自然语言当成"未知宠物"）
function findSpecies(value) {
  const key = String(value == null ? '' : value).trim().toLowerCase()
  if (!key) return null
  for (const s of SPECIES) {
    if (s.id === key || s.name === key || s.emoji === key || s.aliases.some(a => String(a).toLowerCase() === key)) return s
  }
  return null
}
// 渲染兜底：库里没存 / 存了旧值 → 按小狗显示
function speciesOf(value) {
  return findSpecies(value) || SPECIES_DEFAULT
}

// 与云端 petLevel 同口径：level = floor(sqrt(exp/50)) + 1
function levelOf(exp) {
  const e = Math.max(0, Number(exp) || 0)
  return Math.floor(Math.sqrt(e / 50)) + 1
}
// 该等级起始经验 / 升级所需经验（levelOf 的逆运算）
function expBaseOf(level) {
  const n = Math.max(1, Number(level) || 1) - 1
  return 50 * n * n
}
function expNextOf(level) {
  const n = Math.max(1, Number(level) || 1)
  return 50 * n * n
}

function num(v, d) {
  // 注意：Number(null) === 0 / Number('') === 0，直接把 null 当 0 会把「没有记录」
  // 误判成「数值为 0」——投喂增量就会算成 +60 这种假数据。空值一律回落到默认值。
  if (v === null || v === undefined || v === '') return d === undefined ? 0 : d
  const n = Number(v)
  return isFinite(n) ? n : (d === undefined ? 0 : d)
}
function clamp(v, lo, hi) {
  const n = num(v, lo)
  return Math.min(Math.max(n, lo), hi)
}

/**
 * 进度条：10 格彩色方块。
 * mode='auto'（默认）按水位变色：高（≥70%）绿、中（≥40%）黄、低红 —— 用于饱食 / 心情；
 * mode='progress' 恒定绿色 —— 用于「成长」，经验条不该因为刚开始就被判红。
 * 空槽一律 ⬜。不用 █/░ —— QQ 气泡里那是两块纯黑/点阵，看不出进度。
 */
function bar(v, max, mode) {
  const hi = Number(max) > 0 ? Number(max) : 100
  const ratio = clamp(Number(v) / hi, 0, 1)
  const filled = Math.round(ratio * BAR_WIDTH)
  const on = mode === 'progress'
    ? '🟩'
    : (ratio >= 0.7 ? '🟩' : (ratio >= 0.4 ? '🟨' : '🟥'))
  return on.repeat(filled) + '⬜'.repeat(Math.max(0, BAR_WIDTH - filled))
}

function pct(v, max) {
  const hi = Number(max) > 0 ? Number(max) : 100
  return Math.round(clamp(Number(v) / hi, 0, 1) * 100)
}

function stateIdOf(botAppId, groupId, toolId, userId) {
  return 'gts_' + String(botAppId || '') + '_' + String(groupId || '') + '_' + toolId + '_' + String(userId || '')
}

function intentOf(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return null
  const t = raw.replace(/^\//, '').replace(/\s+/g, ' ').trim()

  // 改名必须在「宠物 状态」之后判定，先吃掉状态类
  if (/^(宠物|我的宠物)$/.test(t)) return { kind: 'status' }
  if (/^(宠物状态|宠物\s+状态|养成状态|机器人养成|养成)$/.test(t)) return { kind: 'status' }
  if (/^(投喂|喂食|喂它)$/.test(t)) return { kind: 'action', cmd: '投喂', label: '投喂' }
  if (/^(安抚|摸摸头|摸摸)$/.test(t)) return { kind: 'action', cmd: '摸摸头', label: '安抚' }
  if (/^(玩耍|逗它|陪玩)$/.test(t)) return { kind: 'action', cmd: '玩耍', label: '玩耍' }

  // 种类选择：裸词开选择卡；带参数才是真换种类。整串匹配，"宠物 小绿"仍是改名。
  if (/^(宠物种类|宠物类型|换宠物|选宠物|挑选宠物|宠物更换)$/.test(t)) return { kind: 'speciesMenu' }
  const sp = t.match(/^(?:宠物种类|宠物类型|换宠物|选宠物|挑选宠物|宠物换成|换成)\s+(\S{1,10})$/)
  if (sp) {
    const known = findSpecies(sp[1])
    // 只在真认得这个动物时接管，否则让原链路处理，绝不造一个"未知动物"
    if (known) return { kind: 'species', species: known }
  }
  const renEx = t.match(/^(?:宠物改名|改宠物名|改名)\s+(\S{1,20})$/)
  if (renEx) return { kind: 'rename', name: renEx[1] }

  const ren = t.match(/^(?:宠物|养成|机器人养成)\s+(?:改名\s+)?(\S{1,20})$/)
  if (ren) return { kind: 'rename', name: ren[1] }
  return null
}

// id 必填：缺 id 的指令按钮在 QQ 客户端只把文本填进输入框、不发送（2026-11-17 事故）
function btnOf(prefix) {
  let seq = 0
  const btn = (label, data, enter) => {
    seq += 1
    const b = {
      id: prefix + seq,
      render_data: { label: label, visited_label: label, style: 1 },
      action: { type: 2, permission: { type: 2 }, unsupport_tips: '请更新QQ版本以使用此功能', data: data, enter: enter === undefined ? true : enter, reply: false }
    }
    return b
  }
  return btn
}

// 改名按钮：data 尾随空格 ⇒ 只把「宠物改名 」填进输入框，等用户补名字（项目约定）
function renameBtn() {
  const btn = btnOf('pr_')
  return btn('✏️ 改名', '宠物改名 ', false)
}

function keyboard() {
  const btn = btnOf('pt_')
  return {
    content: {
      rows: [
        { buttons: [btn('🍖 投喂', '投喂'), btn('🤗 安抚', '安抚'), btn('🎾 玩耍', '玩耍')] },
        { buttons: [btn('🐾 换宠物', '宠物种类'), renameBtn()] },
        { buttons: [btn('⬅️ 返回互动娱乐', '菜单 互动娱乐'), btn('🏠 主菜单', '菜单')] }
      ]
    }
  }
}

/** 选择宠物种类的卡：9 种动物 3×3 + 一行返回；QQ 键盘硬上限 5 行 × 3 钮 */
function speciesKeyboard() {
  const btn = btnOf('ps_')
  const rows = []
  for (let i = 0; i < SPECIES.length; i += 3) {
    rows.push({ buttons: SPECIES.slice(i, i + 3).map(s => btn(s.emoji + ' ' + s.name, '宠物种类 ' + s.name)) })
  }
  rows.push({ buttons: [btn('⬅️ 返回宠物', '宠物'), btn('🏠 主菜单', '菜单')] })
  return { content: { rows: rows } }
}

function speciesCard() {
  return {
    content: [
      '🐾 **挑选宠物**',
      '',
      '点一个动物就能换，成长 / 饱食 / 心情都照旧保留。',
      '想改名？按状态卡里的「✏️ 改名」，或直接发「宠物改名 名字」。'
    ].join('\n'),
    keyboard: speciesKeyboard()
  }
}

/**
 * 渲染状态卡。st = 状态文档（可空），extra = { msg }
 */
function render(st, extra) {
  const s = st || {}
  const hungerMax = 100
  const hunger = clamp(num(s.hunger, 50), 0, hungerMax)
  const mood = clamp(num(s.mood, 50), 0, 100)
  const feed = num(s.feed, 0), pat = num(s.pat, 0), play = num(s.play, 0)
  const act = Math.max(num(s.actCount, 0), feed + pat + play)
  // 与云端同口径的成长值：投喂/安抚 +5，玩耍 +8
  const exp = Math.max(num(s.exp, 0), feed * 5 + pat * 5 + play * 8)
  const lv = levelOf(exp)
  const base = expBaseOf(lv)
  const next = expNextOf(lv)
  const inLv = Math.max(0, exp - base)
  const need = Math.max(1, next - base)

  const sp = speciesOf(s.species)
  const lines = [
    sp.emoji + ' **宠物养成** · ' + String(s.name || PET_NAME_DEFAULT),
    '',
    '🐾 种类：' + sp.name + '（点「换宠物」可挑别的动物）',
    '⭐ 等级：Lv.' + lv + '（经验 ' + exp + '）',
    '📈 成长：' + bar(inLv, need, 'progress') + ' ' + inLv + '/' + need + '（' + pct(inLv, need) + '%）',
    '🍚 饱食：' + bar(hunger, hungerMax) + ' ' + hunger + '/' + hungerMax + '（' + pct(hunger, hungerMax) + '%）',
    '😊 心情：' + bar(mood, 100) + ' ' + mood + '/100（' + pct(mood, 100) + '%）',
    '🎯 互动次数：' + act
  ]
  const msg = String((extra && extra.msg) || '').trim()
  if (msg) lines.push('', msg)
  lines.push('', '💡 投喂 / 安抚 / 玩耍 互动；「宠物改名 名字」改名；「宠物种类 动物」换种类')

  return { content: lines.join('\n'), keyboard: keyboard() }
}

/**
 * 主入口。命中返回 { content, keyboard, source, data }，否则 null。
 * ctx: { ownerUserId, botAppId, groupId, openid, nick }
 */
async function resolve(db, text, ctx) {
  const it = intentOf(text)
  if (!it) return null
  if (!db || typeof db.collection !== 'function') return null

  const c = ctx || {}
  const owner = String(c.ownerUserId || '')
  const botAppId = String(c.botAppId || '')
  const groupId = String(c.groupId || '')
  const openid = String(c.openid || '')
  if (!botAppId) return null   // 没有 bot 归属就不写任何东西

  const coll = (n) => db.collection(n)
  const id = stateIdOf(botAppId, groupId, 'pet', 'group')
  const key = { _id: id }

  // 统一积分扣费（2026-11-19）：换种类 / 改名要花积分，不足如实拒绝绝不赊账。
  // 投喂/安抚/玩耍的扣费在 grouptool 的 pet 处理器里（两条入口同一处扣，不重复）。
  async function charge(costKey, reason) {
    const cost = await hub.getCost(coll, botAppId, costKey)
    if (!(cost > 0) || !openid || openid === 'anon') return { ok: true, cost: 0, note: '' }
    const r = await hub.spend(coll, botAppId, openid, String(c.nick || ''), cost, reason,
      { src: 'pet', groupId: groupId })
    if (!r.ok) {
      return { ok: false, reply: {
        content: '⚠️ ' + r.message + '\n\n💡 发「签到」赚积分：每日签到 / 群签到 / 官方广告奖励都行',
        keyboard: keyboard(), source: 'pet_card' } }
    }
    return { ok: true, cost: cost, note: '\n本次消耗 ' + cost + ' 积分（余额 ' + r.balance + '）' }
  }

  let st = null
  try { st = await coll(STATE_COLL).findOne(key) } catch (e) { st = null }

  // 挑种类：只读卡片，不写库（真换种类走下面的 species 分支）
  if (it.kind === 'speciesMenu') return Object.assign(speciesCard(), { source: 'pet_card' })

  // 换种类：只动 species，等级 / 饱食 / 心情 / 流水一概不碰
  if (it.kind === 'species') {
    const ch = await charge('pet_species', '宠物换种类')
    if (!ch.ok) return ch.reply
    const body = {
      ownerUserId: owner, botAppId: botAppId, groupId: groupId,
      toolId: 'pet', userId: 'group', species: it.species.id, updatedAt: new Date()
    }
    try {
      if (st && st._id) await coll(STATE_COLL).updateOne(key, { $set: body })
      else await coll(STATE_COLL).insertOne(Object.assign({ _id: id }, body))
    } catch (e) { return null }
    return Object.assign(
      render(Object.assign({}, st || {}, { species: it.species.id }),
        { msg: '🐾 已换成' + it.species.name + it.species.emoji + '，之前的成长都还在' + ch.note }),
      { source: 'pet_card' }
    )
  }

  // 改名：只动 name，数值不碰
  if (it.kind === 'rename') {
    const name = String(it.name || '').trim()
    if (!name) return null
    if (name.length > NAME_MAX) {
      return { content: '❌ 名字最多 ' + NAME_MAX + ' 个字，换一个短点的吧', keyboard: keyboard(), source: 'pet_card' }
    }
    const ch = await charge('pet_rename', '宠物改名')
    if (!ch.ok) return ch.reply
    try {
      const body = {
        ownerUserId: owner, botAppId: botAppId, groupId: groupId,
        toolId: 'pet', userId: 'group', name: name, updatedAt: new Date()
      }
      if (st && st._id) await coll(STATE_COLL).updateOne(key, { $set: body })
      else await coll(STATE_COLL).insertOne(Object.assign({ _id: id }, body))
    } catch (e) {
      return null
    }
    return Object.assign(
      render(Object.assign({}, st || {}, { name: name }), { msg: '✏️ 改名成功，以后叫「' + name + '」' + ch.note }),
      { source: 'pet_card' }
    )
  }

  // 状态：只读，不写库、不刷流水
  if (it.kind === 'status') {
    return Object.assign(render(st || {}, {}), { source: 'pet_card' })
  }

  // 动作：走 grouptool 现有处理器（数值 + 流水真落库），渲染由本模块负责
  const before = { hunger: num(st && st.hunger, 50), mood: num(st && st.mood, 50) }
  let res = null
  try {
    const actions = require('./actions')
    res = await actions.dispatch('grouptool/dispatch', {
      user: { uid: owner, ownerUserId: owner, botAppId: botAppId },
      payload: {
        cmd: it.cmd, text: String(text || ''), toolId: 'pet',
        groupId: groupId, openid: openid, nick: String(c.nick || '')
      },
      coll: coll
    })
  } catch (e) { return null }
  if (!res || !res.ok || !res.data || res.data.handled === false) return null

  let after = null
  try { after = await coll(STATE_COLL).findOne(key) } catch (e) { after = null }
  if (!after) return null

  const dHunger = num(after.hunger, 50) - before.hunger
  const dMood = num(after.mood, 50) - before.mood
  const parts = []
  if (dHunger) parts.push('饱食 ' + (dHunger > 0 ? '+' : '') + dHunger)
  if (dMood) parts.push('心情 ' + (dMood > 0 ? '+' : '') + dMood)
  const msg = '✅ ' + it.label + '成功' + (parts.length ? '：' + parts.join('，') : '')

  return Object.assign(render(after, { msg: msg }), { source: 'pet_card' })
}

module.exports = {
  BAR_WIDTH, PET_NAME_DEFAULT, SPECIES, SPECIES_DEFAULT,
  levelOf, expBaseOf, expNextOf, bar, pct,
  findSpecies, speciesOf,
  intentOf, keyboard, speciesKeyboard, speciesCard, render, resolve
}
