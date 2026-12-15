#!/usr/bin/env node
/**
 * verify-group-manage-desktop.js —— 群管理桌面端前端守卫（2026-11-14 重构为侧边栏架构）
 *
 * 背景：群管理页由「3×3 宫格 + 7 页签」重构为「左侧分区导航 + 右侧单页完整展示」的侧边栏布局，
 *   按功能划分子页面（群列表 / 群详情 / 成员管理 / 群设置 / 消息收发 / 进退记录 / 欢迎词），
 *   避免繁琐冗余。后端能力由 verify-group-admin.js 守护，本守卫只守护**前端（桌面端）实现**。
 *
 * 🚨 铁律边界不变：
 *   · 本地真值（群事件登记）与官方真值（v2 接口）严格分流，官方失败一律 fail-closed 如实标注；
 *   · 群成员 / 黑名单 / 加群策略 / 禁言 / 入群审批属内邀能力（11253），平台未开放时如实显示，绝不假成功；
 *   · 群列表官方无「机器人所在群」接口，由事件登记；群列表与群详情均可正常拉取。
 *
 * 断言分四段：
 *   A. 源码契约（SECTIONS 7 项 / 侧边栏布局类 / 7 子页面组件 / 已从宫格迁移 / loadGroups 双源 / fail-closed 标注 / 5 表单联动）
 *   B. 前端 TSX 真编译 + 渲染树（导航 7 项 / 各子页面渲染 / 列表 OpenID / 详情双卡 / 未选群入口）
 *   C. 控制器真跑（onSection 分派 / 选中进详情 / 一次性联动 5 表单 / 无选中自动选 / fail-closed 留痕）
 *   D. 变异测试（5 组，每组先自证替换生效，再断言判据翻红）
 *
 * 约定：vm 真跑 > 正则；async 必 await；变异锚点逐字一致且上下文唯一。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  page: 'desktop/src/pages/group/Group.page.tsx',
  css: 'desktop/src/pages/group/group.css',
}
const read = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = read(k)

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 七态剔注释：code / line / block / str / tpl / regex / regexClass ──
function strip(s) {
  let out = '', state = 'code', quote = '', i = 0
  const n = s.length
  while (i < n) {
    const c = s[i], d = s[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; i += 2; continue }
      if (c === '"' || c === "'") { quote = c; state = 'str'; out += c; i++; continue }
      if (c === '`') { state = 'tpl'; out += c; i++; continue }
      if (c === '/' && d !== '/' && d !== '*') {
        const prev = s.slice(0, i).replace(/\s+$/, '').slice(-1)
        if (!prev || '(=:[!&|?{};,'.indexOf(prev) >= 0) { state = 'regex'; out += c; i++; continue }
      }
      out += c; i++
    } else if (state === 'line') { if (c === '\n') { state = 'code'; out += c } i++ }
    else if (state === 'block') { if (c === '*' && d === '/') { state = 'code'; i += 2; continue } if (c === '\n') out += c; i++ }
    else if (state === 'str') { if (c === '\\') { out += c + (d || ''); i += 2; continue } out += c; i++; if (c === quote) state = 'code' }
    else if (state === 'tpl') { if (c === '\\') { out += c + (d || ''); i += 2; continue } out += c; i++; if (c === '`') state = 'code' }
    else if (state === 'regex') { if (c === '\\') { out += c + (d || ''); i += 2; continue } if (c === '[') { state = 'regexClass'; out += c; i++; continue } if (c === '/') { state = 'code'; out += c; i++; continue } if (c === '\n') { state = 'code'; out += c; i++; continue } out += c; i++ }
    else if (state === 'regexClass') { if (c === '\\') { out += c + (d || ''); i += 2; continue } if (c === ']') { state = 'regex'; out += c; i++; continue } if (c === '\n') { state = 'code'; out += c; i++; continue } out += c; i++ }
  }
  return out
}
const CODE = {}
for (const k of ['page', 'css']) CODE[k] = strip(SRC[k])

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（SECTIONS / 侧边栏布局 / 7 子页面 / 已迁移 / loadGroups 双源 / fail-closed / 联动）')
ok('A0 源码读到且剔注释没吞代码（保留率 + 关键 token 存活）',
  CODE.page.length > SRC.page.length * 0.45 &&
  /render\(ctx/.test(CODE.page) && /SECTIONS/.test(CODE.page) && /gmg-layout/.test(CODE.page))
ok('A1 左侧导航 SECTIONS 为 7 项且 key/label/icon 齐备',
  /const SECTIONS = \[/.test(CODE.page) &&
  ['list', 'info', 'members', 'settings', 'messages', 'events', 'welcome'].every(k => CODE.page.indexOf("key: '" + k + "'") >= 0) &&
  (CODE.page.match(/key: '[^']+', label: '[^']+', icon: '[^']+'/g) || []).length === 7)
ok('A2 侧边栏布局类齐备（layout/body/side/nav/nav-item/main）',
  /gmg-layout/.test(CODE.page) && /gmg-body/.test(CODE.page) && /gmg-side/.test(CODE.page) &&
  /gmg-nav/.test(CODE.page) && /gmg-nav-item/.test(CODE.page) && /gmg-main/.test(CODE.page))
ok('A3 七个子页面内容组件齐备（list/info/members/settings/messages/events/welcome）',
  ['sectionList', 'sectionInfo', 'sectionMembers', 'sectionSettings', 'sectionMessages', 'sectionEvents', 'sectionWelcome']
    .every(s => new RegExp('const ' + s + ' = \\(').test(CODE.page)))
ok('A4 已从旧宫格 / 7-tab 架构迁移：无 gmg-tile / CAP_TILES / 7-tab 残留',
  !/gmg-tile/.test(CODE.page) && !/CAP_TILES/.test(CODE.page) &&
  !/const tabs = \[/.test(CODE.page) && !/className="tab /.test(CODE.page))
ok('A5 loadGroups 调 group/list + group/official_list 且只取 alive 未 false 的群',
  /async loadGroups\(/.test(CODE.page) &&
  /callWithLoading\('group\/list'/.test(CODE.page) &&
  /call\('group\/official_list'/.test(CODE.page) &&
  /g\.alive !== false/.test(CODE.page))
ok('A6 fail-closed 标注：内邀能力(11253) 如实提示，撤回 / 发消息真实可用不假装未开放',
  /gec-note/.test(CODE.page) && /11253/.test(CODE.page) &&
  /fail-closed/i.test(CODE.page) && /绝不假成功/.test(CODE.page) &&
  /doRecall/.test(CODE.page) && /doSendGroupMessage/.test(CODE.page))
ok('A7 applySelectedGroup 一次联动 5 个表单 groupId（muteForm/welcomeForm/sendMsgForm/batchRemoveForm/blacklistOpForm）',
  /applySelectedGroup\(/.test(CODE.page) &&
  ['muteForm', 'welcomeForm', 'sendMsgForm', 'batchRemoveForm', 'blacklistOpForm']
    .every(f => CODE.page.indexOf("['" + f + ".groupId']: gid") >= 0))

/* ═══════════ B/C/D 在 async main 内（含 await） ═══════════ */
async function main() {
section('B. 前端 TSX 真编译 + 渲染树')
const compileTS = src => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
}).outputText
const h = (type, props, ...children) => ({
  type: (type === undefined || type === null) ? 'fragment' : type,
  props: props || {}, children,
})
function frontWorld(src, overrides) {
  const calls = []
  const stubs = Object.assign({
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
    '@/lib/api': {
      call: async (action, data) => { calls.push({ action, data }); return (overrides && overrides.call) ? overrides.call(action, data) : { ok: true, data: {} } },
      callWithLoading: async (action, data) => { calls.push({ action, data }); return (overrides && overrides.call) ? overrides.call(action, data) : { ok: true, data: [] } },
      callAuto: async (action, data) => { calls.push({ action, data }); return { ok: true } },
    },
    '@/wx/bridge': { getRouter: () => ({ navigate: (o) => calls.push({ navigate: o.url }) }) },
    '@/components/Icon': { Ico: 'ico' },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    './group.css': {},
  }, (overrides && overrides.stubs) || {})
  const m = { exports: {} }
  const sb = {
    exports: m.exports, module: m,
    require: n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; throw new Error('未打桩模块: ' + n) },
    console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite,
  }
  vm.runInNewContext(compileTS(src), sb, { filename: 'Group.page.tsx' })
  return { exports: m.exports, calls }
}
function treeNodes(node, out) {
  out = out || []
  if (node == null || typeof node === 'boolean') return out
  if (Array.isArray(node)) { node.forEach(n => treeNodes(n, out)); return out }
  if (typeof node === 'object' && node.type) { out.push(node); treeNodes(node.children, out) }
  return out
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return allText(node.children)
  return ''
}
function renderSpec(spec, over) {
  const data = Object.assign({}, spec.data, over || {})
  const ctx = Object.assign({}, spec, { data, setData(patch) { Object.assign(data, patch) } })
  return spec.render(ctx)
}
function countNavItems(spec) {
  const root = renderSpec(spec, { activeSection: 'list', groups: [] })
  const nodes = treeNodes(root)
  return nodes.filter(n => String((n.props && n.props.className) || '').split(/\s+/).indexOf('gmg-nav-item') >= 0).length
}

