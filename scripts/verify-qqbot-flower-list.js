#!/usr/bin/env node
/**
 * 回归守卫：`/花卉` 必须是**按钮分页**，不能把全部花名堆在正文里。
 *
 * ── 背景 ──
 * 2026-10-19 主人反馈：`/花卉` 的回复是「收录了 73 种常见植物的养护知识：• 矢车菊 • 月季花 …」
 * 一长串文字，在 QQ 里翻不动。要求改成按钮排列，点哪个就回哪个花的百科，
 * 样式参照 `/花卉分类 草本` 的分页卡片（每行 3 个按钮 + 底部导航行）。
 *
 * ── 实现要点（也是本守卫锁的点）──
 * ① `_pcFlower` 无参 / 纯数字 → 一律进 `_pcFlowerList(page)`；纯数字必须先判，
 *    否则 `/花卉 2` 会被当成查一朵叫「2」的花，回「没找到」。
 * ② 每页 9 朵（3×3），与 `/花卉分类` 同口径。
 * ③ 导航行**最多 3 个按钮**：QQ 内联键盘每行上限 3 个，4 个会被平台拒或截断。
 * ④ 正文只留标题 + 总量 + 页码 + 一句引导，不再拼花名列表。
 *
 * 写法约定（项目铁律）：断言按函数体取；否定断言配自证；分页数学用 vm 真跑验证。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')

let failed = 0
let passed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (detail ? '\n       → ' + detail : '')) }
}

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

console.log('守卫：/花卉 按钮分页（点按钮看单花百科）\n')

// ═══ 1. 入口分流 ═══
console.log('── 1. _pcFlower 入口分流 ──')
const flowerBody = bodyOf(raw, '_pcFlower')
ok('（自证）取到 _pcFlower 函数体', flowerBody.length > 300,
  flowerBody ? '只取到 ' + flowerBody.length + ' 字符' : '未取到')
ok('无参/纯数字都走 _pcFlowerList',
  /if\s*\(\s*!a\s*\|\|\s*\/\^\\d\+\$\/\.test\(a\)\s*\)\s*return\s+_pcFlowerList\(/.test(flowerBody),
  '分流判断缺失或写错 → `/花卉 2` 会去查一朵叫「2」的花')
ok('纯数字判断在取 plantName 之前（否则「2」已被当花名）',
  flowerBody.indexOf('/^\\d+$/.test(a)') < flowerBody.indexOf('plantName'),
  '顺序反了 → 页码当成花名')
// 自证：按名查询的路径仍在（不能为了分页把单花查询弄丢）
ok('（自证）按名查询路径仍在（cloud 查询 / 离线兜底）',
  flowerBody.indexOf('_flowerCloud(') >= 0 && flowerBody.indexOf('_renderFlowerCard(') >= 0,
  '单花百科被删 → 点按钮进去也没有内容')

// ═══ 2. 正文不再堆花名 ═══
console.log('\n── 2. 正文不再拼接花名列表 ──')
ok('正文里没有「• 」+ 花名的 map 拼接',
  !/names\.map\(n\s*=>\s*`• \$\{n\}`\)/.test(raw),
  '还在把全部花名拼进正文')
// 自证：确实存在「收录了」之外的列表文案（防误删到别的功能）
ok('（自证）文件名里仍有其他 names.map 用法或分页文案',
  raw.indexOf('_pcFlowerList') >= 0,
  '_pcFlowerList 都没了 → 上面的否定断言无意义')

// ═══ 3. 分页实现结构 ═══
console.log('\n── 3. _pcFlowerList 结构 ──')
const listDecl = declOf(raw, '_pcFlowerList')
const listBody = bodyOf(raw, '_pcFlowerList')
ok('（自证）取到 _pcFlowerList', listDecl.length > 400,
  listDecl ? '只取到 ' + listDecl.length + ' 字符' : '未取到 → 分页功能整个不在')
ok('每页 9 朵（与 /花卉分类 同口径）', /const\s+PER\s*=\s*9\b/.test(listBody),
  'PER 不是 9')
ok('每行 3 个按钮（i += 3）', /i\s*\+=\s*3/.test(listBody), '每行不是 3 个')
ok('按钮 data 是 `/花卉 <花名>`（点下去回百科）',
  /_kbBtn\([^)]*'\/花卉 '\s*\+/.test(listBody),
  '按钮 data 不是单花查询指令 → 点了没反应或回列表')
ok('页码做了越界夹紧（Math.min/Math.max）',
  /Math\.min\(Math\.max\(/.test(listBody),
  '没夹紧 → 传 999 页会空白')
ok('导航行有「返回分类」', /\/花卉分类/.test(listBody))
ok('导航行有上页/下页', /上页/.test(listBody) && /下页/.test(listBody))

// 导航行上限 3 个：源码里必须只有 1 次 push 主菜单、且从未 4 个一组
const navPushes = (listBody.match(/nav\.push\(/g) || []).length
ok('导航行最多 push 3 次（QQ 每行上限 3 个按钮）', navPushes <= 3,
  'push 了 ' + navPushes + ' 次 → 可能一行 4 个按钮，平台会拒或截断')
ok('（自证）导航行至少有 1 个固定项', navPushes >= 1, 'nav.push 一次都没有')

// ═══ 4. 行为级：vm 真跑分页数学 ═══
console.log('\n── 4. 分页数学（vm 真跑，73 种花）──')
if (listDecl) {
  const NAMES = Array.from({ length: 73 }, (_, i) => '花' + (i + 1))
  const sandbox = {
    _flowerListCloud: async () => NAMES.map(n => ({ name: n })),
    _allPlantNames: () => NAMES.slice(),
    _kbBtn: (label, data) => ({ label: String(label), data: String(data) }),
    console: { log() {}, warn() {}, error() {} }
  }
  sandbox.global = sandbox
  try {
    vm.runInNewContext(listDecl + '\n__fn = _pcFlowerList;', sandbox)
  } catch (e) {
    ok('（自证）_pcFlowerList 能在沙箱里加载', false, e.message)
  }

  const run = async (p) => {
    const r = await sandbox.__fn(p, {})
    const rows = r.keyboard.content.rows
    const navRow = rows[rows.length - 1]
    return {
      content: r.content,
      rows: rows.length,
      flowerRows: rows.length - 1,
      firstRow: rows[0].buttons.length,
      navCount: navRow.buttons.length,
      navLabels: navRow.buttons.map(b => b.label),
      btnCount: rows.slice(0, -1).reduce((s, r2) => s + r2.buttons.length, 0),
      labels: rows[0].buttons.map(b => b.label),
      datas: rows[0].buttons.map(b => b.data),
      // 全部花按钮（排除最后一行导航）——统计「翻完所有页是否覆盖全部花」必须用它，
      // 只用 rows[0] 会漏掉每页第 2/3 行（曾因此假红：73 种只数到 25 个）
      allDatas: rows.slice(0, -1).reduce((acc, r2) => acc.concat(r2.buttons.map(b => b.data)), [])
    }
  }

  ;(async () => {
    const p1 = await run(1)
    ok('第 1 页：9 个花按钮 + 1 行导航', p1.btnCount === 9 && p1.flowerRows === 3,
      '实际 ' + p1.btnCount + ' 个按钮 / ' + p1.flowerRows + ' 行')
    ok('第 1 页：正文写明总页数（73 种 → 9 页）',
      p1.content.indexOf('73') >= 0 && p1.content.indexOf('9') >= 0,
      '正文缺总量或页数：' + JSON.stringify(p1.content.slice(0, 80)))
    ok('第 1 页：导航 3 个按钮且含「下页」', p1.navCount === 3 && p1.navLabels.some(l => l.indexOf('下页') >= 0),
      '导航：' + JSON.stringify(p1.navLabels))
    ok('按钮 data 形如「/花卉 花1」', p1.datas[0] === '/花卉 花1', '实际：' + p1.datas[0])
    ok('按钮 label 带花名', p1.labels[0].indexOf('花1') >= 0, '实际：' + p1.labels[0])

    const p9 = await run(9)
    ok('第 9 页（最后一页）：73-72=1 个花按钮',
      p9.btnCount === 1, '实际 ' + p9.btnCount + ' 个')
    ok('第 9 页：导航含「上页」不含「下页」',
      p9.navLabels.some(l => l.indexOf('上页') >= 0) && !p9.navLabels.some(l => l.indexOf('下页') >= 0),
      '导航：' + JSON.stringify(p9.navLabels))
    ok('第 9 页：导航仍是 3 个（补了主菜单）', p9.navCount === 3,
      '实际 ' + p9.navCount + ' 个')

    const pMid = await run(5)
    ok('中间页（第 5 页）：上页 + 下页都有',
      pMid.navLabels.some(l => l.indexOf('上页') >= 0) && pMid.navLabels.some(l => l.indexOf('下页') >= 0),
      '导航：' + JSON.stringify(pMid.navLabels))

    const pBig = await run(999)
    ok('页码 999 被夹到最后一页（不出空白页）',
      pBig.btnCount === 1, '实际 ' + pBig.btnCount + ' 个按钮')
    const pZero = await run(0)
    ok('页码 0 被夹到第 1 页', pZero.btnCount === 9, '实际 ' + pZero.btnCount + ' 个按钮')

    const pStr = await run('3')
    ok('页码传字符串 "3" 也能正确解析', pStr.btnCount === 9, '实际 ' + pStr.btnCount + ' 个按钮')

    // 所有页的花按钮总数必须覆盖全部 73 种（不漏不重）
    // 同时逐页校验导航行 ≤3：中间页是唯一会同时有「上页+下页」的形态，
    // 只查第 1 页/最后一页会漏掉「中间页 4 个按钮」这种回归（变异实测踩过）
    let seen = []
    let navOverflow = []
    for (let p = 1; p <= 9; p++) {
      const r = await run(p)
      seen = seen.concat(r.allDatas)
      if (r.navCount > 3) navOverflow.push('第' + p + '页=' + r.navCount)
    }
    ok('9 页翻完 = 73 种花，不漏不重',
      seen.length === 73 && new Set(seen).size === 73,
      '实际 ' + seen.length + ' 个，去重后 ' + new Set(seen).size)
    ok('全部 9 页的导航行都 ≤3 个按钮（含中间页）',
      navOverflow.length === 0,
      '超限：' + navOverflow.join(', ') + ' → QQ 会拒或截断')

    console.log('\n' + '─'.repeat(70))
    if (failed) {
      console.log('❌ 失败 ' + failed + ' 项 / 共 ' + (passed + failed) + ' 项')
      process.exit(1)
    }
    console.log('✅ 全部通过（通过 ' + passed + ' / 共 ' + passed + '）')
  })()
} else {
  console.log('\n' + '─'.repeat(70))
  console.log('❌ 失败 ' + failed + ' 项 / 共 ' + (passed + failed) + ' 项')
  process.exit(1)
}
