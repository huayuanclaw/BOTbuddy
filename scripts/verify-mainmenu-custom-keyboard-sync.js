/**
 * 主菜单键盘「命中的任意模板层都跟随菜单视图排序」守卫（真跑，2026-11-16）
 * ────────────────────────────────────────────────────────────────────────
 * 背景 bug：命令库里编辑「帮助 / 菜单」的文字后会落一条 custom_commands 记录，
 * 其 keyboard 是保存当时的 15 钮快照。lookupTemplate ① 命中后直接返回该固化键盘，
 * 绕过了只在 ④ builtin_default 分支做的 moduleOrder 覆盖 ⇒
 * 用户在命令库菜单视图挪动一级按钮后，QQ 主菜单按钮纹丝不动（截图反馈）。
 *
 * 本守卫锁死：主菜单 slot（帮助/菜单/别名）无论命中优先级链哪一层
 *   （custom_command / builtin_override / md_template / builtin_default），
 *   keyboard 都必须按 command_order_override.moduleOrder 动态重排 + 剔除 disabledModules。
 *
 * 手法：vm 真跑 replyCatalog.lookupTemplate（真函数、真四层链），
 *       假 db 只实现 collection().findOne()。含变异翻红。
 *
 * 运行：node scripts/verify-mainmenu-custom-keyboard-sync.js
 */

'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const replySrc = fs.readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')

let pass = 0, fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra))) }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

// ── 在 vm 沙箱里真跑 replyCatalog ──────────────────────────────────────
// replyCatalog require 了一堆 ./data/* 与子模块；用寄生 require 把相对路径指回真实文件，
// 这样跑的是未被改写的真源码，而不是正则 OCR。
function loadReply(src) {
  const Module = require('module')
  const sandbox = {
    console, process, Date, JSON, Math, Set, Map, Array, Object, String, Number, RegExp, Error,
    require: (id) => require(require.resolve(id, { paths: [path.join(ROOT, 'server/src')] })),
    module: { exports: {} }, exports: {}, __dirname: path.join(ROOT, 'server/src'), __filename: path.join(ROOT, 'server/src/replyCatalog.js')
  }
  sandbox.module.exports = sandbox.exports
  vm.createContext(sandbox)
  vm.runInContext(src, sandbox, { filename: 'replyCatalog.js' })
  return sandbox.module.exports
}

// ── 假 db：注入「自定义序」与「固化旧键盘」，只用 findOne ────────────────
const CUSTOM_ORDER = [
  'menu_constellation', 'menu_dream', 'menu_lunar', 'menu_number', 'menu_news',
  'menu_health', 'menu_recipe', 'menu_garden', 'menu_help'
]
const DISABLED = ['menu_local_garden', 'menu_join']

// 一份「固化旧键盘」（默认序 + 含被禁用模块），模拟用户保存时的快照。
function staleKeyboard(rows) {
  return { content: { rows: rows || [
    { buttons: [{ render_data: { label: '🌸 花园助手' } }, { render_data: { label: '📱 本机花园' } }, { render_data: { label: '👥 加群' } }] }
  ] } }
}

function makeDb(opts) {
  const o = opts || {}
  const orderState = {
    botAppId: 'bot_test',
    moduleOrder: o.moduleOrder === undefined ? CUSTOM_ORDER : o.moduleOrder,
    disabledModules: o.disabled === undefined ? DISABLED : o.disabled
  }
  const customHelp = { botAppId: 'bot_test', name: '帮助', reply: '帮助\n自定义文字', keyboard: o.helpKeyboard === undefined ? staleKeyboard() : o.helpKeyboard, enabled: true }
  const customMenu = { botAppId: 'bot_test', name: '菜单', reply: '菜单\n自定义文字', keyboard: staleKeyboard(), enabled: true }
  const ovRow = { botAppId: 'bot_test', key: 'builtin:功能', type: 'builtin_override', reply: '功能覆盖', keyboard: staleKeyboard() }
  const mdRow = { botAppId: 'bot_test', slot: '功能菜单', content: '功能菜单md', keyboard: staleKeyboard() }
  // 用户自建模块：星座助手（id=menu_constellation），供 moduleOrder 首项投射为「星座助手」按钮
  const userModules = [
    { botAppId: 'bot_test', ownerUserId: 'u_test', id: 'menu_constellation', name: '星座助手', icon: '🔮', enabled: true }
  ]
  return {
    collection(name) {
      return {
        async findOne(q) {
          if (name === 'bot_config' && q && q.type === 'command_order_override') return orderState
          if (name === 'custom_commands' && q && q.name === '帮助') return o.noCustomHelp ? null : customHelp
          if (name === 'custom_commands' && q && q.name === '菜单') return o.noCustomMenu ? null : customMenu
          if (name === 'command_overrides' && q && q.key === 'builtin:功能') return ovRow
          if (name === 'md_templates' && q && q.slot === '功能菜单') return mdRow
          return null
        },
        find(q) {
          // find 必须同步返回带 toArray 的游标对象（真 mongodb 驱动如此）；
          // 若写成 async 会返回 Promise，.toArray 挂在 Promise 上，被 readUserModulesForMenu 的 try/catch 吞掉。
          if (name === 'bot_modules') return { toArray: async () => userModules }
          return { toArray: async () => [] }
        }
      }
    }
  }
}
function flatLabels(kb) {
  const rows = (kb && kb.content && kb.content.rows) || []
  return rows.flatMap(r => (r.buttons || []).map(b => (b.render_data && b.render_data.label) || b.label || ''))
}
const ctx = { botAppId: 'bot_test', appId: 'bot_test' }

