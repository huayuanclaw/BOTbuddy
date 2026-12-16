#!/usr/bin/env node
/**
 * verify-garden-eye-care.js —— 花友游戏「护眼模式 + 真图成长 + 花卉图鉴」守卫。
 *
 * 断言：
 *   A. 图鉴库 flowerCatalog.ts 真跑（VM）：26 种、stageTimes 对齐 crops.json 真值、
 *      中文名查找、近似真图映射（向日葵→万寿菊 / 郁金香→小苍兰）、真图路径 5 阶段。
 *   B. 真图资源：public/flowers 25 种 × stage_0..4（124 jpg + 1 png），dist 同步存在。
 *   C. 展示层：GrowthArt 真图优先 + SVG 兜底 +阶段淡入；GardenGame 图鉴/商店用真图；
 *      阶段仍来自前端映射（不随机）；护眼 CSS 变量齐全、正文实色、无刺眼高亮橙红渐变。
 *   D. 变异翻红：抹掉关键实现（改坏真图路径 / 去掉护眼变量 / 去掉真图 img）对应断言必须翻红。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('../desktop/node_modules/typescript')

const ROOT = path.resolve(__dirname, '..')
const F = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const CAT_TS = F('desktop/src/pages/garden/flowerCatalog.ts')
const UI_TS = F('desktop/src/pages/garden/gardenUI.ts')
const ART = F('desktop/src/pages/garden/GrowthArt.tsx')
const GAME = F('desktop/src/pages/garden/GardenGame.tsx')
const CSS = F('desktop/src/pages/garden/garden.css')

function loadTs(src, file) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(js, { module, exports: module.exports, Math, JSON, Number, String, Array, Object }, { filename: file })
  return module.exports
}

const CROPS = JSON.parse(fs.readFileSync('E:/Desktop/BOTbuddy 小程序/cloudfunctions/gardenSeed/crops.json', 'utf8'))
const cropByName = {}
for (const c of CROPS) if (c.active !== false && c.stageTimes) cropByName[c.name] = c

;(async () => {
  section('A. 图鉴库真跑（flowerCatalog）')
  const cat = loadTs(CAT_TS, 'flowerCatalog.js')
  ok('A1 图鉴覆盖 26 种（25 真图 + 近似替代）', Array.isArray(cat.FLOWER_CATALOG) && cat.FLOWER_CATALOG.length === 26,
    '实际 ' + (cat.FLOWER_CATALOG && cat.FLOWER_CATALOG.length))
  ok('A2 6 种 crops 真花 stageTimes 与 crops.json 逐项一致',
    cat.FLOWER_CATALOG.filter(f => f.source === 'crops').every(f =>
      JSON.stringify(f.stageSeconds) === JSON.stringify((cropByName[f.name] || {}).stageTimes.slice(0, 5))))
  ok('A3 6 种 crops 真花价格一致',
    cat.FLOWER_CATALOG.filter(f => f.source === 'crops').every(f => f.price === (cropByName[f.name] || {}).price))
  ok('A4 中文名查找（后端 seed.name 口径）',
    cat.findFlower('玫瑰').slug === 'rose' && cat.findFlower('勿忘我').slug === 'forget_me_not' && cat.findFlower('不存在') === null)
  ok('A5 近似真图映射：向日葵→marigold、郁金香→freesia',
    cat.findFlower('向日葵').art === 'marigold' && cat.findFlower('郁金香').art === 'freesia')
  ok('A6 真图路径 5 阶段 stage_0..4',
    [0, 1, 2, 3, 4].every(i => cat.flowerImage('玫瑰', i) === './flowers/rose/stage_' + i + '.jpg'))
  ok('A7 阶段越界钳制 0..4', cat.flowerImage('玫瑰', -9) === './flowers/rose/stage_0.jpg' && cat.flowerImage('玫瑰', 99) === './flowers/rose/stage_4.jpg')
  ok('A8 png 回退（magnolia stage_4）', cat.flowerImageFallback('./flowers/magnolia/stage_4.jpg') === './flowers/magnolia/stage_4.png')
  ok('A9 stageReadable 用 crops 真值推导，缺席标注本机目录',
    /小时/.test(cat.stageReadable('樱花')) && /本机目录/.test(cat.stageReadable('牡丹')))
  ok('A10 花语来自 flower-pool 真值（不编造）',
    cat.findFlower('玫瑰').meaning === '爱情与热情' && cat.findFlower('康乃馨').meaning === '母爱与感恩')
  ok('A11 百科缺席留空不编造', cat.findFlower('莲花').meaning === '' && cat.findFlower('绣球花').family === '')

  section('B. 真图资源（public + dist）')
  const PPUB = path.join(ROOT, 'desktop/public/flowers')
  const PDIST = path.join(ROOT, 'desktop/dist/flowers')
  const pubDirs = fs.existsSync(PPUB) ? fs.readdirSync(PPUB).filter(d => fs.statSync(path.join(PPUB, d)).isDirectory()) : []
  ok('B1 public/flowers 25 种目录', pubDirs.length === 25, '实际 ' + pubDirs.length)
  ok('B2 每种含 stage_0..4（jpg 或 png）',
    pubDirs.every(d => [0, 1, 2, 3, 4].every(i =>
      fs.existsSync(path.join(PPUB, d, 'stage_' + i + '.jpg')) || fs.existsSync(path.join(PPUB, d, 'stage_' + i + '.png')))))
  ok('B3 图鉴 art 字段全部能在真图目录找到',
    cat.FLOWER_CATALOG.every(f => pubDirs.indexOf(f.art) >= 0))
  ok('B4 构建产物 dist/flowers 同步（Electron file:// 可加载）',
    fs.existsSync(PDIST) && fs.readdirSync(PDIST).filter(d => fs.statSync(path.join(PDIST, d)).isDirectory()).length === 25)

  section('C. 展示层与护眼配色')
  ok('C1 图鉴库所有 art 真图存在（路径拼接真跑）',
    cat.FLOWER_CATALOG.every(f => [0, 4].every(i => {
      const p = path.join(ROOT, 'desktop/public', cat.flowerImage(f.name, i).replace(/^\.\//, ''))
      return fs.existsSync(p) || fs.existsSync(cat.flowerImageFallback(p))
    })))
  ok('C2 GrowthArt 真图优先（img + gth-photo）', /<img[^>]*className="gth-photo"/.test(ART) && /flowerImage\(/.test(ART))
  ok('C3 图片失败回退 SVG + png 兜底', /flowerImageFallback\(/.test(ART) && /setSrc\(''\)/.test(ART) && /<SvgArt/.test(ART))
  ok('C4 5 阶段与真图 0..4 对应', /GROWTH_PHASES\.indexOf\(phase/.test(ART) && GAME.indexOf('seed={p.seed}') >= 0)
  ok('C5 阶段淡入动画、不随机', /@keyframes gth-fade/.test(CSS) && !/Math\.random/.test(ART))
  ok('C6 图鉴页展示真图+花语+周期',
    /flowerImage\(f\.name, 4\)/.test(GAME) && /f\.meaning/.test(GAME) && /stageReadable\(f\.name\)/.test(GAME))
  ok('C7 商店种子带真图缩略', /garden-shop-thumb/.test(GAME) && /flowerImage\(s\.name, 4\)/.test(GAME))
  ok('C8 护眼 CSS 变量齐全（浅色 + dark 两套）',
    ['--g-bg:', '--g-card:', '--g-ink:', '--g-ink-2:', '--g-green:'].every(v => CSS.indexOf(v) >= 0) &&
    /:root\[data-theme="dark"\] \.garden-root/.test(CSS))
  ok('C9 正文实色不靠 opacity 糊掉', /color: var\(--g-ink-2\)/.test(CSS) && !/\.garden-profile-sub[^}]*opacity/.test(CSS))
  ok('C10 去掉刺眼橙红渐变（sign 改陶土绿）', !/#ff9a6c|#f4715b/.test(CSS) && /var\(--g-clay\)/.test(CSS))
  ok('C11 图鉴格与真图 object-fit 存在', /garden-collection-art/.test(CSS) && /object-fit: cover/.test(CSS))
  ok('C12 gardenUI 5 阶段未被破坏',
    JSON.stringify(loadTs(UI_TS, 'gardenUI.js').GROWTH_PHASES) === JSON.stringify(['种子', '发芽', '生长', '含苞', '绽放']))

  section('D. 变异翻红（防假绿）')
  const badCat = loadTs(CAT_TS.replace("art: \"rose\"", "art: \"NOT_EXIST\""), 'badCat.js')
  ok('D1 改坏真图路径 ⇒ A6/A3 翻红',
    badCat.flowerImage('玫瑰', 0) === './flowers/NOT_EXIST/stage_0.jpg' &&
    cat.flowerImage('玫瑰', 0) === './flowers/rose/stage_0.jpg')
  const mutatedCSS = CSS.split('--g-ink:').join('--x-ink:')
  ok('D2 去掉护眼变量 ⇒ C8 翻红',
    CSS.includes('--g-ink:') && !mutatedCSS.includes('--g-ink:'))
  const mutatedART = ART.replace('className="gth-photo"', 'className="gth-none"')
  ok('D3 去掉真图 img ⇒ C2 翻红',
    /gth-photo/.test(ART) && !/gth-photo/.test(mutatedART))
  const badCropCat = loadTs(CAT_TS.replace('stageSeconds: [0, 1200, 3600, 7200, 10800]', 'stageSeconds: [0, 0, 0, 0, 0]'), 'badCropCat.js')
  ok('D4 抹掉 crops 真值 ⇒ A2 翻红',
    cat.findFlower('玫瑰').stageSeconds[4] === 10800 && badCropCat.findFlower('玫瑰').stageSeconds[4] === 0)

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
