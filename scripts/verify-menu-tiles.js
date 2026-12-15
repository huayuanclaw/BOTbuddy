/**
 * 校验菜单页「动作磁贴」改造
 *   —— 卡片内动作按钮从彩色渐变 .op-btn 改为复用全局磁贴族 .tile-grid / .tab-cell
 *      （与 control / media / channel / c2c 页同款：深色玻璃磁贴 + 细描边 + 图标在上/文字在下）。
 *
 * 断言分组：
 *   A 磁贴族引用到位（tile-grid / tile-grid-2 / tab-cell / tab-ico / tab-txt，含「提取数>0」自证）
 *   B 旧彩色按钮类零残留（wxml 与 wxss 都不许再有 op-btn / op-blue..op-orange / btn-grid-4）
 *   C 每个 bindtap 都能在 menu.js 找到同名方法（白名单 navTo，防「死入口」）
 *   D 每个 .mi-* 图标 / .mi-c-* 色调都在 app.wxss 有定义（防图标 / 配色失效）
 *   E hover 反馈已定义（.tab-cell-press 全局存在，且每个磁贴都挂了 hover-class）
 *   F 10 个业务 handler 一个不少（功能零丢失）
 *
 * 用法：node scripts/verify-menu-tiles.js   → 退出码 0 即全绿
 * 注：本页只复用全局磁贴族、不重造 CSS，故无需「跨页口径」比对（单一实现）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const F = {
  wxml: path.join(ROOT, 'miniprogram/pages/menu/menu.wxml'),
  wxss: path.join(ROOT, 'miniprogram/pages/menu/menu.wxss'),
  js: path.join(ROOT, 'miniprogram/pages/menu/menu.js'),
  app: path.join(ROOT, 'miniprogram/app.wxss'),
};

function read(p) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);   // 去 BOM
  return s;
}
const wxml = read(F.wxml);
const wxss = read(F.wxss);
const js = read(F.js);
const app = read(F.app);

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  \u2705 ' + name); }
  else { fail++; failures.push(name); console.log('  \u274c ' + name + (extra ? '  ' + extra : '')); }
}
function countSub(hay, sub) { return hay.split(sub).length - 1; }
function methodRe(name) { return new RegExp('(^|[^A-Za-z0-9_])' + name + '\\s*[(:]', 'm'); }

console.log('════ A 磁贴族引用 ════');
const tiles = countSub(wxml, 'class="tab-cell"');   // 注意闭合引号：hover-class="tab-cell-press" 也含子串 class="tab-cell
const icoCount = countSub(wxml, 'class="tab-ico"');
const txtCount = countSub(wxml, 'class="tab-txt"');
check('A0 提取自证：menu.wxml 含 tab-cell 磁贴（>0）', tiles > 0, 'tab-cell=' + tiles);
check('A1 菜单 Tab 用 3 列网格 .tile-grid', /class="tile-grid menu-tiles"/.test(wxml));
check('A2 面板 Tab 用 2 列网格 .tile-grid-2', /class="tile-grid tile-grid-2 menu-tiles"/.test(wxml));
// 2026-10-20 P1-3「菜单对齐服务配置」：面板 Tab 磁贴 4→6（新增「平台配置预览」
// previewPanelPayload、「类型与规范」showTypeGuide）⇒ 总数 10→12。保持 2 列整数行
// （6 % 2 === 0），禁「4 列 5 钮」式半行孤钮。
check('A3 磁贴总数 = 12（6 菜单 + 6 面板）', tiles === 12, 'tab-cell=' + tiles);
// 分 Tab 拆分核对：防「总数对但某一 Tab 多一块」的拆东墙补西墙。
// 拆分点用 wxml 里的真实写法 wx:if="{{activeTab==='panel'}}"（=== 两侧无空格）。
const panelSplit = wxml.indexOf('wx:if="{{activeTab===\'panel\'}}"')
const menuTiles = panelSplit > 0 ? countSub(wxml.slice(0, panelSplit), 'class="tab-cell"') : -1
const panelTiles = panelSplit > 0 ? tiles - menuTiles : -1
check('A3b 菜单 Tab 6 磁贴（3列×2行）/ 面板 Tab 6 磁贴（2列×3行，6 % 2 === 0）',
  menuTiles === 6 && panelTiles === 6, 'menu=' + menuTiles + ' panel=' + panelTiles);
check('A4 每个磁贴都有 tab-ico', icoCount === tiles, 'ico=' + icoCount + ' vs ' + tiles);
check('A5 每个磁贴都有 tab-txt', txtCount === tiles, 'txt=' + txtCount + ' vs ' + tiles);
check('A6 wxss 保留 .tile-grid.menu-tiles 内边距规则', /\.tile-grid\.menu-tiles\s*\{/.test(wxss));

console.log('════ B 旧彩色按钮类零残留 ════');
const LEGACY = ['op-btn', 'op-blue', 'op-green', 'op-purple', 'op-muted', 'op-teal', 'op-orange', 'btn-grid-4'];
for (const c of LEGACY) {
  check('B wxml 无 .' + c, wxml.indexOf(c) === -1);
  check('B wxss 无 .' + c, wxss.indexOf(c) === -1);
}

console.log('════ C bindtap 覆盖（防死入口）════');
const WHITELIST = new Set(['navTo']);   // 由 app.js 注入，非本页方法
const taps = [...new Set([...wxml.matchAll(/bindtap="([A-Za-z0-9_]+)"/g)].map(m => m[1]))].sort();
check('C0 提取自证：bindtap 数 > 0', taps.length > 0, 'taps=' + taps.length);
for (const t of taps) {
  if (WHITELIST.has(t)) { console.log('  \u23ed ' + t + '（白名单，app.js 注入）'); continue; }
  check('C menu.js 有方法 ' + t, methodRe(t).test(js));
}

console.log('════ D 图标 / 色调均在 app.wxss 定义 ════');
const miTokens = [...new Set(wxml.match(/\bmi-[A-Za-z0-9-]+/g) || [])].sort();
check('D0 提取自证：.mi 类 token > 0', miTokens.length > 0, 'tokens=' + miTokens.length);
for (const t of miTokens) {
  const re = new RegExp('\\.' + t.split('-').join('\\-') + '(?![A-Za-z0-9_-])');
  check('D app.wxss 定义 .' + t, re.test(app));
}

console.log('════ E hover 反馈 ════');
check('E1 app.wxss 定义 .tab-cell-press', /\.tab-cell-press/.test(app));
check('E2 每个磁贴都挂 hover-class', countSub(wxml, 'hover-class="tab-cell-press"') === tiles,
  countSub(wxml, 'hover-class="tab-cell-press"') + ' vs ' + tiles);

console.log('════ F 业务 handler 零丢失 ════');
const HANDLERS = [
  'queryMenu', 'setDefaultMenu', 'openMenuJsonEditor', 'clearMenu', 'viewDefaultMenuJson', 'restoreDefaultMenu',
  'listPanels', 'createDefaultPanels', 'openPanelJsonEditor', 'deletePanel',
];
for (const h of HANDLERS) {
  check('F ' + h + '（wxml 绑定 + js 实现）',
    wxml.indexOf('bindtap="' + h + '"') !== -1 && methodRe(h).test(js));
}

console.log('');
console.log('────────────────────────────────');
console.log((fail === 0 ? '\u2705 全部通过' : '\u274c 有失败项') + '：' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) {
  failures.forEach(f => console.log('   - ' + f));
  process.exit(1);
}
