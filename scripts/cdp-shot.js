/**
 * CDP 截图 + DOM 事实核对（开发期视觉验收用，不进回归）
 * 用法：node scripts/cdp-shot.js "#/c2c" scripts/_shot.png
 * 前置：node scripts/run-electron-cdp.js（9222 端口）
 */
const fs = require('fs')

const BASE = 'http://127.0.0.1:' + (process.env.CDP_PORT || '9222')

async function main() {
  const hash = process.argv[2] || '#/c2c'
  const out = process.argv[3] || 'scripts/_shot.png'
  const list = await (await fetch(BASE + '/json/list')).json()
  const page = list.find(t => t.type === 'page' && !/win=orb/.test(t.url || '')) || list[0]
  if (!page) throw new Error('没有可用的页面 target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })

  await send('Page.enable')
  // 等应用挂载完成：主进程要先把后端 ensure 完才 createWindow，冷启动可能要十几秒，
  // 所以这里最多等 60s（图标栏出现 = React 已挂载、导航可点）。
  let railReady = false
  for (let i = 0; i < 240; i++) {
    const r = await send('Runtime.evaluate', { expression: "document.querySelectorAll('.qq-rail-item').length > 0", returnByValue: true })
    if (r.result && r.result.result && r.result.result.value === true) { railReady = true; break }
    await new Promise(res => setTimeout(res, 250))
  }
  if (!railReady) console.log('⚠ 图标栏 60s 内未出现（可能停在登录页）')
  await new Promise(res => setTimeout(res, 1200))
  // 用「点图标栏」驱动导航（真实用户路径）：直接改 location.hash 会被启动期重定向覆盖。
  const pathOnly = hash.replace(/^#/, '').split('?')[0]
  let clickedOk = false
  for (let i = 0; i < 12 && !clickedOk; i++) {
    const clicked = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(()=>{const b=document.querySelector('.qq-rail-item[data-path="${pathOnly}"]');if(!b)return false;b.click();return true})()`
    })
    clickedOk = !!(clicked.result && clicked.result.result && clicked.result.result.value)
    if (!clickedOk) await new Promise(res => setTimeout(res, 800))
  }
  if (!clickedOk) {
    console.log('⚠ 图标栏未找到 ' + pathOnly + '，退回改 hash')
    await send('Runtime.evaluate', { expression: 'location.hash=' + JSON.stringify(hash) })
  }
  // 等 HashRouter 真正切过去（登录/门控可能改写 hash），最多 6 秒
  for (let i = 0; i < 30; i++) {
    const r = await send('Runtime.evaluate', { expression: 'location.hash', returnByValue: true })
    if (r.result && r.result.result && r.result.result.value === hash) break
    await new Promise(res => setTimeout(res, 200))
  }
  await new Promise(r => setTimeout(r, 1500))

  const shot = await send('Page.captureScreenshot', { format: 'png' })
  if (shot.result && shot.result.data) fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'))

  const probe = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `JSON.stringify({
      hash: location.hash,
      title: document.title,
      railItems: document.querySelectorAll('.qq-rail-item').length,
      railActive: (document.querySelector('.qq-rail-item.active')||{}).title || '',
      segs: [...document.querySelectorAll('.qq-seg button')].map(b => b.textContent),
      segActive: (document.querySelector('.qq-seg button.active')||{}).textContent || '',
      groupHeads: [...document.querySelectorAll('.qq-group-head')].map(n => n.textContent.trim()),
      peerRows: document.querySelectorAll('.qq-peer').length,
      convTitle: (document.querySelector('.qq-conv-title b')||{}).textContent || '',
      msgs: document.querySelectorAll('.qq-msg').length,
      bubbles: document.querySelectorAll('.qq-bubble').length,
      tools: document.querySelectorAll('.qq-tool').length,
      emptyText: (document.querySelector('.qq-empty')||{}).textContent || '',
      contentFull: !!document.querySelector('.content.content-full'),
      err: (document.querySelector('.qq-errline')||{}).textContent || ''
    })`
  })
  console.log(probe.result && probe.result.result && probe.result.result.value)
  console.log('screenshot → ' + out)
  ws.close()
}

main().catch(e => { console.error('失败：' + (e && e.message || e)); process.exit(1) })
