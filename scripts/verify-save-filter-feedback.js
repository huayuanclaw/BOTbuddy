/**
 * 命令库「筛选态下保存看不到结果」守卫（2026-11-18）
 *
 * 用户现象：完整列表停在「只看 L1 一级」时，点「新增到此模块」输入内容并保存，
 * 新命令是 L2，被筛选挡住，且保存成功没有任何提示 ⇒ 看起来「保存不了」。
 *
 * 锁定三件事：
 *  1. saveCmd / saveMod 成功后：若当前 levelFilter>0 自动切回 0，并 showResult('已保存')
 *  2. 非筛选态零回归：不改写 levelFilter
 *  3. 空列表提示显示被隐藏的真实条数，明确告诉用户「不是没保存」
 *
 * 真跑：从 TSX 提取两个函数体，去掉 TS 注解后 new Function 执行，桩掉 callAuto/setData。
 * 变异：去掉 levelFilter 重置后，筛选态不再切回 ⇒ 翻红。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const FILE = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const SRC = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}

// 提取对象方法函数体（到下一个同级方法前）
function extractMethod(name, src) {
  const start = src.indexOf('async ' + name + '(')
  if (start < 0) return null
  const open = src.indexOf('{', start)
  let depth = 0, i = open
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) break }
  }
  return src.slice(open + 1, i)
}
const stripTs = (body) => body
  .replace(/: any/g, '')
  .replace(/ as any/g, '')
  .replace(/: string/g, '')
  .replace(/: number/g, '')
  .replace(/: boolean/g, '')

console.log('\n======== 筛选态保存反馈 守卫 ========')

// ── A. 源码契约 ────────────────────────────────────────
console.log('\n-- A. 源码契约')
ok('A1 saveCmd 成功后检测 levelFilter 并切回 0',
  /const wasFiltered = Number\(this\.data\.levelFilter \|\| 0\) > 0[\s\S]{0,120}?showEditor: false, levelFilter: 0/.test(SRC))
ok('A2 saveCmd 成功后有明确「已保存」提示',
  /this\.showResult\('已保存', 'success'/.test(SRC))
ok('A3 提示文案含切回全部层级的说明',
  /已切回「全部层级」以显示结果/.test(SRC))
ok('A4 saveMod 成功后同样切回 + 提示',
  /一级口令「' \+ payload\.name \+ '」已保存/.test(SRC) && /wasFiltered \? \{ showModEditor: false, levelFilter: 0 \}/.test(SRC))
ok('A5 空列表提示显示 moduleTotal 且说明「不是没保存」',
  /该一级节点下共有 <b>\{m\.moduleTotal\}<\/b> 条命令[\s\S]{0,160}?不是没保存/.test(SRC))
ok('A6 非筛选分支仍给出保存成功提示',
  /已保存到命令库/.test(SRC))

// ── B. 真跑 saveCmd（提取函数体，桩掉外部依赖）─────────
console.log('\n-- B. saveCmd 真跑')
function runSaveCmd(levelFilter, src) {
  let body = extractMethod('saveCmd', src)
  if (!body) return { err: 'saveCmd body not found' }
  body = stripTs(body)
  let lastPatch = null, result = null
  const ctx = {
    data: {
      form: { name: '测试命令', aliases: '', description: '', module: 'qujibi', parent: '', usage: '', reply: '内容', enabled: true, adminLevelIdx: 0 },
      levelFilter, editingId: '', editingBuiltin: false, editingName: '', selectedId: ''
    },
    setData(p) { lastPatch = p; Object.assign(this.data, p) },
    loadCatalog() {},
    showResult(t, type, lines) { result = { t, type, lines } },
    collectKeyboard() { return null },
    validateKeyboard() { return null }
  }
  const callAuto = async () => ({ ok: true })
  const fn = new Function('callAuto', 'return async function saveCmd(){' + body + '}')(callAuto)
  return {
    get patch() { return lastPatch },
    get result() { return result },
    data: ctx.data,
    run: () => fn.call(ctx),
    ctx
  }
}
;(async () => {
  const filtered = runSaveCmd(1, SRC)
  await filtered.run()
  ok('B1 筛选态保存后 setData 含 levelFilter:0', !!filtered.patch && filtered.patch.levelFilter === 0, JSON.stringify(filtered.patch))
  ok('B2 筛选态保存后 data.levelFilter 已是 0', filtered.data.levelFilter === 0, String(filtered.data.levelFilter))
  ok('B3 筛选态保存有「已保存」成功提示', !!filtered.result && filtered.result.t === '已保存' && filtered.result.type === 'success', JSON.stringify(filtered.result))
  ok('B4 筛选态提示含「全部层级」', !!(filtered.result && /全部层级/.test(filtered.result.lines.join(''))), JSON.stringify(filtered.result && filtered.result.lines))

  const normal = runSaveCmd(0, SRC)
  await normal.run()
  ok('B5 非筛选态不改写 levelFilter', !!normal.patch && normal.patch.levelFilter === undefined, JSON.stringify(normal.patch))
  ok('B6 非筛选态仍提示已保存', !!normal.result && normal.result.t === '已保存' && /命令库/.test(normal.result.lines.join('')), JSON.stringify(normal.result))

  // ── C. 真跑 saveMod ──────────────────────────────────
  console.log('\n-- C. saveMod 真跑')
  function runSaveMod(levelFilter, src) {
    let body = extractMethod('saveMod', src)
    if (!body) return { err: 'saveMod body not found' }
    body = stripTs(body)
    let lastPatch = null, result = null
    const ctx = {
      data: {
        modForm: { id: '', name: '趋吉避凶', icon: '☯', desc: '', cmdName: '', enabled: true },
        editingModId: '', levelFilter
      },
      setData(p) { lastPatch = p; Object.assign(this.data, p) },
      loadCatalog() {},
      showResult(t, type, lines) { result = { t, type, lines } }
    }
    const callAuto = async () => ({ ok: true })
    const fn = new Function('callAuto', 'return async function saveMod(){' + body + '}')(callAuto)
    return {
      get patch() { return lastPatch },
      get result() { return result },
      data: ctx.data,
      run: () => fn.call(ctx)
    }
  }
  const mf = runSaveMod(1, SRC)
  await mf.run()
  ok('C1 一级口令筛选态保存后切回 0', !!mf.patch && mf.patch.levelFilter === 0, JSON.stringify(mf.patch))
  ok('C2 一级口令保存有成功提示', !!mf.result && mf.result.t === '已保存' && /趋吉避凶/.test(mf.result.lines.join('')), JSON.stringify(mf.result))
  const mn = runSaveMod(0, SRC)
  await mn.run()
  ok('C3 一级口令非筛选态不改写 levelFilter', !!mn.patch && mn.patch.levelFilter === undefined, JSON.stringify(mn.patch))

  // ── D. 变异翻红 ──────────────────────────────────────
  console.log('\n-- D. 变异翻红')
  const mutant = SRC.replace('showEditor: false, levelFilter: 0 }', 'showEditor: false }')
  const mf2 = runSaveCmd(1, mutant)
  await mf2.run()
  ok('D1 去掉两级筛选重置后 B2 翻红', mf2.data.levelFilter === 1, String(mf2.data.levelFilter))

  console.log('\n======== 结果：' + pass + ' PASS / ' + fail + ' FAIL ========')
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})().catch(e => { console.error(e); process.exitCode = 1 })
