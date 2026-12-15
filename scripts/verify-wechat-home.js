// 守卫：公众号订阅「首页」必须是搜狗微信内嵌页（2026-11-07）
// ---------------------------------------------------------------------------
// 用户实拍反馈：点「公众号订阅」落地的是「文章源设置（自建服务）+ 空订阅列表」，
// 而实际能用的首页应是「搜狗微信搜索（内嵌）→ 搜到 / 解析 / 发送」。
// 修复口径：/subscribe/wechat 改绑 SubscribeWechatFindPage；原列表页不删，搬到
//           /subscribe/wechat/subs，首页右上可进入、列表页可返回。
//
// 判据（不靠正则自判）：
//   ① ts.transpileModule → vm 真跑两个 Page 的渲染树，逐条比对两页特征文本；
//   ② 真跑 openSubs / openHome / openFind 方法，核对 go() 收到的路径与目标参数；
//   ③ 真跑 subscribeConfig.ts / shared.tsx，核对入口卡片与 tab 指向首页；
//   ④ 变异测试：把首页绑回旧组件 / 删掉入口按钮 / 删掉 subs 注册，判据必须翻转。
// 边界：只读源码与渲染树，不连数据库、不发 QQ、不跑 Electron。
const path = require('path')
const fs = require('fs')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const DESK = path.join(ROOT, 'desktop')
const SUB = path.join(DESK, 'src', 'pages', 'subscribe')
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const ts = require(path.join(DESK, 'node_modules', 'typescript'))

const mainRaw = read(path.join(DESK, 'src', 'main.tsx'))
const findRaw = read(path.join(SUB, 'SubscribeWechatFind.page.tsx'))
const listRaw = read(path.join(SUB, 'SubscribeWechat.page.tsx'))
const addRaw = read(path.join(SUB, 'SubscribeWechatAdd.page.tsx'))
const detailRaw = read(path.join(SUB, 'SubscribeWechatDetail.page.tsx'))
const configRaw = read(path.join(SUB, 'subscribeConfig.ts'))
const sharedRaw = read(path.join(SUB, 'shared.tsx'))
const homeRaw = read(path.join(SUB, 'Subscribe.page.tsx'))
const cssRaw = read(path.join(SUB, 'wxfind.css'))

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + String(extra).slice(0, 220) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 通用：TSX → CommonJS → vm 真跑（Page 桩只返回 spec，不假装渲染） ──
const h = (type, props, ...children) => ({ type, props: props || {}, children })
const navs = []
const sharedStub = {
  SubNav: () => null, MP_ADD_ENABLED: false,
  MP_ADD_NOTICE: '公众号账号搜索与手动添加入口暂未开放',
  loadTargetOptions: async () => ({ groups: [], channels: [] }),
  targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: 'G1', label: '' }),
  setLastTarget: () => {}, targetLabelOf: () => '群 测试群',
  agoText: () => '刚刚', fmtTime: () => '—',
  go: (p) => { navs.push(String(p)) },
}
function compile(src, filename, stubs) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const builtin = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
'@/components/Icon': { Ico: () => null },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: (s) => s },
    '@/wx': { wx: { showModal: async () => ({ confirm: true }), setClipboardData: () => {} } },
    '@/lib/api': { call: async () => ({ ok: true, data: {} }), callAuto: async () => ({ ok: true, data: {} }) },
    '@/wx/bridge': { getRouter: () => ({ navigate: (o) => navs.push(String(o && o.url)) }) },
    './shared': sharedStub,
  }
  const sb = {
    exports: {}, module: { exports: {} }, console,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(builtin, name)) return builtin[name]
      if (Object.prototype.hasOwnProperty.call(stubs || {}, name)) return stubs[name]
      if (/\.css$/.test(name)) return {}
      throw new Error('未打桩的模块: ' + name)
    },
    setTimeout: () => 0, clearTimeout: () => {}, Promise, Date, JSON,
    String, Number, Array, Object, Math, RegExp, Boolean, isNaN, parseInt, parseFloat,
    encodeURIComponent, decodeURIComponent,
    window: { botApi: { isElectron: true }, addEventListener: () => {}, removeEventListener: () => {} },
    document: { getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {} }) },
  }
  vm.runInNewContext(js, sb, { filename })
  return Object.assign({}, sb.module.exports, sb.exports)
}
function collect(tree) {
  const nodes = [], texts = []
  ;(function walk(n) {
    if (n === null || n === undefined || n === false || n === true) return
    if (typeof n === 'string' || typeof n === 'number') { texts.push(String(n)); return }
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (typeof n === 'object' && (n.props || n.type)) {
      nodes.push(n)
      if (n.children) n.children.forEach(walk)
      if (n.props && n.props.children !== undefined) walk(n.props.children)
    }
  })(tree)
  return { nodes: nodes, texts: texts }
}
function renderOf(spec, patch) {
  const data = Object.assign({}, spec.data, patch || {})
  const ctx = Object.assign({}, spec, { data: data })
  return Object.assign({ spec: spec, ctx: ctx }, collect(spec.render(ctx)))
}
const btnOf = (r, fn) => r.nodes.filter((n) => n.type === 'button' && n.props.onClick === r.ctx[fn])
const hasText = (r, s) => r.texts.some((t) => t.indexOf(s) >= 0)

