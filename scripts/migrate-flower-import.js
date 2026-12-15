#!/usr/bin/env node
/**
 * flower-miniprogram → BOTbuddy 云数据库/云存储 迁移【导入器】
 * ------------------------------------------------------------------
 * 方案（已与主人确认）：
 *   1) 手动从 flower 云开发控制台「数据库 → 导出」得到集合 JSON；
 *   2) 手动从 flower 云存储下载 images/flowers/* 到本地 migration_inbox/storage/；
 *   3) 本脚本复用已登录的 tcb 会话，把数据写入 BOTbuddy 目标环境
 *      （cloudbase-d8gcdoa9h7d98e3aa），并：
 *        - 集合：按 _id 跳过已存在（upsert，不覆盖现有花园数据）；
 *        - 存储：按相对路径重建，并改写所有 cloud:// 旧引用为新环境前缀。
 *
 * 重要限制（已实证）：
 *   - 两项目 AppID 不同（flower=wxc714f95e9f2d03d6 / BOTbuddy=wx12d6bd16e17f7785），
 *     仅迁移「内容类」集合（flowers / care_tips），不迁用户态数据。
 *   - tcb 当前会话看不到 flower 源环境 huahui-4g27gar67673af20（env not found），
 *     故源侧只能手动导出，导入侧脚本可自动化。
 *   - CloudBase 无跨环境服务端拷贝，存储必须下载→上传；fileID 前缀必变，已自动改写。
 *
 * 默认 DRY-RUN（只读探测 + 打印计划，不写入）。
 *   --apply     真正执行上传 + 插入
 *   --selftest  端到端探针：插入/上传/改写/回读/清理（专用于验证本脚本）
 *
 * 用法：
 *   node scripts/migrate-flower-import.js                 # 预演（不写）
 *   node scripts/migrate-flower-import.js --apply         # 正式导入
 *   node scripts/migrate-flower-import.js --selftest      # 自检
 */
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TCB_BIN = process.env.TCB_BIN ||
  'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const ROOT = path.resolve(__dirname, '..');               // scripts/.. = 仓库根
const INBOX = path.join(ROOT, 'migration_inbox');
const STORAGE_INBOX = path.join(INBOX, 'storage');

function getTargetEnv() {
  try {
    const rc = JSON.parse(fs.readFileSync(path.join(ROOT, 'cloudbaserc.json'), 'utf8'));
    return rc.envId || (rc.env && rc.env.envId);
  } catch (e) { return null; }
}
const TARGET_ENV = process.env.TARGET_ENV || getTargetEnv() || 'cloudbase-d8gcdoa9h7d98e3aa';

// 仅迁移 huahua 分包真正依赖、且 flower 有源的集合
const COLLECTIONS = [
  { name: 'flowers', file: 'flowers.json' },
  { name: 'care_tips', file: 'care_tips.json' },
];

// ── 底层 tcb 调用 ──────────────────────────────────────────────
// tcb 实为 shell 脚本，必须经由 sh 启动（Windows 下直接 execFile 或 node 启动都会失败）
function runTcb(args) {
  return new Promise((resolve) => {
    execFile('sh', [TCB_BIN, ...args], { maxBuffer: 128 * 1024 * 1024 }, (err, stdout, stderr) => {
      // 合并 stdout+stderr：tcb 部分结果（如 storage url）输出在 stderr
      resolve({ code: err ? (err.code || 1) : 0, stdout: (stdout || '') + (stderr || '') });
    });
  });
}

// 在可能夹带人类可读文本的输出中，按括号深度截取首个配平的 JSON 片段
function extractBalanced(s, open, close) {
  const start = s.indexOf(open);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return s.slice(start, i + 1); }
  }
  return null;
}

// 云开发 NoSQL 执行：传入 { find/insert/... } 内层对象，自动包成 MgoCommand
// 注意：tcb 返回结构是双数组 [[ commandResult ]]，这里解包出 commandResult
//   - QUERY → [doc, ...]（文档数组）
//   - INSERT/DELETE → { n, ok, ... }（操作结果对象）
async function nosql(table, type, innerObj) {
  const outer = [{ TableName: table, CommandType: type, Command: JSON.stringify(innerObj) }];
  const { stdout } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
  const slice = extractBalanced(stdout, '[', ']');
  if (!slice) return [];
  try {
    const parsed = JSON.parse(slice);
    return (Array.isArray(parsed) && parsed.length) ? parsed[0] : parsed;
  } catch (e) { return []; }
}

