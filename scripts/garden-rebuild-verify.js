#!/usr/bin/env node
/**
 * 守卫：花园「重建玩法 + 认领补偿」链路完整性（部署前本地自检）
 * ───────────────────────────────────────────────────────────────────────
 * 背景：旧小程序云环境停用、进度数据不可恢复，改为「玩法原样重建 + 用户重新起步 +
 *       按认领凭据一次性补偿」。代码层早已完成，真正风险在「部署前资产/注册/密钥/
 *       台账集合/发放 handler 任一处缺失」——这些故障多数是静默空数据，不报错。
 *
 * 本守卫锁死五组：
 *   A. 玩法资产与入口注册（子包 / handler / 种子 / app.json / 插片 / shim / 云函数注册）
 *   B. 重建必备能力（新用户自动建档、一键建库含 compensation_records、exp 自动推导等级）
 *   C. 补偿链路（gardenCompensate 的 fail-closed / 幂等 / 双写 / dryRun、_build.py 防误跑闸门）
 *   D. 密钥（四函数引用、gardenApi fail-closed）
 *   E. 旧环境硬编码（否定断言 + 反例注入自证）
 *
 * ⚠️ 每条否定断言都配自证项：先证明「提取数 > 0」，再证明「检测器能把反例判红」，
 *    避免出现「正则写错 ⇒ 永远 0 命中 ⇒ 永远全绿」的假绿。
 *
 * 用法：node scripts/garden-rebuild-verify.js   → 退出码 0 即全绿
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const P = (rel) => path.join(ROOT, rel);
const SRC = P('cloudfunctions/gardenApi/_src');
const HANDLER = path.join(SRC, 'gardenCompensate', 'index.js');

let pass = 0, fail = 0;
function ok(name, cond, hint) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (hint ? '  — ' + hint : '')); }
}
function read(rel) {
  try { return fs.readFileSync(P(rel), 'utf8'); } catch (e) { return ''; }
}
function exists(rel) { return fs.existsSync(P(rel)); }
function walk(dir, exts, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(abs, exts, out); }
    else if (exts.indexOf(path.extname(e.name).toLowerCase()) >= 0) out.push(abs);
  }
  return out;
}

// 剔除 JS 注释（不做完整语法解析，但覆盖 // 与 /* */ 与字符串内的误判）
function stripComments(src) {
  let out = '', i = 0, state = 'code', quote = '';
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = 'str'; quote = c; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += '\n'; } i++; continue; }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i += 2; } else i++; continue; }
    if (state === 'str') {
      out += c;
      if (c === '\\') { out += (n || ''); i += 2; continue; }
      if (c === quote) state = 'code';
      i++; continue;
    }
  }
  return out;
}

console.log('\n花园「重建玩法 + 认领补偿」部署前自检\n');

// ───────── A. 玩法资产与入口注册 ─────────
console.log('A. 玩法资产与入口注册');
const wxmls = walk(P('miniprogram/subpackages/garden'), ['.wxml'], []);
ok('S1 自证：garden 子包 wxml 提取数 > 0', wxmls.length > 0, '实际 ' + wxmls.length);
ok('garden 子包页面数 ≥ 13（13 页玩法完整）', wxmls.length >= 13, '实际 ' + wxmls.length);

const handlerDirs = fs.readdirSync(SRC).filter((n) => fs.existsSync(path.join(SRC, n, 'index.js')));
ok('S2 自证：gardenApi handler 提取数 > 0', handlerDirs.length > 0, '实际 ' + handlerDirs.length);
ok('gardenApi handler 目录数 ≥ 124（原 123 个 + 新增 gardenCompensate）', handlerDirs.length >= 124, '实际 ' + handlerDirs.length);
ok('gardenApi 入口自动加载所有 handler 目录', /fs\.readdirSync\(srcDir\)/.test(read('cloudfunctions/gardenApi/index.js')));

for (const f of ['crops.json', 'deco_items.json', 'pets.json']) {
  const rel = 'cloudfunctions/gardenSeed/' + f;
  let n = 0;
  try { n = JSON.parse(read(rel)).length; } catch (e) { /* 保持 0 */ }
  ok('静态种子 ' + f + ' 存在且非空', n > 0, '条数 ' + n);
}
const rc = read('cloudbaserc.json');
for (const fn of ['gardenApi', 'gardenSeed', 'qq-bot-api', 'qq-bot-webhook', 'qq-bot-scheduler', 'points-migrate']) {
  ok('cloudbaserc.json 注册 ' + fn, rc.indexOf('"name": "' + fn + '"') >= 0);
}

