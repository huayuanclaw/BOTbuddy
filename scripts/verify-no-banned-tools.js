/**
 * 守卫：小程序侧「红包打赏 / 匿名悄悄话 / 群友互助 / 今日话题」四处群工具零残留（微信审核合规）
 * ───────────────────────────────────────────────────────────────────────────
 * 2026-10-07 小程序因个人主体不合规被二次拒审，三条独立拒审理由对应三处功能：
 *   - 拒绝理由 1（3.4 打赏类服务内容）   → 红包打赏（tip / interact-tip）
 *   - 拒绝理由 2（2.1 个人主体未开放类目 · 社区论坛型板块 / 3.1 匿名社交）
 *                                    → 匿名悄悄话（anonymous / interact-anonymous）
 *   - 拒绝理由 3（同 2.1 / 3.1）         → 群友互助（help / interact-help）
 * 2026-10-12 第三次拒审（2.1 社交-笔记 / UGC —— 用户自行生成内容的记录与分享）：
 *   - 拒绝理由 4（2.1 社交-笔记）        → 今日话题（topic / interact-topic2）
 *
 * 审核工具**遍历已注册页面**而非仅 UI 入口 ⇒ 下架功能必须删整条链路：
 *   页面目录 + app.json 注册 + 菜单数据 + 图标映射 + 插片清单 + api.js + 命令库镜像键盘按钮/文案。
 *
 * 断言分组（表驱动覆盖四处功能）：
 *   A 页面目录与 app.json 注册已彻底移除
 *   B 菜单数据与图标映射零残留
 *   C 插片（slices-manifest）零残留
 *   D utils/api.js 不再定义对象 / 暴露路由 / 导出
 *   E 命令库镜像（admin-cmd-modules）零残留（模块名 + 键盘按钮文案 + description/reply）
 *   F 群页卡片 desc 与 wxml 文案不含已下架模块名
 *   G 分页口径：8 项 / 2 页（6 + 2），每页 ≤6，subtitle 一致，path 已注册
 *   H 命令库镜像头标注「手工移除 + 生成器需同步」
 *
 * 用法：node scripts/verify-no-banned-tools.js   → 退出码 0 即全绿
 *
 * 注：本守卫只看**代码**（功能是否真的没了），不看运行时 UI。
 *    注释里保留「已移除」的说明是允许的，故断言前先剥离注释。
 *    ⚠️ 社区 / 同城生活 的「邻里互助 / 互助列表 / 互助菜单」是**合法功能**，
 *      与「群友互助（help）」不同源，断言只针对「群友互助」这个精确模块名，不会误伤。
 *    ⚠️ 互动娱乐菜单数据里仍有「公共话题 / 把话题炒热 / 当话题引子」等**正常散文**，
 *      故 topic 的零残留断言一律用精确标识（id:'topic' / 今日话题 / topic2/），
 *      不对「话题」二字做全局断言（镜像文件例外，见 mirrorForbid）。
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

const appJson         = read(M('app.json'));
const menuInteractRaw = read(M('data', 'group-menu-interact.js'));
const menuIconsRaw    = read(M('data', 'group-menu-icons.js'));
const slicesRaw       = read(M('utils', 'slices-manifest.js'));
const apiRaw          = read(M('utils', 'api.js'));
const cmdMirrorRaw    = read(M('pages', 'admin', 'admin-cmd-modules.js'));
const groupJsRaw      = read(M('pages', 'group', 'group.js'));
const groupWxml       = stripWxmlComments(read(M('pages', 'group', 'group.wxml')));
const catWxml         = stripWxmlComments(read(M('pages', 'group', 'category', 'index', 'index.wxml')));

// 去注释后的代码视图（用于「零残留」断言）
const menuInteract = stripComments(menuInteractRaw);
const menuIcons    = stripComments(menuIconsRaw);
const slices       = stripComments(slicesRaw);
const apiCode      = stripComments(apiRaw);
const cmdMirror    = stripComments(cmdMirrorRaw);
const groupJs      = stripComments(groupJsRaw);

// 四处功能的精确标识（用于零残留断言）
// 注意：社区/同城生活 的「邻里互助」合法，不在此列；故 help 的按钮文案用精确的「群友互助」而非广义「互助」。
//      互动娱乐菜单数据里「话题」二字有正常散文用法（如「公共话题」），故 topic 的按钮/模块名用「今日话题」精确匹配；
//      命令库镜像则整份都不得再出现「话题」（见 mirrorForbid）。
const TOOLS = [
  { key: 'tip',       label: '红包打赏',   ids: ['tip'],       sliceIds: ['interact-tip'],       apiConst: 'tip',       moduleName: '红包打赏',   btnLabels: ['打赏'] },
  { key: 'anonymous', label: '匿名悄悄话', ids: ['anonymous'], sliceIds: ['interact-anonymous'], apiConst: 'anonymous', moduleName: '匿名悄悄话', btnLabels: ['悄悄话'] },
  { key: 'help',      label: '群友互助',   ids: ['help'],      sliceIds: ['interact-help'],      apiConst: 'help',      moduleName: '群友互助',   btnLabels: ['群友互助'] },
  { key: 'topic',     label: '今日话题',   ids: ['topic'],     sliceIds: ['interact-topic2'],    apiConst: 'topic2',    moduleName: '今日话题',   btnLabels: ['今日话题', '📝 话题'], mirrorForbid: ['话题'] },
];

let pass = 0;
let fail = 0;
const failures = [];
function check(label, cond, hint) {
  if (cond) { pass++; console.log('  ✅ ' + label); }
  else { fail++; failures.push(label + '  ← ' + hint); console.log('  ❌ ' + label); }
}

console.log('══════ 守卫：🚫 小程序「红包打赏 / 匿名悄悄话 / 群友互助 / 今日话题」零残留（审核合规）══════');

/* ── A 页面目录与注册 ── */
TOOLS.forEach(t => {
  check(
    `A·${t.label} 页面目录已删除（pages/interact/${t.key} 不存在）`,
    !exists(M('pages', 'interact', t.key)),
    '审核工具遍历已注册页面 ⇒ 目录在就有被重新注册回去的风险'
  );
  check(
    `A·${t.label} app.json 不再注册 ${t.key}/index/index`,
    !new RegExp(t.key + '/index/index').test(appJson),
    '注册着就能被审核工具直接打开（本次被拒审的根因）'
  );
});
check(
  'A0 pages/interact 分包仍保留（同包其它互动页还在用）',
  /"root":\s*"pages\/interact"/.test(appJson) && /truth-dare\/index\/index/.test(appJson),
  '删四处功能不该误伤同分包的「真心话大冒险」'
);

