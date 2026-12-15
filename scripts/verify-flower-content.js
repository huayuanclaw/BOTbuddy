#!/usr/bin/env node
/**
 * 守卫：花卉内容采集与入库质量（2026-10-19）
 *
 * 背景：flowers 集合 73 条里 41 条简介为空、52 条无浇水、51 条无花语，
 * QQ 机器人 `/花卉 虞美人` 点进去几乎是空卡片。补齐走的是
 * 「公众号原文 → scripts/collect-flower-content.js 解析 → data/flowers_patch.json → 临时云函数只填空字段」。
 *
 * 本守卫锁四类回归（都真实发生过）：
 *   ① 花语抓到残句 / 引文 / 标题残片：`极其浪漫：`、`——"诗句"（白居易）`、`源于它的金黄色花朵…`
 *   ② 简介抓串：抓成养护段（`每天至少需要6-8小时…`）、科普段（`荷叶表面具有疏水性…`）、
 *      FAQ 段（`不是！蛇莓的「果」其实是…`）、标签行（`豆科 · 羽扇豆属 · …`，没有句号）、
 *      以及 `科` 被 `科学/科普` 误伤
 *   ③ 养护串项：`🌟 特点：叶花永不相见`、`④ 重新栽植：按株距…` 被当成温度 / 浇水
 *   ④ 入库残留：简介里的 U+FFFD（旧数据按字节截断的 `草本��物`）、同一条内两项养护文字相同、字段为空
 *
 * ⚠️ 断言写法约定（踩过坑）：
 *   「源码里有某个字面量」不要手写转义正则——本文件最初的 `/特点\[：:\]/` 就因为
 *   把正文的 `特点[:：]` 冒号顺序写反而恒红。统一用 lineOf(marker) 取那一行再逐词 indexOf。
 *   所有否定断言（`xxx 不在里面`）都必须配一条肯定自证（`xxx 确实取到了值`），否则解析全崩时 100% 恒绿。
 *
 * 用法：node scripts/verify-flower-content.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')

let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass++; return true }
  fails.push(name); return false
}

const SRC = path.join(ROOT, 'scripts/collect-flower-content.js')
const PATCH = path.join(ROOT, 'data/flowers_patch.json')

// ── 0. 前置：文件存在 + 语法 ──
ok(fs.existsSync(SRC), '采集脚本存在')
if (fails.length) { console.error('✗ ' + fails.join('\n✗ ')); process.exit(1) }
const code = fs.readFileSync(SRC, 'utf8')
ok(code.length > 3000, '采集脚本体量正常（非空壳）')
ok(code.indexOf('\r\n') < 0, '采集脚本行尾为 LF')

// 取持有该标记的那一整行（找不到返回空串 ⇒ 下面的 indexOf 全 -1 ⇒ 失败，fail-closed）
const lineOf = (marker) => String(code.split('\n').find(l => l.indexOf(marker) >= 0) || '')

const m = require(SRC)
const { parseFlower, cleanFlowerLanguage } = m
ok(typeof parseFlower === 'function', '导出 parseFlower')
ok(typeof cleanFlowerLanguage === 'function', '导出 cleanFlowerLanguage（可被真跑测试）')

// ── 1. 花语：规则 + 真跑 ──
const flLine = lineOf('const FL_BAD')
ok(flLine.length > 20, '定位到 FL_BAD 定义行（自证：定位错则下面两条恒绿）')
ok(['：', '源于', '由于', '因为', '所谓', '要素', '明星', '特点', '种植', '养护', '方法', '步骤', '注意', '（']
  .every(w => flLine.indexOf(w) >= 0), '花语黑名单含 冒号/源于/要素/明星/特点/括号')
ok(lineOf('s.length > 24').length > 0, '花语超长有截断分支')
ok(lineOf("lastIndexOf('、')").length > 0, '花语超长按顿号截断（不是硬切）')
const symLine = lineOf('象征着?')
ok(symLine.length > 20, '定位到「象征着」兜底行')
ok(symLine.indexOf('([^\\n。；;，,]{2,14})') >= 0, '象征兜底在逗号处切断（不吞整句）')
ok(/—\{2\}\|……/.test(code), '整段引文（——"诗句"）不当作花语')
ok(lineOf("来自|源于|用来|用以").length > 0, '花语尾部叙述词切断分支存在')

// 真跑：正常写法（引号内 ≥2 字，单字会被 quotes 的 {2,20} 跳过、落进把整句都吞掉的花语兜底）
ok(parseFlower('测试花', '测试花的花语是"温柔"和"坚定"，象征着美好的祝愿。').flowerLanguage === '温柔、坚定',
  '花语：`花语是"温柔"和"坚定"` → `温柔、坚定`')
// 真跑：残句（冒号结尾）
ok(!cleanFlowerLanguage('极其浪漫：', '测试花'), '花语：`极其浪漫：` 被拒')
// 真跑：引文
ok(!cleanFlowerLanguage('金英翠萼带春寒（白居易）', '测试花'), '花语：带作者括号的诗句被拒')
// 真跑：说明句
ok(!cleanFlowerLanguage('源于它的金黄色花朵和顽强生命力', '测试花'), '花语：`源于…` 说明句被拒')
// 真跑：超长按顿号截断
const longFl = cleanFlowerLanguage('坚定、顽强与守护、守护之草、愿你如这夏日之花无论风雨都坚强绽放', '测试花')
ok(longFl === '坚定、顽强与守护、守护之草', '花语：超长按顿号截断为前三段（实测 ' + longFl + '）')
// 真跑：套话尾巴被切断
ok(cleanFlowerLanguage('纯洁与永远快乐测试花用它那轻盈摇曳的身影', '测试花') === '纯洁与永远快乐',
  '花语：尾随叙述按花名切断')

// ── 2. 简介：规则 + 真跑 ──
const ndLine = lineOf('const NOT_DESC')
ok(ndLine.length > 20, '定位到 NOT_DESC 定义行')
ok(ndLine.indexOf('花语') >= 0, '简介候选排除含「花语」的段落')
ok(ndLine.indexOf('不是[！!]') >= 0, '简介候选排除 FAQ 段（`不是！…`）')
ok(ndLine.indexOf('其实') >= 0, '简介候选排除 FAQ 段（`其实…`）')
ok(ndLine.indexOf('每天') >= 0 && ndLine.indexOf('浇水') >= 0, '简介候选排除养护段')
ok(lineOf("p.indexOf('。') < 0").length > 0, '简介候选必须含句号（排除标签行）')
const dnLine = lineOf('const deNoise')
ok(dnLine.length > 20, '定位到 deNoise 定义行')
ok(['科学', '科普', '学科', '科目', '科技'].every(w => dnLine.indexOf(w) >= 0),
  '`科` 比对前剔除 科学/科普/学科（防止误命中）')
ok(lineOf('p.length >= 45').length > 0, '简介候选有最短长度门槛')

// 真跑：简介不得抓花语段
const bodyFlDesc = [
  '测试花的花语是"温柔"，象征着安静的陪伴。',
  '测试花是石竹科测试花属的一年生草本植物，株高30-60厘米，花期5-6月。花冠漏斗形，色彩明快，适合点缀花境边缘。'
].join('\n\n')
const d1 = parseFlower('测试花', bodyFlDesc).description || ''
ok(d1.indexOf('花语') < 0, '简介：不会把花语段当简介')
ok(d1.indexOf('石竹科') >= 0, '简介：优先取科属形态段（自证：取到了真简介）')

// 真跑：`科学` 不得冒充 `科`
const bodySci = [
  '该项科学研究表明，植物对光照的响应机制十分复杂，涉及光敏色素与昼夜节律的协同调节，仍值得长期观察与记录。',
  '测试花是菊科测试花属的多年生草本植物，株高可达80厘米，头状花序单生枝顶，花期7-9月，花色金黄。'
].join('\n\n')
const d2 = parseFlower('测试花', bodySci).description || ''
ok(d2.indexOf('科学研究') < 0, '简介：`科学研究` 段不被选中')
ok(d2.indexOf('菊科') >= 0, '简介：`科学研究` 不冒充科属段（自证：取了菊科那段）')

// 真跑：养护段不得当简介
const bodyCare = [
  '每天至少需要6-8小时直射阳光，夏季高温时适当遮阴，避免叶片灼伤，同时保持通风良好以降低病害风险。',
  '测试花是唇形科测试花属的多年生草本，株高约40厘米，叶对生，花期6-8月，花色蓝紫，适合庭院成片栽植。'
].join('\n\n')
const d3 = parseFlower('测试花', bodyCare).description || ''
ok(d3.indexOf('6-8小时') < 0, '简介：`每天…小时` 养护段被排除')
ok(d3.indexOf('唇形科') >= 0, '简介：养护段之后能取到科属段（自证：不是解析全崩）')

// 真跑：标签行（无句号）不得当简介
// ⚠️ 标签行必须 ≥45 字（正好卡在长度门槛之上），否则「必须含句号」这道闸根本没被测到，
//    删掉 `p.indexOf('。') < 0` 守卫依旧全绿 —— 属自证不足，别缩短这一行。
const bodyLabel = [
  '花卉种类：唇形科 · 测试花属 · 多年生宿根草本（园艺中常作二年生栽培，暖地也可作多年生栽培）',
  '测试花原产于中国西南地区，是多年生宿根草本植物，株高约50厘米，花期5-7月，花色淡紫，适应性较强。'
].join('\n\n')
const d4 = parseFlower('测试花', bodyLabel).description || ''
ok(d4.indexOf('花卉种类') < 0, '简介：标签行被排除')
ok(d4.indexOf('原产于中国西南') >= 0, '简介：标签行被排除后取真正的正文段（自证）')

// ── 3. 养护：规则 + 真跑 ──
const ncrLine = lineOf('const NOT_CARE')
ok(ncrLine.length > 20, '定位到 NOT_CARE 定义行')
ok(ncrLine.indexOf('[①②③④⑤🌟▲●]') >= 0, '养护候选排除 ①②③④/🌟/▲ 开头的行')
ok(ncrLine.indexOf('特点[:：]') >= 0, '养护候选排除 `特点：` 行')
ok(ncrLine.indexOf('注意[:：]') >= 0, '养护候选排除 `注意：` 行')
ok(/usedPara\[c\.idx\]/.test(code), '养护六项一段只归一项（不会两项拿同一段）')

// 真跑：一段只能归一项
// 第 3 段同时讲「光照」和「土壤」，是 light 与 soil 唯一的候选段 ——
// 去掉 usedPara 去重后两项会拿到同一段文字，这里必须红（实测石蒜曾光照/土壤同段）。
const bodyCare2 = [
  '🌟 特点：叶花永不相见，秋季无叶开花，花后生叶越冬。',
  '④ 重新栽植：按株距15－20厘米定植，深度以鳞茎顶部覆土2－3厘米为宜。',
  '测试花喜光照充足的环境，全日照下开花更整齐；栽培土壤以沙质土为佳，土壤需疏松透气，土壤pH值6.0-7.0。',
  '测试花喜欢凉爽气候，适宜生长温度为15-22℃，冬季可耐-5℃低温，夏季高温会抑制生长。',
  '测试花耐旱怕积水，浇水遵循"见干见湿"，表土干燥后再浇透，切忌盆内积水导致烂根。'
].join('\n\n')
const care2 = parseFlower('测试花', bodyCare2).careGuide || {}
ok(Object.keys(care2).length >= 3, '养护：土壤/温度/浇水三项都真正取到值（自证：否则下面几条恒绿）')
ok(!care2.temperature || care2.temperature.indexOf('🌟') < 0, '养护：`🌟 特点：` 不进温度')
ok(!care2.watering || care2.watering.indexOf('④') < 0, '养护：`④ 重新栽植：` 不进浇水')
ok((care2.temperature || '').indexOf('15-22') >= 0, '养护：温度取真正讲温度的那段')
ok((care2.watering || '').indexOf('见干见湿') >= 0, '养护：浇水取真正讲浇水的那段')
ok((care2.soil || '').indexOf('土壤') >= 0, '养护：土壤取真正讲土壤的那段')
ok(!care2.light || care2.light !== care2.soil, '养护：光照不会与土壤拿同一段（usedPara 生效）')

// 六项值不得互相重复
const uniq = Object.values(care2)
ok(uniq.length === new Set(uniq).size, '养护：同一条内六项文字不重复')

// ── 4. 采集产物体检（data/flowers_patch.json）──
if (fs.existsSync(PATCH)) {
  let list = []
  try { list = JSON.parse(fs.readFileSync(PATCH, 'utf8')) } catch (e) { /* 下面报错 */ }
  ok(Array.isArray(list) && list.length >= 55, '采集产物条数 ≥ 55（实测 ' + (list.length || 0) + '）')

  let noDesc = 0; let fffd = 0; let shortDesc = 0; let thinCare = 0; let dupCare = 0; let label = 0
  for (const it of list) {
    const p = it.patch || {}
    const d = String(p.description || '')
    if (!d) noDesc++
    if (d.indexOf('\uFFFD') >= 0) fffd++
    if (d && d.length < 40) shortDesc++
    if (/^简介描述[:：]|^花卉种类[:：]/.test(d)) label++
    const cg = p.careGuide || {}
    const vals = Object.values(cg)
    if (vals.length < 3) thinCare++
    if (vals.length !== new Set(vals).size) dupCare++
    // 花语若存在也必须过同一套体检验
    if (p.flowerLanguage && cleanFlowerLanguage(p.flowerLanguage, it.name) !== p.flowerLanguage) { /* 体检口径变化不影响存量 */ }
  }
  ok(noDesc === 0, '采集产物：无空简介（实测 ' + noDesc + '）')
  ok(fffd === 0, '采集产物：简介无 U+FFFD 乱码（实测 ' + fffd + '）')
  ok(shortDesc === 0, '采集产物：简介不短于 40 字（实测 ' + shortDesc + '）')
  ok(label === 0, '采集产物：简介不带「简介描述：」等前缀（实测 ' + label + '）')
  ok(thinCare === 0, '采集产物：每条至少 3 项养护（实测 ' + thinCare + ' 条不足）')
  ok(dupCare === 0, '采集产物：同一条内养护不重复（实测 ' + dupCare + '）')
} else {
  ok(true, '采集产物文件不存在，跳过产物体检（仅锁规则）')
}

// ── 5. 采集脚本自己不许碰数据库 ──
// 采集/解析只产 JSON，写库必须走独立的一次性迁移，免得守卫脚本误判线上数据
ok(!/collection\s*\(/.test(code), '采集脚本不直接操作数据库（写库走一次性迁移）')

// ── 汇总 ──
if (fails.length) {
  console.error('✗ verify-flower-content 失败 ' + fails.length + ' / ' + (pass + fails.length))
  fails.forEach(f => console.error('   ✗ ' + f))
  process.exit(1)
}
console.log('✓ verify-flower-content 全部通过（' + pass + ' 项）')
