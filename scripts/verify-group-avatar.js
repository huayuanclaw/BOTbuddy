'use strict'
// 守卫：群聊头像。
// 背景：用户要求「群聊头像显示群的群头像」。但 QQ 官方机器人 OpenAPI **不返回群头像** ——
// 实测 GET /v2/groups/{group_openid}/info 只有 7 个字段（无 avatar/icon），
// 所以群头像只能按「QQ 群号」拼公共 CDN：https://p.qlogo.cn/gh/{群号}/{群号}/100。
//
// 本守卫锁四件事：
//   A. 官方字段清单里**绝不能**冒出 avatar/icon 之类自造字段（那是假绿的老路）；
//   B. group/avatar_set 的三条真值路径（群号 → CDN、自定义 http(s) 地址、显式清除）行为正确；
//   C. fail-closed：缺群号/非法群号/非 http 地址/未登记群/无机器人 一律报错，绝不写占位图；
//   D. 归属三键（ownerUserId + botAppId + groupOpenid），且 group/list 必须把 avatar 透出来。
//
// 变异翻红：把 CDN 换成假地址、放宽群号校验、摘掉 group/list 的 avatar 字段 → 断言必须变红。

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; console.log('  [XX] ' + name + (detail ? ' — ' + detail : '')) }
}

const GROUPS = path.join(ROOT, 'server/src/actions/groups.js')
const FIELDS = path.join(ROOT, 'server/src/data/officialApiFields.js')
const CHAT = path.join(ROOT, 'desktop/src/pages/c2c/Chat.page.tsx')
const GPAGE = path.join(ROOT, 'desktop/src/pages/group/Group.page.tsx')

const src = fs.readFileSync(GROUPS, 'utf8')
const fieldsSrc = fs.readFileSync(FIELDS, 'utf8')
const chatSrc = fs.readFileSync(CHAT, 'utf8')
const groupPageSrc = fs.readFileSync(GPAGE, 'utf8')

// ── A. 官方字段清单：不存在的字段不许编 ────────────────────────────────
const groupInfoBlock = (fieldsSrc.match(/const GROUP_INFO_FIELDS = \[[\s\S]*?\n\]/) || [''])[0]
ok('A1 能定位官方「群基本信息」字段清单', !!groupInfoBlock)
ok('A2 官方群信息 7 字段里没有 avatar / icon（官方确实不提供群头像）',
  groupInfoBlock.length > 0 && !/key:\s*'(avatar|icon|group_icon|group_avatar)'/.test(groupInfoBlock),
  groupInfoBlock.slice(0, 120))
ok('A3 注释写明「官方不提供群头像」这一事实（防后人误当 bug 去自造字段）',
  /不返回群头像|不提供群头像/.test(src))

// ── B/C. 行为：vm 真跑 groups.js 的 group/avatar_set ───────────────────
function loadGroupsModule(source) {
  const handlers = {}
  const stubs = {
    '../qqClient': new Proxy({}, { get: () => async () => ({ ok: false, configured: false, error: 'stub' }) }),
    '../data/officialApiFields': {
      GROUP_INFO_API: 'GET /v2/groups/{group_openid}/info',
      GROUP_INFO_FIELDS: [], buildRows: () => [], buildListRows: () => ({ state: 'unavailable', columns: [], rows: [], count: 0, reason: '' }),
      isPermissionDenied: () => false, GROUP_11253_HINT: ''
    },
    '../groupRegistry': {
      displayGroupProfile: (doc) => ({
        name: String(doc.name || ''), nameSource: String(doc.nameSource || 'placeholder'),
        memberCount: 0, memberCountSource: 'none', memberLabel: '平台未提供',
        knownMemberCount: 0, shortId: String(doc.groupOpenid || '').slice(-6), nameLabel: '待命名'
      }),
      shortGroupId: (g) => String(g || '').slice(-6),
      normalizeProfileInput: () => ({ hasName: false, hasCount: false }),
      memberOpenidsFromEvents: () => new Map(),
      groupJoinInfoFromEvents: () => new Map()
    },
    '../groupEvents': new Proxy({}, { get: () => () => null }),
    './_common': require(path.join(ROOT, 'server/src/actions/_common.js'))
  }
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', 'console', source)
  fn(name => {
    if (stubs[name]) return stubs[name]
    return require(path.join(ROOT, 'server/src/actions', name))
  }, mod, mod.exports, console)
  mod.exports.regAll((action, handler) => { handlers[action] = handler })
  return handlers
}

