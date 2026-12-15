'use strict'
// 守卫：P8「小程序全量能力对齐」的**接线层**。
// 前四个守卫验的是各模块自身，这个验的是「新引擎真的被接进主链路」——
// 否则会出现「每个模块单测全绿，但线上一点反应都没有」的假完成。
// 跑法：cd server && node scripts/verify-p8-wiring.js
const fs = require('fs')
const path = require('path')

const SERVER = path.join(__dirname, '..')
const ROOT = path.join(SERVER, '..')
const DESKTOP = path.join(ROOT, 'desktop')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const S = (p) => fs.readFileSync(path.join(SERVER, p), 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))) }
}

// 先剔注释再断言：注释里写明「不要这么做」的旧写法不该被误判为实现
function stripComments(src) {
  let out = '', state = 'code'
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++ } continue }
    out += c
  }
  return out
}

function fakeDb() {
  const store = {}
  const eq = (v, q) => {
    if (q && typeof q === 'object' && !(q instanceof Date)) {
      if ('$ne' in q) return v !== q.$ne
      if ('$in' in q) return q.$in.indexOf(v) >= 0
      if ('$gte' in q) return v >= q.$gte
      if ('$lte' in q) return v <= q.$lte
      return Object.keys(q).every(k => eq(v === undefined ? undefined : (typeof v === 'object' && v !== null ? v[k] : v), q[k]))
    }
    return v === q
  }
  const match = (row, q) => !q || Object.keys(q).every(k => eq(row[k], q[k]))
  return {
    _store: store,
    collection(n) {
      const rows = store[n] = store[n] || []
      return {
        findOne: async (q) => rows.find(r => match(r, q)) || null,
        find: (q) => ({ toArray: async () => rows.filter(r => match(r, q)) }),
        insertOne: async (d) => { rows.push(Object.assign({}, d)); return { ok: 1 } },
        updateOne: async (q, u) => {
          const r = rows.find(x => match(x, q))
          if (r && u && u.$set) Object.assign(r, u.$set)
          return { ok: 1 }
        },
        deleteOne: async (q) => {
          const i = rows.findIndex(r => match(r, q))
          if (i >= 0) rows.splice(i, 1)
          return { ok: 1 }
        },
        countDocuments: async () => rows.length
      }
    }
  }
}

