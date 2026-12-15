#!/usr/bin/env node
/**
 * verify-bot-checkin-medal.js —— 机甲签到勋章入口 + 应用内签到弹窗守卫。
 *
 * 用户口径（2026-12-13）：账户区中央增加「机器人等级」机甲勋章，展示当前等级；
 *   点击打开应用内签到弹窗（不跳外链），三种方式可关闭，状态更新一致，桌面/窄窗正常。
 *
 * 断言：
 *   A. 后端：botCheckin/state|do 注册、登录态不进 PUBLIC、按 botAppId+uid 隔离、fail-closed
 *   B. 等级推导 vm 真跑：阈值分档 / 进度 / 满级
 *   C. 前端：单一数据源、三种关闭（✕/遮罩/Esc）、无外链跳转、fail-closed
 *   D. 接入与样式：插入账户区中央、CSS 居中手法 + 窄窗适配
 *   E. handler 真跑：state / do 全流程（首次签到、重复拒绝、状态一致、断签重置）
 *   F. 变异翻红：抹掉关键实现后对应断言必须翻红（防假绿）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const BE = path.join(ROOT, 'server', 'src', 'actions', 'botCheckin.js')
const IDX = path.join(ROOT, 'server', 'src', 'actions', 'index.js')
const COMP = path.join(ROOT, 'desktop', 'src', 'layout', 'CheckinMedal.tsx')
const CHAT = path.join(ROOT, 'desktop', 'src', 'pages', 'c2c', 'Chat.page.tsx')
const CSS = path.join(ROOT, 'desktop', 'src', 'layout', 'layout.css')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const be = fs.readFileSync(BE, 'utf8')
const idx = fs.readFileSync(IDX, 'utf8')
const comp = fs.readFileSync(COMP, 'utf8')
const chat = fs.readFileSync(CHAT, 'utf8')
const css = fs.readFileSync(CSS, 'utf8')

;(async () => {
section('A. 后端契约')
ok('A1 注册 state 与 do 两个 action',
  /reg\('botCheckin\/state'/.test(be) && /reg\('botCheckin\/do'/.test(be))
ok('A2 两处都过 guard 登录态',
  (be.match(/const g = guard\(user\); if \(g\) return g/g) || []).length >= 2)
ok('A3 归属按 botAppId + 主人 uid，缺 botAppId 落 __NO_BOT__',
  /String\(\(user && user\.botAppId\) \|\| '__NO_BOT__'\)/.test(be) &&
  /user\.uid/.test(be) && /bot \+ ':' \+ uid/.test(be))
ok('A4 已注册到 index', /require\('\.\/botCheckin'\)\.regAll\(reg\)/.test(idx))
const publicBlock = idx.slice(idx.indexOf('const PUBLIC = ['), idx.indexOf('const PUBLIC = [') + 900)
ok('A5 botCheckin 不进 PUBLIC 白名单', !/botCheckin/.test(publicBlock))
ok('A6 今日重复签到如实拒绝（fail-closed）',
  /if \(byDate\[t\]\) return fail\('今日已签到', 400\)/.test(be))
ok('A7 等级由 exp 推导、不单独存 level 字段',
  /function levelOf\(exp\)/.test(be) && !/ownerUid: k\.uid, level:/.test(be))
ok('A8 do 与 state 共用 view，保证状态一致',
  /return ok\(view\(doc, t\)\)/.test(be) &&
  /const v = view\(next, t\)/.test(be) && /return ok\(v, '签到成功/.test(be))
ok('A9 档案集合按 botAppId+uid 隔离',
  /COL = 'botCheckinProfiles'/.test(be) && /ownerUid: k\.uid/.test(be))

section('B. vm 真跑：等级推导')
function loadPure() {
  const ctx = { module: { exports: {} }, exports: {}, console, Number, String, Date, Math, isFinite }
  const src = be
    .replace(/const \{ guard, ok, fail \} = require\('\.\/_common'\)\s*/, '')
    .replace(/function regAll\(reg\) \{[\s\S]*$/, '')
  vm.runInNewContext(src + '\nmodule.exports = { LEVELS, levelOf, today, shift };', ctx, { filename: 'botCheckin.js' })
  return ctx.module.exports
}
const pure = loadPure()
const L = pure.LEVELS
ok('B1 九级军衔表，首级 0 经验、严格递增',
  L.length === 9 && L[0].min === 0 && L.every((x, i) => i === 0 || x.min > L[i - 1].min))
ok('B2 levelOf(0) = Lv.1 侦察兵，进度 0',
  (function () { const r = pure.levelOf(0); return r.level === 1 && r.name === '侦察兵' && r.progress === 0 })())
ok('B3 levelOf(60) 升 Lv.2；levelOf(59) 仍 Lv.1',
  pure.levelOf(60).level === 2 && pure.levelOf(59).level === 1)
ok('B4 到下一级经验差正确（Lv2 at 60 → 还需 90）',
  pure.levelOf(60).toNext === 90 && pure.levelOf(60).progress === 0)
