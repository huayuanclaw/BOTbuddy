/**
 * 审计：scroll-view 叠加横向 padding
 * 并回溯祖先栈，判断「是否会被某个父级的 overflow:hidden 裁掉」——
 * 有裁切 → 症状只是右侧内边距被吃掉（隐蔽）；无裁切 → 与 channel 弹窗同样的可见溢出。
 *
 * v2 增强：识别「组合类把 padding 压 0」这种合法修复写法
 *          （如 .modal-body.modal-body-scroll { padding: 0 } + 内层包裹 view），
 *          否则已修复的站点会被永久误报。
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'miniprogram');
const APP = path.join(ROOT, 'app.wxss');

function walk(dir, ext, acc) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, ext, acc);
    else if (f.name.endsWith(ext)) acc.push(p);
  }
  return acc;
}

function parseCss(file, map, combos) {
  const s = fs.readFileSync(file, 'utf8').replace(/\r/g, '');
  for (const m of s.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim(), body = m[2];
    const pad = body.match(/padding\s*:\s*([^;]+)/);
    const clip = /overflow\s*:\s*hidden/.test(body);
    for (let tok of sel.split(',')) {
      tok = tok.trim();
      // 组合选择器 .a.b：同一元素上两个类同时生效 → 单独记录，用于判定 padding 是否被覆盖
      const combo = tok.match(/^\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
      if (combo) {
        if (pad) combos.push({ classes: [combo[1], combo[2]], pad: pad[1].trim(), file: path.basename(file) });
        continue;
      }
      const single = tok.replace(/^\./, '');
      if (!/^[A-Za-z0-9_-]+$/.test(single)) continue;
      map[single] = map[single] || { pad: [], clip: false };
      if (pad) map[single].pad.push(pad[1].trim() + '  @' + path.basename(file));
      if (clip) map[single].clip = true;
    }
  }
}

const appCss = {}, appCombos = [];
parseCss(APP, appCss, appCombos);

const hasH = (v) => {
  const t = v.split(/\s+/).filter(Boolean);
  if (!t.length) return false;
  const nz = (x) => !/^0(rpx|px|%)?$/.test(x);
  if (t.length === 1) return nz(t[0]);
  if (t.length === 2) return nz(t[1]);
  if (t.length === 3) return nz(t[1]);
  return nz(t[1]) || nz(t[3]);
};

/** 求某元素类列表上「真正生效」的横向 padding 命中 */
function padHits(cls, cssOf, combos) {
  const hits = [];
  for (const c of cls) {
    // 该类的 padding 是否被某个组合规则（同类列表内）压 0
    const covered = combos.some((cb) =>
      cb.classes.includes(c) && cb.classes.every((x) => cls.includes(x)) && !hasH(cb.pad));
    if (covered) continue;
    for (const v of ((cssOf(c) || {}).pad || [])) {
      if (hasH(v.split('  @')[0])) hits.push('.' + c + ' → ' + v);
    }
  }
  return hits;
}

// 小程序空元素（不写闭合标签，也不写自闭合斜杠）→ 不入栈，否则祖先栈会持续累积。
// 注意：wxs / slot 是「有闭合标签」的，放进来反而会让 </wxs> 弹错元素，必须排除。
const VOID = new Set(['image', 'input', 'icon', 'progress', 'checkbox', 'radio', 'switch', 'slider', 'import', 'include', 'camera', 'live-player', 'live-pusher']);
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:@][a-zA-Z0-9_:.-]*(?:="[^"]*")?)*)\s*(\/?)>/g;
const out = [];
for (const f of walk(ROOT, '.wxml', [])) {
  const dir = path.dirname(f);
  const pageCss = {}, pageCombos = [];
  for (const c of fs.readdirSync(dir).filter(x => x.endsWith('.wxss'))) parseCss(path.join(dir, c), pageCss, pageCombos);
  const cssOf = (c) => pageCss[c] || appCss[c];
  const combos = pageCombos.concat(appCombos);
  const rel = path.relative(path.join(__dirname, '..'), f).split(path.sep).join('/');
  // 注释里可能写着 <view>，会污染祖先栈；用等长空白替换（保留换行与偏移）以免行号漂移
  const s = fs.readFileSync(f, 'utf8').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, (t) => t.replace(/[^\n]/g, ' '));
  const stack = [];
  let m;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(s)) !== null) {
    const closing = m[1] === '/', tag = m[2], attrs = m[3], selfClose = m[4] === '/';
    if (closing) { stack.pop(); continue; }
    const cm = attrs.match(/class="([^"]+)"/);
    const cls = (cm && cm[1] || '').split(/\s+/).filter(Boolean);
    if (tag === 'scroll-view') {
      const line = s.slice(0, m.index).split('\n').length;
      const inline = attrs.match(/style="[^"]*padding\s*:\s*([^;"]+)/);
      const hits = padHits(cls, cssOf, combos);
      if (inline && hasH(inline[1].trim())) hits.push('(inline) → padding: ' + inline[1].trim());
      if (hits.length) {
        // 祖先是否有裁切
        const clipper = stack.filter(c => (cssOf(c) || {}).clip);
        out.push({ rel, line, hits, clipper: clipper.length ? '.' + clipper.join(' .') : null });
      }
    }
    if (!selfClose && !VOID.has(tag)) stack.push(...(cls.length ? cls : ['<' + tag + '>']));
  }
}

console.log('=== scroll-view 横向 padding：可见性分级 ===');
const visible = out.filter(o => !o.clipper), hidden = out.filter(o => o.clipper);
console.log('\n【A. 无祖先裁切 → 会像 channel 弹窗一样可见溢出】 ' + visible.length + ' 处');
for (const o of visible) console.log('  ' + o.rel.padEnd(50) + ' :' + String(o.line).padEnd(5) + ' ' + o.hits.join(' | '));
if (!visible.length) console.log('  ✅ 已归零');
console.log('\n【B. 有祖先 overflow:hidden → 内容不跑出，但右侧内边距被吃掉】 ' + hidden.length + ' 处');
for (const o of hidden) console.log('  ' + o.rel.padEnd(50) + ' :' + String(o.line).padEnd(5) + ' ' + o.hits.join(' | ') + '   [祖先存在 overflow:hidden 裁切]');
console.log('\n合计 ' + out.length + ' 处');
