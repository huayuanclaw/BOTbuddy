'use strict'
// 打包快照首次导入：把随包的业务配置种子写进新机器的 MongoDB。
// ---------------------------------------------------------------------------
// 为什么单独成模块：db.connect() 会先跑 seedIfEmpty() 播演示 admin / bot_demo_1，
// 导入必须发生在其后（用真实账号覆盖），又必须在 API 监听之前完成，
// 否则用户第一次打开窗口会短暂看到演示数据再跳变。
//
// 铁律：
//   ① 只在打包态（BOTBUDDY_PACKAGED=1）且种子文件存在时尝试，开发态零影响。
//   ② 幂等：以 data 目录下的 marker 判断，导过一次永不再导，绝不覆盖用户后续修改。
//   ③ 目标库已有用户数据时跳过（marker 丢失但库非空 = 用户已用过），不制造重复。
//   ④ BSON 标记还原（$date/$oid/$binary/$long），与 export-packaged-seed.js 对称。
//   ⑤ 失败不抛：导入失败只记日志，后端照常启动（fail-soft），绝不因为种子坏掉挡住软件。
const fs = require('fs')
const path = require('path')

function markerPath() {
  const dir = process.env.BOTBUDDY_DATA_DIR || path.join(__dirname, '..', '.data')
  return path.join(dir, '.seed-imported')
}

function seedPath() {
  // 打包态：extraResources 把 seed-data.json 放到 resources/seed-data/
  const res = process.env.BOTBUDDY_RESOURCES_DIR || process.resourcesPath || path.join(__dirname, '..', '..')
  return path.join(res, 'seed-data', 'seed-data.json')
}

function revive(v) {
  if (v === null || v === undefined) return v
  if (Array.isArray(v)) return v.map(revive)
  if (typeof v === 'object') {
    if (Object.keys(v).length === 1 && typeof v.$date === 'number') return new Date(v.$date)
    if (Object.keys(v).length === 1 && typeof v.$oid === 'string') {
      const mongodb = require(path.join(__dirname, '..', 'node_modules', 'mongodb'))
      return new mongodb.ObjectId(v.$oid)
    }
    if (Object.keys(v).length === 1 && typeof v.$binary === 'string') {
      const mongodb = require(path.join(__dirname, '..', 'node_modules', 'mongodb'))
      return new mongodb.Binary(Buffer.from(v.$binary, 'base64'))
    }
    if (Object.keys(v).length === 1 && typeof v.$long === 'string') {
      const mongodb = require(path.join(__dirname, '..', 'node_modules', 'mongodb'))
      return mongodb.Long.fromString(v.$long)
    }
    const o = {}
    for (const k of Object.keys(v)) o[k] = revive(v[k])
    return o
  }
  return v
}

/**
 * @param {object} db 已连接的 MongoDB Db
 * @returns {Promise<{attempted, imported, collections, docs, reason}>}
 */
async function importSeed(db) {
  const r = { attempted: false, imported: false, collections: 0, docs: 0, reason: '' }
  if (String(process.env.BOTBUDDY_PACKAGED || '') !== '1') {
    r.reason = '开发态不导入打包种子'
    return r
  }
  const file = seedPath()
  if (!fs.existsSync(file)) { r.reason = '无随包种子文件（干净实例）'; return r }
  const marker = markerPath()
  if (fs.existsSync(marker)) { r.reason = '已导入过（marker 存在）'; return r }
  // 库已被用过就不覆盖：以 users 是否有非演示账号为准
  try {
    const users = await db.collection('users').find({}).toArray()
    const real = users.filter((u) => u && u._id !== 'admin' && String(u.username) !== 'admin')
    if (real.length) { r.reason = '目标库已有真实账号，跳过导入避免覆盖'; return r }
  } catch (e) { r.reason = '读取目标库失败：' + e.message; return r }

  r.attempted = true
  let payload
  try { payload = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    r.reason = '种子文件解析失败：' + e.message
    return r
  }
  if (!payload || payload.format !== 'botbuddy-seed/1' || !payload.collections) {
    r.reason = '种子格式不合法'
    return r
  }
  try {
    for (const name of Object.keys(payload.collections)) {
      const rows = payload.collections[name] || []
      if (!rows.length) continue
      const docs = rows.map(revive)
      // 目标库刚由 db.connect() 播过演示种子（admin / bot_demo_1 / sub_1 等），
      // 必须先清空每个待导集合再写，否则 _id 撞键（如 subscribe_sources.sub_1）导致
      // insertMany 半途抛错、marker 不落盘、下次又重导。这是全新库，演示数据本就该被快照覆盖。
      await db.collection(name).deleteMany({})
      await db.collection(name).insertMany(docs, { ordered: false })
      r.collections++
      r.docs += docs.length
    }
    const dir = path.dirname(marker)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), collections: r.collections, docs: r.docs }), 'utf8')
    r.imported = true
    console.log('[seed] 已导入打包快照：' + r.collections + ' 个集合 / ' + r.docs + ' 条文档')
  } catch (e) {
    r.reason = '导入失败：' + (e && e.message)
    console.warn('[seed] ' + r.reason)
  }
  return r
}

module.exports = { importSeed, revive, markerPath, seedPath }
