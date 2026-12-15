/**
 * 守卫：群禁言按官方文档实现（旧文件名保留，契约已更新）
 *
 * 背景：官方索引「群禁言」只有
 *   GET  /v2/groups/{group_openid}/restrict_chat_setting（查询）
 *   POST /v2/groups/{group_openid}/restrict_chat_setting（请求体仅 members[]）
 * global_rule 只在 GET 响应 schema 中出现，没有官方写入接口。旧实现写 global_rule
 * 得到 HTTP 200 但状态不变（截图：写入 always、回读 none），因此必须改为成员级批量禁言。
 *
 * 覆盖：
 *  A. 源码契约：不写 global_rule / 普通成员过滤 / 批次上限 / 回读核对 / 记录名单隔离
 *  B. vm 真跑：批量、>20 分批、回读失败、解除只清记录名单、无记录不解除
 *  C. 变异翻红：去掉回读核对或成员过滤后，守卫必须证明会漏判（断言有效）
 */
const fs = require('fs')
const vm = require('vm')
const path = require('path')

const root = path.resolve(__dirname, '..')
const F = {
  qq: path.join(root, 'server/src/qqClient.js'),
  groups: path.join(root, 'server/src/actions/groups.js'),
  page: path.join(root, 'desktop/src/pages/group/Group.page.tsx')
}
function read(p) { return fs.readFileSync(p, 'utf8') }
let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(detail).slice(0, 180) : '')) }
}
function balanced(src, open, oc, cc) {
  let d = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === oc) d++
    else if (src[i] === cc) { d--; if (d === 0) return src.slice(open, i + 1) }
  }
  return ''
}
function grabFn(src, name, isAsync) {
  const re = new RegExp('(?:^|\\n)\\s*(?:export\\s+)?' + (isAsync === false ? '' : 'async\\s+') + 'function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw Error('miss ' + name)
  const open = src.indexOf('{', m.index + m[0].length)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}

const QQ_SRC = read(F.qq)
const GROUPS_SRC = read(F.groups)
const PAGE_SRC = read(F.page)
const HELPERS = grabFn(QQ_SRC, 'rfc3339Beijing', false) + '\n' + grabFn(QQ_SRC, 'isMuteRoleError', false) + '\n'

console.log('=========== 群禁言官方实现守卫 ===========')
console.log('\n[A] 源码契约')

const sg = grabFn(QQ_SRC, 'setGlobalMute', true)
const smb = grabFn(QQ_SRC, 'muteMembersBatch', true)
const la = grabFn(QQ_SRC, 'listAllGroupMembers', true)
const ga = GROUPS_SRC.slice(GROUPS_SRC.indexOf("reg('group/mute_global'"), GROUPS_SRC.indexOf('// ── 欢迎词列表'))

ok('A1 官方 POST 只写 members[]，不再写 global_rule',
  /members/.test(smb) && !/global_rule\s*:/.test(sg) && !/global_rule\s*:/.test(smb))
ok('A2 全员范围逐页列群成员（cursor 分页 + 防重）',
  /getMemberList\(groupOpenid, cursor\)/.test(la) && /next_cursor/.test(la) && /seen\.has/.test(la))
ok('A3 只禁言普通成员（member_role=member 且 bot!==true）',
  /member_role \|\| ''\) === 'member'/.test(sg) && /m\.bot !== true/.test(sg))
ok('A4 批量成员 ≤20，时长 ≤30 天（官方硬限制）',
  /plain\.length > 20/.test(smb) && /30 \* 24 \* 3600/.test(smb) && /i \+= 20/.test(sg))
ok('A5 schedule 写入明确拒绝（官方没有 global_rule 写入接口）',
  /官方未提供群级定时\/周期禁言写入接口/.test(sg) && /targetMode = mode === 'none' \|\| mode === 'always'/.test(sg))
ok('A6 写后 GET 回读逐人核对，不一致即 fail-closed',
  /getMuteSetting\(groupOpenid\)/.test(sg) && /pending = ids\.filter/.test(sg) && /if \(pending\.length\)/.test(sg))
ok('A7 解除只处理传入名单（记录外禁言不误解除）',
  /o\.memberOpenids/.test(sg) && /没有本软件设置的全员禁言记录/.test(sg))
