// 守卫：桌面端窗口标题不带「桌面版」+ 应用菜单必须是中文（不再露出 Electron 英文默认菜单）
// node scripts/verify-desktop-menu-zh.js
//
// 现场问题（2026-12-10）：标题栏是「BOTbuddy 桌面版」，菜单栏是 File / Edit / View / Window / Help。
// 根因：① 窗口标题来自 dist/index.html 的 <title>（页面标题会覆盖 BrowserWindow.title）；
//      ② 主进程从未调用 Menu.setApplicationMenu ⇒ Electron 自动挂上英文默认菜单。
// 判据：菜单模板抽到 electron/appMenu.js（纯函数，裸 Node 可真跑），此处真跑模板 + 变异翻红。
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
function ok(n, c, x) {
  if (c) { pass++; console.log('  ok  ' + n) }
  else { fail++; console.log('  NG  ' + n + (x ? ' -> ' + x : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
const CN = /[\u4e00-\u9fa5]/

function main() {
  section('A. 菜单模板真跑（Win / mac 两种）')
  const appMenu = require(path.join(ROOT, 'desktop', 'electron', 'appMenu.js'))
  const win = appMenu.templateOf({ isMac: false })
  const mac = appMenu.templateOf({ isMac: true })
  ok('A0 模板是纯函数（不依赖 electron）', typeof appMenu.templateOf === 'function' && Array.isArray(win))

  ok('A1 Win 一级菜单 4 项且顺序为 文件/编辑/视图/帮助（「窗口」已按用户要求删除）',
    win.length === 4 && win.map(x => x.label).join('/') === '文件/编辑/视图/帮助',
    win.map(x => x.label).join('/'))

  // 英文默认菜单必须彻底消失（含大小写与 macOS 应用菜单里的 About/Hide/Quit）
  const allLabels = []
  const walk = (items) => {
    for (const it of items || []) {
      if (it.label) allLabels.push(it.label)
      if (Array.isArray(it.submenu)) walk(it.submenu)
    }
  }
  walk(win); walk(mac)
  const EN = ['File', 'Edit', 'View', 'Window', 'Help', 'About', 'Hide', 'Quit', 'Minimize', 'Close', 'Reload']
  ok('A2 没有任何英文默认菜单标签', EN.every(w => allLabels.indexOf(w) < 0),
    allLabels.filter(l => EN.indexOf(l) >= 0).join(','))
  // 品牌名（macOS 应用菜单的 BOTbuddy）允许保持英文，其余可点项必须是中文
  const BRAND = ['BOTbuddy']
  ok('A3 所有可点项都是中文（品牌名除外）',
    allLabels.length > 0 && allLabels.every(l => CN.test(l) || BRAND.indexOf(l) >= 0),
    allLabels.filter(l => !CN.test(l) && BRAND.indexOf(l) < 0).join(','))

  const sub = (tpl, label) => (tpl.find(x => x.label === label) || {}).submenu || []
  const roles = (items) => items.filter(x => x && x.role).map(x => x.role)
  ok('A4 编辑菜单具备撤销/重做/剪切/复制/粘贴/全选',
    ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].every(r => roles(sub(win, '编辑')).indexOf(r) >= 0),
    roles(sub(win, '编辑')).join(','))
  ok('A5 视图菜单保留重新加载 / 开发者工具 / 缩放 / 全屏',
    ['reload', 'forceReload', 'toggleDevTools', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']
      .every(r => roles(sub(win, '视图')).indexOf(r) >= 0),
    roles(sub(win, '视图')).join(','))
  // 2026-12-12 用户口径：「窗口」这一项与标题栏右侧的最小化 / 最大化 / 关闭按钮完全重复，删掉。
  // 最小化 / 关闭仍可点标题栏按钮，快捷键（Ctrl+M / Alt+F4）由系统窗口处理，能力没有丢。
  ok('A6 「窗口」菜单已删除（与标题栏窗口按钮重复），其余菜单项仍在',
    !win.some(x => x.label === '窗口') && sub(win, '文件').length > 0 && sub(win, '视图').length > 0,
    win.map(x => x.label).join('/'))
  ok('A7 文件菜单在 Win 下是退出（quit）', roles(sub(win, '文件')).indexOf('quit') >= 0,
    roles(sub(win, '文件')).join(','))

  // 真跑 click：打开目录 / 关于，必须真的调到注入的回调（不是空壳菜单）
  const opened = []
  let aboutHit = 0
  const tpl = appMenu.templateOf({
    isMac: false,
    openDir: (which) => opened.push(which),
    about: () => { aboutHit++ }
  })
  const clickOf = (tplx, top, label) => {
    const it = ((tplx.find(x => x.label === top) || {}).submenu || []).find(x => x.label === label)
    return it && typeof it.click === 'function' ? it.click : null
  }
  const cData = clickOf(tpl, '文件', '打开数据目录')
  const cLog = clickOf(tpl, '文件', '打开日志目录')
  const cAbout = clickOf(tpl, '帮助', '关于 BOTbuddy')
  if (cData) cData()
  if (cLog) cLog()
  if (cAbout) cAbout()
  ok('A8 「打开数据目录 / 打开日志目录」真的回调宿主', typeof cData === 'function' && typeof cLog === 'function' &&
    opened.join(',') === 'data,log', opened.join(','))
  ok('A9 「关于 BOTbuddy」真的回调宿主', typeof cAbout === 'function' && aboutHit === 1, String(aboutHit))

  ok('A10 macOS 变体首项是应用菜单且含退出', mac[0].label === 'BOTbuddy' &&
    roles(mac[0].submenu).indexOf('quit') >= 0 && mac.length === 5, mac.map(x => x.label).join('/'))

  section('B. 主进程接线 + 窗口标题')
  const mainSrc = read('desktop/electron/main.js')
  ok('B1 主进程真的设置了应用菜单', /Menu\.setApplicationMenu\(buildAppMenu\(\)\)/.test(mainSrc))
  ok('B2 菜单模板走独立模块（可离线断言）', /require\('\.\/appMenu'\)/.test(mainSrc) &&
    /appMenu\.templateOf\(/.test(mainSrc))
  ok('B3 不再自己拼一套菜单模板（避免两份真源）', mainSrc.indexOf("label: '编辑'") < 0)

  const html = read('desktop/index.html')
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || ''
  ok('B4 窗口标题是 BOTbuddy，不带「桌面版」', title.trim() === 'BOTbuddy' && title.indexOf('桌面版') < 0, title)

  const distPath = path.join(ROOT, 'desktop', 'dist', 'index.html')
  if (fs.existsSync(distPath)) {
    const dTitle = (fs.readFileSync(distPath, 'utf8').match(/<title>([^<]*)<\/title>/) || [])[1] || ''
    ok('B5 dist 产物标题同步（改源码必须重建）', dTitle.trim() === 'BOTbuddy' && dTitle.indexOf('桌面版') < 0, dTitle)
  } else {
    ok('B5 dist 未构建，跳过产物断言', true)
  }

  section('C. 变异翻红')
  ok('C1 去掉 setApplicationMenu ⇒ B1 翻红',
    !/Menu\.setApplicationMenu\(buildAppMenu\(\)\)/.test(mainSrc.replace('Menu.setApplicationMenu(buildAppMenu())', '')))
  const mutTpl = JSON.parse(JSON.stringify(win)).map(x => (x.label === '文件' ? Object.assign({}, x, { label: 'File' }) : x))
  ok('C2 一级标签改回英文 ⇒ A1/A2 翻红',
    mutTpl.map(x => x.label).join('/') !== '文件/编辑/视图/窗口/帮助' && mutTpl.some(x => EN.indexOf(x.label) >= 0))
  const mutHtml = html.replace('<title>BOTbuddy</title>', '<title>BOTbuddy 桌面版</title>')
  ok('C3 标题改回「BOTbuddy 桌面版」⇒ B4 翻红',
    ((mutHtml.match(/<title>([^<]*)<\/title>/) || [])[1] || '').indexOf('桌面版') >= 0)

  console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exitCode = 1
}
main()
