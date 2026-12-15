/**
 * 桌面自托管后端 ·「种植 → 选择地块 → 选择花卉 → 本机播种」交互
 * ─────────────────────────────────────────────────────────────
 * 对齐：cloudfunctions/qq-bot-webhook/index.js:4099-4154 _ggSeedSelect 的
 *   文案 / 每页 9 个 / 3 列×3 行 / 翻页行 / 按钮 data 契约；
 *   以及同文件 4684-4737 的 _ggPlantGuide / _ggLandSelect('plant') /
 *   _buildLandKeyboard：种地入口必须先出「选择地块」卡片。
 *
 * 事故背景（2026-11-06）：
 *   桌面端命令库 COMMAND_DEFS 里只有按钮 data 指向「菜单 种植」，**没有这条命令定义**。
 *   replyCatalog.matchCommand('菜单 种植') 全串不命中 → 退化首词命中「菜单」
 *   ⇒ 回一级菜单；或落到 AI / 兜底，用户看到的就是「点种植没反应 / 出错」。
 *
 * 2026-11-07 改造（关联小程序停运）：
 *   旧版「只选花、真实播种请去小程序」是**对停运小程序的硬依赖**：
 *   点选后永远只回一句说明，用户手里的花园一株也种不下去。
 *   现在由 server/src/localRuntime.js 在本机维护种子目录、水滴、等级、背包与 6 地块，
 *   点选花卉即真正完成播种（校验等级 / 水滴 → 扣费 → 写地块 → 回显真实结果）。
 *   🚨 失败如实说原因（等级不够 / 水滴不足 / 地块占用 / 目录里没这朵花），
 *      绝不回「✅ 种植成功」这种 MOCK 假绿，也不写「自动购买」这种做不到的承诺。
 *
 * 2026-11-07 再修（用户截图：输入「种植」应该先选地块）：
 *   旧版 parse 把「菜单 种植 / 种植 / 种」直接解析成 {kind:'select', land:1}，
 *   等于偷偷替用户选了第 1 块地，跳过云端 _ggPlantGuide 的选地块步骤。
 *   现在入口统一返回 kind:'land' → buildLandSelection() 出 6 块地卡片；
 *   点地块才进选花卉，点花卉才真播种，三步顺序与云端一致。
 */

const { loadSeeds } = require('./data/seedCatalog')
const local = require('./localRuntime')

const PER_PAGE = 9          // 每页 9 个（3 列 × 3 行），与小程序 webhook 一致
const MAX_COLS = 3
const MAX_ROWS = 5          // QQ 内联键盘硬限制：≤5 行、每行 ≤5 按钮
const MAX_LAND = 6

