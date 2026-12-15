/**
 * 守卫：定时任务页「富媒体内容源」只读 + 跳订阅中心编辑 的契约一致性
 * ─────────────────────────────────────────────────────────────
 * 这套改动横跨两个分包（pages/tasks 与 pages/subscribe），任何一侧漂移都会静默失配：
 *   ① tasks.js 列表/编辑必须按**真实源类型**分派（绝不把 song/news/wechatMp/webSearch 回落成 text）
 *      —— 回落成 text 会把「早餐音乐」的歌单/关键词**静默改写成文本**（比「不能编辑」更严重的丢配置 bug）。
 *   ② tasks.js confirmCreate：编辑 advanced 源时 source **原样透传**，不在通用表单里把它改写成 text。
 *   ③ subscribe/index 编辑模式：保存时只提交 source（task/update 仅带 id + source），
 *      绝不把订阅中心「单群模型」误当成任务的全部目标（会清掉多群目标）。
 *   ④ picks（网上搜索·已选条目）回填/提交字段必须与云端 _normTaskPicks 白名单对应。
 *
 * 运行：node scripts/verify-tasks-rich-edit.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const tasksJs = read(P('miniprogram', 'pages', 'tasks', 'tasks.js'))
const tasksWxml = read(P('miniprogram', 'pages', 'tasks', 'tasks.wxml'))
const subJs = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.js')) // 2026-10-08：编辑三件套已随「定时内容推送」抽离到 push 子页
const subWxml = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxml'))

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ① tasks.js：列表 / 摘要按真实源分派 —— 必须调用单一真源 decorateTaskSource（禁用旧 isDaily?:'text' 兜底） */
check(
  'tasks.js 列表用 decorateTaskSource 单源分派（advanced 不回落 text）',
  /decorateTaskSource\(t\)/.test(tasksJs),
  'reload 的 map 必须调用 decorateTaskSource(t)，由 taskSourceDef 统一分派源标签/摘要'
)
check(
  'tasks.js 已移除旧的「isDaily ? dailyReport : text」列表兜底',
  !/sourceType:\s*isDaily\s*\?\s*'dailyReport'\s*:\s*'text'/.test(tasksJs),
  '旧代码把 advanced 源误标成 text，必须删除'
)