;(async () => {
  const reply = loadReply(replySrc)

  section('① 主菜单 slot 各层命中都必须按 moduleOrder 动态重排')
  const cases = [
    ['帮助', 'custom_command'],   // ① 固化键盘的那条
    ['菜单', 'custom_command'],   // ① 固化键盘
    ['功能', 'builtin_override'], // ② builtin_override
    ['功能菜单', 'md_template'],  // ③ md_template
    ['h', 'builtin_default']      // ④ 别名 → 内置默认
  ]
  for (const [slot, expectSource] of cases) {
    const out = await reply.lookupTemplate(makeDb(), reply.normalize(slot), ctx)
    ok(slot + ' 命中 ' + expectSource + ' 层', out && out._source === expectSource, out && out._source)
    const labels = flatLabels(out && out.keyboard)
    const first = labels[0] || ''
    ok(slot + ' 第 1 钮=星座助手（动态序生效，非固化花园助手）', first.indexOf('星座助手') >= 0, first)
    ok(slot + ' 已剔除被禁用的本机花园', !labels.some(x => x.indexOf('本机花园') >= 0))
    ok(slot + ' 已剔除被禁用的加群', !labels.some(x => x.indexOf('加群') >= 0))
  }

  section('② 文字内容仍取命中层的自定义文案（键盘跟随，文字不被覆盖）')
  const helpOut = await reply.lookupTemplate(makeDb(), '帮助', ctx)
  ok('帮助 reply 用 custom_command 自定义文字', helpOut && helpOut.content.indexOf('自定义文字') >= 0)
  const menuOut = await reply.lookupTemplate(makeDb(), '菜单', ctx)
  ok('菜单 reply 用 custom_command 自定义文字', menuOut && menuOut.content.indexOf('自定义文字') >= 0)

  section('③ 无 moduleOrder 覆盖时退回静态默认序（不误伤）')
  const noOrder = await reply.lookupTemplate(makeDb({ moduleOrder: [] }), '帮助', ctx)
  const noLabels = flatLabels(noOrder && noOrder.keyboard)
  ok('空 moduleOrder 时首钮=花园助手（默认序）', (noLabels[0] || '').indexOf('花园助手') >= 0, noLabels[0])

  section('④ 变异翻红：去掉收尾覆盖必须失败')
  const mutated = replySrc.replace(
    'if (MAIN_MENU_SLOTS.has(key)) {',
    'if (false && MAIN_MENU_SLOTS.has(key)) {'
  )
  ok('变异已注入', mutated !== replySrc)
  const replyMut = loadReply(mutated)
  const mutOut = await replyMut.lookupTemplate(makeDb(), '帮助', ctx)
  const mutLabels = flatLabels(mutOut && mutOut.keyboard)
  ok('M1 变异后「帮助」回到固化的旧键盘（首钮=花园助手）⇒ 翻红',
    (mutLabels[0] || '').indexOf('花园助手') >= 0, mutLabels[0])
  ok('M1 变异后固化键盘含被禁用的本机花园 ⇒ 翻红',
    mutLabels.some(x => x.indexOf('本机花园') >= 0))

  section('⑤ 变异翻红：只覆盖内置默认层（历史 bug 写法）也必须失败')
  // 复原成「只在 builtin_default 分支覆盖」的旧写法：把 finalize 调用全删，
  // 仅在 ④ 分支塞回一个 key==菜单/帮助 的局部覆盖。custom_command 因而不被覆盖。
  let legacy = replySrc
    .replace('return finalize({ content: applyNick(cc.reply), keyboard: cc.keyboard || null, _source: \'custom_command\' })',
      'return { content: applyNick(cc.reply), keyboard: cc.keyboard || null, _source: \'custom_command\' }')
    .replace('return finalize({ content: applyNick(ov.reply), keyboard: ov.keyboard || null, _source: \'builtin_override\' })',
      'return { content: applyNick(ov.reply), keyboard: ov.keyboard || null, _source: \'builtin_override\' }')
    .replace('return finalize({ content: applyNick(md.content), keyboard: md.keyboard || null, _source: \'md_template\' })',
      'return { content: applyNick(md.content), keyboard: md.keyboard || null, _source: \'md_template\' }')
  ok('历史写法变异已注入', legacy !== replySrc)
  const replyLegacy = loadReply(legacy)
  const legOut = await replyLegacy.lookupTemplate(makeDb(), '帮助', ctx)
  const legLabels = flatLabels(legOut && legOut.keyboard)
  ok('M2 历史写法下「帮助」命中 custom_command 固化键盘首钮=花园助手 ⇒ 翻红',
    (legLabels[0] || '').indexOf('花园助手') >= 0, legLabels[0])

  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  if (failures.length) console.log('失败项：\n - ' + failures.join('\n - '))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exit(1) })
