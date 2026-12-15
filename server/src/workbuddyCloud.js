// BOTbuddy 工作台 · 云服务适配层
// ---------------------------------------------------------------------------
// 只在 WORKBENCH_MODE=1（发布包）时启用；桌面版 require 到本文件也只会拿到
// enabled() === false，不会加载 SDK、不会发起任何云请求 —— 零回归底线。
//
// 设计铁律：
//  1. client 全局唯一，所有模块共用；绝不初始化第二个 CloudBase 客户端；
//  2. endpoint / oauthRelayBaseUrl / publishableKey 一律来自 cloud-config.json
//     （由 workbuddy_cloud_service 返回的 publicConfig 原样落盘），不硬编码、不从
//     env / location / BFF 推导；
//  3. 不手写 fetch 直接访问云数据面路径，全部走官方 SDK；
//  4. 云写指标失败绝不影响原有 AI 回复 / 留痕主流程（fire-and-forget + 明确告警）；
//  5. 云端只存脱敏指标（provider/model/耗时/成功标志），不存用户对话内容。

const fs = require('fs')
const path = require('path')

const CLOUD_PROVIDER = 'workbuddy'
// resolve() 的哨兵：ai/test、ai/chat、replyFor 都只把 baseUrl 透传给 chat()，
// 用哨兵识别云分支，就不必改任何 action 调用点。
const CLOUD_BASE = 'workbuddy-cloud://llm'
const METRICS_TABLE = 'workbench_ai_metrics'

let _client = null

function enabled() {
  return String(process.env.WORKBENCH_MODE || '') === '1'
}

function configPath() {
  const root = process.env.WORKBENCH_ROOT || path.join(__dirname, '..', '..', 'workbench')
  return path.join(root, 'cloud-config.json')
}

function publicConfig() {
  const cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'))
  if (!cfg.endpoint || !cfg.publishableKey) throw new Error('cloud-config.json 缺少 endpoint / publishableKey')
  return cfg
}

// 懒加载：桌面版不装 SDK 也不会在 require 阶段报错。
function client() {
  if (_client) return _client
  const cfg = publicConfig()
  const sdk = require('@tencent-ai/workbuddy-cloud-sdk')
  _client = sdk.createWorkBuddyCloud({
    endpoint: cfg.endpoint,
    oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
    publishableKey: cfg.publishableKey
  })
  return _client
}

// 错误分类：按 SDK 的稳定 code 前缀给可行动提示，绝不静默失败、绝不回传后端堆栈。
function describeError(e) {
  const code = String((e && e.error && e.error.code) || '')
  const msg = String((e && e.message) || e || '未知错误')
  if (code.indexOf('auth_') === 0) return '云服务凭据或访问域名不匹配（' + code + '），请核对应用发布域名与 cloud-config.json'
  if (code.indexOf('quota_') === 0) return '云服务额度不足或触发限流（' + code + '），请稍后重试或提升额度'
  if (code.indexOf('request_') === 0) return '云模型参数不匹配（' + code + '）：' + msg
  if (code.indexOf('gateway_') === 0 || code.indexOf('model_') === 0) return '模型服务暂时不可用（' + code + '），请稍后重试'
  if (/fetch failed|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) return '云服务网络不可达：' + msg
  return '云服务调用失败：' + msg
}

/**
 * 一次云模型调用。契约与 aiService.chat() 完全一致：{ text, ms, model, usage }。
 * SDK 只支持流式；messages[0] 必须是 system（现有 buildMessages 已保证）。
 */
async function chatOnce(opts) {
  const c = client()
  const messages = Array.isArray(opts.messages) ? opts.messages : []
  if (!messages.length || messages[0].role !== 'system') {
    throw new Error('云模型调用缺少首条 system 消息（SDK 不会自动补）')
  }
  const model = String(opts.model || 'auto')
  const params = { model, messages, stream: true }
  if (typeof opts.temperature === 'number' && isFinite(opts.temperature)) params.temperature = opts.temperature
  const ctl = new AbortController()
  params.signal = ctl.signal
  const timer = setTimeout(() => ctl.abort(), Number(opts.timeoutMs) || 30000)
  const t0 = Date.now()
  let text = ''
  try {
    for await (const chunk of c.llm.chat.completions.create(params)) {
      const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content
      if (d) text += d
    }
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('云模型请求超时，请稍后重试')
    throw new Error(describeError(e))
  } finally {
    clearTimeout(timer)
  }
  if (!text.trim()) {
    const e = new Error('大模型返回内容为空（可能被内容安全策略拦截，或思考耗尽输出）')
    e.emptyContent = true
    throw e
  }
  return { text: text.trim(), ms: Date.now() - t0, model, usage: null }
}

/** 把一条 AI 调用留痕的脱敏指标同步进云数据库；失败只告警，不抛给主流程。 */
async function recordMetric(rec) {
  if (!enabled()) return null
  try {
    const c = client()
    const r = await c.database.from(METRICS_TABLE).insert({
      owner_user_id: String((rec && rec.ownerUserId) || ''),
      bot_app_id: String((rec && rec.botAppId) || ''),
      provider: String((rec && rec.provider) || ''),
      model: String((rec && rec.model) || ''),
      source: String((rec && rec.source) || ''),
      ok: !!(rec && rec.ok),
      ms: Number((rec && rec.ms) || 0)
    }).select()
    if (r && r.error) console.warn('[workbench-cloud] 指标写入失败：' + describeError(r.error))
    return (r && r.data) || null
  } catch (e) {
    console.warn('[workbench-cloud] 指标写入失败（不影响主流程）：' + describeError(e))
    return null
  }
}

/** 只读连通性自检：模型目录 + 云数据库可达性，不回传任何密钥或内部端点。 */
async function health() {
  if (!enabled()) return { ok: false, enabled: false, reason: '云服务仅在工作台模式启用' }
  try {
    const c = client()
    const models = await c.llm.models.list()
    const db = await c.database.from(METRICS_TABLE).select('id').limit(1)
    return {
      ok: true, enabled: true, provider: CLOUD_PROVIDER,
      models: Array.isArray(models) ? models.length : 0,
      database: !!(db && !db.error)
    }
  } catch (e) {
    return { ok: false, enabled: true, error: describeError(e) }
  }
}

module.exports = {
  CLOUD_PROVIDER, CLOUD_BASE, METRICS_TABLE,
  enabled, configPath, publicConfig, client,
  describeError, chatOnce, recordMetric, health
}
