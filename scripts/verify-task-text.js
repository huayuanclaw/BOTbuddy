/* 定点断言：核对本次「任务页文字显示不全」修复要点是否全部落地 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}

const js = read('pages/tasks/tasks.js')
const wxss = read('pages/tasks/tasks.wxss')

console.log('=== tasks.js ===')
check('reload() 有关群列表就绪守卫（防群名回退成 hex）',
  /if \(!this\.data\.groupOptions\.length && !this\._groupsLoaded\) await this\.loadGroups\(\)/.test(js))
check('names 回退不再返回裸 gid',
  /未知群\(/.test(js) && !/return g \? g\.name[\s\S]{0,80}: gid\s*$/m.test(js))
check('names 回退只保留尾 6 位',
  /String\(gid\)\.slice\(-6\)/.test(js))
check('loadGroups() 设置 _groupsLoaded 标志',
  /this\._groupsLoaded = true/.test(js))
check('loadGroups() 过滤掉无 id 的登记项',
  /\.filter\(g => g\.id\)/.test(js))
check('REPEAT_OPTS 不再硬编码省略号「自定义...」',
  !/'自定义\.\.\.'/.test(js))
check('REPEAT_OPTS 仍保留「自定义」语义',
  /自定义\(多选周几\)/.test(js))

console.log('\n=== tasks.wxss ===')
check('.chip 有 max-width + 断词（长群名不再撑破弹窗）',
  /\.chip \{[\s\S]*?max-width: 100%[\s\S]*?word-break: break-all/.test(wxss))
check('.mini-picker 改为 nowrap / keep-all（短标签不再被拆行）',
  /\.mini-picker \{[\s\S]*?white-space: nowrap;[\s\S]*?word-break: keep-all/.test(wxss))
check('.mini-picker 已移除 break-all',
  !/\.mini-picker \{[^}]*word-break: break-all/.test(wxss))
check('.modal-foot button 回收默认内边距 padding: 0',
  /\.modal-foot button \{[\s\S]*?padding: 0;/.test(wxss))
check('.tl-time 声明 nowrap（HH:mm 不折行）',
  /\.tl-time \{[^}]*white-space: nowrap/.test(wxss))
check('.ls-num 已纳入断词兜底',
  /\.ls-num,/.test(wxss) || /, \.ls-num/.test(wxss))
check('存在统一「文本完整显示兜底」段',
  /文本完整显示兜底/.test(wxss))
check('.add-btn 回收默认内边距',
  /\.add-btn \{ padding: 0; \}/.test(wxss))

// 兜底段覆盖类名计数
const m = wxss.match(/文本完整显示兜底[\s\S]*?\n\}\n/)
const covered = m ? (m[0].match(/\.[a-z-]+/g) || []).length : 0
check('兜底段覆盖到多组文本类（≥35 个选择器）', covered >= 35, '实际 ' + covered)
check('兜底段未把需要 nowrap 的 .mini-picker 放进去',
  !/文本完整显示兜底[\s\S]*?\n\}\n/.test(wxss) || !/,\s*\.mini-picker/.test(wxss))

// 全库确认没有「主动省略」式裁剪
console.log('\n=== 全库（确认无主动省略裁剪）===')
function walk(dir, acc) {
  let ents
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return acc }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (e.name.endsWith('.wxss')) acc.push(p)
  }
  return acc
}
const ell = []
for (const f of walk(MP, [])) {
  const src = fs.readFileSync(f, 'utf8')
  src.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) return
    if (/text-overflow\s*:\s*ellipsis/.test(l)) ell.push(path.relative(MP, f) + ':' + (i + 1))
  })
}
check('tasks.wxss 无 text-overflow:ellipsis 主动省略', !ell.some(x => x.indexOf('tasks.wxss') >= 0), ell.join(', '))
console.log('     （全库其他页面仍存在 ellipsis 的位置：' + (ell.length ? '\n       ' + ell.join('\n       ') : '无') + '）')

console.log('\n================ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ================')
process.exit(fail ? 1 : 0)