/* ── B 菜单数据 + 图标映射 ── */
TOOLS.forEach(t => {
  check(
    `B·${t.label} 菜单数据无 id:'${t.key}' 项`,
    !new RegExp(`id:\\s*'${t.key}'`).test(menuInteract),
    '菜单残留项 ⇒ 点进去即违规页面'
  );
  check(
    `B·${t.label} 图标映射无 ${t.key}: 键`,
    !new RegExp(`^\\s*${t.key}:\\s*`, 'm').test(menuIcons),
    '残留映射会让 iconOf 返回兜底图标，看不出问题'
  );
});

/* ── C 插片清单 ── */
TOOLS.forEach(t => {
  check(
    `C·${t.label} 插片清单无 ${t.sliceIds[0]}`,
    !new RegExp(`id:\\s*'${t.sliceIds[0]}'`).test(slices),
    '插片中心仍会列出已下架功能'
  );
});

/* ── D utils/api.js ── */
TOOLS.forEach(t => {
  check(
    `D·${t.label} utils/api.js 不再定义 const ${t.apiConst} =`,
    !new RegExp(`const\\s+${t.apiConst}\\s*=`).test(apiCode),
    '导出残留 ⇒ 其他页还能偷偷调起已删功能'
  );
  check(
    `D·${t.label} utils/api.js 无 '${t.apiConst}/ 路由`,
    !new RegExp(`'${t.apiConst}/`).test(apiCode),
    '路由仍在调用 ⇒ 云端即使删了也 404 报错'
  );
});
check(
  'D0 utils/api.js 的 module.exports 不含 tip/anonymous/help/topic2 导出',
  (() => {
    const m = apiCode.match(/module\.exports\s*=\s*\{[^}]*\}/);
    const block = m ? m[0] : '';
    return !/(^|[\s,{])tip\s*,/.test(block) && !/(^|[\s,{])anonymous\s*,/.test(block) &&
           !/(^|[\s,{])help\s*,/.test(block) && !/(^|[\s,{])topic2\s*,/.test(block);
  })(),
  '导出残留 ⇒ 其他页还能偷偷调起已删功能'
);

/* ── E 命令库镜像 ── */
check(
  'E0 命令库镜像无「红包打赏 / 匿名悄悄话 / 群友互助 / 今日话题」模块名（注释外）',
  !/红包打赏/.test(cmdMirror) && !/匿名悄悄话/.test(cmdMirror) &&
  !/群友互助/.test(cmdMirror) && !/今日话题/.test(cmdMirror),
  '命令库管理页会把它列出来 ⇒ 违规内容仍在小程序内可见'
);
TOOLS.forEach(t => {
  t.btnLabels.forEach(b => {
    check(
      `E·${t.label} 命令库镜像无按钮文案「${b}」`,
      !new RegExp(b).test(cmdMirror),
      '键盘按钮指向不存在的命令 ⇒ 死按钮'
    );
  });
  (t.mirrorForbid || []).forEach(w => {
    check(
      `E·${t.label} 命令库镜像整份无「${w}」（按钮 / description / reply）`,
      !new RegExp(w).test(cmdMirror),
      '镜像会被同步到云端并在群里显示 ⇒ 违规内容必须清零'
    );
  });
});

/* ── F 群页文案 ── */
check(
  'F0 群页互动娱乐卡片 desc 不含「互助」（已去群友互助）',
  !/互助/.test(groupJs),
  'desc 会直接显示给审核员看'
);
check(
  'F1 群页与分类页 wxml 不含四处模块名',
  !/红包打赏/.test(groupWxml) && !/匿名悄悄话/.test(groupWxml) && !/群友互助/.test(groupWxml) && !/今日话题/.test(groupWxml) &&
  !/红包打赏/.test(catWxml) && !/匿名悄悄话/.test(catWxml) && !/群友互助/.test(catWxml) && !/今日话题/.test(catWxml),
  '文案会被审核工具扫描到'
);
check(
  'F2 群页 js 不含「今日话题」（卡片 desc / 计数文案）',
  !/今日话题/.test(groupJs),
  'desc 会直接显示给审核员看'
);

/* ── G 分页口径（8 项 / 2 页：6 + 2）── */
const sandbox = { module: { exports: {} }, console };
vm.runInNewContext(menuInteractRaw, sandbox);
const { INTERACT_PAGES, INTERACT_TOTAL } = sandbox.module.exports;

check(
  'G1 互动娱乐数据可解析且总项数 = 8',
  Array.isArray(INTERACT_PAGES) && INTERACT_TOTAL === 8,
  '先自证「提取数 > 0」；总数不对说明删多或删少了'
);
check(
  'G2 每页项数 ≤ 6（铁律：每页最多 6 个）',
  INTERACT_PAGES.every(p => p.items.length > 0 && p.items.length <= 6),
  '超过 6 个会换行错位'
);
check(
  'G3 不出现「最后一页只挂 1 项」的浪费（页数 = ceil(总数/6)）',
  INTERACT_PAGES.length === Math.ceil(INTERACT_TOTAL / 6),
  '删掉四处后若剩 1 项必须合并回上一页'
);
check(
  'G4 每页 subtitle 的项数与实际按钮数一致',
  INTERACT_PAGES.every(p => p.subtitle.split('·').map(s => s.trim()).filter(Boolean).length === p.items.length),
  'subtitle 与实际不符 ⇒ 卡片上写着 6 个、实际只有 5 个'
);
check(
  'G5 每页 items 的 id 全局唯一',
  (() => {
    const ids = INTERACT_PAGES.reduce((a, p) => a.concat(p.items.map(i => i.id)), []);
    return new Set(ids).size === ids.length;
  })(),
  '重排后容易复制粘贴出重复 id'
);
check(
  'G6 每个菜单项都指向已注册页面（path 不得臆造）',
  (() => {
    // 🚨 分包页面在 app.json 里是「root + pages」拆开写的，必须拼出来再比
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
);
check(
  'G7 插片清单里已无指向 pages/interact/topic 的 entry（防「删页面没删插片」）',
  !/pages\/interact\/topic/.test(slices),
  '插片 entry 指向已删页面 ⇒ 点「进入」白屏'
);

/* ── H 镜像头标注「手工移除 + 生成器需同步」── */
check(
  'H1 命令库镜像已标注「手工移除 + 生成器需同步」',
  /gen_command_mirror\.py/.test(cmdMirrorRaw) && /(手工移除|例外二|例外三)/.test(cmdMirrorRaw),
  '产物是自动生成的 ⇒ 不标注清楚，下次重新生成会把违规内容覆盖回来'
);

/* ═══════════════════════════════════════════════════════════════
   I 第四次下架（2026-10-12 同批 2.1 社交-笔记 / 个人主体未开放类目）：
     匿名提问箱 questionbox（3.1 匿名社交 + 2.1）
     内容发布 publish（UGC 图文/音视频编辑与分享）
     同城生活 community（UGC 信息板 + 交友 + 二手/外卖电商）
     ＋ 频道页「帖子」Tab（发帖/回帖）
   审核工具遍历已注册页面 ⇒ 同样必须删整条链路（目录 / 注册 / 插片 / 导航 / api /
   插件 / 模块筛选 / 命令镜像 / mock-builtin 两份副本 / 演示态）。
   ═══════════════════════════════════════════════════════════════ */
const appJsRaw      = read(M('app.js'));
const pluginsIdx    = stripComments(read(M('plugins', 'index.js')));
const adminDataRaw  = read(M('pages', 'admin', 'admin-data.js'));
const commandsJsRaw = read(M('pages', 'commands', 'commands.js'));
const chDataRaw     = read(M('pages', 'channel', 'channel-data.js'));
const chJsRaw       = read(M('pages', 'channel', 'channel.js'));
const chWxmlRaw     = read(M('pages', 'channel', 'channel.wxml'));
const mockDemoRaw   = read(M('mockdemo', 'mock-demo.js'));
const mockBuiltinA  = stripComments(read(M('mockdemo', 'mock-builtin.js')));
const mockBuiltinB  = stripComments(read(M('pages', 'commands', 'mock-builtin.js')));

const appJs       = stripComments(appJsRaw);
const adminData   = stripComments(adminDataRaw);
const commandsJs  = stripComments(commandsJsRaw);
const chData      = stripComments(chDataRaw);
const chJs        = stripComments(chJsRaw);
const chWxml      = stripWxmlComments(chWxmlRaw);
const mockDemo    = stripComments(mockDemoRaw);

/** app.json 里所有已注册页面（主包 + 分包 root/pages 拼全） */
function registeredPages() {
  let cfg = null;
  try { cfg = JSON.parse(appJson); } catch (e) { return new Set(); }
  const set = new Set();
  (cfg.pages || []).forEach(p => set.add(p));
  (cfg.subPackages || cfg.subpackages || []).forEach(sp => {
    (sp.pages || []).forEach(p => set.add(sp.root + '/' + p));
  });
  return set;
}
const REG_PAGES = registeredPages();
/** 已注册页面的自证项：提取失败会自己先红，而不是恒绿 */
check(
  'I0 已注册页面集合可解析且数量 > 20（自证：提取器没坏）',
  REG_PAGES.size > 20,
  'app.json 解析失败或 pages 为空 ⇒ 后面所有「未注册」断言都会假绿'
);

const PAGES_GONE = [
  { dir: ['pages', 'questionbox'], re: /questionbox/, label: '匿名提问箱' },
  { dir: ['pages', 'publish'],     re: /pages\/publish/, label: '内容发布' },
  { dir: ['pages', 'community'],   re: /pages\/community/, label: '同城生活' },
];
PAGES_GONE.forEach(p => {
  check(`I1·${p.label} 页面目录已删除（${p.dir.join('/')}）`, !exists(M(...p.dir)), '审核工具遍历已注册页面 ⇒ 目录在就有被注册回去的风险');
  check(`I2·${p.label} app.json 无任何注册（含分包 root+pages）`,
    ![...REG_PAGES].some(pg => p.re.test(pg)) && !new RegExp(`"root":\\s*"${p.dir.join('/').replace(/\//g, '\\/')}"`).test(appJson),
    '注册着就能被审核工具直接打开');
  check(`I3·${p.label} 全仓 wxml/js 不再导航到该页（注释外）`,
    !p.re.test(stripComments(read(M('app.js')))) && !p.re.test(stripComments(read(M('utils', 'slices-manifest.js')))),
    '残留 navigateTo / 插片 entry ⇒ 点进去白屏或又露出违规页');
});

/* ── I4 插片清单 ── */
['questionbox', 'publish', 'community'].forEach(id => {
  check(`I4 插片清单无 id:'${id}'`, !new RegExp(`id:\\s*'${id}'`).test(slices), '插片中心仍会列出已下架功能');
});
check(
  'I5 插片清单 channel 已改名「频道管理」且 desc 不再提发帖/论坛',
  /id:\s*'channel'[^}]*name:\s*'频道管理'/.test(slices) && !/id:\s*'channel'[^}]*(发帖|论坛)/.test(slices),
  '插片中心卡片是审核员第一眼看到的东西'
);
check(
  'I6 app.js 主导航无 community 项，且 channel 名为「频道管理」而非「论坛频道」',
  !/key:\s*'community'/.test(appJs) && /key:\s*'channel'[^}]*name:\s*'频道管理'/.test(appJs) && !/论坛频道/.test(appJs),
  '导航项残留 ⇒ 顶部直接露出违规入口'
);

/* ── I7 utils/api.js 无 post 常量/路由/导出 ── */
check('I7 utils/api.js 不再有 post 常量 / post 路由 / post 导出',
  !/const\s+post\s*=/.test(apiCode) && !/'post\//.test(apiCode) && !/[\s,{]post\s*,/.test(apiCode),
  '导出残留 ⇒ 其他页还能偷偷调起已删功能');

/* ── I8 插件注册表 + 模块筛选 ── */
check('I8 plugins/index.js 不再注册 community 插件', !/community/.test(pluginsIdx), '插件卡片会在插片中心展示给审核员');
check('I9 admin-data.js / commands.js 模块筛选无 community 项',
  !/value:\s*'community'/.test(adminData) && !/value:\s*'community'/.test(commandsJs),
  '筛选下拉残留 ⇒ 还能按已删模块过滤出命令');
check('I10 admin.js 模块名映射无「同城本地生活」，且「频道论坛管理」已改名',
  !/同城本地生活/.test(stripComments(read(M('pages', 'admin', 'admin.js')))) &&
  !/频道论坛管理/.test(stripComments(read(M('pages', 'admin', 'admin.js')))),
  '映射残留 ⇒ 解析出的 module 值指向已删模块');

/* ── I11 命令库镜像：community 模块 / 帖子命令 / 同城文案 ── */
// 🚨 用 vm 真取出模块表再断言：正则写法一旦写错，否定断言会**恒绿**（假绿），
//    故这里先自证「取到了 8 个模块」，再逐个断言。
const mirrorSandbox = { module: { exports: {} } };
vm.runInNewContext(cmdMirrorRaw, mirrorSandbox);
const MIRROR_MODULES = mirrorSandbox.module.exports;
check('I11a 命令库镜像可解析且模块数 = 8（自证：提取器没坏）',
  Array.isArray(MIRROR_MODULES) && MIRROR_MODULES.length === 8,
  '解析失败 ⇒ 后面所有「无某模块」断言都会假绿');
check('I11 命令库镜像无 community 模块',
  Array.isArray(MIRROR_MODULES) && !MIRROR_MODULES.some(m => m.id === 'community'),
  '模块残留 ⇒ 命令库页直接列出违规命令');
const chMod = Array.isArray(MIRROR_MODULES) ? MIRROR_MODULES.find(m => m.id === 'channel') : null;
check('I12 命令库镜像 channel 模块已改名「频道管理」',
  !!chMod && chMod.name === '频道管理' && !/论坛/.test(chMod.name + '|' + (chMod.desc || '')),
  '模块名残留「论坛」字样 ⇒ 命令库页仍像论坛功能');
const FORUM_CMDS = ['发帖', '删帖', '改帖', '查帖', '搜帖', '评论', '精华', '取消精华', '置顶', '取消置顶', '喜欢', '点赞', '推精华', '搜内容'];
const forumLeft = FORUM_CMDS.filter(c => new RegExp(`"name":\\s*"${c}"`).test(cmdMirror));
check('I13 命令库镜像无帖子类命令（发帖/删帖/评论/精华…）', forumLeft.length === 0,
  '残留：' + forumLeft.join('/') + '（命令库管理页会列出来 ⇒ 违规内容仍在小程序内可见）');
['同城', '二手', '搭子', '外卖', '交友'].forEach(w => {
  check(`I14 命令库镜像整份无「${w}」`, !new RegExp(w).test(cmdMirror), '镜像会被同步到云端并在群里显示 ⇒ 违规内容必须清零');
});

/* ── I15~I20 频道页「论坛帖子 / 频道私信」：2026-10-22 起改为「受控存在」新契约 ──
   🚨 口径变更留痕（必读，否则以后会有人以为这几条被悄悄改松了）：
      2026-10-12 第三次拒审（2.1 社交-笔记 / 个人主体未开放类目）后，本区原本断言「频道页零残留」：
      Tab 不许有 forum、方法不许存在、data 不许有帖子字段。
      2026-10-22 经主人 **明确决定恢复**帖子能力，并新增频道私信 DMS，
      故断言口径由「守住没有」改为「守住接得对」：
        ① Tab 完整（forum + dms 都在）且总数是 3 的整数倍（.tab-grid 三列，禁半行孤钮）
        ② 帖子五方法必须真定义，五个官方 op 必须真调用，且一律落在 channel/post_op（不自造路由）
        ③ WXML 绑定的帖子/私信方法必须都在 JS 有定义（双向锁，防「点了没反应」）
        ④ data 初值必须安全（threadList 空数组 / threadDetail null / 私信 ID 空串）
        ⑤ 回帖只许走 op=reply（op=comment 本应用未授权，调用必报 11253）
        ⑥ 私信三段 op（create/send/recall）齐全且全走 channel/dms_op
      ⚠️ 合规风险提示：恢复后 2.1「社交-笔记」拒审风险重新存在，提交审核前请复核。 */
const tabBlock = (chData.match(/tabList:\s*\[([\s\S]*?)\n\s*\],/) || [null, ''])[1] || '';
const tabKeys = [];
{
  const re = /key:\s*'([a-z_]+)'/g;
  let m;
  while ((m = re.exec(tabBlock)) !== null) tabKeys.push(m[1]);
}
check('I15a channel-data.js 的 tabList 含 forum 与 dms',
  tabKeys.indexOf('forum') >= 0 && tabKeys.indexOf('dms') >= 0,
  '当前 Tab：' + tabKeys.join('/'));
check('I15b tabList 数量是 3 的整数倍（.tab-grid 三列，禁半行孤钮）',
  tabKeys.length > 0 && tabKeys.length % 3 === 0,
  '数量 ' + tabKeys.length + ' ⇒ 末行落 ' + (tabKeys.length % 3) + ' 个孤钮');
check('I16 channel.wxml 有 activeTab===\'forum\' 与 \'dms\' 两个区块',
  /activeTab==='forum'/.test(chWxml) && /activeTab==='dms'/.test(chWxml),
  '区块缺失 ⇒ Tab 点了是空白页');

const POST_METHODS = ['loadThreads', 'openThread', 'submitThread', 'deleteThread', 'submitThreadReply'];
const postMissing = POST_METHODS.filter((m) => !new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + m + '\\s*\\(').test(chJs));
check('I17a channel.js 帖子五方法齐备（列表/详情/发帖/删帖/回帖）', postMissing.length === 0,
  '未定义：' + postMissing.join('/'));
const POST_OPS = ['thread_list', 'get', 'create', 'delete_thread', 'reply'];
const opMissing = POST_OPS.filter((o) => !new RegExp("op:\\s*'" + o + "'").test(chJs));
check('I17b 五个官方 op 都被真实调用（thread_list/get/create/delete_thread/reply）', opMissing.length === 0,
  '未调用：' + opMissing.join('/'));
check('I17c 帖子调用一律走 channel/post_op（不得自造路由）',
  /channel\/post_op/.test(chJs) && !/channel\/(thread|forum)_op/.test(chJs),
  '出现了非官方路由名');
check('I17d 回帖只用 op=reply —— 绝不调用未授权的 op=comment（必报 11253）',
  !/op:\s*'comment'/.test(chJs),
  '出现 op=comment ⇒ 该接口不在本应用可用清单内，必失败');

// 双向锁：wxml 里 bind/catch 到的帖子·私信方法，必须都在 js 里有定义
const boundFns = [];
{
  const re = /(?:bind|catch)(?:tap|change|input)="([A-Za-z_][A-Za-z0-9_]*)"/g;
  const kw = /^(loadThreads|openThread|hideThreadDetail|onThreadFmt|submitThread|deleteThread|submitThreadReply|createDms|sendDms|recallDms)$/;
  let m;
  while ((m = re.exec(chWxml)) !== null) if (kw.test(m[1])) boundFns.push(m[1]);
}
const uniqBound = Array.from(new Set(boundFns));
const undefBound = uniqBound.filter(
  (f) => !new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + f + '\\s*\\(').test(chJs));
