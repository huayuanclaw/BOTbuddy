// 素材库 material/*（对齐小程序 pages/admin/material 与云端 handleMaterial*）
//
// 集合：bot_media（本 bot 的素材引用清单）
//
// 🚨 与云端的**真实差异**（必须写在代码里，别让后来人以为是漏做）：
//   云端把图片字节上传到 QQ 平台的素材接口，拿到 imageId + 平台 URL（有 TTL，过期要续）。
//   自托管侧没有对象存储，也没有平台素材接口的完整封装 ⇒ 这里做成「**外链登记**」模式：
//   upload 只登记一条公网可直接访问的图片 URL（会先 HEAD 验一次可达 + Content-Type 是图片），
//   send 时用 Markdown 图片语法把该 URL 发出去。
//   因此：**本地文件（file://、二进制、base64）不支持**，前端要如实提示「请填公网图片直链」。
const { guard, ok, fail } = require('./_common')

const COL_MEDIA = 'bot_media'
const QUOTA = 100
const MAX_NOTE = 120

function ownedBy(rec, appId) {
  if (!rec) return false
  return String(rec.botAppId || '') === String(appId || '')
}
function deco(r) {
  return {
    _id: r._id, id: r._id,
    imageId: r.imageId || '',
    url: r.url || '',
    fileName: r.fileName || '',
    size: Number(r.size) || 0,
    note: r.note || '',
    createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : '',
    lastSentAt: r.lastSentAt ? new Date(Number(r.lastSentAt)).toISOString() : '',
    // 外链模式没有「平台 TTL」，但外链本身可能失效 —— 不做猜测，统一显示「未校验」
    expiresAt: null,
    external: true,
  }
}
// Markdown 图片语法：QQ 群/频道 markdown 里用 ![alt #宽px #高px](url)
function mediaMarkdown(url, opts) {
  const o = opts || {}
  const w = Number(o.width) || 0
  const h = Number(o.height) || 0
  const alt = String(o.alt || '图片') + (w && h ? (' #' + w + 'px #' + h + 'px') : (w ? (' #' + w + 'px') : ''))
  return '![' + alt + '](' + url + ')'
}
// 验一次外链：可达 + 是图片。失败如实回原因（不静默入库一条永远发不出去的素材）
async function probeImage(url) {
  let u = null
  try { u = new URL(url) } catch (e) { return { ok: false, err: '链接格式不正确' } }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, err: '只支持 http(s) 链接' }
  const ctrl = new AbortController()
  const timer = setTimeout(function () { ctrl.abort() }, 8000)
  try {
    const r = await fetch(u.toString(), { method: 'GET', signal: ctrl.signal, headers: { Range: 'bytes=0-2047' } })
    if (!r.ok && r.status !== 206) return { ok: false, err: '链接不可访问（HTTP ' + r.status + '）' }
    const ctype = String(r.headers.get('content-type') || '')
    if (ctype && !/^image\//i.test(ctype)) return { ok: false, err: '该链接不是图片（Content-Type: ' + ctype + '）' }
    const len = Number(r.headers.get('content-length') || r.headers.get('content-range') || 0) || 0
    return { ok: true, contentType: ctype, sizeHint: len }
  } catch (e) {
    return { ok: false, err: '链接探测失败：' + String((e && e.message) || e) + '（可能是站点要求登录或限制外链）' }
  } finally {
    clearTimeout(timer)
  }
}

