/**
 * 花友游戏 · 花卉养成图鉴库（前端展示层真源镜像，不改后端）
 * ------------------------------------------------------------------
 * 数据来源（生成时抽取，禁止手写编造）：
 *   · 成长阶段时长 stageTimes / 价格 price：小程序 cloudfunctions/gardenSeed/crops.json（6 种活跃花真值，单位秒）
 *   · 别名/科属/花语 alias/family/meaning：后端 server/src/data/flower-pool.json（flower-pool 真值）
 *   · 真图：E:/Desktop/BOTbuddy/flower/<slug>/stage_0..4.jpg（25 种 × 5 阶段水彩真图，public/flowers 镜像）
 * 缺席说明：向日葵→万寿菊、郁金香→小苍兰 为近似真图替代；stageTimes 缺席者按 crops 通用档位推导，文案如实标注。
 * 🚨 本库只服务展示（图鉴/成长画面/花语），钱包与阶段推进仍以 gardenGame/state 后端真值为准。
 */

export type FlowerCatalogItem = {
  slug: string; name: string; icon: string; art: string;
  alias: string; family: string; meaning: string;
  levelRequired: number; price: number | null;
  stageSeconds: number[] | null; source: string;
}

export const FLOWER_CATALOG: FlowerCatalogItem[] = [
  { slug: "rose", name: "玫瑰", icon: "🌹", art: "rose", alias: "刺玫花", family: "蔷薇科 · 蔷薇属", meaning: "爱情与热情", levelRequired: 1, price: 15, stageSeconds: [0, 1200, 3600, 7200, 10800], source: "crops" },
  { slug: "daisy", name: "雏菊", icon: "🌼", art: "daisy", alias: "延命菊", family: "菊科 · 雏菊属", meaning: "天真与藏在心底的爱", levelRequired: 1, price: 5, stageSeconds: [0, 600, 1800, 3600, 5400], source: "crops" },
  { slug: "sunflower", name: "向日葵", icon: "🌻", art: "marigold", alias: "朝阳花", family: "菊科 · 向日葵属", meaning: "阳光与忠诚", levelRequired: 1, price: 20, stageSeconds: [0, 1800, 5400, 10800, 14400], source: "crops" },
  { slug: "tulip", name: "郁金香", icon: "🌷", art: "freesia", alias: "洋荷花", family: "百合科 · 郁金香属", meaning: "高雅与博爱", levelRequired: 1, price: 18, stageSeconds: [0, 1500, 4500, 9000, 12600], source: "crops" },
  { slug: "lavender", name: "薰衣草", icon: "💜", art: "lavender", alias: "香水植物", family: "唇形科 · 薰衣草属", meaning: "等待爱情", levelRequired: 3, price: 35, stageSeconds: [0, 2400, 7200, 14400, 18000], source: "crops" },
  { slug: "sakura", name: "樱花", icon: "🌸", art: "cherry_blossom", alias: "山樱花", family: "蔷薇科 · 李属", meaning: "生命、等你回来", levelRequired: 5, price: 50, stageSeconds: [0, 3600, 10800, 21600, 28800], source: "crops" },
  { slug: "peony", name: "牡丹", icon: "🌺", art: "peony", alias: "木芍药", family: "芍药科 · 芍药属", meaning: "富贵与圆满", levelRequired: 4, price: null, stageSeconds: null, source: "pool" },
  { slug: "jasmine", name: "茉莉", icon: "🤍", art: "jasmine", alias: "茉莉花", family: "木犀科 · 素馨属", meaning: "芬芳与亲切", levelRequired: 3, price: null, stageSeconds: null, source: "pool" },
  { slug: "gardenia", name: "栀子花", icon: "🤍", art: "gardenia", alias: "黄栀子", family: "茜草科 · 栀子属", meaning: "永恒的爱", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "camellia", name: "茶花", icon: "🌸", art: "camellia", alias: "山茶", family: "山茶科 · 山茶属", meaning: "理想的爱", levelRequired: 4, price: null, stageSeconds: null, source: "pool" },
  { slug: "azalea", name: "杜鹃", icon: "🌺", art: "azalea", alias: "映山红", family: "杜鹃花科 · 杜鹃属", meaning: "永远属于你", levelRequired: 3, price: null, stageSeconds: null, source: "pool" },
  { slug: "lotus", name: "莲花", icon: "🪷", art: "lotus", alias: "", family: "", meaning: "", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "carnation", name: "康乃馨", icon: "🌸", art: "carnation", alias: "香石竹", family: "石竹科 · 石竹属", meaning: "母爱与感恩", levelRequired: 1, price: null, stageSeconds: null, source: "pool" },
  { slug: "ranunculus", name: "花毛茛", icon: "🌸", art: "ranunculus", alias: "芹菜花", family: "毛茛科 · 毛茛属", meaning: "迷人的魅力", levelRequired: 4, price: null, stageSeconds: null, source: "pool" },
  { slug: "forget_me_not", name: "勿忘我", icon: "💙", art: "forget_me_not", alias: "星辰花", family: "紫草科 · 勿忘草属", meaning: "不要忘记我", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "hydrangea", name: "绣球花", icon: "💙", art: "hydrangea", alias: "", family: "", meaning: "", levelRequired: 6, price: null, stageSeconds: null, source: "pool" },
  { slug: "orchid", name: "兰花", icon: "🌸", art: "orchid", alias: "国兰", family: "兰科 · 兰属", meaning: "高洁与君子", levelRequired: 4, price: null, stageSeconds: null, source: "pool" },
  { slug: "hibiscus", name: "木槿", icon: "🌺", art: "hibiscus", alias: "朝开暮落花", family: "锦葵科 · 木槿属", meaning: "坚韧质朴", levelRequired: 3, price: null, stageSeconds: null, source: "pool" },
  { slug: "anemone", name: "银莲花", icon: "🌸", art: "anemone", alias: "冠状银莲花", family: "毛茛科 · 银莲花属", meaning: "期待与飘零", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "bellflower", name: "风铃草", icon: "🔔", art: "bellflower", alias: "钟花", family: "桔梗科 · 风铃草属", meaning: "感谢与温柔的爱", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "dahlia", name: "大丽花", icon: "🌸", art: "dahlia", alias: "大理花", family: "菊科 · 大丽花属", meaning: "大吉大利与华丽", levelRequired: 3, price: null, stageSeconds: null, source: "pool" },
  { slug: "freesia", name: "小苍兰", icon: "🌼", art: "freesia", alias: "香雪兰", family: "鸢尾科 · 香雪兰属", meaning: "纯洁与清香", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
  { slug: "gladiolus", name: "剑兰", icon: "🌾", art: "gladiolus", alias: "", family: "", meaning: "", levelRequired: 4, price: null, stageSeconds: null, source: "pool" },
  { slug: "iris", name: "鸢尾", icon: "💙", art: "iris", alias: "蓝蝴蝶", family: "鸢尾科 · 鸢尾属", meaning: "好消息、想念你", levelRequired: 3, price: null, stageSeconds: null, source: "pool" },
  { slug: "magnolia", name: "玉兰", icon: "🤍", art: "magnolia", alias: "白玉兰", family: "木兰科 · 木兰属", meaning: "报恩与高尚", levelRequired: 5, price: null, stageSeconds: null, source: "pool" },
  { slug: "marigold", name: "万寿菊", icon: "🌼", art: "marigold", alias: "臭菊", family: "菊科 · 万寿菊属", meaning: "健康与长寿", levelRequired: 2, price: null, stageSeconds: null, source: "pool" },
]

/** 按中文花名查找（后端 seed.name 即中文名）*/
export function findFlower(name: string | null | undefined): FlowerCatalogItem | null {
  const key = String(name || '').trim()
  if (!key) return null
  return FLOWER_CATALOG.find(f => f.name === key) || FLOWER_CATALOG.find(f => f.name.indexOf(key) >= 0 || key.indexOf(f.name) >= 0) || null
}

/** 真图路径：Vite base=./，public/flowers 构建后位于 dist/flowers */
export function flowerImage(name: string | null | undefined, stage: number): string {
  const f = findFlower(name)
  const art = f ? f.art : 'rose'
  const idx = Math.max(0, Math.min(4, Math.round(Number(stage) || 0)))
  return './flowers/' + art + '/stage_' + idx + '.jpg'
}

/** magnolia stage_4 源图是 png，单独给出回退路径 */
export function flowerImageFallback(src: string): string {
  return src.replace(/.jpg$/, '.png')
}

/** 阶段秒数→可读时长；缺席时按 crops 通用档位（20/60/120/180 分钟）推导并标注 */
export function stageReadable(name: string | null | undefined): string {
  const f = findFlower(name)
  if (!f) return '约 3 小时绽放'
  const s = f.stageSeconds
  if (!s || s.length < 5) return '约 3 小时绽放（本机目录）'
  const min = Math.round(s[4] / 60)
  return min >= 60 ? ('约 ' + Math.round(min / 60 * 10) / 10 + ' 小时绽放') : ('约 ' + min + ' 分钟绽放')
}
