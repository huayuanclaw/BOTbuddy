const fs = require('fs'), vm = require('vm'), path = require('path')
const P = path.join(__dirname, '..', 'server/src/data/commandLibrary.js')
const SRC = fs.readFileSync(P, 'utf8')
const DIR = path.dirname(P)
function myRequire(n) { return n.startsWith('.') ? require(path.join(DIR, n)) : require(n) }
function load(src) {
  const m = { exports: {} }
  vm.runInNewContext(src, { module: m, exports: m.exports, require: myRequire, console, Set, Map, Object, Array, String, Number, JSON, RegExp, Boolean, Math })
  return m.exports
}
const mut = SRC
  .replace("core: '使用说明'", "core: '花园助手'")
  .replace("menu_panel: '使用说明'", "menu_panel: '花园助手'")
  .replace("hello_demo: '使用说明'", "hello_demo: '花园助手'")
function isMenuButton(c) { return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false) }
function cards(mods) {
  const m = mods.find(x => x.id === 'menu_garden'); const cmds = m.commands; const out = []
  for (const c of cmds) {
    const p = String(c.parent || '')
    if (p !== '花园助手' && !( !p && c.builtin === false)) continue
    if (c.name === '花园助手') continue
    if (isMenuButton(c)) out.push('BTN ' + c.name + '[' + c.label + ']')
    else if (Number(c.level || 2) > 1) {
      const hk = cmds.some(d => isMenuButton(d) && d.enabled !== false && d.parent === c.name)
      if (hk) out.push('GRP ' + c.name)
    }
  }
  return out
}
for (const [tag, lib] of [['BASE', load(SRC)], ['MUT', load(mut)]]) {
  const c = cards(lib.buildCommandModules())
  console.log('\n[' + tag + '] 投影卡片 ' + c.length + ' 条:')
  c.forEach(x => console.log('  ' + x))
}