function regAll(reg) {
  reg('material/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(user.botAppId || '')
    if (!appId) return ok({ items: [], total: 0, quota: QUOTA, collectionReady: true, externalMode: true }, '未绑定激活机器人，返回空素材库')
    const rows = (await coll(COL_MEDIA).find({ botAppId: appId }).toArray())
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
      .slice(0, QUOTA)
    return ok({
      items: rows.map(deco),
      total: rows.length,
      quota: QUOTA,
      collectionReady: true,
      // 如实告知运行模式：外链登记，不是平台素材库
      externalMode: true,
      note: '自托管模式：素材以「公网图片直链」登记，发送时以 Markdown 图片下发（不占平台素材配额，也没有平台 TTL）',
    })
  })

  reg('material/upload', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(user.botAppId || '')
    if (!appId) return fail('未绑定激活机器人，无法登记素材', 400)
    const url = String(payload.url || '').trim()
    // 🚨 cloudFileId 的判断要放在「缺 url」之前：它是微信云存储的 fileID，
    //    自托管环境读不到字节。先报「缺链接」会让用户以为只是没填地址，找不到真正原因。
    if (String(payload.cloudFileId || '').trim()) {
      return fail('cloudFileId 是微信云存储的 fileID，自托管环境无法读取；请改用公网 https 直链', 400)
    }
    if (!url) return fail('缺少图片链接（桌面端只支持公网直链，不支持本地文件上传）', 400)
    const rows = await coll(COL_MEDIA).find({ botAppId: appId }).toArray()
    if (rows.length >= QUOTA) return fail('素材库已满（上限 ' + QUOTA + ' 条），请先删除部分素材', 400)
    if (rows.some(function (r) { return String(r.url) === url })) return fail('该链接已在素材库中', 400)

    const probe = await probeImage(url)
    if (!probe.ok) return fail('素材登记失败：' + probe.err, 400)

    const now = Date.now()
    const fname = String(payload.fileName || url.split('?')[0].split('/').pop() || 'image').slice(0, 80)
    const doc = {
      _id: 'media_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      botAppId: appId,
      imageId: 'ext_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      url: url,
      fileName: fname,
      size: Number(payload.size) || probe.sizeHint || 0,
      note: String(payload.note || '').slice(0, MAX_NOTE),
      external: true,
      contentType: probe.contentType || '',
      createdAt: new Date(now),
      lastSentAt: 0,
    }
    await coll(COL_MEDIA).insertOne(doc)
    const back = await coll(COL_MEDIA).findOne({ _id: doc._id })
    if (!back) return fail('素材写入未生效，请重试', 500)
    return ok({ item: deco(back), imageId: doc.imageId, url: doc.url }, '素材已登记（外链模式）')
  })

  reg('material/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(user.botAppId || '')
    const imageId = String(payload.imageId || '')
    const id = String(payload._id || payload.id || '')
    if (!imageId && !id) return fail('缺少 imageId 或 _id', 400)
    const rec = id ? await coll(COL_MEDIA).findOne({ _id: id }) : (await coll(COL_MEDIA).find({ imageId: imageId }).toArray())[0]
    if (!rec) return fail('素材不存在或已删除', 404)
    // 跨 bot 删除必须挡住：否则知道 imageId 就能删别人的素材
    if (!ownedBy(rec, appId)) return fail('无权删除该素材', 403)
    const r = await coll(COL_MEDIA).deleteOne({ _id: rec._id })
    if (!r || !r.deletedCount) return fail('删除未生效，请重试', 500)
    return ok({ imageId: rec.imageId, _id: rec._id }, '素材已删除')
  })

  reg('material/send', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(user.botAppId || '')
    const targetOpenid = String(payload.targetOpenid || '').trim()
    const targetType = String(payload.targetType || 'group')
    if (!targetOpenid) return fail('缺少目标 targetOpenid', 400)

    let imgUrl = String(payload.url || '').trim()
    let rec = null
    if (!imgUrl && payload.imageId) {
      // 只取本 bot 的引用（跨 bot 引用 = 越权）
      rec = (await coll(COL_MEDIA).find({ imageId: String(payload.imageId), botAppId: appId }).toArray())[0]
      if (!rec) return fail('素材库中找不到该 imageId（请刷新素材列表后重试）', 404)
      imgUrl = rec.url
    }
    if (!imgUrl) return fail('缺少 url 或有效的 imageId', 400)

    const md = mediaMarkdown(imgUrl, { width: payload.width, height: payload.height, alt: payload.alt || '图片' })
    const content = (payload.content ? (String(payload.content) + '\n') : '') + md

    let qq = null
    try { qq = require('../qqClient') } catch (e) { qq = null }
    if (!qq) return fail('未加载 QQ 客户端模块', 500)

    let r = null
    try {
      if (targetType === 'c2c') r = await qq.sendC2cMessage(targetOpenid, content)
      else if (targetType === 'channel') r = await qq.sendChannelMessage(targetOpenid, content)
      else r = await qq.sendGroupMessage(targetOpenid, content)
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) }
    }
    // 三级判定：MOCK 一律判失败。单聊成功常为 HTTP 204 No Content（官方无 message_id，
    // noContent=true 即已送达）；qqClient 单聊回 messageId（驼峰），两种 id 都要认。
    const good = !!(r && r.ok && r.configured !== false && r.data &&
      (r.data.message_id || r.data.messageId || r.data.noContent))
    if (!good) {
      return fail('素材发送失败：' + String((r && (r.error || r.message)) || 'MOCK 模式未真正下发') + '（正文见 data.mdContent，可直接复制）', 502)
    }
    if (rec) await coll(COL_MEDIA).updateOne({ _id: rec._id }, { $set: { lastSentAt: Date.now() } })
    const audit = (typeof qq.auditNoteOf === 'function') ? qq.auditNoteOf(r) : ''
    return ok({ messageId: (r.data && r.data.message_id) || '', mdContent: content },
      audit ? ('未送达子频道：' + audit) : '已发送素材图片消息')
  })
}

module.exports = { regAll, mediaMarkdown, COL_MEDIA, QUOTA }