ok('A8 action 按 owner+botAppId+群隔离记录，pending 先落库、成功再更新',
  /group_mute_batches/.test(ga) && /s\.ownerUserId/.test(ga) && /s\.botAppId/.test(ga) && /status: 'pending'/.test(ga) && /status: 'success'/.test(ga))
ok('A9 前端不再有定时/周期规则写入入口',
  !/submitScheduleRule/.test(PAGE_SRC) && !/mode: 'schedule'/.test(PAGE_SRC) && !/showScheduleForm/.test(PAGE_SRC))
ok('A10 前端明确说明官方无 global_rule 写入接口',
  /官方没有 global_rule 写入接口/.test(PAGE_SRC) && /定时\/周期规则仅能读取/.test(PAGE_SRC))
ok('A11 前端时长透传 duration，并限制 5 分钟～30 天',
  /payload\.duration = secs/.test(PAGE_SRC) && /secs < 300 \|\| secs > 30 \* 24 \* 3600/.test(PAGE_SRC))
ok('A12 前端按钮名与官方实现一致（按成员全员禁言）',
  /按成员全员禁言/.test(PAGE_SRC) && /解除全员禁言/.test(PAGE_SRC))
ok('A13 到期时间走官方 RFC3339（+08:00 无毫秒），最短 5 分钟',
  /rfc3339Beijing\(Date\.now\(\) \+ secs \* 1000\)/.test(QQ_SRC) &&
  /secs < 300/.test(smb) && /Math\.max\(300/.test(sg) && /secs < 300/.test(PAGE_SRC))
ok('A14 管理员/机器人目标跳过而非整批失败；本地已发言成员作候选名单',
  /isMuteRoleError/.test(sg) && /skipDetails\.push/.test(sg) &&
  /group_messages/.test(ga) && /direction: 'in'/.test(ga))

console.log('\n[B] 真跑：官方 members[] 批量写 / 回读 / 解除范围')

function loadGlobal(handler) {
  const calls = []
  const ctx = {
    String, Number, Math, Array, Object, Date, JSON, Map, Set, parseInt, isFinite, encodeURIComponent,
    setTimeout: (fn) => fn(),
    apiGet: async (p) => { calls.push({ kind: 'get', path: String(p) }); return handler('get', String(p)) },
    apiPostJson: async (p, b) => { calls.push({ kind: 'post', path: String(p), body: b }); return handler('post', String(p), b) },
    safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String((e && e.message) || e) } } }
  }
  const src = [
    HELPERS + grabFn(QQ_SRC, 'getMuteSetting', true),
    grabFn(QQ_SRC, 'getMemberList', true),
    grabFn(QQ_SRC, 'listAllGroupMembers', true),
    grabFn(QQ_SRC, 'muteMembersBatch', true),
    grabFn(QQ_SRC, 'setGlobalMute', true)
  ].join('\n')
  const fns = vm.runInNewContext('(function(){' + src + '\nreturn {setGlobalMute}})()', ctx)
  return { fns, calls }
}
const mkMember = (id, role, bot) => ({ member_openid: id, member_role: role || 'member', bot: bot === true })
const muteState = ids => ({ data: { global_rule: { mode: 'always' }, members: ids.map(id => ({ member_openid: id, mute_expire_at: new Date(Date.now() + 3600000).toISOString() })) } })
const noMute = () => ({ data: { global_rule: { mode: 'none' }, members: [] } })

