/**
 * 第三方服务密钥（高德 / 百度 / 快递100）的后端动作。
 *
 * 对应桌面端 /ai「第三方 API Keys」Tab，卡片字段逐字对齐小程序
 * miniprogram/pages/ai/ai.js 的 SERVICE_CARDS。
 *
 * 与 ai/config/* 分开：大模型 Provider 配置属于 ai_config，第三方服务密钥
 * 属于 service_keys，互不覆盖（aiService.mergeProviders 只认 PRESETS 两键）。
 */
'use strict'

const svc = require('../serviceKeys')
const daily = require('../daily')
const { guard, ok, fail } = require('./_common')

function regAll(reg) {
  // ── 读取：只回掩码 / 非 secret 真值 ──
  reg('ai/api-keys/get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) {
      return ok(svc.publicView(null, user), '未绑定激活机器人，服务密钥按机器人隔离，请先到「设置 → 我的机器人」绑定')
    }
    const row = await svc.read(coll, user)
    return ok(svc.publicView(row, user), row ? '已读取本机服务密钥' : '尚未配置第三方服务密钥')
  })

  // ── 单卡保存：留空不修改，显式 clear 才清空 ──
  reg('ai/api-keys/set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法保存服务密钥', 400)
    const saved = await svc.save(coll, user, payload || {})
    if (saved.error) return fail(saved.error, 400)
    const view = svc.publicView(saved.row, user)
    const bits = []
    if (saved.changed.length) bits.push('已更新 ' + saved.changed.join(' / '))
    if (saved.cleared.length) bits.push('已清空 ' + saved.cleared.join(' / '))
    if (!bits.length) bits.push('没有需要写入的改动（留空表示不修改已保存的值）')
    // 内存兜底不是持久化成功，必须如实标注，避免「保存成功但重启就没了」的假绿。
    if (!saved.persisted) bits.push('⚠ 本机数据库写入失败，本次仅暂存于内存，重启后会丢失')
    return ok(Object.assign({ changed: saved.changed, cleared: saved.cleared, persisted: saved.persisted }, view), bits.join('；'))
  })

  // ── 连通性自检：高德真发请求；百度走 QQ 发图链路，不在这里重复自检 ──
  reg('ai/api-keys/test', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法检查服务密钥', 400)
    const card = String((payload && payload.card) || '')
    if (!svc.CARD_BY_ID[card]) return fail('未知服务卡片：' + card, 400)
    if (card === 'baidu') {
      // 百度 Key 的真消费者是 baiduVision（发图即识别）。这里再单独换一次 token
      // 既浪费配额也容易给出「自检通过但发图仍失败」的错觉，如实指引用发图验证。
      return ok({ checked: false, reason: '百度识图已由 QQ 发图链路真调用（本机下载图片后直传百度 image-classify）；本页不重复发起自检请求。请给机器人发一张植物照片验证，识别失败会逐字回原因。' },
        '百度识图请用发图验证（本页不单独自检，未发起外部请求）')
    }
    if (card !== 'amap') {
      return ok({ checked: false, reason: '桌面端暂无该服务的上游调用入口，未发起外部请求；密钥只在本机保存与展示状态。' },
        '该卡片当前没有可自检的外部接口')
    }
    const row = await svc.read(coll, user)
    const values = (row && row.values) || {}
    const key = String(values.AMAP_KEY || '')
    if (!key) return fail('尚未保存高德 API Key：请先填 Key 并点「保存本卡片」，再检查连通', 400)
    const city = String(values.AMAP_CITY || '') || svc.DEFAULT_CITY
    try {
      const r = await daily.amapGeocode(key, city)
      if (!r.ok) return fail('高德地理编码未通过：' + r.err, 502)
      return ok({ checked: true, city: city, address: r.address, location: r.location, ms: r.ms },
        '高德 Key 可用 · ' + city + ' → ' + (r.address || r.location) + ' · ' + r.ms + 'ms')
    } catch (e) {
      return fail('高德地理编码异常：' + String((e && e.message) || e), 502)
    }
  })

  // ── 显式明文回显：仅用户点「显示」时返回该 secret 字段明文 ──
  // 「明文绝不回传」的受控例外：默认 get 仍只回掩码；明文只在用户主动点击、
  // 登录 + 按机器人隔离作用域内一次性返回，前端显示后立即清除。
  reg('ai/api-keys/reveal', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人', 400)
    const field = String((payload && payload.field) || '')
    const meta = svc.FIELD_INDEX[field]
    if (!meta || !meta.field.secret) return fail('未知或不可回显字段：' + field, 400)
    const row = await svc.read(coll, user)
    const val = String(((row && row.values && row.values[field]) || ''))
    if (!val) return fail('该字段尚未配置', 400)
    return ok({ field, value: val }, '已返回明文（仅本次显示，隐藏后立即清除）')
  })
}

module.exports = { regAll }
