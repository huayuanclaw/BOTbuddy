#!/usr/bin/env node
/**
 * fix-flowers-images.js
 * 修复 flowers 集合 images / image 字段的云存储 fileID 前缀：
 *   源环境 huahui-4g27gar67673af20 → 目标环境（当前 tcb 登录环境）
 *
 * 背景：flowers（每日一花/花卉目录）数据迁入 BOTbuddy 后，images/image 仍指向
 *       源环境云存储。processFlowerImages 调 getTempFileURL 时，因 fileID 里的环境段
 *       在当前账号不存在，整批请求抛出 -501000 Environment not found，导致首页每日一花
 *       图片无法加载并刷错误日志。
 *
 * 与 crops 修复的差异：flowers 的图片（flowers/<时间戳>_0.jpg）目前大多尚未迁移到目标
 *       存储，所以改写前缀后暂时仍按「文件不存在」逐张降级为占位图；但环境错误消失，
 *       待 images/flowers 迁移补传后会自动显示，无需二次改库。
 *
 * 用法：
 *   node scripts/fix-flowers-images.js            # DRY-RUN，只打印计划
 *   node scripts/fix-flowers-images.js --apply    # 实际写入数据库
 *
 * 安全策略：
 *   - 仅改写含死环境 huahui-4g27gar67673af20 的 fileID 前缀，路径部分原样保留
 *   - 已是目标环境 / HTTPS 外链的字段不动
 *   - images 为数组、image 为单字符串，分别处理
 */
const { execFile } = require('child_process');
const TCB_BIN = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const APPLY = process.argv.includes('--apply');
const DEAD_ENV = 'huahui-4g27gar67673af20';

function runTcb(args) {
  return new Promise(resolve => {
    execFile('sh', [TCB_BIN, ...args], { maxBuffer: 128 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code || 1) : 0, out: (stdout || '') + (stderr || '') });
    });
  });
}
function balanced(s, open, close) {
  const start = s.indexOf(open);
  if (start < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
    else { if (c === '"') inStr = true; else if (c === open) depth++; else if (c === close) { depth--; if (depth === 0) return s.slice(start, i + 1); } }
  }
  return '';
}
async function nosql(table, inner) {
  const outer = [{ TableName: table, CommandType: 'COMMAND', Command: JSON.stringify(inner) }];
  const { out } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
  const slice = balanced(out, '{', '}');
  if (!slice) return [];
  let obj; try { obj = JSON.parse(slice); } catch (e) { return []; }
  const results = obj && obj.data && obj.data.results;
  if (Array.isArray(results)) {
    const flat = [];
    results.forEach(r => { if (Array.isArray(r)) flat.push(...r); else if (r && typeof r === 'object') flat.push(r); });
    return flat;
  }
  return [];
}
async function deriveTargetPrefix() {
  const probeKey = 'flowers/anemone/stage_0.jpg';
  const { out } = await runTcb(['storage', 'url', probeKey]);
  const m = out.match(/https:\/\/([a-z0-9-]+)\.tcb\.qcloud\.la/i);
  if (!m) throw new Error('无法解析目标环境存储桶标识（storage url 未返回预期 host）');
  const host = m[1];
  const envId = host.split('-').slice(1, -1).join('-');
  return { prefix: `cloud://${envId}.${host}/`, host, envId };
}
function pathOf(fileId) {
  if (typeof fileId !== 'string' || !fileId) return '';
  const m = fileId.match(/^cloud:\/\/[^/]+\/(.+)$/);
  return m ? m[1] : '';
}
function rewriteId(fileId, prefix) {
  if (typeof fileId !== 'string' || !fileId) return fileId;
  if (!fileId.startsWith('cloud://')) return fileId;            // 非云文件，原样（如 https）
  if (fileId.startsWith(prefix)) return fileId;                 // 已是目标环境
  if (fileId.includes(DEAD_ENV)) {
    const p = pathOf(fileId);
    return p ? prefix + p : fileId;
  }
  return fileId;                                               // 其它环境（非死环境）不动
}

(async () => {
  console.log('==============================================');
  console.log(APPLY ? ' 模式：APPLY（会写入数据库）' : ' 模式：DRY-RUN（只读，不写入）');
  console.log('==============================================\n');

  const { prefix, envId } = await deriveTargetPrefix();
  console.log('目标环境:', envId);
  console.log('目标前缀:', prefix, '\n');

  const docs = await nosql('flowers', { find: 'flowers', filter: {}, limit: 1000 });
  console.log('flowers 文档数:', docs.length, '\n');
  if (!docs.length) { console.error('未读取到 flowers 文档，终止。'); process.exit(1); }

  const plan = [];
  const alreadyOk = [];
  docs.forEach(d => {
    let changed = false;
    let newImages = d.images;
    let newImage = d.image;
    if (Array.isArray(d.images)) {
      const arr = d.images.map(x => { const r = rewriteId(x, prefix); if (r !== x) changed = true; return r; });
      newImages = arr;
    }
    if (typeof d.image === 'string') {
      const r = rewriteId(d.image, prefix);
      if (r !== d.image) { changed = true; newImage = r; }
    }
    if (!changed) { alreadyOk.push(d._id); return; }
    plan.push({ id: d._id, name: d.name, newImages, newImage });
  });

  console.log('=== 待改写文档 (' + plan.length + ') ===');
  plan.forEach(p => console.log(`  ${String(p.id).padEnd(20)} ${String(p.name || '').padEnd(8)}`));
  if (alreadyOk.length) {
    console.log('\n=== 已指向目标环境、无需改动 (' + alreadyOk.length + ') ===');
    console.log('  ' + alreadyOk.join(', '));
  }

  if (!APPLY) {
    console.log('\n[DRY-RUN] 未写入任何数据。确认无误后执行：');
    console.log('  node scripts/fix-flowers-images.js --apply');
    return;
  }

  console.log('\n=== 开始写入 ===');
  let ok = 0, fail = 0;
  for (const p of plan) {
    const u = {};
    u.images = p.newImages;
    u.image = p.newImage;
    const outer = [{
      TableName: 'flowers',
      CommandType: 'COMMAND',
      Command: JSON.stringify({
        update: 'flowers',
        updates: [{ q: { _id: p.id }, u: { $set: u } }]
      })
    }];
    const { out } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
    const slice = balanced(out, '{', '}');
    let parsed = null; try { parsed = slice ? JSON.parse(slice) : null; } catch (e) { parsed = null; }
    const errMsg = parsed && parsed.error && (parsed.error.message || parsed.error.errMsg);
    if (errMsg) { fail++; console.log(`  ✗ ${p.id} 失败: ${errMsg}`); }
    else { ok++; console.log(`  ✓ ${p.id} 已改写`); }
  }
  console.log(`\n写入完成：成功 ${ok} / 失败 ${fail}`);

  console.log('\n=== 回读校验 ===');
  const after = await nosql('flowers', { find: 'flowers', filter: {}, limit: 1000 });
  let good = 0, bad = 0;
  after.forEach(d => {
    const all = [];
    if (Array.isArray(d.images)) all.push(...d.images);
    if (typeof d.image === 'string') all.push(d.image);
    const allTarget = all.every(x => !x || (typeof x === 'string' && (x.startsWith(prefix) || !x.startsWith('cloud://')) && !x.includes(DEAD_ENV)));
    if (allTarget) good++; else { bad++; console.log(`  ✗ ${d._id} 仍有死环境前缀`); }
  });
  console.log(`  无死环境前缀文档 ${good} / 异常 ${bad}`);
  if (bad === 0) console.log('  ✅ 全部 flowers images/image 已指向目标环境');
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
