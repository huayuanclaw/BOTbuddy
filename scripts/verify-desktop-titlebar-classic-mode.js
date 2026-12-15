// 守卫：自绘标题栏（菜单与品牌同行）+ 经典/效率模式 + 头像资料卡
// node scripts/verify-desktop-titlebar-classic-mode.js
//
// 现场需求（2026-12-11，用户 9 张截图）：
//   ① 「文件 编辑 视图 窗口 帮助」要放在「BOTbuddy」右边（同一行），标题栏上沿再加一条边框；
//   ② 标题栏要有「切换为经典模式 / 切换为效率模式」按钮：经典模式收起右侧聊天区只留列表；
//   ③ 收起后列表顶部显示用户头像，点头像弹资料卡（形制参照 QQ 机器人资料卡）。
//
// 判据（每条都配变异，去掉实现就必须翻红）：
//   A 模式真源 lib/uiMode.ts —— transpile 后在 vm 里**真跑**（持久化 / 广播 / 非法回默认 / 往返切换）；
//   B 主进程 —— frameless、窗口控制通道、原生菜单弹出、来源校验、最大化状态回推；
//   C preload —— 渲染层拿得到的那几个通道；
//   D 渲染层与样式 —— 菜单文案与 electron/appMenu.js 同源、no-drag、经典模式收起规则、头像资料卡。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ok  ' + name) }
  else { fail++; console.error('  NG  ' + name + (extra ? ' -> ' + extra : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const LIB = path.join(ROOT, 'desktop/src/lib/uiMode.ts')
const libSrc = fs.readFileSync(LIB, 'utf8')
const mainSrc = read('desktop/electron/main.js')
const preloadSrc = read('desktop/electron/preload.js')
const tbSrc = read('desktop/src/layout/TitleBar.tsx')
const cardSrc = read('desktop/src/layout/UserCard.tsx')
const peerCardSrc = read('desktop/src/layout/PeerCard.tsx')
const cardPageSrc = read('desktop/src/pages/card/Card.page.tsx')
const cardCss = read('desktop/src/pages/card/card.css')
const appSrc = read('desktop/src/App.tsx')
const chatSrc = read('desktop/src/pages/c2c/Chat.page.tsx')
const layoutCss = read('desktop/src/layout/layout.css')
const globalCss = read('desktop/src/global.css')
const groupCardSrc = read('desktop/src/layout/GroupCard.tsx')
// 2026-12-12：天气 + 界面风格（T 恤）从标题栏内联实现抽成共用组件（标题栏 / 经典账户区两处挂载）
const headToolsSrc = read('desktop/src/layout/HeadTools.tsx')
const settingsSrc = read('desktop/src/pages/settings/Settings.page.tsx')
const styleLibSrc = read('desktop/src/lib/visualStyle.ts')
// 2026-12-12：登录方式中文标签真源（账户区 / 资料卡 / 个人中心同源）
const loginTypeSrc = read('desktop/src/lib/loginType.ts')
const profileSrc = read('desktop/src/pages/profile/Profile.page.tsx')
const profileSubSrc = read('desktop/src/pages/profile/ProfileSub.page.tsx')
const appMenu = require(path.join(ROOT, 'desktop/electron/appMenu.js'))

const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
function loadModeModule(src) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
  const store = {}
  const dispatched = []
  const sandbox = {
    exports: {},
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null },
      setItem(k, v) { store[k] = String(v) }
    },
    window: { dispatchEvent(e) { dispatched.push(e && e.detail) } },
    CustomEvent: function (type, opt) { this.type = type; this.detail = opt && opt.detail }
  }
  vm.runInNewContext(js, sandbox)
  return { M: sandbox.exports, store, dispatched }
}

// ── A. 模式真源真跑 ──────────────────────────────────────────
section('A. 模式真源（lib/uiMode.ts）真跑')
ok('A0 真源文件存在', libSrc.length > 800)
ok('A1 默认是效率模式', /DEFAULT_UI_MODE:\s*UiMode\s*=\s*'efficiency'/.test(libSrc))
ok('A2 只有两种模式且文案是「效率模式 / 经典模式」',
  /id:\s*'efficiency',\s*name:\s*'效率模式'/.test(libSrc) && /id:\s*'classic',\s*name:\s*'经典模式'/.test(libSrc))
ok('A3 事件名独立于视觉风格事件', /UI_MODE_EVENT\s*=\s*'botbuddy:ui-mode'/.test(libSrc) &&
  !/VISUAL_STYLE_EVENT\s*=\s*'botbuddy:ui-mode'/.test(libSrc))
{
  const { M, store, dispatched } = loadModeModule(libSrc)
  ok('A4 空存储 → efficiency', M.readUiMode() === 'efficiency')
  store[M.UI_MODE_KEY] = 'classic'
  ok('A5 合法偏好回填', M.readUiMode() === 'classic')
  store[M.UI_MODE_KEY] = 'bogus'
  ok('A6 非法偏好回默认（fail-safe）', M.readUiMode() === 'efficiency')

  const r1 = M.applyUiMode('classic')
  ok('A7 切到经典模式 → ok:true / id 正确', r1.ok === true && r1.id === 'classic')
  ok('A8 偏好已落盘', store[M.UI_MODE_KEY] === 'classic')
  ok('A9 事件广播到外壳（App 据此换 class）', dispatched[dispatched.length - 1] === 'classic')

  const r2 = M.toggleUiMode()
  ok('A10 toggle 从经典切回效率（不写死单向）', r2.id === 'efficiency' && store[M.UI_MODE_KEY] === 'efficiency')
  const r3 = M.toggleUiMode()
  ok('A11 toggle 再切回经典', r3.id === 'classic')

  const r4 = M.applyUiMode('nonsense')
  ok('A12 非法切换 → ok:false 且回默认', r4.ok === false && r4.id === 'efficiency')
  ok('A13 非法切换也广播默认（界面与偏好不错位）', dispatched[dispatched.length - 1] === 'efficiency')

  ok('A14 tooltip 说的是「点了会变成什么」',
    M.uiModeTip('efficiency') === '切换为经典模式' && M.uiModeTip('classic') === '切换为效率模式')
  ok('A15 class 名与模式一一对应',
    M.uiModeClass('classic') === 'mode-classic' && M.uiModeClass('efficiency') === 'mode-efficiency')
}

