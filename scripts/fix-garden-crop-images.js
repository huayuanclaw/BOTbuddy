#!/usr/bin/env node
/**
 * fix-garden-crop-images.js
 * 修复 crops 集合 stageImages 的云存储 fileID 前缀：
 *   源环境 huahui-4g27gar67673af20 → 目标环境（当前 tcb 登录环境）
 *
 * 背景：crops 数据由 flower 项目迁入，stageImages 仍指向源环境云存储，
 *       在 BOTbuddy 环境下 getTempFileURL 必然失败，happyMyGarden 会把
 *       cloud:// 置空 → 前端退化为 emoji 占位，看不到写实花卉生长图。
 *
 * 用法：
 *   node scripts/fix-garden-crop-images.js            # DRY-RUN，只打印计划
 *   node scripts/fix-garden-crop-images.js --apply    # 实际写入数据库
 *
 * 安全策略：
 *   - 只改写 fileID 前缀，路径部分保持不变
 *   - 目标路径必须在云存储中真实存在才改写，否则保留空串（前端回退 emoji）
 *   - 数组长度固定 5（索引即生长阶段），不增不删
 */
const { execFile } = require('child_process');
const path = require('path');

const TCB_BIN = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const APPLY = process.argv.includes('--apply');
const STAGE_COUNT = 5;

function runTcb(args) {
  return new Promise(resolve => {
    execFile('sh', [TCB_BIN, ...args], { maxBuffer: 128 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code || 1) : 0, out: (stdout || '') + (stderr || '') });
    });
  });
}

/** 取第一个平衡括号块（忽略字符串内的括号） */
function balanced(s, open, close) {
  const start = s.indexOf(open);
  if (start < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return s.slice(start, i + 1);
      }
    }
  }
  return '';
}

/** 执行 MgoCommand，返回文档数组（真实结构：{data:{results:[[doc...]]}}） */
async function nosql(table, inner) {
  const outer = [{ TableName: table, CommandType: 'COMMAND', Command: JSON.stringify(inner) }];
  const { out } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
  const slice = balanced(out, '{', '}');
  if (!slice) return [];
  let obj;
  try { obj = JSON.parse(slice); } catch (e) { return []; }
  const results = obj && obj.data && obj.data.results;
  if (Array.isArray(results)) {
    const flat = [];
    results.forEach(r => {
      if (Array.isArray(r)) flat.push(...r);
      else if (r && typeof r === 'object') flat.push(r);
    });
    return flat;
  }
  return [];
}

/** 解析目标环境 fileID 前缀：cloud://<envId>.<bucketHash>/ */
async function deriveTargetPrefix() {
  // 用任一已存在文件反查临时 URL，其 host 即存储桶标识
  const probeKey = 'flowers/anemone/stage_0.jpg';
  const { out } = await runTcb(['storage', 'url', probeKey]);
  const m = out.match(/https:\/\/([a-z0-9-]+)\.tcb\.qcloud\.la/i);
  if (!m) throw new Error('无法解析目标环境存储桶标识（storage url 未返回预期 host）');
  const host = m[1];               // 636c-<envId>-<appid>
  const envId = host.split('-').slice(1, -1).join('-');
  return { prefix: `cloud://${envId}.${host}/`, host, envId };
}

/** 列出云存储 flowers/ 下全部阶段图 key */
async function listFlowerKeys() {
  const { out } = await runTcb(['storage', 'list', 'flowers']);
  const keys = new Set();
  const re = /flowers\/[a-z0-9_]+\/stage_[0-9]+\.jpg/g;
  let mm;
  while ((mm = re.exec(out)) !== null) keys.add(mm[0]);
  return keys;
}

/** 从 fileID 提取相对路径 */
function fileIdToPath(fileId) {
  if (typeof fileId !== 'string' || !fileId) return '';
  const m = fileId.match(/^cloud:\/\/[^/]+\/(.+)$/);
  return m ? m[1] : '';
}

