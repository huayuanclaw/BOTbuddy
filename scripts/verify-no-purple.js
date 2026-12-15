// 守卫：全站零紫色（颜色值层 + 标识符层）
// 扫描 miniprogram 下所有 .wxss/.wxml，断言：
//   1) 不存在任何紫色颜色值（HSL hue∈[250,330] 且 sat≥0.15）
//   2) 不含 purple / violet / vio 标识符（类名、变量名、JS 语义色键）
// 用法：node scripts/verify-no-purple.js

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', 'miniprogram');
const TARGET_EXT = new Set(['.wxss', '.wxml']);
const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git']);

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(p, out);
    } else if (TARGET_EXT.has(p.slice(p.lastIndexOf('.')))) {
      out.push(p);
    }
  }
}

function hexToRgb(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  const d = max - min;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) * 60; break;
      case g: h = ((b - r) / d + 2) * 60; break;
      default: h = ((r - g) / d + 4) * 60; break;
    }
  }
  return { h, s, l };
}

// 紫色判定：色相 250°–330°（紫红→紫→蓝紫），且饱和度足够（排除近灰）
function isPurple(r, g, b) {
  const { h, s } = rgbToHsl(r, g, b);
  return h >= 250 && h <= 330 && s >= 0.15;
}

const COLOR_RE = /#[0-9a-fA-F]{3}(?![0-9a-fA-F])|#[0-9a-fA-F]{6}(?![0-9a-fA-F])|rgba?\(\s*\d+(\.\d+)?\s*,\s*\d+(\.\d+)?\s*,\s*\d+(\.\d+)?\s*(?:,\s*[\d.]+\s*)?\)/g;
const WORD_RE = /(purple|violet|mi-c-vio|c-violet)/i;

const files = [];
walk(ROOT, files);

const violations = [];
for (const f of files) {
  const raw = readFileSync(f, 'utf8');
  const rel = f.replace(ROOT + '\\', '').replace(ROOT + '/', '');
  const lines = raw.split('\n');
  lines.forEach((ln, i) => {
    // 1) 颜色值层
    let m;
    COLOR_RE.lastIndex = 0;
    while ((m = COLOR_RE.exec(ln)) !== null) {
      const tok = m[0];
      let rgb = null;
      if (tok.startsWith('#')) rgb = hexToRgb(tok);
      else {
        const nums = tok.replace(/[a-z()]/gi, '').split(',').map(Number);
        if (nums.length >= 3) rgb = [nums[0], nums[1], nums[2]];
      }
      if (rgb && isPurple(rgb[0], rgb[1], rgb[2])) {
        violations.push(`🟣 颜色 ${rel}:${i + 1}  ${tok}  -> ${ln.trim().slice(0, 110)}`);
      }
    }
    // 2) 标识符层
    if (WORD_RE.test(ln)) {
      violations.push(`🔤 标识符 ${rel}:${i + 1}  -> ${ln.trim().slice(0, 110)}`);
    }
  });
}

if (violations.length) {
  console.log(`\n❌ 发现 ${violations.length} 处紫色残留（全站零紫色守卫失败）：\n`);
  console.log(violations.join('\n'));
  process.exit(1);
} else {
  console.log(`✅ 全站零紫色：扫描 ${files.length} 个文件，颜色值与标识符层均无紫色残留。`);
  process.exit(0);
}
