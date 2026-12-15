#!/usr/bin/env node
/**
 * verify-profile-security.js —— 账户安全页（pages/profile/security）契约守卫（2026-09-30）
 *
 * 背景：
 *   ① 用户要求「去掉绑定手机模式」——该功能是残留（手机号无短信验证、不参与登录/找回），
 *      连同 wxml 卡片 / js 字段与方法 / wxss 样式一并彻底移除，防「删一半」残留死引用。
 *   ② 用户反馈「点击没有反应」——真因是「关联账号」四行（微信/QQ/账号密码/邮箱）
 *      是纯展示 `<view class="lm-row">`，**没有任何 bindtap**，点了当然无响应。
 *      修法：四行加 bindtap="manageBinding" + data-kind，行为必须**诚实**：
 *        · 邮箱 / 账号密码 → 平滑滚动到本页对应设置区（#emailCard / #pwdCard）；
 *        · 微信 / QQ → showModal 如实说明「第三方登录自动关联、本页不支持解绑」。
 *        （依据 docs/overview.md「个人中心仅展示关联状态，不含主动新增绑定/解绑操作」、
 *          docs/unified_login_impl.md「未实现解绑入口」——**不得伪造绑定/解绑**。）
 *
 * 断言分四段：
 *   A. 绑定手机模块零残留（wxml / js / wxss 三处）
 *   B. 关联账号行可点击且四 kind 齐全（含防死入口 / 类名闭环）
 *   C. 诚实性：manageBinding 不得调用任何写接口 / 不得假成功文案
 *   D. 真跑 manageBinding（注入伪 wx）钉住「微信→弹窗 / 密码邮箱→滚动到正确 id」
 *
 * 🚨 提取数 > 0 前置断言：正则写坏时不能「零命中 = 通过」（本项目守卫骗人教训）。
 * 🚨 async 方法须用 `(?:async\s+)?` 前缀匹配，否则 changePwd/sendEmailCode/bindEmail 会被误判缺方法。
 * 退出码：0 全通过 / 1 有失败
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

const read = (rel) => { try { return fs.readFileSync(path.join(MP, rel), 'utf8') } catch (e) { return '' } }
const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}

const js = read('pages/profile/security.js')
const wxml = stripComments(read('pages/profile/security.wxml'))
const wxss = stripComments(read('pages/profile/security.wxss'))

/* ─── A. 绑定手机模块零残留 ─── */
console.log('=== A. 绑定手机模块零残留 ===')
check('A1 security.wxml 无手机卡片残留（文案/字段/绑定）',
  !/绑定手机/.test(wxml) && !/手机号/.test(wxml) &&
  !/phoneBound|savePhone|onPhone|binds\.phone/.test(wxml) &&
  !/type="number"/.test(wxml) && !/\{\{phone\}\}/.test(wxml))
check('A2 security.js 无手机字段/方法残留（含 profile_update 写接口）',
  !/phoneBound|savingPhone|savePhone|onPhone|binds\.phone/.test(js) &&
  !/\bphone\b\s*:/.test(js) && !/profile_update/.test(js))
check('A3 binds 数据项已剔除 phone',
  /binds:\s*\{\s*email\s*:/.test(js) && !/binds[^}]*\bphone\b/.test(js))
