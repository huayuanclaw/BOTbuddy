#!/usr/bin/env node
'use strict'
// 守卫：QQ 里「说出菜名即回完整菜谱」（文件夹插件 → QQ 网关链路，2026 重构后）。
//
// 注：原守卫测试的是已被取代的本地菜谱插件 server/plugins/recipe（本地 recipes.json /
// 本地图 / matchRecipe）。当前仓库只剩在线插件 recipe-showapi（仅 network、无本地数据、
// 图恒 none、错误码 SHOWAPI_*、需 ctx.requestJson 联网）。本脚本已迁移为：
//   · 夹具指向 recipe-showapi；
//   · 本地菜谱专属断言（本地三态图、matchRecipe 行、recipes.json）已删除——该维度由
//     verify-plugin-showapi.js 综合守卫覆盖；
//   · 联网通过覆盖缓存模块实例的 requestJson / valueFor 做真实桩（不真打 ShowAPI）；
//   · 通用安全/链路断言（claim 只认显式/像菜名、readDisabled 双键、桥接通用分发、
//     网关接线位置、变异翻红）全部保留。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器保留源码原文；
//       变异锚点逐字唯一；坏状态 fail-closed；绝不把「未认领」当成功。
// 三层真跑：
//   B 桥接层 pluginMessage.resolve —— 真 runtime + 真插件目录 + 假库
//   C 网关 handleIncoming —— 整个 qqGateway.js 用 new Function 真加载，
//     14 个依赖全部打桩，真观察 qq.sendRichMessage / aiService / renderReply 的调用
//   D 变异 —— 变异桥接模块 / 变异网关源码，全部真跑到「坏行为」才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-qq-reply.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const PLUGIN_ID = 'recipe-showapi'
const P = {
  gateway: 'server/src/qqGateway.js',
  bridge: 'server/src/pluginMessage.js',
  runtime: 'server/src/pluginRuntime.js',
  action: 'server/src/actions/pluginRuntime.js',
  manifest: 'server/plugins/recipe-showapi/manifest.json',
  entry: 'server/plugins/recipe-showapi/index.js',
  recipeReadme: 'server/plugins/recipe-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(k)

// 只删注释、保留源码原文（transpileModule 会把中文变成 \uXXXX，中文断言会假失败）
function clean(src, fileName) {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS)
  const ranges = []
  const collect = pos => { for (const r of ts.getLeadingCommentRanges(sf.text, pos) || []) ranges.push([r.pos, r.end]) }
  const walk = n => { collect(n.pos); ts.forEachChild(n, walk) }
  walk(sf); collect(sf.end)
  const seen = new Set(), uniq = []
  for (const [a, b] of ranges) { const k = a + '|' + b; if (!seen.has(k)) { seen.add(k); uniq.push([a, b]) } }
  let out = src
  for (const [a, b] of uniq.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b)
  return out
}
const CODE = {
  gateway: clean(SRC.gateway, 'qqGateway.js'),
  bridge: clean(SRC.bridge, 'pluginMessage.js'),
  runtime: clean(SRC.runtime, 'pluginRuntime.js'),
  entry: clean(SRC.entry, 'recipe.js')
}

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const RT = require(path.join(ROOT, 'server/src/pluginRuntime'))
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const ACTION = require(path.join(ROOT, 'server/src/actions/pluginRuntime'))
const HTTP = require(path.join(ROOT, 'server/src/pluginHttp'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))

