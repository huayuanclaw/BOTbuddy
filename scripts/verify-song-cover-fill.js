#!/usr/bin/env node
/**
 * 守卫：早餐音乐「最佳匹配曲目无封面」修复（2026-12-04）
 *
 * 真实故障：音源搜「早安」第一条是《麒麟》- 早安（cover 空），第二条「麒麟 (Live)」
 * 才有真实封面。tasks.js 取第一条 ⇒ 预览 thumbs 空 ⇒ QQ 卡片只有标题/时间/按钮，
 * 缺少用户要求的「封面图片卡片」（参照视频推送卡）。
 *
 * 修复真源：media.js 的 normCover + fillSameSongCovers，只在同歌手、歌名去括号后
 * 相同时借用同批次真实封面；跨歌手 / 不同曲目一律不借，借不到就出无图卡。
 *
 * 运行：node scripts/verify-song-cover-fill.js
 */
const path = require('path')

let pass = 0, fail = 0
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + JSON.stringify(detail).slice(0, 240) : '')) }
}

const MEDIA = path.resolve(__dirname, '../server/src/actions/media.js')
const real = require(MEDIA)
const { normCover, fillSameSongCovers } = real

console.log('\n=== A. 封面 URL 归一化 ===')
ok(normCover('https://img1.kuwo.cn/a.jpg') === 'https://img1.kuwo.cn/a.jpg', 'A1 https 原样保留')
ok(normCover('http://img1.kuwo.cn/a.jpg') === 'https://img1.kuwo.cn/a.jpg', 'A2 http 升 https（手机端不 0 尺寸）')
ok(normCover('//img1.kuwo.cn/a.jpg') === 'https://img1.kuwo.cn/a.jpg', 'A3 协议相对地址补 https')
ok(normCover('javascript:alert(1)') === '' && normCover('') === '' && normCover(null) === '',
  'A4 非 http(s) 一律拒绝，不给图片注入留口子')

console.log('\n=== B. 同曲目封面补齐（真实故障形态）===')
const rows = [
  { title: '麒麟', artist: '早安', cover: '', source: 'kuwo' },
  { title: '麒麟 (Live)', artist: '早安', cover: 'https://img1.kuwo.cn/wmvpic/41604786.jpg', source: 'kuwo' },
  { title: '送你一朵小红花 (Live)', artist: '李克勤&早安', cover: '', source: 'kuwo' },
]
const filled = fillSameSongCovers(rows.map(x => Object.assign({}, x)))
ok(filled[0].cover === 'https://img1.kuwo.cn/wmvpic/41604786.jpg',
  'B1 原唱条目无封面 ⇒ 借用同歌手、去括号后同名曲目的真实封面')
ok(filled[1].cover === 'https://img1.kuwo.cn/wmvpic/41604786.jpg',
  'B2 有封面的条目自身不被改写')
ok(filled[2].cover === '',
  'B3 不同曲目（即使 artist 含同名歌手）绝不借封面，不跨曲目拼接')
const other = fillSameSongCovers([
  { title: '麒麟', artist: '早安', cover: '' },
  { title: '麒麟', artist: '周杰伦', cover: 'https://img1.kuwo.cn/other.jpg' },
])
ok(other[0].cover === '', 'B4 同歌名不同歌手不借（防张冠李戴）')
ok(fillSameSongCovers([]).length === 0 && fillSameSongCovers(null).length === 0,
  'B5 空输入安全，不抛异常')
const proto = fillSameSongCovers([
  { title: 'A', artist: 'X', cover: '' },
  { title: 'A', artist: 'X', cover: '//img1.kuwo.cn/p.jpg' },
])
ok(proto[0].cover === 'https://img1.kuwo.cn/p.jpg', 'B6 借用的封面同样过协议归一化')

