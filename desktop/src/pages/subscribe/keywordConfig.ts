/**
 * 关键词订阅 · 单一配置源（对齐小程序 pages/subscribe/keyword/index/index.js + keyword-sources.js）
 * -------------------------------------------------------------------------
 * 本文件是「桌面端关键词订阅页」的唯一常量/纯函数来源，页面与守卫共用：
 *   · 常量：来源清单、cron 预设、三态推送方式、样式、星期表、筛选档位、9 个后端 action。
 *   · 纯函数：cron 解析/构造/文案、订阅卡片视图映射、四档筛选、一键推送三开关筛选、
 *             c2c 选项构造、推送结果聚合。
 *
 * 🚨 不 import 任何模块：守卫会把本文件用 TypeScript 转译后在 vm 里**真跑**，
 *    多一个 import 就会在沙箱里变成隐式依赖，判据会假绿。
 * 🚨 真值一律存 id（groupOpenid / channelId / userOpenid），下标只做展示。
 * 🚨 频道订阅、私聊订阅都「不归属任何群」：筛选档位必须分别成档，不能塞进具体群档。
 */

// ── ① 抓取来源（与 server/src/actions/keyword.js 的 KW_SOURCES 同口径）──
export const KW_SOURCES = ['sina_news', 'weibo', 'baidu_news', 'zhihu']
export const KW_SOURCE_LABELS: Record<string, string> = {
  sina_news: '新浪新闻', weibo: '微博', baidu_news: '百度新闻', zhihu: '知乎'
}
export const KW_DEFAULT_SOURCES = ['sina_news', 'baidu_news']
export const KW_MAX_KEYWORDS = 20
export const KW_MAX_ITEMS = 20

// ── ② 推送方式（弹层三态 / 全局默认三态，同序，下标一一对应）──
export interface KwPushTo { val: string; label: string }
export const KW_PUSH_TOS: KwPushTo[] = [
  { val: 'group', label: '推到群（空成员=群广播）' },
  { val: 'channel', label: '推到频道' },
  { val: 'c2c', label: '私聊成员' }
]
export const KW_PUSH_TOS_CFG: KwPushTo[] = [
  { val: 'group', label: '推到群' },
  { val: 'channel', label: '推到频道' },
  { val: 'c2c', label: '私聊成员' }
]
export const KW_STYLES: KwPushTo[] = [
  { val: 'list', label: '文字列表' },
  { val: 'card', label: '图片卡片' }
]
export function cfgIdxOf(val: string): number {
  const i = KW_PUSH_TOS_CFG.findIndex(x => x.val === val)
  return i < 0 ? 0 : i
}
export function pushToIdxOf(val: string): number {
  const i = KW_PUSH_TOS.findIndex(x => x.val === val)
  return i < 0 ? 0 : i
}

// ── ③ 定时：预设同时充当「cron → 人类可读」的唯一词表 ──
export interface KwCronPreset { key: string; label: string; cron: string }
export const KW_CRON_PRESETS: KwCronPreset[] = [
  { key: 'daily8', label: '每天 08:00', cron: '0 8 * * *' },
  { key: 'daily0', label: '每天 00:00', cron: '0 0 * * *' },
  { key: 'hourly', label: '每小时', cron: '0 * * * *' },
  { key: 'q3', label: '每 3 小时', cron: '0 */3 * * *' },
  { key: 'q6', label: '每 6 小时', cron: '0 */6 * * *' },
  { key: 'custom', label: '自定义', cron: '__custom__' }
]
export const KW_WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
export const KW_WEEKDAY_CRON_DAYS = [1, 2, 3, 4, 5, 6, 0]
export const KW_REPEAT_OPTS = ['每天', '仅工作日', '仅周末']

// ── ④ 筛选查看档位：0 全部 / 1 频道 / 2 私聊 / 3.. 具体群 ──
export const KW_FILTER_BASE = ['全部订阅', '频道订阅', '私聊订阅']

// ── ⑤ 私聊对象选择器 ──
export const C2C_ALL_KEY = '__all__'
export const C2C_MANUAL_KEY = '__manual__'
export const C2C_ALL_LABEL = '全部用户（所有私聊过机器人的用户）'
export const C2C_MANUAL_LABEL = '手动输入 OpenID'

// ── ⑥ 后端 action 契约（全部是既有登记项，一处登记便于守卫双向核对）──
export const KW_ACTIONS = {
  configGet: 'keyword_subscribe/config_get',
  configSet: 'keyword_subscribe/config_set',
  list: 'keyword_subscribe/list',
  add: 'keyword_subscribe/add',
  update: 'keyword_subscribe/update',
  remove: 'keyword_subscribe/remove',
  testPush: 'keyword_subscribe/test_push',
  fetchProbe: 'keyword_subscribe/fetch_probe',
  runScheduled: 'keyword_subscribe/run_scheduled'
}

