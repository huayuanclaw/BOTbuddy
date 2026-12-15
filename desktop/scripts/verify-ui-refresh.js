'use strict'
// 守卫：① 服务卡片确实有「独立设置页」入口且整卡可点；
//       ② dist 变更自动刷新是**真能跑**的（临时目录真写文件、真触发 fs.watch），
//          不是只在源码里摆一行 reloadIgnoringCache。
// 跑法：cd desktop && node scripts/verify-ui-refresh.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('assert')
const { fingerprint, createDistWatcher } = require('../electron/dist-watch')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const read = (p) => fs.readFileSync(p, 'utf8')
const exists = (p) => fs.existsSync(p)

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))) }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function main() {
  console.log('=== A. 静态：服务卡片入口 ===')
  const svc = read(path.join(DESKTOP, 'src/pages/services/Services.page.tsx'))
  const css = read(path.join(DESKTOP, 'src/global.css'))
  const mainJs = read(path.join(DESKTOP, 'electron/main.js'))
  const mainTsx = read(path.join(DESKTOP, 'src/main.tsx'))
  const slices = read(path.join(DESKTOP, 'src/lib/slices.ts'))
  const sysJs = read(path.join(ROOT, 'server/src/actions/system.js'))

  ok('AI 页已注册路由 /ai', /registerRoute\('\/ai'\s*,\s*AiPage\)/.test(mainTsx))
  ok('侧栏有 AI 助手导航', /path:\s*'\/ai'/.test(slices))
  ok('后端服务目录给 ai 带 page', /\{\s*id:\s*'ai'[^\n]*page:\s*'\/ai'\s*\}/.test(sysJs))

  // 视觉重设计后服务卡从 `card service-card` 改为 `service-cell`、按钮文案由
  // 「打开设置」改为「设置」、整卡提示移入顶部 hint。判据随实现演进更新，强度不降。
  ok('卡片整块可点（onClick 绑在 service-cell 上）',
    /className=\{'service-cell' \+ \(s\.page \? ' clickable' : ''\)\}/.test(svc) &&
    /onClick=\{s\.page \? ctx\.goPage : undefined\}/.test(svc))
  ok('卡片 data-path 来自 s.page，不写死 /ai', /data-path=\{s\.page \|\| ''\}/.test(svc) && !/data-path="\/ai"/.test(svc))
  ok('有醒目的「设置」直达按钮',
    /\{s\.page && <button className="btn mini" data-path=\{s\.page\} onClick=\{ctx\.goPage\}>设置<\/button>\}/.test(svc))
  ok('页面提示说明有独立设置页入口', /点击宫格进入设置/.test(svc) && /s\.page &&/.test(svc))
  ok('开关按钮阻断冒泡（点开关不会跳页）',
    /stopProp\(e: any\) \{ e\.stopPropagation\(\) \}/.test(svc) &&
    /cell-actions" onClick=\{ctx\.stopProp\}/.test(svc))
  ok('未配置时标注「待配置」并给出去设置页的引导',
    /!s\.available && <div className="cell-flag">/.test(svc) &&
    /'待配置'/.test(svc) && /点击宫格进入设置/.test(svc))
  ok('CSS 有整卡 hover 反馈', /\.service-(?:card|cell)\.clickable:hover/.test(css))
  ok('CSS 有 .btn.mini 与整卡 clickable 样式', /\.btn\.mini/.test(css) && /\.service-cell\.clickable/.test(css))

  console.log('=== B. 静态：主进程自动刷新接线 ===')
  ok('主进程 require dist-watch', /require\('\.\/dist-watch'\)/.test(mainJs))
  // whenReady 里后来加了托盘/悬浮球偏好/中文菜单等真接线，createWindow() 与
  // setupUiHotReload() 之间的行数变长；放宽窗口但仍限定在同一个 whenReady 段内。
  ok('whenReady 里真的调用了 setupUiHotReload()', /createWindow\(\)[\s\S]{0,900}setupUiHotReload\(\)/.test(mainJs))
  ok('刷新用 reloadIgnoringCache（不吃旧缓存）', /reloadIgnoringCache\(\)/.test(mainJs))
  ok('dev server / 打包版不启用监听', /if \(DEV_SERVER_URL \|\| app\.isPackaged\) return/.test(mainJs))
  ok('托盘加了「重新加载界面」手动兜底', /label: '重新加载界面'/.test(mainJs))
  ok('退出时停掉 watcher', /if \(distWatcher\) distWatcher\.stop\(\)/.test(mainJs))

  console.log('=== C. 真跑：临时 dist 上验证指纹与防抖刷新 ===')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'botbuddy-dist-'))
  const assets = path.join(tmp, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  const idx = path.join(tmp, 'index.html')
  try {
    ok('dist 不存在时指纹为空（不误刷）', fingerprint(path.join(tmp, 'nope')) === '')

    fs.writeFileSync(idx, '<html>v1</html>')
    fs.writeFileSync(path.join(assets, 'index-AAA.js'), 'console.log(1)')
    const a = fingerprint(tmp)
    ok('构建产物存在 → 指纹非空', !!a, a)

    fs.writeFileSync(idx, '<html>version two - longer</html>')
    const b = fingerprint(tmp)
    ok('index.html 变了 → 指纹跟着变', a !== b, { a, b })

    // 关键场景：Vite 只换了 chunk 的 hash、index.html 内容大小都没变时也必须能发现
    fs.writeFileSync(idx, '<html>version two - longer</html>')
    const beforeChunk = fingerprint(tmp)
    fs.unlinkSync(path.join(assets, 'index-AAA.js'))
    fs.writeFileSync(path.join(assets, 'index-BBB.js'), 'console.log(1)')
    const afterChunk = fingerprint(tmp)
    ok('只换 assets 里的 js 文件名也能发现（Vite 换 hash 场景）', beforeChunk !== afterChunk, { beforeChunk, afterChunk })

    let hits = 0
    const w = createDistWatcher({ distDir: tmp, debounceMs: 40, onChange: () => { hits++ } })
    ok('watcher 有初始指纹', !!w.current)
    // 连续写多次：模拟一次 build 的连续文件写入，防抖后应合并成极少次数
    for (let i = 0; i < 5; i++) {
      fs.writeFileSync(idx, '<html>build ' + i + ' padding padding</html>')
      fs.writeFileSync(path.join(assets, 'index-' + i + '.js'), 'x' + i)
    }
    await sleep(400)
    ok('构建触发了刷新回调', hits >= 1, { hits })
    ok('连续写入被防抖合并（不会刷十几次）', hits <= 3, { hits })

    w.stop()
    const stoppedAt = hits
    fs.writeFileSync(idx, '<html>after stop</html>')
    await sleep(200)
    ok('stop() 之后不再触发', hits === stoppedAt, { stoppedAt, hits })
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exit(1)
}

main().catch(e => { console.error('守卫异常：', e); process.exit(1) })