function clean(text) {
  return String(text == null ? '' : text)
    .replace(/<@!?\d+>/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/^\/+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 解析入口命令 → {kind, land, page, name}；不认识返回 null（交回原回复链） */
function parse(text) {
  const raw = clean(text)
  if (!raw) return null
  const parts = raw.split(/\s+/).filter(Boolean)
  const head = parts[0]
  const rest = parts.slice(1)

  // ① 「菜单 种植」/「菜单 种」/「菜单 plant」——云端 _handleGardenGame 走 _ggPlantGuide
  if ((head === '菜单' || head === 'menu') && rest.length === 1) {
    const m = rest[0].toLowerCase()
    if (m === '种植' || m === '种' || m === 'plant') return { kind: 'land' }
  }
  // ② 「选地 种植」（旧按钮 data）——云端 _ggLandSelect('plant')
  if ((head === '选地' || head === 'select') && rest.length === 1) {
    const m = rest[0].toLowerCase()
    if (m === '种植' || m === 'plant') return { kind: 'land' }
  }
  // ③ 「种植」/「种」/「plant」无参数——云端「无参数 → 选地引导」
  if (rest.length === 0) {
    const h = head.toLowerCase()
    if (h === '种植' || h === 'plant' || h === '播种' || h === '种花' || h === '种') {
      return { kind: 'land' }
    }
  }
  // ④ 「选花 <地块> [页码]」（Python 版按钮 data 也是这个）；
  //    无参数的「选花 / select_flower」同属入口，一样先选地块，不偷偷定第 1 块地。
  if (head === '选花' || head === 'select_flower') {
    if (!rest.length) return { kind: 'land' }
    return { kind: 'select', land: clampLand(parts[1]), page: clampPage(parts[2]) }
  }
  // ⑤ 「种子页 <地块> <页码>」（对齐云函数 webhook 翻页按钮 data）
  if (head === '种子页' || head === 'seed_page' || head === 'seedpage') {
    return { kind: 'select', land: clampLand(parts[1]), page: clampPage(parts[2]) }
  }
  // ⑥ 「选花种 <地块> <花名>」：点选花卉后的真实播种
  if (head === '选花种') {
    const name = rest.slice(1).join(' ').trim()
    if (!name) return null
    return { kind: 'picked', land: clampLand(parts[1]), name }
  }
  // ⑦ 云端选地按钮 data 是「种 <地块号>」：兼容它，进该地块的选花页。
  //    只认单个 1-6 数字，绝不抢「种 玫瑰 3」这类带花名的老写法（交回原链路）。
  if ((head === '种' || head === '种植' || head === 'plant') && rest.length === 1 && /^[1-6]$/.test(rest[0])) {
    return { kind: 'select', land: clampLand(rest[0]), page: 1 }
  }
  return null
}

function clampLand(v) {
  const n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) && n >= 1 && n <= MAX_LAND ? n : 1
}
function clampPage(v) {
  const n = parseInt(String(v || ''), 10)
  return Number.isFinite(n) && n >= 1 ? n : 1
}

function priceText(s) {
  if (s.price == null) return '价格以商城为准'
  return (s.currency === 'gold' ? '🪙' : '💧') + s.price
}
function levelText(s) {
  return s.levelRequired == null ? '等级以商城为准' : '需Lv.' + s.levelRequired
}

// 官方内联键盘按钮（keyboard.toOfficial 对 {content.rows} 原样透传）
function btn(id, label, data, style) {
  return {
    id,
    render_data: { label: String(label), visited_label: String(label), style: style === 0 ? 0 : 1 },
    action: {
      type: 2,
      permission: { type: 2 },
      unsupport_tips: '请更新QQ版本以使用此功能',
      data: String(data),
      enter: true
    }
  }
}

// 选地块引导：与云端 qq-bot-webhook/index.js:4711-4737 的
// titles.plant / tips.plant / _ggLandSelectAsync 的 body 逐字一致。
// 带 keyboard 的回复在 qqGateway 里走 sendRichMessage(msgType:'markdown')，
// 所以标题用 `## ` 渲染成截图里的加粗标题，而不是裸文本。
const LAND_TITLE = '🌱 种植 — 选择地块'
const LAND_TIP = '操作步骤：选择地块 → 选择花卉 → 自动种植\n' +
  '不同种子消耗不同货币（💧水滴 / 🪙金币）\n' +
  '种植后需等待生长周期，及时浇水和施肥可加速成长'
const LAND_PROMPT = '👇 请选择要操作的地块'

/**
 * 生成「选择地块」消息（内容 + 键盘）。
 * 云端 _buildLandKeyboard('plant') 的 freeOnly=true ⇒ 6 块地全部列出、
 * 3 列×2 行、label 不加状态 emoji、最后一行「⬅️ 返回花园」。
 * 按钮 data 用桌面端既有契约「选花 <地块> 1」，闭环到选花卉页。
 */
function buildLandSelection() {
  const rows = []
  let cur = []
  for (let i = 1; i <= MAX_LAND; i++) {
    cur.push(btn('gp_land_' + i, '第' + i + '块地', '选花 ' + i + ' 1'))
    if (cur.length === MAX_COLS) { rows.push({ buttons: cur }); cur = [] }
  }
  if (cur.length) rows.push({ buttons: cur })
  rows.push({ buttons: [btn('gp_land_back', '⬅️ 返回花园', '花园游戏')] })
  return {
    content: ['## ' + LAND_TITLE, '', LAND_TIP, '', LAND_PROMPT].join('\n'),
    keyboard: { content: { rows: rows.slice(0, MAX_ROWS) } }
  }
}

/** 生成「选择花卉」消息（内容 + 键盘） */
function buildSelection(seeds, land, page, source) {
  const total = seeds.length
  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE))
  const p = Math.min(Math.max(1, page), totalPages)
  const pageSeeds = seeds.slice((p - 1) * PER_PAGE, p * PER_PAGE)

  const lines = [
    '🌱 为第' + land + '块地挑选种子',
    '',
    '💡 点下方花卉即可在本机完成播种；价格 / 等级取自本机种子目录',
    ''
  ]
  if (totalPages > 1) lines.push('（第 ' + p + '/' + totalPages + ' 页，共 ' + total + ' 种）')
  else lines.push('（共 ' + total + ' 种）')
  lines.push('---')
  if (!pageSeeds.length) lines.push('⚠️ 暂无可选花卉，请检查本机种子目录')
  for (const s of pageSeeds) {
    lines.push((s.icon || '🌱') + ' ' + s.name + ' — ' + priceText(s) + ' | ' + levelText(s) + ' | 🛒')
  }
  lines.push('', '🛒 需到种子商城购买　🎒 背包库存由本机维护')
  if (source === 'crops' || source === 'crops_file') {
    lines.push('ℹ️ 当前显示本地导入的 crops 真值目录')
  } else {
    lines.push('ℹ️ 种子目录由本机生成并维护，不再依赖小程序')
  }

  const rows = []
  let cur = []
  for (let i = 0; i < pageSeeds.length; i++) {
    const s = pageSeeds[i]
    // 按钮 data 只用中文花名：本机目录没有 doc(seedId) 约束，不伪造英文 slug
    cur.push(btn('gp_seed_' + (p - 1) * PER_PAGE + i, s.name, '选花种 ' + land + ' ' + s.name))
    if (cur.length === MAX_COLS) { rows.push({ buttons: cur }); cur = [] }
  }
  if (cur.length) rows.push({ buttons: cur })

  // 翻页行（≤5 按钮）
  const nav = []
  if (p > 1) nav.push(btn('gp_prev', '⬅️ 上一页', '种子页 ' + land + ' ' + (p - 1), 0))
  if (p < totalPages) nav.push(btn('gp_next', '下一页 ➡️', '种子页 ' + land + ' ' + (p + 1), 0))
  nav.push(btn('gp_land', '🌱 换地块', '菜单 种植', 0))
  nav.push(btn('gp_back', '⬅️ 返回花园', '花园游戏', 0))
  rows.push({ buttons: nav.slice(0, 5) })

  return {
    content: lines.join('\n'),
    keyboard: { content: { rows: rows.slice(0, MAX_ROWS) } }
  }
}