console.log('\n=== C. 端到端：task/build 真跑（假音源复现故障）===')
const TASKS = path.resolve(__dirname, '../server/src/actions/tasks.js')
const QM_URL = 'https://y.qq.com/n/ryqq/songDetail/TEST123'
let doFill = true
function installFakeMedia() {
  require.cache[MEDIA].exports = Object.assign({}, real, {
    searchExternal: async function (type) {
      if (type !== 'audio') return real.searchExternal(type, '')
      const list = [
        { title: '麒麟', artist: '早安', cover: '', url: '', source: 'kuwo' },
        { title: '麒麟 (Live)', artist: '早安', cover: 'https://img1.kuwo.cn/wmvpic/41604786.jpg', url: '', source: 'kuwo' },
      ]
      return { mock: false, note: '测试假音源', list: doFill ? fillSameSongCovers(list) : list }
    },
    resolveQQMusicUrl: async function () { return QM_URL },
    // 2026-12-13：任务侧也会探封面（_probeImage），假模块必须提供，
    // 否则好封面会被当成「探不通」而剔除（C2/C4 假红）。
    _probeImage: async function (u) {
      const s = String(u || '')
      if (s.indexOf('octet') >= 0) return { ok: false, why: 'Content-Type 不是图片（application/octet-stream）' }
      if (s.indexOf('missing') >= 0) return { ok: false, why: 'HTTP 404' }
      return { ok: true, why: '', type: 'jpeg', size: 4096, url: s.replace(/^http:/i, 'https:') }
    },
  })
  delete require.cache[TASKS]
}
async function buildSong() {
  installFakeMedia()
  const mod = require(TASKS)
  const handlers = new Map()
  mod.regAll((name, fn) => handlers.set(name, fn))
  const coll = () => ({ findOne: async () => null, updateOne: async () => ({}) })
  return await handlers.get('task/build')({
    user: { uid: 'u1', botAppId: 'APP1' },
    coll,
    payload: { source: { type: 'song', pool: 'search', keyword: '早安', songs: [] }, groupIds: [], channelIds: [] },
  })
}
;(async () => {
  doFill = true
  const good = await buildSong()
  const d = good && good.data || {}
  const card = d.card || {}
  ok(good && good.ok && !d.error, 'C1 构建成功（不因封面补齐而失败）', d.error)
  ok(card.hasCover === true && card.cover === 'https://img1.kuwo.cn/wmvpic/41604786.jpg',
    'C2 卡片带真实封面，正是用户截图缺少的图片卡片', card)
  ok(card.title === '《麒麟》 - 早安',
    'C3 标题仍取最佳匹配原唱，不被 Live 版污染', card.title)
  ok(Array.isArray(d.preview && d.preview.thumbs) && d.preview.thumbs[0] === card.cover,
    'C4 预览缩略图与下发卡片同源', d.preview && d.preview.thumbs)
  ok(card.buttonLabel === '▶ 播放音乐' && card.url === QM_URL,
    'C5 播放按钮不受影响，仍是 QQ音乐真实链接', { label: card.buttonLabel, url: card.url })

  doFill = false
  const bad = await buildSong()
  const badCard = (bad && bad.data && bad.data.card) || {}
  ok(badCard.hasCover === false && badCard.cover === '',
    'M1 变异：关掉封面补齐 ⇒ 卡片退回无图（判据翻红，证明断言真有效）', badCard)
  require.cache[MEDIA].exports = real
  delete require.cache[TASKS]

  // ── D. 封面可用性预检（2026-12-13 修「手机端卡片图片一直加载失败」）──
  // 真实故障：咪咕封面 https://d.musicapp.migu.cn/data/resource-service/file-down/00/3q/cc/gn
  //   返回 content-type: application/octet-stream 且 URL **无扩展名** ——
  //   浏览器能显示（JPEG 魔数正常），QQ 手机端按 URL 下载后判不出类型 ⇒ 卡片显示「加载失败」。
  //   图片搜索那条链路早就有 _probeImages 预检，但**音乐源这条链路没有** ⇒ 坏封面被直发。
  console.log('\n=== D. 封面可用性预检（手机端加载不了的封面必须剔除）===')
  const OCTET_COVER = 'https://d.musicapp.migu.cn/data/resource-service/file-down/00/3q/cc/gn'
  function installFakeMedia2(coverUrl, probeOk) {
    require.cache[MEDIA].exports = Object.assign({}, real, {
      searchExternal: async function (type) {
        if (type !== 'audio') return real.searchExternal(type, '')
        return { mock: false, note: '测试假音源', list: [
          { title: '晚安', artist: '何石', cover: coverUrl, url: '', source: 'migu' },
        ] }
      },
      resolveQQMusicUrl: async function () { return QM_URL },
      // 与真实 media._probeImage 同判据：2xx + image/* + 图片魔数
      _probeImage: async function (u) {
        if (!probeOk) return { ok: false, why: 'Content-Type 不是图片（application/octet-stream）' }
        return { ok: true, why: '', type: 'jpeg', size: 4096, url: String(u) }
      },
    })
    delete require.cache[TASKS]
  }
  async function buildSong2(coverUrl, probeOk) {
    installFakeMedia2(coverUrl, probeOk)
    const mod = require(TASKS)
    const handlers = new Map()
    mod.regAll((name, fn) => handlers.set(name, fn))
    const coll = () => ({ findOne: async () => null, updateOne: async () => ({}) })
    return await handlers.get('task/build')({
      user: { uid: 'u1', botAppId: 'APP1' },
      coll,
      payload: { source: { type: 'song', pool: 'search', keyword: '晚安', songs: [] }, groupIds: [], channelIds: [] },
    })
  }

  const octet = await buildSong2(OCTET_COVER, false)
  const octetCard = (octet && octet.data && octet.data.card) || {}
  const octetPreview = (octet && octet.data && octet.data.preview) || {}
  ok(octet && octet.ok && !octet.data.error,
    'D1 封面探不通时**仍然能构建**（绝不让整条推送失败）', octet && octet.data && octet.data.error)
  ok(octetCard.hasCover === false && octetCard.cover === '',
    'D2 探不通的封面被剔除 ⇒ 出无封面卡（不发必然加载失败的图）', octetCard)
  ok(Array.isArray(octetPreview.thumbs) && octetPreview.thumbs.length === 0,
    'D3 预览里也不留那张坏封面', octetPreview.thumbs)
  ok(String(octetPreview.note || '').indexOf('封面') >= 0 || String(octetPreview.media || '').indexOf('无封面') >= 0,
    'D4 剔除封面时如实说明原因（不静默丢图）', { note: octetPreview.note, media: octetPreview.media })
  ok(String(octet.data.text || '').indexOf('晚安') >= 0,
    'D5 内容照发（歌名 / 歌手 / 播放按钮都不受影响）', octet && octet.data && octet.data.text)

  // 对照组：封面可发 ⇒ 封面保留（证明不是「一律丢图」）
  const goodCover = await buildSong2('https://img1.kuwo.cn/wmvpic/41604786.jpg', true)
  const goodCard2 = (goodCover && goodCover.data && goodCover.data.card) || {}
  ok(goodCard2.hasCover === true && goodCard2.cover === 'https://img1.kuwo.cn/wmvpic/41604786.jpg',
    'D6 对照组：可发的封面照常保留（预检只拦坏图，不误杀好图）', goodCard2)
  require.cache[MEDIA].exports = real
  delete require.cache[TASKS]

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => {
  console.error('守卫异常：', e && e.stack || e)
  process.exit(1)
})
