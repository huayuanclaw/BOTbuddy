/**
 * 文件夹插件的「外部数据源凭据」唯一真源（按 {ownerUserId, botAppId} 双键隔离）。
 *
 * 与 serviceKeys.js 的关系：service_keys 是与小程序 pages/ai 的 SERVICE_CARDS
 * 逐字对齐的三张既有服务卡，字段契约被 verify-service-keys.js 锁死，不能往里塞新字段。
 * 在线插件的凭据另起 plugin_credentials 集合，互不覆盖、互不回退。
 *
 * 铁律：
 *  ① 归属只按 {ownerUserId, botAppId}，缺 botAppId 一律空数据集，不回退环境变量；
 *  ② 明文绝不回传：对外只给 hasValue / mask / length；
 *  ③ 留空 = 不修改；只有显式 clear 才清空，防止前端把已存 Key 冲掉；
 *  ④ 严格白名单：只接受 CREDENTIALS 声明过的 key，未知字段直接报错；
 *  ⑤ DB 故障降级内存 Map 但不假装已持久化，persisted:false 逐字回给前端；
 *  ⑥ 凭据只由主程序注入 HTTP 请求，插件拿不到明文（见 pluginRuntime.makeRequestJson）。
 */
'use strict'

const COLLECTION = 'plugin_credentials'

const CREDENTIALS = [
  {
    key: 'showapiAppKey', label: 'ShowAPI AppKey', secret: true,
    hint: '在 www.showapi.com 控制台 → 我的应用 里查看；菜谱大全 1164 三接入点（1164-1 详情 / 1164-2 分类 / 1164-4 关键词检索）、新闻 109 四接入点（109-34 频道 / 109-35 关键词 / 109-36 发布时间 / 109-37 热搜）、健康知识 90 三接入点（90-86 分类 / 90-87 关键词检索 / 90-88 单条详情，官方每日 12:20 更新）、周公解梦 1601-2（一级菜单下设二级菜单可输入任意梦境内容 / 关键词检索与 page 真分页，不再发固定示例）、疾病查询 546 三接入点（546-1 疾病科目 / 546-2 关键字或按 typeId 检索 / 546-3 疾病明细，一级菜单下设二级菜单可输入任意病名 / 科目 id / 疾病 id，官方 page 真分页，不再发固定示例「高血压的症状」）、热搜 3628、唐诗宋词元曲 1620 三接入点（1620-3 朝代列表 / 1620-4 人名或朝代查诗人 / 1620-5 名称查诗词，一级菜单下设二级菜单可输入任意诗名 / 人名 / 朝代，官方 page 真分页，不再发固定示例「静夜思」）、黄历 856 三接入点（856-2 黄历 / 856-3 十二时辰吉时 / 856-4 吉神凶煞，一级菜单下设二级菜单可输入任意日期，一日全览真调三路径，官方 ymd 均 in:query，不再发固定查询「黄历」）、号码吉凶 1617 五接入点（1617-1 手机号 / 1617-2 车牌号 / 1617-3 QQ号 / 1617-4 公司名 / 1617-5 姓名打分，一级菜单下设二级菜单可输入任意测算对象）、星座运势 872-1、星座配对 872-2 均为免费接口，十五者注册后默认可调用，且鉴权完全一致（query 参数 appKey），填一次即可十五用；2026-11-15 核查：插件中心全部 15 个在线插件都只读本字段，共用同一把 AppKey，不存在第二把凭据；2026-11-14 新增：藏头诗生成 950-1（num/type/yayuntype/key 四参数，输入关键字出藏头 / 藏尾 / 五言 / 七言）同样共用本 AppKey，无需另填、无需 appSecret；2026-11-14 新增：毒鸡汤 2784-1（官方零业务参数、不可按主题，场景词只是打卡引导标签）同样共用本 AppKey；2026-11-14 新增：生肖运势 2219-1（sx / needTomorrow / needMonth 三参数全部 in:query，桃花事业财运是返回字段而非请求参数）同样共用本 AppKey；2026-11-14 新增：网络搜索热词排行 313（313-1 零参数分类查询 / 313-2 的 tab / category / country 三参数在 POST 表单体，官方每日更新两次、未公布完整 tab 清单）同样共用本 AppKey，与既有热搜 3628-1 是两套不同接口',
    consumer: 'recipe-showapi（菜谱大全 1164-1 / 1164-2 / 1164-4）、news-showapi（新闻 109-34 / 109-35 / 109-36 / 109-37）、health-showapi（健康知识 90-86 分类 / 90-87 关键词检索与 tid 类目浏览 / 90-88 单条详情 / 每日 12:20 更新 / 二级菜单）、dream-showapi（周公解梦 1601-2）、disease-showapi（疾病查询 546-1 / 546-2 / 546-3）、hotsearch-showapi（热搜 3628-1）、poetry-showapi（唐诗宋词元曲 1620-3 / 1620-4 / 1620-5）、lunar-showapi（黄历 856-2）、number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）、horoscope-showapi（星座运势 872-1）、horoscope-pairing-showapi（星座配对 872-2）；dream-showapi 已升级为一级菜单下二级菜单（解梦 / 梦见 / 梦到 三个 enter:false 前缀 + 官方 page 真分页）；poetry-showapi 已升级为一级菜单下二级菜单（查诗 / 找诗人 / 朝代 三个 enter:false 前缀 + 任意诗名 / 人名 / 朝代 + 官方 page 真分页 + note 标签原样保留 + 1800 截取保免责声明）；disease-showapi 已升级为一级菜单下二级菜单（查疾病 / 疾病科室 / 疾病详情 三个 enter:false 前缀 + 任意病名 + 官方 page 真分页 + 546-1 科目 typeId 真联动 546-2 + 1800 截取保医疗免责声明）；lunar-showapi 已升级为一级菜单下二级菜单（查黄历 / 查吉时 / 吉神凶煞 三个 enter:false 前缀 + 任意日期 + 一日全览真调 856-2 / 856-3 / 856-4 + ymd 按官方 in:query 传参 + 未识别上游字段原样保留 + 1800 截取保民俗免责声明）；acrostic-showapi（藏头诗生成 950-1）共用同一 showapiAppKey，未新增任何凭据字段或服务卡；poison-soup-showapi（毒鸡汤 2784-1）同样共用同一 showapiAppKey，未新增任何凭据字段或服务卡；zodiac-horoscope-showapi（生肖运势 2219-1）同样共用同一 showapiAppKey，未新增任何凭据字段或服务卡；hotwords-showapi（网络搜索热词排行 313-1 / 313-2）同样共用同一 showapiAppKey，未新增任何凭据字段或服务卡，与 hotsearch-showapi（热搜 3628-1）并存不冲突'
  }
]