function extractList(res) {
  if (Array.isArray(res)) return res;          // QUERY 直接就是文档数组
  const d = res && res.data;
  if (!d) return [];
  if (Array.isArray(d)) return d;
  if (Array.isArray(d.list)) return d.list;
  if (Array.isArray(d.documents)) return d.documents;
  return [];
}

async function tcbUpload(localPath, cloudPath) {
  const { stdout } = await runTcb(['storage', 'upload', localPath, cloudPath, '--json']);
  const slice = extractBalanced(stdout, '{', '}');
  return slice ? JSON.parse(slice) : {};
}

async function tcbUrl(cloudPath) {
  const { stdout } = await runTcb(['storage', 'url', cloudPath]);
  const m = stdout.match(/https:\/\/([^\s]+\.tcb\.qcloud\.la)\//);
  return m ? 'https://' + m[1] : null;
}

// 通过探针上传 + 临时 URL 解析出目标环境 fileID 前缀（cloud://<env>.<bucketHash>/）
async function deriveNewPrefix() {
  const probeCloud = 'migration_probe/_prefix_probe.txt';
  const tmp = path.join(os.tmpdir(), 'mfx_probe.txt');
  fs.writeFileSync(tmp, 'x');
  await tcbUpload(tmp, probeCloud);
  const url = await tcbUrl(probeCloud);
  await runTcb(['storage', 'rm', probeCloud]);
  fs.unlinkSync(tmp);
  if (!url) throw new Error('无法从 tcb storage url 解析 bucket hash');
  const host = url.replace('https://', '').split('/')[0]; // 636c-...-1425488670.tcb.qcloud.la
  const bucketHash = host.replace(/\.tcb\.qcloud\.la$/, '');
  return `cloud://${TARGET_ENV}.${bucketHash}/`;
}

// ── 数据规整 ───────────────────────────────────────────────────
// CloudBase 控制台导出的扩展 JSON（{$oid}/{$date}/{$numberInt} 等）→ 原生值
function normalizeValue(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if ('$oid' in v) return v.$oid;
    if ('$date' in v) return typeof v.$date === 'string' ? v.$date
      : (v.$date && v.$date.$numberLong ? Number(v.$date.$numberLong) : v.$date);
    if ('$numberInt' in v) return Number(v.$numberInt);
    if ('$numberDouble' in v) return Number(v.$numberDouble);
    if ('$numberLong' in v) return Number(v.$numberLong);
    const out = {};
    for (const k of Object.keys(v)) out[k] = normalizeValue(v[k]);
    return out;
  }
  if (Array.isArray(v)) return v.map(normalizeValue);
  return v;
}

function loadExport(file) {
  const raw = fs.readFileSync(file, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);            // 数组 或 { data/list/records: [...] }
  } catch (e) {
    // 兜底：JSONL（控制台导出常见，每行一个文档）
    data = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
  }
  if (Array.isArray(data)) { /* ok */ }
  else if (data && Array.isArray(data.data)) data = data.data;
  else if (data && Array.isArray(data.list)) data = data.list;
  else if (data && Array.isArray(data.records)) data = data.records;
  else throw new Error('无法识别的导出格式: ' + file);
  return data.map(normalizeValue);
}