check('A4 security.wxss 不再定义 .btn-blue（本页专用覆盖）',
  !/\.btn-blue\s*\{/.test(wxss))

/* ─── B. 关联账号行可点击 ─── */
console.log('\n=== B. 关联账号行可点击（修复「点击没有反应」）===')
const kinds = (wxml.match(/data-kind="([a-z]+)"/g) || []).map((s) => s.replace(/.*"([^"]+)".*/, '$1'))
const tapCount = (wxml.match(/bindtap="manageBinding"/g) || []).length
check('B0 提取到 4 个 data-kind（前置断言）', kinds.length === 4, '实际 ' + kinds.length + ' 个：' + kinds.join(','))
check('B1 四行都是 bindtap="manageBinding"（数量 = 4）', tapCount === 4, '实际 ' + tapCount)
check('B2 四个 kind 恰好为 wechat / qq / password / email',
  ['wechat', 'qq', 'password', 'email'].every((k) => kinds.indexOf(k) >= 0) && kinds.length === 4)
check('B3 security.js 定义 manageBinding(e) 方法',
  /\n {2}(?:async\s+)?manageBinding\s*\(\s*e\s*\)\s*\{/.test(js))
check('B4 滚动目标 id 在 wxml 存在（#pwdCard / #emailCard）',
  /id="pwdCard"/.test(wxml) && /id="emailCard"/.test(wxml))
check('B5 manageBinding 内引用这两个 id', /'pwdCard'/.test(js) && /'emailCard'/.test(js))
check('B6 行带 hover-class="lm-row-hover" 且 wxss 已定义',
  /hover-class="lm-row-hover"/.test(wxml) && /\.lm-row-hover\s*\{/.test(wxss))
check('B7 行带右侧箭头 .lm-arrow 且 wxss 已定义（四行各一）',
  (wxml.match(/class="lm-arrow"/g) || []).length === 4 && /\.lm-arrow\s*\{/.test(wxss))

// B8 防死入口：security.wxml 每个 bindtap 都要在 security.js 有同名方法
const taps = (wxml.match(/bindtap="([A-Za-z_$][\w$]*)"/g) || []).map((s) => s.replace(/.*"([^"]+)".*/, '$1'))
check('B8a 从 security.wxml 提取到 bindtap（前置断言）', taps.length > 0, '实际 ' + taps.length + ' 个')
const missing = Array.from(new Set(taps)).filter((t) =>
  !new RegExp('\\n {2}(?:async\\s+)?' + t + '\\s*\\([^)]*\\)\\s*\\{').test(js))
check('B8b security.wxml 的 bindtap 全部有同名 js 方法（无死入口）',
  missing.length === 0, '缺方法：' + missing.join(', '))

// B9 类名闭环（仅本页 lm- 命名空间；全局类如 card/field 由 app.wxss 提供，不在此断言）
const lmUsed = Array.from(new Set((wxml.match(/class="([^"]*)"/g) || [])
  .map((s) => s.replace(/^class="|"$/g, ''))
  .map((s) => s.replace(/\{\{[\s\S]*?\}\}/g, ' '))
  .flatMap((s) => s.split(/\s+/))
  .filter((c) => c.indexOf('lm-') === 0)))
check('B9a 提取到 lm- 类（前置断言）', lmUsed.length > 0, '实际 ' + lmUsed.length + ' 个')
const lmMissing = lmUsed.filter((c) => !new RegExp('\\.' + c + '(?=[\\s,{:.])').test(wxss))
check('B9b wxml 用到的每个 lm- 类都在 wxss 有定义', lmMissing.length === 0, '缺失：' + lmMissing.join(', '))

/* ─── C. 诚实性（不得伪造绑定/解绑）─── */
console.log('\n=== C. 诚实性：不得伪造绑定/解绑 ===')
const mBody = (() => {
  const m = /\n {2}(?:async\s+)?manageBinding\s*\(([^)]*)\)\s*\{/.exec(js)
  if (!m) return ''
  const open = js.indexOf('{', m.index)
  let d = 0
  for (let i = open; i < js.length; i++) {
    if (js[i] === '{') d++
    else if (js[i] === '}') { d--; if (d === 0) return 'manageBinding(' + m[1] + ') ' + js.slice(open, i + 1) }
  }
  return ''
})()
check('C0 manageBinding 方法体提取成功（前置断言）', mBody.length > 0)
check('C1 manageBinding 不调用任何后端写接口（无 api.call / api.post / api.request）',
  !/api\.(call|post|request)\s*\(/.test(mBody))
check('C2 微信 / QQ 分支用 showModal 如实说明（不假成功）',
  /showModal\s*\(/.test(mBody) && /wechat/.test(mBody) && /qq/.test(mBody))
check('C3 不得出现「已解绑 / 解绑成功 / 换绑成功」等伪造文案',
  !/解绑成功|已解绑|换绑成功/.test(mBody))
check('C4 未伪造绑定态写字段（方法体内无 setData 改 binds）', !/setData/.test(mBody))

/* ─── D. 真跑 manageBinding ─── */
console.log('\n=== D. 真跑 manageBinding（注入伪 wx）===')
function makeWx(rect, scroll) {
  const rec = { modals: [], toasts: [], scrolls: [], selected: [] }
  const base = {
    select(sel) { rec.selected.push(sel); return this },
    selectViewport() { return this },
    boundingClientRect() { return this },
    scrollOffset() { return this },
    exec(cb) { cb([rect, scroll]) },
  }
  const wx = {
    showModal(o) { rec.modals.push(o) },
    showToast(o) { rec.toasts.push(o) },
    pageScrollTo(o) { rec.scrolls.push(o) },
    createSelectorQuery() { return Object.create(base) },
  }
  return { wx, rec }
}
try {
  const factory = new Function('wx', 'return { ' + (mBody || 'manageBinding(){}') + ' }')
  const call = (kind, rect, scroll) => {
    const { wx, rec } = makeWx(rect, scroll)
    const obj = factory(wx)
    obj.manageBinding({ currentTarget: { dataset: { kind: kind } } })
    return rec
  }
  const rW = call('wechat')
  check('D1 kind=wechat ⇒ 弹说明弹窗（showCancel=false，文案含「微信」）',
    rW.modals.length === 1 && rW.modals[0].showCancel === false && /微信/.test(rW.modals[0].content || ''))
  const rQ = call('qq')
  check('D2 kind=qq ⇒ 弹说明弹窗（文案含「QQ」）',
    rQ.modals.length === 1 && /QQ/.test(rQ.modals[0].content || ''))
  const rP = call('password', { top: 100 }, { scrollTop: 500 })
  check('D3 kind=password ⇒ 选中 #pwdCard 并滚到 500+100-24=576',
    rP.selected.indexOf('#pwdCard') >= 0 && rP.scrolls.length === 1 && rP.scrolls[0].scrollTop === 576)
  const rE = call('email', { top: 40 }, { scrollTop: 200 })
  check('D4 kind=email ⇒ 选中 #emailCard 并滚到 200+40-24=216',
    rE.selected.indexOf('#emailCard') >= 0 && rE.scrolls.length === 1 && rE.scrolls[0].scrollTop === 216)
  const rN = call('email', null, null)
  check('D5 目标区不存在 ⇒ toast 提示而非静默',
    rN.scrolls.length === 0 && rN.toasts.length === 1)
} catch (e) {
  check('D6 真跑未抛异常', false, (e && e.message) || String(e))
}

/* 汇总 */
const total = pass + fail
console.log('\n' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败') + ' —— ' + pass + '/' + total)
process.exit(fail === 0 ? 0 : 1)