ok('B5 满级 Lv.9 max=true、progress=100、toNext=0',
  (function () { const r = pure.levelOf(1620); return r.level === 9 && r.max === true && r.progress === 100 && r.toNext === 0 })())
ok('B6 越界大 exp 不越级', pure.levelOf(99999).level === 9)

section('C. 前端组件契约')
ok('C1 单一 status 数据源，勋章与弹窗共用',
  /const \[status, setStatus\] = useState/.test(comp) &&
  /status\.level/.test(comp) && /setStatus\(r\.data \|\| null\)/.test(comp))
ok('C2 勋章角标等级来自 status（不硬编码 Lv）',
  /<MechMedal level=\{level\}/.test(comp) &&
  /const level = status && status\.level \? status\.level\.level : 0/.test(comp))
ok('C3 三种关闭方式：✕ / 遮罩 / Esc',
  /qq-checkin-close/.test(comp) &&
  /className="qq-checkin-mask" onClick=\{\(\) => setOpen\(false\)\}/.test(comp) &&
  /e\.key === 'Escape'/.test(comp) && /window\.addEventListener\('keydown', onKey\)/.test(comp))
ok('C4 应用内弹窗（role=dialog + aria-modal），非外链跳转',
  /role="dialog" aria-modal="true"/.test(comp) &&
  !/window\.open|location\.href|<a\s/.test(comp) && !/useNavigate|nav\(/.test(comp))
ok('C5 签到后重拉状态、toast 反馈、busy 防重',
  /onClick=\{\(\) => \{ setOpen\(true\); load\(\) \}\}/.test(comp) &&
  /if \(busy\) return/.test(comp) && /wx\.showToast/.test(comp))
ok('C6 fail-closed：状态失败不编造等级',
  /setErr\(String\(\(r && r\.message\) \|\| '等级状态加载失败'\)\)/.test(comp) &&
  /等级状态暂不可用/.test(comp))
ok('C7 机甲 SVG 为内联矢量（无外链图片）',
  /<svg/.test(comp) && !/<img/.test(comp) && !/https?:\/\//.test(comp))

section('D. 接入与样式')
ok('D1 组件接入 Chat 账户区，且 import 存在',
  /import \{ CheckinMedal \} from '@\/layout\/CheckinMedal'/.test(chat) &&
  /<CheckinMedal \/>/.test(chat))
ok('D2 勋章放在中央（qq-classic-me 之后、qq-classic-right 之前）',
  (function () {
    const iMe = chat.indexOf('className="qq-classic-me"')
    const iMedal = chat.indexOf('<CheckinMedal />')
    const iRight = chat.indexOf('className="qq-classic-right"')
    return iMe >= 0 && iMedal > iMe && iRight > iMedal
  })())
ok('D3 CSS 双 margin-left:auto 居中 + 窄窗适配',
  /\.qq-checkin-medal \{[\s\S]{0,120}margin-left: auto/.test(css) &&
  /@media \(max-width: 380px\) \{[\s\S]{0,200}\.qq-checkin-medal/.test(css))
ok('D4 勋章命中区 ≥ 38px，点击区域清晰',
  /\.qq-checkin-medal \{[\s\S]{0,80}width: 46px; height: 46px/.test(css))
ok('D5 弹窗层级高于天气跳窗(90)和账户卡(70)',
  /\.qq-checkin-layer \{ position: fixed; inset: 0; z-index: 130/.test(css))

section('E. handler 真跑（vm + 假 coll/user，不写库）')
// 用假的内存 coll 与 user 真跑 state/do handler，验证完整签到流程
async function loadHandlers(seed) {
  const store = seed || {}
  const coll = (name) => ({
    async findOne(q) { return store[q._id] ? JSON.parse(JSON.stringify(store[q._id])) : null },
    async updateOne(q, u) { store[q._id] = Object.assign({}, store[q._id] || {}, u.$set); return {} },
  })
  const handlers = {}
  const reg = (name, fn) => { handlers[name] = fn }
  const okR = (data, message) => ({ ok: true, code: 0, data, message: message || '' })
  const failR = (message, code) => ({ ok: false, code: code || 400, message })
  const guard = (user) => (!user || !user.uid) ? failR('未登录', 401) : null
  const ctx = {
    module: { exports: {} }, exports: {}, console,
    Number, String, Boolean, Date, Math, Object, Array, JSON, isFinite,
    require: (n) => {
      if (n === './_common') return { guard, ok: okR, fail: failR }
      throw new Error('未打桩模块: ' + n)
    },
  }
  vm.runInNewContext(be + '\nmodule.exports = { regAll, levelOf, LEVELS };', ctx, { filename: 'botCheckin.js' })
  ctx.module.exports.regAll(reg)
  return { handlers, coll, store }
}
// 上面 regAll 拼写兼容：源码导出 regAll，这里直接取
const user = { uid: 'u_test', botAppId: '1900000000' }
const env1 = await loadHandlers()
const s0 = await env1.handlers['botCheckin/state']({ user, coll: env1.coll })
ok('E1 state 首次为 Lv1 未签到', s0.ok && s0.data.level.level === 1 && s0.data.todayChecked === false && s0.data.totalDays === 0)
const sNo = await env1.handlers['botCheckin/state']({ user: null, coll: env1.coll })
ok('E2 未登录 state 被 guard 挡（fail-closed）', !sNo.ok && sNo.code === 401)
const d1 = await env1.handlers['botCheckin/do']({ user, coll: env1.coll })
ok('E3 首次签到 +20 经验、连续 1 天、累计 1 天', d1.ok && d1.data.gain === 20 && d1.data.streak === 1 && d1.data.totalDays === 1)
const dDup = await env1.handlers['botCheckin/do']({ user, coll: env1.coll })
ok('E4 同日重复签到被拒', !dDup.ok && /今日已签到/.test(dDup.message))
const s1 = await env1.handlers['botCheckin/state']({ user, coll: env1.coll })
ok('E5 签到后 state 与 do 一致（今日已签、经验一致、等级一致）',
  s1.ok && s1.data.todayChecked === true && s1.data.exp === 20 && s1.data.level.level === d1.data.level.level)
// 断签重置：构造「昨天之前签过、昨天没签」的档案 ⇒ 连续从 1 起
const yesterday = pure.shift(pure.today(), -1)
const dayBefore = pure.shift(pure.today(), -2)
const seed = {}
seed['1900000000:u_test'] = {
  _id: '1900000000:u_test', botAppId: '1900000000', ownerUid: 'u_test',
  exp: 50, points: 50, totalDays: 3, curStreak: 3, maxStreak: 3, lastDate: dayBefore,
  byDate: {}, createdAt: new Date(),
}
const env2 = await loadHandlers(seed)
const dBroken = await env2.handlers['botCheckin/do']({ user, coll: env2.coll })
ok('E6 断签后连续从 1 起重置、累计 +1', dBroken.ok && dBroken.data.streak === 1 && dBroken.data.totalDays === 4 && dBroken.data.exp === 70)
// 连续：构造昨天签过的档案 ⇒ 连续 +1、经验 +25
const seed2 = {}
seed2['1900000000:u_test'] = {
  _id: '1900000000:u_test', botAppId: '1900000000', ownerUid: 'u_test',
  exp: 50, points: 50, totalDays: 3, curStreak: 3, maxStreak: 3, lastDate: yesterday,
  byDate: {}, createdAt: new Date(),
}
const env3 = await loadHandlers(seed2)
const dCont = await env3.handlers['botCheckin/do']({ user, coll: env3.coll })
ok('E7 连续签到 streak=4、经验 +35（20+3×5 连续加成）', dCont.ok && dCont.data.streak === 4 && dCont.data.gain === 35)
// 跨用户隔离：不同 uid 各自独立档案
const sOther = await env1.handlers['botCheckin/state']({ user: { uid: 'u_other', botAppId: '1900000000' }, coll: env1.coll })
ok('E8 不同 uid 状态隔离（互不影响）', sOther.ok && sOther.data.totalDays === 0 && !sOther.data.todayChecked)

section('F. 变异翻红（防假绿）')
function mutate(src, from, to) {
  if (!src.includes(from)) return null
  return src.replace(from, to)
}
const mGuard = mutate(be, "reg('botCheckin/do', async ({ user, coll }) => {\n    const g = guard(user); if (g) return g", "reg('botCheckin/do', async ({ user, coll }) => {")
const doBlock = mGuard ? mGuard.slice(mGuard.indexOf("reg('botCheckin/do'")) : ''
ok('F1 去掉 do 登录校验后 do 块无 guard', !!mGuard && !/guard\(user\)/.test(doBlock))
const mEsc = mutate(comp, "if (e.key === 'Escape') setOpen(false)", "if (false) setOpen(false)")
ok('F2 去掉 Esc 后 C3 口径被破坏', !!mEsc && !/e\.key === 'Escape'/.test(mEsc))
const mLvl = mutate(comp, 'const level = status && status.level ? status.level.level : 0', 'const level = 3')
ok('F3 角标写死后 C2 口径被破坏', !!mLvl && !/const level = status && status\.level \? status\.level\.level : 0/.test(mLvl))
const cssNl = css.includes('\r\n') ? '\r\n' : '\n'
const mCss = mutate(css, '.qq-checkin-medal {' + cssNl + '  margin-left: auto;', '.qq-checkin-medal {' + cssNl + '  margin-left: 4px;')
ok('F4 去掉居中后 D3 口径被破坏', !!mCss && !/\.qq-checkin-medal \{[\s\S]{0,120}margin-left: auto/.test(mCss))
const mStore = mutate(be, 'const next = {\n      _id: k.id, botAppId: k.bot, ownerUid: k.uid,', 'const next = {\n      _id: k.id, botAppId: k.bot, ownerUid: k.uid, level: after.level,')
ok('F5 单独存 level 后 A7 口径被破坏', !!mStore && /ownerUid: k\.uid, level:/.test(mStore))

console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常:', e); process.exit(2) })