async function main() {
  console.log('=== A. 前置：新模块确实存在且非空 ===')
  const files = [
    'server/src/data/commandDefs.js', 'server/src/data/menuCatalog.js',
    'server/src/replyCatalog.js', 'server/src/interactionEngine.js',
    'server/src/keyboard.js', 'server/src/data/groupToolSpecs.js',
    'server/src/actions/groupTools.js', 'server/src/actions/interaction.js',
    'server/src/eventBridge.js',
    'desktop/src/data/groupTools.ts',
    'desktop/src/pages/group/GroupTools.page.tsx',
    'desktop/src/pages/group/GroupToolDetail.page.tsx'
  ]
  for (const f of files) ok('存在且非空：' + f, fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).size > 200)

  const catalog = require(path.join(SERVER, 'src/replyCatalog'))
  const kbd = require(path.join(SERVER, 'src/keyboard'))
  const engine = require(path.join(SERVER, 'src/interactionEngine'))
  const specs = require(path.join(SERVER, 'src/data/groupToolSpecs'))
  const actions = require(path.join(SERVER, 'src/actions'))
  const webhook = require(path.join(SERVER, 'src/webhook'))
  const gateway = require(path.join(SERVER, 'src/qqGateway'))
  const qq = require(path.join(SERVER, 'src/qqClient'))
  const bridge = require(path.join(SERVER, 'src/eventBridge'))

  console.log('=== B. 真跑：数据规模（防「空数据全绿」）===')
  const st = catalog.stats()
  ok('命令定义 > 200 条', st.commands > 200, st.commands)
  ok('官方键盘 > 60 套', st.withKeyboard > 60, st.withKeyboard)
  ok('别名 > 300 个', st.aliases > 300, st.aliases)
  ok('群工具 23 项 / 4 分类', specs.stats().tools === 23 && specs.stats().categories === 4, specs.stats())
  ok('交互事件类型 >= 5', engine.INTERACTION_EVENTS.length >= 5, engine.INTERACTION_EVENTS.length)

  console.log('=== C. 真跑：action 注册与调用 ===')
  const db = fakeDb()
  const coll = (n) => db.collection(n)
  const user = { uid: 'u_p8', ownerUserId: 'u_p8', botAppId: '1903408736' }
  const call = (a, p) => actions.dispatch(a, { user, payload: p || {}, coll })

  const cat = await call('grouptool/catalog')
  const cats = (cat && cat.data && cat.data.categories) || []
  const tileCount = cats.reduce((n, c) => n + ((c && c.items) || []).length, 0)
  // 真实契约是 { total, categories:[{id,items[]}], stats }，不是扁平 tools 数组
  ok('grouptool/catalog 真返回 23 项 / 4 分类',
    !!(cat && cat.ok && cat.data && cat.data.total === 23 && cats.length === 4 && tileCount === 23),
    { total: cat && cat.data && cat.data.total, cats: cats.length, tileCount })
  ok('groupTools + interaction 域已注册', !!actions.handlers['grouptool/dispatch'] && !!actions.handlers['button/send'])

  const noBot = await actions.dispatch('grouptool/dispatch', {
    user: { uid: 'u_p8', botAppId: '' }, payload: { cmd: '运势', text: '运势' }, coll
  })
  ok('缺 botAppId 时群工具 fail-closed', !!(noBot && (!noBot.ok || (noBot.data && noBot.data.handled === false))), noBot && noBot.message)

  const click = await call('button/click_test', { data: '帮助' })
  ok('button/click_test 真命中主菜单', !!(click && click.ok && click.data && click.data.handled === true), click && click.message)
  ok('点击落 interaction_logs', (db._store['interaction_logs'] || []).length > 0)

  console.log('=== D. 真跑：webhook 业务分发已接通 ===')
  const installed = bridge.install(db)
  ok('install() 真注册消息 + 交互 handler', !!(installed && installed.installed && installed.messageEvents >= 2 && installed.interactionEvents >= 5), installed)
  ok('isInstalled() 为真', bridge.isInstalled() === true)
  // 2026-11-06：群 @ 事件 QQ 有两个名字，只登记一个会让 GROUP_MESSAGE_CREATE 整批静默丢弃。
  // 2026-12-11：补频道私信 DIRECT_MESSAGE_CREATE —— HTTP 回调链路此前只落库不回复。
  // 判据跟着功能演进：4 类且与网关/事件分类双向一致。
  ok('MESSAGE_EVENTS 含 C2C + 两个群 @ 别名 + 频道私信（网关认识的全部消息类）',
    bridge.MESSAGE_EVENTS.length === 4 &&
    bridge.MESSAGE_EVENTS.indexOf('C2C_MESSAGE_CREATE') >= 0 &&
    bridge.MESSAGE_EVENTS.indexOf('GROUP_AT_MESSAGE_CREATE') >= 0 &&
    bridge.MESSAGE_EVENTS.indexOf('GROUP_MESSAGE_CREATE') >= 0 &&
    bridge.MESSAGE_EVENTS.indexOf('DIRECT_MESSAGE_CREATE') >= 0)
  ok('MESSAGE_EVENTS 与网关 isGroupMessageEvent 双向一致',
    bridge.MESSAGE_EVENTS.filter(t => t !== 'C2C_MESSAGE_CREATE' && t !== 'DIRECT_MESSAGE_CREATE')
      .every(t => require(path.join(SERVER, 'src', 'groupRegistry')).isGroupMessageEvent(t)) &&
    !require(path.join(SERVER, 'src', 'groupRegistry')).isGroupMessageEvent('C2C_MESSAGE_CREATE') &&
    !require(path.join(SERVER, 'src', 'groupRegistry')).isGroupMessageEvent('DIRECT_MESSAGE_CREATE'))
  ok('webhook EVENT_KINDS 把两个群 @ 别名都归为 group_at',
    webhook.EVENT_KINDS.GROUP_AT_MESSAGE_CREATE === 'group_at' &&
    webhook.EVENT_KINDS.GROUP_MESSAGE_CREATE === 'group_at')
  ok('webhook EVENT_KINDS 把频道私信归为 dm（否则回调只落库不回复）',
    webhook.EVENT_KINDS.DIRECT_MESSAGE_CREATE === 'dm')
  ok('webhook EVENT_KINDS 含 INTERACTION_CREATE', webhook.EVENT_KINDS.INTERACTION_CREATE === 'interaction')
  ok('webhook 保留 registerHandler 导出', typeof webhook.registerHandler === 'function')
  ok('qqGateway 导出 handleInteractionEvent', typeof gateway.handleInteractionEvent === 'function')
  ok('qqClient 导出 sendRichMessage', typeof qq.sendRichMessage === 'function')
  const official = kbd.toOfficial([[{ label: '帮助', data: '帮助' }]])
  ok('keyboard.toOfficial 产出合法官方结构', kbd.validate(official).ok)

  console.log('=== E. 静态：回复链顺序与发送形态 ===')
  const gw = stripComments(S('src/qqGateway.js'))
  const idxTpl = gw.indexOf('replyCatalog.lookupTemplate')
  const idxTool = gw.indexOf("actions.dispatch('grouptool/dispatch'")
  const idxCmd = gw.indexOf('replyCatalog.matchCommand')
  const idxAI = gw.indexOf('aiService.replyFor')
  const idxMenu = gw.indexOf('replyEngine.build(')
  ok('四级模板链在群工具之前', idxTpl > 0 && idxTool > idxTpl, { idxTpl, idxTool })
  ok('群工具真交互在命令库静态默认之前（否则只回说明不执行）', idxTool > 0 && idxCmd > idxTool, { idxTool, idxCmd })
  ok('命令库在 AI 之前', idxCmd > 0 && idxAI > idxCmd, { idxCmd, idxAI })
  ok('AI 在菜单兜底之前', idxAI > 0 && idxMenu > idxAI, { idxAI, idxMenu })
  ok('带 keyboard 时走 sendRichMessage', gw.indexOf('qq.sendRichMessage') > 0)
  ok('按钮事件在 handleIncoming 开头分流', gw.indexOf('isInteractionEvent(t)') > 0)
  ok('eventBridge 在进程启动时 install', stripComments(S('src/index.js')).indexOf("require('./eventBridge').install(db)") > 0)
  ok('menu/set 生成官方键盘', stripComments(S('src/actions/menu.js')).indexOf('kbd.toOfficial') > 0)

  console.log('=== F. 静态：前端入口、状态、路由 ===')
  const mainTsx = stripComments(R('desktop/src/main.tsx'))
  ok('注册 /group/tools 与 /group/tool', /registerRoute\('\/group\/tools',\s*GroupToolsPage\)/.test(mainTsx) && /registerRoute\('\/group\/tool',\s*GroupToolDetailPage\)/.test(mainTsx))
  const router = stripComments(R('desktop/src/wx/router.tsx'))
  ok('normalize 保留 query（不再 split 丢参）', router.indexOf('const q = url.indexOf') > 0 && router.indexOf('url.slice(q)') > 0 && router.indexOf("url.split('?')[0]") < 0)
  ok('Guard 用 navRequiresBot 做门控', router.indexOf('navRequiresBot(location.pathname)') > 0 && router.indexOf('botGated') > 0)
  const app = stripComments(R('desktop/src/App.tsx'))
  // 桌面端软门控真实实现是 primaryNavGroups(enabled)（slices.ts 的 sliceNavPages 是给其它页面用的），
  // 旧判据指向 App.tsx 里不存在的 sliceNavPages ⇒ 恒定假失败，属过期断言，改判真实落点。
  ok('App 接 slice/list 软门控', app.indexOf("call('slice/list'") > 0 && app.indexOf('primaryNavGroups(slices.data.enabled)') > 0 && app.indexOf('writeBotGate(') > 0)
  const botGateMod = stripComments(R('desktop/src/lib/botGate.ts'))
  ok('App 写机器人门控供 Guard 读取（统一真源，口径=hasBot）',
    app.indexOf('gateFromCheck(bot)') > 0 && app.indexOf('markBotGateUnchecked()') > 0 &&
    botGateMod.indexOf("BOT_GATE_OK_KEY = 'bot_check_ok'") > 0)
  // 入口已从「群管理」页迁到「控制面板」入口卡（data-path='/group/tools'），
  // 旧判据钉死在 Group.page.tsx ⇒ 恒定假失败。改判真实落点，仍要求入口可达。
  const groupPage = stripComments(R('desktop/src/pages/group/Group.page.tsx'))
  const controlPage = stripComments(R('desktop/src/pages/control/Control.page.tsx'))
  ok('群工具中心有入口（控制面板入口卡，data-path 直达）',
    groupPage.indexOf('/group/tools') > 0 || controlPage.indexOf('data-path="/group/tools"') > 0)
  const slices = stripComments(R('desktop/src/lib/slices.ts'))
  ok('slices 三个桩已实现（不再原样返回）', slices.indexOf('export function resolveEnabled') > 0 && slices.indexOf('export function sliceNavPages') > 0 && slices.indexOf('return null') < 0)

  console.log('=== G. 合规红线：已下架玩法零引入 ===')
  const banned = ['竞猜下注', '赔率', '红包打赏', '匿名悄悄话', '今日话题', '群友互助']
  const scan = [S('src/actions/groupTools.js'), S('src/data/groupToolSpecs.js'), R('desktop/src/data/groupTools.ts'), R('desktop/src/pages/group/GroupTools.page.tsx')].join('\n')
  for (const w of banned) ok('未引入已下架玩法：' + w, scan.indexOf(w) < 0)

  console.log('\n=== P8 接线守卫：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exit(1)
}

main().catch(e => { console.error('守卫异常：', e); process.exit(1) })
