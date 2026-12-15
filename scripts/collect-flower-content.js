#!/usr/bin/env node
/**
 * 花卉内容采集器（2026-10-19）
 *
 * 背景：flowers 集合 73 条里，41 条简介为空、52 条无浇水、51 条无花语，
 * 用户点 `/花卉 虞美人` 只看到「科属：草本植物」，等于空卡片。
 * 好消息：59 条记录带 `articleUrl`（本项目公众号「每日一花」系列原文），
 * 那批文章里花语/光照/温度/浇水/土壤/施肥/湿度全都有 —— 直接从自己的文章里采集。
 *
 * 用法：
 *   node scripts/collect-flower-content.js --only 虞美人      # 单篇调试，打印解析结果
 *   node scripts/collect-flower-content.js                    # 全量 → data/flowers_patch.json
 *
 * 输出补丁格式（只含解析出的字段，空字段不写，避免覆盖已有内容）：
 *   [{ name, articleUrl, patch: { description?, flowerLanguage?, careGuide: { watering?, light?, ... } } }]
 *
 * ⚠️ 百度百科条目页已上反爬挑战（`__PARIS_CHALLENGE_START__`），curl 只拿到 4.7KB 拦截页，别再走那条路。
 */
const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'data/flowers-source.json')
const OUT = path.join(ROOT, 'data/flowers_patch.json')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// 库里花名与文章花名不一致（同物异名 / 库里的错字）：抓取时按文章名匹配，写库仍用库里的名字
const ALIAS = {
  络新妇: '落新妇'
}

// ── 抓取（跟随 302；微信偶发跳验证页，用 UA 降低概率）──
function fetchHtml(url, depth = 0) {
  return new Promise((resolve) => {
    if (depth > 3) return resolve('')
    const req = https.get(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', Referer: 'https://mp.weixin.qq.com/' },
      timeout: 30000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        return resolve(fetchHtml(res.headers.location, depth + 1))
      }
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => resolve(buf))
    })
    req.on('timeout', () => { req.destroy(); resolve('') })
    req.on('error', () => resolve(''))
  })
}