// ══════════════════════ cron 纯函数族 ══════════════════════
const pad2 = (n: number) => String(n).padStart(2, '0')

/** 5 段标准 cron 粗校验（与后端 validCron 同形，非法值绝不写进配置）。 */
export function validCron5(cron: string): boolean {
  const parts = String(cron || '').trim().split(/\s+/)
  if (parts.length !== 5) return false
  return parts.every(p => !!p && /^[\d*?,\/-]+$/.test(p))
}

/** cron → 预设 label（'custom' 占位不是真实 cron，命中预设才有值）。 */
export function presetLabelOf(cron: string): string {
  const hit = KW_CRON_PRESETS.find(p => p.key !== 'custom' && p.cron === String(cron || '').trim())
  return hit ? hit.label : ''
}

/**
 * 「0 HH * * [DOW]」形态解析：分钟固定 0（整点口径）。
 * 复杂 cron 不硬解析，返回 null 由调用方原样展示，避免显示成与实际不符的整点。
 */
export function parsePlainCron(cron: string): { time: string; dow: string } | null {
  const m = /^0\s+(\d{1,2})\s+\*\s+\*\s+([\d*,-]+)$/.exec(String(cron || '').trim())
  if (!m) return null
  const h = Number(m[1])
  if (!isFinite(h) || h < 0 || h > 23) return null
  return { time: pad2(h) + ':00', dow: m[2] }
}

export function timeFromCron(cron: string): string {
  const p = parsePlainCron(cron)
  return p ? p.time : ''
}

export function dowPrefix(dow: string): string {
  if (dow === '1-5') return '工作日 '
  if (dow === '6,7') return '周末 '
  return ''
}

/** 星期域 → 中文前缀（覆盖工作日/周末/自定义星期列表；0 与 7 都表周日）。 */
export function dowLabel(dow: string): string {
  const d = String(dow || '*').trim()
  if (d === '*' || d === '?' || d === '') return ''
  if (d === '1-5') return '工作日 '
  if (d === '6,7' || d === '0,6') return '周末 '
  const MAP = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const days = d.split(',').map(x => parseInt(x, 10))
    .filter(n => n >= 0 && n <= 7).map(n => (n === 7 ? 0 : n))
  if (days.length && days.every(n => n >= 0 && n <= 6)) {
    const uniq = Array.from(new Set(days)).sort((a, b) => a - b)
    return uniq.map(n => MAP[n]).join('、') + ' '
  }
  return ''
}

/**
 * 'HH:MM' → '0 HH * * *'。小时**不补零**：补零成 '0 08 * * *' 与预设字符串不等，
 * 预设高亮会错位成「自定义」。非法输入返回 ''（= 回落跟随全局），绝不写坏调度器。
 */
export function cronFromTime(text: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim())
  if (!m) return ''
  const h = Number(m[1])
  if (!isFinite(h) || h < 0 || h > 23) return ''
  return '0 ' + String(h) + ' * * *'
}

export function cronLabel(cron: string): string {
  const s = String(cron || '').trim()
  if (!s) return '跟随全局'
  const preset = presetLabelOf(s)
  if (preset) return preset
  const p = parsePlainCron(s)
  if (p) return (dowLabel(p.dow) || dowPrefix(p.dow) || '每天 ') + p.time
  return s
}

/** 列表展示专用：跟随全局时把「全局生效时间」一并写出，而不是只甩四个字。 */
export function effectiveTimeText(cron: string, globalCron: string): string {
  const own = String(cron || '').trim()
  if (own) return cronLabel(own)
  const g = cronLabel(globalCron)
  return (g && g !== '跟随全局') ? '跟随全局 · ' + g : '跟随全局'
}

/** 折叠头摘要：收起态也能看见总开关 + 全局生效时间。 */
export function cronSummary(enabled: boolean, cron: string): string {
  return (enabled ? '已开启' : '已关闭') + ' · ' + cronLabel(cron)
}