// 受控 HTTP 桩 + 凭据桩：覆盖缓存模块实例，pluginMessage / pluginRuntime 经同一实例拿到桩。
// 佛跳墙返回 0 条以覆盖「未收录」分支，其余菜名回显上游真实结构。
HTTP.requestJson = async (spec) => {
  // 1164-2 分类树：一级/二级名全来自这个「上游」桩，插件不内置分类词表。
  if (spec && spec.path === '/1164-2') {
    return Promise.resolve({ ok: true, data: { showapi_res_code: 0, showapi_res_body: {
      ret_code: '0', flag: true,
      '蛋奶豆制品': { '蛋类': ['鸡蛋', '鸭蛋'], '豆制品': ['豆腐'] },
      '热门专题': { '特色食品': ['小吃', '酱'], '菜式': ['家常菜'] }
    } } })
  }
  const dish = (spec && spec.form && spec.form.cpName) || ''
  if (dish === '佛跳墙') {
    return Promise.resolve({ ok: true, data: { showapi_res_code: 0, showapi_res_body: { ret_code: '0', flag: true, datas: [] } } })
  }
  return Promise.resolve({ ok: true, data: { showapi_res_code: 0, showapi_res_body: {
    ret_code: '0', flag: true,
    datas: [{ cpName: dish, des: '经典家常菜', tip: '小火慢炖',
      yl: [{ ylName: '五花肉', ylUnit: '500克' }],
      steps: [{ orderNum: 1, content: '切块' }, { orderNum: 2, content: '焯水' }] }]
  } } })
}
CREDS.valueFor = async () => 'fake-app-key'

// new Function 真加载模块（module.exports 真导出，require 走打桩映射）
function loadModule(code, file, extra) {
  const mod = { exports: {} }
  const req = id => {
    if (id === 'fs') return fs
    if (id === 'path') return path
    if (extra && Object.prototype.hasOwnProperty.call(extra, id)) return extra[id]
    // 2026-11-15：桥接层新增统一分页模块；M7 直接 vm 加载 bridge 源码时
    // 没有传完整桩表，这里对纯本地、零副作用的模块给真实现兜底，避免守卫 FATAL。
    if (id === './newsCover') return require(path.join(ROOT, 'server/src/newsCover'))
    if (id === './replyPaging') return require(path.join(ROOT, 'server/src/replyPaging'))
    // 2026-11-17：网关新增「历史上的今天」真数据源（纯本地、注入式 fetch、零加载副作用），
    // 与 newsCover 同属可给真实现的兜底模块，避免守卫 FATAL 漂移。
    if (id === './historyToday') return require(path.join(ROOT, 'server/src/historyToday'))
    throw new Error('未打桩的模块: ' + id)
  }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code)
  fn(req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}

// ── 假库：只需 findOne / insertOne / updateOne / find().toArray() ──
function fakeDb(opts) {
  const o = opts || {}
  const store = {}
  const owner = o.ownerRow === undefined
    ? { ownerUserId: 'u_test', botAppId: 'APPID', appId: 'APPID' }
    : o.ownerRow
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async () => {
          if (o.throwConfig && n === 'bot_config') throw new Error('DB_DOWN')
          if (n === 'bot_config') {
            return o.disabled === null ? null : { type: 'plugin_runtime_state', disabled: o.disabled || {} }
          }
          if (n === 'user_bots') return owner
          return null
        },
        insertOne: async d => { (store[n] = store[n] || []).push(d); return { insertedId: 'x' } },
        updateOne: async () => ({}),
        find: () => ({ toArray: async () => (store[n] || []).slice() })
      }
    }
  }
}