const BY_KEY = {}
for (const c of CREDENTIALS) BY_KEY[c.key] = c
const ALL_KEYS = CREDENTIALS.map(c => c.key)

// DB 故障时的进程内兜底，键 = ownerUserId + '|' + botAppId。
const MEMORY = new Map()

function collOf(src) {
  return name => (typeof src === 'function' ? src(name) : src.collection(name))
}

function maskKey(s) {
  const str = String(s || '')
  if (!str) return ''
  if (str.length <= 8) return '****'
  return str.slice(0, 4) + '****' + str.slice(-4)
}

function memKey(ctx) {
  const c = ctx || {}
  return String(c.uid || c.ownerUserId || '') + '|' + String(c.botAppId || '')
}

function queryOf(ctx) {
  const c = ctx || {}
  const q = { botAppId: String(c.botAppId || '') }
  if (c.uid || c.ownerUserId) q.ownerUserId = String(c.uid || c.ownerUserId || '')
  return q
}

/** 读取原始记录（含明文，仅服务端内部使用）。缺 botAppId 直接返回 null。 */
async function read(db, ctx) {
  if (!(ctx && ctx.botAppId)) return null
  try {
    const row = await collOf(db)(COLLECTION).findOne(queryOf(ctx))
    if (row) return row
  } catch (e) { /* 落到内存兜底 */ }
  return MEMORY.get(memKey(ctx)) || null
}

/** 只回掩码与状态，绝不把明文送进渲染层。 */
function publicView(row, ctx) {
  const c = ctx || {}
  const values = (row && row.values) || {}
  const fields = CREDENTIALS.map(f => {
    const raw = String(values[f.key] || '')
    return {
      key: f.key, label: f.label, hint: f.hint, consumer: f.consumer,
      secret: !!f.secret, hasValue: !!raw, mask: f.secret ? maskKey(raw) : '',
      length: raw.length
    }
  })
  return {
    botAppId: String(c.botAppId || ''),
    needBot: !(c && c.botAppId),
    fields,
    configured: fields.every(f => !f.secret || f.hasValue)
  }
}

/**
 * 合并保存：留空不修改，显式 clear 才清空。
 * @returns {{error:string}|{row:object,changed:string[],cleared:string[],persisted:boolean}}
 */
async function save(db, ctx, payload) {
  if (!(ctx && ctx.botAppId)) return { error: '未绑定激活机器人，无法保存插件凭据' }
  const p = payload || {}
  const values = (p.values && typeof p.values === 'object') ? p.values : {}
  const clear = Array.isArray(p.clear) ? p.clear.map(String) : []
  for (const k of Object.keys(values)) if (!BY_KEY[k]) return { error: '未知凭据字段：' + k }
  for (const k of clear) if (!BY_KEY[k]) return { error: '清空字段「' + k + '」不在白名单内' }

  const old = await read(db, ctx)
  const next = Object.assign({}, (old && old.values) || {})
  const changed = [], cleared = []
  for (const f of CREDENTIALS) {
    if (Object.prototype.hasOwnProperty.call(values, f.key)) {
      const v = String(values[f.key] == null ? '' : values[f.key]).trim().slice(0, 256)
      if (v) { if (next[f.key] !== v) changed.push(f.key); next[f.key] = v }
    }
  }
  for (const k of clear) {
    if (next[k]) cleared.push(k)
    delete next[k]
  }

  const now = new Date()
  const row = Object.assign({}, old || {}, {
    ownerUserId: String(ctx.uid || ctx.ownerUserId || ''),
    botAppId: String(ctx.botAppId || ''),
    type: COLLECTION, values: next, _updateTime: now
  })
  let persisted = false
  try {
    const c = collOf(db)(COLLECTION)
    const q = queryOf(ctx)
    if (old && old._id) await c.updateOne(q, { $set: { values: next, _updateTime: now } })
    else {
      row._id = 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      row._createTime = now
      await c.insertOne(row)
    }
    persisted = true
  } catch (e) {
    MEMORY.set(memKey(ctx), row)
  }
  return { row, changed, cleared, persisted }
}

/** 供受控 HTTP 通道读取：缺归属 / 缺字段 / 未知字段一律返回空串，调用方 fail-closed。 */
async function valueFor(db, ctx, name) {
  if (!BY_KEY[name]) return ''
  const row = await read(db, ctx)
  return String((row && row.values && row.values[name]) || '')
}

module.exports = {
  COLLECTION, CREDENTIALS, BY_KEY, ALL_KEYS,
  maskKey, read, publicView, save, valueFor
}