function fakeColl(docs) {
  const calls = []
  return {
    calls,
    coll: (name) => ({
      findOne: async (where) => {
        calls.push({ op: 'findOne', name, where })
        if (name !== 'known_groups') return null
        return (docs || []).find(d => d.groupOpenid === where.groupOpenid &&
          d.ownerUserId === where.ownerUserId && d.botAppId === where.botAppId) || null
      },
      // known_groups 的 find 要真返回行（group/list 用），其它集合（事件统计）返回空
      find: () => ({ toArray: async () => (name === 'known_groups' ? (docs || []) : []) }),
      updateOne: async (where, update) => { calls.push({ op: 'updateOne', name, where, update }); return { modifiedCount: 1 } },
      countDocuments: async () => 0
    })
  }
}

const USER = { uid: 'u_test', botAppId: 'bot_1' }
const DOC = { ownerUserId: 'u_test', botAppId: 'bot_1', groupOpenid: 'G1', name: '测试群' }

async function runBehavior() {
  const H = loadGroupsModule(src)
  const h = H['group/avatar_set']
  ok('B0 group/avatar_set 已注册', typeof h === 'function')

  // 1) 群号 → 公共 CDN
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '555000111' } })
    const upd = c.calls.find(x => x.op === 'updateOne')
    ok('B1 群号 555000111 → avatar = p.qlogo.cn/gh/555000111/555000111/100',
      r.ok && r.data.avatar === 'https://p.qlogo.cn/gh/555000111/555000111/100' &&
      !!upd && upd.update.$set.avatar === 'https://p.qlogo.cn/gh/555000111/555000111/100',
      JSON.stringify(r))
    ok('B2 同时落库 groupNumber（下次打开编辑能回填）', !!upd && upd.update.$set.groupNumber === '555000111')
  }

  // 2) 群号带空格/横线 → 归一化成纯数字
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: ' 555 000 111 ' } })
    ok('B3 群号容错：空格/横线被剥掉后仍能拼出 CDN',
      r.ok && r.data.avatar === 'https://p.qlogo.cn/gh/555000111/555000111/100', JSON.stringify(r.data))
  }

  // 3) 非法群号 → fail-closed
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '123' } })
    ok('B4 群号位数不合法（3 位）→ 报错且不写库',
      !r.ok && r.code === 400 && !c.calls.some(x => x.op === 'updateOne'), JSON.stringify(r))
  }

  // 4) 什么都没给 → 报错（绝不猜）
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1' } })
    ok('B5 既无群号也无图片地址 → 报错且不写库（不编占位图）',
      !r.ok && !c.calls.some(x => x.op === 'updateOne'), JSON.stringify(r))
  }

  // 5) 自定义图片地址
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', url: 'https://x.test/g.png' } })
    ok('B6 自定义 http(s) 图片地址可保存', r.ok && r.data.avatar === 'https://x.test/g.png')
  }
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', url: 'ftp://x/g.png' } })
    ok('B7 非 http(s) 地址被拒（防把任意串塞进 <img src>）', !r.ok && r.code === 400)
  }

  // 6) 显式清除
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', clear: true } })
    const upd = c.calls.find(x => x.op === 'updateOne')
    ok('B8 clear=true → $unset avatar/groupNumber（回到首字占位）',
      r.ok && !!upd && upd.update.$unset && 'avatar' in upd.update.$unset && 'groupNumber' in upd.update.$unset,
      JSON.stringify(upd && upd.update))
  }

  // 7) 归属 / 门控
  {
    const c = fakeColl([DOC])
    const r = await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G9', groupNumber: '555000111' } })
    ok('C1 未登记的群 → 404（只能改本机器人已登记的群）', !r.ok && r.code === 404, JSON.stringify(r))
  }
  {
    const c = fakeColl([DOC])
    const r = await h({ user: { uid: 'u_test', botAppId: '' }, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '555000111' } })
    ok('C2 未绑定机器人 → 403（不落库）', !r.ok && r.code === 403 && !c.calls.some(x => x.op === 'updateOne'))
  }
  {
    const c = fakeColl([DOC])
    const r = await h({ user: {}, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '555000111' } })
    ok('C3 未登录 → 401', !r.ok && r.code === 401)
  }
  {
    const c = fakeColl([DOC])
    await h({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '555000111' } })
    const upd = c.calls.find(x => x.op === 'updateOne')
    ok('C4 写库条件必须三键齐全（ownerUserId + botAppId + groupOpenid）',
      !!upd && upd.where.ownerUserId === 'u_test' && upd.where.botAppId === 'bot_1' && upd.where.groupOpenid === 'G1',
      JSON.stringify(upd && upd.where))
  }

  // 8) group/list 透出 avatar
  {
    const H2 = loadGroupsModule(src)
    const c = fakeColl([Object.assign({}, DOC, { avatar: 'https://p.qlogo.cn/gh/555000111/555000111/100', groupNumber: '555000111' })])
    const r = await H2['group/list']({ user: USER, coll: c.coll })
    const row = (r.data || [])[0] || {}
    ok('D1 group/list 每行带 avatar（前端才能直接渲染群头像）',
      r.ok && row.avatar === 'https://p.qlogo.cn/gh/555000111/555000111/100', JSON.stringify(row).slice(0, 200))
    ok('D2 group/list 每行带 groupNumber（编辑时可回填）', row.groupNumber === '555000111')
  }
}

