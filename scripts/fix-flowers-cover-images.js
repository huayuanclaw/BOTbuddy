#!/usr/bin/env node
/**
 * fix-flowers-cover-images.js
 * 修复「每日一花」白块：flowers 集合里指向**不存在的云存储文件**的图片，改用文章真实封面图。
 *
 * ── 这次的真实根因（不是字段名、不是前端渲染）────────────────────────────
 * flowers 集合（73 条）的 image / images 大多指向
 *     cloud://<当前环境>/flowers/1778218966951_0.jpg     ← 时间戳命名的老图
 * 但目标环境云存储 flowers/ 目录下**只有 151 个**文件，全部是
 *     flowers/<英文名>/stage_0..4.jpg                    ← 花园生长阶段水彩插画
 * 也就是说：getTempFileURL 对这批 fileID 逐个返回「文件不存在」⇒ tempFileURL 为空
 * ⇒ <image> 拿到的是 cloud:// 或空串 ⇒ 加载失败 ⇒ 露出 .flower-img-wrap 的
 *   linear-gradient(粉→绿) 兜底背景（就是主人截图里那两个渐变方块）。
 *
 * 为什么之前 fix-flowers-images.js 没解决：那个脚本只把**死环境前缀**改成当前环境，
 * 路径原样保留；文件本身从未迁移过来 ⇒ 前缀对了、文件还是没有（脚本注释里已写明）。
 *
 * ── 本脚本做什么 ────────────────────────────────────────────────────
 * 对每个文档：
 *   ① 判断现有图片「可用」吗：https 外链（bkimg / mmbiz 等）＝可用；
 *      cloud:// 且路径形如 flowers/<英文名>/stage_N.(jpg|png) ＝可用（文件确实存在）；
 *      其余 cloud://（含时间戳路径、死环境前缀）＝不可用。
 *   ② 不可用 + 有 articleUrl（＝会出现在「每日一花」里）⇒ 抓该公众号文章的 og:image
 *      真实封面（mmbiz.qpic.cn，永久有效且小程序 <image> 可直接加载）。
 *   ③ 不可用 + 无 articleUrl ⇒ 置空数组，让页面走 emoji 占位图（不再露渐变白块）。
 *   ④ 可用但 image 字段仍是死链 ⇒ 用可用的那张回填 image（wxml 的第二回退分支）。
 *
 * 用法：
 *   node scripts/fix-flowers-cover-images.js            # DRY-RUN，只打印计划与抽样结果
 *   node scripts/fix-flowers-cover-images.js --apply    # 写库 + 回读校验
 *   node scripts/fix-flowers-cover-images.js --apply --only=鸡冠花,风铃草   # 只处理指定花名
 */
const { execFile } = require('child_process');

const TCB_BIN = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb';
const APPLY = process.argv.includes('--apply');
const ONLY_ARG = (process.argv.find(a => a.startsWith('--only=')) || '').slice('--only='.length);
const ONLY = ONLY_ARG ? ONLY_ARG.split(',').map(s => s.trim()).filter(Boolean) : null;
const DEAD_ENV = 'huahui-4g27gar67673af20';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.20';
const CONCURRENCY = 4;

