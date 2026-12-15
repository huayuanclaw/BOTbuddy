/**
 * v1.2.4 验证：网页经典模式「全部内页」收窄为 420px QQ 主面板窄窗。
 * 用真实构建 CSS + Edge headless 1440px 视口读取 computed style（CDP 模式）。
 * 同时验证：效率模式 / 桌面 Electron(无 data-wb-web) 零影响。
 */
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const WebSocket = require(path.join(__dirname, '..', 'workbench', 'node_modules', 'ws'))

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const PORT = 9333
const DIST = path.join(__dirname, '..', 'desktop', 'dist')
const cssFiles = fs.readdirSync(path.join(DIST, 'assets')).filter(f => /^index-.*\.css$/.test(f))
if (!cssFiles.length) throw new Error('未找到构建 CSS')
const CSS = fs.readFileSync(path.join(path.join(DIST, 'assets'), cssFiles[0]), 'utf8')

function shell(id, pageClass, modeClass, inner) {
  // 真实 DOM：.page-xxx 是 <main class="content"> 的子元素（AppRoutes 渲染的页面根），不在 app-shell 上
  return `<div class="app-shell qq-shell mode-${modeClass} style-paper day" id="${id}"><div class="app-body"><main class="content"><div class="${pageClass}">${inner}</div></main></div></div>`
}
const pages = [
  ['dashboard', 'page-dashboard', '<div class="stats-grid"><i></i><i></i><i></i><i></i></div>'],
  ['commands', 'page-commands', '<div class="mod-grid"><i></i><i></i></div><div class="l1-grid menu-level cols-3"><i></i><i></i><i></i></div>'],
  ['group', 'page-group', '<div class="gmg-cards"><i></i></div><div class="gmg-body"><i></i></div><div class="gmg-nav"><i></i></div>'],
  ['subscribe', 'page-subscribe', '<div class="subc-tpl-grid"><i></i><i></i></div><div class="subl-body"><i></i></div>'],
  ['channel', 'page-channel', '<div class="chg-body"><i></i></div><div class="chg-nav"><i></i></div>'],
  ['ai', 'page-ai', '<div class="ai-keys-row"><label></label><input/></div>'],
  ['control', 'page-control', '<div class="ctl-tiles"><i></i><i></i></div><div class="entry-row"><i></i></div>'],
  ['profile', 'page-profile', '<div class="sec-grid"><label></label><input/></div>'],
  ['settings', 'page-settings', '<div class="field"><label></label><input/></div>'],
]