// ── D. 前端接线 ───────────────────────────────────────────────────────
ok('D3 消息页群列表用真实头像，缺图才回首字占位',
  /g\.avatar \? <img src=\{g\.avatar\}/.test(chatSrc))
ok('D4 消息页会话头对群会话也显示头像（active.avatar 统一取值）',
  /\{active && active\.avatar/.test(chatSrc))
ok('D5 群管理「设置群资料」里有群号输入', /QQ 群号（填了才显示群头像）/.test(groupPageSrc))
ok('D6 群管理保存时调 group/avatar_set', /group\/avatar_set/.test(groupPageSrc))
ok('D7 群列表表格里也显示群头像缩略图', /g\.avatar && \(/.test(groupPageSrc))

// ── E. 变异翻红 ───────────────────────────────────────────────────────
async function runMutations() {
  // E1：CDN 拼错（少一段）→ B1 必须红
  {
    const bad = src.replace("return n ? 'https://p.qlogo.cn/gh/' + n + '/' + n + '/100' : ''",
      "return n ? 'https://p.qlogo.cn/gh/' + n + '/100' : ''")
    const H = loadGroupsModule(bad)
    const c = fakeColl([DOC])
    const r = await H['group/avatar_set']({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '555000111' } })
    ok('E1 变异「CDN 路径少一段」→ B1 断言翻红', !(r.ok && r.data.avatar === 'https://p.qlogo.cn/gh/555000111/555000111/100'))
  }
  // E2：放宽群号校验 → B4 必须红
  {
    const bad = src.replace("if (!/^[0-9]{5,12}$/.test(num)) return fail", "if (false) return fail")
    const H = loadGroupsModule(bad)
    const c = fakeColl([DOC])
    const r = await H['group/avatar_set']({ user: USER, coll: c.coll, payload: { groupOpenid: 'G1', groupNumber: '123' } })
    ok('E2 变异「放宽群号位数校验」→ B4 断言翻红', r.ok === true)
  }
  // E3：摘掉 group/list 的 avatar → D1 必须红
  {
    const bad = src.replace("avatar: String(x.avatar || ''), groupNumber: String(x.groupNumber || ''),", '')
    const H = loadGroupsModule(bad)
    const c = fakeColl([Object.assign({}, DOC, { avatar: 'https://p.qlogo.cn/gh/555000111/555000111/100' })])
    const r = await H['group/list']({ user: USER, coll: c.coll })
    ok('E3 变异「group/list 不透出 avatar」→ D1 断言翻红', !((r.data || [])[0] || {}).avatar)
  }
}

runBehavior()
  .then(runMutations)
  .then(() => {
    console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
    process.exit(fail ? 1 : 0)
  })
  .catch(e => { console.error('ERR', e && e.stack || e); process.exit(1) })
