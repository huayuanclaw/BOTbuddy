#!/usr/bin/env node
/**
 * 回归守卫：QQ 机器人的对外品牌名必须统一为 **BOTbuddy**。
 *
 * ── 为什么需要这条 ──
 * 2026-10-19 主人反馈：「QQ 机器人是 BOTbuddy，所以花园小助手改为 BOTbuddy」。
 * 截图里的主菜单标题还是 `# 🌸 花园小助手 — 主菜单`，与实际品牌名不符。
 * 根因不是代码：代码侧兜底标题本来就已经是 BOTbuddy，
 * 真正生效的是数据库 `md_templates` 的 `slot=菜单` 模板，那里是旧名。
 * 也就是说 —— **改代码改不到用户眼前的东西**，这类文案会长期漂移：
 *   代码兜底（_builtInDefaults） / md_templates / command_overrides / custom_commands
 * 四个来源都能决定用户看到什么。
 *
 * 本守卫锁两件事：
 *   ① 代码侧：面向用户的字符串里不得再出现「花园小助手」（注释里引用历史环境可以）
 *   ② 行为侧：vm 真跑 `_builtInDefaults()`，兜底主菜单标题必须是 `# 🌸 BOTbuddy — 主菜单`
 *
 * ⚠️ 数据库三张表守卫读不到，改库后必须回读确认（见 .workbuddy/memory）。
 *
 * 写法约定（项目铁律）：
 *  - 不逐字符剥注释（`/^#小程序:\/\//i` 这类正则字面量会被误当行注释吞掉后续源码）
 *  - 只按行剔行注释（整行以双斜杠开头才算），并自证「剔完仍有足够多行」，
 *    否则否定断言可能因扫空而恒绿
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')

const BRAND = 'BOTbuddy'
const LEGACY = '花园小助手'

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

const raw = fs.readFileSync(WEBHOOK, 'utf8')

console.log('守卫：QQ 机器人对外品牌名统一为 ' + BRAND + '\n')
console.log('── 1. 文件已读到 ──')
ok('（自证）webhook/index.js 非空', raw.length > 100000, '实际 ' + raw.length + ' 字符')

// ═══ 2. 代码侧：面向用户字符串不得残留旧名 ═══
console.log('\n── 2. 代码侧不残留「' + LEGACY + '」──')
const lines = raw.split(/\r?\n/)
const codeLines = lines.filter(l => !/^\s*\/\//.test(l))
ok('（自证）剔除行注释后仍有足够多行', codeLines.length > 3000,
  '只剩 ' + codeLines.length + ' 行 → 可能把文件剥没了，否定断言会恒绿')

const hitLines = []
codeLines.forEach((l, i) => {
  if (l.indexOf(LEGACY) >= 0) hitLines.push((i + 1) + ': ' + l.trim().slice(0, 100))
})
ok('可执行代码里没有「' + LEGACY + '」', hitLines.length === 0,
  '仍有 ' + hitLines.length + ' 处：\n       ' + hitLines.slice(0, 5).join('\n       '))

// 自证：品牌名确实在代码里大量使用（不是文件里根本没有品牌名才「没有旧名」）
const brandCount = (raw.match(new RegExp(BRAND, 'g')) || []).length
ok('（自证）' + BRAND + ' 在代码中被使用 ≥ 20 次', brandCount >= 20,
  '只有 ' + brandCount + ' 次 → 「没有旧名」这条断言可能无意义')

// ═══ 3. 注释里允许保留旧名（历史说明），但要确认它确实在注释里而非字符串 ═══
console.log('\n── 3. 旧名只允许出现在注释里 ──')
const commentHits = lines.filter(l => /^\s*\/\//.test(l) && l.indexOf(LEGACY) >= 0)
ok('（自证）旧名在注释里的引用被正确放行', commentHits.length >= 1,
  '注释里也找不到 → 说明第 2 项的剔除逻辑可能过宽（把代码也当注释剔了）')

// ═══ 4. 行为级：vm 真跑 _builtInDefaults ═══
console.log('\n── 4. 兜底主菜单标题（vm 真跑）──')
const decl = declOf(raw, '_builtInDefaults')
ok('（自证）取到 _builtInDefaults 声明', !!decl && decl.length > 500,
  decl ? '只取到 ' + decl.length + ' 字符' : '未取到 → 后面的行为断言全部失效')

if (decl) {
  const sandbox = {
    HUA: { greetingPhrases: ['今天也要好好养花呀'] },
    _MAIN_MENU_L1: [
      { icon: '🌸', title: '花园助手', desc: '账号绑定 / 花园游戏 / 我的花园 / 花卉知识等 8 项' },
      { icon: '🏘️', title: '同城助手', desc: '本地生活：便民 / 二手 / 搭子 / 导航 / 外卖 / 快递' },
      { icon: '🧰', title: '群聊助手', desc: '群内玩法与群务管理 4 大分组' }
    ],
    _buildMainMenuKeyboard: function () { return { content: { rows: [] } } },
    _maybeNormalize: function (x) { return x },
    console: { log: function () {}, warn: function () {}, error: function () {} }
  }
  sandbox.global = sandbox
  let res = null
  let err = null
  try {
    vm.runInNewContext(decl + '\n__out = _builtInDefaults("小花");', Object.assign(sandbox, { __out: null }))
    err = sandbox.__err || null
    res = sandbox.__out
  } catch (e) {
    err = e
  }
  ok('（自证）_builtInDefaults 能在沙箱里执行', !err && !!res,
    err ? '抛错：' + (err.message || err) : '返回空')

  if (res && res['帮助']) {
    const md = String(res['帮助'].content || '')
    const firstLine = md.split('\n')[0]
    ok('兜底主菜单标题是「# 🌸 ' + BRAND + ' — 主菜单」',
      firstLine === '# 🌸 ' + BRAND + ' — 主菜单',
      '实际首行：' + JSON.stringify(firstLine))
    ok('兜底主菜单正文不含「' + LEGACY + '」',
      md.indexOf(LEGACY) < 0,
      '正文里仍有旧名')
    ok('兜底主菜单仍保留「花园助手」二级分类（分类名不属于品牌名）',
      md.indexOf('花园助手') >= 0,
      '二级分类被误删 → 一级菜单导航会断')
  } else {
    ok('兜底主菜单可取到「帮助」模板', false, 'res 或 res["帮助"] 为空')
  }
}

// ═══ 5. 小程序入口文案的品牌名 ═══
// 注意：入口有**两条并存路径**，两条都在被调用（守卫漏一条就会被变异测试戳穿）：
//   _miniProgramTip()       ← 发 `#小程序://…` / `小程序` / `打开小程序` 时走
//   _miniProgramCodeReply() ← 点发码指令时走
console.log('\n── 5. 小程序入口文案（两条路径都查）──')
const MP_ENTRY_FNS = ['_miniProgramCodeReply', '_miniProgramTip']
ok('（自证）入口函数清单非空且互不相同',
  MP_ENTRY_FNS.length === 2 && MP_ENTRY_FNS[0] !== MP_ENTRY_FNS[1])

for (const fnName of MP_ENTRY_FNS) {
  const mpBody = bodyOf(raw, fnName)
  ok('（自证）取到 ' + fnName + ' 函数体', mpBody.length > 300,
    mpBody ? '只取到 ' + mpBody.length + ' 字符' : '未取到')
  ok(fnName + ' 用 ' + BRAND + ' 作为程序名',
    mpBody.indexOf('**' + BRAND + ' 小程序**') >= 0,
    '找不到「**' + BRAND + ' 小程序**」→ 用户会看到一个没有名字的入口')
  ok(fnName + ' 不含「' + LEGACY + '」',
    mpBody.indexOf(LEGACY) < 0,
    '入口文案里还有旧名')
}

// 自证：这两条路径确实还被调用（否则上面的检查是在守一段死代码）
// ⚠️ 不能只看「合计出现次数」——两个函数加起来凑够 3 处会让其中一个变死代码也照样通过
//    （变异实测踩过：把 _miniProgramTip 的 2 个调用点全改掉，合计仍有 3 处 ⇒ 漏网）
for (const fnName of MP_ENTRY_FNS) {
  const occ = (raw.split(fnName + '(').length - 1)   // 含 `function fnName(` 的定义处
  ok('（自证）' + fnName + ' 仍有定义之外的调用点（出现 ≥ 2 次）', occ >= 2,
    '只出现 ' + occ + ' 次 → 该函数已成死代码，品牌名检查失去意义')
}

// ═══ 汇总 ═══
console.log('\n' + '─'.repeat(70))
if (failed) {
  console.log('❌ 失败 ' + failed + ' 项 / 共 ' + (passed + failed) + ' 项')
  process.exit(1)
}
console.log('✅ 全部通过（通过 ' + passed + ' / 共 ' + passed + '）')
