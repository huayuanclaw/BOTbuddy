/**
 * 守卫：关键词订阅「定时发送」端到端接线（页面选择器 → 云端校验 → 本地调度器改期）
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-09「关键词订阅页加定时发送」升级。
 *
 * 背景（根因）：config.cron 在云端 bot_config 与本地 config.yaml 各存一份，且本地调度器
 * 只读 config.yaml 的 cron ⇒ 小程序页面设的定时纯摆设。本次把「页面所设 cron」做成真正真相源：
 *   · 前端：全局配置加「推送时间」选择器（预设 + 自定义），写入 config.cron
 *   · 云端：handleKeywordSubscribeConfigSet 用 _kwValidCron 校验，非法直接拒收
 *   · 本地调度器：新增 keyword_subscribe_cron_sync 任务，每 5 分钟回读云端 config.cron 并 reschedule_job 实时改期
 *
 * 本次锁死：
 *   · 前端 CRON_PRESETS 含真实 cron + custom 占位；onCronPresetTap / onCronCustomTimeChange 构造 0 HH * * * 并 saveConfig
 *   · wxml 渲染 cronPresets + 自定义时间选择器，展示 cronText
 *   · 云端 _kwValidCron 接受合法、拒绝非法；ConfigSet 用它拦截
 *   · 本地 scheduler 注册 cron_sync 任务，调 config_get 回读，from_crontab + reschedule_job 改期
 *
 * 运行：node scripts/verify-keyword-cron.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const FE_JS = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.js')
const WXML = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.wxml')
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SCHED = P('cloudfunctions', 'qq-bot-scheduler', 'index.js')
const SCH = P('src', 'modules', 'scheduler.py')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const feSrc = read(FE_JS)
const wxml = read(WXML)
const apiSrc = read(API)
const schedSrc = read(SCHED)
const schSrc = read(SCH)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

// 提取 `function NAME(cron) {...}` 整段（按列 0 的 } 收尾）
function extractFn (src, name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length - 1, depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) { if (esc) { esc = false; continue } if (c === inStr) inStr = null; continue }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1) }
  }
  return ''
}

// 与方法简写（Page 里的 `_foo() {`）配平的提取器：extractFn 只认 `function NAME(`，
// 小程序的页面方法全是 `_foo() {` 简写 ⇒ 必须单独支持，否则返回空串 ⇒ 断言静默假绿。
function extractMethod (src, name) {
  const re = new RegExp('(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length - 1, depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) { if (esc) { esc = false; continue } if (c === '\\') { esc = true; continue } if (c === inStr) inStr = null; continue }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1) }
  }
  return ''
}

section('=== 前端：定时发送选择器（页面可编辑 + 存 config.cron）===')
check('A1 定义 CRON_PRESETS（含真实 cron + custom 占位）',
  /const CRON_PRESETS\s*=/.test(feSrc) && /cron:\s*'0 8 \* \* \*'/.test(feSrc) && /key:\s*'custom'/.test(feSrc))
check('A2 有 onCronPresetTap 处理器', /onCronPresetTap\s*\(/.test(feSrc))
check('A3 有 onCronCustomTimeChange 处理器', /onCronCustomTimeChange\s*\(/.test(feSrc))
check('A4 自定义时间构造 「0 HH * * *」并落 config.cron', /'0 '\s*\+\s*hh\s*\+\s*' \* \* \*'/.test(feSrc))
check('A5 选择器改动都调用 saveConfig（写入云端）',
  /onCronPresetTap\(e\)[\s\S]{0,800}saveConfig\(\)/.test(feSrc) && /onCronCustomTimeChange\(e\)[\s\S]{0,800}saveConfig\(\)/.test(feSrc))
check('A6 _initCronFromConfig 由已存 config.cron 反推 UI 状态', /_initCronFromConfig\s*\(\)/.test(feSrc))
check('A7 loadConfig 内调用 _initCronFromConfig 同步 UI', /async loadConfig\(\)[\s\S]{0,1500}_initCronFromConfig\(\)/.test(feSrc))

section('=== WXML：渲染选择器 ===')
check('B1 渲染 cronPresets 并绑定 onCronPresetTap',
  /wx:for="\{\{cronPresets\}\}"[\s\S]{0,260}data-key="\{\{item\.key\}\}"[\s\S]{0,120}bindtap="onCronPresetTap"/.test(wxml))
check('B2 自定义时间选择器（mode=time）绑定 onCronCustomTimeChange',
  /mode="time"[\s\S]{0,160}bindchange="onCronCustomTimeChange"/.test(wxml))
check('B3 展示当前生效 cronText', /\{\{cronText\}\}/.test(wxml))

section('=== 云端：cron 校验（非法直接拒收，避免搞挂调度器）===')
check('C1 云端定义 _kwValidCron', /function _kwValidCron\s*\(/.test(apiSrc))
const fnSrc = extractFn(apiSrc, '_kwValidCron')
let validFn = null
try { validFn = vm.runInNewContext(fnSrc + '; _kwValidCron') } catch (e) { validFn = null }
check('C2 _kwValidCron 接受合法 cron',
  validFn ? (validFn('0 8 * * *') === true && validFn('0 */3 * * *') === true && validFn('0 * * * *') === true) : false)