// ── 真跑网关：14 个依赖全打桩，pluginMessage 用真模块（变异时可替换） ──
function gatewayStubs(o, bridgeMod) {
  const calls = { rich: [], text: [], ai: 0, render: 0, dispatch: 0 }
  const noopAsync = async () => ({})
  const stubs = {
    './qqClient': {
      withBotCredential: async (_cred, fn) => fn(),
      sendRichMessage: async x => { calls.rich.push(x); return { ok: true, messageId: 'm_rich' } },
      sendC2cMessage: async (...a) => { calls.text.push(a); return { ok: true, messageId: 'm_text' } },
      sendGroupMessage: async (...a) => { calls.text.push(a); return { ok: true, messageId: 'm_text' } }
    },
    './replyEngine': { buildStrict: async () => '', build: async () => '' },
    './aiService': { replyFor: async () => { calls.ai++; return { skip: false, text: '' } } },
    './replyCatalog': {
      lookupTemplate: async () => (o.template || null),
      normalize: t => t,
      matchCommand: () => (o.commandReply ? { reply: o.commandReply, name: 'stub' } : null),
      categoryByCmd: () => null
    },
    './interactionEngine': { isInteractionEvent: () => false },
    './keyboard': { toOfficial: k => k },
    './gardenPlant': { resolve: async () => null },
    './localRuntime': {
      renderReply: async (_db, t) => { calls.render++; return { text: t } },
      renderKeyboard: k => k,
      runLocalOp: async () => null,
      CITY_CLIMATE: {}
    },
    './contentStore': { overridesFor: async () => ({}) },
    './communityLoc': { resolve: async () => null },
    './baiduVision': { resolve: async () => null, imageUrlFrom: () => '', noteImage: () => {} },
    './actions': { dispatch: async () => { calls.dispatch++; return { ok: true, data: { handled: false } } } },
    './pluginMessage': bridgeMod || BRIDGE,
    // 网关后来新增的入口（宠物卡 / 点歌 / QQ订阅 / 定时向导 / 频道）：本守卫只验插件链，
    // 统一给 fail-open 的空桩（resolve→null / intentOf→false），让原插件分支继续接手。
    './petCard': { resolve: async () => null },
    './songCard': { resolve: async () => null, intentOf: () => false },
    './qqSubscribe': { resolve: async () => null, intentOf: () => false },
    './qqTaskPush': { resolve: async () => null, intentOf: () => false },
    './channelReply': {
      isChannelMessageEvent: () => false, isDirectMessageEvent: () => false,
      cleanChannelContent: t => t, channelIdsOf: () => ({ channelId: '', guildId: '' }),
      addressedToBot: () => false, channelBodyOf: t => ({ content: t })
    },
    './channelApi': { sendDmsMessage: async () => ({ ok: true }) },
    './groupRegistry': {
      isGroupMessageEvent: () => false,
      noteEvent: () => {},
      cleanGroupContent: t => t,
      groupOpenidFrom: () => '',
      recordGatewayEvent: noopAsync,
      handleGroupPresence: noopAsync
    }
  }
  return { calls, stubs }
}

async function runGateway(text, o, gatewaySrc, bridgeMod) {
  const opt = o || {}
  const { calls, stubs } = gatewayStubs(opt, bridgeMod)
  // 暴露内部入口：网关顶层无自动连接，追加一行不改动任何既有逻辑
  const code = (gatewaySrc || SRC.gateway) + '\nmodule.exports.__handleIncoming = handleIncoming\n'
  const gw = loadModule(code, path.join(ROOT, P.gateway), stubs)
  const db = fakeDb(opt)
  const d = {
    id: 'msg_' + String(text).length + '_' + Math.random().toString(36).slice(2, 6),
    content: text,
    author: { user_openid: 'OPENID_TEST' }
  }
  await gw.__handleIncoming(db, { appId: 'APPID' }, 'C2C_MESSAGE_CREATE', d, 'evt_test')
  return { calls, db }
}

function V(src, from, to, label) { return replaceOnce(src, from, to, label) }

