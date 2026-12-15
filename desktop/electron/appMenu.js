'use strict'
// 应用菜单模板（中文）——纯函数，不 require electron，裸 Node 可直接跑（守卫会真跑它）。
//
// 🚨 不调 Menu.setApplicationMenu 时 Electron 会挂上**英文默认菜单**
//    （File / Edit / View / Window / Help），中文界面里很突兀。
//    这里只产出「模板数据」，真正 buildFromTemplate / 设置菜单由 main.js 做，
//    好处是菜单结构可以离线断言，不必起 Electron。
//
// 行为一律用 role（undo/copy/zoomIn/quit…）交给 Electron 原生实现，不自己造轮子：
// 快捷键、焦点窗口判定、macOS 的窗口语义都由系统处理。
const TOP_LABELS = ['文件', '编辑', '视图', '帮助']

function templateOf(opts) {
  const o = opts || {}
  const isMac = o.isMac === true
  const openDir = typeof o.openDir === 'function' ? o.openDir : function () {}
  const about = typeof o.about === 'function' ? o.about : function () {}
  const checkUpdate = typeof o.checkUpdate === 'function' ? o.checkUpdate : function () {}
  const tpl = []

  // macOS 的「应用菜单」是系统约定（关于 / 隐藏 / 退出），一并中文化
  if (isMac) {
    tpl.push({
      label: 'BOTbuddy',
      submenu: [
        { label: '关于 BOTbuddy', click: about },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 BOTbuddy' },
        { role: 'hideOthers', label: '隐藏其它' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 BOTbuddy' }
      ]
    })
  }

  tpl.push({
    label: '文件',
    submenu: [
      { label: '打开数据目录', click: function () { openDir('data') } },
      { label: '打开日志目录', click: function () { openDir('log') } },
      { type: 'separator' },
      isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' }
    ]
  })

  tpl.push({
    label: '编辑',
    submenu: [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' }
    ]
  })

  tpl.push({
    label: '视图',
    submenu: [
      { role: 'reload', label: '重新加载' },
      { role: 'forceReload', label: '强制重新加载' },
      { role: 'toggleDevTools', label: '开发者工具' },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '全屏' }
    ]
  })

  // 🚨 2026-12-12 用户口径：「窗口」这一项与标题栏右侧的最小化 / 最大化 / 关闭三个按钮
  //    完全重复，直接从菜单里删掉（最小化 / 关闭仍可用标题栏按钮与快捷键）。
  tpl.push({
    label: '帮助',
    submenu: [
      { label: '检查更新', click: checkUpdate },
      { label: '关于 BOTbuddy', click: about },
      { label: '打开日志目录', click: function () { openDir('log') } }
    ]
  })

  return tpl
}

module.exports = { TOP_LABELS, templateOf }