const appJson = read('miniprogram/app.json');
ok('app.json 注册 subpackages/garden', appJson.indexOf('"root": "subpackages/garden"') >= 0);
const manifest = read('miniprogram/utils/slices-manifest.js');
ok('slices-manifest 注册 garden_game 插片（requiresBot:false）',
  /id:\s*'garden_game'/.test(manifest) && /requiresBot:\s*false/.test(manifest));
const appJs = read('miniprogram/app.js');
ok('app.js 存在云函数 shim（GARDEN_CLOUD_WHITELIST）', appJs.indexOf('GARDEN_CLOUD_WHITELIST') >= 0);

// ───────── B. 重建必备能力 ─────────
console.log('\nB. 重建必备能力（用户重新起步）');
const getInfo = read('cloudfunctions/gardenApi/_src/happyGetUserInfo/index.js');
ok('happyGetUserInfo 自动建档（users.add）', /collection\('users'\)\.add/.test(getInfo));
ok('新用户初始水滴 20 且双字段兼容', /droplet:\s*20/.test(getInfo) && /droplets:\s*20/.test(getInfo));
ok('新用户初始种子 bag.seed_daisy', /seed_daisy:\s*1/.test(getInfo));
ok('水滴读取 droplet 优先（权威单数）', /droplet\s*\?\?\s*user\.droplets/.test(getInfo));

const initAll = read('cloudfunctions/gardenApi/_src/initGardenAll/index.js');
ok('initGardenAll 幂等建库（createCollectionIfNotExists）', /createCollectionIfNotExists/.test(initAll));
ok('initGardenAll 含 compensation_records 集合', /"compensation_records"/.test(initAll));
ok('initGardenAll 含 claimId 索引', /compensation_claimId/.test(initAll));
const levelInfo = read('cloudfunctions/gardenApi/_src/happyGetLevelInfo/index.js');
ok('等级由累计 exp 自动推导（levelConfig）', /levelConfig/.test(levelInfo) && /maxLevel\s*>\s*currentLevel/.test(levelInfo));

// ───────── C. 补偿链路 ─────────
console.log('\nC. 补偿链路');
const h = read('cloudfunctions/gardenApi/_src/gardenCompensate/index.js');
ok('S3 自证：gardenCompensate 源码可读且非空', h.length > 500, '实际长度 ' + h.length);
for (const [name, needle] of [
  ['handler 自注册', "_reg.register('gardenCompensate'"],
  ['服务密钥 fail-closed', 'process.env.GARDEN_SVC_KEY'],
  ['claimId 幂等：done 跳过', "prior.status === 'done'"],
  ['claimId 幂等：pending 拒绝重入', "prior.status === 'pending'"],
  ['先占位再发放', "status: 'pending', attempt"],
  ['水滴双写防漂移', 'patch.droplets = _.inc'],
  ['水滴读取 droplet 优先', 'u.droplet ?? u.droplets'],
  ['支持 dryRun 预览（不写入）', 'ev.dryRun === true'],
  ['审计凭据必填', 'evidence'],
  ['等级不直接改（只加 exp）', 'patch.exp = _.inc']
]) ok(name, h.indexOf(needle) >= 0, '缺少片段: ' + needle);

// 否定断言：新 handler 不得出现 droplets 优先读取（配反例注入自证）
const RE_DROPLETS_FIRST = /\.droplets\s*(\?\?|\|\|)\s*[\w.]*\.droplet\b/;
ok('S4 自证：droplets 优先反例能被检测', RE_DROPLETS_FIRST.test('const x = u.droplets ?? u.droplet;'));
const hClean = stripComments(h);
// 自证判据用「主体仍在」而非死比例：本文件注释占比高，写死 60% 会误报红
ok('S5 自证：注释剔除后主体代码仍在（exports.main / _reg.register）',
  hClean.indexOf('exports.main') >= 0 && hClean.indexOf('_reg.register') >= 0,
  '剔除后长度 ' + hClean.length + ' / 原 ' + h.length);
