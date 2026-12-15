/**
 * 守卫：小程序侧「竞猜 / 下注」类内容零残留（微信审核合规）
 *   —— 2026-10-07 小程序因《运营规范常见拒绝情形 3.2》（赌博 / 竞猜类违规内容）被拒审，
 *      原因是「竞猜下注」页面被审核工具遍历到（页面即使没有 UI 入口，只要在 app.json
 *      注册过就能被打开）。故删的不只是入口，而是页面 + 注册 + 菜单 + 图标 + 命令库镜像 + API。
 *
 * 断言分组：
 *   A 页面与注册已彻底移除（目录不存在 / app.json 不再注册）
 *   B 菜单数据与图标映射零残留
 *   C 命令库镜像零残留（命令对象 + 键盘按钮 + 文案）
 *   D 分页口径：每页 ≤6 且不出现「最后一页只挂 1 项」的浪费；subtitle 与实际项数一致
 *   E API 层不再暴露 bet2.*
 *
 * 用法：node scripts/verify-no-betting.js   → 退出码 0 即全绿
 * 注：本守卫只看**代码**（功能是否真的没了），不看运行时 UI；
 *    注释里保留「已移除」的说明是允许的，故断言前先剥离注释。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const M = (...p) => path.join(ROOT, 'miniprogram', ...p);

function read(p) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1); // 去 BOM
  return s;
}
function exists(p) { return fs.existsSync(p); }

/** 剥离注释：注释里保留「已移除」说明是允许的，只有真实代码/文案才算残留 */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

/** 剥离 WXML 注释（<!-- -->） */
function stripWxmlComments(s) {
  return s.replace(/<!--[\s\S]*?-->/g, '');
}

const appJson      = read(M('app.json'));
const menuInteract = read(M('data', 'group-menu-interact.js'));
const menuIcons    = read(M('data', 'group-menu-icons.js'));
const cmdMirror    = read(M('pages', 'admin', 'admin-cmd-modules.js'));
const apiJs        = read(M('utils', 'api.js'));
const groupJs      = read(M('pages', 'group', 'group.js'));
const groupWxml    = stripWxmlComments(read(M('pages', 'group', 'group.wxml')));
const catWxml      = stripWxmlComments(read(M('pages', 'group', 'category', 'index', 'index.wxml')));

// 去注释后的代码视图（用于「零残留」断言）
const menuInteractCode = stripComments(menuInteract);
const apiCode          = stripComments(apiJs);
const groupJsCode      = stripComments(groupJs);
const cmdMirrorCode    = stripComments(cmdMirror);

let pass = 0;
let fail = 0;
const failures = [];
function check(label, cond, hint) {
  if (cond) { pass++; console.log('  ✅ ' + label); }
  else { fail++; failures.push(label + '  ← ' + hint); console.log('  ❌ ' + label); }
}

console.log('══════ 守卫：🚫 小程序「竞猜 / 下注」零残留（审核合规）══════');

/* ── A 页面与注册 ── */
check(
  'A1 竞猜页面目录已删除（pages/games/bet 不存在）',
  !exists(M('pages', 'games', 'bet')),
  '审核工具会遍历已注册页面 ⇒ 只要目录还在，就还有被重新注册回去的风险'
)
check(
  'A2 app.json 不再注册 bet/index',
  !/bet\/index/.test(appJson),
  '注册着就能被审核工具直接打开（这正是本次被拒审的原因）'
)
check(
  'A3 games 分包仍保留（谁是卧底还在用）',
  /"root":\s*"pages\/games"/.test(appJson) && /undercover\/index/.test(appJson),
  '删竞猜不该误伤同分包的「谁是卧底」'
)

/* ── B 菜单数据与图标 ── */
check(
  'B1 互动娱乐菜单数据里没有 bet 项',
  !/id:\s*'bet'/.test(menuInteractCode) && !/竞猜/.test(menuInteractCode),
  '菜单项没删干净 ⇒ 点进去就是违规页面'
)
check(
  'B2 图标映射里没有 bet',
  !/^\s*bet:\s*/m.test(stripComments(menuIcons)),
  '残留映射会让 iconOf 返回 undefined ⇒ 卡片图标空白'
)
check(
  'B3 群工具页与分类页文案不含「竞猜」',
  !/竞猜/.test(groupJsCode) && !/竞猜/.test(groupWxml) && !/竞猜/.test(catWxml),
  'desc / 说明文案会直接显示给审核员看'
)

