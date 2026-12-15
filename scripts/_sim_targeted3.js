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
// 方案：在 buildCommandModules 的 ② 段之后、去重之前，把 legacy∈{core,menu_panel,hello_demo}
// 且当前 parent=使用说明 的 defs 命令从 menu_help 迁到 menu_garden，parent/path 改花园助手。
// 通过替换源码注入一段后处理实现（模拟）。
const ANCHOR = '  // ③ 每个一级节点内按 level 稳定升序：L1 → L2 → L3 → L4。'
const INJECT = `
  // [SIM] 定向修正：core/menu_panel/hello_demo 的 defs 命令归到花园助手
  (function(){
    const help = grouped['menu_help']; const garden = grouped['menu_garden'];
    if(!help||!garden) return;
    const move = new Set(['core','menu_panel','hello_demo']);
    const existing = new Set(garden.commands.map(function(x){return x.name;}));
    const keep = [];
    for (const c of help.commands) {
      if (c.source === 'defs' && move.has(c.legacyModule) && c.parent === '使用说明') {
        if (!existing.has(c.name)) { c.parent = '花园助手'; c.path = '花园助手 › ' + c.name; garden.commands.push(c); }
        // 同名命令不迁：garden 已有真源，help 副本直接丢弃（不丢数据）
      } else keep.push(c);
    }
    help.commands = keep;
    // defs_kb 中 parent 指向被迁命令的，也一并迁到 garden（保持父子同模块）
    const movedNames = new Set(['绑定 状态','花园助手']);
    const keep2 = [];
    for (const c of help.commands) {
      if (c.source === 'defs_kb' && movedNames.has(String(c.parent||''))) {
        c.path = c.path.replace(/^使用说明 › /, '花园助手 › ');
        garden.commands.push(c);
      } else keep2.push(c);
    }
    help.commands = keep2;
  })();
`
const mut = SRC.replace(ANCHOR, INJECT + ANCHOR)
console.log('injected?', mut !== SRC)
function isBtn(c) { return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false) }
function cards(cmds) {
  const out = []
  for (const c of cmds) {
    const p = String(c.parent || '')
    if (p !== '花园助手' && !( !p && c.builtin === false)) continue
    if (c.name === '花园助手') continue
    if (isBtn(c)) out.push('BTN ' + c.name + '[' + c.label + ']')
    else if (Number(c.level || 2) > 1) {
      const hk = cmds.some(d => isBtn(d) && d.enabled !== false && d.parent === c.name)
      if (hk) out.push('GRP ' + c.name)
    }
  }
  return out
}
for (const [tag, src] of [['BASE', SRC], ['FIX', mut]]) {
  const mods = load(src).buildCommandModules()
  const h = mods.find(m => m.id === 'menu_help'), g = mods.find(m => m.id === 'menu_garden')
  console.log('\n[' + tag + '] menu_help=' + h.commands.length + ' (parent=使用说明 ' + h.commands.filter(c=>c.parent==='使用说明').length + ')')
  console.log('[' + tag + '] menu_garden=' + g.commands.length + ' (parent=花园助手 ' + g.commands.filter(c=>c.parent==='花园助手').length + ')')
  console.log('[' + tag + '] 投影卡片 ' + cards(g.commands).length + ': ' + cards(g.commands).join(' | '))
  const dup = new Set(); let dupN = 0
  for (const c of g.commands) { if (dup.has(c.name)) dupN++; dup.add(c.name) }
  console.log('[' + tag + '] garden 去重前重名 ' + dupN)
}