(async () => {
  console.log('==============================================');
  console.log(APPLY ? ' 模式：APPLY（会写入数据库）' : ' 模式：DRY-RUN（只读，不写入）');
  console.log('==============================================\n');

  const { prefix, envId } = await deriveTargetPrefix();
  console.log('目标环境:', envId);
  console.log('目标前缀:', prefix, '\n');

  const keys = await listFlowerKeys();
  console.log('云存储 flowers/ 阶段图数量:', keys.size, '\n');

  const crops = await nosql('crops', { find: 'crops', filter: {}, limit: 100 });
  console.log('crops 文档数:', crops.length, '\n');

  if (!crops.length) {
    console.error('未读取到 crops 文档，终止。');
    process.exit(1);
  }

  const plan = [];
  const missingByCrop = [];
  const alreadyOk = [];

  for (const c of crops) {
    const imgs = Array.isArray(c.stageImages) ? c.stageImages : [];
    const next = new Array(STAGE_COUNT).fill('');
    const missing = [];
    let changed = 0;

    for (let i = 0; i < STAGE_COUNT; i++) {
      const raw = imgs[i] || '';
      if (!raw) { missing.push(i); continue; }
      const p = fileIdToPath(raw);
      if (p && keys.has(p)) {
        next[i] = prefix + p;
        if (next[i] !== raw) changed++;
      } else if (raw.startsWith('http') && !raw.startsWith('cloud://')) {
        // 已是 HTTPS 外链，原样保留
        next[i] = raw;
      } else {
        missing.push(i);
      }
    }

    const sameAsBefore = JSON.stringify(next) === JSON.stringify(imgs);
    if (sameAsBefore) alreadyOk.push(c._id);
    else plan.push({ id: c._id, name: c.name, next, changed });

    if (missing.length) {
      missingByCrop.push({ id: c._id, name: c.name, missing });
    }
  }

  console.log('=== 待改写文档 (' + plan.length + ') ===');
  plan.forEach(p => console.log(`  ${String(p.id).padEnd(16)} ${String(p.name || '').padEnd(8)} 改写 ${p.changed} 张`));
  if (alreadyOk.length) {
    console.log('\n=== 已指向目标环境、无需改动 (' + alreadyOk.length + ') ===');
    console.log('  ' + alreadyOk.join(', '));
  }

  if (missingByCrop.length) {
    console.log('\n=== 缺图（对应阶段将回退 emoji 占位）===');
    missingByCrop.forEach(m => {
      console.log(`  ${String(m.id).padEnd(16)} ${String(m.name || '').padEnd(8)} 缺阶段: ${m.missing.join(',')}`);
    });
  }

  if (!APPLY) {
    console.log('\n[DRY-RUN] 未写入任何数据。确认无误后执行：');
    console.log('  node scripts/fix-garden-crop-images.js --apply');
    return;
  }

  console.log('\n=== 开始写入 ===');
  let ok = 0, fail = 0;
  for (const p of plan) {
    const outer = [{
      TableName: 'crops',
      CommandType: 'COMMAND',
      Command: JSON.stringify({
        update: 'crops',
        updates: [{ q: { _id: p.id }, u: { $set: { stageImages: p.next } } }]
      })
    }];
    const { out } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
    const slice = balanced(out, '{', '}');
    let parsed = null;
    try { parsed = slice ? JSON.parse(slice) : null; } catch (e) { parsed = null; }
    const errMsg = parsed && parsed.error && (parsed.error.message || parsed.error.errMsg);
    if (errMsg) {
      fail++;
      console.log(`  ✗ ${p.id} 失败: ${errMsg}`);
    } else {
      ok++;
      console.log(`  ✓ ${p.id} 已改写 ${p.changed} 张`);
    }
  }
  console.log(`\n写入完成：成功 ${ok} / 失败 ${fail}`);

  // 回读校验
  console.log('\n=== 回读校验 ===');
  const after = await nosql('crops', { find: 'crops', filter: {}, limit: 100 });
  let good = 0, bad = 0;
  after.forEach(c => {
    const imgs = c.stageImages || [];
    const allTarget = imgs.every(x => !x || (typeof x === 'string' && x.startsWith(prefix)));
    if (allTarget) good++; else { bad++; console.log(`  ✗ ${c._id} 仍有非目标前缀`); }
  });
  console.log(`  目标前缀文档 ${good} / 异常 ${bad}`);
  if (bad === 0) console.log('  ✅ 全部 stageImages 已指向目标环境');
})();