// ── B. 主进程 ────────────────────────────────────────────────
section('B. 主进程：frameless + 窗口控制 + 原生菜单弹出')
const mainWinBody = mainSrc.slice(mainSrc.indexOf('function createMainWindow'), mainSrc.indexOf('function windowAlive'))
ok('B1 主窗口改 frameless（frame: false）', /frame:\s*false/.test(mainWinBody))
ok('B2 最大化状态回推渲染层', /mainWindow\.on\('maximize',\s*pushWinState\)/.test(mainWinBody) &&
  /mainWindow\.on\('unmaximize',\s*pushWinState\)/.test(mainWinBody) && /send\('win\/state'/.test(mainWinBody))
ok('B3 三个窗口控制通道都在主进程实现',
  /ipcMain\.handle\('win\/minimize'/.test(mainSrc) && /ipcMain\.handle\('win\/maximize'/.test(mainSrc) &&
  /ipcMain\.handle\('win\/close'/.test(mainSrc) && /ipcMain\.handle\('win\/state'/.test(mainSrc))
ok('B4 每个窗口通道都校验来源是主窗口', /function fromMainWindow\(event\)/.test(mainSrc) &&
  (mainSrc.match(/if \(!fromMainWindow\(event\)\) return/g) || []).length >= 4)
ok('B5 关闭按钮只关窗口不退出进程（托盘保活能再叫醒）',
  /ipcMain\.handle\('win\/close'[\s\S]{0,260}mainWindow\.close\(\)/.test(mainSrc) &&
  !/ipcMain\.handle\('win\/close'[\s\S]{0,260}app\.quit\(\)/.test(mainSrc))
ok('B6 菜单弹出复用已存在的原生菜单（按一级菜单名取，不自己造模板）',
  /ipcMain\.handle\('menu\/popup'/.test(mainSrc) && /Menu\.getApplicationMenu\(\)/.test(mainSrc) &&
  /menu\.items\.find\(it => it\.label === label\)/.test(mainSrc) && /item\.submenu\.popup\(/.test(mainSrc))
const menuPopupBody = mainSrc.slice(mainSrc.indexOf("ipcMain.handle('menu/popup'"), mainSrc.indexOf("ipcMain.handle('menu/popup'") + 900)
ok('B7 菜单通道不接受渲染层自定义菜单结构（无 buildFromTemplate）', menuPopupBody.indexOf('buildFromTemplate') < 0)
ok('B8 中文应用菜单仍被设置（快捷键与 role 不因 frameless 失效）',
  /Menu\.setApplicationMenu\(buildAppMenu\(\)\)/.test(mainSrc))

// ── C. preload ──────────────────────────────────────────────
section('C. preload：渲染层拿得到的通道')
const NEED = ['winMinimize', 'winToggleMaximize', 'winClose', 'winState', 'onWinState', 'menuPopup']
ok('C1 六个通道全部暴露给渲染层', NEED.every(k => new RegExp('\\b' + k + ':\\s*\\(').test(preloadSrc)), NEED.filter(k => !new RegExp('\\b' + k + ':\\s*\\(').test(preloadSrc)).join(','))
ok('C2 onWinState 返回退订函数（组件卸载不泄漏监听）',
  /onWinState:\s*\(cb\)\s*=>\s*\{[\s\S]{0,320}removeListener\('win\/state'/.test(preloadSrc))
ok('C3 menuPopup 只传菜单名与坐标', /menuPopup:\s*\(label, x, y\)\s*=>\s*ipcRenderer\.invoke\('menu\/popup',\s*\{/.test(preloadSrc))

// ── D. 渲染层与样式 ─────────────────────────────────────────
section('D. 渲染层与样式')
const menuMatch = tbSrc.match(/const MENU_LABELS = \[([^\]]*)\]/)
const tbLabels = menuMatch
  ? menuMatch[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
  : []
ok('D1 标题栏菜单文案与 electron/appMenu.js 完全一致（防两处漂移）',
  tbLabels.join('/') === appMenu.TOP_LABELS.join('/'), tbLabels.join('/') + ' vs ' + appMenu.TOP_LABELS.join('/'))
ok('D2 菜单是逐项渲染的按钮（不是写死的假文字）',
  /MENU_LABELS\.map/.test(tbSrc) && /className="qq-tb-menu"/.test(tbSrc))
ok('D3 点菜单调 menuPopup（不自己实现菜单逻辑）', /api\.menuPopup\(/.test(tbSrc))
ok('D4 模式按钮 tooltip 走 uiModeTip，且带 aria-pressed',
  /uiModeTip\(/.test(tbSrc) && /aria-pressed=\{mode === 'classic'\}/.test(tbSrc) && /id="qq-mode-toggle"/.test(tbSrc))
ok('D5 标题栏有上沿边框（用户明确要求「上部增加一条边框」）',
  /\.qq-titlebar\s*\{[^}]*border-top:\s*1px solid var\(--border\)/.test(layoutCss))
ok('D6 拖动区只给空白，按钮全部 no-drag（否则点不动）',
  /\.qq-titlebar\s*\{[^}]*app-region:\s*drag/.test(layoutCss) &&
  /\.qq-tb-menus\s*\{[^}]*app-region:\s*no-drag/.test(layoutCss) &&
  /\.qq-tb-acts\s*\{[^}]*app-region:\s*no-drag/.test(layoutCss))
ok('D7 外壳竖向排：标题栏在上、正文 .app-body 在下',
  /\.app-shell\s*\{[^}]*flex-direction:\s*column/.test(globalCss) &&
  /\.app-body\s*\{[^}]*flex:\s*1 1 auto/.test(globalCss) && /className="app-body"/.test(appSrc))
ok('D8 App 挂标题栏并跟随模式换 class（style- class 仍在内）',
  /<TitleBar \/>/.test(appSrc) && /uiModeClass\(uiMode\)/.test(appSrc) &&
  /className=\{'app-shell qq-shell style-' \+ visualStyle/.test(appSrc))
ok('D9 经典模式收起右侧聊天区、列表占满、返回按钮出现',
  /\.mode-classic \.qq-list\s*\{[^}]*width:\s*100%/.test(layoutCss) &&
  // 光靠「列表 width:100%」不够：聊天区默认 display:flex，会被挤成 0 宽但仍参与布局
  /\.mode-classic \.qq-conv\s*\{[^}]*display:\s*none/.test(layoutCss) &&
  /\.mode-classic \.qq-chat\.conv-open \.qq-list\s*\{[^}]*display:\s*none/.test(layoutCss) &&
  /\.mode-classic \.qq-chat\.conv-open \.qq-conv\s*\{[^}]*display:\s*flex/.test(layoutCss) &&
  /\.mode-classic \.qq-back\s*\{[^}]*display:\s*inline-flex/.test(layoutCss))
ok('D10 经典模式顶部头像区 + 头像可点（弹资料卡）',
  /className="qq-classic-head"/.test(chatSrc) && /className="qq-classic-av"/.test(chatSrc) &&
  /onClick=\{ctx\.toggleMeCard\}/.test(chatSrc))
ok('D11 资料卡数据走 auth/profile_get（不新造库表/action）',
  /call\('auth\/profile_get'/.test(chatSrc) && /<UserCard /.test(chatSrc))
ok('D12 头像失败有首字兜底（不出现空头像）',
  /initialOf\(meName\)/.test(chatSrc) && /initialOf\(name\)/.test(cardSrc))
ok('D13 页面订阅并解绑模式事件（不泄漏监听）',
  /addEventListener\(UI_MODE_EVENT, onMode\)/.test(chatSrc) && /removeEventListener\(UI_MODE_EVENT, off\)/.test(chatSrc))
ok('D14 切到经典模式会清掉已选会话（否则一进来又是聊天区）',
  /next === 'classic' && this\.data\.activeId|next === 'classic' && this\.data\.activeKind/.test(chatSrc) && /patch\.activeKind = ''/.test(chatSrc))
ok('D15 资料卡是绝对定位弹层，锚点是顶部账户区（top: calc(100% + …)，不写死像素）',
  /\.qq-usercard-wrap\s*\{[^}]*position:\s*absolute/.test(layoutCss) &&
  /\.qq-usercard-wrap\s*\{[^}]*top:\s*calc\(100% \+ 6px\)/.test(layoutCss) &&
  /\.qq-classic-head\s*\{[^}]*position:\s*relative/.test(layoutCss))
ok('D16 资料卡每行都有标签+值（账号/登录方式/手机/邮箱/最近登录）',
  ['账号', '登录方式', '手机', '邮箱', '最近登录'].every(k => cardSrc.indexOf("'" + k + "'") >= 0))

// ── D2x 本轮（2026-12-11 第二轮）：QQ 主面板形制 + 悬停资料卡 + 窗口随模式收窄 ──
ok('D17 经典模式账户区是整块渐变（不是一行小字），头像 56px、昵称 17px',
  /\.qq-classic-head\s*\{[^}]*linear-gradient\(150deg, var\(--accent\)/.test(layoutCss) &&
  /\.qq-classic-av\s*\{[^}]*width:\s*56px/.test(layoutCss) &&
  /\.qq-classic-me b\s*\{[^}]*font-size:\s*17px/.test(layoutCss))
ok('D18 账户区不再排一排冗余快捷按钮（入口都收进头像资料卡里，页面因此更窄）',
  // 用户口径：「这四个可以去掉，因为点击头像，下面都有」
  chatSrc.indexOf('qq-classic-quick') < 0 && layoutCss.indexOf('.qq-classic-quick') < 0 &&
  /个人中心<\/button>/.test(cardSrc) && /编辑资料<\/button>/.test(cardSrc) && /设置<\/button>/.test(cardSrc))
ok('D19 鼠标**悬停**头像就出资料卡；光标离开「头像 + 卡片」后自动收起（2026-12-12 口径）',
  // 锚在头像按钮本身（aria-expanded 后面紧跟 hover 绑定），否则卡片 wrap 上的同名绑定会误判通过
  /aria-expanded=\{d\.meCardOpen \? 'true' : 'false'\}[\s\S]{0,90}onMouseEnter=\{ctx\.hoverMeCard\}[\s\S]{0,80}onMouseLeave=\{ctx\.leaveMeCard\}/.test(chatSrc) &&
  // 悬停/点击都走独立小窗（openCardWin → api.cardOpen），并且把头像矩形当锚点送进主进程
  /hoverMeCard\(e\?: any\)[\s\S]{0,300}openCardWin\('me', '', r\)/.test(chatSrc) &&
  /openCardWin\(kind: string, oid\?: string, anchor\?: any\)\s*\{[\s\S]{0,520}api\.cardOpen\(kind, String\(oid \|\| ''\), rect\)/.test(chatSrc) &&
  /toggleMeCard\(e\?: any\)[\s\S]{0,320}api\.cardOpen\('me'/.test(chatSrc) &&
  // 渲染层不再自己决定「移开就关」：小窗交给主进程按光标位置收（见 D31）
  /leaveMeCard\(\)\s*\{[\s\S]{0,300}if \(this\.cardWinApi\(\)\) return/.test(chatSrc) &&
  /leavePeerCard\(\)\s*\{[\s\S]{0,200}if \(this\.cardWinApi\(\)\) return/.test(chatSrc) &&
  /clearCardTimer\(\)/.test(chatSrc))
ok('D20 资料卡单独一块显示完整 OpenID，并可一键复制',
  /className=\{'qq-uc-openid'/.test(cardSrc) && /qq-uc-oid-v/.test(cardSrc) &&
  /qq-uc-oid-k">OpenID</.test(cardSrc) && /navigator\.clipboard/.test(cardSrc) &&
  /function copyText/.test(cardSrc) && /qq-uc-copy/.test(layoutCss))
ok('D21 经典模式把窗口收窄成 QQ 主面板（主进程 win/ui-mode + setBounds + 最小宽度切换）',
  /ipcMain\.handle\('win\/ui-mode'/.test(mainSrc) &&
  /const CLASSIC_WIDTH = 420/.test(mainSrc) &&
  /mainWindow\.setMinimumSize\(CLASSIC_MIN_W, CLASSIC_MIN_H\)/.test(mainSrc) &&
  /mainWindow\.setBounds\(\{[\s\S]{0,120}width: CLASSIC_WIDTH/.test(mainSrc) &&
  /preClassicBounds = null/.test(mainSrc) &&
  // 重复调用不能覆盖记住的原尺寸（否则切回来的是已经收窄的宽度）
  /if \(!preClassicBounds\) preClassicBounds = b/.test(mainSrc) &&
  /if \(mainWindow\.isMaximized\(\)\) mainWindow\.unmaximize\(\)/.test(mainSrc))
ok('D22 模式切换真的会去调窗口尺寸（preload 通道 + 真源 syncWindowSize）',
  /setUiMode:\s*\(mode\)\s*=>\s*ipcRenderer\.invoke\('win\/ui-mode'/.test(preloadSrc) &&
  /api\.setUiMode\(mode\)/.test(libSrc) &&
  /syncWindowSize\(safe\)/.test(libSrc) &&
  /api\.setUiMode\(readUiMode\(\)\)/.test(tbSrc))
ok('D23 经典模式窗口只有 420px：标题栏让位（隐藏品牌名、收紧菜单与窗口按钮）',
  /\.mode-classic \.qq-tb-name\s*\{[^}]*display:\s*none/.test(layoutCss) &&
  /\.mode-classic \.qq-tb-menu\s*\{[^}]*padding:\s*0 7px/.test(layoutCss) &&
  /\.mode-classic \.qq-winbtn\s*\{[^}]*width:\s*38px/.test(layoutCss))
// 2026-12-12 晚用户口径：「缩进后的页面可以再缩进一点」⇒ 460 → 420，最小宽度 400 → 380
ok('D23b 经典模式再收窄 40px（460→420，最小宽度 380），且只由主进程改尺寸',
  /const CLASSIC_WIDTH = 420/.test(mainSrc) &&
  /const CLASSIC_MIN_W = 380/.test(mainSrc) &&
  !/const CLASSIC_WIDTH = 460/.test(mainSrc) &&
  /mainWindow\.setMinimumSize\(CLASSIC_MIN_W, CLASSIC_MIN_H\)/.test(mainSrc))

// ── D2x 本轮（2026-12-11 第三轮）：纯 CSS 窄栏（图标栏下移）+ 好友头像悬停资料卡 ──
ok('D24 经典模式是纯 CSS 窄栏：图标栏下移到「好友/群聊」分段那一行，账户区与搜索框横跨整宽',
  // 图标栏脱离文档流 + 顶部从变量开始 ⇒ 内容自然占满整宽（不用给账户区写负 margin）
  /\.mode-classic\.page-full \.qq-rail\s*\{[^}]*position:\s*absolute/.test(layoutCss) &&
  /\.mode-classic\.page-full \.qq-rail\s*\{[^}]*top:\s*var\(--qq-classic-top\)/.test(layoutCss) &&
  /\.mode-classic\.page-full \.app-body\s*\{[^}]*position:\s*relative/.test(layoutCss) &&
  /\.mode-classic\.page-full \.qq-seg\s*\{[^}]*margin-left:\s*68px/.test(layoutCss) &&
  /\.mode-classic\.page-full \.qq-list-scroll\s*\{[^}]*padding-left:\s*64px/.test(layoutCss) &&
  // 只在 /c2c（Shell 的 page-full）下移：其它页面图标栏若也绝对定位会浮在表单上（真机踩过）
  /fullBleed \? ' page-full'/.test(appSrc) &&
  // 点开会话时图标栏必须让位（绝对定位 + 更高 z-index，不让位就压住消息左侧）
  /\.mode-classic\.page-full \.app-body:has\(\.qq-chat\.conv-open\) \.qq-rail\s*\{[^}]*display:\s*none/.test(layoutCss) &&
  // 顶部高度不写死：:root 只留兜底值，真值由页面量出来后写进 --qq-classic-top
  /:root\s*\{\s*--qq-classic-top:\s*\d+px/.test(layoutCss) &&
  /syncRailTop\(\)\s*\{[\s\S]{0,700}--qq-classic-top/.test(chatSrc))
ok('D25 好友头像悬停弹资料卡（含 OpenID），优先走主窗口旁边的小窗',
  // 绑定必须锚在好友头像那个 span 上（data-oid 带出 peer 身份）
  /className="qq-peer-av"[\s\S]{0,120}data-oid=\{p\.openid\}[\s\S]{0,120}onMouseEnter=\{ctx\.hoverPeerCard\}/.test(chatSrc) &&
  // 小窗优先：openid 一取到就 cardOpen('peer', oid)
  /hoverPeerCard\(e: any\)\s*\{[\s\S]{0,900}openCardWin\('peer', oid, r\)/.test(chatSrc) &&
  // 纯浏览器回落：位置按头像矩形算并夹回窗口内（不写死像素）
  /hoverPeerCard\(e: any\)\s*\{[\s\S]{0,1400}getBoundingClientRect\(\)/.test(chatSrc) &&
  /hoverPeerCard\(e: any\)\s*\{[\s\S]{0,1800}if \(top \+ H > vh - 8\)/.test(chatSrc) &&
  /<PeerCard peer=\{d\.hoverPeer\} at=\{d\.peerCardAt\}/.test(chatSrc) &&
  /className="qq-usercard qq-peercard"/.test(peerCardSrc) &&
  /qq-uc-oid-v/.test(peerCardSrc) && /OpenID/.test(peerCardSrc) &&
  /navigator\.clipboard/.test(peerCardSrc) &&
  /\.qq-usercard\.qq-peercard\s*\{[^}]*position:\s*fixed/.test(layoutCss))

// ── D2x 本轮（2026-12-11 第四轮）：资料卡改成「主窗口旁边的独立小窗」 ──
// 用户口径：① 资料卡被左侧导航栏压住 ⇒ 放到页面旁边；② 保留时间太短来不及点按钮；
//           ③ 也遮挡软件页面 ⇒ 显示在软件旁边（参照 QQ 资料卡小窗）。
ok('D26 资料卡是主窗口旁边的子窗口：不遮挡页面、不抢焦点、跟着主窗口走',
  /ipcMain\.handle\('card\/open'/.test(mainSrc) &&
  /if \(!fromMainWindow\(event\)\) return \{ ok: false, reason: '非法调用来源' \}/.test(mainSrc) &&
  /parent: windowAlive\(\) \? mainWindow : undefined/.test(mainSrc) &&
  /skipTaskbar: true, show: false, hasShadow: false/.test(mainSrc) &&
  // 不抢主窗口焦点：悬停只是「看一眼」，不能把输入框焦点抢走
  /cardWindow\.showInactive\(\)/.test(mainSrc) &&
  // 贴边：左侧优先 → 左边出屏翻右侧 → 一律夹回当前显示器工作区
  /let x = mb\.x - cb\.width - CARD_WIN\.gap/.test(mainSrc) &&
  /if \(x < wa\.x\) x = mb\.x \+ mb\.width \+ CARD_WIN\.gap/.test(mainSrc) &&
  /if \(x \+ cb\.width > wa\.x \+ wa\.width\) x = Math\.max\(wa\.x, wa\.x \+ wa\.width - cb\.width\)/.test(mainSrc) &&
  /screen\.getDisplayMatching\(mb\)\.workArea/.test(mainSrc) &&
  // 跟随主窗口移动/缩放；主窗口最小化/隐藏/关闭时一起收掉（不留孤儿窗口）
  /mainWindow\.on\('move', followCard\)/.test(mainSrc) &&
  /mainWindow\.on\('resize', followCard\)/.test(mainSrc) &&
  /mainWindow\.on\('minimize', \(\) => closeCardWindow\([^)]*\)\)/.test(mainSrc) &&
  /mainWindow\.on\('closed', \(\) => \{ closeCardWindow\([^)]*\); mainWindow = null \}\)/.test(mainSrc))
ok('D27 卡片窗口只能关自己/报高度/请求跳转，改不了窗口位置（渲染层没有窗口控制口）',
  /ipcMain\.handle\('card\/close'/.test(mainSrc) &&
  /ipcMain\.handle\('card\/resize'/.test(mainSrc) &&
  /ipcMain\.handle\('card\/nav'/.test(mainSrc) &&
  // 高度由内容上报并夹取，主进程不接受任意尺寸
  /const height = Math\.round\(Math\.min\(CARD_WIN\.maxH, Math\.max\(CARD_WIN\.minH, n\)\)\)/.test(mainSrc) &&
  // 跳转只放行应用内路径 + openid
  /if \(\/\^\\\/\[a-z0-9\\-\\\/\]\*\$\/i\.test\(p\)\)/.test(mainSrc) &&
  /mainWindow\.webContents\.send\('desk\/navigate', \{ path: p \}\)/.test(mainSrc) &&
  /mainWindow\.webContents\.send\('card\/peer', \{ openid: peer \}\)/.test(mainSrc))
ok('D28 preload 暴露卡片四个通道，事件带退订函数',
  /cardOpen:\s*\(kind, oid, anchor\)\s*=>\s*ipcRenderer\.invoke\('card\/open'/.test(preloadSrc) &&
  /cardClose:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('card\/close'\)/.test(preloadSrc) &&
  /cardResize:\s*\(h\)\s*=>\s*ipcRenderer\.invoke\('card\/resize', h\)/.test(preloadSrc) &&
  /cardNav:\s*\(path, peer, group\)\s*=>\s*ipcRenderer\.invoke\('card\/nav'/.test(preloadSrc) &&
  /onCardPeer:\s*\(cb\)\s*=>\s*\{[\s\S]{0,300}removeListener\('card\/peer'/.test(preloadSrc) &&
  // 群资料卡「发消息」也要有对偶的退订通道（否则切页后会往已卸载的页面发消息）
  /onCardGroup:\s*\(cb\)\s*=>\s*\{[\s\S]{0,300}removeListener\('card\/group'/.test(preloadSrc))
ok('D29 /card 页面：数据真源与主窗口一致、高度上报、Esc 关闭、透明底不露方框',
  /registerRoute\('\/card', CardPage\)/.test(appSrc) &&
  // 卡片窗口不套 .app-shell（那是整块实底 + 标题栏 + 图标栏），否则透明窗口里出现方底板
  /if \(loc\.pathname === '\/card'\) \{[\s\S]{0,160}<main className="content card-content">/.test(appSrc) &&
  // 只画卡片：启动时那三份数据请求一律跳过（省请求，也不会污染门控缓存）
  /indexOf\('#\/card'\) === 0\) return/.test(appSrc) &&
  /call\('auth\/profile_get'/.test(cardPageSrc) && /call\('c2c\/peers'/.test(cardPageSrc) &&
  /api\.cardResize\(h\)/.test(cardPageSrc) && /ResizeObserver/.test(cardPageSrc) &&
  /e\.key === 'Escape'/.test(cardPageSrc) &&
  /body\[data-card-win\]\s*\{[^}]*background:\s*transparent/.test(cardCss) &&
  /\.app-shell\.card-shell\s*\{[^}]*background:\s*transparent/.test(cardCss) &&
  // 浮层形态 → 窗口形态：必须写三段选择器，否则被 .qq-usercard.qq-peercard(fixed) 盖回去
  /\.card-win \.qq-usercard\.qq-peercard\s*\{[^}]*position:\s*static/.test(cardCss) &&
  /\.card-win \.qq-usercard\.qq-peercard\s*\{[^}]*width:\s*auto/.test(cardCss))
ok('D30 消息页订阅卡片「发消息」事件，并在卸载时退订（不泄漏监听）',
  /api\.onCardPeer\(\(p: any\) =>/.test(chatSrc) &&
  /this\.selectPeer\(oid\)/.test(chatSrc) &&
  /const offPeer = \(this as any\)\._cardPeerOff[\s\S]{0,80}offPeer\(\)/.test(chatSrc) &&
  // 离开消息页才收卡片，且必须先判「真的换页了」——切模式会重挂页面，hash 仍是 #/c2c
  /onHide\(\)\s*\{[\s\S]{0,700}stillHere[\s\S]{0,200}api\.cardClose\(\)/.test(chatSrc) &&
  /indexOf\('#\/c2c'\) === 0/.test(chatSrc))

// ── D3x（2026-12-12 用户 6 张截图）：标题栏精简 + 天气跳窗 + 卡片悬停生命周期 + 列表去预览 + 勋章 ──
const wxActionSrc = read('server/src/actions/weather.js')
const actionIndexSrc = read('server/src/actions/index.js')
ok('D31 资料卡「停在上面一直显示、移开自动收起」由主进程按光标判定（不是渲染层 mouseleave）',
  // 锚点随 card/open 一起送进来（窗口内容坐标），主进程换成屏幕坐标再判
  /cardAnchor = okA \? \{ x: Number\(an\.x\), y: Number\(an\.y\), w: Number\(an\.w\), h: Number\(an\.h\) \} : null/.test(mainSrc) &&
  /const cb = mainWindow\.getContentBounds\(\)/.test(mainSrc) &&
  /screen\.getCursorScreenPoint\(\)/.test(mainSrc) &&
  // 光标在卡片内 or 在锚点内 → 保持；两边都不在才开始计时，超过 CARD_LEAVE_MS 才收
  /if \(inCard \|\| \(aPad && pointIn\(aPad, p\)\) \|\| pointIn\(corridorRect\(cPad, aPad\), p\)\) \{[\s\S]{0,40}cardLeaveAt = 0/.test(mainSrc) &&
  /if \(Date\.now\(\) - cardLeaveAt >= CARD_LEAVE_MS\) closeCardWindow\([^)]*\)/.test(mainSrc) &&
  /const CARD_LEAVE_MS = 500/.test(mainSrc) &&
  // 窗口显示后才开始判定；关窗/销毁时停表（不泄漏定时器）
  /cardWindow\.showInactive\(\)[\s\S]{0,160}startCardHoverWatch\(\)/.test(mainSrc) &&
  /function closeCardWindow\(reason\)[\s\S]{0,120}stopCardHoverWatch\(\)/.test(mainSrc) &&
  /cardWindow\.on\('closed', \(\) => \{ cardWindow = null; cardTarget = ''; stopCardHoverWatch\(\) \}\)/.test(mainSrc) &&
  // 渲染层三条入口都带锚点矩形（头像 / 点击 / 好友头像）
  /openCardWin\(kind: string, oid\?: string, anchor\?: any\)/.test(chatSrc) &&
  /api\.cardOpen\(kind, String\(oid \|\| ''\), rect\)/.test(chatSrc) &&
  /hoverMeCard\(e\?: any\)[\s\S]{0,260}openCardWin\('me', '', r\)/.test(chatSrc) &&
  /hoverPeerCard\(e: any\)[\s\S]{0,900}openCardWin\('peer', oid, r\)/.test(chatSrc))

ok('D32 会话列表只留头像 + 昵称（+ 时间/未读），不再显示对话预览',
  // 好友行里不再渲染 .qq-peer-preview（预览文字）
  !/qq-peer-name">\{nameOf\(p\)\}[\s\S]{0,260}qq-peer-preview/.test(chatSrc) &&
  /className="qq-peer-name">\{nameOf\(p\)\}/.test(chatSrc) &&
  /className="qq-peer-time">\{shortClock\(p\.lastTime\)\}/.test(chatSrc) &&
  // 单行居中：baseline 对齐是给两行文本用的
  /\.qq-peer-top\s*\{[^}]*align-items:\s*center/.test(layoutCss))

ok('D33 账户区「好友 N / 群 N」成就勋章胶囊已按 2026-12-13 用户口径「隐藏这两个」整体移除（含死样式）',
  // 渲染层：不再有任何勋章节点，也不再算 medals / friendCount
  !/className="qq-classic-medals"/.test(chatSrc) &&
  !/className="qq-medal"/.test(chatSrc) &&
  !/medals\.length > 0 &&/.test(chatSrc) &&
  !/const medals: any\[\]/.test(chatSrc) &&
  !/const friendCount = /.test(chatSrc) &&
  // 样式层：.qq-classic-medals / .qq-medal 规则一并删掉，不留死代码
  !/^\.qq-classic-medals\s*\{/m.test(layoutCss) &&
  !/^\.qq-medal\s*\{/m.test(layoutCss))

ok('D34 天气跳窗：按钮只放温度，详情/来源/建议在跳窗里（真实天气，不编造）',
  // 实现只有一份：共用组件 HeadTools（标题栏与经典账户区都挂它，不复制）
  /id="qq-weather-btn"/.test(headToolsSrc) && /id="qq-weather-pop"/.test(headToolsSrc) &&
  /call\('weather\/now'/.test(headToolsSrc) &&
  // 失败只显示原因，不显示占位温度
  /setErr\(String\(\(r && r\.message\) \|\| '天气获取失败'\)\)/.test(headToolsSrc) &&
  // 高德没配好时如实标注免 Key 源，并给「配置高德 Key」出口
  /配置高德 Key/.test(headToolsSrc) && /未配置高德 Key/.test(headToolsSrc) &&
  // 挂载点①标题栏：只在效率模式（经典模式已下移到账户区）
  /\{mode !== 'classic' && <WeatherButton \/>\}/.test(tbSrc) &&
  // 挂载点②经典账户区：天气 + T 恤并排（2026-12-13 起勋章已移除，两个图标直接顶到最右）
  /<div className="qq-classic-tools">[\s\S]{0,160}<StyleButton \/>[\s\S]{0,120}<WeatherButton \/>/.test(chatSrc) &&
  !/<div className="qq-classic-tools">[\s\S]{0,260}\{medals\.length > 0 && \(/.test(chatSrc) &&
  // 账户区右侧容器顶到最右（勋章移除后不再需要「勋章让位」的额外规则）
  /\.qq-classic-right \{[^}]*margin-left: auto/.test(layoutCss) &&
  /\.qq-wx-pop\s*\{[^}]*position:\s*absolute/.test(layoutCss) &&
  // 后端：复用早报同一条真实天气链；登录态 + 按机器人隔离；上游失败 502 不编温度
  /require\('\.\/weather'\)\.regAll\(reg\)/.test(actionIndexSrc) &&
  /daily\.weatherOf\(city, \{ amapKey: amapKey \}\)/.test(wxActionSrc) &&
  /svc\.amapKeyFor\(coll, user\)/.test(wxActionSrc) &&
  /svc\.cityFor\(coll, user\)/.test(wxActionSrc) &&
  /if \(!user\.botAppId\) return fail\(/.test(wxActionSrc) &&
  /return fail\('天气获取失败：'/.test(wxActionSrc) &&
  // 不进 PUBLIC（登录态专属）
  !/'weather\/now'/.test(actionIndexSrc.split('const PUBLIC')[1] || ''))

ok('D35 标题栏「窗口」菜单已删除（与右侧三个窗口按钮重复）',
  appMenu.TOP_LABELS.join('/') === '文件/编辑/视图/帮助' &&
  tbLabels.join('/') === '文件/编辑/视图/帮助' &&
  !/label: '窗口'/.test(read('desktop/electron/appMenu.js')))

ok('D35b 标题栏一级菜单「文字改为图标」：只画图标，文字留 title/aria-label/data-menu',
  // MENU_LABELS 仍是唯一真源（同时喂 tooltip、可访问名、主进程菜单查找）
  tbLabels.join('/') === '文件/编辑/视图/帮助' &&
  /const MENU_ICONS: Record<string, React\.ReactElement> = \{[\s\S]*?文件:[\s\S]*?编辑:[\s\S]*?视图:[\s\S]*?帮助:[\s\S]*?\n\}/.test(tbSrc) &&
  // 四个键各有自己的 <svg>（不是共用同一枚）
  (tbSrc.match(/<svg width="15" height="15"/g) || []).length === 4 &&
  /data-menu=\{label\}/.test(tbSrc) &&
  /title=\{label\}/.test(tbSrc) &&
  /aria-label=\{label\}/.test(tbSrc) &&
  // 按钮里不再直接渲染文字节点
  /\{MENU_ICONS\[label\]\}/.test(tbSrc) &&
  !/onClick=\{\(e\) => openMenu\(e, label\)\}>\s*\{label\}/.test(tbSrc))

ok('D36 三张卡（账户/好友/群）移开后留 0.5 秒宽限，停在卡片上则一直显示（用户口径 0.5 秒）',
  // 主进程：离开计时阈值 = 500ms，且「在卡片内」清零倒计时（停着就一直不消失）
  /const CARD_LEAVE_MS = 500 /.test(mainSrc) &&
  /if \(inCard \|\| \(aPad && pointIn\(aPad, p\)\) \|\| pointIn\(corridorRect\(cPad, aPad\), p\)\) \{[\s\S]{0,40}cardLeaveAt = 0/.test(mainSrc) &&
  /if \(Date\.now\(\) - cardLeaveAt >= CARD_LEAVE_MS\) closeCardWindow\([^)]*\)/.test(mainSrc) &&
  // 渲染层纯浏览器回退：三张卡（账户 / 好友 / 群）的延迟关闭定时器都是 500，无旧值残留
  (chatSrc.match(/\}, 500\)/g) || []).length === 3 &&
  !/\}, 2000\)/.test(chatSrc) &&
  !/\}, 240\)/.test(chatSrc) &&
  !/\}, 5000\)/.test(chatSrc))



section('E. 变异翻红')
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点未命中: ' + from.slice(0, 60))
  return src.replace(from, to)
}
ok('M1 去掉 frame:false → B1 翻红',
  !/frame:\s*false/.test(mutate(mainWinBody, 'frame: false,', '')))
ok('M2 去掉 border-top → D5 翻红',
  !/\.qq-titlebar\s*\{[^}]*border-top:\s*1px solid var\(--border\)/.test(
    mutate(layoutCss, 'border-top: 1px solid var(--border);', '')))
ok('M3 菜单文案漂移（文件→File）→ D1 翻红',
  (() => {
    const bad = mutate(tbSrc, "const MENU_LABELS = ['文件'", "const MENU_LABELS = ['File'")
    const m = bad.match(/const MENU_LABELS = \[([^\]]*)\]/)
    const labels = m[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
    return labels.join('/') !== appMenu.TOP_LABELS.join('/')
  })())
ok('M4 去掉「经典模式收起聊天区」规则 → D9 翻红',
  !/\.mode-classic \.qq-conv\s*\{[^}]*display:\s*none/.test(
    mutate(layoutCss, '.mode-classic .qq-conv { display: none; }', '')))
ok('M5 模式切换不广播 → A9 翻红',
  (() => {
    const { M, dispatched } = loadModeModule(mutate(libSrc,
      'window.dispatchEvent(new CustomEvent(UI_MODE_EVENT, { detail: safe }))', '/* removed */'))
    M.applyUiMode('classic')
    return dispatched.length === 0
  })())
ok('M6 非法偏好不回默认 → A6 翻红',
  (() => {
    const { M, store } = loadModeModule(mutate(libSrc, "return isUiMode(v) ? v : DEFAULT_UI_MODE", "return 'classic'"))
    store[M.UI_MODE_KEY] = 'bogus'
    return M.readUiMode() === 'classic'
  })())
ok('M7 菜单通道改成自己 buildFromTemplate → B7 翻红',
  /buildFromTemplate/.test(mutate(menuPopupBody, 'item.submenu.popup(', 'Menu.buildFromTemplate([]).popup(')))
ok('M8 去掉头像悬停绑定 → D19 翻红',
  // 用正则删（文件是 CRLF，逐字锚点会因换行符失配）；只删头像那三行的 hover/focus 绑定
  !/aria-expanded=\{d\.meCardOpen \? 'true' : 'false'\}[\s\S]{0,90}onMouseEnter=\{ctx\.hoverMeCard\}/.test(
    chatSrc.replace(
      /aria-expanded=\{d\.meCardOpen \? 'true' : 'false'\}\s*\r?\n\s*onMouseEnter=\{ctx\.hoverMeCard\} onMouseLeave=\{ctx\.leaveMeCard\}\s*\r?\n\s*onFocus=\{ctx\.hoverMeCard\} onBlur=\{ctx\.leaveMeCard\}/,
      "aria-expanded={d.meCardOpen ? 'true' : 'false'}")))
ok('M9 去掉 OpenID 专块 → D20 翻红',
  !/className=\{'qq-uc-openid'/.test(mutate(cardSrc, "className={'qq-uc-openid'", "className={'qq-uc-other'")))
ok('M10 去掉 win/ui-mode 通道 → D21 翻红',
  !/ipcMain\.handle\('win\/ui-mode'/.test(
    mutate(mainSrc, "ipcMain.handle('win/ui-mode'", "ipcMain.handle('win/ui-mode-off'")))
ok('M11 模式切换不再通知窗口尺寸 → D22 翻红',
  !/syncWindowSize\(safe\)/.test(mutate(libSrc, 'syncWindowSize(safe)', '/* removed */')))
ok('M12 重复进入经典模式覆盖原尺寸 → D21 翻红',
  !/if \(!preClassicBounds\) preClassicBounds = b/.test(
    mutate(mainSrc, 'if (!preClassicBounds) preClassicBounds = b', 'preClassicBounds = b')))
ok('M13 图标栏不再下移（回到顶到最上面）→ D24 翻红',
  // layout.css 是 CRLF，逐字锚点会失配 ⇒ 用正则只改 position 那一段
  !/\.mode-classic\.page-full \.qq-rail\s*\{[^}]*position:\s*absolute/.test(
    layoutCss.replace(/(\.mode-classic\.page-full \.qq-rail\s*\{[^}]*?)position:\s*absolute/, '$1position: relative')))
ok('M14 去掉好友头像悬停绑定 → D25 翻红',
  !/className="qq-peer-av"[\s\S]{0,120}data-oid=\{p\.openid\}[\s\S]{0,120}onMouseEnter=\{ctx\.hoverPeerCard\}/.test(
    chatSrc.replace(
      /data-oid=\{p\.openid\}\s*onMouseEnter=\{ctx\.hoverPeerCard\} onMouseLeave=\{ctx\.leavePeerCard\}/,
      'data-oid={p.openid}')))
ok('M15 卡片窗口改成出现在任务栏（skipTaskbar:false）→ D26 翻红',
  !/skipTaskbar: true, show: false, hasShadow: false/.test(
    mutate(mainSrc, 'skipTaskbar: true, show: false, hasShadow: false,', 'skipTaskbar: false, show: false, hasShadow: false,')))
ok('M16 去掉「右侧也放不下就夹回工作区」→ D26 翻红',
  !/if \(x \+ cb\.width > wa\.x \+ wa\.width\) x = Math\.max\(wa\.x, wa\.x \+ wa\.width - cb\.width\)/.test(
    mutate(mainSrc, 'if (x + cb.width > wa.x + wa.width) x = Math.max(wa.x, wa.x + wa.width - cb.width)', '/* removed */')))
ok('M17 去掉「光标离开锚点/卡片就收窗」→ D31 翻红',
  !/if \(Date\.now\(\) - cardLeaveAt >= CARD_LEAVE_MS\) closeCardWindow\([^)]*\)/.test(
    mutate(mainSrc, "if (Date.now() - cardLeaveAt >= CARD_LEAVE_MS) closeCardWindow('光标离开满 0.5 秒')", '/* removed */')))
ok('M18 去掉「发消息」事件退订 → D30 翻红',
  !/const offPeer = \(this as any\)\._cardPeerOff[\s\S]{0,80}offPeer\(\)/.test(
    mutate(chatSrc, 'const offPeer = (this as any)._cardPeerOff', 'const offPeer = null')))
ok('M19 去掉光标判定里的「锚点外扩」或「锚点到卡片的通道」→ D39 翻红', (() => {
  // ① 锚点不再外扩 6px ⇒ 「光标贴着头像边缘走」会被判成移开
  const noPad = !/const aPad = expandRect\(a, 6\)/.test(
    mutate(mainSrc, 'const aPad = expandRect(a, 6)', 'const aPad = a'))
  // ② 不再连接「锚点 → 卡片」的通道 ⇒ 横穿主窗口去点卡片时会被中间的空隙判掉
  const noCorridor = !/pointIn\(corridorRect\(cPad, aPad\), p\)/.test(
    mutate(mainSrc, 'pointIn(corridorRect(cPad, aPad), p)', 'false'))
  return noPad && noCorridor
})())
ok('M20 好友行恢复对话预览 → D32 翻红',
  /qq-peer-name">\{nameOf\(p\)\}[\s\S]{0,260}qq-peer-preview/.test(
    mutate(chatSrc, '<span className="qq-peer-time">{shortClock(p.lastTime)}</span>',
      '<span className="qq-peer-time">{shortClock(p.lastTime)}</span><span className="qq-peer-preview">{p.preview}</span>')))
ok('M21 把「好友 N / 群 N」勋章胶囊加回账户区 → D33 翻红',
  (() => {
    // ① 渲染层加回勋章节点 ⇒ D33 的「不存在勋章节点」判据失配
    const withNode = /className="qq-classic-medals"/.test(
      mutate(chatSrc, '<div className="qq-classic-tools">', '<div className="qq-classic-medals" aria-label="成就勋章"></div>\n                  <div className="qq-classic-tools">'))
    // ② 样式层加回 .qq-classic-medals 规则 ⇒ D33 的「样式已删除」判据失配
    const withCss = /^\.qq-classic-medals\s*\{/m.test(
      mutate(layoutCss, '.qq-classic-tools {', '.qq-classic-medals { margin-left: auto; }\n.qq-classic-tools {'))
    return withNode && withCss
  })())

ok('M22 天气去掉「未绑机器人就 fail-closed」→ D34 翻红',
  !/if \(!user\.botAppId\) return fail\(/.test(
    mutate(wxActionSrc, 'if (!user.botAppId) return fail(', 'if (false) return fail(')))
ok('M23 把「窗口」菜单加回标题栏 → D35 翻红',
  (() => {
    const bad = mutate(tbSrc, "const MENU_LABELS = ['文件'", "const MENU_LABELS = ['文件'")
      .replace("const MENU_LABELS = ['文件', '编辑', '视图', '帮助']", "const MENU_LABELS = ['文件', '编辑', '视图', '窗口', '帮助']")
    const m = bad.match(/const MENU_LABELS = \[([^\]]*)\]/)
    const labels = m[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
    return labels.join('/') !== '文件/编辑/视图/帮助'
  })())

// ── D37 群资料卡（2026-12-12 傍晚：群头像也参照单聊头像，0.5 秒宽限）──
ok('D37 群头像悬停出群资料卡：主进程支持 kind=group，卡片拉「本地真值 + 官方 7 字段」，取不到写平台未开放',
  // 主进程：kind 白名单 + 群卡必须有 group_openid + 目标键与 hash 都带 group
  /const kind = \(rawKind === 'peer' \|\| rawKind === 'group'\) \? rawKind : 'me'/.test(mainSrc) &&
  /kind === 'group' \? '缺少群 OpenID'/.test(mainSrc) &&
  /const target = kind === 'me' \? 'me' : \(kind \+ ':\x27 \+ oid\)/.test(mainSrc) &&
  /kind === 'me' \? \x27kind=me\x27 : \(\x27kind=\x27 \+ kind/.test(mainSrc) &&
  // 群卡「发消息」回投主窗口（card/group），preload 有对偶通道
  /webContents\.send\(\x27card\/group\x27/.test(mainSrc) &&
  /onCardGroup: \(cb\) =>/.test(preloadSrc) && /card\/group/.test(preloadSrc) &&
  // 渲染层：群行头像悬停开卡（data-gid + 0.5 秒宽限）、并有回投后的选群
  /hoverGroupCard\(e: any\)[\s\S]{0,900}openCardWin\(\x27group\x27, gid, r\)/.test(chatSrc) &&
  /data-gid=\{g\.id\}[\s\S]{0,120}onMouseEnter=\{ctx\.hoverGroupCard\}/.test(chatSrc) &&
  /\.onCardGroup\(/ .test(chatSrc) &&
  // 卡片窗口：两路数据（本地 group/info + 官方 group/official_info），官方缺失不阻塞
  /call\(\x27group\/info\x27, \{ groupOpenid: oid \}\)/.test(cardPageSrc) &&
  /call\(\x27group\/official_info\x27, \{ groupOpenid: oid \}\)/.test(cardPageSrc) &&
  /kind === \x27group\x27 && groupInfo &&/.test(cardPageSrc) &&
  // 群卡组件：官方 7 字段逐行渲染、不可用写「平台未开放」、群头像缺省首字兜底
  /group_finger_memo/.test(groupCardSrc) &&
  /group_class_text/.test(groupCardSrc) && /group_tags/.test(groupCardSrc) &&
  /group_member_num/.test(groupCardSrc) && /union_group_openid/.test(groupCardSrc) &&
  /const PLATFORM_OFF = \x27平台未开放\x27/.test(groupCardSrc) &&
  /data-i=\{initialOf\(name\)\}/.test(groupCardSrc) &&
  /navigator\.clipboard/.test(groupCardSrc))

// ── D38 界面风格（T 恤）与天气按钮的落点（2026-12-12 晚：从标题栏下移到「好友 / 群」勋章左边）──
ok('D38 界面风格（T 恤）：经典模式落在「好友 / 群」勋章左边、效率模式仍在标题栏中间，点击跳设置页并定位界面风格区块',
  // 组件本体只有一份（HeadTools），两处挂载都挂它，不复制实现
  /export function StyleButton\(props: \{ className\?: string \}\)/.test(headToolsSrc) &&
  /id="qq-style-btn"/.test(headToolsSrc) && /title="界面风格"/.test(headToolsSrc) &&
  /sessionStorage\.setItem\(STYLE_FOCUS_KEY, 'style'\)[\s\S]{0,80}nav\('\/settings'\)/.test(headToolsSrc) &&
  // 挂载点①标题栏（仅效率模式，仍在中间空白处：两侧 margin-left:auto）
  /\{mode !== 'classic' && <StyleButton \/>\}/.test(tbSrc) &&
  /\.qq-tb-style \{[^}]*margin-left: auto/.test(layoutCss) &&
  /\.qq-tb-acts \{[^}]*margin-left: auto/.test(layoutCss) &&
  // 挂载点②经典账户区（主色底 ⇒ 按钮转白；中间 auto 归零才紧贴勋章）
  /<div className="qq-classic-tools">[\s\S]{0,160}<StyleButton \/>/.test(chatSrc) &&
  /\.qq-classic-tools \.qq-tb-style \{[^}]*rgba\(255, 255, 255/.test(layoutCss) &&
  // 一次性定位标记 + 设置页滚动与高亮
  /export const STYLE_FOCUS_KEY = 'bb_focus_settings'/.test(styleLibSrc) &&
  /id="ps-style"/.test(settingsSrc) &&
  /this\.focusStyleSection\(\)/.test(settingsSrc) &&
  /scrollIntoView\(\{ block: 'start'/.test(settingsSrc) &&
  /ps-style-focus/.test(settingsSrc) && /#ps-style\.ps-style-focus/.test(globalCss))

// ── D39 悬停不消失（2026-12-12：箭头还在跳窗上时，跳窗不得隐藏消失）──
ok('D39 鼠标箭头还在跳窗上时跳窗不得消失：卡片自报悬停为准 + 几何兜底 + 锚点到卡片的通道',
  // 主进程：带来源校验的 card/hover 通道，卡片自报的「在窗内」是权威信号
  /ipcMain\.handle\('card\/hover', \(event, payload\) => \{[\s\S]{0,150}event\.sender !== cardWindow\.webContents\) return \{ ok: false/.test(mainSrc) &&
  /let cardHovered = false/.test(mainSrc) &&
  /if \(cardHovered\) \{[\s\S]{0,200}if \(cardHoverMiss < 8\) \{ cardLeaveAt = 0; return \}/.test(mainSrc) &&
  // 万一丢了 mouseout：连续约 1 秒对不上就退回几何判定，不会永久卡住
  /else cardHoverMiss\+\+/.test(mainSrc) &&
  // 几何兜底：锚点外扩 6px + 「锚点→卡片」通道（鼠标横穿这段路时不能被判成移开）
  /const aPad = expandRect\(a, 6\)/.test(mainSrc) &&
  /function corridorRect\(a, b\)/.test(mainSrc) &&
  /pointIn\(corridorRect\(cPad, aPad\), p\)/.test(mainSrc) &&
  // preload 通道 + 卡片窗口自己上报（窗内 mouseover 报 true；真正离开窗口 relatedTarget 为空才报 false）
  /cardHover: \(inside\) => ipcRenderer\.invoke\('card\/hover'/.test(preloadSrc) &&
  /api\.cardHover\(true\)/.test(cardPageSrc) &&
  /window\.addEventListener\('mouseout', leave\)/.test(cardPageSrc) &&
  /if \(e && e\.relatedTarget\) return/.test(cardPageSrc))

// ── D40 账户区副标题（2026-12-12：去掉「在线」两字、登录方式改中文标签且不折行）──
// 判据抽成函数：ok() 与 M30 变异用例跑**同一套**判据 ⇒ 「变异后必须翻红」是自证的，
// 不会出现「断言写歪了反而算通过」。
function d40Checks(src) {
  const chat = src.chat, card = src.card, profile = src.profile
  const profileSub = src.profileSub, loginType = src.loginType, css = src.css
  return [
    // ① 真源：登录方式只有一个标签真源；桌面端 loginType 恒为 local ⇒ 「本机账号」；未知值原样透传
    /local: '本机账号'/.test(loginType) &&
    /export function loginTypeLabel\(t: any\): string/.test(loginType) &&
    /export function loginTypeTitle\(t: any\): string/.test(loginType) &&
    // ② 经典账户区：不再有「在线」两字，也没有裸 local 拼接
    !/qq-classic-sub[\s\S]{0,220}在线/.test(chat) &&
    !/String\(meP\.loginType\) \+ ' 登录'/.test(chat) &&
    /loginTypeLabel\(meP\.loginType\)/.test(chat) &&
    /title=\{loginTypeTitle\(meP\.loginType\)\}/.test(chat) &&
    // ③ 资料卡 / 个人中心 / 子页同源（不能各写一套）
    /loginTypeLabel\(p\.loginType\)/.test(card) &&
    /loginTypeTitle\(p\.loginType\)/.test(card) &&
    /loginTypeLabel\(p\.loginType\)/.test(profile) &&
    /loginTypeLabel\(d\.profile\.loginType\)/.test(profileSub) &&
    // ④ 样式：副标题与标签都 nowrap + 省略号，绿点不参与挤压
    /\.qq-classic-sub \{[^}]*min-width: 0/.test(css) &&
    /\.qq-classic-sub-t \{[^}]*white-space: nowrap/.test(css) &&
    /\.qq-classic-sub-t \{[^}]*text-overflow: ellipsis/.test(css) &&
    /\.qq-uc-sub \{[^}]*display: flex/.test(css) &&
    /\.qq-classic-on \{[^}]*flex-shrink: 0/.test(css)
  ]
}
const D40_SRC = {
  chat: chatSrc, card: cardSrc, profile: profileSrc,
  profileSub: profileSubSrc, loginType: loginTypeSrc, css: layoutCss
}
ok('D40 账户区副标题：去掉「在线」两字，登录方式用统一中文标签「本机账号」，整行不折行',
  d40Checks(D40_SRC).every(Boolean))

ok('M24 宽限期改回 260ms / 退回 2 秒 / 退回 5 秒 → D36 全部翻红', (() => {
  // ① 主进程常量改回 260 ⇒ D36 的常量断言必须失配
  const main260 = !/const CARD_LEAVE_MS = 500 /.test(
    mutate(mainSrc, 'const CARD_LEAVE_MS = 500 ', 'const CARD_LEAVE_MS = 260 '))
  // ② 渲染层账户卡回退定时器改回 240 ⇒ 「三张卡都是 500」必须失配
  const chat240 = (mutate(chatSrc, '    }, 500)', '    }, 240)').match(/\}, 500\)/g) || []).length !== 3
  // ③ 退回上一版 2 秒 / 更早的 5 秒，同样要命中「无旧值残留」断言
  const back2000 = /\}, 2000\)/.test(mutate(chatSrc, '    }, 500)', '    }, 2000)'))
  const back5000 = /\}, 5000\)/.test(mutate(chatSrc, '    }, 500)', '    }, 5000)'))
  return main260 && chat240 && back2000 && back5000
})())

ok('M25 菜单按钮改回文字（或删掉一枚图标）→ D35b 翻红', (() => {
  // ① 按钮里重新渲染文字节点
  const asText = mutate(tbSrc, '{MENU_ICONS[label]}', '{label}')
  const textBad = !/\{MENU_ICONS\[label\]\}/.test(asText)
  // ② 少一枚图标（视图对应的 key 被改掉）⇒ 图标 map 的四键断言必须失配
  const dropEye = mutate(tbSrc, '  视图: (', '  look: (')
  const eyeGone = !/const MENU_ICONS: Record<string, React\.ReactElement> = \{[\s\S]*?文件:[\s\S]*?编辑:[\s\S]*?视图:[\s\S]*?帮助:[\s\S]*?\n\}/.test(dropEye)
  return textBad && eyeGone
})())

ok('M26 群卡降级成「只认 peer」（或去掉群头像悬停）→ D37 翻红', (() => {
  // ① 主进程 kind 白名单退回 peer-only ⇒ D37 的 kind 断言必须失配
  const peerOnly = !/const kind = \(rawKind === 'peer' \|\| rawKind === 'group'\) \? rawKind : 'me'/.test(
    mutate(mainSrc, "const kind = (rawKind === 'peer' || rawKind === 'group') ? rawKind : 'me'", "const kind = (rawKind === 'peer') ? rawKind : 'me'"))
  // ② 群行去掉悬停绑定 ⇒ 「data-gid + hoverGroupCard」断言必须失配
  const noHover = !/data-gid=\{g\.id\}[\s\S]{0,120}onMouseEnter=\{ctx\.hoverGroupCard\}/.test(
    mutate(chatSrc, 'data-gid={g.id} style={{ borderRadius: 9 }}', 'style={{ borderRadius: 9 }}'))
  // ③ 官方取不到时改成编一个值 ⇒ 「平台未开放」常量断言必须失配
  const faked = !/const PLATFORM_OFF = '平台未开放'/.test(
    mutate(groupCardSrc, "const PLATFORM_OFF = '平台未开放'", "const PLATFORM_OFF = '未知'"))
  return peerOnly && noHover && faked
})())

ok('M27 界面风格按钮去掉「中间对齐」或丢掉一次性定位 → D38 翻红', (() => {
  // ① .qq-tb-style 去掉 margin-left:auto ⇒ 效率模式里按钮贴回菜单、不再是「中间空白处」
  const notMiddle = !/\.qq-tb-style \{[^}]*margin-left: auto/.test(
    mutate(layoutCss, 'margin-left: auto; margin-right: 2px;', 'margin-right: 2px;'))
  // ② 不再写定位标记（组件已搬到 HeadTools）⇒ 设置页不会滚到界面风格
  const noFlag = !/sessionStorage\.setItem\(STYLE_FOCUS_KEY, 'style'\)[\s\S]{0,80}nav\('\/settings'\)/.test(
    mutate(headToolsSrc, "sessionStorage.setItem(STYLE_FOCUS_KEY, 'style')", 'void 0'))
  return notMiddle && noFlag
})())

ok('M28 卡片不再上报悬停 / 主进程不信这个信号 → D39 翻红', (() => {
  // ① 通道改名 ⇒ 来源校验断言失配
  const noIpc = !/ipcMain\.handle\('card\/hover'/.test(
    mutate(mainSrc, "ipcMain.handle('card/hover'", "ipcMain.handle('card/hoverX'"))
  // ② 主进程不再信「卡片说鼠标在里面」⇒ 只剩几何判定（用户报的就是这种情况）
  const noTrust = !/if \(cardHovered\) \{/.test(
    mutate(mainSrc, 'if (cardHovered) {', 'if (false) {'))
  // ③ 卡片窗口不再上报 true
  const noReport = !/api\.cardHover\(true\)/.test(
    mutate(cardPageSrc, 'try { api.cardHover(true) }', 'try { void 0 }'))
  // ④ preload 丢通道
  const noBridge = !/cardHover: \(inside\) => ipcRenderer\.invoke\('card\/hover'/.test(
    mutate(preloadSrc, "cardHover: (inside) => ipcRenderer.invoke('card/hover'", "cardHoverX: (inside) => ipcRenderer.invoke('card/hover'"))
  return noIpc && noTrust && noReport && noBridge
})())

ok('M29 把两个按钮塞回标题栏（经典模式也显示）→ D38 翻红', (() => {
  // ① 标题栏去掉模式判断 ⇒ 经典模式下标题栏又冒出两个按钮
  const always = !/\{mode !== 'classic' && <StyleButton \/>\}/.test(
    mutate(tbSrc, "{mode !== 'classic' && <StyleButton />}", '<StyleButton />'))
  // ② 账户区不再挂这两个按钮 ⇒ 「勋章左边」落空
  const gone = !/<div className="qq-classic-tools">[\s\S]{0,160}<StyleButton \/>/.test(
    mutate(chatSrc, '<div className="qq-classic-tools">', '<div className="qq-classic-tools-x">'))
  return always && gone
})())

// ── D41 账户区右侧两个图标（2026-12-13：隐藏勋章后放大并靠右）──
ok('D41 账户区右侧只剩天气 + T 恤两个图标，且已放大并顶到最右',
  // ① 账户区右侧容器顶到最右（勋章移除后不再需要把空间让给胶囊）
  /\.qq-classic-right \{[^}]*margin-left: auto/.test(layoutCss) &&
  /\.qq-classic-right \{[^}]*padding-left: 0/.test(layoutCss) &&
  // ② 两个按钮的命中区放大到 36px（24 → 30 → 36，两轮都放大）
  /\.qq-classic-tools \.qq-tb-style \{[^}]*width: 36px/.test(layoutCss) &&
  /\.qq-classic-tools \.qq-tb-style \{[^}]*height: 36px/.test(layoutCss) &&
  /\.qq-classic-tools \.qq-tb-wx \{[^}]*height: 36px/.test(layoutCss) &&
  // ③ 图标本身也放大（T 恤 24px、天气 23px，温度数字 15px）
  /\.qq-classic-tools \.qq-tb-style svg \{[^}]*width: 24px/.test(layoutCss) &&
  /\.qq-classic-tools \.qq-tb-wx svg \{[^}]*width: 23px/.test(layoutCss) &&
  /\.qq-classic-tools \.qq-tb-wx-t \{[^}]*font-size: 15px/.test(layoutCss) &&
  // ④ 组件本体仍只有一份（两处挂载都挂 HeadTools）
  /<div className="qq-classic-tools">[\s\S]{0,160}<StyleButton \/>[\s\S]{0,120}<WeatherButton \/>/.test(chatSrc) &&
  /export function StyleButton\(props: \{ className\?: string \}\)/.test(headToolsSrc))

// ── D42 天气跳窗 2 秒自动消失（2026-12-13 用户口径）──
ok('D42 天气跳窗打开后 2 秒自动消失；鼠标悬停时暂停倒计时（跳窗内的刷新按钮要能点）',
  // ① 时长常量就是 2000ms
  /const WX_POP_AUTO_MS = 2000/.test(headToolsSrc) &&
  // ② 打开时起表、关闭时清表；卸载时也清表（不对已卸载组件 setState）
  /if \(open\) startAuto\(\)\s*else clearAuto\(\)/.test(headToolsSrc) &&
  /useEffect\(\(\) => \(\) => clearAuto\(\), \[clearAuto\]\)/.test(headToolsSrc) &&
  // ③ 定时器真的会 setOpen(false)
  /autoTimer\.current = setTimeout\(\(\) => \{[\s\S]{0,120}setOpen\(false\)[\s\S]{0,60}\}, WX_POP_AUTO_MS\)/.test(headToolsSrc) &&
  // ④ 悬停暂停 / 移出恢复
  /onMouseEnter=\{clearAuto\}/.test(headToolsSrc) &&
  /onMouseLeave=\{startAuto\}/.test(headToolsSrc) &&
  // ⑤ 定时器句柄用 ref 保存（不能用局部变量，否则每次渲染都会重置）
  /const autoTimer = useRef<any>\(null\)/.test(headToolsSrc) &&
  /clearTimeout\(autoTimer\.current\)/.test(headToolsSrc))

ok('M32 天气跳窗不再自动收起 / 图标改回小尺寸 → D41/D42 翻红', (() => {
  const base = { headTools: headToolsSrc, css: layoutCss }
  // ① 去掉 2 秒自动收起的定时器 ⇒ D42 的「定时器会 setOpen(false)」判据失配
  const noAuto = !/autoTimer\.current = setTimeout\(\(\) => \{[\s\S]{0,120}setOpen\(false\)/.test(
    mutate(headToolsSrc,
      'autoTimer.current = setTimeout(() => {\n      autoTimer.current = null\n      setOpen(false)\n    }, WX_POP_AUTO_MS)',
      'autoTimer.current = null'))
  // ② 图标命中区改回 30px ⇒ D41 的「36px」判据失配
  const smallIcon = !/\.qq-classic-tools \.qq-tb-style \{[^}]*width: 36px/.test(
    mutate(layoutCss, 'width: 36px; height: 36px;', 'width: 30px; height: 30px;'))
  return noAuto && smallIcon
})())
ok('M30 把「在线」加回 / 标签去掉 / 不再 nowrap → D40 全部翻红', (() => {
  const base = { chat: chatSrc, card: cardSrc, profile: profileSrc, profileSub: profileSubSrc, loginType: loginTypeSrc, css: layoutCss }
  // ① 把「在线」两字加回副标题 ⇒ 竖排问题复发
  const m1 = Object.assign({}, base, { chat: mutate(chatSrc, '<i className="qq-classic-on" aria-hidden="true" />', '<i className="qq-classic-on" aria-hidden="true" />在线') })
  // ② 改回裸值拼接「local 登录」⇒ 英文标签
  const m2 = Object.assign({}, base, { chat: mutate(chatSrc, '{loginTypeLabel(meP.loginType)}', "{String(meP.loginType) + ' 登录'}") })
  // ③ 真源里删掉中文标签 ⇒ 「本机账号」判据
  const m3 = Object.assign({}, base, { loginType: mutate(loginTypeSrc, "local: '本机账号'", "local: ''") })
  // ④ 样式去掉 nowrap（只动 .qq-classic-sub-t 那一条，别碰其它 12 处 nowrap）
  const m4 = Object.assign({}, base, { css: mutate(layoutCss, '.qq-classic-sub-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }', '.qq-classic-sub-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: normal; }') })
  // 每一种破坏都必须让 D40 判据失配（false）—— 跑的是同一套 d40Checks
  return !d40Checks(m1).every(Boolean) &&
         !d40Checks(m2).every(Boolean) &&
         !d40Checks(m3).every(Boolean) &&
         !d40Checks(m4).every(Boolean)
})())

ok('M31 图标改回小尺寸 / 不再靠右 → D41 翻红', (() => {
  // ① 命中区改回 24px ⇒ D41 的「width: 30px」判据失配
  const small = !/\.qq-classic-tools \.qq-tb-style \{[^}]*width: 36px/.test(
    mutate(layoutCss, '.qq-classic-tools .qq-tb-style { margin: 0; width: 36px; height: 36px;', '.qq-classic-tools .qq-tb-style { margin: 0; width: 24px; height: 24px;'))
  // ② 容器不再靠右（去掉 margin-left:auto）⇒ D41 的「顶到最右」判据失配
  const notRight = !/\.qq-classic-right \{[^}]*margin-left: auto/.test(
    mutate(layoutCss, 'margin-left: auto; padding-left: 0;', 'margin-left: 0; padding-left: 6px;'))
  return small && notRight
})())

console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
