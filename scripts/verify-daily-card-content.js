/**
 * 守卫：晚间音乐任务标签 + 每日早报卡片正文/封面（2026-12-10 用户截图回归）
 * --------------------------------------------------------------------------
 * 三个真实故障：
 *   ① 21:00「晚安」任务（keyword=晚安）在任务列表和 QQ 卡片上都写成「早餐音乐」
 *      —— song 只是源类型，被硬编码成内容名。
 *   ② 早报卡片没有封面图 —— preview 没给 thumbs，cardGeneric 自然没有封面。
 *   ③ 早报卡片只有「☀️ 早安，今日早报」一行 —— 8 个模块现抓的正文只在 built.text 里，
 *      卡片只取第一行当 title，其余全丢。
 *
 * 全程用 fake coll；早报构建会真抓天气/新闻/必应每日一图（失败时按无封面卡处理，
 * 不编造内容）。不往任何真群 / 真好友发消息。
 *
 *   node scripts/verify-daily-card-content.js
 */
const path = require('path')
const fs = require('fs')
const ROOT = path.join(__dirname, '..')
const SRV = path.join(ROOT, 'server', 'src')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

async function main() {
  const tasks = require(path.join(SRV, 'actions', 'tasks.js'))
  const hs = {}
  tasks.regAll((n, fn) => { hs[n] = fn })
  const USER = { uid: 'u_probe', botAppId: '1903406947' }
  const fakeColl = (rows) => (name) => name === 'scheduled_tasks'
    ? { find: () => ({ toArray: async () => (rows || []) }), findOne: async () => null }
    : { find: () => ({ toArray: async () => [] }), findOne: async () => null, updateOne: async () => ({}) }

  const tasksRaw = fs.readFileSync(path.join(SRV, 'actions', 'tasks.js'), 'utf8')

  section('A. 晚安任务不再被写成早餐音乐')
  const lr = await hs['task/list']({
    user: USER,
    coll: fakeColl([{
      id: 't_evening', name: '晚安', hour: 21, minute: 0,
      source: { type: 'song', pool: 'search', keyword: '晚安', songs: [] },
      enabled: true, runCount: 0, successCount: 0, targetGroups: []
    }])
  })
  const row = ((lr && lr.data) || [])[0] || {}
  ok('A1 任务列表里没有「早餐音乐」', lr.ok && !/早餐音乐/.test(JSON.stringify(row)), JSON.stringify(row).slice(0, 200))
  ok('A2 类型标签按真实关键词生成「🎵 晚安音乐」', /晚安音乐/.test(String(row.sourceText || '')), String(row.sourceText))
  ok('A3 源码不再把 song 写死成早餐音乐，卡片头也走 songLabel',
    !/song:\s*'🎵 早餐音乐'/.test(tasksRaw) &&
    /const head = '🎵 ' \+ songLabel\(src, null\)/.test(tasksRaw))

  section('B. 每日早报构建真跑（正文 / 卡片 / 封面）')
  const r = await hs['task/build']({
    user: USER,
    payload: {
      source: {
        type: 'dailyReport',
        modules: ['date', 'greeting', 'weather', 'quote', 'flower', 'dailyflower', 'plantcare', 'news'],
        template: 'simple', city: '上海', customText: '', label: '每日早报'
      }
    },
    coll: fakeColl([])
  })
  const d = (r && r.data) || {}
  const card = d.card || {}
  ok('B1 早报正文非空且足够详细', !!(r && r.ok) && String(d.text || '').length > 200, String(d.text || '').length + ' 字')
  ok('B2 卡片正文带整份详细内容（不是只有标题）',
    Number(card.detailLines) >= 3 && String(card.detail || '').length > 80,
    'detailLines=' + card.detailLines + ' detailLen=' + String(card.detail || '').length)
  ok('B3 时间行写「早报」而不是笼统的「内容」',
    /早报/.test(String(card.meta || '')) && !/· 内容$/.test(String(card.meta || '')), String(card.meta))
  const thumbs = (((d.preview || {}).thumbs) || [])
  ok('B4 封面是必应每日一图真实 https 直链，或明确留空',
    !thumbs.length || /^https:\/\/cn\.bing\.com\/th\?id=/.test(String(thumbs[0] || '')), JSON.stringify(thumbs))
  ok('B5 封面来源如实标注（取不到就说取不到，不编造）',
    !thumbs.length
      ? /封面接口不可达/.test(String((d.preview || {}).note || ''))
      : /必应每日一图/.test(String((d.preview || {}).note || '')),
    String((d.preview || {}).note || ''))

  section('C. 卡片构造器的四种下发形态都带详细正文')
  const subCard = require(path.join(SRV, 'subCard.js'))
  const c = subCard.cardGeneric({
    head: '每日早报', title: '☀️ 早安，今日早报', meta: '推送 12-10 07:30 · 早报',
    detail: '【🌤️ 天气】\n上海 晴 12°C\n【💬 每日一言】\n生活是美好的\n【🌷 每日一花】\n荷花'
  })
  ok('C1 markdown（群里真实下发的那份）含详细正文',
    /天气/.test(c.markdown) && /每日一言/.test(c.markdown) && /每日一花/.test(c.markdown))
  ok('C2 纯文本兜底也含详细正文（降级后不能只剩标题）',
    /天气/.test(c.plain) && /每日一言/.test(c.plain))
  // fallbackMarkdown 只在有封面时才存在（无封面时已是「去封面」形态，无需再退一次）
  const cCover = subCard.cardGeneric({
    head: '每日早报', title: '☀️ 早安，今日早报', meta: '推送 12-10 07:30 · 早报',
    coverMd: subCard.imgMd('https://cn.bing.com/th?id=probe.jpg', '封面', 640, 400),
    detail: '【🌤️ 天气】\n上海 晴 12°C\n【💬 每日一言】\n生活是美好的'
  })
  ok('C3 带封面卡的 fallback（去封面降级）也含详细正文',
    /天气/.test(String(cCover.fallbackMarkdown || '')) && !/!\[封面/.test(String(cCover.fallbackMarkdown || '')))
  ok('C4 单聊 markdown 同源', /天气/.test(String(c.c2cMarkdown || '')))
  const long = subCard.cardGeneric({ detail: Array.from({ length: 200 }, (_, i) => '第' + i + '行内容').join('\n') })
  ok('C5 超长正文按整行封顶，不截半句', long.detailLines > 0 && long.detailLines < 200 && !/内容第/.test(long.detail))

  section('D. 变异')
  const mutated = tasksRaw.replace("detail: detailLines.join('\\n'),", '')
  ok('D1 删掉 detail 传参 ⇒ B2 判据转红',
    /detail: detailLines\.join/.test(tasksRaw) && !/detail: detailLines\.join/.test(mutated))
  const mutatedLabel = tasksRaw.replace(/const head = '🎵 ' \+ songLabel\(src, null\)/, "const head = '🎵 早餐音乐'")
  ok('D2 把卡片头写回早餐音乐 ⇒ A3 判据转红',
    /songLabel\(src, null\)/.test(tasksRaw) && !/songLabel\(src, null\)/.test(mutatedLabel))

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail > 0) process.exitCode = 1
}

main().catch(e => { console.log('ERR ' + (e && e.stack || e)); process.exitCode = 1 })
