/**
 * 守卫：Page 公共方法混入器（P1⑦）
 *
 * 用法：node scripts/verify-page-mixin.js
 *
 * 背景：微信 `behaviors` 是 **Component** 专有特性，普通 `Page()` 不支持；
 *       故本仓用纯 JS 混入器 utils/page-mixin.js 提供等价能力。
 *
 * 判据：
 *  ① 混入器语义正确：**页面自身定义优先**，仅当页面未定义时才注入公共实现；
 *  ② 已接入页面运行期仍具备 _groupId，且「有选中项→返回其 id / 空表→返回空串」；
 *  ③ 已接入页面内不再保留自有的 _groupId 定义（确实去重了）；
 *  ④ 接入文件语法可解析、行尾未混用。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const MIN_EXPECTED = 13   // 首批接入数（只增不减；新增接入无需改本行）

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

/* ── ① 混入器语义 ── */
console.log('════ ① 混入器语义 ════')
const mixinPath = path.join(MP, 'utils/page-mixin.js')
if (!fs.existsSync(mixinPath)) { bad('缺少 utils/page-mixin.js'); process.exit(1) }
const { withPageCommon, PAGE_COMMON } = require(mixinPath)
const own = { _groupId() { return 'own' } }
if (withPageCommon(own)._groupId === own._groupId) ok('页面自身定义优先（与 behaviors 同名覆盖规则一致）')
else bad('混入器未遵守「页面自身定义优先」')
const inj = withPageCommon({})
if (typeof inj._groupId === 'function' && inj._groupId === PAGE_COMMON._groupId) ok('页面未定义时注入公共实现')
else bad('未注入公共实现')
if (withPageCommon(own) !== own) ok('返回新对象，不改动原 Page 字面量')
else bad('不应原地修改入参')

/* ── ②③④ 逐页 ── */
console.log('════ ② 已接入页面运行期等价 ════')
const noop = () => {}
global.wx = new Proxy(
  { getStorageSync: () => '', setStorageSync: noop, removeStorageSync: noop, getSystemInfoSync: () => ({ theme: 'light' }), getAppBaseInfo: () => ({ theme: 'light' }) },
  { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)) })
global.getApp = () => ({ globalData: {} })
global.getCurrentPages = () => []
global.Component = () => {}

const files = []
;(function walk(d) {
  fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.js')) files.push(p)
  })
})(path.join(MP, 'pages'))

const users = files.filter((p) => fs.readFileSync(p, 'utf8').indexOf('withPageCommon') >= 0)
if (users.length >= MIN_EXPECTED) ok('接入页面数 ' + users.length + '（≥ ' + MIN_EXPECTED + '）')
else bad('接入页面数 ' + users.length + ' 低于预期 ' + MIN_EXPECTED)

users.forEach((p) => {
  const rel = path.relative(MP, p).split(path.sep).join('/')
  const src = fs.readFileSync(p, 'utf8')
  try { new vm.Script(src, { filename: rel }) } catch (e) { bad('语法 ' + rel + ' :: ' + e.message); return }
  const cr = (src.match(/\r/g) || []).length
  const lf = (src.match(/\n/g) || []).length
  if (cr !== 0 && cr !== lf) { bad('MIXED 行尾 ' + rel); return }
  let cap = null
  global.Page = (o) => { cap = o }
  try { delete require.cache[require.resolve(p)]; require(p) }
  catch (e) { bad('加载 ' + rel + ' :: ' + e.message); return }
  if (!cap) { bad('未捕获 Page ' + rel); return }
  if (typeof cap._groupId !== 'function') { bad('缺 _groupId ' + rel); return }
  if (cap._groupId.call({ data: { groupPickerList: [{ id: 'g0' }, { id: 'g1' }], groupIndex: 1 } }) !== 'g1') { bad('_groupId 取值异常 ' + rel); return }
  if (cap._groupId.call({ data: { groupPickerList: [], groupIndex: 0 } }) !== '') { bad('_groupId 空表未返回空串 ' + rel); return }
  if (new RegExp('^ {2}_groupId\\s*\\(', 'm').test(src)) { bad('仍保留自有 _groupId ' + rel); return }
  ok(rel)
})

console.log('')
console.log(fail === 0 ? '✅ 页面混入器守卫全部通过' : '❌ 页面混入器守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