// ── 订阅级「自定义时间 + 重复」：全部走这里构造，禁止在提交函数里手拼字符串 ──
export function repeatToDow(repeat: number, days: number[]): string {
  if (repeat === 1) return '1-5'
  if (repeat === 2) return '6,7'
  if (repeat === 3) {
    if (!days || !days.length) return ''
    return days.map(n => (n === 7 ? 0 : n)).sort((a, b) => a - b).join(',')
  }
  return '*'
}
export function dowToRepeat(dowField: string): { repeat: number; days: number[] } {
  const d = String(dowField || '*').trim()
  if (d === '*' || d === '?' || d === '') return { repeat: 0, days: [] }
  if (d === '1-5') return { repeat: 1, days: [1, 2, 3, 4, 5] }
  if (d === '6,7' || d === '0,6') return { repeat: 2, days: [6, 0] }
  const days = d.split(',').map(x => parseInt(x, 10))
    .filter(n => n >= 0 && n <= 7).map(n => (n === 7 ? 0 : n))
  if (days.length) return { repeat: 3, days: Array.from(new Set(days)) }
  return { repeat: 0, days: [] }
}
export function parseCronTimeRepeat(cron: string): { time: string; repeat: number; days: number[] } | null {
  const p = parsePlainCron(cron)
  if (!p) return null
  const rep = dowToRepeat(p.dow)
  return { time: p.time, repeat: rep.repeat, days: rep.days }
}
export function cronFromTimeRepeat(time: string, repeat: number, days: number[]): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || '').trim())
  if (!m) return ''
  const h = Number(m[1])
  if (!isFinite(h) || h < 0 || h > 23) return ''
  const dow = repeatToDow(repeat, days)
  if (!dow) return ''
  return '0 ' + String(h) + ' * * ' + dow
}

/**
 * 「一键推送 → 定时」构造全局 cron。
 * 🚨 5 段 cron 的下标 4 才是星期域；写成 parts[3] 会落进「月」域，
 *    「仅工作日 = 1-5」被解释成「1 月到 5 月」⇒ 开关看着生效、实则永不按星期生效。
 *    参考页在这处把星期写进了月域，桌面端按口径修正并由此纯函数统一构造。
 */
export function kwScheduleCron(time: string, repeatIdx: number): string {
  const cron = cronFromTime(time)
  if (!cron) return ''
  const parts = cron.split(' ')
  parts[4] = repeatIdx === 1 ? '1-5' : (repeatIdx === 2 ? '6,7' : '*')
  return parts.join(' ')
}

// ══════════════════════ 视图映射 / 筛选 ══════════════════════
export function sourceLabel(key: string): string {
  return KW_SOURCE_LABELS[key] || key
}
export function styleLabel(v: string): string {
  return v === 'card' ? '图片卡片' : '文字列表'
}

export interface KwSubViewOpt { groups: any[]; channels: any[]; globalCron: string }

/** kwDeco 记录 → 列表展示视图（渲染层零逻辑）。 */
export function subView(s: any, opt: KwSubViewOpt): any {
  const o = s || {}
  const isChannel = o.pushTo === 'channel'
  const isC2cAll = !!(o.pushTo === 'c2c' && o.c2cAll)
  const isGroupAll = !!(o.pushTo === 'group' && o.groupAll)
  const groups = Array.isArray(opt.groups) ? opt.groups : []
  const channels = Array.isArray(opt.channels) ? opt.channels : []
  const gh = groups.filter(g => g && g.id === o.groupOpenid)[0]
  const ch = channels.filter(c => c && c.id === o.channelId)[0]
  return Object.assign({}, o, {
    isChannel: isChannel,
    isC2cAll: isC2cAll,
    isGroupAll: isGroupAll,
    kwText: (o.keywords || []).join('、'),
    srcText: (o.sources || []).map(sourceLabel).join('/'),
    pushToText: isC2cAll ? '私聊 · 全部用户'
      : (isGroupAll ? '群 · 全部群聊'
        : (o.pushTo === 'c2c' ? '私聊' : (isChannel ? '频道' : (o.userOpenid ? '群@' : '群广播')))),
    styleText: styleLabel(o.style),
    // 频道订阅 / 群广播 / 全部群聊 / 私聊-全部用户 都无需成员昵称，不显示「匿名成员」
    whoText: isC2cAll ? '全部用户'
      : (isGroupAll ? '全部群聊'
        : (o.userName || (isChannel ? '频道订阅' : (o.userOpenid ? '匿名成员' : '群广播')))),
    targetText: isChannel ? (ch ? (ch.label || ch.name || ch.id) : (o.channelId || ''))
      : (o.pushTo === 'c2c' ? (isC2cAll ? '全部私聊用户' : '')
        : (isGroupAll ? '全部群聊' : (gh ? (gh.name || gh.id) : (o.groupOpenid || '')))),
    timeText: effectiveTimeText(o.cron, opt.globalCron),
    timeIsGlobal: !String(o.cron || '').trim()
  })
}

/**
 * 「筛选查看」四档语义（档位名 == 实际内容）：
 *   0 全部订阅：群 + 私聊在前，频道置底；1 频道；2 私聊；3.. 具体群（只含该群群订阅）。
 * 🚨 旧实现把频道订阅 concat 进每个具体群档 ⇒ 用户视角就是「筛选没生效」。
 */
