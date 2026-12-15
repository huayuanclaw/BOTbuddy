// 守卫：群工具四类子菜单按小程序 category 分类结构对齐（桌面软件 + QQ 机器人）
// ─────────────────────────────────────────────────────────────────────
// 主人要求：群工具按小程序 pages/group/category/index 的四类组织，
// 但这是软件项目，功能以 QQ 现有为准（竞猜 / 红包打赏等保留，只调结构）。
// 本守卫锁定：
//   A. 四类真源顺序 = 小程序分类顺序（互动/群务/数据/定时），每类核心项在前；
//   B. QQ 七条静态命令的 r/k 来自真源（顺序一致）；
//   C. 软件种子 menu_group_tools 的七条命令键盘 = QQ 真源（两端同源）；
//   D. 功能全集零丢失（41 项 data 口令集合与基线一致）；
//   E. QQ 键盘 5 行 × 3 列硬上限；
//   F. 变异翻红（改真源顺序 / 删功能项必须被抓到）。
'use strict'
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++ } else { fail++; console.error('  ✗ ' + m) } }

const G = require(path.join(ROOT, 'server/src/data/groupMenuCategories.js'))
const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs.js'))
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/src/data/builtinCommands.json'), 'utf8'))

const names = ['菜单 互动娱乐', '菜单 互动娱乐 2', '菜单 群务管理', '菜单 群务管理 2', '菜单 群务管理 3', '菜单 数据标签', '菜单 定时订阅']
const NAV = /^(帮助|菜单 群工具|菜单 互动娱乐|菜单 互动娱乐 2|菜单 群务管理|菜单 群务管理 2|菜单 群务管理 3|菜单 数据标签|菜单 定时订阅|贽他)$/
function isNav(data) {
  const d = String(data || '').trim()
  return !d || /帮助|主菜单|返回|上一页|下一页|^菜单 /.test(d)
}
function labelsOf(k) {
  const rows = (k && k.content && k.content.rows) || []
  const out = []
  for (const r of rows) for (const b of (r.buttons || [])) {
    const d = (b.action && b.action.data || '').trim()
    if (isNav(d)) continue
    out.push((b.render_data && b.render_data.label) || '')
  }
  return out
}
function dataOf(k) {
  const rows = (k && k.content && k.content.rows) || []
  const out = []
  for (const r of rows) for (const b of (r.buttons || [])) {
    const d = (b.action && b.action.data || '').trim()
    if (isNav(d)) continue
    out.push(d)
  }
  return out
}
function defOf(n) { return COMMAND_DEFS.find(x => x.n === n) }
function seedOf(n) {
  for (const m of seed) { const c = (m.commands || []).find(x => x.name === n && m.id === 'menu_group_tools'); if (c) return c }
  return null
}

console.log('── A. 四类真源顺序（对齐小程序）──')
ok(G.CATEGORIES.map(c => c.key).join(',') === 'interact,manage,data,scheduled', '四类 key 顺序应为 interact/manage/data/scheduled')
const first = {
  interact: ['抽卡', '卧底', '宠物', '摇一摇', '变声', '运势', '真心话', '点歌'],
  manage: ['群公告', '成员标签', '入群欢迎/告别', '链接解析', '消息过滤', '多群广播台', '违禁词', '防刷屏'],
  data: ['活跃榜', '群看板', '群签到'],
  scheduled: ['定时任务', '每日早报', '订阅中心', '群日历'],
}
for (const cat of G.CATEGORIES) {
  const got = cat.items.map(x => x.label.replace(/^\S+\s/, '')).slice(0, first[cat.key].length)
  ok(JSON.stringify(got) === JSON.stringify(first[cat.key]), cat.name + ' 前 ' + first[cat.key].length + ' 项应按小程序顺序：' + first[cat.key].join('/') + '，实际 ' + got.join('/'))
}

console.log('── B. QQ 七条静态命令来自真源 ──')
for (const p of G.allPages()) {
  const d = defOf(p.cmd)
  ok(!!d, 'QQ 命令定义缺少 ' + p.cmd)
  if (d) {
    ok(dataOf(d.k).join(',') === dataOf(p.k).join(','), p.cmd + ' QQ 键盘按钮 data 顺序应与真源一致')
    ok(d.r === p.r, p.cmd + ' QQ 文案应与真源一致')
  }
}

console.log('── C. 软件种子与 QQ 真源同源 ──')
for (const p of G.allPages()) {
  const s = seedOf(p.cmd)
  ok(!!s, '软件种子缺少 ' + p.cmd)
  if (s) ok(dataOf(s.keyboard).join(',') === dataOf(p.k).join(','), p.cmd + ' 软件种子键盘应与真源一致')
}

console.log('── D. 功能全集零丢失（41 项 data 口令）──')
const baseline = [
  '抽卡','卧底','宠物','摇一摇','语音','运势','真心话','点歌',
  '竞猜','打赏','幸运花','花语占卜','求签','人格','互助',
  '群公告','标签','入群欢迎','解析','消息过滤','多群广播台','违禁词','防刷屏',
  '#公告#','群列表','开启群发','关闭群发','#群发#','禁言','踢人','我的ID','设置管理员',
  '活跃榜','群看板','群签到','群日程',
  '定时任务','每日早报','订阅中心','群日历',
]
const allNew = G.allPages().flatMap(p => dataOf(p.k))
const uniq = a => Array.from(new Set(a))
ok(uniq(baseline).length === baseline.length, '基线本身应无重复 data')
for (const d of baseline) ok(allNew.includes(d), '功能口令丢失：' + d)
ok(uniq(allNew).length === uniq(baseline).length, '功能口令总数应一致（无新增/丢失）')

console.log('── E. QQ 键盘上限 5 行 × 3 列 ──')
for (const p of G.allPages()) {
  const rows = p.k.content.rows
  ok(rows.length <= 5, p.cmd + ' 键盘行数 ' + rows.length + ' 超过 5')
  for (let i = 0; i < rows.length; i++) ok(rows[i].buttons.length <= 3, p.cmd + ' 第 ' + (i + 1) + ' 行按钮 ' + rows[i].buttons.length + ' 超过 3')
}

console.log('── F. 变异翻红自检 ──')
{
  const cat = G.CATEGORIES[0]
  const orig = cat.items[0]
  cat.items[0] = cat.items[1]
  const mutated = G.buildPage(cat, 1)
  ok(dataOf(mutated.k).join(',') !== dataOf(G.buildPage({ ...cat, items: [orig, ...cat.items.slice(1)] }, 1).k).join(','), '变异：调换功能顺序应改变键盘 data 顺序')
  cat.items[0] = orig
  const short = G.buildPage({ ...cat, items: cat.items.slice(1) }, 1)
  ok(dataOf(short.k).join(',') !== dataOf(G.buildPage(cat, 1).k).join(','), '变异：删除功能项应改变键盘')
}

console.log('\n[verify-group-category-align] pass=' + pass + ' fail=' + fail)
process.exit(fail ? 1 : 0)