let body = ''
body += shell('s-eff', '', 'efficiency', '<div class="stats-grid"><i></i></div>')
pages.forEach(([name, cls, inner]) => { body += shell('s-' + name, cls, 'classic', inner) })
body += `<div class="app-shell qq-shell mode-classic page-full" id="s-c2c"><div class="app-body"><div class="content content-full"></div></div></div>`
const webHtml = `<!doctype html><html lang="zh" data-wb-web="1"><head><meta charset="utf-8"><style>${CSS}</style></head><body>${body}</body></html>`
const deskHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${CSS}</style></head><body>${shell('s-desk', 'page-dashboard', 'classic', '<div class="stats-grid"><i></i></div>')}</body></html>`

const PROBE = `
(function(){
  function cs(el,p){return getComputedStyle(el)[p]}
  function num(v){return Math.round(parseFloat(v)||0)}
  function gridCols(el){return cs(el,'gridTemplateColumns').split(' ').filter(Boolean).length}
  function q(s,root){return (root||document).querySelector(s)}
  function row(id){
    var s=document.getElementById(id); if(!s) return null
    var c=q('.content',s); var out={shellW:num(cs(s,'width')),margin:cs(s,'marginLeft'),radius:cs(s,'borderRadius')}
    if(c) out.contentPad=cs(c,'paddingTop')
    var g; if(g=q('.stats-grid',s)) out.statsCols=gridCols(g)
    if(g=q('.mod-grid',s)) out.modCols=gridCols(g)
    if(g=q('.l1-grid.menu-level.cols-3',s)) out.menuCols=gridCols(g)
    if(g=q('.gmg-cards',s)) out.gmgCardsCols=gridCols(g)
    if(g=q('.gmg-body',s)) out.gmgBodyCols=gridCols(g)
    if(g=q('.subc-tpl-grid',s)) out.tplCols=gridCols(g)
    if(g=q('.subl-body',s)) out.sublCols=gridCols(g)
    if(g=q('.chg-body',s)) out.chgCols=gridCols(g)
    if(g=q('.ctl-tiles',s)) out.ctlCols=gridCols(g)
    if(g=q('.entry-row',s)) out.entryCols=gridCols(g)
    if(g=q('.sec-grid',s)) out.secCols=gridCols(g)
    if(g=q('.ai-keys-row',s)) out.aiCols=gridCols(g)
    var f=q('.field',s); if(f) out.fieldDir=cs(f,'flexDirection')
    return out
  }
  var ids=['s-eff','s-dashboard','s-commands','s-group','s-subscribe','s-channel','s-ai','s-control','s-profile','s-settings','s-c2c','s-desk']
  var r={}; ids.forEach(function(id){r[id]=row(id)})
  return r
})()
`

const tmpProfile = path.join(require('os').tmpdir(), 'wb-narrow-' + Date.now())

const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + tmpProfile,
  '--window-size=1440,900',
  'about:blank'
], { stdio: 'ignore' })

const BASE = 'http://127.0.0.1:' + PORT
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function cdpTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(BASE + '/json/list')).json()
      const page = list.find(t => t.type === 'page')
      if (page) return page
    } catch (e) {}
    await sleep(250)
  }
  throw new Error('CDP 未就绪')
}

async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  ws.on('message', e => { const m = JSON.parse(e); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } })
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  ws.close()
  if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text)
  return r.result && r.result.result && r.result.result.value
}

async function setHtml(page, html) {
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.on('message', e => { const m = JSON.parse(e); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } })
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  await send('Runtime.evaluate', { expression: 'document.open();document.write(' + JSON.stringify(html) + ');document.close()' })
  await sleep(200)
  ws.close()
}

;(async () => {
  const page = await cdpTarget()
  await setHtml(page, webHtml)
  const web = await evaluate(page.webSocketDebuggerUrl, PROBE)
  await setHtml(page, deskHtml)
  const desk = await evaluate(page.webSocketDebuggerUrl, PROBE)

  let pass = 0, fail = 0
  const check = (name, cond, detail) => { if (cond) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')) } else { fail++; console.log('  ✗ ' + name + '  ' + detail) } }

  console.log('Web 经典模式（1440px 视口）：')
  const narrowPages = ['dashboard','commands','group','subscribe','channel','ai','control','profile','settings']
  narrowPages.forEach(p => check(p + ' 外壳收窄 420', web['s-' + p] && web['s-' + p].shellW === 420, 'w=' + (web['s-' + p] && web['s-' + p].shellW)))
  check('c2c 消息页仍收窄 420（保持）', web['s-c2c'].shellW === 420, 'w=' + web['s-c2c'].shellW)
  check('dashboard 统计卡 2 列', web['s-dashboard'].statsCols === 2, 'cols=' + web['s-dashboard'].statsCols)
  check('commands 模块总览 2 列', web['s-commands'].modCols === 2, 'cols=' + web['s-commands'].modCols)
  check('commands 三列菜单压到 2 列', web['s-commands'].menuCols === 2, 'cols=' + web['s-commands'].menuCols)
  check('group 卡片单列', web['s-group'].gmgCardsCols === 1, 'cols=' + web['s-group'].gmgCardsCols)
  check('group 主体单列', web['s-group'].gmgBodyCols === 1, 'cols=' + web['s-group'].gmgBodyCols)
  check('subscribe 模板 2 列', web['s-subscribe'].tplCols === 2, 'cols=' + web['s-subscribe'].tplCols)
  check('subscribe 主体单列', web['s-subscribe'].sublCols === 1, 'cols=' + web['s-subscribe'].sublCols)
  check('channel 主体单列', web['s-channel'].chgCols === 1, 'cols=' + web['s-channel'].chgCols)
  check('control 磁贴 2 列', web['s-control'].ctlCols === 2, 'cols=' + web['s-control'].ctlCols)
  check('control 入口单列', web['s-control'].entryCols === 1, 'cols=' + web['s-control'].entryCols)
  check('profile 密保网格单列', web['s-profile'].secCols === 1, 'cols=' + web['s-profile'].secCols)
  check('AI 密钥行单列', web['s-ai'].aiCols === 1, 'cols=' + web['s-ai'].aiCols)
  check('settings 表单字段竖排', web['s-settings'].fieldDir === 'column', 'dir=' + web['s-settings'].fieldDir)

  console.log('零影响对照：')
  check('效率模式外壳满宽（不收窄）', web['s-eff'].shellW > 1000, 'w=' + web['s-eff'].shellW)
  check('桌面 Electron(无 data-wb-web) 经典模式满宽', desk['s-desk'].shellW > 1000, 'w=' + desk['s-desk'].shellW)

  console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过')
  try { edge.kill('force') } catch (e) {}
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('ERR', e.message); try { edge.kill('force') } catch (_) {}; process.exit(1) })