export function filterSubs(mapped: any[], filterIndex: number, groups: any[]): any[] {
  const list = Array.isArray(mapped) ? mapped : []
  const gs = Array.isArray(groups) ? groups : []
  const groupSubs = list.filter(s => !s.isChannel)
  const chanSubs = list.filter(s => !!s.isChannel)
  if (filterIndex === 1) return chanSubs.slice()
  if (filterIndex === 2) return groupSubs.filter(s => s.pushTo === 'c2c')
  if (filterIndex >= 3) {
    const g = gs[filterIndex - 3]
    const gid = g ? g.id : '__NO_SUCH_GROUP__'
    return groupSubs.filter(s => s.pushTo !== 'c2c' && s.groupOpenid === gid)
  }
  return groupSubs.concat(chanSubs)
}

/** 一键推送三开关：按订阅自身 pushTo 分类筛选，与「筛选查看」互不影响。 */
export function filterByPushKind(mapped: any[], groupOn: boolean, channelOn: boolean, c2cOn: boolean): any[] {
  return (Array.isArray(mapped) ? mapped : []).filter(s => {
    if (s.pushTo === 'channel') return !!channelOn
    if (s.pushTo === 'c2c') return !!c2cOn
    return !!groupOn
  })
}

// ══════════════════════ 私聊对象选项 ══════════════════════
export function tail4(id: any): string {
  return String(id || '').slice(-4).toUpperCase()
}
export function c2cRecency(ms: any, now?: number): string {
  const t = Number(ms) || 0
  if (!t) return ''
  const base = typeof now === 'number' ? now : Date.now()
  const diff = base - t
  if (diff < 0) return '刚刚'
  if (diff < 3600000) return Math.max(1, Math.floor(diff / 60000)) + ' 分钟前'
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前'
  if (diff < 172800000) return '昨天'
  if (diff < 2592000000) return Math.floor(diff / 86400000) + ' 天前'
  return Math.floor(diff / 2592000000) + ' 个月前'
}

/** 选项顺序：最近用户 → 全部用户 → 手动输入。「全部用户」绝不放首位（防误选群发）。 */
export function buildC2COptions(users: any[], now?: number): any[] {
  const out: any[] = (Array.isArray(users) ? users : []).map(u => {
    const id = String((u && u.id) || '')
    const name = String((u && u.name) || '').trim() || ('QQ用户·' + tail4(id))
    const rec = c2cRecency(u && u.lastTime, now)
    return {
      key: id, openid: id, name: name,
      label: name + '（尾号 ' + tail4(id) + '）' + (rec ? ' · ' + rec : '')
    }
  }).filter(o => !!o.openid)
  // 无人私聊过时只有两个兜底项：默认必须落在「手动输入」，绝不能落在「全部用户」
  // （picker 默认选中首位，一不留神就把订阅设成「群发所有私聊过的人」）。
  if (!out.length) {
    out.push({ key: C2C_MANUAL_KEY, openid: '', name: '', label: C2C_MANUAL_LABEL })
    out.push({ key: C2C_ALL_KEY, openid: '', name: '', label: C2C_ALL_LABEL })
    return out
  }
  out.push({ key: C2C_ALL_KEY, openid: '', name: '', label: C2C_ALL_LABEL })
  out.push({ key: C2C_MANUAL_KEY, openid: '', name: '', label: C2C_MANUAL_LABEL })
  return out
}

// ══════════════════════ 推送结果聚合 ══════════════════════
/** 逐条推送后的结果条：全成功才 success，有降级无失败 = degraded，有失败 = fail。 */
export function pushResultSummary(okCount: number, degraded: number, failCount: number, failNames: string[]): any {
  if (failCount === 0 && degraded === 0) {
    return { type: 'success', title: '全部推送成功', detail: '已推送 ' + okCount + ' 条订阅（各按自身目标群 / 频道 / 私聊投递）。' }
  }
  if (failCount === 0) {
    return { type: 'degraded', title: '部分降级为纯文本', detail: '成功 ' + okCount + ' 条，降级 ' + degraded + ' 条（目标未接受卡片，已发纯文本）。' }
  }
  const names = Array.isArray(failNames) ? failNames : []
  const tail = names.length ? '\n失败：' + names.slice(0, 5).join('、') + (names.length > 5 ? ' 等' : '') : ''
  return {
    type: 'fail',
    title: '推送完成（' + okCount + ' 成功 / ' + failCount + ' 失败）',
    detail: '成功 ' + okCount + ' · 降级 ' + degraded + ' · 失败 ' + failCount + tail
  }
}
