// 定点断言：点歌卡片（Markdown 封面 + 「▶ 播放」跳转按钮）的两侧副本是否一致且合法。
//
// 用法：node scripts/verify-song-card.js
//
// 为什么必须自动化：qq-bot-api 与 qq-bot-scheduler 各有一份 _songCard 副本
// （云函数之间不互 require，无法共享模块），手工改一侧极易漏另一侧而无人察觉。
// 本脚本**从两侧真实源码里提取函数体并执行**（不是复制一份来测），逐字段比对产物。
//
// 背景（2026-09-27 核实 bot.q.qq.com/wiki）：
//   ① 群聊「自定义 Markdown」已全量开放，无需申请模板 id，且支持公网图片 URL（平台下载转存）；
//   ② 内联键盘 action.type=0 = 跳转按钮（data 填 URL），render_data.style=1 = 蓝色主按钮；
//   ③ 🚨 键盘只能挂在 Markdown 消息上（msg_type=2）→ 卡片与按钮必须同一条发出。
//
// 🚨🚨 2026-09-28 契约升级：Markdown 内嵌图片**必须显式声明尺寸**。
//   「PC 有封面、手机没封面」的根因不是图片 URL（PC 能显示即证明可达），
//   而是 QQ markdown 图片要求 `![摘要 #宽px #高px](url)`：不带尺寸时 PC 端 QQNT
//   全语法支持会自动缩放 → 可见；手机端渲染成 0 尺寸 → 封面消失。
//   来源：Yunzai NG adapter-qqbot README（生产级 QQ 官方机器人适配器）原文
//   「QQ 要求 Markdown 图片显式声明尺寸，适配器会自动解析图片宽高」。
//   因此：封面片段由 _coverMd 异步解析（真实像素，拿不到退默认尺寸），
//   卡片构造器只收**已解析且带尺寸**的片段，并由 _imgMdOk 收口 —— 宁可无图，绝不残缺语法。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const TARGETS = [
  'cloudfunctions/qq-bot-api/index.js',
  'cloudfunctions/qq-bot-scheduler/index.js'
]

// 提取「顶格 function xxx(...) { ... 顶格 }」——本项目代码风格保证闭合花括号顶格，
// 因此按行首 } 截断即可，比花括号配平更稳（函数体内有对象字面量、注释里的括号）。
function extractFn(src, name) {
  const re = new RegExp('^(?:async\\s+)?function ' + name + '\\([\\s\\S]*?^\\}', 'm')
  const m = src.match(re)
  if (!m) throw new Error('未能从源码提取 ' + name + '（改动了函数定义格式？）')
  return m[0]
}

// 提取「封面尺寸解析」整块（常量 + _imgMd / _imgMdOk / _imgSizeOf / _imgHead / _coverMd），
// 整块求值以便真跑 —— 只测片段不测解析器的话，解析器坏了守卫照样绿。
function extractCoverBlock(src) {
  const a = src.indexOf('const COVER_FALLBACK_SIZE')
  if (a < 0) throw new Error('未找到 COVER_FALLBACK_SIZE（封面尺寸解析块被删？）')
  const fnIdx = src.indexOf('async function _coverMd(')
  if (fnIdx < 0) throw new Error('未找到 _coverMd')
  const close = src.indexOf('\n}\n', fnIdx)
  if (close < 0) throw new Error('未找到 _coverMd 的闭合')
  return src.slice(a, close + 3)
}

function buildSongApi(src) {
  const block = extractCoverBlock(src)
  const songFn = extractFn(src, '_songCard')
  // 🚨 必须与封面块**同一作用域**求值：_songCard 依赖 _imgMdOk，
  //    分两次 new Function 会 ReferenceError。
  // eslint-disable-next-line no-new-func
  return new Function(block + '\n' + songFn +
    '\nreturn { _songCard, _imgMd, _imgMdOk, _imgSizeOf, _coverMd, COVER_FALLBACK_SIZE }')()
}

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}

const COVER_MD = '![封面 #300px #300px](https://p1.music.126.net/abc.jpg?param=300y300)'
const QM = 'https://y.qq.com/n/ryqq/songDetail/0001abcde'

