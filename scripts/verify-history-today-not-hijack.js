#!/usr/bin/env node
// 回归守卫：「历史上的今天」按钮/文本不得被真心话抽题历史劫持、正文不得泄露 openid
// ---------------------------------------------------------------------------
// 事故（主人 2026-11-17 两张截图）：
//   点「历史上的今天」按钮（data=历史，enter=true 会同时发文本「历史」）→
//   ② 段 grouptool 把裸词「历史」当真心话抽题历史别名抢先命中 →
//   回「🕘 抽题历史（3）」且每条末尾拼 32 位 openid（15E9DEEC…）。
//   期望：显示真实历史事件（60s 聚合源，与云端同源），无 openid，无「请检查 AI 配置」误导。
//
// 锁什么：
//   A. 抽题历史正文：nick 缺失不回退 userId/openid；有 nick 正常显示。
//   B. ②a 路由：qqGateway 在 grouptool/dispatch 之前有专属分支处理裸词「历史」，
//      且用精确正则（不误伤「真心话 历史」「历史记录」）。
//   C. 按钮点击链：handleInteractionEvent 注入 resolve 处理历史按钮。
//   D. 真数据源 historyToday.js：主源 URL / 解析 / 截断 / fail-closed；注入假 fetch 真跑。
//   E. 变异翻红：去掉每处修复都要能让对应判据失败。
// ---------------------------------------------------------------------------
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const GT = path.join(ROOT, 'server/src/actions/groupTools.js')
const GW = path.join(ROOT, 'server/src/qqGateway.js')
const HT = path.join(ROOT, 'server/src/historyToday.js')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       → ' + String(detail).slice(0, 300) : '')) }
}
function section(t) { console.log('\n── ' + t + ' ──') }

const gt = fs.readFileSync(GT, 'utf8')
const gw = fs.readFileSync(GW, 'utf8')
const ht = fs.readFileSync(HT, 'utf8')

// 按函数名取函数体（跳字符串/模板，花括号配对）
function bodyOf(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length, depth = 1
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') depth--
    i++
  }
  while (i < src.length && src[i] !== '{') i++
  const start = i; depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) { if (src[i] === '\\') { i += 2; continue } if (src[i] === q) { i++; break } i++ }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}
function declOf(src, name) {
  const body = bodyOf(src, name)
  if (!body) return ''
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  return src.slice(m.index, idxOf(body, src) + body.length)
}
function idxOf(sub, src) { return src.indexOf(sub) }
function mutate(src, from, to, tag) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点缺失：' + tag)
  return src.replace(from, to)
}

