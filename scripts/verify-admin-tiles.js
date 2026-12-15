/**
 * 校验 admin 磁贴化改造：只动了该动的，且绑定方法齐全
 * 用法：node scripts/verify-admin-tiles.js <backupDir> <backupFile>
 *   不带参数则自动取 scripts/_admin_tiles_backup 里最早的一份快照做基准
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BAK = path.join(ROOT, 'scripts/_admin_tiles_backup');
const TARGETS = [
  ['miniprogram/pages/admin/admin.wxml', 'admin.wxml'],
  ['miniprogram/pages/admin/admin.wxss', 'admin.wxss']
];

function lines(p) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s.split(/\r?\n/).map(t => t.trim()).filter(t => t.length > 0);
}
function multisetDiff(a, b) {
  const cnt = new Map();
  for (const t of a) cnt.set(t, (cnt.get(t) || 0) + 1);
  for (const t of b) cnt.set(t, (cnt.get(t) || 0) - 1);
  const removed = [], added = [];
  for (const [t, c] of cnt) { if (c < 0) added.push([t, -c]); else if (c > 0) removed.push([t, c]); }
  return { removed, added };
}

const out = [];
function say(s) { out.push(s); console.log(s); }

for (const [rel, tag] of TARGETS) {
  const cur = path.join(ROOT, rel);
  const cands = fs.readdirSync(BAK).filter(f => f.endsWith('_' + tag)).sort();
  if (!cands.length) { say('!! 找不到 ' + tag + ' 快照'); continue; }
  const base = path.join(BAK, cands[0]);
  const d = multisetDiff(lines(base), lines(cur));
  say('════ ' + rel + '  ════');
  say('  基准快照：' + cands[0]);
  say('  行数：' + lines(base).length + ' → ' + lines(cur).length);
  say('  ── 删除的行（' + d.removed.length + ' 种）──');
  d.removed.forEach(([t, c]) => say('    -[' + c + '] ' + t.slice(0, 130)));
  say('  ── 新增的行（' + d.added.length + ' 种）──');
  d.added.forEach(([t, c]) => say('    +[' + c + '] ' + t.slice(0, 130)));
  say('');
}

// ── bindtap 覆盖检查（只查改动过的两个区段）──
const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/admin.wxml'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/admin.js'), 'utf8');
const regionA = wxml.slice(wxml.indexOf('命令库操作磁贴'), wxml.indexOf('cmd-isolate-tip'));
const regionB = wxml.slice(wxml.indexOf('4 个动作按钮（磁贴族'), wxml.indexOf('子块 3：'));
const taps = new Set();
for (const r of [regionA, regionB]) {
  for (const m of r.matchAll(/bindtap="([A-Za-z0-9_]+)"/g)) taps.add(m[1]);
}
say('════ bindtap 覆盖检查 ════');
let bad = 0;
for (const t of [...taps].sort()) {
  const re = new RegExp('(^|[^A-Za-z0-9_])' + t + '\\s*[(:]', 'm');
  const hit = re.test(js);
  if (!hit) bad++;
  say('  ' + (hit ? 'OK  ' : 'MISS') + ' ' + t);
}
say(bad === 0 ? '  → 全部命中 admin.js' : '  → 有 ' + bad + ' 个未命中，需人工核查');

// ── 失效类引用检查 ──
say('');
say('════ 失效类引用检查 ════');
for (const cls of ['cmd-title-actions', 'md-actions', 'btn-disabled']) {
  say('  ' + cls + '：wxml 引用 ' + (wxml.match(new RegExp(cls, 'g')) || []).length
    + ' 处，wxss 定义 ' + (fs.readFileSync(path.join(ROOT, 'miniprogram/pages/admin/admin.wxss'), 'utf8').match(new RegExp('\\.' + cls, 'g')) || []).length + ' 条');
}

fs.writeFileSync(path.join(ROOT, 'scripts/_admin_tiles_verify_out.txt'), out.join('\n') + '\n', 'utf8');
