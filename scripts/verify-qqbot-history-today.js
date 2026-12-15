#!/usr/bin/env node
// 回归守卫：「历史上的今天」必须走**结构化数据源**，AI 只能当备源。
//
// ── 事故（2026-10-19 主人截图）──
//   线上回 `⚠️ 暂未配置 AI 接口，无法生成历史内容（请在 bot_config 配置 ai_config）`。
//   原实现只有一条路：aiReply()。于是只要 ai_config 没配 / key 失效 / botAppId 对不上，
//   整个功能就是死的；而且让模型凭记忆列史实，年份与人物错得没边（生成式编年史不可信）。
//   ⇒ 改成：主源 = 60s 聚合接口（与知乎热榜同域同源，项目已在用），AI 降为备源。
//
// ── 锁什么 ──
//   ① 主源 URL 必须是 https://60s.viki.moe/v2/today_in_history
//   ② _historyToday 里必须「先调聚合源、后调 aiReply」（顺序反了就还是 AI 优先）
//   ③ 失败文案不得再提「配置 AI」——主源根本不需要 AI，这么写会误导用户去翻配置
//   ④ 自证：aiReply 仍在备源位置被调用（防止顺手把备源删了、主源一挂就彻底不可用）
//   ⑤ vm 真跑解析：年份前缀、条数截断、空数据/异常都返回 null 而不是崩
//
// 写法约定（项目铁律）：断言按函数体取、不用字符窗口；每条否定断言配自证项；
// 含 `//` 的正则字面量会让逐字符剥注释器吞代码，故**不做全文件 stripComments**。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')

const EXPECTED_URL = 'https://60s.viki.moe/v2/today_in_history'
const EXPECTED_MAX = 10

let failed = 0
let passed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (detail ? '\n       → ' + detail : '')) }
}

// ── 按函数名取函数体（花括号配对；跳过字符串/模板）──
function bodyOf(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length
  let depth = 1
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') depth--
    i++
  }
  while (i < src.length && src[i] !== '{') i++
  const start = i
  depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}

// 取整个函数声明源码（含函数名与参数表），供 vm 真跑
function declOf(src, name) {
  const body = bodyOf(src, name)
  if (!body) return ''
  const idx = src.indexOf(body)
  if (idx < 0) return ''
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  return src.slice(m.index, idx + body.length)
}

const code = fs.readFileSync(WEBHOOK, 'utf8')

console.log('═'.repeat(70))
console.log('守卫：历史上的今天（主源=结构化聚合 API / AI 仅备源）')
console.log('═'.repeat(70))

// ═══ 1. 主源常量 ═══
console.log('\n── 1. 主源常量 ──')
const urlMatch = code.match(/const\s+HISTORY_TODAY_URL\s*=\s*'([^']+)'/)
ok('（自证）能提取到 HISTORY_TODAY_URL', !!urlMatch, '未取到 → 后面链路全断')
ok('主源是本项目已在用的 60s 聚合接口', !!urlMatch && urlMatch[1] === EXPECTED_URL,
  '实际: ' + (urlMatch ? urlMatch[1] : '(缺失)'))

const maxMatch = code.match(/const\s+HISTORY_TODAY_MAX\s*=\s*(\d+)/)
ok('条数上限常量存在', !!maxMatch, '未取到 → 可能一次刷出十几条挤爆消息')
ok('条数上限 = ' + EXPECTED_MAX, !!maxMatch && Number(maxMatch[1]) === EXPECTED_MAX,
  '实际: ' + (maxMatch ? maxMatch[1] : '(缺失)'))

// ═══ 2. 聚合源解析函数 ═══
console.log('\n── 2. 聚合源解析函数 __historyTodayFromApi ──')
const apiDecl = declOf(code, '_historyTodayFromApi')
ok('（自证）能取到 _historyTodayFromApi 声明', !!apiDecl, '函数不存在 → 主源没落地')
ok('走 _getJson 拉取（带超时参数）',
  /_getJson\s*\(\s*HISTORY_TODAY_URL/.test(apiDecl) && /,\s*10000\s*\)/.test(apiDecl),
  '没走 _getJson / 没给超时 → 外部接口一慢就拖死 webhook')
ok('读取 data.items（与线上真实结构一致）', /data\s*\.\s*items|d\s*\.\s*items/.test(apiDecl))
ok('年份前缀格式为「年份 年 · 标题」', /year\s*\+\s*'\s*年\s*·\s*'/.test(apiDecl),
  '年份丢了 → 用户看不到是哪一年')
ok('按 HISTORY_TODAY_MAX 截断', /HISTORY_TODAY_MAX/.test(apiDecl))
ok('空数据返回 null 而不是空串', /return\s+null/.test(apiDecl),
  '返回空串 → 上层会发出只有标题的裸消息')
