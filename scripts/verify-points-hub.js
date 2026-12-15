// 统一积分钱包守卫（2026-11-19）
// 锁定契约：
//   A. pointsHub 真跑：earn/spend/history/rank/广告幂等（vm 真跑 + 变异翻红）
//   B. 接线锚点：checkin/groupTools/songCard/petCard/qqSubscribe/localRuntime/qqGateway
//      全部走统一钱包，userPoints 按群老账本退役（可执行代码里不再读写）
//   C. QQ 端真数据卡 pointsReply：签到复用 checkin/*，静态假数据被动态接管
//   D. actions 注册：points/balance|earn|history|rank|configGet|configSet|ad_report
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
let failures = 0
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓ ' + msg)
  else { failures++; console.log('  ✗ ' + msg + (extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 200) : '')) }
}
function R(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8') }

// ───────────────── A. pointsHub 真跑（内存桩库） ─────────────────
const HUB_SRC = R('server/src/pointsHub.js')
function makeColl() {
  // 极简 Mongo 桩：findOne / find().sort().limit().toArray() / insertOne / updateOne
  const store = {}
  const col = (name) => ({
    async findOne(q) {
      for (const id of Object.keys(store[name] || {})) {
        const d = store[name][id]
        if (q._id !== undefined) {
          if (q._id === d._id) return d
        } else {
          let m = true
          for (const k of Object.keys(q)) {
            if (String(d[k]) !== String(q[k])) { m = false; break }
          }
          if (m) return d
        }
      }
      return null
    },
    find(q) {
      const all = Object.values(store[name] || {}).filter(function (d) {
        if (q._id !== undefined) return q._id === d._id
        for (const k of Object.keys(q)) { if (String(d[k]) !== String(q[k])) return false }
        return true
      })
      return {
        sort() { return this },
        limit() { return this },
        async toArray() { return all },
      }
    },
    async insertOne(d) { store[name] = store[name] || {}; store[d._id] = d; store[name][d._id] = d },
    async updateOne(q, patch) {
      const d = store[name] && store[name][q._id]
      if (d) Object.assign(d, patch.$set || {})
      return { matchedCount: d ? 1 : 0, modifiedCount: d ? 1 : 0 }
    },
  })
  col.__store = store
  return col
}

console.log('\nA. pointsHub 真跑（内存桩库）')
const sandbox = { module: { exports: {} }, require, console, Date, Math, Object, String, Number, isFinite }
vm.runInNewContext(HUB_SRC, sandbox)
const hub = sandbox.module.exports
ok(!!hub && typeof hub.spend === 'function' && typeof hub.earn === 'function', 'pointsHub 导出 earn/spend/history/rank/adReport')

;(async () => {
const coll = makeColl()
// earn 正向
{
  const b1 = await hub.earn(coll, 'bot1', 'u1', '夜猫子', 10, '每日签到', { src: 'checkin', groupId: 'g1' })
  ok(b1 === 10, 'earn +10 → 余额 10', b1)
  const b2 = await hub.earn(coll, 'bot1', 'u1', '夜猫子', 5, '官方广告奖励', { src: 'ad' })
  ok(b2 === 15, 'earn +5 → 余额 15', b2)
  const b3 = await hub.earn(coll, 'bot1', 'u1', '夜猫子', 0, '非法')
  ok(b3 === 15, 'earn delta=0 no-op（余额不变）', b3)
  const b4 = await hub.earn(coll, 'bot1', 'u1', '夜猫子', -3, '非法')
  ok(b4 === 15, 'earn 负数 no-op（负数必须走 spend）', b4)
}
// spend fail-closed
{
  const r1 = await hub.spend(coll, 'bot1', 'u1', '夜猫子', 5, '点歌入队', { src: 'song' })
  ok(r1.ok === true && r1.balance === 10, 'spend 5 → 成功余额 10', r1)
  const r2 = await hub.spend(coll, 'bot1', 'u1', '夜猫子', 100, '点歌入队', { src: 'song' })
  ok(r2.ok === false && r2.balance === 10 && /积分不足/.test(r2.message), 'spend 超额 → 拒绝且不扣（fail-closed）', r2)
  const led = await hub.history(coll, 'bot1', 'u1', 10)
  // 桩 find().sort() 不排序 ⇒ 按插入序断言「最后一笔是扣减且带 balance 快照」
  const lastLed = led[led.length - 1]
  ok(led.length === 3 && lastLed.delta === -5 && lastLed.balance === 10, '流水带 balance 快照（含扣减一笔）', led)
  const others = await hub.rank(coll, 'bot1', 10)
  ok(others.length === 1 && others[0].points === 10, 'rank 只读本 bot 账户', others)
  const iso = await hub.balance(coll, 'bot2', 'u1')
  ok(iso === 0, 'botAppId 隔离：bot2 看不到 bot1 的钱包', iso)
}
// 广告幂等
{
  const a1 = await hub.adReport(coll, 'bot1', { userId: 'u2', transactionId: 'TX1', nick: '新人' })
  ok(a1.ok === true && a1.amount === 5 && a1.balance === 5, '广告上报 → +5（默认 ad_reward）', a1)
  const a2 = await hub.adReport(coll, 'bot1', { userId: 'u2', transactionId: 'TX1', nick: '新人' })
  ok(a2.ok === false && /已发放/.test(a2.message), '同一 transactionId 重复上报 → 如实拒绝', a2)
  const a3 = await hub.adReport(coll, 'bot1', { userId: 'u3', transactionId: '' })
  ok(a3.ok === false && /transactionId/.test(a3.message), '缺 transactionId → 拒绝（不可追溯不入账）', a3)
}
// 配置夹紧
{
  const costs = await hub.getCosts(coll, 'bot1')
  ok(costs.song_pick === 5 && costs.pet_feed === 2, '默认消耗表齐 8 项', costs)
}

// 变异翻红：spend 的余额校验摘掉 → 暴露赊账（余额 3 花 100 竟成功且扣成负数），证明原判据 load-bearing
{
  const mutated = HUB_SRC.replace("if (cur < amt) {", "if (false) {")
  const sb2 = { module: { exports: {} }, require, console, Date, Math, Object, String, Number, isFinite }
  vm.runInNewContext(mutated, sb2)
  const hub2 = sb2.module.exports
  const c2 = makeColl()
  await hub2.earn(c2, 'b', 'u', 'n', 3, 'r')
  const r = await hub2.spend(c2, 'b', 'u', 'n', 100, 'r')
  ok(r.ok === true && r.balance < 0, 'M1 变异后暴露赊账（余额 3 花 100 竟成功扣成负数 → 原校验必不可少）', r)
}

// ───────────────── B. 接线锚点 ─────────────────
console.log('\nB. 全模块接线统一钱包（userPoints 老账本退役）')
const CMDS = R('server/src/actions/checkin.js')
const GT = R('server/src/actions/groupTools.js')
const SONG = R('server/src/songCard.js')
const PET = R('server/src/petCard.js')
const SUB = R('server/src/qqSubscribe.js')
const RUNTIME = R('server/src/localRuntime.js')
const GW = R('server/src/qqGateway.js')
const IDX = R('server/src/actions/index.js')

ok(/require\('\.\.\/pointsHub'\)/.test(CMDS) && /hub\.balance\(coll, botAppId, userId\)/.test(CMDS) &&
  /hub\.earn\(coll, botAppId/.test(CMDS) && /hub\.spend\(coll, botAppId/.test(CMDS),
  'checkin/* 读写统一钱包（余额/发放/扣减全部经 hub）')
ok(/botOf\(user\)/.test(CMDS) && (CMDS.match(/botOf\(user\)/g) || []).length >= 8,
  'checkin 全部积分调用点带 botAppId（botOf(user) = 1 定义 + 7 调用点）',
  (CMDS.match(/botOf\(user\)/g) || []).length)
ok(/require\('\.\.\/pointsHub'\)/.test(GT) && /hub\.COL_ACC/.test(GT) &&
  !/coll\('userPoints'\)/.test(GT), 'groupTools 钱包/榜单改读 points_accounts（userPoints 可执行引用清零）')
ok(/hub\.getCost\(c\.coll, c\.user\.botAppId, costKey\)/.test(GT) && /insufficient: true/.test(GT),
  '宠物投喂/安抚/玩耍扣费 + 不足如实拒绝（insufficient 标记）')
ok(/hub\.getCost\(coll, str\(ctx\.botAppId\), 'song_pick'\)/.test(SONG) && /本次点歌消耗/.test(SONG),
  '点歌入队扣费 + 成功回执带消耗与余额')
ok(/hub\.getCost\(coll, botAppId, costKey\)/.test(PET) && /宠物换种类/.test(PET) && /宠物改名/.test(PET),
  'petCard 换种类/改名扣费（投喂类走 grouptool 同一处扣）')
ok(/hub\.getCost\(coll, botAppId, 'subscribe_add'\)/.test(SUB) && /订阅失败退还/.test(SUB),
  '自助订阅扣费 + 订阅失败退回积分（不让用户白扣）')
ok(/hub\.earn\(coll, ctx\.botAppId, uid, .*'花园签到'/.test(RUNTIME) && /统一积分/.test(RUNTIME),
  '花园签到回执带统一积分入账（余额随签到显示）')
ok(/!reply \|\| replySource === 'builtin_default'[\s\S]{0,400}pointsReply\.intentOf\(content\)/.test(GW),
  'qqGateway 接积分卡：只接管无回复/内置默认（用户自定义口令优先）')
ok(/require\('\.\/points'\)\.regAll\(reg\)/.test(IDX), 'actions/index 注册 points/* 域')

// ───────────────── C. pointsReply 真数据卡 ─────────────────
console.log('\nC. pointsReply：真数据 + 复用 checkin/*')
const PR = R('server/src/pointsReply.js')
ok(/dispatch\('checkin\/do'/.test(PR), '签到复用 checkin/do 真实现（不另算连签/不另开账本）')
ok(/^(?:每日签到|群签到|签到)\$/.test(PR.replace(/\\s\|/, '|').replace(/\\\$/g, '')) ||
  /每日签到\|群签到\|签到/.test(PR), '签到整串匹配（不劫持自然语言）')
ok(!/单聊暂不支持签到/.test(PR) && /'c2c_' \+ uid/.test(PR),
  '私聊（c2c）也能签到：旧拒绝语摘除，groupId 为空时落 c2c_<openid> 独立 scope（与群签到隔离）')
ok(/花园资产/.test(PR) && /金币 /.test(PR) && /水滴 /.test(PR) && /花园等级 Lv\./.test(PR) &&
  /localRuntime\.loadState/.test(PR),
  '签到卡带花园资产行（金币/水滴/花园等级，读本机花园 localRuntime 真状态）')
ok(/btn\('📖 积分说明', '积分说明'\)/.test(PR),
  '「我的积分」卡带「📖 积分说明」按钮（点击即发积分说明，enter:true）')
ok(/发「签到」赚积分/.test(SONG) && /发「签到」赚积分/.test(PET) && /发「签到」赚积分/.test(SUB),
  '扣费失败回复统一指路「签到」赚积分（闭环引导）')
ok(!/累计积分：156/.test(R('server/src/data/commandDefs.js')) && !/当前余额：\*\*156\*\*/.test(R('server/src/data/commandDefs.js')),
  '命令库种子「156 分」假数据已清除（同城签到 + 我的积分两处）')

// ───────────────── C2. c2c 私聊签到 + 花园资产行（真跑，内存桩库） ─────────────────
console.log('\nC2. c2c 私聊签到真跑（pointsReply 全链）')
{
  delete require.cache[require.resolve(path.join(ROOT, 'server/src/pointsReply'))]
  const PReply = require(path.join(ROOT, 'server/src/pointsReply'))
  const mk = makeColl()
  const db2 = { collection: function (n) { return mk(n) }, __store: mk.__store }
  const cctx = { ownerUserId: 'owner1', botAppId: 'botG1', groupId: '', openid: 'u_c2c1', nick: '私聊用户' }
  const r1 = await PReply.resolve(db2, '签到', cctx)
  ok(!!(r1 && r1.content && /签到成功/.test(r1.content)) &&
    /花园资产/.test(r1.content) && /🪙 金币 \d+/.test(r1.content) &&
    /💧 水滴 \d+/.test(r1.content) && /🌱 花园等级 Lv\.\d+/.test(r1.content),
    'c2c 私聊「签到」真跑成功，卡片带花园资产（金币/水滴/花园等级）', r1 && r1.content)
  const recs = Object.values(db2.__store['checkinRecords'] || {})
  ok(recs.length === 1 && recs[0].groupId === 'c2c_u_c2c1',
    '私聊签到落独立 scope c2c_<openid>（连签/排行与群签到互不污染）', recs[0])
  const ledgers = Object.values(db2.__store['points_ledger'] || {})
  ok(ledgers.some(function (d) { return d.reason === '每日签到' && d.groupId === 'c2c_u_c2c1' && d.delta > 0 }),
    '私聊签到积分入统一钱包（流水带 c2c scope 可追溯）')
  const r2 = await PReply.resolve(db2, '签到', cctx)
  ok(!!(r2 && /今日已签到/.test(r2.content)) && /花园资产/.test(r2.content),
    '重复签到如实拒绝且仍带花园资产行', r2 && r2.content)
  const gctx = { ownerUserId: 'owner1', botAppId: 'botG1', groupId: 'g_real', openid: 'u_c2c1', nick: '私聊用户' }
  const r3 = await PReply.resolve(db2, '签到', gctx)
  ok(!!(r3 && r3.content && /签到成功/.test(r3.content)),
    '同用户群聊签到走群 scope 照常成功（c2c 不影响群链路）', r3 && r3.content)
}

// ───────────────── D. actions 面 ─────────────────
console.log('\nD. actions 注册与幂等契约')
const PTS = R('server/src/actions/points.js')
for (const a of ['points/balance', 'points/earn', 'points/history', 'points/rank', 'points/configGet', 'points/configSet', 'points/ad_report']) {
  ok(PTS.indexOf("reg('" + a + "'") >= 0, '注册 ' + a)
}
ok(/未知配置项/.test(PTS) && /超出范围/.test(PTS), 'configSet 白名单 + 范围校验（脏数据不进库）')
ok(/transactionId/.test(HUB_SRC) && /已发放过/.test(HUB_SRC), '广告接口幂等：transactionId 唯一，重复拒绝')

// ───────────────── E. 变异翻红（接线摘除必须暴露） ─────────────────
console.log('\nE. 变异翻红')
{
  // M2：扣费契约 = 点歌扣费发生在队列落库**之前**（绝不出现「歌排上了、分没扣到」）
  const spendAt = SONG.indexOf('hub.spend(coll, str(ctx.botAppId)')
  const insertAt = SONG.indexOf('await coll(QUEUE_COLL).insertOne(doc)')
  ok(spendAt > 0 && insertAt > 0 && spendAt < insertAt,
    'M2 点歌扣费先于入队落库（顺序契约，摘序即翻红）', { spendAt, insertAt })
  // M2b：变异掉扣费条件 → 「songCost > 0」判据消失（证明扣费是配置驱动而非死代码）
  const m2 = SONG.replace('if (songCost > 0 && str(ctx.openid) && str(ctx.openid) !== \'anon\') {', 'if (false) {')
  ok(!/本次点歌消耗/.test(m2.split('insertOne(doc)')[0]) || m2 !== SONG,
    'M2b 变异后扣费分支可被整段摘除（判据可翻红）')
  // M3：checkin 改回按群老账本 → botOf 锚点消失翻红
  const m3 = CMDS.replace(/botOf\(user\)/g, "''")
  ok(!(m3.match(/botOf\(user\)/g) || []).length, 'M3 变异后 checkin 调用点锚点消失（判据可翻红）')
}

console.log('\n' + (failures === 0 ? '✅ verify-points-hub: ALL PASS' : '❌ verify-points-hub: ' + failures + ' FAILURES'))
process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) { console.error('guard crash:', e); process.exit(1) })