async function main() {
  /* ═══════════ A. 源码契约 ═══════════ */
  section('A. 源码契约（剔注释自证 / 唯一真源 / 接口边界 / 网关接线）')
  ok('A0 剔注释自证：注释探针真被删，关键 token 仍在',
    SRC.gateway.indexOf('文件夹插件 QQ 消息桥接') >= 0 &&
    CODE.gateway.indexOf('文件夹插件 QQ 消息桥接') < 0 &&
    CODE.gateway.indexOf('pluginMessage.resolve') >= 0 &&
    CODE.bridge.indexOf('readDisabled') >= 0 &&
    CODE.entry.indexOf('function claim(') >= 0)

  const mf = JSON.parse(SRC.manifest)
  ok('A1 manifest 显式声明 qq 触发，入口导出 claim 与 run',
    mf.qq && mf.qq.enabled === true && mf.qq.claim === true &&
    CODE.entry.indexOf('claim, normalizeDish') >= 0 &&
    CODE.entry.indexOf('async run(input, ctx)') >= 0 &&
    CODE.runtime.indexOf('async function claimPlugin(') >= 0)

  ok('A2 claim 只认显式菜谱意图 / 像菜名短文本，闲聊与含口语词句子一律不认领（唯一真源）',
    CODE.entry.indexOf('function claim(') >= 0 &&
    CODE.entry.indexOf('looksLikeDish') >= 0 &&
    CODE.entry.indexOf('STOP_WORDS') >= 0 &&
    CODE.entry.indexOf('isExplicit') >= 0 &&
    CODE.entry.indexOf('if (!dish || dish.length > MAX_DISH_LEN) return false') >= 0)

  ok('A3 replyText 含完整菜谱字段（食材 / 步骤详情 / 时间 / 贴士 / 图片状态恒 none）',
    ['**食材**', '**步骤**', '**小贴士**', "source: 'none'", 'r.cookingTime.label']
      .every(x => CODE.entry.indexOf(x) >= 0))

  ok('A4 QQ 回复不编造公网图源：插件与桥接层都无 http 图片链接，图恒 none',
    !/https?:\/\//.test(CODE.entry) && !/https?:\/\//.test(CODE.bridge) &&
    CODE.entry.indexOf("source: 'none'") >= 0 &&
    CODE.entry.indexOf('不编造图源') >= 0 &&
    // 2026-11-15 展示净化：QQ 正文不再出现「上游接口已无图片字段」这类内部说明。
    CODE.entry.indexOf('仅展示文字菜谱') < 0)

  ok('A5 运行时 claimPlugin 六态 fail-closed',
    ['not-declared', 'disabled', 'no-claim', 'claim-error', 'plugin-error', 'not-matched']
      .every(x => CODE.runtime.indexOf("'" + x + "'") >= 0 || CODE.runtime.indexOf(x) >= 0) &&
    CODE.runtime.indexOf('claimed: hit') >= 0 &&
    CODE.runtime.indexOf('withTimeout(') >= 0)

  ok('A6 桥接层复用 action 的 readDisabled 唯一真源，且判定双键 + 持久化',
    CODE.bridge.indexOf("const { readDisabled } = require('./actions/pluginRuntime')") >= 0 &&
    SRC.action.indexOf('module.exports = { regAll, STATE_TYPE, publicInfo, readDisabled }') >= 0 &&
    CODE.bridge.indexOf('if (!ownerUserId || !botAppId)') >= 0 &&
    CODE.bridge.indexOf('state.persisted !== true') >= 0 &&
    CODE.bridge.indexOf("qq && p.qq.enabled === true") >= 0)

  ok('A7 桥接层只做通用分发，不懂 recipe/v1 业务字段',
    CODE.bridge.indexOf('typeof d.replyText') >= 0 &&
    CODE.bridge.indexOf('JSON.stringify(d, null, 1)') >= 0 &&
    !/ingredients|cookingTime|recipe\/v1/.test(CODE.bridge) &&
    CODE.bridge.indexOf('p.input && p.input.param') >= 0)

  const iCmd = CODE.gateway.indexOf("replySource = 'command_defs'")
  const iPlugin = CODE.gateway.indexOf('pluginMessage.resolve')
  const iAI = CODE.gateway.indexOf('let aiRes = null')
  const iStrict = CODE.gateway.indexOf('replyEngine.buildStrict')
  ok('A8 网关接线位置：③ command_defs 之后、④ AI 之前',
    iCmd > 0 && iPlugin > iCmd && iStrict > iPlugin && iAI > iPlugin,
    { iCmd, iPlugin, iAI, iStrict })

  ok('A9 网关门控：只在前面全未命中时尝试，且必须插件自己认领',
    CODE.gateway.indexOf('if (!reply && content && !isPureImage)') >= 0 &&
    CODE.gateway.indexOf('if (pr && pr.claimed && pr.content)') >= 0 &&
    CODE.gateway.indexOf('if (pr.markdown) markdownReply = true') >= 0 &&
    CODE.gateway.indexOf('botAppId: cred.appId') >= 0 &&
    CODE.gateway.indexOf("msgType: 'markdown'") >= 0)

  ok('A10 插件最终文案不参与模板占位符渲染（与 AI / 识图同口径）',
    CODE.gateway.indexOf("replySource.indexOf('plugin:') !== 0") >= 0 &&
    CODE.gateway.indexOf("replySource.indexOf('ai') !== 0") >= 0)

  ok('A11 既有优先级链一行未删（模板 / 识图 / 种植 / 定位 / 群工具 / 命令库 / 本机操作）',
    ['replyCatalog.lookupTemplate', 'baiduVision.resolve', 'gardenPlant.resolve',
      'communityLoc.resolve', "actions.dispatch('grouptool/dispatch'",
      'replyCatalog.matchCommand', 'localRuntime.runLocalOp']
      .every(x => CODE.gateway.indexOf(x) >= 0))

  ok('A12 方案文档与两级 README 已同步 QQ 触发口径',
    SRC.doc.indexOf('## 10. QQ 消息触发') >= 0 &&
    SRC.doc.indexOf('本次不自动注册 QQ 命令') < 0 &&
    SRC.recipeReadme.indexOf('QQ 里怎么触发') >= 0 &&
    SRC.rootReadme.indexOf('在 QQ 里直接触发') >= 0 &&
    SRC.doc.indexOf('QQ 端不内联图片') >= 0)

  /* ═══════════ B. 桥接层真跑（真插件目录 + 假库 + 桩 HTTP） ═══════════ */
  section('B. 桥接层真跑（真 runtime / 真插件目录 / 假库 / 桩 HTTP）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID_TEST' }
  const goodDb = () => fakeDb({ disabled: {} })

  const r1 = await BRIDGE.resolve(goodDb(), '红烧肉', ctx)
  ok('B1 「红烧肉」被 recipe-showapi 认领，返回 recipe/v1 完整 Markdown 菜谱',
    r1.claimed === true && r1.source === 'plugin:recipe-showapi' && r1.schema === 'recipe/v1' &&
    r1.markdown === true && r1.content.indexOf('**食材**') >= 0 &&
    r1.content.indexOf('**步骤**') >= 0 && r1.content.indexOf('五花肉 500克') >= 0 &&
    r1.content.indexOf('**小贴士**') >= 0,
    { claimed: r1.claimed, source: r1.source, len: r1.content.length })

  const variants = ['菜谱 番茄炒蛋', '红烧肉怎么做', '怎么做可乐鸡翅', '番茄炒蛋的做法',
    '西红柿炒鸡蛋', '红烧五花肉']
  const vr = []
  for (const t of variants) vr.push(await BRIDGE.resolve(goodDb(), t, ctx))
  ok('B2 前缀 / 后缀问法 / 别名共 7 种全部认领且都有食材与步骤',
    vr.every(r => r && r.claimed && r.source === 'plugin:recipe-showapi' &&
      r.content.indexOf('**食材**') >= 0 && r.content.indexOf('**步骤**') >= 0),
    vr.map((r, i) => [variants[i], r && r.claimed]))

  const noise = ['你好', '今天天气', '帮我写代码', '签到', '积分查询', '']
  const nr = []
  for (const t of noise) nr.push(await BRIDGE.resolve(goodDb(), t, ctx))
  ok('B3 闲聊 / 命令 / 空串一律不认领，绝不劫持聊天链路',
    nr.every(r => r && r.claimed === false && !r.content),
    nr.map((r, i) => [noise[i], r && r.reason]))

  const off = await BRIDGE.resolve(fakeDb({ disabled: { 'recipe-showapi': true } }), '红烧肉', ctx)
  ok('B4 插件停用 → 不认领（与插件中心共用同一份双键状态）',
    off.claimed === false && !off.content, off.reason)

  const noOwner = await BRIDGE.resolve(goodDb(), '红烧肉', { ...ctx, ownerUserId: '' })
  const noBot = await BRIDGE.resolve(goodDb(), '红烧肉', { ...ctx, botAppId: '' })
  ok('B5 无主 / 无激活机器人 fail-closed',
    noOwner.reason === 'no-owner-or-bot' && noBot.reason === 'no-owner-or-bot',
    [noOwner.reason, noBot.reason])

  const dbDown = await BRIDGE.resolve(fakeDb({ throwConfig: true }), '红烧肉', ctx)
  ok('B6 状态集合真读失败 → 不认领，绝不假装插件已启用',
    dbDown.claimed === false && dbDown.reason === 'state-not-persisted', dbDown.reason)

  const noDb = await BRIDGE.resolve(null, '红烧肉', ctx)
  const tooLong = await BRIDGE.resolve(goodDb(), '菜'.repeat(100), ctx)
  ok('B7 无 db / 超长文本一律不认领',
    noDb.reason === 'no-db' && tooLong.reason === 'text-empty-or-too-long',
    [noDb.reason, tooLong.reason])

  const envelope = await RT.runPlugin(null, 'recipe-showapi', { dish: '青椒土豆丝' },
    { http: HTTP, credentialFor: () => 'fake' })
  ok('B8 在线菜谱：查询仍成功，图片结构化恒 none，正文不再暴露接口字段 / 内部占位',
    envelope.ok && envelope.data.image.source === 'none' &&
    envelope.data.replyText.indexOf('上游接口已无图片字段') < 0 &&
    envelope.data.replyText.indexOf('（上游未分类）') < 0 &&
    envelope.data.replyText.indexOf('**食材**') >= 0,
    envelope.data && envelope.data.image && envelope.data.image.source)

  const fake = BRIDGE.format({ id: 'finance', name: '财务插件', version: '1.0.0' },
    { ok: true, data: { schema: 'finance/v1', balance: 100 } })
  ok('B9 其它 schema 无 replyText → 通用 JSON 摘要，主程序无需改动',
    fake.indexOf('finance/v1') >= 0 && fake.indexOf('balance') >= 0 &&
    fake.indexOf('财务插件') >= 0)
  const failed = BRIDGE.format({ id: 'recipe-showapi', name: '在线菜谱', version: '1.0.0' },
    { ok: false, error: { message: 'ShowAPI 菜品未收录' } })
  ok('B10 已认领但执行失败 → 如实回原因，不包装成成功',
    // 桥接层现口径是「**查询失败**」（旧守卫写「**插件查询失败**」属过期锚点）。
    failed.indexOf('**查询失败**') >= 0 && failed.indexOf('ShowAPI 菜品未收录') >= 0 &&
    failed.indexOf('**食材**') < 0)

  /* ═══════════ C. 网关 handleIncoming 真跑 ═══════════ */
  section('C. 网关 handleIncoming vm 真跑（14 依赖打桩，观察真实发送）')
  const g1 = await runGateway('红烧肉', { disabled: {} })
  ok('C1 私聊说菜名 → 真调 sendRichMessage，msgType=markdown，正文是完整菜谱且无技术署名',
    g1.calls.rich.length === 1 && g1.calls.rich[0].msgType === 'markdown' &&
    g1.calls.rich[0].isC2C === true && g1.calls.rich[0].content.indexOf('**食材**') >= 0 &&
    g1.calls.rich[0].content.indexOf('**步骤**') >= 0 &&
    // 2026-11-15 起桥接层不再追加「—— 文件夹插件 <名> v<版本>」技术署名，
    // 菜谱正文也不再写「图片：上游接口已无图片字段」这类内部说明。
    g1.calls.rich[0].content.indexOf('文件夹插件 在线菜谱') < 0 &&
    g1.calls.rich[0].content.indexOf('上游接口已无图片字段') < 0,
    { rich: g1.calls.rich.length, text: g1.calls.text.length })

  ok('C2 插件命中即短路：AI 未被调用、模板渲染未参与、纯文本通道未走',
    g1.calls.ai === 0 && g1.calls.render === 0 && g1.calls.text.length === 0,
    { ai: g1.calls.ai, render: g1.calls.render, text: g1.calls.text.length })

  const g2 = await runGateway('红烧肉', { disabled: {} })
  const outRows = (g2.db._store.c2c_messages || []).filter(x => x.direction === 'out')
  ok('C3 出站落库带真实来源 plugin:recipe-showapi，且带被动回复 msgId',
    outRows.length === 1 && outRows[0].replySource === 'plugin:recipe-showapi' &&
    !!g1.calls.rich[0].msgId && outRows[0].content.indexOf('**食材**') >= 0,
    { outRows: outRows.length, source: outRows[0] && outRows[0].replySource })

  const g3 = await runGateway('你好', { disabled: {} })
  ok('C4 「你好」不触发插件：无 Markdown 发送，AI 链路正常接手',
    g3.calls.rich.length === 0 && g3.calls.ai === 1,
    { rich: g3.calls.rich.length, ai: g3.calls.ai })

  const g4 = await runGateway('红烧肉', { disabled: { 'recipe-showapi': true } })
  ok('C5 插件停用后 QQ 立即不再响应菜名',
    g4.calls.rich.length === 0 && g4.calls.ai === 1,
    { rich: g4.calls.rich.length, ai: g4.calls.ai })

  const g5 = await runGateway('红烧肉', { disabled: {}, ownerRow: null })
  ok('C6 无主机器人 fail-closed：插件不接管',
    g5.calls.rich.length === 0 && g5.calls.ai === 1,
    { rich: g5.calls.rich.length, ai: g5.calls.ai })

  const g6 = await runGateway('红烧肉', { disabled: {}, template: { content: '我的自定义模板', _source: 'custom' } })
  ok('C7 用户自定义模板优先级最高，插件不覆盖',
    g6.calls.rich.length === 0 && g6.calls.text.length === 1 &&
    String(g6.calls.text[0][1]).indexOf('我的自定义模板') >= 0,
    { rich: g6.calls.rich.length, text: g6.calls.text.length })

  const g7 = await runGateway('你好', { disabled: {}, commandReply: '命令库默认回复' })
  ok('C8 既有 command_defs 命中时插件不介入，渲染层照常工作',
    g7.calls.rich.length === 0 && g7.calls.render === 1 && g7.calls.ai === 0,
    { render: g7.calls.render, ai: g7.calls.ai })

  const g9 = await runGateway('菜谱分类', { disabled: {} })
  const g9kb = JSON.stringify((g9.calls.rich[0] || {}).keyboard || [])
  ok('C9 QQ 发「菜谱分类」→ 网关真下发一级分类按钮（点它才能展开对应二级）',
    g9.calls.rich.length === 1 && g9.calls.rich[0].msgType === 'markdown' &&
    g9kb.indexOf('菜谱分类 蛋奶豆制品') >= 0 && g9kb.indexOf('菜谱分类 热门专题') >= 0,
    { rich: g9.calls.rich.length, kb: g9kb.slice(0, 200) })

  const g10 = await runGateway('菜谱分类 蛋奶豆制品', { disabled: {} })
  const g10kb = JSON.stringify((g10.calls.rich[0] || {}).keyboard || [])
  ok('C10 点一级分类 → 同链路下发该一级的二级按钮，且不含别的分类（层级不串）',
    g10.calls.rich.length === 1 &&
    g10kb.indexOf('菜谱 蛋类') >= 0 && g10kb.indexOf('菜谱 豆制品') >= 0 &&
    g10kb.indexOf('菜谱分类 热门专题') < 0 && g10kb.indexOf('菜谱分类"') >= 0,
    { rich: g10.calls.rich.length, kb: g10kb.slice(0, 200) })

  /* ═══════════ D. 变异翻红 ═══════════ */
  section('D. 变异（变异桥接模块 / 变异网关源码，全部真跑）')

  // M7 桥接层去掉 persisted 门控
  {
    const v = V(SRC.bridge, 'if (!state || state.persisted !== true) return decline(\'state-not-persisted\')',
      "if (!state) return decline('state-not-persisted')", 'M7 去持久化门控')
    const mod = loadModule(v, path.join(ROOT, P.bridge),
      { './pluginRuntime': RT, './actions/pluginRuntime': ACTION,
        './pluginHttp': HTTP, './pluginCredentials': CREDS })
    const r = await mod.resolve(fakeDb({ throwConfig: true }), '红烧肉', ctx)
    ok('M7 DB 挂掉仍放行 → fail-closed 判据翻红', r.claimed === true && r.content.indexOf('**食材**') >= 0, r.reason); m++
  }
  // M8 网关删掉 ③c 分支
  {
    const v = V(SRC.gateway, 'if (!reply && content && !isPureImage) {',
      'if (false) {', 'M8 删插件分支')
    const g = await runGateway('红烧肉', { disabled: {} }, v)
    ok('M8 删掉插件分支 → QQ 收不到菜谱（翻红）', g.calls.rich.length === 0 && g.calls.ai === 1); m++
  }
  // M9 网关不设 markdownReply
  {
    const v = V(SRC.gateway, 'if (pr.markdown) markdownReply = true',
      'if (pr.markdown && false) markdownReply = true', 'M9 关 Markdown')
    const g = await runGateway('红烧肉', { disabled: {} }, v)
    ok('M9 关掉 Markdown → 菜谱被当纯文本发（翻红）',
      g.calls.rich.length === 0 && g.calls.text.length === 1 && String(g.calls.text[0][1]).indexOf('**食材**') >= 0); m++
  }
  // M10 网关不排除插件文本，交给模板渲染
  {
    const v = V(SRC.gateway, "      replySource.indexOf('plugin:') !== 0) {", '      true) {', 'M10 不排除插件')
    const g = await runGateway('红烧肉', { disabled: {} }, v)
    ok('M10 插件文案进模板渲染 → 渲染层隔离判据翻红', g.calls.render === 1); m++
  }
  // M11 botAppId 传空
  {
    const v = V(SRC.gateway, 'botAppId: cred.appId, ownerUserId: s.uid,',
      "botAppId: '', ownerUserId: s.uid,", 'M11 丢 botAppId')
    const g = await runGateway('红烧肉', { disabled: {} }, v)
    ok('M11 丢掉 botAppId → 双键归属判据翻红', g.calls.rich.length === 0 && g.calls.ai === 1); m++
  }

  console.log('\n=== 变异组：' + m + ' ===')
  if (bad.length) {
    console.log('\n❌ 存在失败 —— ' + pass + ' 通过 / ' + fail + ' 失败')
    console.log('失败项：')
    for (const b of bad) console.log('  - ' + b)
    process.exitCode = 1
  } else {
    console.log('\n✅ 全部通过 —— ' + pass + ' 通过 / 0 失败')
  }
}

main().catch(e => { console.log('FATAL ' + (e && e.stack ? e.stack : e)); process.exitCode = 1 })