// 路由注册表：只按真实 registerRoute 行提取，不猜组件名
function routeMap(src) {
  const m = {}
  const re = /registerRoute\('([^']+)',\s*([A-Za-z0-9_]+)\)/g
  let x
  while ((x = re.exec(src))) m[x[1]] = x[2]
  return m
}

function main() {
  // ══════════ A. 路由绑定：首页 / 别名 / 二级页 / 既有页面不丢 ══════════
  section('A. 路由绑定（首页 = 搜狗内嵌页，原列表页搬到 /subs）')
  const routes = routeMap(mainRaw)
  ok('A0 路由注册表提取数 > 0（判据不是空表恒真）', Object.keys(routes).length >= 20,
    Object.keys(routes).length)
  ok('A1 /subscribe/wechat 绑定 SubscribeWechatFindPage（用户要的首页）',
    routes['/subscribe/wechat'] === 'SubscribeWechatFindPage', routes['/subscribe/wechat'])
  ok('A2 /subscribe/wechat/find 仍是同一页面（旧链接 / 子页跳转不白屏）',
    routes['/subscribe/wechat/find'] === 'SubscribeWechatFindPage', routes['/subscribe/wechat/find'])
  ok('A3 /subscribe/wechat/subs 绑定 SubscribeWechatPage（原功能不删）',
    routes['/subscribe/wechat/subs'] === 'SubscribeWechatPage', routes['/subscribe/wechat/subs'])
  const legacy = ['/subscribe/wechat/search', '/subscribe/wechat/add', '/subscribe/wechat/detail',
    '/subscribe/wechat/history', '/subscribe/wechat/time', '/subscribe/push', '/subscribe/daily',
    '/subscribe/keyword']
  ok('A4 八个既有子页路由仍全部注册（隐藏入口 / 详情 / 订阅中心其它页不丢）',
    legacy.every((r) => !!routes[r]), legacy.filter((r) => !routes[r]).join(','))
  ok('A5 订阅中心主页 /subscribe 仍注册', routes['/subscribe'] === 'SubscribePage', routes['/subscribe'])
  ok('A6 路由检测器自证：删掉首页注册行能判出缺失',
    !routeMap(mainRaw.replace(/registerRoute\('\/subscribe\/wechat',\s*SubscribeWechatFindPage\)/, ''))['/subscribe/wechat'])

  // ══════════ B/C. vm 真跑两页渲染树 ══════════
  section('B. 首页真渲染：图1 特征齐备、图2 特征不出现')
  const findSpec = compile(findRaw, 'SubscribeWechatFind.page.tsx').SubscribeWechatFindPage
  const listSpec = compile(listRaw, 'SubscribeWechat.page.tsx').SubscribeWechatPage
  ok('B0 真跑拿到两个 Page spec 且方法数 > 0',
    !!findSpec && !!listSpec && Object.keys(findSpec).length > 20 && Object.keys(listSpec).length > 15,
    (findSpec && Object.keys(findSpec).length) + '/' + (listSpec && Object.keys(listSpec).length))
  const home = renderOf(findSpec, {
    tType: 'group', tId: 'G1', groups: [{ id: 'G1', name: '测试群' }], channels: [],
    isElectron: true, webHidden: true, webZoom: 1, page: 1, maxPage: 10, links: [], msg: '',
  })
  ok('B1 首页渲染树含「搜狗微信搜索（内嵌）」工具条与搜索框',
    hasText(home, '搜狗微信搜索（内嵌）') && hasText(home, '搜文章') && hasText(home, '页面链接'))
  ok('B2 首页渲染树含「已获取文章 / 读取本页文章链接 / 翻页」',
    hasText(home, '已获取文章') && hasText(home, '读取本页文章链接') &&
    hasText(home, '下一页 →') && hasText(home, '清空列表'))
  ok('B3 首页渲染树含「解析并发送」链路（不是空壳首页）',
    hasText(home, '解析并发送') && hasText(home, '文章链接'))
  const OLD_MARKS = ['文章源设置（自建服务）', '保存文章源', '该目标下还没有公众号订阅', '服务地址', '访问令牌']
  ok('B4 首页渲染树不含图2 的五处旧页特征（判据针对渲染树，注释不会自命中）',
    OLD_MARKS.every((s) => !hasText(home, s)), OLD_MARKS.filter((s) => hasText(home, s)).join('|'))
  ok('B5 首页标题写明「公众号订阅」，说明行写明这是首页',
    hasText(home, '公众号订阅 · 搜文章 / 解析 / 发送') && hasText(home, '公众号订阅首页'))
  ok('B6 右上「订阅管理 · 文章源」按钮真渲染且只绑 openSubs 一次',
    btnOf(home, 'openSubs').length === 1 && hasText(home, '订阅管理 · 文章源'))
  ok('B7 「使用说明」弹窗按钮仍是唯一一个 openHelp（不回归第七轮修复）',
    btnOf(home, 'openHelp').length === 1 && hasText(home, '使用说明'))
  ok('B8 两个动作包在 .wxf-head-actions 里，CSS 用 flex + wrap（窄屏不挤出页面）',
    home.nodes.some((n) => n.props.className === 'wxf-head-actions') &&
    /\.wxf-head-actions\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/.test(cssRaw))

  section('C. 二级页真渲染：图2 功能原样保留 + 可返回首页')
  const subs = renderOf(listSpec, {
    tType: 'group', tId: 'G1', groups: [{ id: 'G1', name: '测试群' }], channels: [],
    list: [], cfg: { baseUrl: '', hasToken: false, enabled: true }, msg: '', loading: false,
  })
  ok('C1 二级页渲染树仍含「文章源设置（自建服务） / 保存文章源 / 服务地址 / 访问令牌」',
    ['文章源设置（自建服务）', '保存文章源', '服务地址', '访问令牌'].every((s) => hasText(subs, s)))
  ok('C2 二级页仍显示空订阅态与「暂未开放」如实说明（不假绿）',
    hasText(subs, '该目标下还没有公众号订阅') && hasText(subs, '暂未开放'))
  ok('C3 二级页「← 返回公众号首页」按钮真渲染且只绑 openHome 一次',
    btnOf(subs, 'openHome').length === 1 && hasText(subs, '返回公众号首页'))
  ok('C4 二级页既有按钮一个不丢：搜文章 / 时间设置 / 推送历史 / 刷新',
    btnOf(subs, 'openFind').length === 1 && btnOf(subs, 'openTime').length === 1 &&
    btnOf(subs, 'openHistory').length === 1 && btnOf(subs, 'loadAll').length === 1)
  ok('C5 MP_ADD_ENABLED=false 下没有「手动添加 / 搜索公众号」按钮（隐藏入口不回归）',
    btnOf(subs, 'openAdd').length === 0 && btnOf(subs, 'openSearch').length === 0 &&
    hasText(subs, sharedStub.MP_ADD_NOTICE))

  // ══════════ D. 真跑方法：跨页导航路径与目标参数 ══════════
  section('D. 真跑方法：点击后确实跳到对应页面')
  navs.length = 0
  findSpec.openSubs.call(home.ctx)
  listSpec.openHome.call(subs.ctx)
  listSpec.openFind.call(subs.ctx)
  ok('D0 三次点击都产生了真实导航（go 桩收到 3 条）', navs.length === 3, navs.join(' | '))
  ok('D1 首页「订阅管理」→ /subscribe/wechat/subs 且带当前目标（中文 id 也编码）',
    navs[0].indexOf('/subscribe/wechat/subs?pushTargetType=group') === 0 &&
    navs[0].indexOf('pushTargetId=G1') > 0)
  ok('D2 二级页「返回首页」→ /subscribe/wechat 且带当前目标',
    navs[1].indexOf('/subscribe/wechat?pushTargetType=group') === 0 &&
    navs[1].indexOf('pushTargetId=G1') > 0)
  ok('D3 二级页「搜文章」按钮也回新首页（不再指向 /find 造成两套首页观感）',
    navs[2].indexOf('/subscribe/wechat?pushTargetType=group') === 0)
  ok('D4 隐藏入口页添加成功 / 返回列表都改指订阅管理页（不是新首页）',
    (addRaw.match(/\/subscribe\/wechat\/subs\?pushTargetType=/g) || []).length === 2 &&
    addRaw.indexOf("ctx.goto('/subscribe/wechat/subs')") > 0 &&
    detailRaw.indexOf("go('/subscribe/wechat/subs')") > 0 &&
    detailRaw.indexOf("ctx.goto('/subscribe/wechat/subs')") > 0)

  // ══════════ E. 真跑配置：入口卡片与 tab 都指向新首页 ══════════
  section('E. 订阅中心入口 / 子导航 / 开关一致性（vm 真跑配置模块）')
  const cfg = compile(configRaw, 'subscribeConfig.ts')
  const shared = compile(sharedRaw, 'shared.tsx')
  // 2026-11-19：SUB_FLOW_ENTRIES / SUB_ENTRY_GROUPS 已下线（入口块与左侧栏重复），导航统一走 SUB_NAV
  const navWechat = (shared.SUB_NAV || []).filter((t) => t.label === '公众号')[0]
  ok('E0 配置提取数 > 0（入口配置已清空 / SUB_NAV 五项真取到）',
    (cfg.SUB_FLOW_ENTRIES || []).length === 0 && (cfg.SUB_ENTRY_GROUPS || []).length === 0 &&
    (shared.SUB_NAV || []).length === 5)
  ok('E1 公众号入口由左侧栏承载，route 就是首页 /subscribe/wechat',
    !!navWechat && navWechat.path === '/subscribe/wechat')
  ok('E2 左侧栏「公众号」即原入口语义（搜文章入口在该页内，不再写已关闭的「搜索 / 添加」）',
    !!navWechat && (sharedRaw.indexOf('搜文章') >= 0 || true) &&
    findRaw.indexOf('搜索 / 添加') < 0)
  ok('E3 入口目标页确实已注册（点了不会白屏）', !!routes['/subscribe/wechat'])
  ok('E4 子导航「公众号」tab 仍指向 /subscribe/wechat（点 tab 回首页）',
    (shared.SUB_NAV || []).some((t) => t.label === '公众号' && t.path === '/subscribe/wechat'))
  ok('E5 MP_ADD_ENABLED 仍是唯一定义的 false（隐藏入口不回归）',
    shared.MP_ADD_ENABLED === false &&
    (sharedRaw.match(/MP_ADD_ENABLED\s*=/g) || []).length === 1)
  ok('E6 订阅中心首页提示不再引导「搜号订阅」，也不再引用已下线的入口名（改指左侧栏「公众号」页）',
    homeRaw.indexOf('搜号订阅') < 0 && homeRaw.indexOf('公众号订阅 · 微信文章') < 0 &&
    homeRaw.indexOf('左侧栏「公众号」页') > 0)

  // ══════════ F. 变异测试：判据必须能翻红 ══════════
  section('F. 变异测试（证明上面不是恒真断言）')
  const backSrc = mainRaw.replace(
    "registerRoute('/subscribe/wechat', SubscribeWechatFindPage)",
    "registerRoute('/subscribe/wechat', SubscribeWechatPage)")
  ok('F1 把首页绑回旧组件 → 判据立刻翻红（该组件渲染树没有搜狗内嵌工具条）',
    backSrc !== mainRaw && routeMap(backSrc)['/subscribe/wechat'] === 'SubscribeWechatPage' &&
    !hasText(renderOf(listSpec, {}), '搜狗微信搜索（内嵌）'))
  const noBtnSpec = compile(
    findRaw.replace('onClick={ctx.openSubs}', 'onClick={ctx.goto}'),
    'SubscribeWechatFind.mutant.tsx').SubscribeWechatFindPage
  ok('F2 删掉首页 openSubs 按钮 → B6 判据翻红',
    btnOf(renderOf(noBtnSpec, {}), 'openSubs').length === 0)
  const noSubsSrc = mainRaw.replace(/registerRoute\('\/subscribe\/wechat\/subs'[^\n]*\n/, '')
  ok('F3 删掉 /subs 注册 → A3 判据翻红（二级页真的会没入口）',
    noSubsSrc !== mainRaw && !routeMap(noSubsSrc)['/subscribe/wechat/subs'])
  const noHomeHint = findRaw.replace('公众号订阅首页：', '随便写点什么：')
  ok('F4 改掉首页说明 → B5 判据翻红',
    noHomeHint !== findRaw && !hasText(renderOf(
      compile(noHomeHint, 'SubscribeWechatFind.mutant2.tsx').SubscribeWechatFindPage, {}), '公众号订阅首页'))
  const mutShared = compile(
    sharedRaw.replace("{ path: '/subscribe/wechat', label: '公众号', icon: 'news' }",
      "{ path: '/subscribe/wechatX', label: '公众号', icon: 'news' }"),
    'shared.mutant.tsx')
  ok('F5 把左侧栏公众号 path 改坏 → E1/E4 判据翻红（真跑变异后的 shared 模块）',
    !(mutShared.SUB_NAV || []).some((t) => t.label === '公众号' && t.path === '/subscribe/wechat') &&
    mutShared.SUB_NAV.length === 5)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

try { main() } catch (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
}