check('I18 帖子/私信相关绑定方法全部在 JS 有定义（' + uniqBound.length + ' 个）',
  uniqBound.length > 0 && undefBound.length === 0,
  undefBound.length ? '未定义：' + undefBound.join('/') : 'WXML 未绑定任何帖子方法');
check('I19 channel.json 标题为「频道管理」',
  /"navigationBarTitleText":\s*"频道管理"/.test(read(M('pages', 'channel', 'channel.json'))) &&
  !/论坛频道/.test(read(M('pages', 'channel', 'channel.json'))),
  '导航栏标题是审核工具截图的第一眼');
check('I20a data 帖子初值安全（threadList 空数组 / threadDetail null）',
  /threadList:\s*\[\]/.test(chData) && /threadDetail:\s*null/.test(chData),
  '初值带脏数据 ⇒ 首屏直接渲染出上个账号的帖子');
check('I20b data 私信初值安全（dmsGuildId / dmsMessageId 均空串）',
  /dmsGuildId:\s*''/.test(chData) && /dmsMessageId:\s*''/.test(chData),
  '私信会话 ID 残留 ⇒ 会拿旧会话发消息（发错人）');
check('I20c 私信三方法齐备（建会话/发送/撤回）',
  ['createDms', 'sendDms', 'recallDms'].every((m) => new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + m + '\\s*\\(').test(chJs)),
  '缺方法');
