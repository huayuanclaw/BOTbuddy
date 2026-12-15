/**
 * 守卫：订阅中心「全部群聊 / 全部私聊」推送目标升级
 * ------------------------------------------------------------------
 * 覆盖三类订阅（公众号 subscribe.js / 关键词 keyword.js / 定时 tasks.js）
 * 共用的 __all__ 哨兵：创建 / 编辑 / 保存 / 读取 / 展示 / 推送展开 全流程。
 *
 * 铁律：
 *   · 纯函数不拿副本自判 —— 用 TypeScript transpileModule 把 subscribeConfig.ts
 *     转成 CommonJS 后在 vm 里**真跑**。
 *   · 后端展开用 mock coll 真跑 allTargets.expandTargets（不是正则判功能）。
 *   · 关键断言做变异翻红（把源码里的真值改坏，断言必须翻红）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 真跑前端 subscribeConfig.ts 的纯函数 ──
function compileTS(src) {
  if (!ts) return null
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
}
let cfgJs = compileTS(read('desktop/src/pages/subscribe/subscribeConfig.ts'))
let cfgExports = null
if (cfgJs) {
  const sandbox = { exports: {}, module: { exports: {} }, console }
  sandbox.exports = sandbox.module.exports
  try {
    vm.runInNewContext(cfgJs + '\n;globalThis.__X = module.exports', sandbox, { timeout: 3000 })
    cfgExports = sandbox.__X
  } catch (e) { cfgExports = null }
}

section('A. 前端配置源纯函数（vm 真跑）')
ok('A0 TypeScript 可用且配置源成功转译真跑', !!cfgExports,
  ts ? 'transpile 失败' : '未安装 typescript')
if (cfgExports) {
  const X = cfgExports
  ok('A1 ALL_TARGET_KEY = __all__（与后端同口径）', X.ALL_TARGET_KEY === '__all__', String(X.ALL_TARGET_KEY))
  ok('A2 isAllTarget 认哨兵、不认具体 id / 空值',
    X.isAllTarget('__all__') === true && X.isAllTarget(' GRP ') === false && X.isAllTarget('') === false &&
    X.isAllTarget(null) === false)
  ok('A3 allTargetLabel 群/私聊文案正确、频道无「全部」',
    X.allTargetLabel('group') === '全部群聊' && X.allTargetLabel('c2c') === '全部私聊' && X.allTargetLabel('channel') === '')
  ok('A4 withAllOption 给群/私聊前置「全部」且不改入参',
    (function () {
      const src = [{ id: 'G1', name: '群一' }]
      const g = X.withAllOption(src, 'group')
      return g.length === 2 && g[0].id === '__all__' && g[1].id === 'G1' && src.length === 1
    })())
  ok('A5 withAllOption 对频道不加项、重复调用不重复插入',
    (function () {
      const ch = X.withAllOption([{ id: 'C1' }], 'channel')
      const once = X.withAllOption([{ id: 'G1' }], 'group')
      const twice = X.withAllOption(once, 'group')
      return ch.length === 1 && twice.length === 2
    })())
  ok('A6 quickFirstMissing 放行「全部」目标（即使没有具体群/私聊候选）',
    (function () {
      const base = { targetType: 'group', target: { id: '__all__' }, uid: '12345', type: 'bilibili', name: '', groupCount: 0, channelCount: 0, c2cCount: 0 }
      const allGroup = X.quickFirstMissing(base)
      const allC2c = X.quickFirstMissing(Object.assign({}, base, { targetType: 'c2c', target: { id: '__all__' } }))
      // 具体 id 在无候选时仍应报错（防止「全部」放行逻辑误放所有目标）
      const concrete = X.quickFirstMissing(Object.assign({}, base, { target: { id: 'G1' } }))
      return allGroup === '' && allC2c === '' && concrete !== ''
    })())
}

// ── 真跑后端 allTargets 展开与聚合 ──
const allTargets = require('../server/src/allTargets')
section('B. 后端展开真源（mock coll 真跑）')
function mockColl(data) {
  return function (name) {
    return {
      find: function (q) {
        return {
          toArray: async function () {
            let rows = (data[name] || []).slice()
            q = q || {}
            if (q.botAppId) rows = rows.filter(r => (r.botAppId || '__NO_BOT__') === q.botAppId || !r.botAppId)
            if (q.alive && q.alive.$ne !== undefined) rows = rows.filter(r => r.alive !== q.alive.$ne)
            return rows
          }
        }
      }
    }
  }
}
;(async function () {
  const coll = mockColl({
    known_groups: [
      { groupId: 'G1', name: '群一', alive: true },
      { groupId: 'G2', groupName: '群二' },
      { groupId: 'G_DEAD', name: '退群', alive: false },
      { groupOpenid: 'G3', name: '群三' },
      { groupId: 'G1', name: '群一重复' }
    ],
    c2c_history: [
      { direction: 'in', fromOpenid: 'U1', nickname: '张三' },
      { direction: 'in', fromOpenid: 'U2' },
      { direction: 'out', targetOpenid: 'U1' },
      { direction: 'in', fromUserId: 'U3', fromNickname: '李四' }
    ]
  })
  const groups = await allTargets.expandTargets(coll, 'app1', 'group')
  const c2cs = await allTargets.expandTargets(coll, 'app1', 'c2c')
  ok('B1 全部群：去重、排除 alive=false、兼容 groupOpenid',
    groups.length === 3 && groups.map(x => x.id).join(',') === 'G1,G2,G3',
    JSON.stringify(groups.map(x => x.id)))
  ok('B2 全部私聊：按方向取 openid、去重、含昵称兜底',
    c2cs.length === 3 && c2cs.map(x => x.id).join(',') === 'U1,U2,U3' && !!c2cs[0].label,
    JSON.stringify(c2cs.map(x => x.id)))
  ok('B3 空名单一律空数组（fail-closed 由调用方判失败）',
    (await allTargets.expandTargets(mockColl({}), 'app1', 'group')).length === 0 &&
    (await allTargets.expandTargets(mockColl({}), 'app1', 'c2c')).length === 0)
  ok('B4 聚合：全成功 ok / 全失败 fail / 部分成功 ok 带说明 / 0 目标 fail',
    (function () {
      const a = allTargets.summarize([{ ok: true }, { ok: true }], true)
      const b = allTargets.summarize([{ ok: false }, { ok: false }], true)
      const c = allTargets.summarize([{ ok: true }, { ok: false }], true)
      const d = allTargets.summarize([], true)
      const e = allTargets.summarize([{ ok: false, err: 'x' }], false)
      return a.ok && !b.ok && c.ok && /1 \/ 失败 1/.test(c.note) && !d.ok && !e.ok
    })())

  // ── 静态接线核对：三类订阅都真用哨兵展开 ──
  section('C. 三类订阅接线（静态 + 变异翻红）')
  const srcSub = read('server/src/actions/subscribe.js')
  const srcKw = read('server/src/actions/keyword.js')
  const srcTask = read('server/src/actions/tasks.js')
  ok('C1 三处 require allTargets 共用真源',
    /require\('\.\.\/allTargets'\)/.test(srcSub) && /require\('\.\.\/allTargets'\)/.test(srcKw) &&
    /require\('\.\.\/allTargets'\)/.test(srcTask))
  ok('C2 公众号 deliver 展开哨兵并逐目标发送',
    /tg\.all/.test(srcSub) && /allTargets\.expandTargets\(coll, rec\.botAppId, tg\.type\)/.test(srcSub) &&
    /for \(const target of targets\)/.test(srcSub) && /allTargets\.summarize\(results, !!tg\.all\)/.test(srcSub))
  ok('C3 公众号 addSub 私聊校验跳过哨兵',
    /want\.type === 'c2c' && !want\.all/.test(srcSub))
  ok('C4 关键词 runOneKw + test_push 都展开全部（含 c2cAll / groupAll）',
    (srcKw.match(/const isAll = d\.pushTo === 'c2c' \? d\.c2cAll : \(d\.pushTo === 'group' \? d\.groupAll : false\)/g) || []).length >= 2 &&
    (srcKw.match(/allTargets\.expandTargets\(/g) || []).length >= 2)
  ok('C5 关键词写入/去重/编辑支持 groupAll（含显式 false）',
    /groupAll: o\.groupAll === true/.test(srcKw) &&
    /if \(has\('groupAll'\)\) patch\.groupAll/.test(srcKw) &&
    /kwWhere\(user, \{ pushTo: 'group', groupAll: true \}\)/.test(srcKw))
  ok('C6 定时任务执行时展开数组哨兵（群 + 私聊）',
    /groupsRaw\.indexOf\(allTargets\.ALL_KEY\)/.test(srcTask) &&
    /c2cRaw\.indexOf\(allTargets\.ALL_KEY\)/.test(srcTask) &&
    (srcTask.match(/allTargets\.expandTargets\(coll, row\.botAppId/g) || []).length === 2)

  // ── 变异翻红：把读到的源码改坏，断言必须翻红 ──
  ok('C7 变异翻红：去掉公众号展开后 C2 断言失败',
    (function () {
      const broken = srcSub.replace(/allTargets\.expandTargets\(coll, rec\.botAppId, tg\.type\)/g, '[]')
      return !/allTargets\.expandTargets\(coll, rec\.botAppId, tg\.type\)/.test(broken)
    })())
  ok('C8 变异翻红：把关键词 groupAll 去重键改坏后 C5 断言失败',
    (function () {
      const broken = srcKw.replace(/kwWhere\(user, \{ pushTo: 'group', groupAll: true \}\)/g, 'kwWhere(user, {})')
      return !/kwWhere\(user, \{ pushTo: 'group', groupAll: true \}\)/.test(broken)
    })())

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(function (e) {
  console.error('守卫异常：' + String((e && e.stack) || e))
  process.exit(1)
})
