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
console.log('mutated?', mut !== SRC, '替换次数核对', (SRC.match(/'使用说明'/g) || []).length, (mut.match(/'使用说明'/g) || []).length)
const base = load(SRC), test = load(mut)
function dump(lib, tag) {
  const mods = lib.buildBuiltinModules()
  const h = mods.find(m => m.id === 'menu_help')
  const g = mods.find(m => m.id === 'menu_garden')
  console.log('\n[' + tag + '] menu_help 命令数=' + h.commands.length +
    ' parent=使用说明=' + h.commands.filter(c => c.parent === '使用说明').length +
    ' 名=花园助手=' + h.commands.filter(c => c.name === '花园助手').length)
  console.log('[' + tag + '] menu_garden 命令数=' + g.commands.length +
    ' parent=花园助手=' + g.commands.filter(c => c.parent === '花园助手').length +
    ' 名=花园助手=' + g.commands.filter(c => c.name === '花园助手').length +
    ' 名=菜单 花园助手=' + g.commands.filter(c => c.name === '菜单 花园助手').length)
  return g
}
dump(base, 'BASE')
const t = dump(test, 'MUT')
console.log('\n[MUT] menu_garden 里名=花园助手/菜单 花园助手 的条目:')
t.commands.filter(c => c.name === '花园助手' || c.name === '菜单 花园助手')
  .forEach(c => console.log('  L' + c.level, c.name, 'parent=[' + c.parent + ']', 'label=[' + c.label + ']'))