// 合成图片头（不依赖任何外部文件，守卫可移植且离线可跑）
function pngBuf(w, h) {
  const b = Buffer.alloc(24)
  b.writeUInt32BE(0x89504E47, 0); b.writeUInt32BE(0x0D0A1A0A, 4)
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20)
  return b
}
function gifBuf(w, h) {
  const b = Buffer.alloc(16)
  b.write('GIF89a', 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8)
  return b
}
function jpgBuf(w, h) {
  const b = Buffer.alloc(16)
  b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF; b[3] = 0xC0
  b.writeUInt16BE(0x0011, 4); b[6] = 0x08
  b.writeUInt16BE(h, 7); b.writeUInt16BE(w, 9)
  return b
}

async function main() {
  const snapshots = []
  const coverSnaps = []

  for (const rel of TARGETS) {
    console.log('\n=== ' + rel + ' ===')
    // 🚨 必须归一化行尾再提取：api 是 CRLF、scheduler 是 LF，
    //    否则按 '\n}' 截断在 CRLF 文件上永远匹配不到（守卫会自己先崩）。
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
    const cv = buildSongApi(src)
    const _songCard = cv._songCard
    coverSnaps.push({ rel, json: JSON.stringify(cv) })

    // ── A. _imgMd：官方语法产物 ────────────────────────────────
    check(cv._imgMd('https://x/y.jpg', '封面', 480, 300) === '![封面 #480px #300px](https://x/y.jpg)',
      'A1 _imgMd 产出官方语法 ![摘要 #宽px #高px](url)')
    check(cv._imgMd('http://x/y.jpg', '封面', 300, 300).indexOf('https://x/y.jpg') > 0,
      'A2 http:// 封面自动升级为 https://（QQ 客户端会拦 http 图）')
    check(cv._imgMd('//x/y.jpg', '封面', 300, 300).indexOf('https://x/y.jpg') > 0,
      'A3 协议相对 URL（//host/..）归一为 https')
    check(cv._imgMd('https://x/y.jpg', '封面', 0, 0) === '![封面](https://x/y.jpg)',
      'A4 尺寸均 <=0 时退化为标准语法（仅内部兜底，正常路径不会走到）')
    check(cv._imgMd('https://x/a b.jpg', '封面', 10, 10) === '', 'A5 含空格 URL 拒收（会截断语法）')
    check(cv._imgMd('https://x/a)b.jpg', '封面', 10, 10) === '', 'A6 含右括号 URL 拒收（会截断语法）')

    // ── B. _imgMdOk：片段边界收口 ──────────────────────────────
    check(cv._imgMdOk(COVER_MD) === COVER_MD, 'B1 合法片段（带尺寸 + https）原样通过')
    check(cv._imgMdOk('![封面](https://x/y.jpg)') === '', 'B2 无尺寸片段被拒 —— 手机端不可见，宁可无图')
    check(cv._imgMdOk('https://x/y.jpg') === '', 'B3 裸 URL 被拒（不是片段）')
    check(cv._imgMdOk('![](http://x/y.jpg)') === '', 'B4 http 片段被拒')
    check(cv._imgMdOk('![a #1px #1px](https://x)\n![b #1px #1px](https://y)') === '',
      'B5 多行（两张图）被拒 —— 片段必须是单个单行')
    check(cv._imgMdOk('') === '' && cv._imgMdOk(null) === '' && cv._imgMdOk(undefined) === '',
      'B6 空值安全（不抛）')

    // ── C. _coverMd：异步解析的无网络路径 ─────────────────────
    check((await cv._coverMd('', '封面', 'song', 5000)) === '', 'C1 空封面 → 片段为空（走无图降级）')
    check((await cv._coverMd('not a url', '封面', 'song', 5000)) === '', 'C2 非法 URL → 片段为空')
    check((await cv._coverMd('https://x/y.jpg', '封面', 'song', 100)) === '![封面 #300px #300px](https://x/y.jpg)',
      'C3 预算 <400ms 时**不发网络请求**、直接退默认尺寸（song=300x300）')
    check((await cv._coverMd('https://x/y.jpg', '封面', 'bilibili', 100)) === '![封面 #480px #300px](https://x/y.jpg)',
      'C4 默认尺寸按内容类型区分（bilibili/weibo=480x300）')
    check(cv.COVER_FALLBACK_SIZE && cv.COVER_FALLBACK_SIZE.song && cv.COVER_FALLBACK_SIZE.bilibili,
      'C5 默认尺寸表存在（拿不到真实像素时的兜底基准）')

    // ── D. _imgSizeOf：图片头解析（零依赖） ───────────────────
    check(JSON.stringify(cv._imgSizeOf(pngBuf(1024, 768))) === '[1024,768]', 'D1 PNG 头解析出真实宽高')
    check(JSON.stringify(cv._imgSizeOf(gifBuf(320, 240))) === '[320,240]', 'D2 GIF 头解析出真实宽高')
    check(JSON.stringify(cv._imgSizeOf(jpgBuf(600, 300))) === '[600,300]', 'D3 JPEG 头解析出真实宽高')
    check(cv._imgSizeOf(Buffer.alloc(32, 7)) === null, 'D4 未知格式返回 null（不抛）')
    check(cv._imgSizeOf(Buffer.alloc(4)) === null, 'D5 过短缓冲区返回 null（不越界读）')

    // ── E. _songCard：产物契约 ────────────────────────────────
    const c1 = _songCard('晴天', '周杰伦', COVER_MD, QM, '👤 张三 点播 · 已进入播放队列')
    const c2 = _songCard('晴天', '周杰伦', '', QM, '')
    const c3 = _songCard('晴天', '周杰伦', 'https://p1.music.126.net/abc.jpg', QM, '')
    const c4 = _songCard('晴天', '周杰伦', '![封面](https://p1.music.126.net/abc.jpg)', QM, '')
    const c5 = _songCard('晴天', '周杰伦', '![封面 #300px #300px](http://p1.music.126.net/abc.jpg)', QM, '')

    const md1 = c1.markdown.content
    const btn = (((c1.keyboard || {}).content || {}).rows || [{}])[0]
    const b0 = (btn.buttons || [{}])[0]

    check(md1.indexOf(COVER_MD) >= 0, 'E1 正文原样内嵌带尺寸的封面片段')
    check(/#\d+px\s#\d+px/.test(md1), 'E2 正文里的图片**确实带显式尺寸**（本次修复的核心）')
    check(md1.indexOf('**《晴天》 - 周杰伦**') >= 0, 'E3 正文含加粗歌名《晴天》 - 周杰伦')
    check(md1.indexOf('🎵 QQ音乐点歌') >= 0, 'E4 正文含卡片标题')
    check(md1.indexOf('👤 张三 点播') >= 0, 'E5 正文保留补充行（点播人/已入队）')
    check(!!b0.action && b0.action.type === 0, 'E6 按钮 action.type=0（跳转按钮，非指令按钮）')
    check(!!b0.action && b0.action.data === QM, 'E7 按钮 action.data = QQ音乐链接')
    check(!!b0.action && !!b0.action.permission && b0.action.permission.type === 2, 'E8 按钮 permission.type=2（所有人可点）')
    check(b0.render_data && b0.render_data.label === '▶ 播放', 'E9 按钮文案 = ▶ 播放')
    check(b0.render_data && b0.render_data.style === 1, 'E10 按钮样式 style=1（蓝色主按钮）')
    check(!!b0.action && !!b0.action.unsupport_tips, 'E11 按钮含 unsupport_tips（官方必填）')
    check(c1.fallback.markdown.content.indexOf('![') < 0, 'E12 fallback 卡片不含封面（降级档位正确）')
    check(!!c1.fallback.keyboard && !!c1.fallback.keyboard.content.rows[0].buttons[0].action.data, 'E13 fallback 仍保留播放按钮')
    check(c2.markdown.content.indexOf('![') < 0, 'E14 空封面不带图，不产生残缺 markdown')
    check(c3.markdown.content.indexOf('![') < 0, 'E15 误传裸 URL 被 _imgMdOk 拦下（不破坏语法）')
    check(c4.markdown.content.indexOf('![') < 0, 'E16 无尺寸片段被拦下（宁可无图也不发手机端看不见的图）')
    check(c5.markdown.content.indexOf('![') < 0, 'E17 http 片段被拦下')

    snapshots.push({ rel, json: JSON.stringify({ c1, c2, c3, c4, c5 }) })
  }

  // ── F. 两侧一致性：这是「改动必须双侧同步」的守卫 ────────────
  console.log('\n=== 两侧一致性 ===')
  check(snapshots[0].json === snapshots[1].json, 'F1 api 与 scheduler 的 _songCard 产物完全一致（无漂移）')
  check(coverSnaps[0].json === coverSnaps[1].json, 'F2 两副本的封面尺寸解析块产物完全一致（无漂移）')

  console.log('\n' + (failures === 0 ? '✅ 全部通过' : '❌ 失败 ' + failures + ' 项'))
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(function (e) { console.error('守卫自身异常：', e); process.exit(1) })
