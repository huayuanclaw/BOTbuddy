'use strict'
// 守卫：AI 助手配置（对齐小程序 pages/ai）必须在真跑下满足隔离 / 脱敏 / 不假装成功。
//
// 为什么必须真跑：这套配置高度敏感（API Key）、又有多套状态（aiEnabled / activeProvider /
// providers / customModels / services 开关）。只看代码很容易漏掉「保存一次把另一套 Key 冲掉」
// 「没配 Key 也能显示已开启」这类静默错误，必须让 dispatch 真写一遍内存库再读回来。
//
// 用法：node scripts/verify-ai-config.js（不依赖外网、不连真实 MongoDB）

process.env.MONGO_URI = 'mongodb://127.0.0.1:1'   // 强制回退到进程内内存集合
process.env.MONGO_DB = 'guard_ai_config'

const db = require('../src/db')
const ai = require('../src/aiService')
const { dispatch } = require('../src/actions')

let pass = 0
let fail = 0
function ok(cond, msg, extra) {
  if (cond) { console.log('  ✓ ' + msg); pass++ }
  else { console.error('  [FAIL] ' + msg + (extra !== undefined ? '  实际=' + JSON.stringify(extra) : '')); fail++ }
}

const coll = db.collection.bind(db)
const UID = 'u_guard_ai'
const BOT = '1903406999'
const KEY_DS = 'sk-deepseek-1234567890abcdef'
const KEY_HY = 'sk-hunyuan-0987654321fedcba'

async function run(action, payload, user) {
  return dispatch(action, { payload: payload || {}, user: user, coll })
}
async function cfgOf(uid, botAppId) {
  return ai.getConfig(coll, { uid, botAppId })
}