/* ── C 命令库镜像 ── */
check(
  'C1 命令库镜像没有「竞猜」命令对象',
  !/"name":\s*"竞猜"/.test(cmdMirrorCode),
  '命令库管理页会把它列出来 ⇒ 违规内容仍在小程序内可见'
)
check(
  'C2 命令库镜像没有「竞猜」键盘按钮',
  !/"data":\s*"竞猜"/.test(cmdMirrorCode),
  '键盘按钮指向不存在的命令 ⇒ 点了没反应（死按钮）'
)
check(
  'C3 命令库镜像文案里没有「竞猜」',
  !/竞猜/.test(cmdMirrorCode),
  'description / reply 会被同步到云端并在群里显示'
)
check(
  'C4 命令库镜像已标注「手工移除 + 生成器需同步」',
  /gen_command_mirror\.py/.test(cmdMirror) && /手工移除/.test(cmdMirror),
  '产物是自动生成的 ⇒ 不标注清楚，下次重新生成会把违规内容覆盖回来'
)

/* ── D 分页口径 ── */
const sandbox = { module: { exports: {} }, console };
vm.runInNewContext(menuInteract, sandbox);
const { INTERACT_PAGES, INTERACT_TOTAL } = sandbox.module.exports;

check(
  'D1 互动娱乐数据可解析且总项数 = 8',
  Array.isArray(INTERACT_PAGES) && INTERACT_TOTAL === 8,
  '先自证「提取数 > 0」；总数不对说明删多或删少了'
)
check(
  'D2 每页项数 ≤ 6（铁律：每页最多 6 个）',
  INTERACT_PAGES.every(p => p.items.length > 0 && p.items.length <= 6),
  '超过 6 个会换行错位'
)
check(
  'D3 不出现「最后一页只挂 1 项」的浪费（页数 = ceil(总数/6)）',
  INTERACT_PAGES.length === Math.ceil(INTERACT_TOTAL / 6),
  '删掉竞猜后原来第 3 页只剩「点歌」1 项 ⇒ 必须合并回上一页'
)
check(
  'D4 每页 subtitle 的项数与实际按钮数一致',
  INTERACT_PAGES.every(p => p.subtitle.split('·').map(s => s.trim()).filter(Boolean).length === p.items.length),
  'subtitle 与实际项数不符 ⇒ 卡片上写着 6 个、实际只有 5 个'
)
check(
  'D5 每页 items 的 id 全局唯一（分页锚点不能撞）',
  (() => {
    const ids = INTERACT_PAGES.reduce((a, p) => a.concat(p.items.map(i => i.id)), []);
    return new Set(ids).size === ids.length;
  })(),
  '重排后容易复制粘贴出重复 id'
)
check(
  'D6 每个菜单项都指向已注册页面（path 不得臆造）',
  (() => {
    // 🚨 分包页面在 app.json 里是「root + pages」拆开写的，不是完整路径字符串
    //    ⇒ 必须拼出来再比，否则分包路径一律误判为未注册（本断言第一版就踩了这个）
    let cfg = null;
    try { cfg = JSON.parse(appJson); } catch (e) { return false; }
    const registered = new Set();
    (cfg.pages || []).forEach(p => registered.add(p));
    (cfg.subPackages || cfg.subpackages || []).forEach(sp => {
      (sp.pages || []).forEach(p => registered.add(sp.root + '/' + p));
    });
    const paths = INTERACT_PAGES.reduce((a, p) => a.concat(p.items.map(i => i.path)), []);
    return paths.length > 0 && paths.every(pth => registered.has(pth));
  })(),
  'path 写错 ⇒ 点进去白屏且不报错；分包路径必须用 root + pages 拼出来比'
)

/* ── E API 层 ── */
check(
  'E1 utils/api.js 不再暴露 bet 对象',
  !/const bet\s*=/.test(apiCode) && !/\bbet\b\s*,/.test(apiCode.match(/module\.exports\s*=\s*\{[^}]*\}/) || ''),
  '导出残留 ⇒ 其他页面还能偷偷调起已删除的功能'
)
check(
  'E2 无 bet2/* 路由调用',
  !/bet2\//.test(apiCode),
  '路由还在调用 ⇒ 云端即使删了也会 404 报错'
)

/* ── 输出 ── */
console.log('');
if (fail === 0) {
  console.log(`✅ 全部 ${pass} 项通过`);
  process.exit(0);
} else {
  console.log(`❌ 通过 ${pass} / 失败 ${fail}`);
  failures.forEach(f => console.log('   - ' + f));
  process.exit(1);
}
