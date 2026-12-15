/**
 * 守卫：个人主体合规 ——「敏感能力入口只许出现在后台管理」
 * ═══════════════════════════════════════════════════════════════════
 * 背景（2026-10-20 主人拍板）：
 *   个人主体小程序有一批能力**不能公开暴露**（微信《小程序运营规范》常见拒绝情形）：
 *     · 生成式 AI 配置/对话  → 需企业主体 + 算法备案（ai-model-wechat 文档）
 *     · 每日运势 / 宜忌      → 7.1 封建迷信
 *     · 分销返佣 / 精选好物  → 电商类目 + 分销限制
 *   处理口径：**不删页面**，只把「入口按钮」搬进后台管理（pages/admin/admin）。
 *   审核人员是普通账号 ⇒ admin/check 返回 isAdmin=false ⇒ 被 checkPermission 挡在门外。
 *
 * 断言分组：
 *   A  AI 配置入口唯一性：可执行代码里 `/pages/ai/ai` **只能**出现在 pages/admin/admin.js
 *   B  快捷操作网格整齐：.quick-btn 数量必须是 .quick-grid 列数的整数倍（禁落半行孤钮）
 *   C  新增入口函数「定义 + 绑定 + 目的地」三处齐备（goAiConfig / goFlowerData）
 *   D  后台页权限门控仍然存在（checkPermission + admin/check + 失败回退）
 *   E  插片清单已移除 ai / interact-fortune3，且清单本身仍可用（自证）
 *   F  花园 AI 悬浮球默认关闭（fail-closed）
 *   G  花园首页「分销好物」横幅带 isAdmin 门控
 *
 * 用法：node scripts/verify-admin-only-entries.js → 退出码 0 即全绿
 *
 * 🚨 设计纪律（项目铁律）：
 *   1. 所有「代码里没有 X」的否定断言，**先剔注释**再扫 —— 本轮改动到处写了
 *      「已移除 /pages/ai/ai」这样的说明注释，不剔注释会 100% 假红。
 *   2. 否定断言必须配**自证项**：admin.js 里必须命中 1 次（证明扫描器没写错），
 *      其余文件必须命中 0 次。正则写坏时前者会红，不会静默恒绿。
 *   3. 不跟转义搏斗：能 indexOf 就 indexOf；必须用正则时只取单行再匹配。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const MP = path.join(ROOT, 'miniprogram');

let pass = 0, fail = 0;
const fails = [];
function ok(cond, msg) { if (cond) { pass++; console.log('  ✅ ' + msg); } else { fail++; fails.push(msg); console.log('  ❌ ' + msg); } }
function section(t) { console.log('\n════ ' + t + ' ════'); }

function read(p) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1); // 去 BOM
  return s;
}
function exists(p) { return fs.existsSync(p); }

/** 剥 JS 注释：块注释 + 整行/行尾 `//` 注释 */
function stripJs(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1'); // 保护 http:// 的 `//`
}
/** 剥 WXML 注释 */
function stripWxml(s) { return s.replace(/<!--[\s\S]*?-->/g, ''); }

/** 递归收集文件（跳过 node_modules / __pycache__ / .git） */
function walk(dir, exts, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '__pycache__' || e.name === '.git') continue;
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) walk(fp, exts, out);
    else if (exts.some(x => e.name.endsWith(x))) out.push(fp);
  }
  return out;
}

/**
 * 从源码里提取 `name(...) { ... }` 的函数体（大括号配平）。
 * 🚨 前置否定 `[^\w.$]` 很重要：否则 `onLoad` 会误匹配 `originalOnLoad`、
 *    `_applyTab` 会误匹配 `this._applyTab`。要求在函数定义处调用（调用点后无 `{` 不会命中）。
 */