ok('gardenCompensate 无 droplets 优先读取', !RE_DROPLETS_FIRST.test(hClean));

const buildPy = read('cloudfunctions/gardenApi/_build.py');
ok('_build.py 有防误跑闸门（保护新增 handler 不被 rmtree 抹掉）',
  /GARDEN_REBUILD_FORCE/.test(buildPy) && /gardenCompensate/.test(buildPy));

const comp = read('scripts/garden-compensate.js');
ok('S6 自证：补偿脚本源码可读且非空', comp.length > 1000, '实际长度 ' + comp.length);
for (const [name, needle] of [
  ['默认 DRY-RUN（须显式 --apply）', 'IS_APPLY'],
  ['--apply 需 --yes 二次确认', 'IS_YES'],
  ['密钥来自环境变量、不落盘', 'process.env.GARDEN_SVC_KEY'],
  ['载荷里密钥为占位符', '__SET_YOUR_KEY__'],
  ['校验拒绝无凭据发放', '禁止无凭据发放'],
  ['本地 ledger 幂等', 'loadLedger'],
  ['失败即停、不假装成功', '停止后续发放']
]) ok(name, comp.indexOf(needle) >= 0, '缺少片段: ' + needle);
ok('认领名单模板存在', exists('migration_inbox/compensation/claims.template.csv'));

// ───────── D. 密钥 ─────────
console.log('\nD. 服务密钥（QQ 桥接 + 补偿发放共用的 fail-closed 通道）');
const cfFiles = walk(P('cloudfunctions'), ['.js'], []);
ok('S7 自证：cloudfunctions 下 JS 文件提取数 > 0', cfFiles.length > 0, '实际 ' + cfFiles.length);
const keyHits = cfFiles.filter((f) => {
  try { return fs.readFileSync(f, 'utf8').indexOf('GARDEN_SVC_KEY') >= 0; } catch (e) { return false; }
});
ok('S8 自证：GARDEN_SVC_KEY 引用文件数 > 0', keyHits.length > 0, '实际 ' + keyHits.length);
for (const rel of [
  'cloudfunctions/gardenApi/index.js',
  'cloudfunctions/points-migrate/index.js',
  'cloudfunctions/qq-bot-api/garden_bridge.js',
  'cloudfunctions/qq-bot-webhook/garden_bridge.js'
]) ok(rel + ' 引用 GARDEN_SVC_KEY', read(rel).indexOf('GARDEN_SVC_KEY') >= 0);
ok('gardenApi 代理身份 fail-closed（密钥未配置即拒绝）',
  /if\s*\(!SVC_KEY\)\s*return\s*''/.test(read('cloudfunctions/gardenApi/index.js')));

// ───────── E. 旧环境硬编码（否定断言 + 反例注入） ─────────
console.log('\nE. 旧环境硬编码（只允许出现在本守卫的检测器里）');
const BANNED = [
  'huahui-' + '4g27gar67673af20',
  'FLOWER_API_URL',
  '#小程序://' + '花园小助手'
];
const scanner = (text) => BANNED.filter((t) => text.indexOf(t) >= 0);
ok('S9 自证：反例注入必须被判红', scanner('const x = "' + BANNED[0] + '";').length > 0);
ok('S10 自证：干净文本不被误判', scanner('const x = "cloudbase-d8gcdoa9h7d98e3aa";').length === 0);
for (const rel of [
  'cloudfunctions/gardenApi/_src/gardenCompensate/index.js',
  'cloudfunctions/gardenApi/_src/initGardenAll/index.js',
  'scripts/garden-compensate.js',
  'migration_inbox/compensation/claims.template.csv'
]) {
  const hits = scanner(stripComments(read(rel)));
  ok(rel + ' 无旧环境引用', hits.length === 0, hits.join(', '));
}
ok('既有守卫 verify-no-legacy-garden-source.js 仍在（跑它做全仓口径检查）',
  exists('scripts/verify-no-legacy-garden-source.js'));

console.log('\n' + (fail === 0 ? '✅ 全部通过' : '❌ 失败 ' + fail + ' 项') + '（通过 ' + pass + ' / 失败 ' + fail + '）\n');
process.exit(fail === 0 ? 0 : 1);