/**
 * 点选花卉后的真实播种回显。
 * 成功 / 失败都由 localRuntime.opPlant 给出真值，这里只负责套上原样的两枚按钮。
 */
function buildPicked(land, name, result) {
  const ok = !!(result && result.ok)
  const lines = [ok ? result.text : ('⚠️ 未能播种：' + (result ? result.text : '本机花园状态不可用'))]
  if (!ok) lines.push('', '可发送「种子商城」查看目录，或「签到 / 兑换」补充水滴。')
  return {
    content: lines.join('\n'),
    keyboard: {
      content: {
        rows: [{ buttons: [
          btn('gp_back_list', '⬅️ 返回花卉列表', '选花 ' + land + ' 1', 0),
          btn('gp_shop', '🛒 种子商城', '种子商城', 0)
        ] }]
      }
    }
  }
}

/**
 * 主入口：命中返回 {content, keyboard, source}，未命中返回 null。
 * 调用方必须把它放在静态 command_defs 之前，否则「菜单 种植」会被首词退化成主菜单。
 * @param {object} db   本地库
 * @param {string} text 清洗后的消息
 * @param {object} ctx  {botAppId, openid, groupOpenid, nick} —— 本机状态按它隔离
 */
async function resolve(db, text, ctx) {
  const q = parse(text)
  if (!q) return null
  // ① 入口先出选地块卡片：不读种子目录，DB 挂了也不影响这一步
  if (q.kind === 'land') {
    return Object.assign(buildLandSelection(), { source: 'garden_plant:land_select' })
  }
  const loaded = await loadSeeds(db)
  // 统一内容维护：/content 保存的「种子目录」优先于本机内置目录。
  // 只换目录数据，source 口径保持不变，未配置时行为与改造前逐字一致。
  const ov = ctx && ctx.content
  const seeds = (ov && Array.isArray(ov.seeds) && ov.seeds.length) ? ov.seeds : loaded.seeds
  const out = q.kind === 'picked'
    ? buildPicked(q.land, q.name, await local.opPlant(db, ctx || {}, q.land, q.name))
    : buildSelection(seeds, q.land, q.page, loaded.source)
  return Object.assign(out, { source: 'garden_plant:' + loaded.source })
}

module.exports = {
  resolve, parse, buildSelection, buildLandSelection, buildPicked,
  clean, priceText, levelText, btn,
  LAND_TITLE, LAND_TIP, LAND_PROMPT,
  PER_PAGE, MAX_COLS, MAX_ROWS, MAX_LAND
}