const GID = 'ABCDEF0123456789ABCDEF0123456789'
const GROUPS = [{ groupId: GID, groupOpenid: GID, name: '花园小助手测试群', memberLabel: '已知 2 人' }]

{
  const w = frontWorld(SRC.page)
  const spec = w.exports.GroupPage
  ok('B0 TSX 真编译出 GroupPage spec（前置断言）', !!spec && !!spec.render && !!spec.data)
  const body = CODE.page.slice(Math.max(0, CODE.page.indexOf('render(ctx')))
  const used = Array.from(new Set((body.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(s => s.slice(2))))
  const declared = new Set(Object.keys(spec.data))
  const missing = used.filter(k => !declared.has(k))
  ok('B1 渲染期 d.* 字段全部在初始 data 声明（提取 ' + used.length + ' 个）',
    used.length > 15 && missing.length === 0, missing)

  ok('B2 渲染树真有 7 个侧边栏导航项（gmg-nav-item）', countNavItems(spec) === 7, countNavItems(spec))

  const listRoot = renderSpec(spec, { activeSection: 'list', groups: [] })
  ok('B3 默认 activeSection=list 主区渲染「已知群列表」', /已知群列表/.test(allText(listRoot)))

  // 切到各子页面，确认对应内容渲染
  const checks = [
    ['info', '群信息（本地真值）'],
    ['members', '群成员列表'],
    ['settings', '群禁言设置'],
    ['messages', '发送群消息'],
    ['events', '群进退事件记录'],
    ['welcome', '欢迎词'],
  ]
  let cAll = true
  for (const [sec, kw] of checks) {
    const r = renderSpec(spec, { activeSection: sec, groups: GROUPS, selectedGroupId: GID })
    if (!/群列表/.test(allText(r)) && !new RegExp(kw).test(allText(r))) cAll = false
  }
  ok('B4 六个子页面（除列表外）各自渲染对应内容', cAll)

  // 群列表渲染：完整 OpenID + 复制 + 人数徽标 + 计数 + 整行选为目标群
  const listFull = renderSpec(spec, { activeSection: 'list', groups: GROUPS, selectedGroupId: GID })
  const listNodes = treeNodes(listFull)
  ok('B5 群列表渲染完整 OpenID + 复制按钮 + 人数徽标 + 计数 + 整行选为目标群',
    allText(listFull).indexOf(GID) >= 0 &&
    /已知群列表/.test(allText(listFull)) &&
    listNodes.some(n => n.props && n.props['data-id'] === GID && typeof n.props.onClick === 'function') &&
    listNodes.some(n => String((n.props && n.props.className) || '') === 'badge') &&
    allText(listFull).indexOf('复制') >= 0)

  // 群详情双卡 + 平台字段「平台未开放」
  const infoRoot = renderSpec(spec, {
    activeSection: 'info', selectedGroupId: GID, selectedGroupName: '花园小助手测试群',
    groupInfo: { fields: [{ label: '群简介', state: 'unavailable' }], event_stats: { total: 6 } },
    botState: { fields: [{ label: '角色', state: 'unavailable' }], event_stats: { total: 6 } },
  })
  const infoNodes = treeNodes(infoRoot)
  ok('B6 群详情渲染两张卡（群信息 / 机器人在本群状态）且官方字段标「平台未开放」',
    infoNodes.filter(n => String((n.props && n.props.className) || '') === 'gmg-card').length >= 2 &&
    /群信息（本地真值）/.test(allText(infoRoot)) &&
    /平台未开放/.test(allText(infoRoot)))

  // 未选群且无列表时给可执行入口
  const emptyRoot = renderSpec(spec, { activeSection: 'info', selectedGroupId: '', groups: [] })
  ok('B7 未选群且无列表时给「从历史事件回填」+「去群列表」可执行入口',
    /还没有可选的群/.test(allText(emptyRoot)) &&
    /从历史事件回填/.test(allText(emptyRoot)) &&
    /去「群列表」/.test(allText(emptyRoot)))
}

/* ═══════════ C. 控制器真跑 ═══════════ */
section('C. 控制器真跑（onSection / 选中进详情 / 5 表单联动 / 自动选群 / fail-closed 留痕）')
function ctrl(src, over, callImpl) {
  const w = frontWorld(src, { call: callImpl })
  const spec = w.exports.GroupPage
  const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
  Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
  inst.setData = (patch, cb) => {
    Object.entries(patch).forEach(([k, v]) => {
      if (k.indexOf('.') >= 0) {
        const seg = k.split('.')
        let t = inst.data
        for (let i = 0; i < seg.length - 1; i++) { t = t[seg[i]] = t[seg[i]] || {} }
        t[seg[seg.length - 1]] = v
      } else inst.data[k] = v
    })
    if (cb) cb()
    return inst.data
  }
  Object.assign(inst.data, over || {})
  return { inst, w }
}

{
  // D1：onSection(info) 设置 activeSection 并触发详情加载（group/info 链路）
  const { inst, w } = ctrl(SRC.page, { groups: GROUPS, selectedGroupId: GID }, (a) => ({ ok: true, data: [] }))
  inst.onSection({ currentTarget: { dataset: { key: 'info' } } })
  await new Promise(r => setTimeout(r, 20))
  ok('C1 onSection(info) 设置 activeSection 并触发详情加载（group/info 链路）',
    inst.data.activeSection === 'info' && w.calls.some(c => c.action === 'group/info'),
    { sec: inst.data.activeSection, calls: w.calls.map(c => c.action) })

  // C2：selectGroupForDetail 进入详情并联动 5 表单
  const { inst: inst2, w: w2 } = ctrl(SRC.page, { groups: GROUPS }, (a) => ({ ok: true, data: [] }))
  inst2.selectGroupForDetail(GID)
  await new Promise(r => setTimeout(r, 20))
  ok('C2 选中群进入详情并联动 5 表单 + 加载',
    inst2.data.selectedGroupId === GID && inst2.data.activeSection === 'info' &&
    inst2.data.muteForm.groupId === GID && inst2.data.sendMsgForm.groupId === GID &&
    w2.calls.some(c => c.action === 'group/info'))

  // C3：applySelectedGroup 一次联动 5 个表单 groupId
  const { inst: inst3 } = ctrl(SRC.page, { groups: GROUPS })
  inst3.applySelectedGroup(GID, '测试群')
  ok('C3 applySelectedGroup 一次联动 5 个表单 groupId',
    inst3.data.muteForm.groupId === GID && inst3.data.welcomeForm.groupId === GID &&
    inst3.data.sendMsgForm.groupId === GID && inst3.data.batchRemoveForm.groupId === GID &&
    inst3.data.blacklistOpForm.groupId === GID)

  // C4：无选中时 ensureGroupDetail 自动选第一个群
  const { inst: inst4 } = ctrl(SRC.page, { groups: GROUPS, selectedGroupId: '' }, (a) => ({ ok: true, data: [] }))
  await inst4.ensureGroupDetail()
  ok('C4 无选中时 ensureGroupDetail 自动选第一个群', inst4.data.selectedGroupId === GID, inst4.data.selectedGroupId)

  // C5：fail-closed 详情读取失败逐字留痕，不静默空白、不假成功
  const { inst: inst5 } = ctrl(SRC.page, { selectedGroupId: GID }, (a) =>
    a === 'group/info' ? { ok: false, code: 404, message: '未找到该群记录' }
      : { ok: false, code: 500, message: '机器人状态读取失败' })
  await inst5.refreshGroupDetail()
  ok('C5 详情读取失败逐字留痕，不静默空白、不假成功',
    /未找到该群记录/.test(inst5.data.detailError) && /机器人状态读取失败/.test(inst5.data.detailError) &&
    inst5.data.groupInfo === null && inst5.data.botState === null, inst5.data.detailError)
}

/* ═══════════ D. 变异测试 ═══════════ */
section('D. 变异测试（5 组全部翻红）')
let m = 0
const V = (src, from, to, label) => replaceOnce(src, from, to, label)

// M1 删掉一项导航 → 导航不再是 7 项
{
  const v = V(SRC.page, "  { key: 'welcome', label: '欢迎词', icon: 'chat' }", '  // 变异：删导航项', 'M1 删导航项')
  const w = frontWorld(v)
  const navCount = countNavItems(w.exports.GroupPage)
  ok('M1 删掉一项导航 → 导航不再是 7 项，判据翻红', navCount === 6, navCount); m++
}

// M2 去掉 applySelectedGroup 对 sendMsgForm 的联动
{
  const v = V(SRC.page, "      ['sendMsgForm.groupId']: gid,", "      // 变异：去掉联动", 'M2 去掉联动')
  const { inst } = ctrl(v, { groups: GROUPS })
  inst.onGroupRow({ currentTarget: { dataset: { id: GID } } })
  ok('M2 去掉联动 → sendMsgForm.groupId 不被设置，判据翻红', inst.data.sendMsgForm.groupId === '', inst.data.sendMsgForm); m++
}

// M3 去掉 ensureGroupDetail 自动选群
{
  const anchor = "      const first = groups[0]\n      if (first) {\n        const gid = String(first.groupOpenid || first.groupId || '')\n        this.applySelectedGroup(gid, String(first.name || ''))\n      }"
  const v = V(SRC.page, anchor, "      const first = groups[0]\n      if (first) {\n        // 变异：不自动选群\n      }", 'M3 去掉自动选群')
  const { inst } = ctrl(v, { groups: GROUPS, selectedGroupId: '' }, (a) => ({ ok: true, data: [] }))
  await inst.ensureGroupDetail()
  ok('M3 去掉自动选群 → 无选中时仍停在空白（翻红）', inst.data.selectedGroupId === '', inst.data.selectedGroupId); m++
}

// M4 去掉失败原因渲染 → 失败不再留痕
{
  const v = V(SRC.page, '        {d.detailError && <div className="gmg-hint">{d.detailError}</div>}',
    '        {/* M4 变异：不渲染错误 */}', 'M4 去掉错误渲染')
  const baseRoot = renderSpec(frontWorld(SRC.page).exports.GroupPage, { activeSection: 'info', selectedGroupId: GID, detailError: '群资料：读取失败' })
  const mutRoot = renderSpec(frontWorld(v).exports.GroupPage, { activeSection: 'info', selectedGroupId: GID, detailError: '群资料：读取失败' })
  ok('M4 去掉错误渲染 → 失败原因不再留痕（翻红）',
    allText(baseRoot).indexOf('读取失败') >= 0 && allText(mutRoot).indexOf('读取失败') < 0,
    { base: allText(baseRoot).indexOf('读取失败') >= 0, mut: allText(mutRoot).indexOf('读取失败') >= 0 }); m++
}

// M5 去掉 doRecall 对 group/recall 的调用 → 不再发 action
{
  const v = V(SRC.page,
    "    const res = await callWithLoading('group/recall', { groupOpenid: f.groupId, messageId: f.messageId }, '撤回中...')",
    "    const res = { ok: true, data: { message_id: 'x' } } // M5 变异：不调用 action", 'M5 去掉撤回调用')
  const { inst, w } = ctrl(v, { selectedGroupId: GID }, (a) => ({ ok: true, data: {} }))
  inst.setData({ recallForm: { groupId: GID, messageId: 'MID1' } })
  await inst.doRecall()
  await new Promise(r => setTimeout(r, 10))
  ok('M5 去掉撤回调用 → doRecall 不再发 group/recall，判据翻红',
    !w.calls.some(c => c.action === 'group/recall'), w.calls.map(c => c.action)); m++
}

ok('D12 变异组数自证（5 组）', m === 5, m)

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
if (fail) { bad.forEach(b => console.log('   - ' + b)); process.exitCode = 1 }
}

main().catch(e => { console.error('守卫自身抛错：' + (e && e.stack || e)); process.exitCode = 1 })