// ── HTML → 纯文本 ──
// ① 从 id="js_content" 起切，避开头部几百 KB 样式；② 在第一个 <script 处彻底截断
// （否则 500KB 窗口会把内联脚本源码当正文，且 <script> 无闭合标签时正则删不掉）。
function extractBody(html) {
  if (!html) return ''
  let seg = html
  const i = html.indexOf('id="js_content"')
  if (i >= 0) seg = html.slice(i)
  seg = seg.split(/<script/i)[0].split(/<style/i)[0]
  return seg
    .replace(/<sup[\s\S]*?<\/sup>/gi, '')
    .replace(/<sub[\s\S]*?<\/sub>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|li|h[1-6]|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

// 头部/尾部噪声行（导航、关注引导、图片说明、模板残留）
const NOISE = /^(每日一花|点击|关注|长按|识别|扫码|往期|推荐阅读|阅读原文|点赞|在看|分享|作者|编辑|审核|图片|图源|摄于|【|—{2,}|-{2,}|id="|var |function |return |if \(|} else|}\)\(\)|window\.|document\.)/

// 明显是脚本/样式残余：ASCII 符号占比过高
function looksLikeCode(s) {
  const t = s.replace(/[\u4e00-\u9fa5]/g, '')
  return t.length > 0 && t.length / s.length > 0.45
}

function toParas(body) {
  return body.split('\n')
    .map(s => s.replace(/^[\s·•\-–—]+/, '').trim())
    .filter(s => s.length > 0 && !NOISE.test(s) && !looksLikeCode(s))
}

function clip(s, max) {
  const t = String(s || '').trim()
  if (!t) return ''
  if (t.length <= max) return t
  // 尽量在句号/分号处截断，读起来不像被砍断
  const cut = t.slice(0, max)
  const last = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'))
  return (last > max * 0.6 ? cut.slice(0, last + 1) : cut) + '…'
}

// 原文偶发错字（`虞美2人是罂粟科…`），只治「花名主干 + 单个数字 + 汉字」这一种
function fixStrayDigit(s, name) {
  const core = String(name || '').slice(0, Math.max(2, String(name || '').length - 1))
  if (!core) return s
  return s.replace(new RegExp(core + '\\d(?=[\\u4e00-\\u9fa5])'), core)
}

// 原文里的小标题前缀（`简介描述：xxx` / `花卉种类：xxx`），入库前剥掉
function stripLabel(s) {
  return String(s || '').replace(/^(简介描述|花卉简介|简介|花卉种类|植物简介)\s*[:：]\s*/, '').trim()
}

// 花语体检：拒绝残句 / 标题残片 / 说明句，宁可留空也不放半成品
const FL_BAD = /[：:｜]|源于|由于|因为|所谓|要素|明星|特点|种植|养护|方法|步骤|注意|（|\(/
function cleanFlowerLanguage(v, name) {
  let s = String(v || '').trim()
  s = s.replace(/[—\-–]+/g, '').replace(/[“"「『”」』]/g, '').trim()
  // 正则抓到句尾时会连叙述一起带出来（`纯洁与永远快乐波斯菊用它那轻盈…`），按花名/叙述词切断
  const core = String(name || '').slice(0, Math.max(2, String(name || '').length - 1))
  if (core) {
    const i = s.indexOf(core)
    if (i >= 2) s = s.slice(0, i)
  }
  const tail = /来自|源于|用来|用以/.exec(s)
  if (tail && tail.index >= 2) s = s.slice(0, tail.index)
  s = s.replace(/[，,、；;。·\s]+$/, '').trim()
  if (!s) return ''
  if (s.length < 2) return ''
  // 过长按顿号/逗号截断（`坚定、顽强与守护、守护之草、愿你如这…` → 保留前三段）
  if (s.length > 24) {
    const cut = s.slice(0, 24)
    const last = Math.max(cut.lastIndexOf('、'), cut.lastIndexOf('，'), cut.lastIndexOf(','))
    s = last >= 4 ? cut.slice(0, last) : cut
  }
  if (FL_BAD.test(s)) return ''
  return s
}

// 养护六项：主关键词权重 2，泛关键词权重 1 —— 让「专门讲光照的那一段」赢过「顺带提一句光照的段落」
const TOPICS = [
  { key: 'watering', pri: /浇水|见干见湿|浇透|灌溉|补水/g, sec: /水分|耐旱|积水|干旱|防涝/g },
  { key: 'light', pri: /光照|阳光|直射|散射光|喜光|耐阴|半阴|日照|向阳|全日照/g, sec: /阴凉|遮阴|遮光/g },
  { key: 'temperature', pri: /温度|℃|°C|耐寒|越冬|霜冻|酷暑|高温/g, sec: /冷凉|凉爽|炎热|低温/g },
  { key: 'humidity', pri: /湿度|空气湿/g, sec: /通风|干燥|潮润|闷热/g },
  { key: 'fertilizer', pri: /施肥|肥料|氮肥|磷钾|复合肥|磷酸二氢钾|薄肥勤施/g, sec: /底肥|追肥|有机肥|花肥/g },
  { key: 'soil', pri: /土壤|基质|沙质土|腐叶土|壤土|pH/g, sec: /排水良好|透气|疏松|肥沃|黏重/g }
]

const MIN_PARA = 20

// ── 单篇解析 ──
function parseFlower(name, body) {
  const paras = toParas(body)
  const patch = {}
  const care = {}

  // ① 花语：优先「花名 + 的花语」，其次任意「花语」
  //    文章里常写成 `虞美人的花语是"顺从"和"浪漫爱情"` —— 把所有引号内容都收进来
  const quotes = (s) => {
    const out = []
    const re = /[“"「『']([^”"」』']{2,20})[”"」』']/g
    let m
    while ((m = re.exec(s))) {
      const v = m[1].trim()
      if (v && out.indexOf(v) < 0 && !/^[A-Za-z]/.test(v)) out.push(v)
    }
    return out
  }
  let fl = ''
  let flIdx = -1
  for (const cand of [
    p => p.indexOf(name + '的花语') >= 0,
    p => p.indexOf(name) >= 0 && p.indexOf('花语') >= 0,
    p => p.indexOf('花语') >= 0
  ]) {
    flIdx = paras.findIndex(cand)
    if (flIdx >= 0) break
  }
  if (flIdx >= 0) {
    // 有些文章「花语」单独占一行当小标题，正文在下一段
    let src = paras[flIdx]
    if (/^花语\s*[:：]?$/.test(src) && paras[flIdx + 1]) src = paras[flIdx + 1]
    // 整段是「——"诗句"（作者）」这种引文，不是花语
    const q = /—{2}|……/.test(src) ? [] : quotes(src)
    if (q.length) fl = q.join('、')
    else {
      const m = /花语(?:是|为|：|:)?\s*([^。\n]{2,40})/.exec(src)
      if (m) fl = m[1]
    }
  }
  // 文章没写「花语」二字，但写了「象征着 XX」——也算原文给的含义，不自己编
  if (!fl) {
    const core = String(name).slice(0, Math.max(2, String(name).length - 1))
    const p = paras.find(x => x.indexOf('象征') >= 0 && x.indexOf(core) >= 0)
    if (p) {
      // 只取逗号前那一段（`象征着善变与忠诚，是梅雨季节…` → `善变与忠诚`）
      const m = /象征着?\s*([^\n。；;，,]{2,14})/.exec(p)
      if (m) fl = m[1]
    }
  }
  fl = cleanFlowerLanguage(fl, name)
  if (fl) patch.flowerLanguage = fl

  // ② 简介：优先「属/科/原产/一年生/多年生/草本/灌木/株高」这类植物学描述段
  //    跳过花语段（会和花语栏重复）、跳过养护/科普/问答段
  const STRONG = /(属|科|原产|一年生|二年生|多年生|草本|灌木|藤本|株高|拉丁名|学名)/
  const WEAK = /(花期|叶片|茎|花色)/
  const NOT_DESC = /每天|浇水|施肥|修剪|遮阴|喷雾|换盆|盆栽|注意事项|不是[！!]|其实|特点[:：]|^[①②③④⑤🌟▲●]|播种|移栽|病害|虫害|花语/
  // `科` 会误伤「科学/科普/学科」，比对前先剔掉这些词
  const deNoise = (s) => s.replace(/科学|科普|学科|科目|科技/g, '')
  let desc = ''
  for (const re of [STRONG, WEAK, null]) {
    for (let i = 0; i < paras.length; i++) {
      if (i === flIdx) continue
      const p = paras[i]
      if (NOT_DESC.test(p)) continue
      if (p.indexOf('。') < 0) continue          // 没有句号的标签行（`豆科 · 羽扇豆属 · …`）不是简介
      if (re) {
        if (p.length >= 45 && p.length <= 400 && re.test(deNoise(p))) { desc = p; break }
      } else if (p.length >= 60) { desc = p; break }
    }
    if (desc) break
  }
  if (desc) patch.description = fixStrayDigit(clip(stripLabel(desc), 300), name)

  // ③ 养护六项：全局打分后贪心分配，一段只能归一项（避免「光照」和「土壤」拿到同一段）
  //    跳过「🌟 特点：…」「④ 重新栽植：…」这类非养护正文
  const NOT_CARE = /^[①②③④⑤🌟▲●]|特点[:：]|^A[：:]|^注意[:：]/
  const cands = []
  for (const t of TOPICS) {
    paras.forEach((p, idx) => {
      if (p.length < MIN_PARA) return
      if (NOT_CARE.test(p)) return
      const pri = (p.match(t.pri) || []).length
      const sec = (p.match(t.sec) || []).length
      const score = pri * 2 + sec
      if (pri > 0) cands.push({ key: t.key, idx, score })
    })
  }
  cands.sort((a, b) => b.score - a.score || a.idx - b.idx)
  const taken = {}
  const usedPara = {}
  for (const c of cands) {
    if (taken[c.key] || usedPara[c.idx]) continue
    taken[c.key] = true
    usedPara[c.idx] = c.key
    care[c.key] = clip(paras[c.idx], 180)
  }
  if (Object.keys(care).length) patch.careGuide = care

  // ④ 顺带：花期 / 原产地（有就补，没有不影响）
  const bloom = /花期\s*[:：]?\s*([0-9]{1,2}\s*[-—~～至]\s*[0-9]{1,2}\s*月)/.exec(body)
  if (bloom) patch.bloomTime = bloom[1].replace(/\s+/g, '')
  const origin = /原产(?:于|地)?\s*[:：]?\s*([^\n。，,；;]{2,24})/.exec(body)
  if (origin) patch.origin = origin[1].trim()

  return patch
}

// ── 主流程 ──
async function main() {
  const onlyArg = process.argv.indexOf('--only')
  const only = onlyArg > 0 ? process.argv[onlyArg + 1] : ''

  let list = []
  if (fs.existsSync(SRC)) {
    list = JSON.parse(fs.readFileSync(SRC, 'utf8'))
  }
  if (!list.length) {
    console.error('缺少 data/flowers-source.json（[{name, articleUrl}]）')
    process.exit(1)
  }
  if (only) list = list.filter(x => x.name === only)
  if (!list.length) { console.error('没有匹配到条目：' + only); process.exit(1) }

  const out = []
  let fetched = 0
  let failed = 0
  for (let i = 0; i < list.length; i++) {
    const it = list[i]
    const probe = ALIAS[it.name] || it.name
    let body = ''
    // 微信偶发返回验证页 / 空响应，重试一次
    for (let attempt = 0; attempt < 2 && !body; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 900))
      const html = await fetchHtml(it.articleUrl)
      if (!html || html.length < 2000) continue
      const b = extractBody(html)
      if (b && b.indexOf(probe) >= 0) body = b
    }
    if (!body) {
      failed++
      console.log(`  ✗ ${it.name} 抓取失败（无正文或正文无花名）`)
      continue
    }
    fetched++
    const patch = parseFlower(probe, body)
    const fields = Object.keys(patch).filter(k => k !== 'careGuide')
    const careFields = patch.careGuide ? Object.keys(patch.careGuide) : []
    console.log(`  ✓ ${it.name}  正文${body.length}字 → ${fields.join(',') || '-'} | care:${careFields.join(',') || '-'}`)
    if (Object.keys(patch).length) out.push({ name: it.name, articleUrl: it.articleUrl, patch })
    // 限速，避免被微信风控
    if (i < list.length - 1) await new Promise(r => setTimeout(r, 350))
  }

  if (only) {
    console.log('\n单篇解析结果：')
    console.log(JSON.stringify(out[0] || {}, null, 2))
  } else {
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2))
    console.log(`\n抓取 ${fetched} / 失败 ${failed} / 有内容 ${out.length} 条 → ${OUT}`)
  }
}

if (require.main === module) main()
module.exports = { fetchHtml, extractBody, toParas, parseFlower, clip, cleanFlowerLanguage }
