/**
 * CDP 直读：外壳 class / 模式偏好 / 标题栏 DOM 事实（开发期核验，不进回归）
 * 用法：node scripts/cdp-eval.js "expression"
 */
const BASE = 'http://127.0.0.1:' + (process.env.CDP_PORT || '9222')

async function main() {
  const expr = process.argv[2] || '1'
  const shotPath = process.argv[3] || ''
  // CDP_MATCH：按 URL 片段选 target（资料卡小窗是第二个 page target，默认取第一个会选错窗口）
  const match = process.env.CDP_MATCH || ''
  const list = await (await fetch(BASE + '/json/list')).json()
  const pages = list.filter(t => t.type === 'page' && !/win=orb/.test(t.url || ''))
  const page = (match ? pages.find(t => String(t.url || '').indexOf(match) >= 0) : null) ||
    pages[0] || list[0]
  if (!page) throw new Error('没有可用的页面 target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  if (expr !== 'shot') {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    const v = r.result && r.result.result
    console.log(JSON.stringify(v && (v.value !== undefined ? v.value : v), null, 2))
  }
  if (shotPath) {
    await send('Page.enable')
    // 窗口被别的程序挡住时合成器不出帧，captureScreenshot 会一直不返回 ⇒ 先叫到前台再等一帧
    await send('Page.bringToFront')
    await new Promise(r => setTimeout(r, 600))
    // 15s 超时竞速：截图偶发不返回时不能把整个核验卡死
    const shot = await Promise.race([
      send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
      new Promise(r => setTimeout(() => r(null), 15000))
    ])
    if (shot && shot.result && shot.result.data) {
      require('fs').writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'))
      console.log('screenshot → ' + shotPath)
    } else console.log('截图超时/失败')
  }
  try { ws.close() } catch (e) {}
  setTimeout(() => process.exit(0), 300)
}
main().catch(e => { console.error('ERR', e.message); process.exit(1) })