check('I20d 私信三段 op 齐全且走 channel/dms_op',
  /channel\/dms_op/.test(chJs) &&
  ['create', 'send', 'recall'].every((o) => new RegExp("op:\\s*'" + o + "'").test(chJs)),
  '私信 op 未接通');

/* ── I21 两份 mock-builtin 副本：无 community 模块 / 无帖子命令 ── */
[['mockdemo', mockBuiltinA], ['pages/commands', mockBuiltinB]].forEach(([who, src]) => {
  check(`I21 ${who}/mock-builtin.js 无 community 模块`, !/id:\s*'community'/.test(src), '演示态命令目录会渲染到命令库页');
  check(`I22 ${who}/mock-builtin.js 无帖子类命令`, !/name:\s*'(发帖|删帖|改帖|查帖|搜帖|评论|精华|置顶)'/.test(src), '演示态会把它列给审核员');
  check(`I23 ${who}/mock-builtin.js 无同城/二手/搭子/外卖/交友`, !/同城|二手|搭子|外卖|交友/.test(src), '演示态残留违规字样');
});

/* ── I24 mockdemo 演示态：打赏/转账/红包/悬赏 能力已摘除（原「已知残留」已清理）── */
check('I24 mockdemo/mock-demo.js 演示态无「打赏/转账/红包/悬赏」能力（注释外）',
  !/打赏|转账|红包|悬赏/.test(mockDemo),
  '演示态虽只在离线模式下载，但审核工具可能遍历该分包');
