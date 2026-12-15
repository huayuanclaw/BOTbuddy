'use strict'
// 本地迭代时「npm run build 完，窗口自动刷新」。
// ---------------------------------------------------------------------------
// 背景：桌面端 loadFile(dist/index.html)，已打开的渲染进程不会因磁盘产物变化而重载。
// 于是经常出现「源码/守卫全绿，但用户眼前还是旧界面」——本轮用户连发两次同一张
// 服务开关截图就是这么来的（dist 17:24 构建，窗口 17:08 加载）。
//
// 只在开发态（非打包、未接 dev server）启用：正式分发版走 electron-updater，
// 不该靠文件监听刷新；vite dev server 自带 HMR，也不需要。
const fs = require('fs')
const path = require('path')

// 指纹必须包含 assets 下的**文件名**：Vite 每次构建换 hash，文件内容变了名字就变，
// 单看 index.html 的 mtime 在「只改了 chunk 内容」时会漏判。
function fingerprint(distDir) {
  try {
    const idx = path.join(distDir, 'index.html')
    const st = fs.statSync(idx)
    let names = ''
    const assets = path.join(distDir, 'assets')
    if (fs.existsSync(assets)) {
      names = fs.readdirSync(assets).filter(n => /\.(js|css)$/.test(n)).sort().join('|')
    }
    return st.mtimeMs + '|' + st.size + '|' + names
  } catch (e) {
    return ''                       // dist 还没生成：不刷、不报错
  }
}

// 监听 dist 根 + assets 两个目录（Windows 下 fs.watch 的 recursive 不可靠）。
// 构建时文件是连续写入的，必须防抖，否则一次 build 会触发十几次 reload。
function createDistWatcher(opts) {
  const distDir = opts.distDir
  const wait = Number(opts.debounceMs || 1200)
  const onChange = opts.onChange || function () {}
  let current = fingerprint(distDir)
  let timer = null
  const watchers = []

  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(function () {
      const next = fingerprint(distDir)
      if (next && next !== current) { current = next; onChange(next) }
    }, wait)
  }

  for (const t of [distDir, path.join(distDir, 'assets')]) {
    try {
      watchers.push(fs.watch(t, { persistent: false }, schedule))
    } catch (e) { /* assets 不存在时只监听根目录即可 */ }
  }

  return {
    get current() { return current },
    stop() {
      clearTimeout(timer)
      for (const w of watchers) { try { w.close() } catch (e) {} }
    }
  }
}

module.exports = { fingerprint, createDistWatcher }
