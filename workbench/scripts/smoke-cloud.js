// 工作台云服务真实连通性冒烟：直接打云服务数据面，验证「可用」而非「代码看起来对」。
//
//   node scripts/smoke-cloud.js
//
// 只使用 cloud-config.json 里的公开配置，不打印 endpoint / publishableKey / 任何凭据。
// 会自动清理写入的验证数据，不在云端留脏记录。

const path = require('path')
const ROOT = path.join(__dirname, '..')
const cfg = require(path.join(ROOT, 'cloud-config.json'))
const { createWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk')

const TABLE = 'workbench_ai_metrics'
let total = 0, pass = 0, fail = 0

function ok(cond, label, extra) {
  total++
  if (cond) { pass++; console.log('  ✓ ' + label) }
  else { fail++; console.error('  ✗ ' + label + (extra ? ' · ' + extra : '')) }
}

;(async () => {
  console.log('云服务冒烟：BOTbuddy 个人工作台\n')

  console.log('一、配置与客户端')
  ok(!!(cfg.endpoint && cfg.publishableKey && cfg.oauthRelayBaseUrl),
    '1. cloud-config.json 含 endpoint / publishableKey / oauthRelayBaseUrl')
  const cloud = createWorkBuddyCloud({
    endpoint: cfg.endpoint,
    oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
    publishableKey: cfg.publishableKey
  })
  ok(!!(cloud.auth && cloud.database && cloud.storage && cloud.llm),
    '2. 唯一 client 初始化成功，Auth / Database / Storage / LLM 四模块齐全')

  console.log('\n二、模型目录')
  const models = await cloud.llm.models.list()
  ok(Array.isArray(models) && models.length > 0, '3. 模型目录返回非空（真实云端）', '共 ' + (Array.isArray(models) ? models.length : -1) + ' 个')
  const model = (Array.isArray(models) ? models.find(x => x && x.disabled !== true && x.enabled !== false) : null) || (models && models[0])
  ok(!!model && !!model.id, '4. 至少有一个可选模型（disabled 项不会被误选）')

  console.log('\n三、云数据库写入 → 读回 → 清理')
  const probe = {
    owner_user_id: 'cloud_smoke', bot_app_id: 'cloud_smoke',
    provider: 'workbuddy', model: String((model && model.id) || 'auto'),
    source: 'cloud_smoke', ok: true, ms: 1
  }
  const ins = await cloud.database.from(TABLE).insert(probe).select()
  const row = ins && ins.data && ins.data[0]
  ok(!!(ins && !ins.error && row && row.id), '5. 写入一条脱敏指标成功', JSON.stringify(ins && ins.error))
  if (row) {
    const sel = await cloud.database.from(TABLE)
      .select('id,source,provider,model,ok,ms').eq('id', row.id).single()
    ok(!!(sel && !sel.error && sel.data && sel.data.source === 'cloud_smoke'),
      '6. 条件查询读回刚写入的数据（持久化真证据）', JSON.stringify(sel && sel.error))
    const del = await cloud.database.from(TABLE).delete().eq('id', row.id).select()
    ok(!!(del && !del.error && del.data && del.data.length === 1),
      '7. 验证数据已删除（不污染云端）', JSON.stringify(del && del.error))
  } else {
    ok(false, '6. 条件查询读回（跳过：写入未成功）')
    ok(false, '7. 验证数据已删除（跳过：写入未成功）')
  }

  console.log('\n四、真实模型调用')
  let text = ''
  const t0 = Date.now()
  for await (const chunk of cloud.llm.chat.completions.create({
    model: String((model && model.id) || 'auto'),
    messages: [
      { role: 'system', content: 'You are a helpful assistant. Be concise.' },
      { role: 'user', content: '只回复两个字：可用' }
    ],
    stream: true
  })) {
    const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content
    if (d) text += d
  }
  ok(text.trim().length > 0, '8. 流式调用返回非空文本（' + (Date.now() - t0) + 'ms）', JSON.stringify(text.slice(0, 80)))

  console.log('\n五、失败路径（必须明确报错，不许静默）')
  try {
    const bad = await cloud.database.from('__cloud_smoke_missing_table__').select('*').limit(1)
    ok(!!(bad && bad.error), '9. 查询不存在的表返回明确 error（表未建 / 权限问题可诊断）')
  } catch (e) {
    ok(true, '9. 查询不存在的表抛出明确异常')
  }
  try {
    for await (const _ of cloud.llm.chat.completions.create({
      model: String((model && model.id) || 'auto'),
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'hi' }
      ],
      stream: false
    })) { /* 不应进入 */ }
    ok(false, '10. 非流式调用应在发网络请求前被 SDK 拒绝')
  } catch (e) {
    const code = (e && e.error && e.error.code) || ''
    ok(code === 'request_stream_required' || /stream/i.test(String(e && e.message)),
      '10. 非流式调用被明确拒绝（request_stream_required）', String(e && e.message).slice(0, 120))
  }

  console.log('\n' + (fail === 0 ? '✅' : '❌') + ' 云服务冒烟：通过 ' + pass + ' / 失败 ' + fail + ' / 共 ' + total)
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => {
  console.error('\n❌ 云服务冒烟中断：' + String((e && e.message) || e))
  console.error('请确认云服务已激活、cloud-config.json 与发布域名一致、SDK 已安装。')
  process.exit(1)
})