check('I25 mockdemo/mock-demo.js 不再有 tip/tip 等已下架路由',
  !/case\s*'tip\/(tip|transfer|sendRedpacket|grabRedpacket|createBounty|takeBounty)'/.test(mockDemo),
  '路由残留 ⇒ 演示态仍能调起已下架能力');

/* ── I26 「树洞 / 漂流瓶 / 匿名倾诉」命令（3.1 匿名社交 + 2.1 UGC）── */
// 2026-10-12 补：整份守卫跑绿之后才发现这条命令还活着 —— 它别名里带「匿名倾诉」，
// 但既不是表里的 `anonymous` 也不是 `topic`，TOOLS 表覆盖不到 ⇒ 必须单独封。
const ANON_CMDS = ['树洞', '漂流瓶', '匿名倾诉'];
const anonLeft = ANON_CMDS.filter(c => new RegExp(`"name":\\s*"${c}"|"${c}"`).test(cmdMirror));
check('I26 命令库镜像无「树洞 / 漂流瓶 / 匿名倾诉」命令', anonLeft.length === 0,
  '残留：' + anonLeft.join('/') + '（匿名把用户自发内容发到群 ⇒ 同时命中 3.1 与 2.1）');

/* ── I27 mockdemo 演示态：community 条目清零 ── */
check('I27 mockdemo/mock-demo.js 无 community 模块条目（modules / tp_community / categories）',
  !/tp_community|id:\s*'community'|name:\s*'同城本地生活'/.test(mockDemo),
  '演示态「插件市场」会把「同城本地生活（49 条）」列给审核员');
