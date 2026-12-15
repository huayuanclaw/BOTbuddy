#!/usr/bin/env node
/**
 * 花园「重建玩法」· 一次性认领补偿发放脚本
 * ───────────────────────────────────────────────────────────────────────
 * 背景：旧小程序云环境已停用、用户进度数据不可恢复。BOTbuddy 小程序里的花园玩法
 *       代码已完整，采取「玩法原样重建 + 用户重新起步 + 按人工认领凭据一次性补偿」。
 *
 * 本脚本只做三件事：读认领名单 → 严格校验 → 调用 gardenApi 的 gardenCompensate 发放。
 * 真正的写入、幂等、审计台账都在云端 handler 内（本脚本不直连数据库）。
 *
 * 用法（在项目根目录 E:\Desktop\BOTbuddy 下执行）：
 *   node scripts/garden-compensate.js                     # DRY-RUN：只预览 + 生成载荷，不发放
 *   node scripts/garden-compensate.js --selftest         # 自检：解析/校验/反例注入/契约
 *   GARDEN_SVC_KEY=xxxx node scripts/garden-compensate.js --apply --yes
 *                                                      # 正式发放（逐条调 tcb fn invoke）
 *
 * 安全边界：
 *   ① 默认 DRY-RUN，--apply 必须同时带 --yes，且必须设置环境变量 GARDEN_SVC_KEY；
 *   ② 密钥永不写入任何生成文件（载荷文件里是占位符 __SET_YOUR_KEY__）；
 *   ③ 本地 ledger 跳过已发放编号，云端 handler 另有 claimId 幂等闸门（双保险）；
 *   ④ 返回的 code 无法解析时标记 unknown 并停止后续发放，要求人工核对，不假装成功。
 *
 * 依赖：正式发放需要本机 tcb CLI 已登录且指向 cloudbase-d8gcdoa9h7d98e3aa；
 *       无 CLI 时可把 outbox/payloads-*.json 逐条粘到 CloudBase 控制台「函数测试」。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'migration_inbox', 'compensation');
const CSV = path.join(DIR, 'claims.csv');
const TEMPLATE = path.join(DIR, 'claims.template.csv');
const OUT = path.join(DIR, 'outbox');
const LEDGER = path.join(DIR, 'ledger.json');
const HANDLER = path.join(ROOT, 'cloudfunctions', 'gardenApi', '_src', 'gardenCompensate', 'index.js');

const ARGV = process.argv.slice(2);
const IS_APPLY = ARGV.indexOf('--apply') >= 0;
const IS_SELFTEST = ARGV.indexOf('--selftest') >= 0;
const IS_YES = ARGV.indexOf('--yes') >= 0;

// 补偿档位：exp 对齐 cloudfunctions/gardenApi/_src/happyGetLevelInfo/index.js 的 levelConfig
// （等级不直接改，由累计 exp 自动推导）。数值是建议默认值，可直接改这里或在 CSV 里显式覆盖。
const TIERS = {
  T1: { label: 'Lv1-2 / 积分<500',     droplet: 100,  gold: 100,  points: 100,  exp: 0 },
  T2: { label: 'Lv3-4 / 500-2000',     droplet: 300,  gold: 300,  points: 500,  exp: 250 },
  T3: { label: 'Lv5-6 / 2000-5000',    droplet: 600,  gold: 600,  points: 1500, exp: 700 },
  T4: { label: 'Lv7-8 / 5000-10000',   droplet: 1000, gold: 1000, points: 3000, exp: 1350 },
  T5: { label: 'Lv9-10 / >10000',      droplet: 1600, gold: 1600, points: 6000, exp: 2700 }
};
const AMOUNT_KEYS = ['droplet', 'gold', 'points', 'exp'];
const MAX_SINGLE = 100000;

// ───────────────────────────── CSV ─────────────────────────────
function parseCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === '#') continue;
    const cells = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = !quoted;
      } else if (ch === ',' && !quoted) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells.map((s) => String(s).trim()));
  }
  return rows;
}

function claimsFromText(text) {
  const raw = parseCsv(text);
  if (!raw.length) throw new Error('名单为空（连表头都没有）');
  const head = raw[0].map((h) => h.toLowerCase());
  for (const need of ['claim_id', 'evidence']) {
    if (head.indexOf(need) < 0) throw new Error('缺少必需列: ' + need);
  }
  const idx = {};
  head.forEach((h, i) => { idx[h] = i; });
  return raw.slice(1).map((cells, i) => {
    const get = (k) => idx[k] === undefined ? '' : String(cells[idx[k]] === undefined ? '' : cells[idx[k]]).trim();
    return {
      claim_id: get('claim_id'),
      new_openid: get('new_openid'),
      qq_openid: get('qq_openid'),
      tier: get('tier').toUpperCase(),
      droplet: get('droplet'), gold: get('gold'), points: get('points'), exp: get('exp'),
      evidence: get('evidence'), operator: get('operator') || 'admin', note: get('note'),
      _row: i + 1
    };
  });
}

// ─────────────────────────── 校验 ───────────────────────────
function validate(rows) {
  const errors = [];
  const items = [];
  const seen = Object.create(null);
  const totals = { droplet: 0, gold: 0, points: 0, exp: 0 };

  for (const r of rows) {
    const at = '第 ' + r._row + ' 条';
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(r.claim_id)) errors.push(at + '：claim_id 不合法（3-64 位字母/数字/_/-）：' + r.claim_id);
    if (seen[r.claim_id]) errors.push(at + '：claim_id 重复（与第 ' + seen[r.claim_id] + ' 条相同）：' + r.claim_id);
    seen[r.claim_id] = r._row;
    if (!r.new_openid && !r.qq_openid) errors.push(at + '：new_openid 与 qq_openid 至少要填一个');
    if (!r.evidence) errors.push(at + '：缺少认领凭据 evidence（禁止无凭据发放）');

    const explicit = AMOUNT_KEYS.some((k) => r[k] !== '');
    const amounts = { droplet: 0, gold: 0, points: 0, exp: 0 };
    if (explicit) {
      for (const k of AMOUNT_KEYS) {
        if (r[k] === '') { amounts[k] = 0; continue; }
        if (!/^\d+$/.test(r[k])) { errors.push(at + '：' + k + ' 必须是非负整数，收到 "' + r[k] + '"'); continue; }
        const n = Number(r[k]);
        if (n > MAX_SINGLE) errors.push(at + '：' + k + ' 超过单项上限 ' + MAX_SINGLE);
        amounts[k] = n;
      }
    } else if (r.tier) {
      const t = TIERS[r.tier];
      if (!t) errors.push(at + '：未知档位 ' + r.tier + '（可选 T1~T5）');
      else for (const k of AMOUNT_KEYS) amounts[k] = t[k];
    } else {
      errors.push(at + '：既未填 tier，也未填任何显式额度');
    }
    if (!AMOUNT_KEYS.some((k) => amounts[k] > 0)) errors.push(at + '：四项补偿额全为 0，等于没有补偿');

    for (const k of AMOUNT_KEYS) totals[k] += amounts[k];
    items.push({ ...r, amounts, payload: makePayload(r, amounts) });
  }
  return { errors, items, totals };
}

function makePayload(r, amounts) {
  const p = {
    fn: 'gardenCompensate',
    __svcKey: '__SET_YOUR_KEY__',
    claimId: r.claim_id,
    droplet: amounts.droplet, gold: amounts.gold, points: amounts.points, exp: amounts.exp,
    evidence: r.evidence, operator: r.operator, note: r.note
  };
  if (r.new_openid) p.openid = r.new_openid;
  if (r.qq_openid) p.qqOpenid = r.qq_openid;
  if (r.tier) p.tier = r.tier;
  return p;
}

// ─────────────────────── 输出 / 台账 ───────────────────────
function stamp() {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
function loadLedger() {
  try { const j = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); return j && j.done ? j : { done: {} }; }
  catch (e) { return { done: {} }; }
}
function saveLedger(j) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(LEDGER, JSON.stringify(j, null, 2), 'utf8');
}
function printTable(items) {
  const pad = (s, n) => String(s).length >= n ? String(s).slice(0, n) : String(s) + ' '.repeat(n - String(s).length);
  console.log('  ' + pad('认领编号', 18) + pad('档位', 6) + pad('水滴', 9) + pad('金币', 9) + pad('积分', 9) + pad('经验', 9) + '身份 / 凭据');
  console.log('  ' + '-'.repeat(96));
  for (const i of items) {
    const who = i.new_openid ? ('openid:' + i.new_openid.slice(0, 12) + '…') : ('qq:' + i.qq_openid.slice(0, 12) + '…');
    console.log('  ' + pad(i.claim_id, 18) + pad(i.tier || '-', 6) + pad(i.amounts.droplet, 9) + pad(i.amounts.gold, 9)
      + pad(i.amounts.points, 9) + pad(i.amounts.exp, 9) + who + ' / ' + i.evidence);
  }
}

// tcb fn invoke 的 stdout 可能夹日志，尽量提取最后一个可解析的 JSON 对象
function extractJson(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { /* 继续 */ }
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '{') continue;
    try { const o = JSON.parse(t.slice(i)); if (o && typeof o === 'object') return o; } catch (e) { /* 继续 */ }
  }
  return null;
}

