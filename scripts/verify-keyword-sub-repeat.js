/**
 * 守卫：关键词订阅「每条订阅可各自设星期重复」（2026-10-21 升级）
 * ─────────────────────────────────────────────────────────────
 * 固化自「关键词订阅不能设置时间」优化：每条订阅的自定义时间新增「重复」维度
 * （每天 / 工作日 / 周末 / 自定义星期几），与全局配置 / 一键推送同口径，
 * 但作用在单条订阅的 cron 上（云端 _kwSubCron 已支持任意 5 段 cron 含星期域）。
 *
 * 锁死：
 *   · 纯函数：repeatToDow / dowToRepeat / parseCronTimeRepeat / cronFromTimeRepeat
 *             + dowLabel（自定义星期列表文案）
 *   · 页面方法：_selectedCronDays（bool↔cron日编号映射）、_setCronPreview（实时预览）
 *   · 提交：submitAdd 用 cronFromTimeRepeat 下发，自定义无选中 ⇒ 拒收
 *   · 编辑回填：editSub 用 parseCronTimeRepeat 还原 repeat + 选中星期
 *   · WXML：重复四档 chips + 自定义星期选择器（仅 addCronRepeat===3 显示）
 *
 * 运行：node scripts/verify-keyword-sub-repeat.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const FE_JS = path.join(ROOT, 'miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.js')
const WXML = path.join(ROOT, 'miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.wxml')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const feSrc = read(FE_JS)
const wxml = read(WXML)

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// 提取 `function NAME(...) {...}` 整段（按列 0 的 } 收尾，正确处理字符串里的括号）
function extractFn(src, name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\)\\s*\\{')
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
// 提取页面方法（Page 里的 `_foo() {` 简写）
function extractMethod(src, name) {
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

section('=== 纯函数：重复维度 cron 构造 / 解析（vm 真跑）===')
// WEEKDAY_LABELS / WEEKDAY_CRON_DAYS 是 const 数组（非 function），直接内联字面量；
// 其余为 function 声明，用 extractFn 取出后同一沙箱真跑。
const WEEKDAY_LITERAL = "const WEEKDAY_LABELS = ['周一','周二','周三','周四','周五','周六','周日'];\nconst WEEKDAY_CRON_DAYS = [1,2,3,4,5,6,0];\nconst pad2 = (n) => String(n).padStart(2, '0');\nconst CRON_PRESETS = [];\n"
const fnsSrc = ['dowLabel', 'repeatToDow', 'dowToRepeat', 'parseCronTimeRepeat', 'cronFromTimeRepeat', 'cronLabel', 'parsePlainCron', 'presetLabelOf']
  .map((n) => extractFn(feSrc, n)).join('\n')
let fns = null
try { fns = vm.runInNewContext(WEEKDAY_LITERAL + fnsSrc + '\n; ({WEEKDAY_LABELS, WEEKDAY_CRON_DAYS, dowLabel, repeatToDow, dowToRepeat, parseCronTimeRepeat, cronFromTimeRepeat, cronLabel, parsePlainCron, presetLabelOf})') } catch (e) { fns = null; console.log('  ⚠️ vm err', e.message) }
check('A1 纯函数可提取并真跑（WEEKDAY_LABELS/WEEKDAY_CRON_DAYS/dowLabel/...）', !!fns)
if (fns) {
  check('A2 WEEKDAY_LABELS = 周一..周日（7 项）', fns.WEEKDAY_LABELS.join(',') === '周一,周二,周三,周四,周五,周六,周日')
  check('A3 WEEKDAY_CRON_DAYS 与 labels 平行（含 0=周日）', fns.WEEKDAY_CRON_DAYS.join(',') === '1,2,3,4,5,6,0')
  check('A4 cronFromTimeRepeat("09:00",0,[]) → "0 9 * * *"', fns.cronFromTimeRepeat('09:00', 0, []) === '0 9 * * *')
  check('A5 cronFromTimeRepeat("09:00",1,[]) → "0 9 * * 1-5"（工作日）', fns.cronFromTimeRepeat('09:00', 1, []) === '0 9 * * 1-5')
  check('A6 cronFromTimeRepeat("09:00",2,[]) → "0 9 * * 6,7"（周末）', fns.cronFromTimeRepeat('09:00', 2, []) === '0 9 * * 6,7')
  check('A7 cronFromTimeRepeat("09:00",3,[1,3,5]) → "0 9 * * 1,3,5"（自定义）', fns.cronFromTimeRepeat('09:00', 3, [1, 3, 5]) === '0 9 * * 1,3,5')
  check('A8 cronFromTimeRepeat 拒收：空时间 / 越界小时 / 自定义无选中',
    fns.cronFromTimeRepeat('', 0, []) === '' && fns.cronFromTimeRepeat('25:00', 0, []) === '' && fns.cronFromTimeRepeat('09:00', 3, []) === '')
  check('A9 dowToRepeat("1-5") → {repeat:1,days:[1..5]}', (() => { const r = fns.dowToRepeat('1-5'); return r.repeat === 1 && r.days.join(',') === '1,2,3,4,5' })())
  check('A10 dowToRepeat("6,7") → {repeat:2,days:[6,0]}（0=周日）', (() => { const r = fns.dowToRepeat('6,7'); return r.repeat === 2 && r.days.join(',') === '6,0' })())
  check('A11 dowToRepeat("1,3,5") → {repeat:3,days:[1,3,5]}', (() => { const r = fns.dowToRepeat('1,3,5'); return r.repeat === 3 && r.days.join(',') === '1,3,5' })())
  check('A12 parseCronTimeRepeat("0 9 * * 1,3,5") → {time:"09:00",repeat:3,days:[1,3,5]}',
    (() => { const p = fns.parseCronTimeRepeat('0 9 * * 1,3,5'); return p && p.time === '09:00' && p.repeat === 3 && p.days.join(',') === '1,3,5' })())
  check('A13 往返闭环：cron → parseCronTimeRepeat → cronFromTimeRepeat 一致',
    (() => { const p = fns.parseCronTimeRepeat('0 9 * * 6,7'); if (!p) return false; return fns.cronFromTimeRepeat(p.time, p.repeat, p.days) === '0 9 * * 6,7' })())
  check('A14 dowLabel("1,3,5") → "周一、周三、周五 "', fns.dowLabel('1,3,5') === '周一、周三、周五 ')
  check('A15 cronLabel("0 9 * * 1,3,5") → "周一、周三、周五 09:00"', fns.cronLabel('0 9 * * 1,3,5') === '周一、周三、周五 09:00')
}

section('=== 页面方法：_selectedCronDays（vm 真跑）===')
function loadMethod(name) {
  const src = extractMethod(feSrc, name)
  if (!src) return null
  const box = 'var WEEKDAY_LABELS=' + JSON.stringify(['周一','周二','周三','周四','周五','周六','周日']) +
    ',WEEKDAY_CRON_DAYS=[1,2,3,4,5,6,0];' +
    'var __data={addCronDays:[false,false,false,false,false,false,false],addCronTime:"09:00",addCronRepeat:0,addCronMode:"custom"};' +
    'var __self={data:__data,setData(p,cb){if(p){for(var k in p){if(typeof k===\'string\'&&k.indexOf(\'.\')<0)__data[k]=p[k];}}if(cb)cb();},' +
    '_selectedCronDays:function(){' + src.replace(/^[\s\S]*?\{/, '').replace(/\}\s*$/, '') + '}};' +
    '__self._selectedCronDays'
  try { return vm.runInNewContext(box) } catch (e) { return null }
}
const selFn = loadMethod('_selectedCronDays')
check('B1 _selectedCronDays 可提取并真跑', typeof selFn === 'function')
if (selFn) {
  // 选 周一(0) + 周三(2) + 周五(4) → cron 编号 1,3,5
  const data = { addCronDays: [true, false, true, false, true, false, false] }
  const got = selFn.call({ data })
  check('B2 选 周一/周三/周五 → [1,3,5]（与 WEEKDAY_CRON_DAYS 映射一致）', got.join(',') === '1,3,5', '得到 ' + got.join(','))
  const data2 = { addCronDays: [false, false, false, false, false, true, true] }
  const got2 = selFn.call({ data: data2 })
  check('B3 选 周六/周日 → [6,0]', got2.join(',') === '6,0', '得到 ' + got2.join(','))
  const data3 = { addCronDays: [false, false, false, false, false, false, false] }
  check('B4 全未选 → 空数组', selFn.call({ data: data3 }).length === 0)
}

section('=== 提交 / 编辑回填（切片断言，锁定新写法）===')
const submitFn = extractMethod(feSrc, 'submitAdd')
check('C1 submitAdd：自定义模式构造 cron 走 cronFromTimeRepeat（含重复维度，非旧 cronFromTime）',
  /addCronMode === 'custom'/.test(submitFn) && /cron = cronFromTimeRepeat\(this\.data\.addCronTime, this\.data\.addCronRepeat, this\._selectedCronDays\(\)\)/.test(submitFn))
check('C2 submitAdd：自定义重复但无选中星期 ⇒ 拒收「请至少选择一天」',
  /addCronRepeat === 3 && this\._selectedCronDays\(\)\.length === 0/.test(submitFn) && /请至少选择一天/.test(submitFn))
const editFn = extractMethod(feSrc, 'editSub')
check('C3 editSub：用 parseCronTimeRepeat 还原 repeat + 选中星期到 addCronRepeat / addCronDays',
  /addCronRepeat:\s*\(parseCronTimeRepeat\(cron\) \|\| \{ repeat: 0 \}\)\.repeat/.test(editFn) && /addCronDays:/.test(editFn))
const showFn = extractMethod(feSrc, 'showAdd')
check('C4 showAdd：重置 addCronRepeat:0 + addCronDays 全 false',
  /addCronRepeat:\s*0,\s*addCronDays:\s*\[false, false, false, false, false, false, false\]/.test(showFn))

section('=== WXML：重复选择器渲染 ===')
check('D1 重复四档 chips 绑定 onAddCronRepeatTap（data-rep 0/1/2/3）',
  /data-rep="0"[\s\S]{0,220}data-rep="1"[\s\S]{0,220}data-rep="2"[\s\S]{0,220}data-rep="3"[\s\S]{0,220}bindtap="onAddCronRepeatTap"/.test(wxml))
check('D2 自定义星期选择器：wx:if 仅 addCronRepeat===3 显示 + 绑定 onAddCronDayTap + weekdayLabels',
  /wx:if="\{\{addCronRepeat === 3\}\}"[\s\S]{0,260}wx:for="\{\{weekdayLabels\}\}"[\s\S]{0,120}data-di="\{\{index\}\}"[\s\S]{0,120}bindtap="onAddCronDayTap"/.test(wxml))
check('D3 实时预览文案绑定 addCronPreview', /\{\{addCronPreview \|\| '请选择时间'\}\}/.test(wxml))

console.log('\n' + '─'.repeat(54))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('✅ 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