check('C3 _kwValidCron 拒绝非法 cron',
  validFn ? (validFn('0 8 *') === false && validFn('abc') === false && validFn('0 8 * *') === false && validFn('') === false) : false)
check('C4 ConfigSet 用 _kwValidCron 拦截非法并返回 fail',
  /_kwValidCron\(cronRaw\)/.test(apiSrc) && /return fail\(['"]定时表达式格式不正确/.test(apiSrc))

section('=== 本地调度器（历史路径 · 仅供参考）：回读云端 cron 并实时改期 ===')
console.log('  ℹ️ 生产定时推送已迁移到云端 qq-bot-scheduler → qq-bot-api/keyword_subscribe/run_scheduled')
console.log('     （根治「本地 scheduler.py 进程不存活 → 定时推送是死链」），见下方 E 段。')
check('D1 注册 keyword_subscribe_cron_sync 同步任务', /job_id="keyword_subscribe_cron_sync"/.test(schSrc))
check('D2 调用 keyword_subscribe/config_get 回读云端配置', /keyword_subscribe\/config_get/.test(schSrc))
check('D3 用 CronTrigger.from_crontab 解析并 reschedule_job 改期',
  /CronTrigger\.from_crontab\(/.test(schSrc) && /reschedule_job\("keyword_subscribe_scan"/.test(schSrc))
check('D4 注册 cron 同步回调（register_dynamic）', /register_dynamic\("keyword_subscribe_cron_sync"/.test(schSrc))
check('D5 改期前比对已应用 cron，避免每 5 分钟重复改期刷日志', /_kw_cron_applied/.test(schSrc))

section('=== E 云端定时推送（生产路径）：到点判定 + 逐订阅去重 + 调度器驱动 ===')
check('E1 云端定义 handleKeywordSubscribeRunScheduled',
  /async function handleKeywordSubscribeRunScheduled\s*\(/.test(apiSrc))
check('E2 dispatch 注册 keyword_subscribe/run_scheduled 路由',
  /case 'keyword_subscribe\/run_scheduled':\s*return await handleKeywordSubscribeRunScheduled/.test(apiSrc))
check('E3 定义去重集合常量 COL_KW_SENT',
  /const COL_KW_SENT\s*=\s*'kw_sent'/.test(apiSrc))
check('E4 调度器 TRIGGER_JOB_PATTERNS 含 keyword_push 映射',
  /keyword\[-_\]\?push\/i,\s*job:\s*'keyword_push'/.test(schedSrc))
check('E5 调度器调用 keyword_subscribe/run_scheduled（周期驱动）',
  /cloud\.callFunction\(\{\s*name:\s*'qq-bot-api',\s*data:\s*\{\s*action:\s*'keyword_subscribe\/run_scheduled'/.test(schedSrc))
check('E6 全局配置默认 cron 与到点窗口常量存在',
  /const KW_CRON_LOOKBACK_MIN\s*=/.test(apiSrc) && /cron:\s*cfg\.cron\s*\|\|\s*'0 8 \* \* \*'/.test(apiSrc))

// ── cron 匹配器真跑（vm 沙箱真跑函数，杜绝「改名后假绿」）──
const lastMatchSrc = extractFn(apiSrc, '_kwLastCronMatch')
const fieldMatchSrc = extractFn(apiSrc, '_kwCronFieldMatch')
const cronKeySrc = extractFn(apiSrc, '_kwCronKey')
// _kwLastCronMatch 内部调用 _kwCronFieldMatch，必须把两者一起注入同一沙箱
const cronCombined = fieldMatchSrc + '\n' + lastMatchSrc + '\n' + cronKeySrc
let lastMatchFn = null, fieldMatchFn = null, cronKeyFn = null
try { lastMatchFn = vm.runInNewContext(cronCombined + '; _kwLastCronMatch') } catch (e) { lastMatchFn = null }
try { fieldMatchFn = vm.runInNewContext(cronCombined + '; _kwCronFieldMatch') } catch (e) { fieldMatchFn = null }
try { cronKeyFn = vm.runInNewContext(cronCombined + '; _kwCronKey') } catch (e) { cronKeyFn = null }

check('E7 _kwLastCronMatch 可提取并真跑', !!lastMatchFn && !!fieldMatchFn)
if (lastMatchFn && fieldMatchFn) {
  // 场景1：每日 8:00，当前 08:03（在 10 分钟回看窗口内）→ 命中 08:00
  const t1 = new Date(2026, 9, 8, 8, 3, 0)
  const m1 = lastMatchFn('0 8 * * *', t1, 10)
  check('E8 每日8:00 @08:03 命中 08:00', !!m1 && m1.getHours() === 8 && m1.getMinutes() === 0)
  // 场景2：每日 8:00，当前 07:55（窗口外）→ 不命中
  const t2 = new Date(2026, 9, 8, 7, 55, 0)
  const m2 = lastMatchFn('0 8 * * *', t2, 10)
  check('E9 每日8:00 @07:55 不命中（未到点）', m2 === null)
  // 场景3：每 5 分钟（*/5），当前 08:07 → 命中 08:05
  const t3 = new Date(2026, 9, 8, 8, 7, 0)
  const m3 = lastMatchFn('*/5 * * * *', t3, 10)
  check('E10 每5分钟 @08:07 命中 08:05', !!m3 && m3.getHours() === 8 && m3.getMinutes() === 5)
  // 场景4：按星期几（用 now 实际星期，确保自洽）
  const t4 = new Date(2026, 9, 8, 8, 2, 0)
  const dow = t4.getDay()
  const m4 = lastMatchFn('0 8 * * ' + dow, t4, 10)
  check('E11 按星期 ' + dow + ' @08:02 命中 08:00', !!m4 && m4.getHours() === 8 && m4.getMinutes() === 0)
}
if (fieldMatchFn) {
  check('E12 _kwCronFieldMatch 基础匹配',
    fieldMatchFn('*', 9) === true &&
    fieldMatchFn('1', 1) === true && fieldMatchFn('1', 2) === false &&
    fieldMatchFn('1-5', 3) === true && fieldMatchFn('1-5', 6) === false &&
    fieldMatchFn('*/2', 4) === true && fieldMatchFn('*/2', 3) === false &&
    fieldMatchFn('0,30', 30) === true && fieldMatchFn('0,30', 15) === false)
}
if (cronKeyFn) {
  const ck = cronKeyFn(new Date(2026, 9, 8, 8, 5, 0))
  check('E13 _kwCronKey 格式 YYYY-MM-DD_HHMM', ck === '2026-10-08_0805', '得到 ' + ck)
}

section('=== F 订阅级自定义时间（按用户自定义时间推送 · 端到端）===')
// ── 前端纯函数 vm 真跑（杜绝「写法对、行为错」：正则锁得住写法，锁不住「非法时间被写成坏 cron」）──
const cronPresetsBlock = (feSrc.match(/const CRON_PRESETS\s*=\s*\[[\s\S]*?\n\]/) || [''])[0]
const pad2Line = (feSrc.match(/const pad2\s*=\s*\(n\)\s*=>\s*String\(n\)\.padStart\(2, '0'\)/) || [''])[0]
const cronFnsSrc = ['presetLabelOf', 'timeFromCron', 'cronFromTime', 'cronLabel', 'parsePlainCron', 'dowPrefix', 'dowLabel', 'effectiveTimeText', 'repeatToDow', 'dowToRepeat', 'parseCronTimeRepeat', 'cronFromTimeRepeat']
  .map((n) => extractFn(feSrc, n)).join('\n')
const cronSandboxSrc = cronPresetsBlock + '\n' + pad2Line + '\n' + cronFnsSrc +
  '\n; ({presetLabelOf: presetLabelOf, timeFromCron: timeFromCron, cronFromTime: cronFromTime, cronLabel: cronLabel, parsePlainCron: parsePlainCron, dowPrefix: dowPrefix, dowLabel: dowLabel, effectiveTimeText: effectiveTimeText, repeatToDow: repeatToDow, dowToRepeat: dowToRepeat, parseCronTimeRepeat: parseCronTimeRepeat, cronFromTimeRepeat: cronFromTimeRepeat})'
let cronFns = null
try { cronFns = vm.runInNewContext(cronSandboxSrc) } catch (e) { cronFns = null }
check('F1 订阅级时间纯函数可提取并真跑（presetLabelOf/timeFromCron/cronFromTime/cronLabel）', !!cronFns)
if (cronFns) {
  check('F2 cronFromTime("08:00") → "0 8 * * *"（小时不补零，与 CRON_PRESETS 同形）',
    cronFns.cronFromTime('08:00') === '0 8 * * *')
  check('F3 cronFromTime("20:00") → "0 20 * * *"', cronFns.cronFromTime('20:00') === '0 20 * * *')
  check('F4 cronFromTime("25:00") → ""（小时越界拒收）', cronFns.cronFromTime('25:00') === '')
  check('F5 cronFromTime("乱码") → ""（非法格式拒收）', cronFns.cronFromTime('乱码') === '')
  check('F6 timeFromCron("0 8 * * *") → "08:00"', cronFns.timeFromCron('0 8 * * *') === '08:00')
  check('F7 timeFromCron("0 20 * * *") → "20:00"', cronFns.timeFromCron('0 20 * * *') === '20:00')
  check('F8 timeFromCron("0 */3 * * *") → ""（复杂 cron 不硬解析）', cronFns.timeFromCron('0 */3 * * *') === '')
  check('F9 cronLabel("") → "跟随全局"', cronFns.cronLabel('') === '跟随全局')
  check('F10 cronLabel("0 8 * * *") → "每天 08:00"（命中预设）', cronFns.cronLabel('0 8 * * *') === '每天 08:00')
  check('F11 cronLabel("0 20 * * *") → "每天 20:00"', cronFns.cronLabel('0 20 * * *') === '每天 20:00')
  check('F12 presetLabelOf 排除 custom 占位',
    cronFns.presetLabelOf('0 8 * * *') === '每天 08:00' && cronFns.presetLabelOf('__custom__') === '')
  // ── 本次新增：「0 HH * * [DOW]」形态解析（仅工作日 / 仅周末会写出星期域非 *） ──
  check('F13 parsePlainCron("0 13 * * *") → {time:"13:00",dow:"*"}',
    (() => { const p = cronFns.parsePlainCron('0 13 * * *'); return !!p && p.time === '13:00' && p.dow === '*' })())
  check('F14 parsePlainCron("0 13 * * 1-5") → {time:"13:00",dow:"1-5"}（仅工作日）',
    (() => { const p = cronFns.parsePlainCron('0 13 * * 1-5'); return !!p && p.time === '13:00' && p.dow === '1-5' })())
  check('F15 parsePlainCron("0 13 * * 6,7") → {time:"13:00",dow:"6,7"}（仅周末）',
    (() => { const p = cronFns.parsePlainCron('0 13 * * 6,7'); return !!p && p.time === '13:00' && p.dow === '6,7' })())
  check('F16 parsePlainCron 拒绝非整点/非标准形态（"0 */3 * * *" / "0 25 * * *" / "乱码"）',
    cronFns.parsePlainCron('0 */3 * * *') === null &&
    cronFns.parsePlainCron('0 25 * * *') === null &&
    cronFns.parsePlainCron('乱码') === null)
  check('F17 dowPrefix 映射：1-5→"工作日 " / 6,7→"周末 " / *→""',
    cronFns.dowPrefix('1-5') === '工作日 ' && cronFns.dowPrefix('6,7') === '周末 ' && cronFns.dowPrefix('*') === '')
  check('F18 cronLabel("0 13 * * 1-5") → "工作日 13:00"（旧实现对此类 cron 显示异常）',
    cronFns.cronLabel('0 13 * * 1-5') === '工作日 13:00')
  check('F19 cronLabel("0 13 * * 6,7") → "周末 13:00"',
    cronFns.cronLabel('0 13 * * 6,7') === '周末 13:00')
  // ── 本次新增：自定义星期列表文案 + 重复维度纯函数 ──
  check('F19b cronLabel("0 9 * * 1,3,5") → "周一、周三、周五 09:00"',
    cronFns.cronLabel('0 9 * * 1,3,5') === '周一、周三、周五 09:00')
  check('F19c cronLabel("0 9 * * 0,6") → "周末 09:00"（0/6=周六日，命中 weekend 特例）',
    cronFns.cronLabel('0 9 * * 0,6') === '周末 09:00')
  check('F19d dowLabel 自定义列表：1,3,5→"周一、周三、周五 "',
    cronFns.dowLabel('1,3,5') === '周一、周三、周五 ')
  check('F19e dowLabel 兜底：* / ? / 空 → ""',
    cronFns.dowLabel('*') === '' && cronFns.dowLabel('?') === '' && cronFns.dowLabel('') === '')
  check('F19f repeatToDow：0→"*" 1→"1-5" 2→"6,7" 3+[1,3,5]→"1,3,5" 3+空→""',
    cronFns.repeatToDow(0, []) === '*' && cronFns.repeatToDow(1, []) === '1-5' &&
    cronFns.repeatToDow(2, []) === '6,7' && cronFns.repeatToDow(3, [1,3,5]) === '1,3,5' &&
    cronFns.repeatToDow(3, []) === '')
  check('F19g dowToRepeat 反向：*→{0,[]} 1-5→{1,[1..5]} 6,7→{2,[6,0]} 1,3,5→{3,[1,3,5]}',
    (() => { const a = cronFns.dowToRepeat('*'); const b = cronFns.dowToRepeat('1-5'); const c = cronFns.dowToRepeat('6,7'); const d = cronFns.dowToRepeat('1,3,5');
      return a.repeat === 0 && b.repeat === 1 && c.repeat === 2 && c.days.join(',') === '6,0' && d.repeat === 3 && d.days.join(',') === '1,3,5' })())
  check('F19h cronFromTimeRepeat：时间+重复→ cron（整点、含星期域）',
    cronFns.cronFromTimeRepeat('09:00', 0, []) === '0 9 * * *' &&
    cronFns.cronFromTimeRepeat('09:00', 1, []) === '0 9 * * 1-5' &&
    cronFns.cronFromTimeRepeat('09:00', 2, []) === '0 9 * * 6,7' &&
    cronFns.cronFromTimeRepeat('09:00', 3, [1,3,5]) === '0 9 * * 1,3,5')
  check('F19i cronFromTimeRepeat 非法：空时间 / 越界小时 / 自定义无选中 → ""',
    cronFns.cronFromTimeRepeat('', 0, []) === '' &&
    cronFns.cronFromTimeRepeat('25:00', 0, []) === '' &&
    cronFns.cronFromTimeRepeat('09:00', 3, []) === '')
  check('F19j parseCronTimeRepeat 往返：cron→{time,repeat,days}→cron 闭环',
    (() => { const p = cronFns.parseCronTimeRepeat('0 9 * * 1,3,5'); if (!p || p.time !== '09:00' || p.repeat !== 3 || p.days.join(',') !== '1,3,5') return false;
      return cronFns.cronFromTimeRepeat(p.time, p.repeat, p.days) === '0 9 * * 1,3,5' })())
  // ── 本次新增：effectiveTimeText（列表「这条订阅实际几点发」专用拼接） ──
  check('F20 effectiveTimeText 自带 cron 优先（不拼「跟随全局」）',
    cronFns.effectiveTimeText('0 20 * * *', '0 13 * * *') === '每天 20:00')
  check('F21 effectiveTimeText 跟随全局 ⇒ 拼出全局生效时间（"跟随全局 · 每天 13:00"）',
    cronFns.effectiveTimeText('', '0 13 * * *') === '跟随全局 · 每天 13:00')
  check('F22 effectiveTimeText 全局也空 ⇒ 仅「跟随全局」',
    cronFns.effectiveTimeText('', '') === '跟随全局')
}

section('=== G 全局配置下拉折叠（默认收起 + 列表显示生效发送时间）===')
// ── JS：折叠态数据 + 触发点 ──
check('G1 data 默认 configOpen:false（小程序开启时默认收起，列表直接落首屏）',
  /configOpen:\s*false/.test(feSrc))
check('G2 data 含 configSummary（收起态右侧常显「已开启/关闭 · 全局生效时间」）',
  /configSummary:\s*'已关闭 · 每天 08:00'/.test(feSrc))
check('G3 定义 toggleConfig（点标题行展开 / 收起）', /toggleConfig\s*\(\)\s*\{/.test(feSrc))
check('G4 定义 _refreshCfgSummary（折叠头摘要随总开关 + 全局定时走）', /_refreshCfgSummary\s*\(\)/.test(feSrc))
const initCronFn = extractMethod(feSrc, '_initCronFromConfig')
check('G5 _initCronFromConfig 收尾同时刷新摘要与列表（三分支都走，不可早退）',
  initCronFn.length > 120 && /_refreshCfgSummary\(\)/.test(initCronFn) && /_rebuildSubs\(\)/.test(initCronFn),
  'len=' + initCronFn.length)
check('G6 _subView 用 effectiveTimeText 算出「实际生效时间」（跟随全局也拼出全局时刻，不只剩「跟随全局」四字）',
  /timeText:\s*effectiveTimeText\(s\.cron/.test(feSrc))
check('G7 _subView 标记 timeIsGlobal（渲染层据此弱化跟随全局的订阅）',
  /timeIsGlobal:\s*!String\(s\.cron || ''\)\.trim\(\)/.test(feSrc))
check('G8 onCronPresetTap 改全局时间后立即重建列表（生效时间当场刷新）',
  /onCronPresetTap\(e\)[\s\S]{0,900}_rebuildSubs\(\)/.test(feSrc))
check('G9 onCronCustomTimeChange 同上：改时间立即重建列表',
  /onCronCustomTimeChange\(e\)[\s\S]{0,500}_rebuildSubs\(\)/.test(feSrc))
check('G10 kwSetSchedule 整点回落 + 一次刷新三处口径（_initCronFromConfig 内含摘要+列表）',
  /async kwSetSchedule\(\)[\s\S]{0,1000}this\._initCronFromConfig\(\)/.test(feSrc))
// ── WXML：折叠结构 ──
check('G11 折叠头 bindtap="toggleConfig"', /class="kw-config-head" bindtap="toggleConfig"/.test(wxml))
check('G12 收起态右侧渲染 {{configSummary}}', /\{\{configSummary\}\}/.test(wxml))
check('G13 内容体 wx:if="{{configOpen}}"（默认收起时不渲染）',
  /class="kw-config-body" wx:if="\{\{configOpen\}\}"/.test(wxml))
check('G14 箭头跟随 configOpen 旋转（.is-open 范式）',
  /kw-config-arrow \{\{configOpen \? 'is-open' : ''\}\}/.test(wxml))
check('G15 列表时间 class 绑定 timeIsGlobal（跟随全局 → kw-sub-time--g 弱化）',
  /item\.timeIsGlobal \? 'kw-sub-time--g' : 'kw-sub-time'/.test(wxml))

section('=== F 前端：订阅级时间 UI + 提交/编辑回填 ===')
check('F13 订阅行展示推送时间 {{item.timeText}}', /\{\{item\.timeText\}\}/.test(wxml))
check('F14 弹层「推送时间」chips 绑定 onAddCronModeTap（global / custom）',
  /data-mode="global"[\s\S]{0,200}bindtap="onAddCronModeTap"/.test(wxml) &&
  /data-mode="custom"[\s\S]{0,200}bindtap="onAddCronModeTap"/.test(wxml))
check('F15 自定义时间选择器（mode=time）绑定 onAddCronTimeChange',
  /mode="time"[\s\S]{0,120}value="\{\{addCronTime\}\}"[\s\S]{0,120}bindchange="onAddCronTimeChange"/.test(wxml))
check('F15b 弹层「重复」四档 chips 绑定 onAddCronRepeatTap（data-rep 0/1/2/3）',
  /data-rep="0"[\s\S]{0,200}data-rep="1"[\s\S]{0,200}data-rep="2"[\s\S]{0,200}data-rep="3"[\s\S]{0,200}bindtap="onAddCronRepeatTap"/.test(wxml))
check('F15c 自定义星期选择器：wx:if 仅在 addCronRepeat===3 显示，绑定 onAddCronDayTap + weekdayLabels',
  /wx:if="\{\{addCronRepeat === 3\}\}"[\s\S]{0,300}wx:for="\{\{weekdayLabels\}\}"[\s\S]{0,120}data-di="\{\{index\}\}"[\s\S]{0,120}bindtap="onAddCronDayTap"/.test(wxml))
check('F15d 实时预览文案绑定 addCronPreview',
  /\{\{addCronPreview \|\| '请选择时间'\}\}/.test(wxml))
check('F16 submitAdd：custom 模式用 cronFromTimeRepeat(时间,重复,选中星期) 下发；global 则不赋值（cron 保持 ""）且 base.cron 下发',
  /if \(this\.data\.addCronMode === 'custom'\)\s*\{[\s\S]{0,260}cron = cronFromTimeRepeat\(this\.data\.addCronTime, this\.data\.addCronRepeat, this\._selectedCronDays\(\)\)/.test(feSrc) &&
  /let cron = ''/.test(feSrc) &&
  /\bcron:\s*cron,/.test(feSrc))
check('F16b submitAdd 自定义重复但没选星期 ⇒ 拒收（"请至少选择一天"）',
  /addCronRepeat === 3 && this\._selectedCronDays\(\)\.length === 0/.test(feSrc) &&
  /请至少选择一天/.test(feSrc))
check('F17 editSub 回填 addCronMode（有 cron→custom，否则 global）+ addCronTime + 重复维度',
  /addCronMode:\s*cron \? 'custom' : 'global'/.test(feSrc) &&
  /addCronTime:\s*timeFromCron\(cron\) \|\| '08:00'/.test(feSrc) &&
  /addCronRepeat:\s*\(parseCronTimeRepeat\(cron\) \|\| \{ repeat: 0 \}\)\.repeat/.test(feSrc) &&
  /addCronDays:/.test(feSrc))
check('F18 showAdd 重置 addCronMode:"global", addCronTime:"08:00", addCronRepeat:0, addCronDays:全 false',
  /addCronMode:\s*'global',\s*addCronTime:\s*'08:00',\s*addCronRepeat:\s*0,\s*addCronDays:\s*\[false, false, false, false, false, false, false\]/.test(feSrc))

section('=== F 云端：订阅级 cron 落库 / 下发 / 逐订阅解析 ===')
check('F19 云端定义 _kwSubCron（脏值夹成 ""）', /function _kwSubCron\s*\(/.test(apiSrc))
check('F20 _kwDeco 含 cron: _kwSubCron(o.cron)', /cron:\s*_kwSubCron\(o\.cron\)/.test(apiSrc))
check('F21 _kwAdd 校验 rawCron 非法拒收',
  /const rawCron = String\(p\.cron == null \? '' : p\.cron\)\.trim\(\)/.test(apiSrc) &&
  /if \(rawCron && !_kwValidCron\(rawCron\)\) return fail\(['"]推送时间表达式不正确/.test(apiSrc))
check('F22 _kwAdd 显式传 cron 才改（避免 QQ 端重复订阅清空自定义时间）',
  /if \(p\.cron !== undefined\) patch\.cron = rawCron/.test(apiSrc))
check('F23 handleKeywordSubscribeUpdate 处理 event.cron（校验 + 写入）',
  /if \(event\.cron !== undefined\)\s*\{[\s\S]{0,220}_kwValidCron\(raw\)/.test(apiSrc) &&
  /patch\.cron = raw/.test(apiSrc))
check('F24 scan 下发 cron: d.cron（漏则本地调度只能按全局推）', /cron:\s*d\.cron/.test(apiSrc))
check('F25 run_scheduled 逐订阅解析「生效 cron」：订阅自带优先，否则全局',
  /const subCron = _kwSubCron\(r\.cron\) \|\| cron/.test(apiSrc))
check('F26 run_scheduled 逐订阅建 dueList（去重键用该订阅自己的 cronKey）',
  /dueList\.push\(\{\s*rec:\s*r,\s*cronKey:\s*_kwCronKey\(m\)\s*\}\)/.test(apiSrc))

section('=== H 私聊「全部用户」扇出（单一实现，两入口共用，杜绝各写一份循环）===')
// 固化自 2026-10-10「关键词订阅私聊：最近用户抓取 + 全部用户」升级。
// 设计：新增 _kwSendKwMsgFanout 统一「单发 / 全部用户扇出」两条路径；test_push、run_scheduled
// 都只调 fanout，绝不各写一份「for 循环展开成員」⇒ 发送逻辑（markdown 优先→纯文本降级→200 假成功识别）只此一处。
check('H1 云端定义 _kwSendKwMsgFanout',
  /async function _kwSendKwMsgFanout\s*\(/.test(apiSrc))
const fanoutFn = extractFn(apiSrc, '_kwSendKwMsgFanout')
check('H2 fanout 对「单发」原样透传（非 c2cAll 直接走 _kwSendKwMsg，不进扇出分支）',
  /if \(!\(d\.pushTo === 'c2c' && d\.c2cAll\)\) return await _kwSendKwMsg\(/.test(fanoutFn))
check('H3 fanout 扇出前用 _collectC2CTargets 动态展开名单（新私聊用户自动纳入，不落库写死）',
  /users = await _collectC2CTargets\(botAppId\)/.test(fanoutFn))
check('H4 并发扇出常量 KW_C2C_FANOUT_CONC 存在且扇出循环只在此处',
  /KW_C2C_FANOUT_CONC\s*=/.test(apiSrc) &&
  /for \(let i = 0; i < users\.length; i \+= KW_C2C_FANOUT_CONC\)/.test(fanoutFn))
// 两入口都调 fanout（而非各自循环）
const testPushFn = extractFn(apiSrc, 'handleKeywordSubscribeTestPush')
const runSchedFn = extractFn(apiSrc, 'handleKeywordSubscribeRunScheduled')
check('H5 test_push 经 fanout 发送（含 c2cAll 全量展开）',
  /await _kwSendKwMsgFanout\(client, d, kwMsg, botAppId\)/.test(testPushFn))
check('H6 run_scheduled 经 fanout 发送（同一 fanout，绝不另写循环）',
  /await _kwSendKwMsgFanout\(client, d, kwMsg, appId\)/.test(runSchedFn))
// 单一实现铁证：整个文件里「并发扇出循环」只出现一次（如果某天有人在 test_push 里又写了份 for 循环，这里会直接红）
const fanoutLoopHits = (apiSrc.match(/for \(let i = 0; i < users\.length; i \+= KW_C2C_FANOUT_CONC\)/g) || []).length
check('H7 并发扇出循环全局仅此一份（防止两入口各写一份导致逻辑漂移）',
  fanoutLoopHits === 1, 'hits=' + fanoutLoopHits)

console.log('\n' + '─'.repeat(54))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('✅ 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
