#!/usr/bin/env node
/* eslint-disable */
/**
 * 守卫：机器人已退群的本地纠偏 + 手动隐藏（2026-11-20）
 *
 * 背景：QQ 没有「机器人所在群」查询接口（bot_state/info 都是 11253 白名单），
 * 退群事件在进程离线期间丢失 ⇒ known_groups.alive 卡在 true ⇒ 群仍显示、点开必报「非群成员」。
 * 修复：官方接口返回「机器人非群成员/不在该群」时精确置 alive=false（不删数据、可逆）；
 * 另加 group/hide 手动兜底入口。11253（应用级权限未开放）必须排除，绝不误伤。
 *
 * 锁住的缺陷：
 *   ① 官方报「非群成员」却没有纠偏信号，alive 永远卡 true；
 *   ② 用 11253 当退群信号误伤（应用级权限≠退群）；
 *   ③ 纠偏写库跨归属（不按 ownerUserId+botAppId+groupOpenid 三键）；
 *   ④ 用户看到生硬的 `QQ API ... HTTP 400 鉴权失败，机器人非群成员` 原始日志。
 *
 * 运行：node scripts/verify-bot-not-in-group.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const F = {
  groups: path.join(ROOT, 'server/src/actions/groups.js'),
  page: path.join(ROOT, 'desktop/src/pages/group/Group.page.tsx'),
}
let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++ } else { fails.push(name + (extra ? '\n       → ' + extra : '')) }
}
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').replace(/\0/g, '') }

const GROUPS_SRC = read(F.groups)
const PAGE_SRC = read(F.page)

console.log('=========== 退群纠偏 + 手动隐藏守卫 ===========')

// ── A. 源码契约 ──
console.log('\n[A] 源码契约')
ok('A1 isBotNotInGroupError 助手存在且被导出',
  /function isBotNotInGroupError\s*\(/.test(GROUPS_SRC) && /isBotNotInGroupError,\s*markLeftIfNotMember/.test(GROUPS_SRC))
ok('A2 markLeftIfNotMember 排除 11253/11254/应用级权限',
  /11253.*11254|11254/.test(GROUPS_SRC) && /应用级|未向本应用开放/.test(GROUPS_SRC))
ok('A3 markLeftIfNotMember 三键精筛（scope + groupOpenid）',
  /\{\s*\.\.\.s,\s*groupOpenid:\s*safeGid\s*\}/.test(GROUPS_SRC))
ok('A4 所有群级官方 action 都接入纠偏（mute_get/join_requests/blacklist 等）',
  ['mute_get', 'join_requests', 'blacklist', 'mute_global', 'mute', 'approve_join',
    'members', 'member_detail', 'batch_remove', 'blacklist_op', 'recall', 'send_message']
    .every(a => {
      const at = GROUPS_SRC.indexOf("reg('group/" + a + "'")
      if (at < 0) return false
      const seg = GROUPS_SRC.slice(at, GROUPS_SRC.indexOf("reg('group/", at + 10) < 0 ? GROUPS_SRC.length : GROUPS_SRC.indexOf("reg('group/", at + 10))
      return /markLeftIfNotMember\(/.test(seg)
    }))
ok('A5 group/hide 手动隐藏 action 存在且为 alive=false（不删数据）',
  /reg\('group\/hide'/.test(GROUPS_SRC) && /hidden-manually/.test(GROUPS_SRC))
ok('A6 group/hide 有 guard(user) 且要求 botAppId',
  (() => {
    const at = GROUPS_SRC.indexOf("reg('group/hide'")
    const seg = GROUPS_SRC.slice(at, at + 500)
    return /guard\(user\)/.test(seg) && /user\.botAppId/.test(seg)
  })())
ok('A7 前端群列表有「隐藏此群」按钮 + hideGroup 方法',
  /隐藏此群/.test(PAGE_SRC) && /async hideGroup\s*\(/.test(PAGE_SRC) && /group\/hide/.test(PAGE_SRC))
ok('A8 前端 briefGroupApiError 收敛「非群成员」文案',
  /非群成员/.test(PAGE_SRC))

// ── B. 纯函数真跑（isBotNotInGroupError）──
console.log('\n[B] 非群成员识别真跑')
const gmod = require(F.groups)
const isNot = gmod.isBotNotInGroupError
const cases = [
  ['QQ API /v2/groups/FBBF/join_request_list → HTTP 400 鉴权失败，机器人非群成员', true, '用户实际报错①'],
  ['QQ API /v2/groups/FBBF/restrict_chat_setting → HTTP 400 鉴权失败，机器人非群成员', true, '用户实际报错②'],
  ['读取禁言设置：QQ API ... bot is not in the group', true, '英文文案'],
  ['QQ API /v2/groups/X/member_blacklist → HTTP 400 平台未向本应用开放该接口（11253）', false, '用户实际报错③-11253 必须排除'],
  ['平台未向本应用开放该接口（11253）：属于应用级权限，普通机器人无法自助开通', false, '11253 文案'],
  ['应用级权限未开放 11254', false, '11254 文案'],
  ['610009 平台无此接口', false, '610009 文案'],
  ['读取群成员列表：无真实凭据 MOCK', false, '无凭据'],
  ['', false, '空串'],
]
for (const [s, exp, label] of cases) {
  ok('B:' + label, isNot({ message: s }) === exp, '输入=' + s.slice(0, 50))
}

// ── C. 纠偏写库真跑（归属隔离 / 不误伤）──
console.log('\n[C] 纠偏写库真跑')
function makeColl(seed) {
  const store = JSON.parse(JSON.stringify(seed))
  return {
    store,
    coll(name) {
      if (name !== 'known_groups') throw new Error('unexpected coll ' + name)
      const match = (w, r) => Object.keys(w).every(k => String(r[k]) === String(w[k]))
      return {
        async findOne(w) { return store.find(r => match(w, r)) || null },
        async updateOne(w, u) { const d = store.find(r => match(w, r)); if (d) Object.assign(d, u.$set || {}); return { modifiedCount: d ? 1 : 0 } }
      }
    }
  }
}
const seed = [
  { ownerUserId: 'uA', botAppId: 'b1', groupOpenid: 'G1', alive: true, lastActive: true, name: '目标群' },
  { ownerUserId: 'uB', botAppId: 'b1', groupOpenid: 'G1', alive: true, lastActive: true, name: '别人的同名群' },
  { ownerUserId: 'uA', botAppId: 'b1', groupOpenid: 'G2', alive: true, lastActive: true, name: '正常群' },
]
;(async () => {
  const db = makeColl(seed)
  const user = { uid: 'uA', botAppId: 'b1' }
  const errNotMember = { ok: false, code: 500, message: '读取入群申请：QQ API /v2/groups/G1/join_request_list → HTTP 400 鉴权失败，机器人非群成员' }
  const ret = await gmod.markLeftIfNotMember(db.coll, user, 'G1', errNotMember)
  ok('C1 原错误对象原样透出（不吞官方报错）', ret === errNotMember)
  ok('C2 目标群 alive=false', db.store[0].alive === false, JSON.stringify(db.store[0]))
  ok('C3 leftReason=bot-not-in-group', db.store[0].leftReason === 'bot-not-in-group')
  ok('C4 跨账号同名群不受影响', db.store[1].alive === true)
  ok('C5 同账号其它群不受影响', db.store[2].alive === true)

  const db2 = makeColl(seed)
  const err11253 = { ok: false, message: 'member_blacklist → 平台未向本应用开放该接口（11253）' }
  await gmod.markLeftIfNotMember(db2.coll, user, 'G1', err11253)
  ok('C6 11253 错误不纠偏（alive 保持 true）', db2.store[0].alive === true)

  const db3 = makeColl(seed)
  await gmod.markLeftIfNotMember(db3.coll, { uid: 'uA', botAppId: '' }, 'G1', errNotMember)
  ok('C7 无 botAppId 时 fail-closed 不动库', db3.store[0].alive === true)

  // ── D. 变异翻红 ──
  console.log('\n[D] 变异翻红（证明守卫非假绿）')
  const EXCLUDE_LINE = "  if (/11253|11254|610009|未向本应用开放|无接口访问权限|应用级/.test(s)) return false"
  const without11253 = GROUPS_SRC.replace(EXCLUDE_LINE, '')
  const excludedRemoved = without11253.length < GROUPS_SRC.length
  // 混合文案：既含"非群成员"关键词，又带 11253。正常时排除行挡住→false；删掉排除行→误判 true。
  const MIXED = 'HTTP 400 机器人非群成员（11253）'
  let beforeExclude = null, afterExclude = null
  try {
    const sandbox = { module: { exports: {} }, exports: {}, require, console }
    vm.createContext(sandbox)
    const reSrc = /const NOT_IN_GROUP_RE = [^\n]+/.exec(GROUPS_SRC)
    const fnNormal = /function isBotNotInGroupError\s*\([\s\S]*?\n\}/.exec(GROUPS_SRC)
    const fnMutant = /function isBotNotInGroupError\s*\([\s\S]*?\n\}/.exec(without11253)
    if (reSrc && fnNormal) {
      const s1 = { module: { exports: {} }, exports: {}, require, console }; vm.createContext(s1)
      vm.runInContext(reSrc[0] + '\n' + fnNormal[0] + '\nthis.__fn = isBotNotInGroupError;', s1)
      beforeExclude = s1.__fn({ message: MIXED })
    }
    if (reSrc && fnMutant) {
      const s2 = { module: { exports: {} }, exports: {}, require, console }; vm.createContext(s2)
      vm.runInContext(reSrc[0] + '\n' + fnMutant[0] + '\nthis.__fn = isBotNotInGroupError;', s2)
      afterExclude = s2.__fn({ message: MIXED })
    }
  } catch (e) { /* keep null */ }
  ok('D1 去掉 11253 排除后守卫翻红（混合文案被误判为退群）',
    excludedRemoved && beforeExclude === false && afterExclude === true,
    'removed=' + excludedRemoved + ' before=' + beforeExclude + ' after=' + afterExclude)

  ok('D2 去掉某 action 的纠偏调用会被 A4 检出',
    (() => {
      const mutated = GROUPS_SRC.replace(
        "return await markLeftIfNotMember(coll, user, payload.groupOpenid, platformResult(r, '读取入群申请'))",
        "return platformResult(r, '读取入群申请')")
      return !/reg\('group\/join_requests'[\s\S]{0,300}markLeftIfNotMember\(/.test(mutated)
    })())

  // ── 汇总 ──
  console.log('\n================================================')
  console.log('PASS ' + pass + ' / ' + (pass + fails.length))
  if (fails.length) {
    console.log('\nFAILS:')
    fails.forEach(f => console.log('  ✗ ' + f))
    process.exit(1)
  }
  console.log('ALL GREEN ✅')
})().catch(e => { console.error('守卫崩溃:', e); process.exit(1) })