check('I27b mockdemo/mock-demo.js thirdParty 计数与条目数一致（4）',
  /totalThirdParty:\s*4,/.test(mockDemo), '删了条目却没改计数 ⇒ 演示态列表空一格');

/* ── I28 daily-modules.js：「内容发布」字样清零 ── */
const dailyMods = stripComments(read(M('data', 'daily-modules.js')));
check('I28 data/daily-modules.js 无「内容发布」字样（注释外）', !/内容发布/.test(dailyMods),
  '存量任务的源标签会渲染到定时任务页 ⇒ 标签里不能带已下架功能名');
check('I28b daily-modules.js 仍保留 post 的可读回退（隐藏≠移除，不许显示裸 key）',
  /post:\s*'[^']+'/.test(dailyMods) && !/post:\s*'post'/.test(dailyMods),
  '删了回退 ⇒ 存量 post 任务会显示裸 key「post」');

/* ── I29 兜底：全仓剥离注释后零违规词（防「表外漏网」）── */
// 🚨 前两轮都是「守卫全绿之后又发现活代码残留」（tp_community / 树洞），
//    根因是断言只覆盖 TOOLS 表里登记过的名字。这里补一张**全仓兜底网**：
//    不看名单，直接扫所有 .js/.wxml/.json 的注释外正文。
// ⚠️ 不含「论坛 / 匿名」：论坛=QQ 官方子频道类型名（CT_FORUM=10007，删了破坏类型显示）；
//    匿名=昵称缺失时的占位文案（「匿名成员」），与匿名社交无关。
const BANNED_WORDS = ['提问箱', '内容发布', '同城', '二手', '交友', '搭子', '外卖',
  '红包', '打赏', '悬赏', '悄悄话', '树洞', '漂流瓶', '匿名倾诉', '发帖', '回帖'];
