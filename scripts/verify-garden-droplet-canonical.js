#!/usr/bin/env node
/**
 * 守卫：garden 水滴字段口径统一（权威 = droplet 单数）
 *
 * 背景（2026-10-17）：
 *   `droplets`(旧字段) 与 `droplet`(当前余额) 长期漂移，且被不同读写路径分别改写：
 *     - 听风小院：droplet=611（真实余额） / droplets=1415（旧值虚高）
 *     - 捍卫周末：droplet=12  / droplets=95
 *     - 出现负余额 droplet=-114（消费判断读了虚高 droplets ⇒ 允许超支）
 *   `happyRank` 曾用 `u.droplets ?? u.droplet`（复数优先）⇒ 榜上显示 1415 而非 12/611。
 *
 * 规范（与 `qq-bot-webhook` 一致：`u.droplet != null ? u.droplet : u.droplets`）：
 *   读取一律 **droplet 优先** —— `droplet ?? droplets ?? waterDroplets ?? 0`。
 *
 * 本守卫锁三件事：
 *   ① 所有已知读取点必须是 droplet 优先（正向断言）；
 *   ② 全 gardenApi/_src + 两个前端文件不得出现 droplets 优先的读取（反向断言，带右边界防误报）；
 *   ③ 只写 droplets 的发放路径必须补齐 droplet（否则新奖励在 droplet 优先读取下不可见）。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

let pass = 0, fail = 0;
function ok(name, cond, hint) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (hint ? '  — ' + hint : '')); }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ── ① 已知读取点：必须 droplet 优先 ──
const READERS = [
  'cloudfunctions/gardenApi/_src/happyRank/index.js',
  'cloudfunctions/gardenApi/_src/happyGetUserInfo/index.js',
  'cloudfunctions/gardenApi/_src/happyBuyItem/index.js',
  'cloudfunctions/gardenApi/_src/happyCutting/index.js',
  'cloudfunctions/gardenApi/_src/happyFertilize/index.js',
  'cloudfunctions/gardenApi/_src/happyHarvest/index.js',
  'cloudfunctions/gardenApi/_src/happyPesticide/index.js',
  'cloudfunctions/gardenApi/_src/happyRemoveDead/index.js',
  'cloudfunctions/gardenApi/_src/happyWater/index.js',
  'cloudfunctions/gardenApi/_src/plantGame/index.js',
  'cloudfunctions/gardenApi/_src/pointsManager/index.js',
  'miniprogram/subpackages/garden/exchange/exchange.js',
];
const RE_DROPLET_FIRST = /droplet\s*(\?\?|\|\|)\s*[\w.]*droplets/;
for (const f of READERS) {
  let src = '';
  try { src = read(f); } catch (e) { ok(f + ' 可读', false, '文件不存在'); continue; }
  ok(f + ' → 水滴读取 droplet 优先', RE_DROPLET_FIRST.test(src),
    '未找到 `droplet ?? droplets` / `droplet || droplets`，可能又被写回复数优先');
}

// ── ② 反向断言：不得存在 droplets 优先的读取（要求后面确实出现 .droplet，防「droplets || 0」误报）──
const RE_DROPLETS_FIRST = /\.droplets\s*(\?\?|\|\|)\s*[\w.]*\.droplet\b/;
const SCAN_DIRS = ['cloudfunctions/gardenApi/_src'];
const SCAN_FILES = [
  'miniprogram/subpackages/garden/exchange/exchange.js',
  'miniprogram/subpackages/garden/garden.js',
  'miniprogram/subpackages/huahua/content/cloudPlant/cloudPlant.js',
];
function walk(dir, out) {
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name).replace(/\\/g, '/');
    const abs = path.join(ROOT, rel);
    const st = fs.statSync(abs);
    if (st.isDirectory()) { if (name !== 'node_modules') walk(rel, out); }
    else if (name.endsWith('.js')) out.push(rel);
  }
}
const scanList = [];
for (const d of SCAN_DIRS) walk(d, scanList);
scanList.push(...SCAN_FILES);

const offenders = [];
for (const f of scanList) {
  const bad = read(f).split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => RE_DROPLETS_FIRST.test(line));
  for (const b of bad) offenders.push(`${f}:${b.n}  ${b.line.trim()}`);
}
ok('全仓无「droplets 优先」读取（droplets ?? / || ...droplet）', offenders.length === 0,
  offenders.length ? '\n' + offenders.join('\n') : '');

// ── ③ 发放路径必须同时写 droplet ──
const claim = read('cloudfunctions/gardenApi/_src/happyClaimTaskReward/index.js');
ok('happyClaimTaskReward 领奖同时写 droplet（否则奖励在 droplet 优先读取下不可见）',
  /updateData\.droplet\s*=\s*_\.inc/.test(claim) && /updateData\.droplets\s*=\s*_\.inc/.test(claim),
  '只写了 droplets 或只写了 droplet，两字段会再次漂移');

const funTest = read('cloudfunctions/gardenApi/_src/funTest/index.js');
ok('funTest 花语占卜奖励同时写 droplet',
  /droplet:\s*_\.inc\(reward\)/.test(funTest),
  '占卜奖励只写了 droplets ⇒ 用户领了看不到');

// ── ④ happyRank 专项（用户直接可见的榜单口径）──
const rank = read('cloudfunctions/gardenApi/_src/happyRank/index.js');
ok('happyRank 榜单值取 droplet（不是 droplets）', /droplets:\s*u\.droplet\s*\?\?/.test(rank),
  '榜单 value 仍以 droplets 优先 ⇒ 会再次显示虚高值');

console.log(`\n${fail === 0 ? '✅ 全部通过' : '❌ 失败 ' + fail + ' 项'}（通过 ${pass} / 失败 ${fail}）`);
process.exit(fail === 0 ? 0 : 1);