/* ② tasks.js confirmCreate：编辑态 advanced 源原样透传，不被通用表单改写成 text */
check(
  'tasks.js 编辑 advanced 源时 source 原样透传',
  /if\s*\(this\.data\.editingId\s*&&\s*ADV_SOURCE_KEYS\.indexOf\(f\.source\.type\)\s*>=\s*0\)\s*\{\s*source\s*=\s*f\.source/.test(tasksJs),
  'confirmCreate 必须存在「editingId && advanced ⇒ source = f.source」分支'
)
check(
  'tasks.js 用 ADV_SOURCE_KEYS 锁定 advanced 源集合（与 daily-modules 同源）',
  /const ADV_SOURCE_KEYS\s*=\s*contentPushSources\(\)\.map/.test(tasksJs)
    && /taskSourceDef,\s*contentPushSources/.test(tasksJs),
  'ADV_SOURCE_KEYS 必须来自 contentPushSources()，且从 daily-modules 引入 taskSourceDef/contentPushSources'
)

/* ③ tasks.js openEdit：advanced 源不降级为 text（formSource 原样保留） */
check(
  'tasks.js openEdit 对 advanced 源保留原 source（formSource = src）',
  /const advSource\s*=\s*isAdvanced\s*\?/.test(tasksJs) && /formSource\s*=\s*src\s*\/\/\s*原样透传/.test(tasksJs),
  'openEdit 必须按 isAdvanced 计算 advSource，且 advanced 时 formSource = src'
)

/* ④ subscribe/index 编辑模式：仅提交 source（task/update 仅带 id + source） */
check(
  'subscribe 编辑分支只提交 source（task/update 仅 id + source）',
  /const payload\s*=\s*\{\s*id:\s*this\.data\.editingTaskId,\s*source:\s*this\._buildPushSource\(\)\s*\}/.test(subJs),
  'submitPush 的 editingTaskId 分支必须只构造 { id, source }，不带入 name/目标/时间'
)
check(
  'subscribe 编辑模式存在 _applyEditTask / _rebuildPicks / _pushEditMissing 三件套',
  /_applyEditTask\(task\)/.test(subJs) && /_rebuildPicks\(picks\)/.test(subJs) && /_pushEditMissing\(\)/.test(subJs),
  '编辑回填与轻量校验函数必须齐备'
)
check(
  'subscribe wxml 编辑模式隐藏时间/目标（wx:if="{{!editingTaskId}}"）',
  /wx:if="\{\{!editingTaskId\}\}"/.test(subWxml),
  'push 面板的时间/目标区必须用 !editingTaskId 隐藏，避免暗示它们会被保存'
)
check(
  'tasks wxml 富媒体只读面板依赖 advSource 且提供「编辑内容 →」入口',
  /wx:if="\{\{advSource\}\}"/.test(tasksWxml) && /bindtap="goEditContent"/.test(tasksWxml),
  'tasks 编辑表单对 advanced 源展示只读摘要 + 跳订阅中心按钮'
)

/* ⑤ picks 回填字段与云端 _normTaskPicks 白名单对应（kind/url/thumb/bvid/pageUrl/songId/title/source） */
const hasRebuild = /_rebuildPicks\(picks\)\s*\{/.test(subJs)
const mapsWhitelist =
  /const kind\s*=\s*p\.kind/.test(subJs) &&
  /url:\s*p\.url/.test(subJs) &&
  /thumb:\s*_httpsUrl/.test(subJs) &&
  /bvid:\s*p\.bvid/.test(subJs) &&
  /pageUrl:\s*p\.pageUrl/.test(subJs) &&
  /songId:\s*p\.songId/.test(subJs) &&
  /title:\s*p\.title/.test(subJs) &&
  /source:\s*p\.source/.test(subJs)
check('subscribe _rebuildPicks 字段对齐云端白名单', hasRebuild && mapsWhitelist,
  '已选条目回填必须包含 kind/url/thumb/bvid/pageUrl/songId/title/source，与 _normTaskPicks 收口一致')

/* ⑥ 2026-10-10：「自定义文本」内容类型下线 ⇒ 弹窗推送内容固定为「每日早报」单源
      （原 sourceTypes = filter(!advanced) 的内容源 Tab 已移除；advanced 源仍只走订阅中心） */
check(
  'tasks.js 新建表单固定 dailyReport 单源（不再有 filter(!advanced) 的内容源 Tab）',
  /source:\s*\{\s*type:\s*'dailyReport',\s*modules:\s*defaultModuleKeys\(\)/.test(tasksJs)
    && !/TASK_SOURCE_TYPES\.filter\(t\s*=>\s*!t\.advanced\)/.test(tasksJs),
  'openAdd/openEdit/useTemplate 一律 type: dailyReport；sourceTypes（源切换）必须已移除'
)
check(
  'tasks.js openEdit 命中旧 text 任务拦截（不静默改写为 dailyReport）',
  /if\s*\(src\.type === 'text'\)\s*\{/.test(tasksJs),
  '旧「自定义文本」任务在 openEdit 必须命中拦截分支（弹窗提示后 return），绝不能静默降级丢正文'
)
check(
  'tasks wxml 弹窗不再暴露内容源 Tab / 自定义文本输入，推送内容固定「每日早报」',
  !/<textarea/.test(tasksWxml)
    && !/src-tab/.test(tasksWxml)
    && !/var-chips/.test(tasksWxml)
    && /wx:if="\{\{!advSource\}\}"/.test(tasksWxml)
    && /推送内容 · 每日早报/.test(tasksWxml),
  '推送内容区必须固定为「每日早报」：无 textarea / src-tab / var-chips，仅非富媒体源(!advSource)时显示'
)

/* ── 输出 ── */
let failed = 0
console.log('══════════ 守卫：定时任务·富媒体内容源契约 ══════════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（契约漂移会导致富媒体任务被静默改写成 text 或编辑丢配置）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