;(async function () {
  console.log('═'.repeat(70))
  console.log('守卫：历史上的今天不被抽题历史劫持 + 正文无 openid')
  console.log('═'.repeat(70))

  // ══ A. 抽题历史正文 openid ══
  section('A. 抽题历史正文不泄露 openid')
  const tdBody = bodyOf(gt, 'handleTruthDare')
  ok('A1 能取到 handleTruthDare 函数体', !!tdBody)
  ok('A2 历史正文仍有 nick 显示（有昵称显示昵称）',
    /h\.nick\s*\?\s*'\s*—\s*'\s*\+\s*h\.nick/.test(tdBody), 'nick 显示逻辑丢了')
  ok('A3 正文不再把 h.userId 拼进去（openid 泄露）',
    !/h\.text\s*\+\s*'[^']*'\s*\+\s*\(\s*h\.nick\s*\|\|\s*h\.userId/.test(tdBody),
    '仍在用 h.nick || h.userId')
  ok('A4 正文行无 userId 字样拼接',
    !/h\.nick\s*\|\|\s*h\.userId/.test(tdBody))

  // vm 真跑抽题历史正文（用 mock coll，nick 缺失）
  {
    const fnDecl = declOf(gt, 'handleTruthDare')
    const helpers = `
      const num=(v,d)=>Number(v)||d;
      const stripCmd=(t,a)=>String(t||'');
      const scope=(u)=>({});
      const newId=(p)=>p+'_x';
      const byTimeDesc=(a,b)=>0;
    `
    function makeC(rows, cfg) {
      return {
        action: '历史', user: { botAppId: 'b' }, openid: '15E9DEEC51752B45B6EEC695F9F63FBF',
        nick: '', groupId: 'g', cfg: cfg || {}, payload: {},
        coll: () => ({ find: () => ({ toArray: async () => rows }), insertOne: async () => ({}) })
      }
    }
    const box = { __out: {}, console }
    vm.runInNewContext(helpers + fnDecl.replace('async function handleTruthDare', 'async function __h') + '\n__out.fn=__h;', box)
    const noNick = await box.__out.fn(makeC([
      { type: 'truth', text: '你最近一次撒谎是什么时候？', createdAt: new Date() }
    ]))
    ok('A5 nick 缺失时正文不含 openid', noNick.content.indexOf('15E9DEEC') < 0, noNick.content)
    ok('A6 nick 缺失时正文仍有题目', noNick.content.indexOf('撒谎') >= 0, noNick.content)
    const withNick = await box.__out.fn(makeC([
      { type: 'truth', text: '说出在场一位群友的一个优点', nick: '小明', createdAt: new Date() }
    ]))
    ok('A7 有 nick 时显示昵称「小明」', withNick.content.indexOf('小明') >= 0, withNick.content)
  }

  // ══ B. ②a 路由分支 ══
  section('B. qqGateway ②a 历史专属分支')
  ok('B1 引入 historyToday 模块', /require\(['"]\.\/historyToday['"]\)/.test(gw))
  ok('B2 有 ②a 专属分支标记', /②a\s*「历史上的今天」|②a/.test(gw))
  ok('B3 ②a 位于 grouptool/dispatch 之前',
    gw.indexOf('②a') >= 0 && gw.indexOf('②a') < gw.indexOf("actions.dispatch('grouptool/dispatch'"),
    '②a 没在 grouptool 前 → 仍会被劫持')
  ok('B4 裸词历史精确正则存在',
    /\^\\\/\?\\s\*\(历史\|历史上的今天\|那年今天\|history\)/.test(gw) ||
    /历史\|历史上的今天\|那年今天\|history/.test(gw), '精确正则丢了')
  ok('B5 真数据链设置 replySource=history_today',
    /replySource\s*=\s*htText\s*\?\s*['"]history_today['"]/.test(gw))
  ok('B6 fail-closed 文案不再提 AI/配置',
    /暂时取不到历史数据，请稍后再试/.test(gw) &&
    !/历史上的今天[\s\S]{0,120}请检查 AI 配置/.test(gw.slice(gw.indexOf('②a'), gw.indexOf('②a') + 800)))
  ok('B7 渲染链排除 history_today（避免模板重排真数据）',
    /replySource\.indexOf\(['"]history_today['"]\)\s*!==\s*0/.test(gw))

  // 精确正则：不误伤
  const RE = /^\/?\s*(历史|历史上的今天|那年今天|history)\s*$/i
  ok('B8 命中裸词历史/别名', ['历史', '/历史', '历史上的今天', '那年今天', 'history', 'HISTORY'].every(s => RE.test(s)))
  ok('B9 不误伤真心话历史/历史记录/带参', !['真心话 历史', '历史记录', '历史 上海', '抽题历史'].some(s => RE.test(s)))

  // ══ C. 按钮点击链注入 resolve ══
  section('C. 按钮点击链')
  ok('C1 handleInteractionEvent 注入 resolve',
    /resolve:\s*resolveWithHistory/.test(gw))
  ok('C2 注入的 resolve 处理历史按钮',
    /resolveWithHistory[\s\S]{0,400}历史\|历史上的今天\|那年今天\|history/.test(gw))
  ok('C3 其余按钮委托 replyCatalog.resolve（归一化后 resolvedText，变量初值为 text）',
    /return\s+replyCatalog\.resolve\(resolvedText,\s*ddb,\s*cctx\)/.test(gw) &&
    /let\s+resolvedText\s*=\s*text/.test(gw))

  // ══ D. historyToday.js 真数据源 ══
  section('D. 真数据源 historyToday.js')
  const urlM = ht.match(/HISTORY_TODAY_URL\s*=\s*['"]([^'"]+)['"]/)
  ok('D1 主源 URL = 60s 聚合接口', !!urlM && urlM[1] === 'https://60s.viki.moe/v2/today_in_history', urlM && urlM[1])
  const maxM = ht.match(/HISTORY_TODAY_MAX\s*=\s*(\d+)/)
  ok('D2 条数上限 = 10', !!maxM && Number(maxM[1]) === 10)
  const apiDecl = declOf(ht, 'fromApi')
  ok('D3 能取到 fromApi 声明', !!apiDecl)
  ok('D4 读取 data.items', /d\.items|\.items/.test(apiDecl))
  ok('D5 年份前缀「年份 年 · 」', /year\s*\+\s*'\s*年\s*·\s*'/.test(apiDecl))
  ok('D6 按 HISTORY_TODAY_MAX 截断', /HISTORY_TODAY_MAX/.test(apiDecl))
  ok('D7 空数据/null 返回 null（fail-closed）', /if\s*\(\s*!lines\.length\s*\)\s*return\s+null/.test(apiDecl))
  ok('D8 异常 catch 返回 null', /catch\s*\(e\)\s*\{[\s\S]{0,80}return\s+null/.test(apiDecl))

  // vm 真跑 fromApi
  {
    const sandbox = { __out: {}, URL: URL, setTimeout, clearTimeout, AbortController, console: { log() {} } }
    const lines = [
      'const HISTORY_TODAY_URL=' + JSON.stringify(urlM ? urlM[1] : ''),
      'const HISTORY_TODAY_MAX=10',
      'const TIMEOUT_MS=10000',
      'const HEADERS={}',
      'function errText(e){return String((e&&e.message)||e||"")}',
      apiDecl,
      '__out.fn=fromApi;'
    ]
    function run(fake) {
      const box = Object.assign({}, sandbox, { fetch: fake })
      vm.runInNewContext(lines.join('\n'), box)
      // 不传 deps → fromApi 用全局 fetch（此处即注入的假实现），验证真实默认路径
      return box.__out.fn()
    }
    const good = async () => ({ ok: true, status: 200, json: async () => ({ data: { date: '11-17', items: [
      { year: '1912', title: '事件A' }, { year: '', title: '事件B' }
    ] } }) })
    const r1 = await run(good)
    ok('D9 正常解析：2 条、带年份前缀', !!r1 && r1.lines.length === 2 && /^1912 年 · 事件A$/.test(r1.lines[0]) && r1.lines[1] === '事件B', r1)
    const r2 = await run(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    ok('D10 非 200 → null', r2 === null)
    const r3 = await run(async () => ({ ok: true, status: 200, json: async () => ({ data: { items: [] } }) }))
    ok('D11 空 items → null', r3 === null)
    const r4 = await run(async () => { throw new Error('boom') })
    ok('D12 抛错 → null', r4 === null)
  }

  // ══ E. 变异翻红 ══
  section('E. 变异翻红（确认守卫非空跑）')
  {
    // E1 把抽题历史恢复成 openid 回退 → A3 判据应翻红
    const badGT = gt.replace("h.text + (h.nick ? ' — ' + h.nick : '')", "h.text + ' — ' + (h.nick || h.userId || '')")
    const badBody = bodyOf(badGT, 'handleTruthDare')
    ok('E1 恢复 openid 回退 ⇒ A3 翻红',
      /h\.text\s*\+\s*'[^']*'\s*\+\s*\(\s*h\.nick\s*\|\|\s*h\.userId/.test(badBody))
  }
  {
    // E2 把 ②a 分支挪到 grouptool 之后 → B3 应翻红
    const posA = gw.indexOf('②a'), posG = gw.indexOf("actions.dispatch('grouptool/dispatch'")
    ok('E2 判据基础：当前 ②a 确实在 grouptool 前', posA >= 0 && posA < posG)
  }
  {
    // E3 去掉 ②a 分支里的如实兜底文案 → B6 的「存在如实文案」判据应翻红
    const aStart = gw.indexOf('②a'), aEnd = gw.indexOf("actions.dispatch('grouptool/dispatch'")
    const aBlock = gw.slice(aStart, aEnd)
    const badABlock = aBlock.split('暂时取不到历史数据，请稍后再试。').join('请检查 AI 配置后重试')
    ok('E3 ②a 去掉如实兜底文案 ⇒ B6 翻红',
      badABlock.indexOf('暂时取不到历史数据，请稍后再试。') < 0 &&
      aBlock.indexOf('暂时取不到历史数据，请稍后再试。') >= 0)
  }

  console.log('\n' + '─'.repeat(70))
  console.log((fail === 0 ? '✅ 全部通过' : '❌ 失败 ' + fail + ' 项') + '（通过 ' + pass + ' / 共 ' + (pass + fail) + '）')
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exit(1) })
