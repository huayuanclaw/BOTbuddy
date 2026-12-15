// 取代 wx-server-sdk 的云数据库访问：用 MongoDB 原生驱动；
// 未配置/连不上 MongoDB 时自动回退到进程内内存集合，保证后端在无外部依赖时也能启动与冒烟测试。
// 接口兼容 handlers 实际用到的子集：find().toArray() / findOne / countDocuments /
// insertOne / updateOne / findOneAndUpdate / deleteOne。
// 注意：mongodb 仅在真正尝试连接时才 require（内存模式无需该依赖），便于无网络环境直接冒烟。

const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'
const dbName = process.env.MONGO_DB || 'botbuddy'

let _client = null
let _db = null
let _memory = false
const _mem = new Map() // name -> MemCollection

/* ── 演示态落盘（仅内存模式、仅 users）──
 * 内存集合重启即丢，会让「刚注册的账号下次打不开」被误判为登录功能坏了。
 * 这里只把 users 落一份 JSON 到 server/.data/（已 gitignore），
 * 生产接 MongoDB 后此逻辑完全不生效，不构成第二套持久化。 */
const fs = require('fs')
const path = require('path')
// 打包改造：打包态内存演示数据的落盘目录改到可写 data（env 注入），
// 避免写入只读的 asar/resources；开发态无 env → 原 server/.data，零回归。
const PERSIST_DIR = process.env.BOTBUDDY_PERSIST_DIR || path.join(__dirname, '..', '.data')
// 默认仍只落 users（桌面版零回归）。工作台 / 共享模式可用 BOTBUDDY_PERSIST_COLLS='*'
// 把全部集合落盘到可写目录，避免进程重启后配置 / 订阅 / 任务丢失。
// ⚠️ 本常量在模块顶层求值，环境变量必须在 require('./db') 之前注入。
const PERSIST_COLLS = new Set(
  String(process.env.BOTBUDDY_PERSIST_COLLS || 'users')
    .split(',').map(s => s.trim()).filter(Boolean)
)
function _shouldPersist(name) { return PERSIST_COLLS.has('*') || PERSIST_COLLS.has(name) }

function _persistSave(mc) {
  if (!_shouldPersist(mc.name)) return
  try {
    fs.mkdirSync(PERSIST_DIR, { recursive: true })
    fs.writeFileSync(path.join(PERSIST_DIR, mc.name + '.json'), JSON.stringify(Array.from(mc.docs.values()), null, 2))
  } catch (e) { console.warn('[db] 演示数据落盘失败:', (e && e.message) || e) }
}
function _persistLoad(mc) {
  if (!_shouldPersist(mc.name)) return
  try {
    const p = path.join(PERSIST_DIR, mc.name + '.json')
    if (!fs.existsSync(p)) return
    const arr = JSON.parse(fs.readFileSync(p, 'utf8'))
    if (!Array.isArray(arr)) return
    for (const d of arr) if (d && d._id) mc.docs.set(String(d._id), d)
    console.log('[db] 演示数据已恢复: ' + mc.name + ' ' + arr.length + ' 条')
  } catch (e) { console.warn('[db] 演示数据读取失败（忽略）:', (e && e.message) || e) }
}

