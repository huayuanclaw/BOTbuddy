/**
 * verify-commands-panel.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P1 命令库对齐 QQ 平台「指令面板」规范（2026-10-20，走查报告 P1 项）。
 *
 * 背景：pages/commands 命令库配置的命令原先只存在本地 DB，无法一键变成 QQ 端
 * 「真能用」的指令面板；且无平台规范校验（名称≤8字/总数≤24/常用前置），
 * 超限命令下发后会被平台截断或看不到 ⇒「看似配了其实没用」。
 * 本次：① addCmd 达 24 上限硬门；② saveCmd 名称>8 字明确确认（不静默截断）；
 * ③ 指令面板预览弹层（置顶=常用前置、超限标红、24 计数）；④ pushPanelToQQ
 * 经 panel/set 下发（云端 _syncPanelsToQQ → QQ 官方 /v2/panels）。
 *
 * 验证方式：
 *   A. 静态：平台常量（8/24/4 场景）+ data 字段齐备。
 *   B. 校验点：addCmd 24 上限门存在；saveCmd 名称>8 走确认（取消即 return）。
 *   C. vm 真跑：_buildPanelItems 过滤停用/置顶排序/over 标记；
 *      togglePanelPin 增删；pushPanelToQQ 五场景（正常下发/超24阻止/
 *      over确认取消/over确认下发/失败toast）。
 *   D. wxml/wxss：入口按钮 + 弹层类定义 + 场景 picker 数据源。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const CMDS_JS = path.join(ROOT, 'pages/commands/commands.js')
const CMDS_WXML = path.join(ROOT, 'pages/commands/commands.wxml')
const CMDS_WXSS = path.join(ROOT, 'pages/commands/commands.wxss')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 提取函数体（大括号配平，前置否定 [^\w.$] 防误匹配 xxxPushPanelToQQ 之类）
function extractFnBody(src, name) {
  const re = new RegExp('[^\\w.$]' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

const js = fs.readFileSync(CMDS_JS, 'utf8')
const wxml = fs.readFileSync(CMDS_WXML, 'utf8')
const wxss = fs.readFileSync(CMDS_WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 静态：平台常量 + data 字段')
assert(/const QQ_PANEL_NAME_MAX = 8\b/.test(js), 'QQ_PANEL_NAME_MAX = 8（平台指令名称上限）')
assert(/const QQ_PANEL_TOTAL_MAX = 24\b/.test(js), 'QQ_PANEL_TOTAL_MAX = 24（平台指令数量上限）')
assert(/const QQ_PANEL_SCENES = \[\s*\{ key: 'group'/ .test(js), 'QQ_PANEL_SCENES 含 group 场景（默认群聊）')
const sceneKeys = (js.match(/\{ key: '(c2c|group|channel|dm)', name: '[^']+' \}/g) || [])
assert(sceneKeys.length === 4, 'QQ_PANEL_SCENES 四场景齐全（c2c/group/channel/dm，实际 ' + sceneKeys.length + '）')
;['panelPreviewVisible', 'panelSceneIdx', 'panelSortPinned', 'panelItems', 'panelOverCount', 'panelPushing'].forEach(f => {
  assert(new RegExp(f + ':').test(js), 'data 含 ' + f)
})
assert(/QQ_PANEL_SCENES: QQ_PANEL_SCENES/.test(js), 'data 暴露 QQ_PANEL_SCENES 给 wxml picker（range 必须来自 data，否则下拉为空）')
assert(/QQ_PANEL_NAME_MAX: QQ_PANEL_NAME_MAX/.test(js) && /QQ_PANEL_TOTAL_MAX: QQ_PANEL_TOTAL_MAX/.test(js),
  'data 暴露两个上限常量给 wxml 文案（计数/警示随规范走，不写死数字）')

// ═══════════════════════════════════════════════════════════════
console.log('B. 校验点：24 上限门 + 8 字确认')
const addBody = extractFnBody(js, 'addCmd')
assert(!!addBody, 'addCmd() 可提取')
if (addBody) {
  // 精确邻接断言：必须真是「cmdCustomTotal >= QQ_PANEL_TOTAL_MAX」的比较。
  // （松断言会被 modal 文案里的 QQ_PANEL_TOTAL_MAX 掩护 —— 变异测试 M1 教训；
  //   源码括号必须转义，否则 `(` 变成捕获组、源码的 `)` 无人消费 ⇒ 恒不匹配）
  assert(/\(this\.data\.cmdCustomTotal \|\| 0\)\s*>=\s*QQ_PANEL_TOTAL_MAX/.test(addBody),
    'addCmd 含 24 上限门（cmdCustomTotal >= QQ_PANEL_TOTAL_MAX 精确比较，非文案提及）')
  assert(/showModal/.test(addBody) && /return/.test(addBody),
    'addCmd 达上限时弹说明并 return（不打开编辑器；不停用/删除就腾不出位）')
}
const saveBody = extractFnBody(js, 'saveCmd')
assert(!!saveBody, 'saveCmd() 可提取')
if (saveBody) {
  assert(/QQ_PANEL_NAME_MAX/.test(saveBody),
    'saveCmd 含 8 字名称校验（对照平台规范）')
  assert(/仍要保存/.test(saveBody),
    'saveCmd 超长名称走「仍要保存」确认（不静默截断、不硬拒挡住存量编辑）')
  assert(/if \(!goOn\) return/.test(saveBody),
    'saveCmd 确认取消即 return（取消就不落库）')
}

// ═══════════════════════════════════════════════════════════════
console.log('C. vm 真跑：面板构建 / 置顶 / 下发')

// ── C1: _buildPanelItems ──
const buildBody = extractFnBody(js, '_buildPanelItems')
assert(!!buildBody, '_buildPanelItems() 可提取')
if (buildBody) {
  const fn = vm.runInNewContext('(function () ' + buildBody + ')', { QQ_PANEL_NAME_MAX: 8, QQ_PANEL_TOTAL_MAX: 24 })
  // 数据：模块A启用(含1启用1停用命令)、模块B停用（整模块不入）、模块C启用(含超长名)
  const ctx = {
    _cmdRaw: [
      { id: 'a', enabled: true, commands: [
        { name: 'help', description: '帮助', enabled: true },
        { name: 'offcmd', description: '停用命令', enabled: false }
      ] },
      { id: 'b', enabled: false, commands: [{ name: 'hidden', description: '停用模块', enabled: true }] },
      { id: 'c', enabled: true, commands: [{ name: '这是一个超级长的命令名', description: '超长', enabled: true }] }
    ],
    data: { panelSortPinned: [] }
  }
  const items = fn.call(ctx)
  assert(Array.isArray(items) && items.length === 2,
    'vm 真跑：停用命令/停用模块被过滤（只剩 help + 超长名 2 项，实际 ' + (items || []).length + '）')
  assert(items.every(i => i.name !== 'offcmd' && i.name !== 'hidden'), 'vm 真跑：offcmd/hidden 确实不在结果中')
  assert(items[0].over === false && items[1].over === true,
    'vm 真跑：over 标记正确（help 4字不超、这是一个超级长的命令名 11字超 8）')

  // 置顶排序：pinned 的沉底项应排最前
  const ctx2 = {
    _cmdRaw: [
      { id: 'a', enabled: true, commands: [
        { name: 'aaa', description: '', enabled: true },
        { name: 'zzz', description: '', enabled: true }
      ] }
    ],
    data: { panelSortPinned: ['zzz'] }
  }
  const items2 = fn.call(ctx2)
  assert(items2[0].name === 'zzz' && items2[1].name === 'aaa',
    'vm 真跑：置顶项排最前（常用前置；目录序 zzz 本在 aaa 后）')
}

// ── C2: togglePanelPin ──
const pinBody = extractFnBody(js, 'togglePanelPin')
assert(!!pinBody, 'togglePanelPin() 可提取')
if (pinBody) {
  const pinFn = vm.runInNewContext('(function (e) ' + pinBody + ')', { QQ_PANEL_NAME_MAX: 8, QQ_PANEL_TOTAL_MAX: 24 })
  // togglePanelPin 内部会调 this._buildPanelItems() ⇒ ctx 必须挂真实构建函数
  const buildFn = vm.runInNewContext('(function () ' + buildBody + ')', { QQ_PANEL_NAME_MAX: 8, QQ_PANEL_TOTAL_MAX: 24 })
  const makeCtx = (pinned) => {
    const sd = {}
    return {
      data: { panelSortPinned: pinned, panelItems: [], panelOverCount: 0 },
      _cmdRaw: [{ id: 'a', enabled: true, commands: [{ name: 'help', description: '', enabled: true }] }],
      _buildPanelItems: buildFn,
      setData(patch) { Object.assign(sd, patch); Object.assign(this.data, patch) }
    }
  }
  const c1 = makeCtx([])
  pinFn.call(c1, { currentTarget: { dataset: { name: 'help' } } })
  assert(c1.data.panelSortPinned.indexOf('help') >= 0, 'vm 真跑：pin 加入集合（help 置顶）')
  const c2 = makeCtx(['help'])
  pinFn.call(c2, { currentTarget: { dataset: { name: 'help' } } })
  assert(c2.data.panelSortPinned.indexOf('help') < 0, 'vm 真跑：再点取消置顶（集合移除）')
  const c3 = makeCtx([])
  pinFn.call(c3, { currentTarget: { dataset: {} } })
  assert(c3.data.panelSortPinned.length === 0, 'vm 真跑：无 name 事件不崩（防空 dataset）')
}

// ── C3: pushPanelToQQ ──
// ⚠️ 整段包 async IIFE：CJS 顶层写 await 会被 Node 模块探测误判成 ESM（require 全失效），
//    这是本项目守卫的固定写法（vm 真跑 async 方法的场景都走这里）。
;(async () => {
const pushBody = extractFnBody(js, 'pushPanelToQQ')
assert(!!pushBody, 'pushPanelToQQ() 可提取')
if (pushBody) {
  const SCENES = [
    { key: 'group', name: '群聊' }, { key: 'c2c', name: '单聊' },
    { key: 'channel', name: '频道' }, { key: 'dm', name: '频道私信' }
  ]
  const mkItems = (n, over) => {
    const arr = []
    for (let i = 0; i < n; i++) {
      const name = over ? '超长命令名号码' + i : 'cmd' + i
      arr.push({ name, desc: '说明' + i, nameLen: name.length, over: !!over, pinned: false })
    }
    return arr
  }
  const run = async (opts) => {
    const calls = { callAuto: [], showModal: [], showToast: [], setData: [] }
    const sandbox = {
      QQ_PANEL_SCENES: SCENES,
      QQ_PANEL_TOTAL_MAX: 24,
      QQ_PANEL_NAME_MAX: 8,
      api: { callAuto: (a, d, t) => { calls.callAuto.push({ action: a, data: d, title: t }); return Promise.resolve(opts.apiRes || { ok: true }) } },
      wx: {
        showModal(o) { calls.showModal.push(o); if (o.success) o.success({ confirm: opts.confirm !== false }) },
        showToast(o) { calls.showToast.push(o) }
      }
    }
    const ctx = {
      data: {
        panelPushing: false, panelSceneIdx: opts.sceneIdx || 0,
        panelItems: opts.items, panelOverCount: (opts.items || []).filter(i => i.over).length
      },
      setData(patch) { calls.setData.push(patch); Object.assign(this.data, patch) }
    }
    const fn = vm.runInNewContext('(async function () ' + pushBody + ')', sandbox)
    await fn.call(ctx)
    return calls
  }

  // 场景 1：正常下发（2 条无超限）→ panel/set 正确入参 + 成功 modal + 关弹层
  {
    const calls = await run({ items: mkItems(2, false) })
    assert(calls.callAuto.length === 1 && calls.callAuto[0].action === 'panel/set',
      'vm 真跑：正常下发调 panel/set（复用云端 _syncPanelsToQQ 链路）')
    assert(calls.callAuto[0].data.scene === 'group', 'vm 真跑：默认场景 group（群聊）')
    assert(Array.isArray(calls.callAuto[0].data.panels) && calls.callAuto[0].data.panels.length === 2,
      'vm 真跑：panels 载荷 2 条（name/desc/type/onlyAdmin 本地格式）')
    assert(calls.callAuto[0].data.panels[0].type === 'command',
      'vm 真跑：面板项 type=command（云端 _qqPanelItems 映射官方 items）')
    const lastModal = calls.showModal[calls.showModal.length - 1]
    assert(!!lastModal && /已下发到 QQ 指令面板/.test(lastModal.title || ''),
      'vm 真跑：下发成功弹确认（告知用户在 QQ 重开对话可见）')
    assert(calls.setData.some(p => p.panelPreviewVisible === false),
      'vm 真跑：成功后关闭预览弹层')
  }
  // 场景 2：超 24 条 → 阻止下发，api 零调用
  {
    const calls = await run({ items: mkItems(25, false) })
    assert(calls.callAuto.length === 0, 'vm 真跑：超过 24 条上限 ⇒ 不调用 panel/set（平台硬上限）')
    assert(calls.showModal.some(m => /超出平台上限/.test(m.title || '')), 'vm 真跑：超出上限有明确说明')
  }
  // 场景 3：有超限项但用户取消 → 不下发
  {
    const calls = await run({ items: mkItems(2, true), confirm: false })
    assert(calls.callAuto.length === 0, 'vm 真跑：超限确认选「返回修改」⇒ 不下发')
  }
  // 场景 4：有超限项但用户确认 → 仍下发
  {
    const calls = await run({ items: mkItems(2, true), confirm: true })
    assert(calls.callAuto.length === 1, 'vm 真跑：超限确认选「仍要下发」⇒ 放行（截断后果已告知）')
  }
  // 场景 5：api 失败 → toast 兜底不静默
  {
    const calls = await run({ items: mkItems(1, false), apiRes: { ok: false, message: '平台同步失败' } })
    assert(calls.showToast.some(t => /平台同步失败/.test(t.title || '')),
      'vm 真跑：下发失败弹 toast（不静默）')
    assert(!calls.setData.some(p => p.panelPreviewVisible === false),
      'vm 真跑：失败不关弹层（主人可改后重试）')
  }
  // 场景 7：切换场景下标 → 下发用所选场景（防「永远 group」的假选择器）
  {
    const calls = await run({ items: mkItems(1, false), sceneIdx: 2 })
    assert(calls.callAuto.length === 1 && calls.callAuto[0].data.scene === 'channel',
      'vm 真跑：sceneIdx=2 ⇒ 下发场景 channel（picker 选择真生效，不是摆设）')
  }
  // 场景 8：空 items → 早退
  {
    const calls = await run({ items: [] })
    assert(calls.callAuto.length === 0 && calls.showToast.some(t => /没有可下发/.test(t.title || '')),
      'vm 真跑：空面板 toast 提示且不调 api')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('D. wxml/wxss：入口按钮 + 弹层类定义')
assert(/bindtap="openPanelPreview"/.test(wxml) && /📋 指令面板/.test(wxml),
  'wxml 命令库标题区有「📋 指令面板」入口按钮（锚在元素自身标签）')
assert(/bindtap="pushPanelToQQ"/.test(wxml), 'wxml 弹层有「下发到 QQ」按钮')
assert(/catchtap="togglePanelPin"/.test(wxml), 'wxml 每条指令有置顶按钮（常用前置；catchtap 防冒泡触发 mask 关闭）')
assert(/range="{{QQ_PANEL_SCENES}}"/.test(wxml), 'wxml 场景 picker 的 range 来自 data.QQ_PANEL_SCENES（防下拉为空）')
assert(/bindchange="onPanelScene"/.test(wxml), 'wxml 场景 picker 绑定 onPanelScene')
assert(/panelItems\.length > QQ_PANEL_TOTAL_MAX/.test(wxml),
  'wxml 超 24 条时有醒目警示（计数标红类 panel-count-over）')
;['panel-meta-row', 'panel-scene-pill', 'panel-count', 'panel-count-over', 'panel-warn',
  'panel-list', 'panel-item', 'panel-item-over', 'panel-item-pin', 'panel-item-pin-on',
  'panel-item-main', 'panel-item-head', 'panel-item-idx', 'panel-item-name', 'panel-item-badge',
  'panel-item-desc'].forEach(cls => {
  assert(new RegExp('\\.' + cls + '\\s*\\{').test(wxss), 'commands.wxss 定义 .' + cls + '（wxml 类必真在 wxss 定义）')
})

console.log('')
if (failures === 0) { console.log('✅ verify-commands-panel: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-commands-panel: ' + failures + ' 项失败'); process.exit(1) }
})()
