'use strict'
// 打包快照导出：把当前 MongoDB 的「业务配置」导出成首次启动种子包。
// ---------------------------------------------------------------------------
// 用途：换电脑安装后开箱即用——账号 / 机器人配置（含 AppSecret）/ 订阅 / 定时任务 /
// 命令库 / 群登记等使用习惯随包迁移，登录即可见，不必重新配置。
// 铁律：
//   ① 只导业务配置，历史消息 / 日志 / 缓存类大表一律剔除（体积 + 隐私）。
//   ② 保留 passwordHash 与 appSecret（用户已确认「内置快照」用于本人换机迁移），
//      因此种子包属敏感文件：只随安装包进 userData，禁止提交仓库 / 对外分发。
//   ③ BSON 类型（ObjectId / Date / Binary / Long）转成可 JSON 化的标记，导入端还原；
//      不丢类型，避免机器人配置里的嵌套字段被 JSON.stringify 改写。
//   ④ 导出只读：不改、不删源库任何文档。
//
// 运行：node scripts/export-packaged-seed.js
const fs = require('fs')
const path = require('path')
const { MongoClient } = require(path.join(__dirname, '..', 'server', 'node_modules', 'mongodb'))

const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, 'desktop', 'assets', 'seed-data.json')
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'
const DB_NAME = process.env.MONGO_DB || 'botbuddy'

// 必须随包迁移的业务配置（决定「使用习惯」）
const INCLUDE = [
  'users', 'user_bots', 'known_groups', 'known_channels',
  'subscribe_sources', 'keyword_subs', 'scheduled_tasks', 'task_drafts',
  'custom_commands', 'plugins', 'plugin_credentials', 'service_keys',
  'bot_config', 'bot_control', 'bot_modules', 'bot_module_templates',
  'md_templates', 'ai_config', 'points_config', 'points_accounts', 'userPoints',
  'group_tool_configs', 'group_tool_states', 'word_filters', 'linkParserConfigs',
  'daily_report_cfg', 'channel_permissions', 'channel_schedule', 'channel_pins',
  'community_locations', 'slice_enabled', 'keywords', 'broadcast_groups',
  'garden_runtime_state', 'checkinConfigs', 'checkinProfiles'
]

// 显式排除（即使将来有人误加进 INCLUDE 也挡住）
const EXCLUDE = /^(c2c_history|c2c_messages|group_messages|channel_messages|webhook_events|bot_logs|ai_logs|task_logs|daily_report_logs|scheduler_runs|group_tool_logs|linkParseLogs|fortune_logs|interaction_logs|welcome_logs|word_filter_logs|song_search_cache|token_revocations|forum_threads|.*_cache)$/

function bson(v) {
  if (v === null || v === undefined) return v
  if (v instanceof Date) return { $date: v.getTime() }
  if (v && v._bsontype === 'ObjectId') return { $oid: String(v) }
  if (v && v._bsontype === 'Binary') return { $binary: Buffer.from(v.buffer || v.value).toString('base64') }
  if (v && v._bsontype === 'Long') return { $long: String(v.toString()) }
  if (Array.isArray(v)) return v.map(bson)
  if (typeof v === 'object') {
    const o = {}
    for (const k of Object.keys(v)) o[k] = bson(v[k])
    return o
  }
  return v
}

;(async () => {
  const c = new MongoClient(MONGO_URI)
  await c.connect()
  const db = c.db(DB_NAME)
  const data = {}
  let total = 0
  for (const name of INCLUDE) {
    if (EXCLUDE.test(name)) continue
    const rows = await db.collection(name).find({}).toArray()
    data[name] = rows.map(bson)
    total += rows.length
  }
  await c.close()
  const payload = {
    format: 'botbuddy-seed/1',
    exportedAt: new Date().toISOString(),
    sourceDb: DB_NAME,
    collections: data,
    count: total
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(payload), 'utf8')
  const stat = fs.statSync(OUT)
  console.log(JSON.stringify({
    ok: true, out: path.relative(ROOT, OUT), collections: Object.keys(data).length,
    documents: total, bytes: stat.size, kb: Math.round(stat.size / 1024)
  }, null, 2))
})().catch((e) => { console.error('导出失败：', e && e.message); process.exit(1) })
