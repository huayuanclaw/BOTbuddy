// 云端文档集合适配器：把 MongoDB 风格的 collection API 映射到 WorkBuddy 云数据库。
// ---------------------------------------------------------------------------
// 为什么需要它：
//   WorkBuddy 发布沙箱每次 deploy 都是全新容器，容器内 data/ 不保留。原来的
//   BOTBUDDY_PERSIST_COLLS=* 只是「进程内 JSON 落盘」，发布一次就全丢：账号、
//   机器人 AppID/AppSecret、订阅配置都要重建。这里把同一份文档存到云表
//   workbench_docs，发布前后数据不丢，业务代码零改动。
//
// 设计铁律：
//   1. 零侵入：不改任何 action，只在 db.collection() 里换一个实现；
//   2. API 与 MemCollection 完全同构（findOne/find().toArray/updateOne/…）；
//   3. 进程内按集合缓存，读走缓存、写先落库再更新缓存；
//   4. 云端失败不静默回退本地文件（会重演发布丢数据），如实抛错给调用方；
//   5. 只在 WORKBENCH_MODE=1 + BOTBUDDY_CLOUD_DB=1 时生效，桌面版零回归。

const cloud = require('./workbuddyCloud')

const TABLE = 'workbench_docs'
const _cache = new Map() // collection -> Map<id, doc>

function enabled() {
  return cloud.enabled() && String(process.env.BOTBUDDY_CLOUD_DB || '') === '1'
}

function describe(e) {
  return cloud.describeError(e)
}

function table() {
  return cloud.client().database.from(TABLE)
}

function rowsOf(r) {
  if (r && r.error) throw new Error('云数据库请求失败：' + describe(r.error))
  return Array.isArray(r && r.data) ? r.data : []
}

function parseDoc(data) {
  if (data && typeof data === 'object') return JSON.parse(JSON.stringify(data))
  if (typeof data === 'string') { try { return JSON.parse(data) } catch (e) { return null } }
  return null
}

async function load(name) {
  if (_cache.has(name)) return _cache.get(name)
  const rows = rowsOf(await table().select('id, data').eq('collection', name))
  const map = new Map()
  for (const row of rows) {
    const doc = parseDoc(row.data)
    if (doc && row.id) map.set(String(row.id), Object.assign({}, doc, { _id: String(row.id) }))
  }
  _cache.set(name, map)
  console.log('[cloud-db] ' + name + ' 已从云端加载 ' + map.size + ' 条')
  return map
}

async function saveDoc(name, doc) {
  const id = String(doc._id)
  const { error } = await table().upsert({ id, collection: name, data: doc })
  if (error) throw new Error('云数据库写入失败：' + describe(error))
}

async function removeDoc(id) {
  const { error } = await table().delete().eq('id', String(id))
  if (error) throw new Error('云数据库删除失败：' + describe(error))
}

/* ── 查询匹配 / 更新应用：与 db.js 的 MemCollection 逐字同口径 ── */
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
function clone(d) { return JSON.parse(JSON.stringify(d)) }

class CloudCollection {
  constructor(name) { this.name = name }

  async insertOne(doc) {
    const map = await load(this.name)
    const id = String(doc._id || genId())
    const d = Object.assign({}, clone(doc), { _id: id })
    await saveDoc(this.name, d)
    map.set(id, d)
    return { insertedId: id, insertedCount: 1 }
  }

  async insertMany(arr) {
    let n = 0
    for (const d of (Array.isArray(arr) ? arr : [])) { await this.insertOne(d); n++ }
    return { insertedCount: n }
  }

  async findOne(q) {
    const map = await load(this.name)
    for (const d of map.values()) if (matchQuery(d, q)) return clone(d)
    return null
  }

  find(q) {
    const self = this
    return {
      async toArray() {
        const map = await load(self.name)
        const out = []
        for (const d of map.values()) if (matchQuery(d, q)) out.push(clone(d))
        return out
      }
    }
  }

  async countDocuments(q) {
    const map = await load(this.name)
    let n = 0
    for (const d of map.values()) if (matchQuery(d, q)) n++
    return n
  }

  async updateOne(q, upd, opts) {
    const map = await load(this.name)
    for (const d of map.values()) {
      if (matchQuery(d, q)) {
        await saveDoc(this.name, applyUpdate(d, upd))
        return { modifiedCount: 1, upsertedId: null }
      }
    }
    if (opts && opts.upsert) {
      const id = String((q && q._id) || genId())
      const d = Object.assign({}, q, { _id: id })
      applyUpdate(d, upd)
      await saveDoc(this.name, d)
      map.set(id, d)
      return { modifiedCount: 0, upsertedId: id }
    }
    return { modifiedCount: 0, upsertedId: null }
  }

  async findOneAndUpdate(q, upd, opts) {
    const map = await load(this.name)
    for (const d of map.values()) {
      if (matchQuery(d, q)) {
        await saveDoc(this.name, applyUpdate(d, upd))
        return { value: clone(d), ok: 1 }
      }
    }
    if (opts && opts.upsert) {
      const d = Object.assign({}, q)
      applyUpdate(d, upd)
      if (!d._id) d._id = genId()
      await saveDoc(this.name, d)
      map.set(String(d._id), d)
      return { value: clone(d), ok: 1, lastErrorObject: { upserted: d._id } }
    }
    return { value: null, ok: 1 }
  }

  async deleteOne(q) {
    const map = await load(this.name)
    for (const [k, d] of map) {
      if (matchQuery(d, q)) {
        await removeDoc(k)
        map.delete(k)
        return { deletedCount: 1 }
      }
    }
    return { deletedCount: 0 }
  }

  async deleteMany(q) {
    const map = await load(this.name)
    let n = 0
    for (const [k, d] of map) {
      if (matchQuery(d, q)) { await removeDoc(k); map.delete(k); n++ }
    }
    return { deletedCount: n }
  }

  async updateMany(q, upd) {
    const map = await load(this.name)
    let n = 0
    for (const d of map.values()) {
      if (matchQuery(d, q)) { await saveDoc(this.name, applyUpdate(d, upd)); n++ }
    }
    return { modifiedCount: n }
  }
}

const _collections = new Map()
function collection(name) {
  if (!_collections.has(name)) _collections.set(name, new CloudCollection(name))
  return _collections.get(name)
}

/* ── 系统级键值（JWT 密钥必须跨发布保留，否则所有用户 token 失效）── */
async function getSystemValue(key) {
  const rows = rowsOf(await table().select('data').eq('collection', '_system').eq('id', 'system:' + key))
  const doc = rows.length ? parseDoc(rows[0].data) : null
  return doc ? doc.value : ''
}

async function setSystemValue(key, value) {
  const { error } = await table().upsert({
    id: 'system:' + key, collection: '_system', data: { value: String(value) }
  })
  if (error) throw new Error('云端系统配置写入失败：' + describe(error))
}

module.exports = {
  TABLE, enabled, collection, CloudCollection,
  getSystemValue, setSystemValue, matchQuery, applyUpdate
}
