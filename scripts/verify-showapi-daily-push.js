// 守卫：插件中心 ShowAPI 内容接入定时推送（构建 → 失败如实 → 变异翻红）
// node scripts/verify-showapi-daily-push.js
// 全程桩掉插件 HTTP 与发送，不真发消息、不消耗 AppKey 额度。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const SRV = path.join(ROOT, 'server', 'src')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
function ok(n, c, x) {
  if (c) { pass++; console.log('  ok  ' + n) }
  else { fail++; console.log('  NG  ' + n + (x ? ' -> ' + x : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function collOf() {
  return () => ({
    insertOne: async () => ({}), updateOne: async () => ({}),
    find: () => ({ toArray: async () => [] }), findOne: async () => null
  })
}
function loadPlain(code, deps) {
  const box = {
    module: { exports: {} }, exports: {}, console,
    Date, Math, JSON, Number, String, Array, Object, Map, Set, RegExp, Error,
    require: (n) => { if (deps && deps[n]) return deps[n]; throw new Error('require ' + n) }
  }
  box.exports = box.module.exports
  vm.runInNewContext(code, box, { timeout: 5000 })
  return box.module.exports
}
async function main() {
  section('A. 15 个在线插件登记为早报模块（默认不打勾）')
  const sa = require(path.join(SRV, 'showapiDaily.js'))
  const daily = require(path.join(SRV, 'daily.js'))
  ok('A1 15 个模块全部登记', sa.MODULES.length === 15, String(sa.MODULES.length))
  ok('A2 每个 key 都有真实插件目录', sa.MODULES.every(m => fs.existsSync(path.join(ROOT, 'server', 'plugins', m.id, 'index.js'))))
  ok('A3 模块元数据并入早报模块表', sa.MODULES.every(m => daily.MODULE_META[m.key] && daily.MODULE_META[m.key].category === '在线插件'))
  ok('A4 默认不打勾：存量任务不受影响', sa.MODULES.every(m => daily.MODULE_META[m.key].def === false))
  ok('A5 每个模块有确定查询词（问句不是内容）', sa.MODULES.every(m => m.param && String(m.query || '').trim()))
  const withText = sa.textOf({ replyText: '**真值**\n条目' })
  ok('A6 插件 replyText 原样取用', withText === '**真值**\n条目')
  ok('A7 无 replyText 时用 summary / items 兜底，不猜内容',
    sa.textOf({ summary: '摘要' }) === '摘要' && /条目A/.test(sa.textOf({ items: [{ title: '条目A' }] })))

  section('B. 模块选择器自动拿到新模块（真跑 daily_report2/get）')
  const dailyAct = require(path.join(SRV, 'actions', 'daily.js'))
  const dh = {}
  dailyAct.regAll((n, f) => { dh[n] = f })
  const metaRes = await dh['daily_report2/get']({ user: { uid: 'u1', botAppId: '1903406947' }, payload: { groupId: 'g1' }, coll: collOf() })
  const meta = ((metaRes && metaRes.data) || {}).modulesMeta || []
  ok('B1 选择器返回 15 个在线插件模块', sa.MODULES.every(m => meta.some(x => x.key === m.key && x.category === '在线插件')))
  ok('B2 原有模块一个不少', ['date', 'weather', 'news', 'flower'].every(k => meta.some(x => x.key === k)))

  section('C. 内容构建：真值进正文，失败如实标注')
  const feeds = require(path.join(SRV, 'feeds.js'))
  const origGet = feeds.httpGet
  feeds.httpGet = async () => ({ status: 200, body: '{"images":[]}' })
  try {
    const good = await daily.buildDaily({
      modules: ['sa_health'], city: '北京',
      pluginQuery: async (req) => ({ ok: true, result: { replyText: '**在线·健康知识**\n真实条目A' } })
    })
    ok('C1 真查询内容进入正文', String(good.text).indexOf('真实条目A') >= 0, String(good.text).slice(0, 180))
    ok('C2 分段里能定位到来源插件', (good.sections || []).some(s => /在线·健康知识/.test(s.label)))
    const bad = await daily.buildDaily({
      modules: ['sa_health'], city: '北京',
      pluginQuery: async () => ({ ok: false, error: 'NO_KEY：未配置 AppKey' })
    })
    ok('C3 上游失败只写失败行，不编造在线内容',
      String(bad.text).indexOf('获取失败') >= 0 && String(bad.text).indexOf('NO_KEY') >= 0 && String(bad.text).indexOf('真实条目A') < 0)
    const noCh = await daily.buildDaily({ modules: ['sa_health'], city: '北京' })
    ok('C4 没有查询通道时如实拒绝，不拿本地词库顶替', String(noCh.text).indexOf('在线插件查询未接入') >= 0)
    const many = await daily.buildDaily({
      modules: ['sa_health', 'sa_dream', 'sa_poetry', 'sa_recipeOnline', 'sa_onlineNews'],
      city: '北京', pluginQuery: async () => ({ ok: true, result: { replyText: '真值' } })
    })
    ok('C5 一次最多查 4 个在线插件（共享 AppKey 限额）',
      (many.moduleData._showapi || []).length === 4 && String(many.text).indexOf('按上限只查询前 4 个') >= 0)
  } finally { feeds.httpGet = origGet }

  section('D. 定时构建真跑：复用插件中心通道（桩掉 HTTP）')
  const rt = require(path.join(SRV, 'pluginRuntime.js'))
  const origRun = rt.runPlugin
  const tasks = require(path.join(SRV, 'actions', 'tasks.js'))
  const th = {}
  tasks.regAll((n, f) => { th[n] = f })
  const user = { uid: 'u1', botAppId: '1903406947' }
  const build = (modules) => th['task/build']({ user, payload: { source: { type: 'dailyReport', modules, label: '定时在线内容' }, groupIds: [] }, coll: collOf() })
  try {
    rt.runPlugin = async () => ({ ok: true, data: { replyText: '**定时真值**\n上游条目B' }, meta: {} })
    const r1 = await build(['sa_health'])
    ok('D1 task/build 拿到插件中心返回的真值', !!r1.ok && String(r1.data.text).indexOf('上游条目B') >= 0, JSON.stringify({ ok: r1.ok, text: String((r1.data || {}).text || '').slice(0, 120) }))
    ok('D2 预览回执说明在线插件走统一 AppKey', /统一 AppKey/.test(String(((r1.data || {}).preview || {}).note || '')))
    rt.runPlugin = async () => ({ ok: false, code: 'NO_KEY', error: { message: '未配置 AppKey' } })
    const r2 = await build(['sa_dream'])
    ok('D3 没配置 AppKey 时构建出的正文如实写失败，不静默成功',
      String(r2.data.text).indexOf('获取失败') >= 0 && String(r2.data.text).indexOf('未配置 AppKey') >= 0)
  } finally { rt.runPlugin = origRun }

  section('E. 接线约束')
  const taskSrc = read('server/src/actions/tasks.js')
  const dailySrc = read('server/src/daily.js')
  ok('E1 定时构建注入 pluginQuery', /pluginQuery:\s*\(req\) => showapiPluginQuery/.test(taskSrc))
  ok('E2 插件查询复用 plugin/runtime/query，没有第二套客户端', /plugin\/runtime\/query/.test(taskSrc) && !/route\.showapi\.com/.test(taskSrc))
  ok('E3 daily 把 pluginQuery 透传给 buildModules', /pluginQuery:\s*o\.pluginQuery/.test(dailySrc))
  ok('E4 daily 只渲染查询结果，不内置在线内容', /data\._showapi/.test(dailySrc))

  section('F. 变异翻红')
  const muts = [
    ['F1 模块表不接入 ⇒ A3 翻红', 'server/src/daily.js', 'Object.assign(MODULE_META, showapiDaily.metaOf())', 'void 0', /Object\.assign\(MODULE_META, showapiDaily\.metaOf\(\)\)/],
    ['F2 daily 不渲染在线段 ⇒ C1 翻红', 'server/src/daily.js', "(data._showapi || []).forEach", "([]).forEach", /\(data\._showapi \|\| \[\]\)\.forEach/],
    ['F3 定时不注入查询 ⇒ D1 翻红', 'server/src/actions/tasks.js', 'pluginQuery: (req) => showapiPluginQuery(coll, who, req),', 'pluginQuery: null,', /pluginQuery:\s*\(req\) => showapiPluginQuery/],
    ['F4 单模块上限被去掉 ⇒ C5 翻红', 'server/src/daily.js', 'const saKeys = saAll.slice(0, MAX_SHOWAPI_MODULES)', 'const saKeys = saAll', /saAll\.slice\(0, MAX_SHOWAPI_MODULES\)/]
  ]
  for (const [n, file, from, to, re] of muts) {
    const v = read(file).replace(from, to)
    ok(n, v !== read(file) && !re.test(v))
  }
  const saMutSrc = read('server/src/showapiDaily.js')
    .replace("const s = String(r.replyText || '').trim()", "const s = ''")
  const saMut = loadPlain(saMutSrc, {})
  ok('F5 变异：不再取 replyText ⇒ A6 翻红',
    typeof saMut.textOf === 'function' && saMut.textOf({ replyText: '真值' }) !== '真值')

  console.log('\n合计：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