// 把任意字符串/数组/对象里的旧 cloud://<env>.<hash>/<rel> 改写为 新前缀 + 相同相对路径
function remapFileIds(value, newPrefix) {
  if (typeof value === 'string') {
    return value.replace(/cloud:\/\/[^/]+\/([^\s"')]+)/g, (_m, rel) => newPrefix + rel);
  }
  if (Array.isArray(value)) return value.map((v) => remapFileIds(v, newPrefix));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = remapFileIds(value[k], newPrefix);
    return out;
  }
  return value;
}

// ── 单文档 upsert（按 _id 跳过已存在）────────────────────────────
async function docExists(coll, _id) {
  const res = await nosql(coll, 'QUERY', { find: coll, filter: { _id }, limit: 1 });
  return extractList(res).length > 0;
}
async function insertDoc(coll, doc) {
  return nosql(coll, 'INSERT', { insert: coll, documents: [doc] });
}
async function deleteDoc(coll, _id) {
  return nosql(coll, 'DELETE', { delete: coll, deletes: [{ q: { _id }, limit: 1 }] });
}

// ── 主流程 ──────────────────────────────────────────────────────
function walkFiles(dir, rel, acc) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walkFiles(p, r, acc);
    else acc.push({ local: p, cloud: r });
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const selftest = process.argv.includes('--selftest');
  if (selftest) return runSelftest();
  if (!apply) console.log('⚠️  DRY-RUN 模式（不写入）。加 --apply 才真正执行上传+插入。\n');

  console.log(`目标环境 : ${TARGET_ENV}`);
  console.log(`收件箱   : ${INBOX}`);
  const newPrefix = await deriveNewPrefix();
  console.log(`新前缀   : ${newPrefix}\n`);

  // 1) 存储：按相对路径重建
  if (fs.existsSync(STORAGE_INBOX)) {
    const files = [];
    walkFiles(STORAGE_INBOX, '', files);
    console.log(`[存储] 待上传文件数: ${files.length}`);
    for (const f of files) {
      if (apply) await tcbUpload(f.local, f.cloud);
      console.log(`  ${apply ? '↑' : '·'} ${f.cloud}`);
    }
  } else {
    console.log('[存储] migration_inbox/storage 不存在，跳过');
  }

  // 2) 集合：upsert（按 _id 跳过已存在）
  for (const c of COLLECTIONS) {
    const file = path.join(INBOX, c.file);
    if (!fs.existsSync(file)) {
      console.log(`\n[集合 ${c.name}] 导出文件缺失: ${c.file} → 跳过`);
      continue;
    }
    const docs = loadExport(file);
    console.log(`\n[集合 ${c.name}] 文档数: ${docs.length}`);
    let inserted = 0, skipped = 0, failed = 0;
    for (const doc of docs) {
      const remapped = remapFileIds(doc, newPrefix);
      let action;
      if (apply) {
        try {
          if (await docExists(c.name, remapped._id)) { action = '跳过(已存在)'; skipped++; }
          else { await insertDoc(c.name, remapped); action = '插入'; inserted++; }
        } catch (e) { action = '失败:' + e.message; failed++; }
      } else {
        const exists = await docExists(c.name, remapped._id);
        action = exists ? '跳过(已存在)' : '插入';
        exists ? skipped++ : inserted++;
      }
      console.log(`  [${action}] _id=${remapped._id}`);
    }
    console.log(`  => 计划插入 ${inserted}, 跳过 ${skipped}, 失败 ${failed}`);
  }
  console.log('\n完成。' + (apply ? '' : '（DRY-RUN，未写入）'));
}

// ── 端到端自检（插入/上传/改写/回读/清理）──────────────────────
async function runSelftest() {
  console.log('=== SELFTEST：端到端探针（结束后自动清理）===');
  const newPrefix = await deriveNewPrefix();
  const ts = Date.now();
  const probeId = 'migration_selftest_' + ts;
  const probeCloud = 'images/flowers/_selftest_' + ts + '.png';
  const tmp = path.join(os.tmpdir(), 'mfx_img.png');
  // 1x1 透明 PNG
  fs.writeFileSync(tmp, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMCAQDJ/3pUAAAAAElFTkSuQmCC', 'base64'));

  try {
    await tcbUpload(tmp, probeCloud);
    const oldFileId = 'cloud://huahui-4g27gar67673af20.6875-huahui-4g27gar67673af20-1326062003/' + probeCloud;
    const doc = { _id: probeId, name: 'SELFTEST', images: [oldFileId] };
    const remapped = remapFileIds(doc, newPrefix);
    console.log('  原引用 :', oldFileId);
    console.log('  改写后 :', remapped.images[0]);
    if (!remapped.images[0].startsWith(newPrefix)) throw new Error('前缀改写失败');

    await insertDoc('flowers', remapped);
    const res = await nosql('flowers', 'QUERY', { find: 'flowers', filter: { _id: probeId }, limit: 1 });
    const back = extractList(res)[0];
    const ok = !!back && Array.isArray(back.images) && back.images[0] === remapped.images[0];
    console.log('  回读   :', back && back.images);
    console.log(ok ? 'SELFTEST PASS ✅' : 'SELFTEST FAIL ❌');
    return ok;
  } finally {
    try { await deleteDoc('flowers', probeId); } catch (e) {}
    try { await runTcb(['storage', 'rm', probeCloud]); } catch (e) {}
    try { fs.unlinkSync(tmp); } catch (e) {}
    console.log('SELFTEST 清理完成');
  }
}

main().then((ok) => {
  if (process.argv.includes('--selftest')) process.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('❌ 运行出错:', e.message);
  process.exit(1);
});
