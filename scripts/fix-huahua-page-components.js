// 一次性回填：把花园小助手在 flower 端为 app 级全局的 3 个组件
// （ai-assistant-fab / footer-info / state-view）下放到 subpackages/huahua 的
// 每个页面自身的 usingComponents。
// 原因：app.json 全局 usingComponents 不能指向分包内的组件，且会污染 BOTbuddy
// 自身页面（pages/login、pages/dashboard 等），导致 "Component is not found"。
// 本脚本幂等：仅在键不存在时写入，绝不覆盖页面已有组件；页目录缺 .json 时创建。
const fs = require('fs')
const path = require('path')

const HUAHUA = path.join(__dirname, '..', 'miniprogram', 'subpackages', 'huahua')
const COMPS = {
  'ai-assistant-fab': '/subpackages/huahua/components/aiAssistantFab/aiAssistantFab',
  'footer-info': '/subpackages/huahua/components/footerInfo/footerInfo',
  'state-view': '/subpackages/huahua/components/state-view/state-view',
}

function walk(dir, cb) {
  if (!fs.existsSync(dir)) return
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, cb)
    else cb(p)
  }
}

const parts = (p) => p.split(path.sep)
const isPageWxml = (p) => p.endsWith('.wxml') && !parts(p).includes('components')

const pageWxmls = []
walk(HUAHUA, (p) => { if (isPageWxml(p)) pageWxmls.push(p) })

let ensured = 0, created = 0, merged = 0, skipped = 0
for (const wf of pageWxmls) {
  const base = wf.slice(0, -'.wxml'.length)
  const jf = base + '.json'
  const existed = fs.existsSync(jf)
  let obj = existed ? JSON.parse(fs.readFileSync(jf, 'utf8')) : {}
  const before = obj.usingComponents ? Object.keys(obj.usingComponents).length : 0
  obj.usingComponents = obj.usingComponents || {}
  for (const [k, v] of Object.entries(COMPS)) {
    if (!obj.usingComponents[k]) obj.usingComponents[k] = v
  }
  const after = Object.keys(obj.usingComponents).length
  fs.writeFileSync(jf, JSON.stringify(obj, null, 2) + '\n')
  ensured++
  if (!existed) created++
  if (after > before) merged++
  else skipped++
}

console.log(`[OK] huahua 页面 wxml 数: ${pageWxmls.length}`)
console.log(`     已确保 usingComponents 的页面: ${ensured}`)
console.log(`     其中新建 .json: ${created}`)
console.log(`     其中补充了组件条目: ${merged}`)
console.log(`     已含全部 3 组件(无需改): ${skipped}`)