;(async () => {
  // B1 普通成员禁言，管理员/群主/机器人被排除
  {
    const posts = []
    const members = [mkMember('M1'), mkMember('M2'), mkMember('ADM', 'admin'), mkMember('OWN', 'owner'), mkMember('BOT', 'member', true)]
    const { fns } = loadGlobal((kind, p, b) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members, next_cursor: '' } }
      if (kind === 'get') return muteState(['M1', 'M2'])
      posts.push(b); return {}
    })
    const r = await fns.setGlobalMute('G', 'always', { duration: 3600 })
    const ids = posts.flatMap(p => p.members.map(m => m.member_openid))
    ok('B1 仅普通成员被禁言，写后回读确认',
      r.ok && r.data.verified === true && r.data.affected === 2 &&
      JSON.stringify(ids) === JSON.stringify(['M1', 'M2']) &&
      posts.every(p => p.members.length === 1 && p.members[0].op === 'add' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(p.members[0].mute_expire_at)), JSON.stringify({ r, ids }))
  }
  // B2 21 人 → 两批 ≤20
  {
    const posts = []
    const members = Array.from({ length: 21 }, (_, i) => mkMember('U' + i))
    const { fns } = loadGlobal((kind, p, b) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members, next_cursor: '' } }
      if (kind === 'get') return muteState(members.map(m => m.member_openid))
      posts.push(b); return {}
    })
    const r = await fns.setGlobalMute('G', 'always', { duration: 300 })
    ok('B2 多人逐个下发，单次始终 ≤20（管理员拒绝不会连累整批）',
      r.ok && posts.length === 21 && posts.every(p => p.members.length === 1) && r.data.affected === 21,
      JSON.stringify({ ok: r.ok, batches: posts.map(p => p.members.length) }))
  }
  // B3 回读没生效 → fail-closed
  {
    const members = [mkMember('M1')]
    const { fns } = loadGlobal((kind, p) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members, next_cursor: '' } }
      if (kind === 'get') return noMute()
      return {}
    })
    const r = await fns.setGlobalMute('G', 'always', { duration: 300 })
    ok('B3 写入后回读未生效 → ok:false，绝不假成功',
      r.ok === false && /未生效/.test(r.error), JSON.stringify(r))
  }
  // B4 群成员列表失败 → 不下发任何禁言
  {
    const { fns, calls } = loadGlobal((kind) => kind === 'get'
      ? { ok: false, error: '11253 应用无接口访问权限' } : ({}))
    const r = await fns.setGlobalMute('G', 'always', { duration: 300 })
    ok('B4 列成员失败 → fail-closed 且有错误原因',
      r.ok === false && /读取群成员失败/.test(r.error) && calls.filter(c => c.kind === 'post').length === 0, JSON.stringify(r))
  }
  // B5 定时/周期规则不再写入
  {
    const { fns, calls } = loadGlobal(() => ({ data: { members: [], next_cursor: '' } }))
    const r = await fns.setGlobalMute('G', 'schedule', { scheduleRules: [{}] })
    ok('B5 schedule → ok:false，零官方调用',
      r.ok === false && /官方未提供/.test(r.error) && calls.length === 0, JSON.stringify(r))
  }
  // B6 无记录解除 → 不动任何成员
  {
    const { fns, calls } = loadGlobal(() => ({ data: { members: [], next_cursor: '' } }))
    const r = await fns.setGlobalMute('G', 'none', { memberOpenids: [] })
    ok('B6 无本软件记录 → 不解除任何禁言',
      r.ok === false && /没有本软件设置的全员禁言记录/.test(r.error) && calls.filter(c => c.kind === 'post').length === 0, JSON.stringify(r))
  }
  // B7 解除：只清记录名单，op=del + 空 expire，回读确认
  {
    const posts = []
    const members = [mkMember('M1'), mkMember('M2'), mkMember('OTHER')]
    const { fns } = loadGlobal((kind, p, b) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members, next_cursor: '' } }
      if (kind === 'get') return muteState(posts.length ? ['OTHER'] : ['M1', 'OTHER'])
      posts.push(b); return {}
    })
    const r = await fns.setGlobalMute('G', 'none', { memberOpenids: ['M1', 'M2'] })
    const item = posts[0] && posts[0].members[0]
    ok('B7 解除只处理记录中且仍生效的成员（OTHER 保留），回读确认',
      r.ok && r.data.verified === true && r.data.affected === 1 &&
      posts.length === 1 && item.op === 'del' && item.member_openid === 'M1' && item.mute_expire_at === '',
      JSON.stringify({ r, posts }))
  }
  // B8 解除后仍有目标处于禁言 → fail-closed
  {
    const members = [mkMember('M1')]
    const { fns } = loadGlobal((kind, p) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members, next_cursor: '' } }
      if (kind === 'get') return muteState(['M1'])
      return {}
    })
    const r = await fns.setGlobalMute('G', 'none', { memberOpenids: ['M1'] })
    ok('B8 解除未生效 → ok:false', r.ok === false && /未生效/.test(r.error), JSON.stringify(r))
  }

  // B9 本地候选名单里混有管理员 → 跳过，继续禁言普通成员
  {
    const posts = []
    const { fns } = loadGlobal((kind, p, b) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members: [], next_cursor: '' } }
      if (kind === 'get') return muteState(['M1'])
      posts.push(b)
      if (b.members[0].member_openid === 'ADM') throw new Error('目标成员为机器人/群主/管理员，不允许被禁言')
      return {}
    })
    const r = await fns.setGlobalMute('G', 'always', { duration: 300, memberOpenids: ['ADM', 'M1'] })
    ok('B9 管理员候选被跳过，普通成员仍禁言成功',
      r.ok && r.data.affected === 1 && r.data.skipped === 1 &&
      JSON.stringify(r.data.memberOpenids) === JSON.stringify(['M1']) && posts.length === 2,
      JSON.stringify({ r, posts }))
  }
  // B10 全都是管理员 → 明确失败，不谎报成功
  {
    const { fns } = loadGlobal((kind, p, b) => {
      if (kind === 'get' && p.indexOf('/members') >= 0) return { data: { members: [], next_cursor: '' } }
      if (kind === 'get') return noMute()
      if (b.members[0].member_openid === 'ADM') throw new Error('目标成员为机器人/群主/管理员，不允许被禁言')
      return {}
    })
    const r = await fns.setGlobalMute('G', 'always', { duration: 300, memberOpenids: ['ADM'] })
    ok('B10 全部候选均不可操作 → ok:false，零假成功',
      r.ok === false && /所有候选成员/.test(r.error), JSON.stringify(r))
  }

  console.log('\n[C] 变异翻红：关键防线被删时，守卫断言必须证明会漏判')
  {
    const mutantSrc = sg.replace(/if \(pending\.length\) \{[\s\S]*?\n    \}/, '/* MUTANT: removed */')
    ok('C0 回读校验变异注入成功', mutantSrc !== sg && /MUTANT/.test(mutantSrc))
    const members = [mkMember('M1')]
    const ctx = {
      String, Number, Math, Array, Object, Date, JSON, Map, Set, parseInt, isFinite, encodeURIComponent,
      setTimeout: (fn) => fn(),
      apiGet: async (p) => String(p).indexOf('/members') >= 0
        ? { data: { members, next_cursor: '' } } : noMute(),
      apiPostJson: async () => ({}),
      safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String(e.message || e) } } }
    }
    const src = [
      HELPERS + grabFn(QQ_SRC, 'getMuteSetting', true), grabFn(QQ_SRC, 'getMemberList', true),
      grabFn(QQ_SRC, 'listAllGroupMembers', true), grabFn(QQ_SRC, 'muteMembersBatch', true), mutantSrc
    ].join('\n')
    const mutant = vm.runInNewContext('(function(){' + src + '\nreturn setGlobalMute})()', ctx)
    const r = await mutant('G', 'always', { duration: 300 })
    ok('C1 抹掉回读校验 → 变异体产生假成功（证明 A6/B3 有意义）',
      r.ok === true && r.data.verified === true, JSON.stringify(r))
  }
  {
    const mutantFilter = sg.replace(/String\(m\.member_role \|\| ''\) === 'member' && m\.bot !== true/, 'true')
    ok('C2 成员过滤变异注入成功', mutantFilter !== sg)
    const members = [mkMember('M1'), mkMember('ADM', 'admin')]
    const ctx = {
      String, Number, Math, Array, Object, Date, JSON, Map, Set, parseInt, isFinite, encodeURIComponent,
      setTimeout: (fn) => fn(),
      apiGet: async (p) => String(p).indexOf('/members') >= 0
        ? { data: { members, next_cursor: '' } } : muteState(['M1', 'ADM']),
      apiPostJson: async () => ({}),
      safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String(e.message || e) } } }
    }
    const src = [
      HELPERS + grabFn(QQ_SRC, 'getMuteSetting', true), grabFn(QQ_SRC, 'getMemberList', true),
      grabFn(QQ_SRC, 'listAllGroupMembers', true), grabFn(QQ_SRC, 'muteMembersBatch', true), mutantFilter
    ].join('\n')
    const mutant = vm.runInNewContext('(function(){' + src + '\nreturn setGlobalMute})()', ctx)
    const r = await mutant('G', 'always', { duration: 300 })
    ok('C3 抹掉普通成员过滤 → 变异体把管理员也算进去（证明 A3/B1 有意义）',
      r.ok === true && r.data.affected === 2, JSON.stringify(r))
  }

  console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