function extractFn(code, name) {
  const re = new RegExp('(^|[^\\w.$])' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(code);
  if (!m) return '';
  const start = code.indexOf('{', m.index + m[0].length - 1);
  let depth = 0, end = -1;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  return end > start ? code.slice(start, end + 1) : '';
}

const JS_FILES = walk(MP, ['.js'], []);
const WXML_FILES = walk(MP, ['.wxml'], []);

// ────────────────────────────────────────────────────────────────
// 扫描器自证：先把「数得出来」的东西数对，再相信后面的 0 命中
// ────────────────────────────────────────────────────────────────
section('0. 扫描器自证（否则后面所有「0 命中」都不可信）');
ok(JS_FILES.length > 200, '扫到 js 文件数 > 200（实际 ' + JS_FILES.length + '）');
ok(WXML_FILES.length > 100, '扫到 wxml 文件数 > 100（实际 ' + WXML_FILES.length + '）');
{
  const adminJsRaw = read(path.join(MP, 'pages/admin/admin.js'));
  const adminJs = stripJs(adminJsRaw);
  ok(adminJs.length > adminJsRaw.length * 0.5,
    '剥注释后仍保留 >50% 字符（' + adminJs.length + '/' + adminJsRaw.length + '），说明注释剥离器没吞掉正文');
  ok(adminJs.indexOf("require('../../utils/request')") >= 0,
    '剥注释后 admin.js 仍能命中已知代码串 require(../../utils/request)（自证：剥多了会红）');
}

// ────────────────────────────────────────────────────────────────
// A. AI 配置入口唯一性
// ────────────────────────────────────────────────────────────────
section('A. AI 配置（/pages/ai/ai）入口唯一性：只许后台管理持有');
const AI_PATH = '/pages/ai/ai';
const AI_HOLDERS = [];
for (const fp of JS_FILES) {
  const code = stripJs(read(fp));
  if (code.indexOf(AI_PATH) >= 0) AI_HOLDERS.push(path.relative(MP, fp).replace(/\\/g, '/'));
}
ok(AI_HOLDERS.length >= 1, '自证：至少有一个文件持有该跳转（扫描器能命中，' + AI_HOLDERS.length + ' 个）');
ok(AI_HOLDERS.length === 1, '全仓只有 1 个 js 文件持有该跳转（实际 ' + AI_HOLDERS.length + ' 个：' + (AI_HOLDERS.join(', ') || '无') + '）');
ok(AI_HOLDERS[0] === 'pages/admin/admin.js',
  '且持有者必须是 pages/admin/admin.js（实际：' + (AI_HOLDERS[0] || '无') + '）');

// wxml 侧同理：不允许任何页面直接 bindtap 到 AI 配置（跳转只能走 admin.js 的方法）
{
  const wxmlHolders = [];
  for (const fp of WXML_FILES) {
    const code = stripWxml(read(fp));
    if (code.indexOf(AI_PATH) >= 0) wxmlHolders.push(path.relative(MP, fp).replace(/\\/g, '/'));
  }
  ok(wxmlHolders.length === 0, 'wxml 里零处直接引用该路径（实际 ' + wxmlHolders.length + ' 处：' + (wxmlHolders.join(', ') || '无') + '）');
}

// 插片清单里也不能再挂这个入口（插片中心是公开页）
{
  const slices = stripJs(read(path.join(MP, 'utils/slices-manifest.js')));
  ok(slices.indexOf(AI_PATH) < 0, 'utils/slices-manifest.js 已不再把该路径作为插片入口');
  ok(slices.indexOf("id: 'ai'") < 0, "插片清单已无 id: 'ai'（AI 配置不再出现在插片中心）");
  ok(slices.indexOf("id: 'dashboard'") >= 0, "自证：插片清单仍能读到 id: 'dashboard'（自证文件读对了）");
}

// ────────────────────────────────────────────────────────────────
// B. 快捷操作网格整齐（禁「4 列 5 钮」式的半行孤钮）
// ────────────────────────────────────────────────────────────────
section('B. 后台「快捷操作」网格整齐（按钮数必须是列数的整数倍）');
{
  const adminWxml = stripWxml(read(path.join(MP, 'pages/admin/admin.wxml')));
  const adminWxss = read(path.join(MP, 'pages/admin/admin.wxss'));

  const btnCount = (adminWxml.match(/class="quick-btn"/g) || []).length;
  ok(btnCount > 0, '自证：抓到 .quick-btn 数量 > 0（实际 ' + btnCount + '）');

  const m = /\.quick-grid\s*\{[^}]*grid-template-columns:\s*repeat\((\d+)/.exec(adminWxss);
  ok(!!m, '.quick-grid 使用 grid-template-columns: repeat(N, 1fr) 定义列数');
  const cols = m ? Number(m[1]) : 0;
  ok(cols > 0, '列数解析成功（N=' + cols + '）');
  ok(btnCount % cols === 0,
    '按钮数 ' + btnCount + ' 能被列数 ' + cols + ' 整除 ⇒ 无半行孤钮（' + Math.ceil(btnCount / cols) + ' 行）');

  // 两行等高：quick-btn 必须给固定 height（否则某行文字折行会高度不一）
  ok(/\.quick-btn\s*\{[^}]*height:\s*\d+rpx/.test(adminWxss),
    '.quick-btn 有显式 rpx 高度 ⇒ 多行严格等高');
  ok(/\.quick-text\s*\{[^}]*white-space:\s*nowrap/.test(adminWxss),
    '.quick-text 单行不折行（3 列宽度下「机器人管理」5 字不撑破）');
}

// ────────────────────────────────────────────────────────────────
// C. 新增入口：函数定义 + wxml 绑定 + 目的地，三处齐备
// ────────────────────────────────────────────────────────────────
section('C. 新增入口三处齐备（定义 / 绑定 / 目的地）');
{
  const adminJs = stripJs(read(path.join(MP, 'pages/admin/admin.js')));
  const adminWxml = stripWxml(read(path.join(MP, 'pages/admin/admin.wxml')));

  const CASES = [
    { fn: 'goAiConfig', dest: AI_PATH, label: 'AI 配置' },
    { fn: 'goFlowerData', dest: '/subpackages/garden/admin/admin', label: '花卉管理' },
  ];
  for (const c of CASES) {
    const defined = new RegExp('\\b' + c.fn + '\\s*\\(\\s*\\)\\s*\\{').test(adminJs);
    ok(defined, c.label + '：admin.js 定义了 ' + c.fn + '() 方法');
    // 逐函数自证「不是死代码」：函数名至少出现 2 次（定义 + 注释/引用），且 wxml 有绑定
    const occurrences = (adminJs.match(new RegExp('\\b' + c.fn + '\\b', 'g')) || []).length;
    ok(occurrences >= 1, c.label + '：' + c.fn + ' 在 js 中出现 ' + occurrences + ' 次');
    ok(adminWxml.indexOf('bindtap="' + c.fn + '"') >= 0,
      c.label + '：admin.wxml 有按钮绑定 bindtap="' + c.fn + '"（否则方法成死代码）');
    ok(adminJs.indexOf("'" + c.dest + "'") >= 0,
      c.label + '：跳转目的地是 ' + c.dest);
    // 跳转必须带 fail 回调（项目铁律：wx.navigateTo 不许裸调用，失败要可见）
    const fnBody = (function () {
      const i = adminJs.indexOf(c.fn + '(');
      if (i < 0) return '';
      const start = adminJs.indexOf('{', adminJs.indexOf(')', i));
      let depth = 0, end = start;
      for (let k = start; k < adminJs.length; k++) {
        if (adminJs[k] === '{') depth++;
        else if (adminJs[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
      }
      return adminJs.slice(start, end + 1);
    })();
    ok(fnBody.length > 20, c.label + '：能提取到 ' + c.fn + ' 函数体（' + fnBody.length + ' 字符，否定断言才可信）');
    ok(fnBody.indexOf('fail') >= 0, c.label + '：跳转带 fail 回调（失败不静默）');
  }

  // 「花卉管理」必须真的出现在按钮文案里（防止只加方法不加按钮）
  ok(adminWxml.indexOf('>花卉管理<') >= 0, '快捷操作里有「花卉管理」按钮文案');
  ok(adminWxml.indexOf('>AI 配置<') >= 0, '快捷操作里有「AI 配置」按钮文案');
}

// ────────────────────────────────────────────────────────────────
// D. 后台页权限门控仍在（这是「审核员进不去」的唯一依据）
// ────────────────────────────────────────────────────────────────
section('D. 后台页权限门控（审核员进不来的唯一依据）');
{
  const adminJs = stripJs(read(path.join(MP, 'pages/admin/admin.js')));
  const adminWxml = stripWxml(read(path.join(MP, 'pages/admin/admin.wxml')));

  ok(adminJs.indexOf("api.call('admin/check'") >= 0, 'admin.js 调用了 admin/check（服务端判定，非前端自证）');
  ok(/res\.data\s*&&\s*res\.data\.isAdmin\s*===\s*true/.test(adminJs),
    '仅当 isAdmin === true（严格等）才放行 —— 不写 ==true，也不接受字符串 "true"');
  ok(adminJs.indexOf('wx.navigateBack()') >= 0, '非管理员会被 navigateBack 弹回（不是只是隐藏内容）');
  ok(adminWxml.indexOf('checkingPermission') >= 0, 'wxml 有「权限校验中」态');
  ok(adminWxml.indexOf('permissionError') >= 0, 'wxml 有「权限不足」态');
  // 门控必须在 loadDashboard 之前：checkingPermission 期间不得渲染主内容
  ok(adminWxml.indexOf('wx:elif="{{!isAdmin && permissionError}}"') >= 0,
    '主内容由 wx:else 包裹 ⇒ 校验中/失败时不会闪现后台内容');
}

// ────────────────────────────────────────────────────────────────
// E. 封建迷信类插片已摘除
// ────────────────────────────────────────────────────────────────
section('E. 「每日运势」插片已摘除（封建迷信红线），页面本体保留');
{
  const slices = stripJs(read(path.join(MP, 'utils/slices-manifest.js')));
  ok(slices.indexOf("id: 'interact-fortune3'") < 0, "插片清单已无 id: 'interact-fortune3'");
  ok(slices.indexOf('/pages/interact/fortune/index/index') < 0, '插片清单不再以该页面作入口');
  // 页面本体仍在（不删除，只是没有公开入口）
  ok(exists(path.join(MP, 'pages/interact/fortune/index/index.js')), '运势页本体保留（未删除，符合「不删只搬入口」）');
  ok(exists(path.join(MP, 'pages/ai/ai.js')), 'AI 配置页本体保留（未删除）');
}

// ────────────────────────────────────────────────────────────────
// F. 花园 AI 悬浮球默认关闭（fail-closed）
// ────────────────────────────────────────────────────────────────
section('F. 花园子包 AI 悬浮球默认关闭（被 40+ 页面引用，审核最易看到）');
{
  const fabJs = stripJs(read(path.join(MP, 'subpackages/huahua/components/aiAssistantFab/aiAssistantFab.js')));
  const fabWxml = stripWxml(read(path.join(MP, 'subpackages/huahua/components/aiAssistantFab/aiAssistantFab.wxml')));

  ok(/enabled:\s*false/.test(fabJs), '组件 data 里 enabled: false（默认不渲染）');
  ok(fabJs.indexOf("getStorageSync('huahua_ai_fab_enabled')") >= 0,
    '只在显式写入 huahua_ai_fab_enabled 时才打开（fail-closed，不是默认放行）');
  ok(fabWxml.indexOf('wx:if="{{enabled}}"') >= 0, 'wxml 根节点用 wx:if="{{enabled}}" 门控');
  ok(fabWxml.indexOf('fab-container') >= 0, '自证：wxml 里仍能找到 fab-container（自证文件读对了）');
  // 目标页本体保留
  ok(exists(path.join(MP, 'subpackages/huahua/pages/tools/aiAssistant/aiAssistant.js')),
    'aiAssistant 页本体保留（未删除）');
}

// ────────────────────────────────────────────────────────────────
// G. 花园首页「分销好物」横幅带 isAdmin 门控
// ────────────────────────────────────────────────────────────────
section('G. 「分销好物」横幅只对管理员显示（分销返佣 + 电商类目红线）');
{
  const idxWxml = stripWxml(read(path.join(MP, 'subpackages/huahua/pages/index/index.wxml')));
  // 取 distributor-banner 那一个开始标签再逐词判断（不在整份源码上做正则，避免误伤）
  const tagMatch = /<view[^>]*class="distributor-banner"[^>]*>/.exec(idxWxml);
  ok(!!tagMatch, '自证：找到 distributor-banner 的开始标签');
  const tag = tagMatch ? tagMatch[0] : '';
  ok(tag.indexOf('wx:if="{{isAdmin}}"') >= 0,
    '该标签带 wx:if="{{isAdmin}}" 门控（审核员 isAdmin=false ⇒ 看不到）');

  const idxJs = stripJs(read(path.join(MP, 'subpackages/huahua/pages/index/index.js')));
  ok(/isAdmin:\s*false/.test(idxJs), '首页 data 里 isAdmin 默认 false（fail-closed）');
  ok(idxJs.indexOf('res.result.isAdmin === true') >= 0, 'isAdmin 来自云端判定且严格等 true');
}

// ────────────────────────────────────────────────────────────────
// H. Tab 深链（?tab=users）真正生效，且不得绕过权限门控
// ────────────────────────────────────────────────────────────────
section('H. Tab 深链（/pages/admin/admin?tab=users）落地，且不绕过权限门控');
{
  const adminJs = stripJs(read(path.join(MP, 'pages/admin/admin.js')));

  const onLoadBody = extractFn(adminJs, 'onLoad');
  ok(onLoadBody.length > 20, 'H 自证：能提取到 onLoad 函数体（' + onLoadBody.length + ' 字符，否则下面断言不可信）');
  ok(onLoadBody.indexOf('options') >= 0, 'onLoad 接收 options 参数（页面 query 对象）');
  ok(onLoadBody.indexOf('options.tab') >= 0, 'onLoad 读取 options.tab（深链参数真的被读）');
  // 历史 bug：onLoad() 无参 ⇒ 设置页 goAdminDirect('?tab=users') 永远落在概览
  ok(!/^\s*onLoad\s*\(\s*\)\s*\{/.test(adminJs),
    'onLoad 不再是零参形态（历史 bug：不读 query，tab 深链全部失效）');
  ok(/this\._pendingTab\s*=/.test(adminJs),
    '「待落地 tab」先存到 _pendingTab，不在 onLoad 里直接切（权限未判定前不许生效）');

  const consumeBody = extractFn(adminJs, '_consumePendingTab');
  ok(consumeBody.length > 20, 'H 自证：能提取到 _consumePendingTab 函数体（' + consumeBody.length + ' 字符）');
  ok(consumeBody.indexOf('this._pendingTab') >= 0, '_consumePendingTab 读取 _pendingTab');
  ok(consumeBody.indexOf("this._pendingTab = ''") >= 0, '消费后清空 _pendingTab（防重复落地/防重进重复跳转）');
  ok(consumeBody.indexOf('garden') >= 0, 'garden 仍作跳转型入口单独处理（不写 activeTab）');

  const applyBody = extractFn(adminJs, '_applyTab');
  ok(applyBody.length > 20, 'H 自证：能提取到 _applyTab 函数体（' + applyBody.length + ' 字符）');
  ok(applyBody.indexOf('this.data.tabs.indexOf(tab) < 0') >= 0,
    '_applyTab 有 tabs 白名单校验（`?tab=<乱写>` 不会把内容区写成空白）');
  ok(applyBody.indexOf('activeTab') >= 0, '_applyTab 负责写 activeTab');

  // 两个调用点必须各自持有 `_applyTab(` —— 只看合计会被函数定义本身掩护
  const switchBody = extractFn(adminJs, 'switchTab');
  ok(switchBody.length > 20, 'H 自证：能提取到 switchTab 函数体（' + switchBody.length + ' 字符）');
  ok(switchBody.indexOf('_applyTab(') >= 0, 'switchTab 复用 _applyTab（手点与深链走同一套落地逻辑）');
  ok(switchBody.indexOf('activeTab:') < 0,
    'switchTab 不再自己 setData activeTab（否则两套分支迟早走偏）');
  ok(consumeBody.indexOf('_applyTab(') >= 0, '_consumePendingTab 也走 _applyTab');

  // 顺序红线：先门控、后消费
  const guardIdx = adminJs.indexOf('res.data.isAdmin === true');
  const consumeCallIdx = adminJs.indexOf('this._consumePendingTab()');
  ok(guardIdx >= 0, 'H 自证：能定位到 isAdmin === true 判定点');
  ok(consumeCallIdx > 0, 'H 自证：能定位到 _consumePendingTab() 的调用点（非定义处）');
  ok(guardIdx >= 0 && consumeCallIdx > guardIdx,
    'this._consumePendingTab() 在 isAdmin === true 判定**之后**调用（先门控、后消费 ⇒ 非管理员带 tab 进来也不会触发加载）');

  // ── H 真跑：把两个方法的**真实源码**丢进沙箱执行，验证行为而非字面 ──
  //    （静态断言只能证明「写了这行」，证明不了「这行做对了」）
  {
    const applyBody = extractFn(adminJs, '_applyTab');
    const consumeBody = extractFn(adminJs, '_consumePendingTab');
    ok(applyBody.indexOf('this.data.tabs') >= 0,
      'H 真跑自证：_applyTab 源码含 this.data.tabs（否则沙箱跑的是空壳，下面全绿也不可信）');
    ok(consumeBody.indexOf('this._pendingTab') >= 0,
      'H 真跑自证：_consumePendingTab 源码含 this._pendingTab');

    const navCalls = [];
    const sandbox = { wx: { navigateTo: (o) => navCalls.push(o.url) }, console };
    vm.createContext(sandbox);
    const fApply = vm.runInNewContext('(function (tab) ' + applyBody + ')', sandbox);
    const fConsume = vm.runInNewContext('(function () ' + consumeBody + ')', sandbox);

    function mkPage(over) {
      const p = {
        _loads: [],
        data: {
          tabs: ['overview', 'users', 'bots', 'commands', 'mdmsg', 'system', 'events'],
          activeTab: 'overview',
          userList: [], botList: []
        },
        setData(o) { Object.assign(this.data, o); },
        loadUsers() { this._loads.push('users'); },
        loadBots() { this._loads.push('bots'); },
        loadSmtpConfig() { this._loads.push('smtp'); },
        loadCmdCatalog() { this._loads.push('cmd'); },
        loadMdMsgTab() { this._loads.push('mdmsg'); },
        _pendingTab: ''
      };
      p._applyTab = fApply;
      p._consumePendingTab = fConsume;
      return Object.assign(p, over || {});
    }

    // ① 设置页点「用户」→ ?tab=users 必须真的落到 users 并拉数据
    let p = mkPage({ _pendingTab: 'users' });
    p._consumePendingTab();
    ok(p.data.activeTab === 'users' && p._loads.indexOf('users') >= 0,
      'H 真跑：?tab=users ⇒ 落到「用户」Tab 且触发 loadUsers（修复前会停在概览）');

    // ② 乱写参数不得写进 activeTab（否则内容区整片空白）
    p = mkPage({ _pendingTab: 'nonsense' });
    p._consumePendingTab();
    ok(p.data.activeTab === 'overview' && p._loads.length === 0,
      'H 真跑：?tab=nonsense ⇒ 静默停在概览、零加载（不制造空白页）');

    // ③ garden 只跳转、不改 activeTab
    p = mkPage({ _pendingTab: 'garden' });
    navCalls.length = 0;
    p._consumePendingTab();
    ok(p.data.activeTab === 'overview' && navCalls[0] === '/subpackages/garden/admin/admin',
      'H 真跑：?tab=garden ⇒ 跳花园管理页，activeTab 保持不动');

    // ④ 无参数 = 停在概览
    p = mkPage({ _pendingTab: '' });
    p._consumePendingTab();
    ok(p.data.activeTab === 'overview' && p._loads.length === 0,
      'H 真跑：无 tab 参数 ⇒ 停在概览、零加载');

    // ⑤ 消费后清空 ⇒ 连调两次只跳一次（不在返回栈里叠两个花园页）
    p = mkPage({ _pendingTab: 'garden' });
    navCalls.length = 0;
    p._consumePendingTab();
    p._consumePendingTab();
    ok(navCalls.length === 1, 'H 真跑：_pendingTab 消费后清空 ⇒ 连调两次只跳一次（不重复入栈）');

    // ⑥ 目标即当前 Tab 时不重复拉数据
    p = mkPage({});
    p._applyTab('overview');
    ok(p._loads.length === 0, 'H 真跑：目标 Tab 就是当前 Tab ⇒ 不重复请求');

    // ⑦ 每个 Tab 只拉自己的数据（不存在「切 users 却拉了 bots」）
    p = mkPage({ _pendingTab: 'bots' });
    p._consumePendingTab();
    ok(p.data.activeTab === 'bots' && p._loads.length === 1 && p._loads[0] === 'bots',
      'H 真跑：?tab=bots ⇒ 只触发 loadBots 一项（不串拉其它 Tab 数据）');
  }
}

// ────────────────────────────────────────────────────────────────
// 汇总
// ────────────────────────────────────────────────────────────────
console.log('\n' + (fail === 0
  ? '✅ verify-admin-only-entries：全部 ' + pass + ' 项通过'
  : '❌ verify-admin-only-entries 失败 ' + fail + ' / ' + (pass + fail)));
if (fail) fails.forEach(f => console.log('   ✗ ' + f));
process.exit(fail === 0 ? 0 : 1);
