/**
 * 花园助手二级菜单「命中的任意模板层都跟随软件命令库」守卫（vm 真跑，2026-11-17）
 * ────────────────────────────────────────────────────────────────────────
 * 背景 bug：命令库里编辑「菜单 花园助手」的二级文字后会落一条 custom_commands 记录，
 * 其 keyboard 是保存当时的固化 9 钮（账号绑定/花园游戏/…/本机花园/返回主菜单）。
 * lookupTemplate ① 命中后直接返回该固化键盘，③ 的 gardenKeyboardForBot 投影因
 * if(!reply) 永远跳过 ⇒ 软件里改二级按钮顺序 / 增删 / 改名，QQ 二级菜单纹丝不动（截图反馈）。
 * 与主菜单 sort bug 完全同类，修复也对称：finalize 收尾对 GARDEN_MENU_SLOTS 动态投影。
 *
 * 本守卫锁死：花园助手 slot（菜单 花园助手 / 花园助手）无论命中优先级链哪一层，
 *   keyboard 都必须由 gardenSubmenu 按软件命令库重建（含养护/养护工具/养护指南/添加花卉等），
 *   绝不带固化旧键盘的「账号绑定 / 本机花园」；文字内容仍取命中层，不被覆盖。
 *
 * 手法：vm 真跑 replyCatalog.lookupTemplate（真函数、真四层链 + 真 gardenSubmenu 投影），
 *       假 db 只实现 collection().findOne()/find()。含变异翻红。
 *
 * 运行：node scripts/verify-garden-submenu-custom-sync.js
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

function loadReply(src) {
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

// 固化旧 9 钮键盘（用户编辑二级文字时保存的快照），含「账号绑定 / 本机花园」。
function staleGardenKeyboard() {
  return { content: { rows: [
    { buttons: [
      { render_data: { label: '🔐 账号绑定' }, action: { data: '菜单 绑定' } },
      { render_data: { label: '🌻 花园游戏' }, action: { data: '菜单 花园游戏' } },
      { render_data: { label: '🌿 我的花园' }, action: { data: '菜单 我的花园' } }
    ] },
    { buttons: [
      { render_data: { label: '🌺 花卉分类' }, action: { data: '/花卉分类' } },
      { render_data: { label: '📱 本机花园' }, action: { data: '花园游戏' } }
    ] },
    { buttons: [ { render_data: { label: '⬅️ 返回主菜单' }, action: { data: '帮助' } } ] }
  ] } }
}

function makeDb(opts) {
  const o = opts || {}
  const orderState = { botAppId: 'bot_test', type: 'command_order_override', order: {}, moduleOrder: [] }
  const ccGarden = { botAppId: 'bot_test', name: '菜单 花园助手', reply: '花园助手\n自定义说明', keyboard: staleGardenKeyboard(), enabled: true }
  const ovGarden = { botAppId: 'bot_test', key: 'builtin:花园助手', type: 'builtin_override', reply: '花园助手覆盖', keyboard: staleGardenKeyboard() }
  const mdGarden = { botAppId: 'bot_test', slot: '菜单 花园助手', content: '花园助手md', keyboard: staleGardenKeyboard() }
  // 镜像真实库 bot 1903406947 的 garden 相关 custom_commands：
  // 「菜单 绑定」被隐藏（软件里账号绑定卡片已删）→ 投影须跳过；
  // 「添加花卉 / 养护统计 / 菜单 养护」是用户新增卡片 → 投影须带上。
  const gardenCustoms = [
    { botAppId: 'bot_test', name: '菜单 绑定', module: 'menu_garden', enabled: false },
    { botAppId: 'bot_test', name: '添加花卉', label: '🔹 添加花卉', module: 'menu_garden', enabled: true },
    { botAppId: 'bot_test', name: '养护统计', label: '🔹 养护统计', module: 'menu_garden', enabled: true },
    { botAppId: 'bot_test', name: '菜单 养护', label: '🔹 菜单 养护', module: 'menu_garden', enabled: true }
  ]
  return {
    collection(name) {
      return {
        async findOne(q) {
          if (name === 'bot_config' && q && q.type === 'command_order_override') return orderState
          if (name === 'custom_commands' && q && q.name === '菜单 花园助手') return o.noCustomGarden ? null : ccGarden
          if (name === 'command_overrides' && q && q.key === 'builtin:花园助手') return ovGarden
          if (name === 'md_templates' && q && q.slot === '菜单 花园助手') return mdGarden
          return null
        },
        find(q) {
          if (name === 'bot_config' && q && q.type === 'command_tree_override') return { toArray: async () => [] }
          if (name === 'custom_commands') return { toArray: async () => gardenCustoms }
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

  section('① 花园助手 slot 各层命中都必须按软件命令库投影键盘')
  const cases = [
    ['菜单 花园助手', 'custom_command'],   // ① 固化键盘的那条（真实 bug 现场）
    ['花园助手', 'md_template']            // 同名 slot → md 层（builtin:花园助手 也会命中 ②）
  ]
  for (const [slot, expectSource] of cases) {
    const out = await reply.lookupTemplate(makeDb(), reply.normalize(slot), ctx)
    ok(slot + ' 有命中', !!out, out && out._source)
    const labels = flatLabels(out && out.keyboard)
    ok(slot + ' 命中 ' + (out && out._source) + ' 层，键盘已投影（非空）', labels.length > 0, labels)
    ok(slot + ' 键盘不含固化「账号绑定」', !labels.some(x => x.indexOf('账号绑定') >= 0), labels)
    ok(slot + ' 键盘不含固化「本机花园」', !labels.some(x => x.indexOf('本机花园') >= 0), labels)
    ok(slot + ' 键盘含软件二级卡片「养护」', labels.some(x => x.indexOf('养护') >= 0), labels)
    ok(slot + ' 键盘含软件二级卡片「花卉知识」或「花园游戏」',
      labels.some(x => x.indexOf('花卉知识') >= 0 || x.indexOf('花园游戏') >= 0), labels)
    ok(slot + ' 键盘末钮为「返回主菜单」', labels[labels.length - 1].indexOf('返回主菜单') >= 0, labels)
  }

  section('② 文字内容仍取命中层，不被投影覆盖')
  const ccOut = await reply.lookupTemplate(makeDb(), '菜单 花园助手', ctx)
  ok('custom_command 命中时 reply 用自定义文字', ccOut && ccOut.content.indexOf('自定义说明') >= 0, ccOut && ccOut.content)

  section('③ 无 custom_command 时 md 层命中同样被投影（四层链统一）')
  const noCc = await reply.lookupTemplate(makeDb({ noCustomGarden: true }), '菜单 花园助手', ctx)
  const noCcLabels = flatLabels(noCc && noCc.keyboard)
  ok('无 custom_command 时仍投影（不含账号绑定）', !noCcLabels.some(x => x.indexOf('账号绑定') >= 0), noCcLabels)
  ok('无 custom_command 时仍含软件二级卡片', noCcLabels.some(x => x.indexOf('养护') >= 0), noCcLabels)

  section('④ 变异翻红：去掉 GARDEN_MENU_SLOTS 收尾覆盖必须失败')
  const mutated = replySrc.replace(
    "} else if (GARDEN_MENU_SLOTS.has(key)) {",
    "} else if (false && GARDEN_MENU_SLOTS.has(key)) {"
  )
  ok('变异已注入', mutated !== replySrc)
  const replyMut = loadReply(mutated)
  const mutOut = await replyMut.lookupTemplate(makeDb(), '菜单 花园助手', ctx)
  const mutLabels = flatLabels(mutOut && mutOut.keyboard)
  ok('M1 变异后回到固化旧键盘（首钮=账号绑定）⇒ 翻红',
    (mutLabels[0] || '').indexOf('账号绑定') >= 0, mutLabels[0])
  ok('M1 变异后固化键盘含本机花园 ⇒ 翻红',
    mutLabels.some(x => x.indexOf('本机花园') >= 0), mutLabels)

  section('⑤ 变异翻红：项目新按钮（添加花卉）未出现即失败')
  const out2 = await reply.lookupTemplate(makeDb(), '菜单 花园助手', ctx)
  const labels2 = flatLabels(out2 && out2.keyboard)
  ok('投影键盘含 custom 新增卡片（添加花卉 / 养护统计 至少其一）',
    labels2.some(x => x.indexOf('添加花卉') >= 0 || x.indexOf('养护统计') >= 0), labels2)

  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  if (failures.length) console.log('失败项：\n - ' + failures.join('\n - '))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exit(1) })
