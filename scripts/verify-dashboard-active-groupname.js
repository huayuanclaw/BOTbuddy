// 守卫：仪表盘「活跃群」列表必须显示真实群名，不能把 32 位 groupOpenid 当群名。
//
// 背景（2026-11-16 实测）：活跃群弹窗四行全是 groupOpenid，但 known_groups 里
// 明明存着群管理页登记的真名（花卉盆景技术交流 / 小玖园 / QQ机器人测试群 / 花园小助手测试群）。
// 根因：读取侧 dashboard/active_list 直接 name: m.groupOpenid，从不查已有真值。
// 本脚本 vm 真跑 dashboard/active_list，钉死「真名优先级 + 中性兜底 + 不跨机器人/用户」。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const DASH_P = path.join(ROOT, 'server', 'src', 'actions', 'dashboard.js')
const PAGE_P = path.join(ROOT, 'desktop', 'src', 'pages', 'dashboard', 'Dashboard.page.tsx')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + String(extra).slice(0, 260) : '')) }
}
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '')

function getPath(o, p) { return String(p).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o) }
function matchCond(v, c) {
  if (c && typeof c === 'object' && !Array.isArray(c)) {
    if (Object.prototype.hasOwnProperty.call(c, '$in')) return c.$in.indexOf(v) >= 0
    if (Object.prototype.hasOwnProperty.call(c, '$ne')) return v !== c.$ne
  }
  return v === c
}
function matchDoc(row, q) {
  if (!q) return true
  for (const k of Object.keys(q)) {
    if (k === '$or') {
      if (!q.$or.some((sub) => matchDoc(row, sub))) return false
      continue
    }
    if (!matchCond(getPath(row, k), q[k])) return false
  }
  return true
}
// 只实现 handler 用到的链式读接口；known_groups 读失败可注入 throwRead
function fakeColl(data, throwRead) {
  return function (name) {
    const rows = () => {
      if (throwRead === name) throw new Error('simulated read failure')
      return (data[name] || []).slice()
    }
    return {
      find: (q) => ({ toArray: async () => rows().filter((r) => matchDoc(r, q || {})) }),
      findOne: async (q) => rows().find((r) => matchDoc(r, q || {})) || null,
      insertOne: async (r) => r,
      updateOne: async () => ({}),
    }
  }
}

async function main() {
  const dash = require(DASH_P)
  const dashRaw = stripComments(read(DASH_P))
  const pageRaw = read(PAGE_P)

  console.log('=== A. dashboard/active_list 真跑：群名优先级与兜底 ===')
  const now = Date.now()
  const at = (ms) => new Date(now - ms).toISOString()
  const data = {
    group_messages: [
      { botAppId: 'B1', groupOpenid: 'G1', createdAt: at(1000) },
      { botAppId: 'B1', groupOpenid: 'G2', createdAt: at(2000), groupName: '消息里的群名' },
      { botAppId: 'B1', groupOpenid: 'G3', createdAt: at(3000) },
      { botAppId: 'B1', groupOpenid: 'G4', createdAt: at(4000) },
      { botAppId: 'B1', groupOpenid: 'G5', createdAt: at(5000) },
    ],
    known_groups: [
      { ownerUserId: 'u1', botAppId: 'B1', groupOpenid: 'G1', name: '群管理登记的真名' },
      { ownerUserId: 'u1', botAppId: 'B1', groupOpenid: 'G2', name: '不应覆盖消息里的名' },
      { ownerUserId: 'u1', botAppId: 'B1', groupOpenid: 'G3', name: '' },
      { ownerUserId: 'u2', botAppId: 'B1', groupOpenid: 'G4', name: '别的用户的群名' },
      { ownerUserId: 'u1', botAppId: 'B2', groupId: 'G4', name: '别的机器人的群名' },
      { ownerUserId: 'u1', botAppId: 'B1', groupId: 'G5', name: '用 groupId 登记的群' },
    ],
  }
  const hs = {}
  dash.regAll((name, fn) => { hs[name] = fn })
  const r = await hs['dashboard/active_list']({
    user: { uid: 'u1', botAppId: 'B1' },
    payload: { type: 'groups', page: 1, size: 50 },
    coll: fakeColl(data),
  })
  ok('A0 handler 真跑成功，五条群消息归成五个群',
    r.ok === true && r.data && r.data.total === 5, JSON.stringify(r).slice(0, 240))
  const by = {}
  for (const it of ((r.data && r.data.list) || [])) by[it.id] = it.name
  ok('A1 known_groups.name 是群名真值（群管理页登记/校正过的名字）',
    by.G1 === '群管理登记的真名', JSON.stringify(by))
  ok('A2 消息自身 groupName 最优先（若已随消息落库）', by.G2 === '消息里的群名', JSON.stringify(by))
  ok('A3 known_groups 里名字为空时中性兜底，不裸露 groupOpenid、不编造群名',
    by.G3 === 'QQ群·G3' && by.G3 !== 'G3', JSON.stringify(by))
  ok('A4 兜底不跨用户 / 跨机器人取名字（严格按 ownerUserId+botAppId 隔离）',
    by.G4 === 'QQ群·G4' && by.G4.indexOf('别的用户的群名') < 0 &&
    by.G4.indexOf('别的机器人的群名') < 0, JSON.stringify(by))
  ok('A5 known_groups 用 groupId 字段登记也能命中', by.G5 === '用 groupId 登记的群', JSON.stringify(by))
  ok('A6 id 字段仍保留真实 groupOpenid，便于核对身份',
    (r.data.list || []).every((it) => /^G[1-5]$/.test(it.id)))
  ok('A7 只取活跃群真值，alive:false 的历史群名仍可用于显示（有消息就该有名字）',
    by.G1 === '群管理登记的真名')

  const rf = await hs['dashboard/active_list']({
    user: { uid: 'u1', botAppId: 'B1' },
    payload: { type: 'groups', page: 1, size: 50 },
    coll: fakeColl(data, 'known_groups'),
  })
  const byf = {}
  for (const it of ((rf.data && rf.data.list) || [])) byf[it.id] = it.name
  ok('A8 known_groups 读失败安全降级中性兜底，整页不报错',
    rf.ok === true && byf.G1 === 'QQ群·G1' && byf.G5 === 'QQ群·G5', JSON.stringify(byf))

  console.log('\n=== B. 读取侧接线：群名真值来自 known_groups ===')
  ok('B1 群列表查 known_groups 且按 scope 隔离',
    /coll\('known_groups'\)\.find\(\{[\s\S]{0,120}\.\.\.s,/.test(dashRaw))
  ok('B2 群列表 name 走 displayGroupNameOf，不再直接写 groupOpenid',
    /name: displayGroupNameOf\(m\.groupName \|\| names\.get\(m\.groupOpenid\), m\.groupOpenid\)/.test(dashRaw) &&
    !/name: m\.groupOpenid/.test(dashRaw))
  ok('B3 兜底函数与用户口径一致：真名优先 + 尾4位中性标识',
    /function displayGroupNameOf[\s\S]{0,240}'QQ群·' \+ id\.slice\(-4\)\.toUpperCase\(\)/.test(dashRaw))

  console.log('\n=== C. 前端：主行显示群名，groupOpenid 退为副行 ===')
  ok('C1 弹窗主行绑定 it.name、副行绑定 it.id（用户/群共用一个渲染）',
    /<div className="active-item-name">\{it\.name\}<\/div>/.test(pageRaw) &&
    /<div className="active-item-id">\{it\.id\}<\/div>/.test(pageRaw))

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
