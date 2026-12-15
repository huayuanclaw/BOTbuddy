/**
 * 主菜单顺序覆盖守卫（真跑）
 * ─────────────────────────────────────────────────────────
 * 校验「命令库模块排序」覆盖能正确投射到 QQ 机器人主菜单 15 钮键盘：
 *   · 无覆盖时，mainMenuKeyboardForOrder 输出与 officialMainMenuKeyboard 完全一致；
 *   · 有 command_order_override.moduleOrder 覆盖时，主菜单按覆盖序重排；
 *   · replyCatalog.mainMenuKeyboardForBot 经 db 读取覆盖并对「菜单 / 帮助」生效。
 *
 * 运行：node server/scripts/verify-mainmenu-order-override.js
 */

const menu = require('../src/data/menuCatalog')
const reply = require('../src/replyCatalog')

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++ } else { fail++; console.error('  ✗ ' + label) }
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + '（期望 ' + JSON.stringify(b) + '，实得 ' + JSON.stringify(a) + '）')
}
function rowLabels(kb) { return kb.content.rows.map(r => r.buttons.map(b => b.render_data.label).join('|')) }
function flatLabels(kb) { return kb.content.rows.flatMap(r => r.buttons.map(b => b.render_data.label)) }

// 假 db：仅实现 findOne（内存模式兼容），命中 command_order_override 时返回给定 moduleOrder
function makeDb(moduleOrder) {
  return {
    collection() {
      return {
        async findOne(q) {
          if (q && q.type === 'command_order_override') return { type: 'command_order_override', moduleOrder: moduleOrder }
          return null
        }
      }
    }
  }
}

// 与 image-1（BOTbuddy）一致的覆盖：把 本机花园/使用说明/加群 挪到最后
const OVERRIDE = [
  'menu_garden', 'menu_community', 'menu_group_tools',
  'menu_recipe', 'menu_news', 'menu_health',
  'menu_dream', 'menu_disease', 'menu_hotsearch',
  'menu_poetry', 'menu_lunar', 'menu_number',
  'menu_local_garden', 'menu_help', 'menu_join'
]

console.log('① 无覆盖：mainMenuKeyboardForOrder([]) 须等于 officialMainMenuKeyboard()')
eq(rowLabels(menu.mainMenuKeyboardForOrder([])), rowLabels(menu.officialMainMenuKeyboard()), '空覆盖时主菜单序一致')

console.log('② 有覆盖：本机花园/使用说明/加群 应落在第 5 行')
const ov = menu.mainMenuKeyboardForOrder(OVERRIDE)
const rows = rowLabels(ov)
ok(rows[0] === '🌸 花园助手|🏘️ 同城助手|🧰 群聊助手', '第 1 行 = 花园助手/同城助手/群聊助手')
ok(rows[1] === '🍳 菜谱大全|📰 新闻头条|💊 健康知识', '第 2 行 = 菜谱/新闻/健康（本机花园已挪走）')
ok(rows[4] === '📱 本机花园|📖 使用说明|👥 加群', '第 5 行 = 本机花园/使用说明/加群')
ok(flatLabels(ov).length === 15, '仍是 15 钮')

console.log('③ 覆盖不含的模块 id（自定义模块）应被忽略、不报错、不丢主菜单节点')
const ovWithNoise = ['menu_custom_junk'].concat(OVERRIDE)
const ov2 = menu.mainMenuKeyboardForOrder(ovWithNoise)
ok(flatLabels(ov2).length === 15, '混入非主菜单模块 id 后仍是 15 钮')

console.log('④ replyCatalog.mainMenuKeyboardForBot 经 db 读取覆盖并生效')
;(async () => {
  const kb = await reply.mainMenuKeyboardForBot(makeDb(OVERRIDE), { botAppId: 'bot_demo_1' })
  ok(kb && kb.content && Array.isArray(kb.content.rows), '返回合法官方键盘')
  ok(rowLabels(kb)[4] === '📱 本机花园|📖 使用说明|👥 加群', '经 db 读取后第 5 行正确')
  const kbDef = await reply.mainMenuKeyboardForBot(makeDb(null), { botAppId: 'bot_demo_1' })
  ok(rowLabels(kbDef)[1] === '📱 本机花园|📖 使用说明|👥 加群', '无覆盖时第 2 行是默认序')

  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
