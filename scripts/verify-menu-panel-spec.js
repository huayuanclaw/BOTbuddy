/**
 * verify-menu-panel-spec.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P1 菜单页对齐 QQ「服务配置/指令面板」规范（2026-10-20，走查报告 P1 项）。
 *
 * 背景：pages/menu 指令面板原先 ① 场景选择器裸露 c2c/group 原始 key；② 面板 JSON
 * 提交无任何校验（名称≤32/说明≤90/≤20项/link须http(s)，超限被云端 _qqPanelItems
 * 静默截断 ⇒「发了才发现 QQ 端显示不完整」）；③ 服务类(link)/指令类(command)
 * 无区分无说明；④ 无一键生成平台配置 JSON 预览。
 * 本次：场景中文标签 + _validatePanels 强制校验（submit/createDefault 双接入）+
 * 平台 items 载荷预览 + 类型与规范说明磁贴。
 *
 * 验证方式：
 *   A. 静态：四场景常量（key+name）+ 平台阈值（32/90/20）+ data 字段。
 *   B. vm 真跑 _validatePanels 六场景：合法/空/超20/名超32/说明超90/link非http。
 *   C. vm 真跑 previewPanelPayload：默认面板生成官方 items 载荷（含场景/计数/
 *      类型映射）；编辑器坏 JSON 走 error 不崩；校验失败不产出载荷。
 *   D. wxml：场景 picker 友好标签 + 磁贴 2 列整数行 + 预览区块绑定 +
 *      submit/createDefault 真接入校验（防「方法写了却没接」）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const MENU_JS = path.join(ROOT, 'pages/menu/menu.js')
const MENU_WXML = path.join(ROOT, 'pages/menu/menu.wxml')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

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

// 提取 const 常量数组/标量的值（用于 vm 沙箱补全模块级依赖）
function extractConst(src, name) {
  const re = new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\n\\])')
  const m = re.exec(src)
  if (!m) return null
  try { return vm.runInNewContext('(' + m[1] + ')') } catch (_) { return null }
}

const js = fs.readFileSync(MENU_JS, 'utf8')
const wxml = fs.readFileSync(MENU_WXML, 'utf8')

const SCENES = extractConst(js, 'PANEL_SCENES') || []
const DEFAULT_PANELS = extractConst(js, 'DEFAULT_PANELS') || []

// ═══════════════════════════════════════════════════════════════
console.log('A. 静态：四场景常量 + 平台阈值 + data 字段')
assert(SCENES.length === 4, 'PANEL_SCENES 四场景（实际 ' + SCENES.length + '）')
;['c2c', 'group', 'channel', 'dm'].forEach(k => {
  assert(SCENES.some(s => s.key === k), '场景含 ' + k)
})
;['单聊', '群聊', '频道', '频道私信'].forEach(n => {
  assert(SCENES.some(s => s.name === n), '场景中文名含「' + n + '」（不再裸露原始 key）')
})
assert(/const PANEL_NAME_MAX = 32\b/.test(js), 'PANEL_NAME_MAX = 32（对齐云端 _qqPanelItems name.slice(0,32)）')
assert(/const PANEL_DESC_MAX = 90\b/.test(js), 'PANEL_DESC_MAX = 90（对齐 desc.slice(0,90)）')
assert(/const PANEL_TOTAL_MAX = 20\b/.test(js), 'PANEL_TOTAL_MAX = 20（卡片标题「最多 20 个」同源）')
assert(/panelSceneLabels:/.test(js), 'data 含 panelSceneLabels（picker 友好名 range）')
assert(/panelPreviewText:/.test(js), 'data 含 panelPreviewText（平台配置预览）')

// ═══════════════════════════════════════════════════════════════
console.log('B. vm 真跑 _validatePanels 六场景')
const valBody = extractFnBody(js, '_validatePanels')
assert(!!valBody, '_validatePanels() 可提取')
if (valBody) {
  const fn = vm.runInNewContext('(function (panels) ' + valBody + ')', {
    PANEL_NAME_MAX: 32, PANEL_DESC_MAX: 90, PANEL_TOTAL_MAX: 20
  })
  assert(fn([{ type: 'command', name: '签到', desc: '每日签到' }]) === '', '合法面板通过（空错误串）')
  assert(fn([]) !== '', '空数组被拒')
  const many = []
  for (let i = 0; i < 21; i++) many.push({ type: 'command', name: 'c' + i, desc: 'd' })
  assert(/20/.test(fn(many)), '超过 20 项被拒（提示含上限 20）')
  assert(fn([{ type: 'command', name: 'x'.repeat(33), desc: 'd' }]) !== '', '名称 33 字被拒（>32）')
  assert(fn([{ type: 'command', name: 'ok', desc: 'd'.repeat(91) }]) !== '', '说明 91 字被拒（>90）')
  assert(fn([{ type: 'link', name: '官网', link: 'ftp://x' }]) !== '', '服务类 link 非 http(s) 被拒')
  assert(fn([{ type: 'link', name: '官网', link: 'https://example.com' }]) === '', '服务类合法 https link 通过')
  assert(fn([{ type: 'command', name: '', desc: 'd' }]) !== '', '空名称被拒')
}

// ═══════════════════════════════════════════════════════════════
console.log('C. vm 真跑 previewPanelPayload（官方 items 载荷）')
const prevBody = extractFnBody(js, 'previewPanelPayload')
const sceneNameBody = extractFnBody(js, '_sceneName')
assert(!!prevBody, 'previewPanelPayload() 可提取')
assert(!!sceneNameBody, '_sceneName() 可提取（C 组必须用页面真实实现，不能手写桩——变异测试 M11 教训）')
if (prevBody && DEFAULT_PANELS.length && sceneNameBody) {
  const realSceneName = vm.runInNewContext('(function () ' + sceneNameBody + ')', { PANEL_SCENES: SCENES })
  const run = (opts) => {
    const sd = {}
    const results = []
    const sandbox = {
      DEFAULT_PANELS,
      PANEL_NAME_MAX: 32, PANEL_DESC_MAX: 90, PANEL_TOTAL_MAX: 20,
      PANEL_SCENES: SCENES
    }
    const ctx = {
      data: { panelJsonText: opts.jsonText || '', panelScene: opts.scene || 'group', panelPreviewText: '' },
      // 接入页面真实 _sceneName（改坏页面实现 ⇒ 本测试立即红）
      _sceneName: realSceneName,
      _validatePanels: vm.runInNewContext('(function (panels) ' + valBody + ')',
        { PANEL_NAME_MAX: 32, PANEL_DESC_MAX: 90, PANEL_TOTAL_MAX: 20 }),
      showResult(t, ty, lines) { results.push({ t, ty, lines }) },
      setData(patch) { Object.assign(sd, patch); Object.assign(this.data, patch) }
    }
    const fn = vm.runInNewContext('(function () ' + prevBody + ')', sandbox)
    fn.call(ctx)
    return { sd, results, data: ctx.data }
  }
  // 场景 1：默认面板 → 生成官方载荷（scene + items + 类型计数）
  {
    const r = run({ scene: 'group' })
    assert(r.data.panelPreviewText.length > 0, '默认面板 ⇒ 产出 panelPreviewText')
    assert(/场景：群聊（group）/.test(r.data.panelPreviewText), '载荷含场景中文名 + 原始 key')
    assert(/─ 将下发到 QQ \/v2\/panels 的 items ─/.test(r.data.panelPreviewText), '载荷标明官方 items 格式')
    assert(/指令类 7 \/ 服务类 0/.test(r.data.panelPreviewText), '载荷含类型计数（默认面板 7 指令类 0 服务类）')
    // items 结构与云端 _qqPanelItems 输出一致：type/name/desc/only_admin
    const m = r.data.panelPreviewText.match(/\{[\s\S]*"scene"[\s\S]*\}/)
    assert(!!m, '载荷含 JSON 体')
    if (m) {
      const payload = JSON.parse(m[0])
      assert(payload.scene === 'group' && Array.isArray(payload.items) && payload.items.length === 7,
        'JSON 载荷可解析：scene=group + 7 个 items')
      assert(payload.items.every(i => i.type === 'command' && i.name && typeof i.only_admin === 'boolean'),
        'items 结构与云端 _qqPanelItems 一致（type/name/desc/only_admin）')
      assert(payload.items.every(i => !('link' in i)), '指令类项不带 link 字段（与云端映射一致）')
    }
  }
  // 场景 2：编辑器含服务类项 → link 字段进载荷 + 计数区分
  {
    const r = run({ jsonText: JSON.stringify([{ type: 'link', name: '官网', desc: '官方网站', link: 'https://example.com' }]) })
    const m = r.data.panelPreviewText.match(/\{[\s\S]*"scene"[\s\S]*\}/)
    assert(!!m, '服务类面板 ⇒ 产出载荷')
    if (m) {
      const payload = JSON.parse(m[0])
      assert(payload.items[0].type === 'link' && payload.items[0].link === 'https://example.com',
        '服务类项带 link 字段进官方载荷')
    }
    assert(/指令类 0 \/ 服务类 1/.test(r.data.panelPreviewText), '类型计数正确区分（0 指令 / 1 服务）')
  }
  // 场景 3：编辑器坏 JSON → error 不崩、不产出载荷
  {
    const r = run({ jsonText: '{bad json' })
    assert(r.data.panelPreviewText === '', '坏 JSON 不产出载荷')
    assert(r.results.some(x => x.ty === 'error'), '坏 JSON 走 error 结果面板（不静默）')
  }
  // 场景 4：校验失败（超20项）→ error、不产出载荷
  {
    const many = []
    for (let i = 0; i < 21; i++) many.push({ type: 'command', name: 'c' + i, desc: 'd' })
    const r = run({ jsonText: JSON.stringify(many) })
    assert(r.data.panelPreviewText === '', '超 20 项不产出载荷（先拦后发）')
    assert(r.results.some(x => x.ty === 'error' && /20/.test(x.lines[0] || '')), '超限 error 提示含上限')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('D. wxml：友好场景标签 + 磁贴纪律 + 预览区块 + 校验真接入')
assert(/range="{{panelSceneLabels}}"/.test(wxml), '场景 picker range 用 panelSceneLabels（友好中文名）')
assert(/panelSceneLabels\[util\.indexOf\(panelScenes, panelScene\)\]/.test(wxml),
  'picker 显示区回显中文标签（按 panelScenes 下标取 label）')
// 磁贴纪律：panel Tab 的 tab-cell 必须与 2 列成整数倍
// ⚠️ 锚点用区块注释「② 指令面板」而非 activeTab==='panel'——后者会先命中 Tab 切换
//    按钮（line 18），把菜单 Tab 的磁贴也算进来（实测 12 ≠ 6 的教训）。
const panelTabStart = wxml.indexOf('② 指令面板')
assert(panelTabStart > 0, '自证：wxml 含「② 指令面板」区块注释锚点（防切片起点错误恒绿）')
const panelTabWxml = wxml.slice(panelTabStart)
const tileCount = (panelTabWxml.match(/class="tab-cell"/g) || []).length
assert(tileCount === 6 && tileCount % 2 === 0,
  'panel Tab 磁贴 6 个（2列×3行，实际 ' + tileCount + '；P1 从 4 增到 6 保持整数行）')
assert(/bindtap="previewPanelPayload"/.test(wxml), 'wxml 有「平台配置预览」磁贴（锚在元素自身标签）')
assert(/bindtap="showTypeGuide"/.test(wxml), 'wxml 有「类型与规范」磁贴')
assert(/bindtap="copyPanelPreview"/.test(wxml) && /bindtap="closePanelPreview"/.test(wxml),
  '预览区块有复制/关闭按钮')
assert(/wx:if="{{panelPreviewText && !panelJsonText}}"/.test(wxml),
  '预览区块渲染条件与 JSON 编辑器互斥（不会两块同时占位）')
// 校验真接入流程（防「方法写了却没接」——本项目铁律）
const submitBody = extractFnBody(js, 'submitPanelJson')
assert(!!submitBody && /_validatePanels/.test(submitBody),
  'submitPanelJson 真调用 _validatePanels（校验接入提交链路）')
assert(!!submitBody && /校验未通过/.test(submitBody),
  'submitPanelJson 校验失败走「校验未通过」结果面板（不发请求）')
const createBody = extractFnBody(js, 'createDefaultPanels')
assert(!!createBody && /_validatePanels\(DEFAULT_PANELS\)/.test(createBody),
  'createDefaultPanels 先校验 DEFAULT_PANELS 再下发（默认数据被改坏时不带病上线）')
assert(!!createBody && /_sceneName\(\)/.test(createBody),
  'createDefaultPanels 弹窗用场景中文名（不再裸露 group/c2c）')
const guideBody = extractFnBody(js, 'showTypeGuide')
assert(!!guideBody && /指令类/.test(guideBody) && /服务类/.test(guideBody),
  'showTypeGuide 说明含指令类/服务类区分（P1 核心诉求）')

console.log('')
if (failures === 0) { console.log('✅ verify-menu-panel-spec: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-menu-panel-spec: ' + failures + ' 项失败'); process.exit(1) }