function runTcb(args) {
  return new Promise(resolve => {
    execFile('sh', [TCB_BIN, ...args], { maxBuffer: 128 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code || 1) : 0, out: (stdout || '') + (stderr || '') });
    });
  });
}
function runSh(cmd, timeout) {
  return new Promise(resolve => {
    execFile('sh', ['-c', cmd], { maxBuffer: 8 * 1024 * 1024, timeout: timeout || 30000 },
      (err, stdout, stderr) => resolve({ code: err ? (err.code || 1) : 0, out: (stdout || '') + (stderr || '') }));
  });
}
function balanced(s, open, close) {
  const start = s.indexOf(open);
  if (start < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
    else {
      if (c === '"') inStr = true;
      else if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return s.slice(start, i + 1); }
    }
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
async function updateDoc(id, set) {
  const outer = [{
    TableName: 'flowers',
    CommandType: 'COMMAND',
    Command: JSON.stringify({ update: 'flowers', updates: [{ q: { _id: id }, u: { $set: set } }] })
  }];
  const { out } = await runTcb(['db', 'nosql', 'execute', '--command', JSON.stringify(outer), '--json']);
  const slice = balanced(out, '{', '}');
  let parsed = null; try { parsed = slice ? JSON.parse(slice) : null; } catch (e) { parsed = null; }
  const errMsg = parsed && parsed.error && (parsed.error.message || parsed.error.errMsg);
  return errMsg ? { ok: false, err: errMsg } : { ok: true };
}

/* 云存储里真实存在的键形如 flowers/<英文名>/stage_N.(jpg|png) —— 全量 151 个文件均符合此形状 */
const ALIVE_CLOUD_PATH = /^flowers\/[a-z][a-z0-9_]*\/stage_\d+\.(jpg|jpeg|png)$/i;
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

/* 抓公众号文章封面：先抓整页 HTML，再按多个候选模式提取图片地址，逐个探活 200 后才采用 */
async function fetchOgImage(articleUrl) {
  if (!/^https?:\/\/[^\s'"]+$/.test(articleUrl || '')) return { url: '', err: 'articleUrl 非法' };
  const { out } = await runSh(`curl -sSL --max-time 25 -A '${UA}' '${articleUrl}'`, 30000);
  const body = out || '';
  const patterns = [
    /og:image"\s+content="([^"]+)"/i,
    /property="og:image"\s+content="([^"]+)"/i,
    /name="og:image"\s+content="([^"]+)"/i,
    /og:image'\s+content='([^']+)'/i,
    /<img[^>]+src="([^"]+\.(?:jpe?g|png))"/i,
  ];
  for (const re of patterns) {
    const m = re.exec(body);
    if (!m) continue;
    const url = m[1].replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(url)) continue;
    // 探活：确认真能 200 拿到图片，避免写进库还是个空块
    const head = await runSh(`curl -sS --max-time 20 -o /dev/null -w '%{http_code}' '${url}'`, 25000);
    const code = (head.out || '').trim();
    if (code === '200') return { url, err: '' };
  }
  return { url: '', err: '未取到 og:image（文章可能被风控/已删除）' };
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= list.length) return;
      out[idx] = await fn(list[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

(async () => {
  console.log('==========================================');
  console.log(APPLY ? ' 模式：APPLY（会写入数据库）' : ' 模式：DRY-RUN（只读）');
  if (ONLY) console.log(' 范围：仅 ' + ONLY.join('、'));
  console.log('==========================================\n');

  const docs = await nosql('flowers', { find: 'flowers', filter: {}, limit: 500 });
  console.log('flowers 文档数:', docs.length, '\n');
  if (!docs.length) { console.error('未读取到 flowers 文档，终止。'); process.exit(1); }

  const plan = [];
  const targets = [];
  let skipUsable = 0, reorderCount = 0, noArticleCount = 0, skipFiltered = 0;

  docs.forEach(d => {
    const name = d.name || '';
    if (ONLY && ONLY.indexOf(name) < 0) { skipFiltered++; return; }
    const imgs = Array.isArray(d.images) ? d.images.slice() : [];
    const single = typeof d.image === 'string' ? d.image : '';
    const usable = imgs.filter(isUsable);
    const articleUrl = typeof d.articleUrl === 'string' ? d.articleUrl.trim() : '';

    if (usable.length) {
      // 已有可用图：保证 images[0] 就是它（可用图排到最前、丢弃数组内死链），image 同步为可用图
      const best = usable[0];
      const newImages = [best, ...imgs.filter(u => u !== best && isUsable(u))];
      const changed = JSON.stringify(newImages) !== JSON.stringify(imgs) || !isUsable(single);
      if (changed) { plan.push({ id: d._id, name, set: { image: best, images: newImages } }); reorderCount++; }
      else skipUsable++;
      return;
    }
    if (!articleUrl) { noArticleCount++; targets.push({ id: d._id, name, articleUrl: '', mode: 'blank' }); return; }
    targets.push({ id: d._id, name, articleUrl, mode: 'fetch', oldImages: imgs, oldImage: single });
  });

  console.log('=== 统计 ===');
  console.log('  有可用图且无需改动（跳过）: ', skipUsable);
  console.log('  有可用图但需重排/回填     : ', reorderCount);
  console.log('  无可用图且有公众号文章    : ', targets.filter(t => t.mode === 'fetch').length);
  console.log('  无可用图且无文章（置空）  : ', noArticleCount);
  if (skipFiltered) console.log('  --only 过滤掉             : ', skipFiltered);

  const fetchList = targets.filter(t => t.mode === 'fetch');
  if (fetchList.length) {
    console.log('\n=== 抓取文章封面（' + fetchList.length + '，并发 ' + CONCURRENCY + '）===');
    await mapLimit(fetchList, CONCURRENCY, async (t) => {
      const r = await fetchOgImage(t.articleUrl);
      t.cover = r.url;
      t.err = r.err;
      console.log(`  ${r.url ? '✓' : '✗'} ${String(t.name).padEnd(8)} ${r.url ? r.url.slice(0, 72) + '…' : r.err}`);
    });
  }

  fetchList.forEach(t => { if (t.cover) plan.push({ id: t.id, name: t.name, set: { image: t.cover, images: [t.cover] } }); });
  // 抓封面失败：必须清空死链（否则 image 字段残留 cloud://，被 wxml 的 wx:elif 分支直接渲染成白块）
  fetchList.filter(t => !t.cover).forEach(t => plan.push({ id: t.id, name: t.name, set: { image: '', images: [] } }));
  targets.filter(t => t.mode === 'blank').forEach(t => plan.push({ id: t.id, name: t.name, set: { image: '', images: [] } }));

  console.log('\n=== 待写入（' + plan.length + '）===');
  plan.forEach(p => {
    const v = (p.set.images && p.set.images.length) ? p.set.images[0] : '(空 → 占位图)';
    console.log(`  ${String(p.name).padEnd(8)} ${v === '(空 → 占位图)' ? v : v.slice(0, 70) + '…'}`);
  });
  const failed = fetchList.filter(t => !t.cover);
  if (failed.length) {
    console.log('\n=== 抓封面失败（已清空死链，前端显示 emoji 占位图）(' + failed.length + ') ===');
    failed.forEach(t => console.log(`  ${String(t.name).padEnd(8)} ${t.err}`));
  }

  if (!APPLY) {
    console.log('\n[DRY-RUN] 未写入任何数据。确认无误后执行：');
    console.log('  node scripts/fix-flowers-cover-images.js --apply');
    return;
  }

  console.log('\n=== 写入 ===');
  let ok = 0, bad = 0;
  for (const p of plan) {
    const r = await updateDoc(p.id, p.set);
    if (r.ok) { ok++; } else { bad++; console.log(`  ✗ ${p.name}: ${r.err}`); }
  }
  console.log(`写入：成功 ${ok} / 失败 ${bad}`);

  console.log('\n=== 回读校验（确保首图 images[0] 或 image 可用）===');
  const after = await nosql('flowers', { find: 'flowers', filter: {}, limit: 500 });
  let usableCnt = 0, unusable = 0, withArticle = 0;
  after.forEach(d => {
    const imgs = Array.isArray(d.images) ? d.images : [];
    const first = imgs.length ? imgs[0] : '';
    const single = typeof d.image === 'string' ? d.image : '';
    const shown = isUsable(first) ? first : (isUsable(single) ? single : '');
    if (d.articleUrl) { withArticle++; if (shown) usableCnt++; else { unusable++; console.log(`  ✗ 仍无可用图（有文章）：${d.name}`); } }
  });
  console.log(`  有公众号文章的文档 ${withArticle} 条：首图可用 ${usableCnt} / 仍不可用 ${unusable}`);
  if (unusable === 0) console.log('  ✅ 「每日一花」全部条目都有可加载的图片');
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
