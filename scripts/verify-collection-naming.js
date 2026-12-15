#!/usr/bin/env node
/**
 * verify-collection-naming.js
 * 集合命名一致性 + 完整性守卫（花园小助手合并用）
 *
 * 目标：
 *  B. 完整性（致命）——扫描 flower-miniprogram 与 BOTbuddy 已合并的 garden 子包源码，
 *     所有 `collection('X')` 引用必须存在于 initGardenAll 的 ALL_COLLECTIONS 中；
 *     任一被引用却未建的集合 => 失败（这能自动验证「补齐集合」是否真的补齐了）。
 *  C. 命名一致性（报告不阻断）——ALL_COLLECTIONS 内若存在「归一化后同名」的双写
 *     （驼峰/蛇形，如 careNotes / care_notes），报告为待统一项，作为技术债务跟踪，不阻断构建。
 *  A. 自证项——守卫自身正确性，坏样例必须被检测出，好样例不得误报。
 *
 * 用法：node scripts/verify-collection-naming.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INIT = path.join(ROOT, 'cloudfunctions/gardenApi/_src/initGardenAll/index.js');
const FLOWER = 'E:/Desktop/flower-miniprogram';
const GARDEN_SUB = path.join(ROOT, 'miniprogram/subpackages/garden');

let pass = true;
function ok(cond, msg) {
  console.log((cond ? '  ✅ ' : '  ❌ ') + msg);
  if (!cond) pass = false;
}

/** 解析 initGardenAll 的 ALL_COLLECTIONS 数组 */
function parseAllCollections(file) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(/const\s+ALL_COLLECTIONS\s*=\s*\[([\s\S]*?)\];/);
  if (!m) throw new Error('在 ' + file + ' 中找不到 ALL_COLLECTIONS');
  return [...m[1].matchAll(/["']([a-zA-Z0-9_]+)["']/g)].map(x => x[1]);
}

/** 递归扫描目录下所有 collection('X') 引用，排除 node_modules */
function scanRefs(dir) {
  const found = new Set();
  if (!fs.existsSync(dir)) return found;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules') continue;
        walk(p);
      } else if (e.name.endsWith('.js')) {
        const t = fs.readFileSync(p, 'utf8');
        for (const mm of t.matchAll(/collection\(['"]([a-zA-Z0-9_]+)['"]\)/g)) found.add(mm[1]);
      }
    }
  })(dir);
  return found;
}

/** 归一化：小写并去掉非字母数字（驼峰/蛇形归一） */
function normalize(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ══════════════════════════════════════════════════════════
//  A. 自证项
// ══════════════════════════════════════════════════════════
console.log('════ A. 自证项（守卫自身正确性）════');
const fakeCollision = ['users', 'careNotes', 'care_notes'];
const g0 = {};
fakeCollision.forEach(n => { const k = normalize(n); (g0[k] = g0[k] || []).push(n); });
const coll = Object.values(g0).filter(g => g.length > 1);
ok(coll.length === 1 && coll[0].length === 2, '能检测出 careNotes / care_notes 双写');

const clean = ['users', 'flowers', 'my_garden'];
const g1 = {};
clean.forEach(n => { const k = normalize(n); (g1[k] = g1[k] || []).push(n); });
ok(Object.values(g1).every(g => g.length === 1), '对无冲突集合不误报');

// ══════════════════════════════════════════════════════════
//  B. 集合完整性
// ══════════════════════════════════════════════════════════
console.log('\n════ B. 集合完整性（代码引用的集合必须已建）════');
const all = parseAllCollections(INIT);
console.log('  initGardenAll 当前集合数：' + all.length);

const refs = new Set([
  ...scanRefs(path.join(FLOWER, 'cloudfunctions')),
  ...scanRefs(path.join(FLOWER, 'miniprogram')),
  ...scanRefs(GARDEN_SUB)
]);
console.log('  源码中 collection(\'X\') 引用去重数：' + refs.size);

const missing = [...refs].filter(r => !all.includes(r)).sort();
ok(missing.length === 0, '所有源码引用的集合均在 ALL_COLLECTIONS 中（缺失 ' + missing.length + ' 个）');
if (missing.length) {
  console.log('  ❌ 缺失集合：');
  missing.forEach(m => console.log('     - ' + m));
}

// ══════════════════════════════════════════════════════════
//  C. 命名一致性（双写检测，报告不阻断）
// ══════════════════════════════════════════════════════════
console.log('\n════ C. 命名一致性（驼峰/蛇形双写，待统一）════');
const g3 = {};
all.forEach(n => { const k = normalize(n); (g3[k] = g3[k] || []).push(n); });
const dups = Object.values(g3).filter(g => g.length > 1).map(g => g.join(' / ')).sort();
console.log('  检测到双写 ' + dups.length + ' 组：');
dups.forEach(d => console.log('    ⚠️  ' + d));
console.log('  （双写为历史兼容保留，不阻断构建；flower 前端统一命名后本项应归零）');

console.log('\n' + (pass
  ? '✅ verify-collection-naming：通过（完整性 OK，双写仅作报告）'
  : '❌ verify-collection-naming：存在缺失集合，需补齐'));
process.exit(pass ? 0 : 1);