/* ── 极简内存集合（仅实现 handlers 用到的子集）── */
function matchQuery(doc, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) {
    const cond = q[k]
    const val = doc[k]
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      for (const op in cond) {
        const cv = cond[op]
        if (op === '$gte') { if (!(val >= cv)) return false }
        else if (op === '$gt') { if (!(val > cv)) return false }
        else if (op === '$lte') { if (!(val <= cv)) return false }
        else if (op === '$ne') { if (val === cv) return false }
        else if (op === '$in') { if (cv.indexOf(val) < 0) return false }
        else if (op === '$exists') { const has = val !== undefined && val !== null; if (has !== !!cv) return false }
        else if (op === '$regex') { if (!(new RegExp(cv).test(String(val || '')))) return false }
        else return false
      }
    } else {
      if (val !== cond) return false
    }
  }
  return true
}
function applyUpdate(doc, upd) {
  for (const op in upd) {
    if (op === '$set') Object.assign(doc, upd[op])
    else if (op === '$setOnInsert') { /* 已存在时不写 */ }
    else if (op === '$inc') { for (const f in upd[op]) doc[f] = (doc[f] || 0) + upd[op][f] }
    else if (op === '$push') { for (const f in upd[op]) { doc[f] = doc[f] || []; doc[f].push(upd[op][f]) } }
    else if (op === '$unset') { for (const f in upd[op]) delete doc[f] }
  }
  return doc
}
function genId() { return 'm_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36) }

class MemCollection {
  constructor(name) { this.name = name; this.docs = new Map() }
  _clone(d) { return JSON.parse(JSON.stringify(d)) }
  async insertOne(doc) {
    const id = doc._id || genId(); const d = Object.assign({}, this._clone(doc), { _id: id })
    this.docs.set(String(id), d); _persistSave(this); return { insertedId: id, insertedCount: 1 }
  }
  async insertMany(arr) {
    let n = 0; for (const d of arr) { await this.insertOne(d); n++ } return { insertedCount: n }
  }
  async findOne(q) {
    for (const d of this.docs.values()) if (matchQuery(d, q)) return this._clone(d)
    return null
  }
  find(q) {
    const self = this
    return {
      async toArray() {
        const out = []
        for (const d of self.docs.values()) if (matchQuery(d, q)) out.push(self._clone(d))
        return out
      }
    }
  }
  async countDocuments(q) { let n = 0; for (const d of this.docs.values()) if (matchQuery(d, q)) n++; return n }
  async updateOne(q, upd, opts) {
    for (const d of this.docs.values()) {
      if (matchQuery(d, q)) { applyUpdate(d, upd); _persistSave(this); return { modifiedCount: 1, upsertedId: null } }
    }
    if (opts && opts.upsert) {
      const id = genId(); const d = Object.assign({}, (q._id ? { _id: q._id } : {}), q)
      applyUpdate(d, upd); this.docs.set(String(id), d); _persistSave(this); return { modifiedCount: 0, upsertedId: id }
    }
    return { modifiedCount: 0, upsertedId: null }
  }
  async findOneAndUpdate(q, upd, opts) {
    for (const d of this.docs.values()) {
      if (matchQuery(d, q)) { applyUpdate(d, upd); _persistSave(this); return { value: this._clone(d), ok: 1 } }
    }
    if (opts && opts.upsert) {
      const d = Object.assign({}, q); applyUpdate(d, upd)
      if (!d._id) d._id = genId()
      this.docs.set(String(d._id), d); _persistSave(this); return { value: this._clone(d), ok: 1, lastErrorObject: { upserted: d._id } }
    }
    return { value: null, ok: 1 }
  }
  async deleteOne(q) {
    for (const [k, d] of this.docs) if (matchQuery(d, q)) { this.docs.delete(k); _persistSave(this); return { deletedCount: 1 } }
    return { deletedCount: 0 }
  }
}

async function connect() {
  if (_db) return _db
  try {
    const { MongoClient } = require('mongodb')
    _client = new MongoClient(uri, { serverSelectionTimeoutMS: 1500 })
    await _client.connect()
    _db = _client.db(dbName)
    console.log('[db] MongoDB 已连接:', dbName)
  } catch (e) {
    _memory = true
    // 连不上时把「怎么起来」直接写进日志：否则只看到 ECONNREFUSED，还得自己翻文档。
    // 本机的 mongod 是免安装 zip 版（.tools/mongodb），Windows 上不支持 --fork，
    // 也没有注册系统服务（本环境 schtasks/sc 被安全策略禁用）⇒ 必须显式启动。
    console.warn('[db] 未连接 MongoDB（' + (e && e.message || e) + '）→ 使用进程内内存集合（演示/测试用，重启即丢失）')
    console.warn('[db] 本地启动方式：npm run mongo（在 server 目录；等价 node scripts/mongo.js start）')
    _db = { _memory: true }
  }
  await seedIfEmpty()
  return _db
}

function collection(name) {
  // 云端持久化（仅工作台发布包开启）：业务集合改走 workbench_docs，
  // 发布沙箱重建容器后账号 / 机器人凭据 / 订阅配置不再丢失。
  // 桌面版不设 BOTBUDDY_CLOUD_DB ⇒ 下面原有分支一行不改，零回归。
  if (String(process.env.BOTBUDDY_CLOUD_DB || '') === '1') {
    return require('./cloudDb').collection(name)
  }
  if (_memory) {
    if (!_mem.has(name)) {
      const mc = new MemCollection(name)
      _persistLoad(mc)
      _mem.set(name, mc)
    }
    return _mem.get(name)
  }
  return _db.collection(name)
}

/* ── 演示种子：仅内存模式播种，便于冒烟测试与本地演示 ── */
async function seedIfEmpty() {
  const now = Date.now() // P2：多处种子共用同一时间基准（原本只在 known_groups 块内定义）
  // 账号（与 auth/login 示例一致：bcrypt 哈希）
  // ⚠️ 用稳定的 _id='admin'，确保 JWT 的 uid 与种子数据的 ownerUserId 一致
  const users = collection('users')
  const exist = await users.findOne({ username: 'admin' })
  if (!exist) {
    const bcrypt = require('bcryptjs')
    await users.insertOne({ _id: 'admin', username: 'admin', phone: '13800000000', passwordHash: bcrypt.hashSync(process.env.DEMO_ADMIN_PASSWORD || 'admin123', 8), createdAt: new Date() })
  }
  // 机器人（{ownerUserId,botAppId} 双键隔离模型）
  const bots = collection('user_bots')
  if (!(await bots.findOne({ ownerUserId: 'admin' }))) {
    await bots.insertOne({ ownerUserId: 'admin', botAppId: 'bot_demo_1', appId: 'bot_demo_1', nickname: '养护小助手', isActive: true, isSystem: false, createdAt: new Date() })
  }
  // 已知群（group/list 数据源）
  const kg = collection('known_groups')
  if ((await kg.countDocuments({})) === 0) {
    await kg.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', groupOpenid: 'g_10001', groupId: 'g_10001', name: '祝桥生活圈', memberCount: 128, alive: true, lastActive: true, createdAt: new Date(now - 86400000 * 3) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', groupOpenid: 'g_10002', groupId: 'g_10002', name: '花园养护交流群', memberCount: 56, alive: true, lastActive: true, createdAt: new Date(now - 86400000 * 6) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', groupOpenid: 'g_10003', groupId: 'g_10003', name: '已解散测试群', memberCount: 0, alive: false, lastActive: false, createdAt: new Date(now - 86400000 * 30) }
    ])
  }
  // 订阅（subscribe/list 数据源）
  // 🚨 集合名必须是 `subscribe_sources`（= 云函数 COL_SUBSCRIBES）：若写成旧名
  //    `scheduled_subscriptions`，桌面端与小程序会各写一份、互相看不见，迁移时更难对齐。
  // 🚨 种子里的源必须**真能抓到**（uid=2 是 B站官方测试号「碧诗」，RSS 是少数派公开 Feed）：
  //    拿假 UID 当种子，用户一点「立即检查」就报错，会以为功能坏了。
  const sub = collection('subscribe_sources')
  if ((await sub.countDocuments({})) === 0) {
    const base = {
      digest: false, digestHour: 0, digestTpl: 'plain', digestDays: [], digestTitleOnly: false, digestNoUpdateNotify: false,
      pendingItems: [], pendingDigestDate: '', enabled: true,
      pushCount: 0, pushItemCount: 0, pushFailCount: 0, pushLog: [], lastPushedItemId: '',
    }
    await sub.insertMany([
      Object.assign({}, base, {
        _id: 'sub_1', ownerUserId: 'admin', botAppId: 'bot_demo_1',
        pushTargetType: 'group', pushTargetId: 'g_10001', pushTargetLabel: '祝桥生活圈',
        groupId: 'g_10001', groupName: '祝桥生活圈',
        type: 'bilibili', uid: '2', feedUrl: '', name: '碧诗', nameAuto: true,
        digest: true, digestHour: 20, digestTpl: 'card',
        createdAt: new Date(now - 86400000 * 5),
      }),
      Object.assign({}, base, {
        _id: 'sub_2', ownerUserId: 'admin', botAppId: 'bot_demo_1',
        pushTargetType: 'group', pushTargetId: 'g_10002', pushTargetLabel: '花园养护交流群',
        groupId: 'g_10002', groupName: '花园养护交流群',
        // 公众号走 RSS 地址（微信无公开文章接口，这是唯一免自建服务就能抓的形态）
        type: 'wechatMp', uid: 'https://sspai.com/feed', feedUrl: '', name: '少数派（RSS）',
        createdAt: new Date(now - 86400000 * 3),
      }),
      Object.assign({}, base, {
        _id: 'sub_3', ownerUserId: 'admin', botAppId: 'bot_demo_1',
        pushTargetType: 'channel', pushTargetId: 'c_30002', pushTargetLabel: '祝桥生活圈频道 / 养护日报',
        groupId: '', groupName: '',
        type: 'bilibili', uid: '2', feedUrl: '', name: '碧诗',
        enabled: false,
        createdAt: new Date(now - 86400000 * 1),
      })
    ])
  }
  // 关键词订阅（keyword_subscribe/* 数据源）——种子用「中国 + 新浪新闻」，该源实测可出数
  const kw = collection('keyword_subs')
  if ((await kw.countDocuments({})) === 0) {
    await kw.insertMany([
      {
        _id: 'kw_1', ownerUserId: 'admin', botAppId: 'bot_demo_1',
        groupOpenid: 'g_10001', channelId: '', userOpenid: '', c2cAll: false, userName: '演示成员',
        keywords: ['中国'], sources: ['sina_news'], pushTo: 'group', style: 'list', cron: '', enabled: true,
        createdAt: new Date(now - 86400000 * 2), updateTime: new Date(now - 86400000 * 2),
      }
    ])
  }
  // 早报配置（daily_report2/* 数据源）
  const dcfg = collection('daily_report_cfg')
  if ((await dcfg.countDocuments({})) === 0) {
    await dcfg.insertOne({
      _id: 'dcfg_1', ownerUserId: 'admin', botAppId: 'bot_demo_1', groupId: 'g_10001', groupName: '祝桥生活圈',
      enabled: true, lastSent: {}, createdAt: new Date(now - 86400000 * 7), updateTime: new Date(now),
      periods: [{
        key: 'morning', name: '早安版', icon: '🌅', time: '08:00', enabled: true,
        modules: ['date', 'weather', 'quote', 'news', 'dailyflower', 'countdown'],
        template: 'cute', city: '上海', customText: '',
      }],
    })
  }
  // ── P2 种子：频道 / 子频道（channel/list）──
  const chans = collection('known_channels')
  if ((await chans.countDocuments({})) === 0) {
    await chans.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'g_20001', name: '祝桥生活圈频道', type: 'guild', guildId: '', guildName: '', _syncAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'c_30001', name: '综合闲聊', type: '10007', typeName: '子频道', guildId: 'g_20001', guildName: '祝桥生活圈频道', _syncAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'c_30002', name: '养护日报', type: '10007', typeName: '子频道', guildId: 'g_20001', guildName: '祝桥生活圈频道', _syncAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'c_30003', name: '语音房', type: '2', typeName: '语音', guildId: 'g_20001', guildName: '祝桥生活圈频道', _syncAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'g_20002', name: '花园养护研习社', type: 'guild', guildId: '', guildName: '', _syncAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'c_30004', name: '每日一花', type: '10007', typeName: '子频道', guildId: 'g_20002', guildName: '花园养护研习社', _syncAt: new Date(now) }
    ])
  }
  // ── P2 种子：论坛帖子（channel/post_op thread_list）──
  const threads = collection('forum_threads')
  if ((await threads.countDocuments({})) === 0) {
    await threads.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', threadId: 'th_1', channelId: 'c_30001', title: '【置顶】频道使用须知', authorId: 'u_admin', nickname: '管理员', content: '欢迎来到频道，发帖前请先阅读规则。', dateTime: new Date(now - 86400000 * 2).toISOString(), createdAt: new Date(now - 86400000 * 2) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', threadId: 'th_2', channelId: 'c_30001', title: '十一月养护日历分享', authorId: 'u_1001', nickname: '绿萝', content: '整理了本月浇水与施肥节奏，欢迎大家补充。', dateTime: new Date(now - 3600000 * 5).toISOString(), createdAt: new Date(now - 3600000 * 5) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', threadId: 'th_3', channelId: 'c_30002', title: '今日养护日报 11-04', authorId: 'u_bot', nickname: '养护小助手', content: '晴，18~24℃，适宜浇水。', dateTime: new Date(now - 3600000).toISOString(), createdAt: new Date(now - 3600000) }
    ])
  }
  // ── P2 种子：频道接口权限（channel/perm_op api_perm_list）──
  const perms = collection('channel_permissions')
  if ((await perms.countDocuments({})) === 0) {
    await perms.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', guildId: 'g_20001', path: '/guilds/{guild_id}/members', method: 'GET', desc: '获取频道成员', status: 'granted', note: '' },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', guildId: 'g_20001', path: '/channels/{channel_id}/threads', method: 'GET', desc: '获取论坛帖子', status: 'granted', note: '' },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', guildId: 'g_20001', path: '/guilds/{guild_id}/announces', method: 'POST', desc: '创建频道公告', status: 'not_open', note: '平台未向本应用开放（应用级，无法自助开通）' },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', guildId: 'g_20001', path: '/channels/{channel_id}/messages', method: 'POST', desc: '频道主动消息', status: 'pending', note: '11253：需确认应用级/频道级权限' }
    ])
  }
  // ── P2 种子：单聊历史（c2c/history + c2c/inbox）──
  const c2c = collection('c2c_history')
  if ((await c2c.countDocuments({})) === 0) {
    const oid1 = '15E9DEECA1B2C3D4'
    const oid2 = 'A7F3B2C19D8E6F05'
    await c2c.insertMany([
      { _id: 'h_1', ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'h_1', direction: 'in', fromOpenid: oid1, nickname: '小园', msgType: 'text', content: '今天的养护提醒怎么没收到？', receiveTime: new Date(now - 3600000 * 2).toISOString(), _createTime: new Date(now - 3600000 * 2), status: 'received' },
      { _id: 'h_2', ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'h_2', direction: 'out', targetOpenid: oid1, nickname: '小园', msgType: 'text', content: '已为你重新开启订阅，明早 8:00 会推送～', sendTime: new Date(now - 3600000 * 1.5).toISOString(), _createTime: new Date(now - 3600000 * 1.5), status: 'sent', messageId: 'msg_out_1', recallableUntil: new Date(now - 3600000 * 1.5 + 120000) },
      { _id: 'h_3', ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'h_3', direction: 'in', fromOpenid: oid2, nickname: '阿丁', msgType: 'text', content: '怎么绑定自己的机器人？', receiveTime: new Date(now - 3600000 * 20).toISOString(), _createTime: new Date(now - 3600000 * 20), status: 'received' },
      { _id: 'h_4', ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'h_4', direction: 'out', targetOpenid: oid2, nickname: '阿丁', msgType: 'markdown', content: '**绑定步骤**：打开「我的机器人」→ 填入 AppID 与 Secret', sendTime: new Date(now - 3600000 * 19).toISOString(), _createTime: new Date(now - 3600000 * 19), status: 'sent', messageId: 'msg_out_2', recallableUntil: new Date(now - 3600000 * 19 + 120000) }
    ])
  }
  // ── P2 种子：定时推送任务（task/list，频道 push Tab 用）──
  const tasks = collection('scheduled_tasks')
  if ((await tasks.countDocuments({})) === 0) {
    await tasks.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'task_1', name: '每日养护日报', hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5, 6, 0], content: '今日养护日报已生成，请查看群公告。', enabled: true, source: { type: 'dailyReport', label: '每日早报', modules: ['weather', 'care', 'tip'], template: 'simple' }, targetGroups: ['g_10001'], targetC2C: [], targetChannels: ['c_30002'], channelLabels: { c_30002: '祝桥生活圈频道 / 养护日报' }, retryCount: 1, runCount: 12, successCount: 11, failCount: 1, lastRunAt: new Date(now - 3600000 * 3), createdAt: new Date(now - 86400000 * 7) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'task_2', name: '午间花语', hour: 12, minute: 30, weekdays: [1, 3, 5], content: '午间花语：今日宜静心，勿忘给阳台的花浇一杯水。', enabled: true, source: { type: 'text', content: '午间花语：今日宜静心，勿忘给阳台的花浇一杯水。' }, targetGroups: ['g_10001', 'g_10002'], targetC2C: [], targetChannels: [], channelLabels: {}, retryCount: 0, runCount: 6, successCount: 6, failCount: 0, lastRunAt: new Date(now - 7200000), createdAt: new Date(now - 86400000 * 5) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'task_3', name: '周末互动提醒', hour: 20, minute: 0, weekdays: [6, 0], content: '周末活动开始啦，回复「参加」即可报名。', enabled: false, source: { type: 'text', content: '周末活动开始啦，回复「参加」即可报名。' }, targetGroups: [], targetC2C: [], targetChannels: ['c_30001'], channelLabels: { c_30001: '祝桥生活圈频道 / 综合闲聊' }, retryCount: 2, runCount: 2, successCount: 1, failCount: 1, lastRunAt: new Date(now - 86400000 * 2), createdAt: new Date(now - 86400000 * 3) }
    ])
  }
  // ── P2 种子：今日日程（channel/schedule_op today_list）──
  const sched = collection('channel_schedule')
  if ((await sched.countDocuments({})) === 0) {
    await sched.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'sc_1', channelId: 'c_30002', title: '08:00 每日养护日报', hour: 8, minute: 0, status: 'done', createdAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'sc_2', channelId: 'c_30001', title: '12:30 午间花语', hour: 12, minute: 30, status: 'pending', createdAt: new Date(now) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'sc_3', channelId: 'c_30004', title: '20:00 每日一花', hour: 20, minute: 0, status: 'pending', createdAt: new Date(now) }
    ])
  }
  // ── P2 种子：精华消息（channel/pin_op list）──
  const pins = collection('channel_pins')
  if ((await pins.countDocuments({})) === 0) {
    await pins.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'msg_pin_1', channelId: 'c_30001', messageId: 'msg_pin_1', content: '欢迎来到频道，请先阅读置顶公告', createdAt: new Date(now - 86400000 * 10) }
    ])
  }

  /* ═════════════ P3 种子：control / commands / settings / profile / plugins ═════════════ */

  // 机器人绑定：补齐 mybot/list 所需字段。
  // 注意：botAppId 是内部隔离键（P1/P2 全部数据都挂在 bot_demo_1 上，不可改）；
  //       appId 才是 QQ 开放平台 AppID，必须是 8~12 位纯数字（对齐真实 handleMyBotList 的 VALID_APPID 校验）。
  await bots.updateOne(
    { ownerUserId: 'admin', botAppId: 'bot_demo_1' },
    { $set: { appId: '1903407841', appSecret: 'demo_secret_for_local_only', environment: 'production', status: 'online', lastVerifiedAt: new Date(now - 3600000), lastError: '' } }
  )
  // 另一用户的机器人：用于冒烟验证「切换/删除他人机器人必须被拒绝」（越权门控）。
  // 🚨 仅内存演示模式播种：真实 MongoDB 里它是 owner 不存在的孤儿数据，会污染
  //    平台统计（注册机器人数虚高）并在每次后端重启时被重新写回。2026-11-30 修。
  if (_memory && !(await bots.findOne({ ownerUserId: 'other', appId: '1903407842' }))) {
    await bots.insertOne({ ownerUserId: 'other', botAppId: 'bot_other_1', appId: '1903407842', appSecret: 'other_secret', nickname: '他人机器人', environment: 'production', status: 'offline', isActive: true, createdAt: new Date(now - 86400000 * 2) })
  }

  // 控制面板：暂停标志 + 运行日志（含 ERROR，供 log/errors 窗口过滤）
  const ctl = collection('bot_control')
  if (!(await ctl.findOne({ _id: 'pause_flag' }))) {
    await ctl.insertOne({ _id: 'pause_flag', paused: false, resumedAt: new Date(now - 86400000) })
  }
  const logs = collection('bot_logs')
  if ((await logs.countDocuments({})) === 0) {
    await logs.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', level: 'INFO', action: 'webhook', message: '收到群消息事件', _createTime: new Date(now - 3600000 * 3) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', level: 'INFO', action: 'scheduler', message: '每日养护日报已投递', _createTime: new Date(now - 3600000 * 2) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', level: 'ERROR', action: 'qq_api', message: '凭证刷新超时（已自动重试成功）', _createTime: new Date(now - 600000) },
      // 「他人日志」仅内存演示模式需要：用于验证 admin 视角不串号；真实库里它是孤儿日志。
      ...(_memory ? [{ ownerUserId: 'other', botAppId: 'bot_other_1', level: 'ERROR', action: 'webhook', message: '他人日志·不应出现在 admin 视角', _createTime: new Date(now - 300000) }] : [])
    ])
  }

  // 配置：核心 YAML（config/read）+ 按机器人隔离的 Intents
  const cfg = collection('bot_config')
  if ((await cfg.countDocuments({})) === 0) {
    await cfg.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'core_config', yamlContent: '# BOTbuddy 自托管配置\nbot:\n  name: 养护小助手\n  mode: cloud\n', envFile: '', prodYamlContent: '', _source: 'db', _updateTime: new Date(now - 86400000) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'intents_config', scopeType: 'intents_config', intents: { GUILDS: true, GUILD_MEMBERS: true, GROUP_AT_MESSAGE_CREATE: true, C2C_MESSAGE_CREATE: false }, rawValue: 0, _updateTime: new Date(now - 86400000) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'modules_override', moduleEnabled: { group: true, subscribe: true, channel: true, media: true }, _updateTime: new Date(now - 86400000) }
    ])
  }

  // 自定义命令 / 关键词 / MD 模板
  const cmds = collection('custom_commands')
  if ((await cmds.countDocuments({})) === 0) {
    await cmds.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'cmd_1', name: '今日花语', aliases: ['花语'], description: '推送今日花语', module: 'custom', reply: '🌸 今日花语：向阳而生', usage: '/花语', adminLevel: 0, enabled: true, isCustom: true, createdAt: new Date(now - 86400000 * 4) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'cmd_2', name: '养护日历', aliases: [], description: '本月养护安排', module: 'garden', reply: '11 月：控水、停肥、防霜冻', usage: '/养护日历', adminLevel: 0, enabled: false, isCustom: true, createdAt: new Date(now - 86400000 * 2) }
    ])
  }
  const kws = collection('keywords')
  if ((await kws.countDocuments({})) === 0) {
    await kws.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'kw_1', pattern: '浇水', reply: '请查看「养护面板」的浇水提醒～', isRegex: false, enabled: true, createdAt: new Date(now - 86400000 * 3) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'kw_2', pattern: '^帮助$', reply: '可用命令见 /menu', isRegex: true, enabled: true, createdAt: new Date(now - 86400000) }
    ])
  }
  const tpls = collection('md_templates')
  if ((await tpls.countDocuments({})) === 0) {
    await tpls.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'tpl_1', slot: 'dailyReport', name: '养护日报模板', content: '## {{date}} 养护日报\n{{weather}}，适宜 {{action}}', createdAt: new Date(now - 86400000 * 5) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'tpl_2', slot: 'welcome', name: '入群欢迎', content: '欢迎 {{nickname}} 加入！', createdAt: new Date(now - 86400000 * 2) }
    ])
  }

  // 插片启用状态 / 第三方插件
  const slice = collection('slice_enabled')
  if ((await slice.countDocuments({})) === 0) {
    await slice.insertOne({ ownerUserId: 'admin', botAppId: 'bot_demo_1', appId: '1903407841', enabled: { group: true, subscribe: true, channel: true, media: false, games: false }, _updateTime: new Date(now - 86400000) })
  }
  const plugins = collection('plugins')
  if ((await plugins.countDocuments({})) === 0) {
    await plugins.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', _id: 'pl_1', id: 'weather-query', name: '天气查询', category: '工具', description: '查询指定城市天气', enabled: true, commandCount: 2, commands: [{ name: '天气', desc: '查天气' }, { name: '未来天气', desc: '三日预报' }], manifest: { id: 'weather-query', version: '1.0.0' }, createdAt: new Date(now - 86400000 * 6) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', _id: 'pl_2', id: 'plant-diary', name: '养护日记', category: '花园', description: '记录每日养护', enabled: false, commandCount: 1, commands: [{ name: '日记', desc: '写日记' }], manifest: { id: 'plant-diary', version: '0.9.2' }, createdAt: new Date(now - 86400000 * 3) }
    ])
  }

  // 个人通知（含一条面向全体）
  const notes = collection('user_notifications')
  if ((await notes.countDocuments({})) === 0) {
    await notes.insertMany([
      { ownerUserId: 'admin', userId: 'admin', id: 'nt_1', title: '机器人凭证已刷新', content: 'Access Token 自动刷新成功', read: false, type: 'system', createdAt: new Date(now - 3600000 * 2) },
      { ownerUserId: 'admin', userId: 'admin', id: 'nt_2', title: '订阅推送已完成', content: '今日 08:00 养护日报已投递至 2 个群', read: true, type: 'task', createdAt: new Date(now - 86400000) },
      { ownerUserId: '_all', userId: '_all', id: 'nt_3', title: '系统维护通知', content: '本周日 02:00-03:00 例行维护', read: false, type: 'system', createdAt: new Date(now - 3600000 * 6) }
    ])
  }

  // ── P4 种子：违禁词规则（wordfilter/list）──
  const wfs = collection('word_filters')
  if ((await wfs.countDocuments({})) === 0) {
    await wfs.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wf_1', word: '加微信', matchType: 'fuzzy', action: 'mute', priority: 10, muteDuration: 600, combo: [], groupId: '', enabled: true, hits: 12, createdAt: new Date(now - 86400000 * 9) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wf_2', word: '代开发票', matchType: 'exact', action: 'kick', priority: 20, muteDuration: 0, combo: [], groupId: '', enabled: true, hits: 3, createdAt: new Date(now - 86400000 * 8) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wf_3', word: '免费领', matchType: 'fuzzy', action: 'recall', priority: 5, muteDuration: 0, combo: [], groupId: 'g_10001', enabled: true, hits: 7, createdAt: new Date(now - 86400000 * 6) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wf_4', word: '刷单', matchType: 'combo', action: 'warn', priority: 0, muteDuration: 0, combo: ['刷', '单'], groupId: '', enabled: false, hits: 0, createdAt: new Date(now - 86400000 * 4) }
    ])
  }
  // ── P4 种子：违禁词命中日志（wordfilter/stats + logs 的数据源）──
  const wfl = collection('word_filter_logs')
  if ((await wfl.countDocuments({})) === 0) {
    await wfl.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wfl_1', word: '加微信', action: 'mute', groupId: 'g_10001', userId: 'u_2001', nickname: '路过的风', maskText: '大家**我', _createTime: new Date(now - 3600000 * 2) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wfl_2', word: '加微信', action: 'mute', groupId: 'g_10002', userId: 'u_2002', nickname: '阿绿', maskText: '私聊**', _createTime: new Date(now - 3600000 * 6) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wfl_3', word: '代开发票', action: 'kick', groupId: 'g_10001', userId: 'u_2003', nickname: '某某', maskText: '**，量大从优', _createTime: new Date(now - 86400000) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wfl_4', word: '免费领', action: 'recall', groupId: 'g_10001', userId: 'u_2001', nickname: '路过的风', maskText: '**花盆活动', _createTime: new Date(now - 86400000 * 2) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'wfl_5', word: '加微信', action: 'mute', groupId: 'g_10001', userId: 'u_2004', nickname: '园丁小王', maskText: '有意**', _createTime: new Date(now - 86400000 * 3) }
    ])
  }
  // ── P4 种子：任务执行日志（task/logs + logStats 的数据源）──
  const tlogs = collection('task_logs')
  if ((await tlogs.countDocuments({})) === 0) {
    await tlogs.insertMany([
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'tlog_1', taskId: 'task_1', taskName: '每日养护日报', trigger: 'cron', targetGroups: ['g_10001'], targetC2C: [], results: [{ type: 'group', id: 'g_10001', ok: true, configured: false, reason: 'MOCK 模式：返回演示数据，未真正调用 QQ 接口' }], successCount: 1, failCount: 0, durationMs: 320, _createTime: new Date(now - 3600000 * 3) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'tlog_2', taskId: 'task_2', taskName: '午间花语', trigger: 'manual', targetGroups: ['g_10001', 'g_10002'], targetC2C: [], results: [{ type: 'group', id: 'g_10001', ok: true, configured: false, reason: 'MOCK 模式' }, { type: 'group', id: 'g_10002', ok: true, configured: false, reason: 'MOCK 模式' }], successCount: 2, failCount: 0, durationMs: 480, _createTime: new Date(now - 7200000) },
      { ownerUserId: 'admin', botAppId: 'bot_demo_1', id: 'tlog_3', taskId: 'task_3', taskName: '周末互动提醒', trigger: 'cron', targetGroups: [], targetC2C: [], targetChannels: ['c_30001'], results: [{ type: 'channel', id: 'c_30001', ok: false, configured: false, reason: '子频道发送需要频道权限' }], successCount: 0, failCount: 1, durationMs: 210, _createTime: new Date(now - 86400000 * 2) }
    ])
  }
  // ── P4 种子：群菜单 + 指令面板（menu/query、panel/list 的数据源）──
  const bcfg = collection('bot_config')
  if (!(await bcfg.findOne({ ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'menu' }))) {
    await bcfg.insertOne({
      ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'menu', _updateTime: new Date(now),
      buttons: [
        { type: 'send_message', name: '🌿我的花园', send_message: '/菜单 我的花园' },
        { type: 'send_message', name: '🌻花园游戏', send_message: '/菜单 花园游戏' },
        { type: 'menu', name: '📋更多', sub_menu_items: [
          { type: 'send_message', name: '⏰我的签到', send_message: '/签到' },
          { type: 'send_message', name: '🆔我的ID', send_message: '/我的id' },
          { type: 'send_message', name: '🌸花卉分类', send_message: '/花卉分类' }
        ] }
      ]
    })
  }
  if (!(await bcfg.findOne({ ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'panel_group' }))) {
    await bcfg.insertOne({
      ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'panel_group', scene: 'group', _updateTime: new Date(now),
      panels: [
        { id: 'pn_1', type: 'command', name: '菜单 我的花园', desc: '查看我的花园', command: '/菜单 我的花园', url: '' },
        { id: 'pn_2', type: 'command', name: '签到', desc: '每日签到领水滴', command: '/签到', url: '' },
        { id: 'pn_3', type: 'command', name: '花卉分类', desc: '浏览花卉分类', command: '/花卉分类', url: '' }
      ]
    })
  }
  // ── P4 种子：服务开关（services/list）──
  if (!(await bcfg.findOne({ ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'services' }))) {
    await bcfg.insertOne({
      ownerUserId: 'admin', botAppId: 'bot_demo_1', type: 'services', _updateTime: new Date(now),
      enabled: { group: true, subscribe: true, channel: true, media: true, c2c: true, tasks: true, wordfilter: true, menu: true, ai: false }
    })
  }
}

module.exports = { connect, db: () => _db, isMemory: () => _memory, collection, MemCollection }