// ⭐ 白名单：**必须逐条写清理由**，否则这条兜底网会被无限放宽到失效。
//   这里只放行「QQ 官方子频道类型 10007（论坛）」的显示文案 —— 它是平台既有的类型名，
//   不是本小程序提供的发帖功能；真正的「发帖/帖子」能力仍由 I13 / I15~I20 单独锁死。
const ALLOWED_PHRASES = [
  { re: /'论坛·发帖'/g, why: 'QQ 官方子频道类型 10007 的显示名（targets.js / tasks.js / push / linkparser）' },
  { re: /论坛子频道发帖/g, why: 'tasks.js CHAN_TIP 解释 QQ 推送按子频道类型分派' },
];
function walk(dir, acc) {
  for (const f of fs.readdirSync(dir)) {
    if (f === 'node_modules' || f === '.git') continue;
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(js|wxml|json)$/.test(f)) acc.push(p);
  }
  return acc;
}
const allFiles = walk(M('.'), []);
const wordHits = {};
for (const f of allFiles) {
  let src = /\.(wxml)$/.test(f)
    ? stripWxmlComments(stripComments(fs.readFileSync(f, 'utf8')))
    : stripComments(fs.readFileSync(f, 'utf8'));
  for (const a of ALLOWED_PHRASES) src = src.replace(a.re, '');
  // 2026-10-22：频道页论坛帖子能力经主人**明确决定恢复** ⇒ 仅对这三个文件放行「发帖 / 回帖」两词
  // （它们必须出现在 UI 文案与调用注释里）。其余文件仍按 BANNED_WORDS 全量拦截，
  // 兜底网不被整体放宽；真正的接线正确性由 I15~I20 的「受控存在」断言负责。
  const relFile = path.relative(M('.'), f).split(path.sep).join('/');
  if (relFile === 'pages/channel/channel.js' ||
      relFile === 'pages/channel/channel.wxml' ||
      relFile === 'pages/channel/channel-data.js') {
    src = src.split('发帖').join('').split('回帖').join('');
  }
  for (const w of BANNED_WORDS) {
    const n = src.split(w).length - 1;
    if (n) (wordHits[w] = wordHits[w] || []).push(path.relative(M('.'), f) + '(' + n + ')');
  }
}
const hitWords = Object.keys(wordHits);
check('I29 全仓（含 mockdemo）剥离注释后零违规词：' + BANNED_WORDS.join('/'),
  hitWords.length === 0,
  '残留：' + hitWords.map(w => w + '→' + wordHits[w].join(',')).join('；') +
  '（⚠️ 若确实是必要文案，改文案而不是放宽这条断言）');
check('I29a 兜底扫描器自证：扫到的文件数 > 200', allFiles.length > 200,
  '只扫到 ' + allFiles.length + ' 个文件 ⇒ 遍历失败，I29 会假绿');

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
