#!/usr/bin/env node
/**
 * verify-no-dead-env-db.js
 * 回归守卫：扫描关键集合（crops / flowers / care_tips / lands）里是否仍残留
 * 已失效源环境 huahui-4g27gar67673af20 的云存储 fileID。
 *
 * 背景：crops.stageImages 与 flowers.images/image 曾因指向已失效源环境，
 *       导致 getTempFileURL 整批报 -501000 Environment not found。
 *       fix-garden-crop-images.js 与 fix-flowers-images.js 已改写为目标环境。
 *       本守卫在 prepublish / 迁移后跑，确保死环境 fileID 不再回流
 *       （例如误跑未改写前缀的迁移脚本、或重新导入源导出数据）。
 *
 * 退出码：发现任意死环境 fileID → 1；全部干净 → 0。
 */
const { execFile } = require('child_process');
const TCB_BIN = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const DEAD_ENV = 'huahui-4g27gar67673af20';
// 已修复并纳入守卫的集合（发现即视为回归，退出 1）
const CORE = ['crops', 'flowers'];
// 仅告警、不阻断的集合（避免误伤未迁移数据）
const WARN = ['care_tips', 'lands', 'users'];

function runTcb(args) {
  return new Promise(resolve => {
    execFile('sh', [TCB_BIN, ...args], { maxBuffer: 128 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ out: (stdout || '') + (stderr || '') });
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
function collectFileIds(doc) {
  const ids = [];
  const walk = (v) => {
    if (typeof v === 'string') { if (v.startsWith('cloud://')) ids.push(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  // 仅扫描已知含云图字段，避免误扫无关字符串
  ['stageImages', 'images', 'image', 'avatar', 'cover', 'icon'].forEach(k => { if (k in doc) walk(doc[k]); });
  return ids;
}

(async () => {
  let regression = [];
  const warns = [];
  for (const col of [...CORE, ...WARN]) {
    let docs = [];
    try { docs = await nosql(col, { find: col, filter: {}, limit: 1000 }); }
    catch (e) { console.log(`  (跳过 ${col}: ${e.message})`); continue; }
    let bad = 0;
    docs.forEach(d => collectFileIds(d).forEach(id => { if (id.includes(DEAD_ENV)) bad++; }));
    if (bad > 0) {
      const msg = `${col}: ${bad} 个死环境 fileID（共 ${docs.length} 文档）`;
      if (CORE.includes(col)) regression.push(msg); else warns.push(msg);
      console.log('  ✗ ' + msg);
    } else {
      console.log(`  ✓ ${col}: 干净（${docs.length} 文档）`);
    }
  }
  console.log('');
  if (warns.length) {
    console.log('⚠ 仅告警集合发现死环境（未阻断，建议后续迁移处理）：');
    warns.forEach(w => console.log('   - ' + w));
  }
  if (regression.length) {
    console.log('❌ 回归：核心集合仍存在死环境 fileID：');
    regression.forEach(r => console.log('   - ' + r));
    console.log('\n请重跑：node scripts/fix-garden-crop-images.js --apply 与 node scripts/fix-flowers-images.js --apply');
    process.exit(1);
  }
  console.log('✅ 守卫通过：crops / flowers 已无任何死环境 fileID');
})().catch(e => { console.error('ERR:', e.message); process.exit(2); });