async function main() {
  // db.js 在 require 时不连接；内存模式也要先 connect() 初始化 _mem，否则 collection() 会取到 null
  await db.connect()
  const noBot = { uid: UID, botAppId: '' }
  const me = { uid: UID, botAppId: BOT, appId: BOT }

  console.log('\n[1] 机器人隔离门控（fail-closed）')
  let r = await run('ai/config/get', {}, noBot)
  ok(r.ok && r.data.needBot === true, '未绑定机器人 → needBot=true（不回落系统共享 key）', r.data)
  ok(r.data && r.data.aiEnabled === false && r.data.hasKey === undefined, '未绑定机器人 → 空配置、无可用 Key 信息')
  ok((await run('ai/config/set', { activeProvider: 'deepseek' }, noBot)).ok === false, '未绑定机器人 → 保存被拒')
  ok((await run('ai/toggle', { enabled: true }, noBot)).ok === false, '未绑定机器人 → 开启被拒')
  ok((await run('ai/test', {}, noBot)).ok === false, '未绑定机器人 → 测试被拒')
  ok((await run('ai/chat', { messages: [{ role: 'user', content: 'hi' }] }, noBot)).ok === false, '未绑定机器人 → 对话被拒')
  ok((await run('ai/config/get', {}, null)).code === 401, '无登录态 → 401')

  console.log('\n[2] 读取契约与 Key 脱敏')
  r = await run('ai/config/get', {}, me)
  ok(r.ok && Array.isArray(r.data.options), '有机器人 → 返回 Provider 选项列表', r.data && r.data.options)
  const vals = (r.data.options || []).map((o) => o.value)
  ok(vals.indexOf('off') >= 0 && vals.indexOf('deepseek') >= 0 && vals.indexOf('hunyuan') >= 0,
    '选项含 off / deepseek / hunyuan（对齐小程序 _rebuildProviderOptions）', vals)
  ok(r.data.providers.deepseek.apiKey === '' && r.data.providers.deepseek.hasKey === false,
    '未配置时 providers.deepseek.apiKey 为空串')
  ok(!JSON.stringify(r.data).includes(KEY_DS), '响应里不含任何明文 Key（此时还没存）')

  console.log('\n[3] 保存多套 Provider + Key 只回掩码')
  r = await run('ai/config/set', {
    activeProvider: 'deepseek',
    aiEnabled: false,
    providers: {
      deepseek: { apiKey: KEY_DS, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      hunyuan: { apiKey: KEY_HY, baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest' }
    }
  }, me)
  ok(r.ok, '两套 Provider 一次保存成功', r.message)
  const saved = await cfgOf(UID, BOT)
  ok(String(saved.providers.deepseek.apiKey) === KEY_DS && String(saved.providers.hunyuan.apiKey) === KEY_HY,
    '库里两套 Key 各自独立保存')
  r = await run('ai/config/get', {}, me)
  const flat = JSON.stringify(r.data)
  ok(!flat.includes(KEY_DS) && !flat.includes(KEY_HY), '读取响应绝不回传明文 Key')
  ok(r.data.providers.deepseek.hasKey === true && r.data.providers.deepseek.apiKey === '',
    '已存 Key → hasKey=true 且 apiKey 仍为空串')
  ok(r.data.providers.deepseek.apiKeyMask.startsWith('sk-d') && r.data.providers.deepseek.apiKeyMask.endsWith('cdef'),
    '掩码只给前 4 + 后 4 位', r.data.providers.deepseek.apiKeyMask)
  ok(r.data.configured === false, '总开关未开 → configured=false（不假绿）', r.data.statusReason)

  console.log('\n[4] 开启前真校验 / 状态自洽')
  r = await run('ai/toggle', { enabled: true }, me)
  ok(r.ok && r.data.aiEnabled === true && r.data.configured === true,
    '配置齐全 → 开启成功且 configured=true', r.message)
  r = await run('services/list', {}, me)
  const aiCard = (r.data || []).find((x) => x.id === 'ai')
  ok(aiCard && aiCard.enabled === true && aiCard.available === true,
    '服务开关页 AI 卡片同步显示已开启 / 可用', aiCard)
  ok(aiCard && aiCard.page === '/ai', '服务开关页 AI 卡片给出独立页入口 /ai', aiCard && aiCard.page)
  r = await run('services/toggle', { id: 'ai', enabled: false }, me)
  ok(r.ok, '从服务开关页也能关掉 AI', r.message)
  ok((await cfgOf(UID, BOT)).aiEnabled === false, '关闭写回 ai_config（同一事实源）')
  ok((await run('ai/config/get', {}, me)).data.activeProvider === 'off', '关闭同时把 activeProvider 置 off')

  console.log('\n[5] 清空 Key 后不许「开了却没用」')
  r = await run('ai/config/set', { providers: { deepseek: { clearKey: true } }, aiEnabled: false }, me)
  ok(r.ok, '显式 clearKey 保存成功', r.message)
  ok(!(await cfgOf(UID, BOT)).providers.deepseek.apiKey, '库里 deepseek 的 Key 已清空')
  ok(String((await cfgOf(UID, BOT)).providers.hunyuan.apiKey) === KEY_HY,
    '只清 deepseek，不误伤 hunyuan 的 Key（mergeProviders 按字段合并）')
  r = await run('ai/toggle', { enabled: true }, me)
  ok(r.ok === false && /还不能开启/.test(r.message), 'Key 缺失 → 开启被拒并给出原因', r.message)
  r = await run('ai/test', {}, me)
  ok(r.ok === false && /测试失败/.test(r.message), 'Key 缺失 → 连通性测试如实失败', r.message)

  console.log('\n[6] 多 Provider 切换 / 自定义模型')
  await run('ai/config/set', {
    activeProvider: 'hunyuan', aiEnabled: true,
    providers: { hunyuan: { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest' } }
  }, me)
  let resolved = ai.resolve(await cfgOf(UID, BOT))
  ok(resolved.ok && resolved.provider === 'hunyuan' && resolved.model === 'hunyuan-turbos-latest',
    '切到 hunyuan → resolve 真的用 hunyuan 那套参数', resolved)
  ok(String((await cfgOf(UID, BOT)).providers.deepseek.apiKey) === '', 'deepseek 的 Key 没被这次保存冲掉')

  r = await run('ai/config/set', {
    customModels: [{ name: 'MyModel', provider: 'openai', model: 'my-1', baseUrl: 'https://example.com/v1', apiKey: 'sk-custom-abcdefgh' }],
    activeProvider: 'custom:MyModel', aiEnabled: true
  }, me)
  ok(r.ok, '新增自定义模型并切为当前', r.message)
  resolved = ai.resolve(await cfgOf(UID, BOT))
  ok(resolved.ok && resolved.model === 'my-1' && resolved.provider === 'custom:MyModel',
    'custom:<name> 精确命中该模型（对齐 _resolveAiProvider）', resolved)
  r = await run('ai/config/get', {}, me)
  ok(r.data.customModels[0].hasKey === true && r.data.customModels[0].apiKey === '',
    '自定义模型的 Key 同样只回掩码', r.data.customModels[0])
  ok((r.data.options || []).some((o) => o.value === 'custom:MyModel'),
    '自定义模型即时出现在 Provider 选项里', r.data.options)
  r = await run('ai/config/set', { activeProvider: 'custom:不存在', aiEnabled: true }, me)
  ok(r.ok === false && /不在配置清单/.test(r.message), '指向不存在的 Provider → 保存被拒（不留坏状态）', r.message)

  console.log('\n[7] 参数校验与越权字段')
  ok((await run('ai/config/set', { temperature: 9 }, me)).ok === false, 'temperature 越界 → 400')
  ok((await run('ai/config/set', { providers: { deepseek: { baseUrl: 'not-a-url' } } }, me)).ok === false, '非法 Base URL → 400')
  ok((await run('ai/config/set', { trigger: 'whatever' }, me)).ok === false, '未知触发方式 → 400')
  await run('ai/config/set', { ownerUserId: 'someone_else', botAppId: '9999999999' }, me)
  ok((await cfgOf(UID, BOT)).ownerUserId === UID, '白名单挡住越权改 ownerUserId / botAppId')

  console.log('\n[8] 不假装成功：上游不可达必须报失败')
  await run('ai/config/set', {
    activeProvider: 'deepseek', aiEnabled: true,
    providers: { deepseek: { apiKey: KEY_DS, baseUrl: 'http://127.0.0.1:1/v1', model: 'deepseek-chat' } }
  }, me)
  r = await run('ai/test', {}, me)
  ok(r.ok === false && /测试失败/.test(r.message), '本机不可达端口 → 测试如实失败，不返回 ok:true', r.message)
  r = await run('ai/chat', { messages: [{ role: 'user', content: 'hi' }] }, me)
  ok(r.ok === false && /对话失败/.test(r.message), '上游不通 → 对话如实失败', r.message)
  r = await run('ai/logs', { limit: 10 }, me)
  ok(r.ok && Array.isArray(r.data.logs), '失败也留痕（ai_logs 可读）', r.data && r.data.logs && r.data.logs.length)
  ok(r.data.logs.some((l) => l.ok === false && l.error), '失败记录带 error 原因', r.data.logs[0])
  ok((await run('ai/logs/clear', {}, me)).ok, '清空调用记录成功')
  ok((await run('ai/logs', {}, me)).data.logs.length === 0, '清空后确实为 0（deleteOne 兼容内存库）')

  console.log('\n[9] 冷却（防刷屏 / 防 bot→bot 连锁）')
  ok(ai.inCooldown(BOT, 'group', 'G1') === false, '同一群第一次放行')
  ok(ai.inCooldown(BOT, 'group', 'G1') === true, '同一群紧接第二次被冷却挡住')
  ok(ai.inCooldown(BOT, 'c2c', 'U1') === false, '不同会话互不影响')
  ok(ai.inCooldown(BOT, 'group', 'G2') === false, '不同群互不影响')

  console.log('\n[10] 回复回落：没配置时网关不该崩')
  const before = ai.resolve(null)
  ok(before.ok === false && !!before.reason, '无配置 → resolve 给出明确原因', before)

  console.log('\n====================================================')
  console.log('AI 配置守卫：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exit(1)
  console.log('✅ 全部通过')
}

main().catch((e) => { console.error('守卫异常:', e); process.exit(1) })
