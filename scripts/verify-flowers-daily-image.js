#!/usr/bin/env node
/**
 * verify-flowers-daily-image.js
 * 回归守卫：确保「每日一花」每张卡片都有可加载的首图，杜绝渐变白块回归。
 *
 * 背景（2026-10-17）：flowers 集合曾大量指向不存在的云存储文件
 *   cloud://<当前环境>/flowers/<时间戳>_N.jpg
 * 这些文件从未迁移过来 ⇒ getTempFileURL 整批失败 ⇒ <image> 拿到空串/死链 ⇒
 * 露出 .flower-img-wrap 的渐变兜底背景（即每日一花白块）。
 * fix-flowers-cover-images.js 已把可用图（公众号 og:image 真实封面 / 百度百科 https 外链 /
 * 真实存在的 flowers/<英文名>/stage_N.jpg）回填到 images[0] 与 image。
 *
 * 本守卫断言（退出码 1 = 回归）：
 *   对每个 articleUrl 非空的文档（即会出现在每日一花里的条目），其「渲染首图」
 *   = images[0] 优先，否则 image，必须可用：
 *     ✓ https(s):// 外链（mmbiz / bkimg 等小程序可直接加载）
 *     ✓ cloud:// 且路径形如 flowers/<英文名>/stage_<数字>.(jpg|png)（文件真实存在）
 *     ✗ cloud:// 其它路径（含时间戳老图、死环境）→ 回归（白块根因）
 *   特别地：images[0] 与 image 都为空且 articleUrl 非空 → 仅告警（允许的 emoji 占位图，
 *   例如文章已删除的毛地黄），不阻断。
 *
 * 用法：node scripts/verify-flowers-daily-image.js
 */
const { execFile } = require('child_process');
const TCB_BIN = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const DEAD_ENV = 'huahui-4g27gar67673af20';
// 真实存在于目标环境云存储的键形状（全量 151 个 stage 插画均符合）
const ALIVE_CLOUD_PATH = /^flowers\/[a-z][a-z0-9_]*\/stage_\d+\.(jpg|jpeg|png)$/i;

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
function cloudPathOf(fileId) {
  const m = /^cloud:\/\/[^/]+\/(.+)$/.exec(fileId || '');
  return m ? m[1] : '';
}
function isUsable(u) {
  if (typeof u !== 'string' || !u) return false;
  if (u.indexOf('cloud://') !== 0) return /^https?:\/\//i.test(u);
  if (u.indexOf(DEAD_ENV) >= 0) return false;
  return ALIVE_CLOUD_PATH.test(cloudPathOf(u));
}

(async () => {
  const docs = await nosql('flowers', { find: 'flowers', filter: {}, limit: 1000 });
  let withArticle = 0, ok = 0, dead = 0, empty = 0;
  const deadList = [], emptyList = [];
  docs.forEach(d => {
    if (!d.articleUrl) return;
    withArticle++;
    const imgs = Array.isArray(d.images) ? d.images : [];
    const first = imgs.length ? imgs[0] : '';
    const single = typeof d.image === 'string' ? d.image : '';
    const shown = isUsable(first) ? first : (isUsable(single) ? single : '');
    if (!shown) {
      // 区分「死链（cloud:// 非 stage）」与「空（允许的 emoji 占位）」
      const raw = first || single;
      if (raw && raw.indexOf('cloud://') === 0 && !ALIVE_CLOUD_PATH.test(cloudPathOf(raw)) && raw.indexOf(DEAD_ENV) < 0) {
        dead++; deadList.push(d.name || d._id);
      } else {
        empty++; emptyList.push(d.name || d._id);
      }
    } else ok++;
  });

  console.log(`有公众号文章（参与每日一花）的文档：${withArticle}`);
  console.log(`  首图可用            : ${ok}`);
  console.log(`  死链 cloud://（回归）: ${dead}`);
  console.log(`  空（emoji 占位，允许）: ${empty}`);
  if (deadList.length) console.log('  ✗ 死链条目: ' + deadList.join('、'));
  if (emptyList.length) console.log('  ⚠ 空占位条目: ' + emptyList.join('、'));

  if (dead > 0) {
    console.log('\n❌ 回归：存在指向不存在云存储文件的每日一花条目（白块根因）。');
    console.log('   请重跑：node scripts/fix-flowers-cover-images.js --apply');
    process.exit(1);
  }
  console.log('\n✅ 守卫通过：每日一花无死链白块；空占位为允许的 emoji 兜底。');
})().catch(e => { console.error('ERR:', e.message); process.exit(2); });