// ─────────────────────────── 主流程 ───────────────────────────
function runSelftest() {
  let pass = 0, fail = 0;
  const ok = (name, cond, hint) => {
    if (cond) { pass++; console.log('  ✅ ' + name); }
    else { fail++; console.log('  ❌ ' + name + (hint ? '  — ' + hint : '')); }
  };
  const HEADER = 'claim_id,new_openid,qq_openid,tier,droplet,gold,points,exp,evidence,operator,note\n';
  const parse = (body) => claimsFromText(HEADER + body);

  // 自证项：解析器必须先能提取出数据，否则后续否定断言全是假绿
  const good = parse('# 注释行\nC0001,oABCdef,,T3,,,,,IMG_001.png,admin,"含,逗号的备注"\n');
  ok('S1 解析器自证：合法样例提取数 = 1', good.length === 1, '实际 ' + good.length);
  ok('S1b 带引号逗号字段解析正确', good[0] && good[0].note === '含,逗号的备注');

  const vGood = validate(good);
  ok('合法样例校验零错误', vGood.errors.length === 0, vGood.errors.join(' | '));
  ok('合法样例按 T3 展开额度', vGood.items[0] && vGood.items[0].amounts.exp === 700 && vGood.items[0].amounts.droplet === 600);
  ok('载荷含 fn / claimId / evidence / 四项额度', (() => {
    const p = vGood.items[0].payload;
    return p.fn === 'gardenCompensate' && p.claimId === 'C0001' && p.evidence === 'IMG_001.png'
      && AMOUNT_KEYS.every((k) => typeof p[k] === 'number');
  })());
  ok('载荷不写明文密钥（占位符）', vGood.items[0].payload.__svcKey === '__SET_YOUR_KEY__');

  // 反例注入：每一条都必须被校验器判红（防「校验器失效 ⇒ 永远全绿」）
  const bad = [
    ['缺身份', 'C0002,,,T1,,,,,IMG_002.png,,\n'],
    ['缺凭据', 'C0003,oABC,,T1,,,,,,,\n'],
    ['重复编号', 'C0001,oABC,,T1,,,,,IMG_004.png,,\nC0001,oDEF,,T1,,,,,IMG_005.png,,\n'],
    ['未知档位', 'C0004,oABC,,Z9,,,,,IMG_006.png,,\n'],
    ['超额数值', 'C0005,oABC,,,100001,,,,IMG_007.png,,\n'],
    ['非数值', 'C0006,oABC,,,abc,,,,IMG_008.png,,\n'],
    ['额度全零', 'C0007,oABC,,,0,0,0,0,IMG_009.png,,\n']
  ];
  for (const [name, body] of bad) {
    let errs = [];
    try { errs = validate(parse(body)).errors; } catch (e) { errs = ['parse-error:' + e.message]; }
    ok('反例被拒：' + name, errs.length > 0);
  }

  // 云端 handler 契约（防止 handler 被 _build.py 抹掉 / 被改成 fail-open）
  let src = '';
  try { src = fs.readFileSync(HANDLER, 'utf8'); } catch (e) { /* 下面会红 */ }
  ok('S2 自证：handler 源码可读且非空', src.length > 500, '实际长度 ' + src.length);
  for (const [name, needle] of [
    ['handler 已自注册 gardenCompensate', "_reg.register('gardenCompensate'"],
    ['服务密钥 fail-closed', 'process.env.GARDEN_SVC_KEY'],
    ['claimId 幂等闸门（done 跳过）', "prior.status === 'done'"],
    ['pending 拒绝重入', "prior.status === 'pending'"],
    ['水滴双写防漂移', 'patch.droplets = _.inc'],
    ['水滴读取 droplet 优先', 'u.droplet ?? u.droplets'],
    ['先占位再发放', "status: 'pending', attempt"]
  ]) ok(name, src.indexOf(needle) >= 0, '缺少片段: ' + needle);

  console.log('\n' + (fail === 0 ? '✅ 自检全部通过' : '❌ 自检失败 ' + fail + ' 项') + '（通过 ' + pass + ' / 失败 ' + fail + '）');
  process.exit(fail === 0 ? 0 : 1);
}