ok('抓取失败被 catch 兜住（不向上抛）',
  /catch\s*\(e\)[\s\S]{0,120}_log\(/.test(apiDecl),
  'throw 出函数 → 用户收到「服务异常」')

// ═══ 3. 主/备顺序 ═══
console.log('\n── 3. 主源优先、AI 备源 ──')
const histBody = bodyOf(code, '_historyToday')
ok('（自证）能取到 _historyToday 函数体', !!histBody)
ok('函数体里调用了聚合源解析', /_historyTodayFromApi\s*\(\s*\)/.test(histBody),
  '没调主源 → 又退回「只走 AI」')
ok('聚合源在 AI 之前被调用',
  histBody.indexOf('_historyTodayFromApi') >= 0 &&
  histBody.indexOf('_historyTodayFromApi') < histBody.indexOf('aiReply'),
  '顺序反了 → AI 优先，等于没改')
ok('（自证）AI 仍作为备源被调用（没被顺手删掉）',
  /await\s+aiReply\s*\(/.test(histBody),
  '备源被删 → 主源一挂就彻底不可用')

// ═══ 4. 失败文案不得误导 ═══
console.log('\n── 4. 双源都失败时的文案 ──')
// ⚠️ 只在「非行注释」的范围里判否：本文件顶部的事故注释会**引用**那句旧文案，整份源码扫必然误红。
//    这里按行过滤即可（不逐字符剥注释——那样会吞掉含 `//` 的正则字面量，铁律⑦）。
const codeNoLineComment = code.split('\n').filter(function (l) { return !/^\s*\/\//.test(l) }).join('\n')
ok('（自证）剔行注释后仍有足量代码（防剔错导致恒绿）',
  codeNoLineComment.split('\n').length > code.split('\n').length * 0.6,
  '剔完只剩 ' + codeNoLineComment.split('\n').length + ' / ' + code.split('\n').length + ' 行 → 过滤规则写坏了')
ok('可执行代码里不再出现「暂未配置 AI 接口」',
  codeNoLineComment.indexOf('暂未配置 AI 接口') < 0,
  '还在怪用户没配 AI → 主源本来就不需要 AI，这是甩锅')
ok('文案不再要求「在 bot_config 配置 ai_config」',
  !/_historyToday[\s\S]{0,600}bot_config/.test(codeNoLineComment),
  '_historyToday 里还在指引去配 bot_config')
ok('（自证）确实存在一句「取不到历史数据」的兜底文案',
  histBody.indexOf('取不到历史数据') >= 0,
  '兜底文案被删 → 用户会收到 undefined')

// ═══ 5. vm 真跑 ═══
console.log('\n── 5. 行为测试（vm 真跑解析逻辑）──')
function buildFn(fakeGetJson) {
  const lines = []
  lines.push('const HISTORY_TODAY_URL = ' + JSON.stringify(EXPECTED_URL))
  lines.push('const HISTORY_TODAY_MAX = ' + EXPECTED_MAX)
  lines.push('function _log(){}')
  lines.push('function _errText(e){ return String((e && e.message) || e) }')
  lines.push('const __getJson = __fake;')
  lines.push(apiDecl.replace(/_getJson\s*\(/g, '__getJson('))
  lines.push('__out.fn = _historyTodayFromApi;')
  const box = { __out: {}, __fake: fakeGetJson, console: { log: function () {} } }
  vm.runInNewContext(lines.join('\n'), box)
  return box.__out.fn
}

function mkItems(n) {
  const arr = []
  for (let i = 0; i < n; i++) arr.push({ year: String(1700 + i), title: '事件' + (i + 1) })
  return arr
}

;(async function () {
  // 5.1 正常：13 条 → 截断到 10，首条带年份前缀
  const f1 = buildFn(async function () { return { data: { date: '10-19', items: mkItems(13) } } })
  const r1 = await f1()
  ok('正常数据：返回对象而非 null', !!r1, '实际: ' + JSON.stringify(r1))
  ok('正常数据：截断到 ' + EXPECTED_MAX + ' 条',
    !!r1 && r1.lines.length === EXPECTED_MAX, '实际: ' + (r1 ? r1.lines.length : 'null'))
  ok('正常数据：首行带「年份 年 · 」前缀',
    !!r1 && /^1700 年 · 事件1$/.test(r1.lines[0]), '实际: ' + (r1 ? r1.lines[0] : 'null'))
  ok('正常数据：date 被透出', !!r1 && r1.date === '10-19', '实际: ' + (r1 ? r1.date : 'null'))

  // 5.2 空 items → null
  const f2 = buildFn(async function () { return { data: { items: [] } } })
  const r2 = await f2()
  ok('空 items：返回 null（不发裸标题）', r2 === null, '实际: ' + JSON.stringify(r2))

  // 5.3 data 缺失 → null，不崩
  const f3 = buildFn(async function () { return {} })
  const r3 = await f3()
  ok('data 缺失：返回 null 且不抛错', r3 === null, '实际: ' + JSON.stringify(r3))

  // 5.4 接口抛错 → null，不崩
  const f4 = buildFn(async function () { throw new Error('boom') })
  const r4 = await f4()
  ok('接口抛错：返回 null 且不抛错', r4 === null, '实际: ' + JSON.stringify(r4))

  // 5.5 无 year 的条目：不产生「 年 · 」这种残缺前缀
  const f5 = buildFn(async function () { return { data: { items: [{ title: '无年份事件' }] } } })
  const r5 = await f5()
  ok('缺 year：不输出残缺的「 年 · 」前缀',
    !!r5 && r5.lines[0] === '无年份事件', '实际: ' + (r5 ? r5.lines[0] : 'null'))

  console.log('\n' + '─'.repeat(70))
  if (failed === 0) {
    console.log('✅ 全部通过（通过 ' + passed + ' / 共 ' + (passed + failed) + '）')
    process.exit(0)
  } else {
    console.log('❌ 失败 ' + failed + ' 项（通过 ' + passed + ' / 共 ' + (passed + failed) + '）')
    process.exit(1)
  }
})()