function main() {
  if (IS_SELFTEST) return runSelftest();

  if (!fs.existsSync(CSV)) {
    console.error('✗ 未找到认领名单：' + CSV);
    console.error('  请先复制模板并填写：copy "' + TEMPLATE + '" "' + CSV + '"（或用资源管理器复制为 claims.csv）');
    process.exit(1);
  }
  let rows;
  try { rows = claimsFromText(fs.readFileSync(CSV, 'utf8')); }
  catch (e) { console.error('✗ 名单解析失败：' + e.message); process.exit(1); }
  if (!rows.length) { console.error('✗ 名单没有数据行（只有表头）'); process.exit(1); }

  const { errors, items, totals } = validate(rows);
  console.log('\n花园重建玩法 · 认领补偿  ' + (IS_APPLY ? '【正式发放】' : '【DRY-RUN 预览】'));
  console.log('名单：' + CSV + '（' + rows.length + ' 条）\n');
  if (errors.length) {
    console.error('✗ 校验未通过，共 ' + errors.length + ' 处问题（未执行任何发放）：');
    for (const e of errors) console.error('   - ' + e);
    process.exit(1);
  }
  printTable(items);
  console.log('\n  合计：水滴 ' + totals.droplet + ' · 金币 ' + totals.gold + ' · 积分 ' + totals.points + ' · 经验 ' + totals.exp);

  fs.mkdirSync(OUT, { recursive: true });
  const ts = stamp();
  const payloadFile = path.join(OUT, 'payloads-' + ts + '.json');
  fs.writeFileSync(payloadFile, JSON.stringify(items.map((i) => i.payload), null, 2), 'utf8');
  console.log('\n  载荷已生成：' + payloadFile + '（密钥为占位符，不含明文）');

  // 同时生成一份「可直接执行」的 Git Bash 重放脚本：自动通道不可用时，
  // 主人 export GARDEN_SVC_KEY 后 bash 该文件即可逐条发放（密钥只走环境变量，不落盘）。
  const invokeFile = path.join(OUT, 'invoke-' + ts + '.sh');
  const sh = [
    '#!/usr/bin/env bash',
    '# 花园认领补偿 · 手动重放脚本（由 garden-compensate.js 生成，不含任何密钥）',
    '# 用法：export GARDEN_SVC_KEY="<与四个云函数同值的密钥>" && bash "' + invokeFile.replace(/\\/g, '/') + '"',
    'set -u',
    ': "${GARDEN_SVC_KEY:?请先设置 GARDEN_SVC_KEY}"',
    'PAYLOADS="' + payloadFile.replace(/\\/g, '/') + '"',
    'N=' + items.length,
    'for ((i=0;i<N;i++)); do',
    '  export GARDEN_PAYLOAD=$(node -e \'const fs=require("fs");const a=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(JSON.stringify(a[Number(process.argv[2])]))\' "$PAYLOADS" "$i")',
    '  DATA=$(node -e \'const o=JSON.parse(process.env.GARDEN_PAYLOAD);o.__svcKey=process.env.GARDEN_SVC_KEY;process.stdout.write(JSON.stringify(o))\')',
    '  echo "=== [$((i+1))/$N] ==="',
    '  tcb fn invoke gardenApi --data "$DATA" || { echo "FAILED at index $i"; break; }',
    'done',
    ''
  ].join('\n');
  fs.writeFileSync(invokeFile, sh, 'utf8');
  console.log('  重放脚本：' + invokeFile);

  if (!IS_APPLY) {
    console.log('\n⚠️  DRY-RUN：未调用云端、未发放任何资源。');
    console.log('   核对无误后，二选一执行（密钥必须与四个云函数的 GARDEN_SVC_KEY 一致）：');
    console.log('   ① 自动通道：');
    console.log('      export GARDEN_SVC_KEY="<你的密钥>"   # PowerShell: $env:GARDEN_SVC_KEY="<你的密钥>"');
    console.log('      node scripts/garden-compensate.js --apply --yes');
    console.log('   ② 手动通道（Git Bash）：');
    console.log('      export GARDEN_SVC_KEY="<你的密钥>" && bash "' + invokeFile.replace(/\\/g, '/') + '"');
    return;
  }

  if (!IS_YES) { console.error('\n✗ --apply 必须同时带 --yes（防止误执行）。'); process.exit(1); }
  const key = String(process.env.GARDEN_SVC_KEY || '').trim();
  if (!key) { console.error('\n✗ 未设置环境变量 GARDEN_SVC_KEY，拒绝发放（密钥不落盘）。'); process.exit(1); }

  // 经 bash 调用 tcb：Git Bash 下走 npm 的 shell shim，避开 Windows 上 .cmd 无法被
  // child_process 直接 spawn 的限制。payload 与密钥都走环境变量，命令行不含用户数据。
  const INVOKE = 'DATA=$(node -e \'const o=JSON.parse(process.env.GARDEN_PAYLOAD);'
    + 'o.__svcKey=process.env.GARDEN_SVC_KEY;process.stdout.write(JSON.stringify(o))\')'
    + ' && tcb fn invoke gardenApi --data "$DATA"';
  const probe = spawnSync('bash', ['--version'], { encoding: 'utf8', timeout: 30000 });
  if (probe.error || probe.status !== 0) {
    console.error('\n✗ 本机 bash 不可用（自动通道需要 Git Bash）。两条替代通道：');
    console.error('   1) 打开 Git Bash，按上面「手动通道」执行 ' + invokeFile);
    console.error('   2) 打开 ' + payloadFile + '，把每条 __SET_YOUR_KEY__ 换成真实密钥，');
    console.error('      逐条粘到 CloudBase 控制台 → gardenApi → 函数测试。');
    process.exit(1);
  }

  const ledger = loadLedger();
  const auditFile = path.join(OUT, 'audit-' + ts + '.jsonl');
  let doneCount = 0, skipped = 0, failed = 0;
  console.log('\n开始逐条调用 gardenApi / gardenCompensate …\n');

  for (const it of items) {
    if (ledger.done[it.claim_id]) { skipped++; console.log('  ⏭  ' + it.claim_id + ' 本地台账已发放，跳过'); continue; }
    const r = spawnSync('bash', ['-c', INVOKE], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, GARDEN_SVC_KEY: key, GARDEN_PAYLOAD: JSON.stringify(it.payload) }
    });
    const raw = (r.stdout || '') + (r.stderr || '');
    const obj = extractJson(r.stdout) || extractJson(r.stderr);
    const res = obj && obj.code !== undefined ? obj : (obj && obj.data && obj.data.code !== undefined ? obj.data : obj);
    const codeOk = !!(res && res.code === 0);
    const dup = !!(res && res.duplicate);
    const entry = { at: new Date().toISOString(), claimId: it.claim_id, ok: codeOk, duplicate: dup, code: res && res.code, msg: res && res.msg, raw: raw.slice(0, 2000) };
    fs.appendFileSync(auditFile, JSON.stringify(entry) + '\n', 'utf8');

    if (codeOk) {
      doneCount++;
      ledger.done[it.claim_id] = { at: entry.at, amounts: it.amounts, duplicate: dup };
      saveLedger(ledger);
      console.log('  ✅ ' + it.claim_id + (dup ? '（云端已发放，幂等跳过）' : ' 发放成功'));
    } else {
      failed++;
      console.error('  ❌ ' + it.claim_id + ' 失败/无法判定：' + ((res && res.msg) || raw.slice(0, 160) || '无输出'));
      console.error('     响应无法确认为成功 ⇒ 停止后续发放，请先核对云端台账 compensation_records 与 users 余额。');
      break;
    }
  }

  console.log('\n结果：成功 ' + doneCount + ' · 跳过 ' + skipped + ' · 失败 ' + failed);
  console.log('审计：' + auditFile);
  console.log('台账：' + LEDGER);
  if (failed > 0) {
    console.error('\n⚠️  存在失败项。请勿直接重跑：先用 CloudBase 控制台查询 compensation_records 中对应 claimId 的 status，');
    console.error('   status=done 表示已发放（重跑会幂等跳过）；status=pending/failed 需人工核对 users 余额后再处理。');
    process.exit(1);
  }
  console.log('\n✅ 补偿发放完成。请在小程序里用对应用户账号打开花园，核对水滴/金币/积分/等级。');
}

main();
