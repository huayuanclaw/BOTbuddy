// 系统域：环境自检 + 服务开关（对齐小程序 pages/envcheck + pages/services）。
// env/check 的判据一律来自真实运行态（进程内是否真的连了 MongoDB、QQ 凭据是否真的存在、
// scheduler/webhook 是否真的实现），**不允许**为了「全绿好看」而写死 passed:true。
const db = require('../db')
const qq = require('../qqClient')
const ai = require('../aiService')
const { scope, guard, ok, fail } = require('./_common')

// 服务目录：与桌面端导航域一一对应（前端不再抄第二份）
// page：服务开关卡片「设置」按钮的直达路由（与 main.tsx registerRoute 一一对应，
// 全部已注册，点了不会白屏）；不带 page 的服务卡片只有开关按钮。
const SERVICES = [
  { id: 'group', name: '群管理', icon: 'group', desc: '群信息、禁言、入群审批、欢迎语', requiresBot: true, page: '/group' },
  { id: 'subscribe', name: '订阅推送', icon: 'subscribe', desc: 'B站 / 公众号 / 定时日报', requiresBot: true, page: '/subscribe' },
  { id: 'channel', name: '频道管理', icon: 'channel', desc: '子频道、帖子、权限、置顶', requiresBot: true, page: '/channel' },
  { id: 'media', name: '富媒体', icon: 'media', desc: '图片 / 视频 / 音乐 / 文件下发', requiresBot: true, page: '/media' },
  { id: 'c2c', name: '单聊', icon: 'chat', desc: '私聊收发与撤回', requiresBot: true, page: '/c2c' },
  { id: 'tasks', name: '定时任务', icon: 'tasks', desc: '多群定时群发与执行日志', requiresBot: true, page: '/tasks' },
  { id: 'wordfilter', name: '违禁词', icon: 'shield', desc: '规则匹配与阶梯处罚', requiresBot: true, page: '/wordfilter' },
  { id: 'menu', name: '自定义菜单', icon: 'menu', desc: '群菜单与指令面板', requiresBot: true, page: '/menu' },
  // ai：小程序 pages/ai「大模型设置」在桌面端的对应独立页
  { id: 'ai', name: 'AI 助手', icon: 'ai', desc: '群内对话与知识问答', requiresBot: true, page: '/ai' }
]

// AI 助手的总开关以 `ai_config.aiEnabled` 为唯一事实源（见 actions/ai.js）。
// 其它服务仍按 bot_config.services 的旧口径默认开启；只有 ai 默认关闭 ——
// 「没配大模型却显示已开启」是最典型的假绿。
async function readServiceState(user, coll) {
  const row = await coll('bot_config').findOne({ ...scope(user), type: 'services' })
  const state = (row && row.enabled) || {}
  const out = {}
  for (const s of SERVICES) out[s.id] = state[s.id] !== false
  let aiCfg = null
  try { aiCfg = await coll('ai_config').findOne({ ...scope(user) }) } catch (e) { aiCfg = null }
  out.ai = !!(aiCfg && aiCfg.aiEnabled === true)
  return out
}

function regAll(reg) {
  // ── 环境自检 ──
  reg('env/check', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const checks = []
    const push = (key, label, passed, detail) => checks.push({ key, label, passed: !!passed, detail: detail || '' })

    push('login', '登录态', true, 'uid=' + String(user.uid).slice(0, 6) + '…')
    push('bot', '激活机器人', !!user.botAppId, user.botAppId ? ('botAppId=' + user.botAppId) : '未绑定激活机器人，业务页将返回空数据（请到「设置」添加 AppID）')

    // QQ 凭据判据：跟着**当前请求注入的机器人凭据**走（来源可能是机器人自身或 .env），
    // 不再只认 process.env —— 否则库里填了 Secret 也会显示「未配置」。
    const cred = qq.currentCred()
    const configured = !!qq.configured
    push('qq', 'QQ 开放平台凭据', configured,
      configured
        ? ('来源：' + (cred.source === 'bot' ? ('当前机器人 ' + cred.appId) : '.env 全局') + '（' + cred.environment + '）')
        : '当前机器人没有 App Secret，.env 也未配置 ⇒ 发送类操作会如实返回 configured:false')
    push('qqmock', 'QQ 接口模式', !qq.MOCK, qq.MOCK ? '当前为 MOCK 演示模式，不会真实调用 QQ 接口' : '真实调用模式')

    const memory = db.isMemory()
    // 判据对齐真实需求「数据不丢」：MongoDB 已连 ✅；或工作台全集合文件落盘 ✅。
    // 不写死 passed:true —— 桌面版默认仅 users 落盘、又没连 Mongo 时仍如实标红。
    const persistAll = String(process.env.BOTBUDDY_PERSIST_COLLS || '').trim() === '*'
    const cloudDbOn = require('../cloudDb').enabled()
    push('db', '数据持久化', !memory || persistAll || cloudDbOn,
      cloudDbOn
        ? 'WorkBuddy 云数据库 workbench_docs：跨发布容器持久，账号 / 机器人凭据 / 配置不丢'
        : !memory ? 'MongoDB 已连接'
          : (persistAll ? '未连 MongoDB（沙箱不提供）：已启用全集合 JSON 文件落盘，重启数据不丢'
            : '未连接 MongoDB，当前为进程内内存集合（仅 users 落盘），重启其余数据即丢'))

    const jwtSet = !!process.env.JWT_SECRET
    push('jwt', 'JWT 密钥', jwtSet, jwtSet ? '已由环境变量注入' : '使用内置开发密钥（生产必须设置 JWT_SECRET）')

    const rows = await coll('user_bots').find({ ownerUserId: user.uid }).toArray()
    push('bots', '机器人清单', rows.length > 0, rows.length ? ('共 ' + rows.length + ' 台') : '尚无机器人，业务功能不可用')

    // 定时调度器：判据是**进程内真实状态**（是否真的起了 node-cron、最近一轮跑没跑过），
    // 不是「代码里有这个文件」。上一轮这里写死 false，接上之后必须改成真读。
    const sch = require('../scheduler').status()
    push('scheduler', '定时调度器',
      sch.started && !!sch.lastTickAt,
      sch.started
        ? (sch.lastTickAt ? ('已运行 · 本进程已跑 ' + sch.runs + ' 轮，最近 ' + sch.lastPlanKey + '，真实发送 ' + sch.totalSend + ' 条') : '已启动但还没跑过一轮（每 60s 一轮，最多等 1 分钟）')
        : '未启动（设置 SCHEDULER_OFF=1 会关闭；当前进程未挂载）')
    // 事件网关：判据是**真实连接状态**（WS 是否 online），不是「代码里有这个文件」。
    // 没有网关 ⇒ 机器人收不到任何消息，用户侧表现就是「发消息一直显示 …，永远不回复」。
    const gw = require('../qqGateway').statusAll().find((s) => s.appId === String(user.botAppId || ''))
    // 「在线」≠「收得到消息」。单聊/群@位（1<<25）若被平台 4014 砍掉，连接照样显示 online，
    // 但私聊与群@消息永远进不来——用户侧就是「在线却不回复」。必须把这一位单独判出来。
    const c2cOn = !!gw && !!(Number(gw.intents || 0) & (1 << 25))
    push('gateway', '事件网关（WebSocket）',
      !!gw && gw.state === 'online' && c2cOn,
      gw
        ? (gw.state === 'online'
          ? (c2cOn
            ? ('已连接 · 已收 seq=' + (gw.seq === null ? '-' : gw.seq) + ' · intents=' + gw.intents + ' · 单聊/群@已订阅')
            : ('连接在线但未订阅单聊/群@事件（intents=' + gw.intents + '）：收不到私聊和群@消息。' + (gw.degradedReason || '请在 QQ 开放平台确认已开通「单聊/群聊」能力后点重连')))
          : (gw.state + (gw.lastError ? ('：' + gw.lastError) : '（正在连接…）')))
        : '未启动：本进程没有该机器人的网关连接（GATEWAY_OFF=1，或机器人未激活/无 AppSecret）')
    // 凭据来源有两条：.env 的 QQ_BOT_SECRET，或库里某台机器人自己的 App Secret
    // （回调地址带 ?appId= 时按它取 secret）。两条都没有 ⇒ 所有回调 503。
    const qqSign = require('../qqSign')
    const envSecret = !!String(process.env.QQ_BOT_SECRET || '').trim()
    let botSecretCount = 0
    try {
      const withSecret = await coll('user_bots').find({ ownerUserId: user.uid }).toArray()
      botSecretCount = withSecret.filter(b => !!b.appSecret).length
    } catch (e) { /* 查不到按 0 处理，下面的判据会如实标红 */ }
    const webhookReady = envSecret || botSecretCount > 0
    push('webhook', 'QQ Webhook 验签分发', webhookReady,
      webhookReady
        ? ('Ed25519 验签就绪（' + (envSecret ? '.env 的 QQ_BOT_SECRET' : ('机器人自身 App Secret × ' + botSecretCount)) + '）· 回调地址必须带 ?appId= 才能定位到该机器人的 secret · 事件按 id 去重入库')
        : '验签代码已就绪但没有任何可用的 App Secret ⇒ /webhook/qq 会对所有回调返回 503（绝不跳过验签放行）')

    if (payload && payload.deep === true) {
      // 旧实现用 getGroupList 打 /v2/groups 测连通性：该端点官方**不存在**，
      // 于是「QQ 接口连通性」永远标红，还会弹「不支持的调用」。
      // 换成真实存在的 getAppAccessToken：能换到 token 才算连通；
      // verifyCredential 只回 token 长度 + 前 6 位，绝不把整串 token 写进自检结果。
      const t0 = Date.now()
      const cred = qq.currentCred()
      const vr = await qq.verifyCredential(cred.appId, cred.secret)
      push('qqapi', 'QQ 接口连通性（换取 access_token）', !!(vr && vr.ok),
        (vr && vr.ok) ? ('耗时 ' + (Date.now() - t0) + 'ms · token 长度 ' + vr.tokenLength)
          : ((vr && vr.error) || '调用失败'))
    }

    const passed = checks.filter(c => c.passed).length
    const total = checks.length
    return ok({
      checks, passed, total,
      summary: passed === total ? '全部通过' : (total - passed) + ' 项未通过：' + checks.filter(c => !c.passed).map(c => c.label).join('、')
    })
  })

  // ── 定时调度器：状态 ──
  // 只回**计数与最近一轮摘要**：details 里带 groupId / 订阅 id，跨账号返回等于泄露他人标识。
  reg('scheduler/status', async ({ user }) => {
    const g = guard(user); if (g) return g
    const st = require('../scheduler').status()
    return ok(st)
  })

  // ── 定时调度器：手动跑一轮 ──
  // 🚨 必须带 botAppId：不带就是「扫全表」，任何登录用户都能触发别人的订阅发消息。
  //    缺 appId ⇒ 400，绝不退化成全局扫描。
  reg('scheduler/tick', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const appId = String(user.botAppId || '').trim()
    if (!appId) return fail('未绑定激活机器人，无法手动触发（避免误跑他人的订阅）', 400)
    const ALLOW = ['feeds', 'digests', 'daily', 'keyword', 'tasks']
    const only = Array.isArray(payload.only)
      ? payload.only.map(String).filter(function (x) { return ALLOW.indexOf(x) >= 0 })
      : null
    if (Array.isArray(payload.only) && payload.only.length && !only.length) {
      return fail('only 里的域都不认识（可选：' + ALLOW.join(' / ') + '）', 400)
    }
    const r = await require('../scheduler').tick(db, {
      force: true,
      markPlan: false,
      botAppId: appId,
      only: only,
      dryRun: payload.dryRun === true,
      forcePeriod: payload.forcePeriod ? String(payload.forcePeriod) : '',
    })
    const steps = (r.steps || []).map(function (s) {
      const x = s.result || {}
      return {
        name: s.name, ok: s.ok, ms: s.ms, error: s.error || '',
        scanned: Number(x.scanned) || 0, due: Number(x.due) || 0,
        pushed: Number(x.pushed) || 0, queued: Number(x.queued) || 0,
        sent: Number(x.sent) || 0, failed: Number(x.failed) || 0,
        missed: Number(x.missed) || 0, skipped: Number(x.skipped) || 0,
      }
    })
    const bad = steps.filter(function (s) { return !s.ok })
    // 🚨 被跳过时必须说清原因：steps 为空 + 只回「本轮完成」= 典型的静默失败
    if (r.skipped) {
      const WHY = {
        'same-minute': '本分钟已经跑过一轮了',
        'already-running': '上一轮还在执行中',
        'locked-by-other-process': '另一个进程正在跑（库锁未过期，约 40 秒后可再试）',
      }
      return ok({ ok: true, skipped: r.skipped, steps: [], sent: 0 },
        '本轮未执行：' + (WHY[r.skipped] || r.skipped))
    }
    return ok({ ok: r.ok, planKey: r.planKey, sent: r.sent || 0, steps: steps, skipped: r.skipped || '' },
      bad.length
        ? ('部分环节失败：' + bad.map(function (s) { return s.name + '（' + s.error + '）' }).join('；'))
        : ('本轮完成：真实发送 ' + (r.sent || 0) + ' 条' + (r.skipped ? ('，跳过原因 ' + r.skipped) : '')))
  })

  // ── 服务开关 ──
  reg('services/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) {
      return ok(SERVICES.map(s => ({ ...s, enabled: false, available: false, note: '未绑定机器人' })), '未绑定激活机器人，全部服务不可用')
    }
    const state = await readServiceState(user, coll)
    let aiCfg = null
    try { aiCfg = await coll('ai_config').findOne({ ...scope(user) }) } catch (e) { aiCfg = null }
    const aiSt = ai.statusOf(aiCfg)
    return ok(SERVICES.map(s => {
      if (s.id !== 'ai') return { ...s, enabled: state[s.id] !== false, available: true }
      // AI 卡片如实显示「是否已配置」：没配 Key 就别显示「已开启」
      return {
        ...s, enabled: state.ai === true,
        available: aiSt.configured,
        note: aiSt.configured ? ('已就绪 · ' + aiSt.model) : aiSt.reason
      }
    }))
  })

  reg('services/toggle', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '')
    if (!SERVICES.some(s => s.id === id)) return fail('未知服务：' + id, 404)
    if (!user.botAppId) return fail('未绑定激活机器人，无法切换服务', 400)
    const on = payload.enabled !== false

    // AI 走 ai_config（与 /ai 页同一事实源），不写 bot_config.services.ai 就完事
    if (id === 'ai') {
      const old = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
      const patch = { aiEnabled: on }
      if (on) {
        let ap = String((old && old.activeProvider) || '')
        if (!ap || ap === 'off' || ap === 'disabled') { ap = 'deepseek'; patch.activeProvider = ap }
        const p = ai.resolve(Object.assign({}, old || ai.DEFAULTS, patch))
        if (!p.ok) return fail('还不能开启 AI 助手：' + p.reason + '。请到「AI 助手」页配置大模型', 400)
      } else {
        patch.activeProvider = 'off'
      }
      await ai.saveConfig(coll, { uid: user.uid, botAppId: user.botAppId, appId: user.botAppId }, patch)
      // bot_config 里仍同步一份，供其它旧逻辑读（不是事实源，只是镜像）
      const state = await readServiceState(user, coll)
      state.ai = on
      const c = coll('bot_config')
      const row = await c.findOne({ ...scope(user), type: 'services' })
      if (row) await c.updateOne({ ...scope(user), type: 'services' }, { $set: { enabled: state, _updateTime: new Date() } })
      else await c.insertOne({ ...scope(user), type: 'services', enabled: state, _updateTime: new Date() })
      return ok({ id, enabled: on }, 'AI 助手已' + (on ? '开启' : '关闭'))
    }

    const state = await readServiceState(user, coll)
    state[id] = on
    const c = coll('bot_config')
    const row = await c.findOne({ ...scope(user), type: 'services' })
    if (row) await c.updateOne({ ...scope(user), type: 'services' }, { $set: { enabled: state, _updateTime: new Date() } })
    else await c.insertOne({ ...scope(user), type: 'services', enabled: state, _updateTime: new Date() })

    return ok({ id, enabled: on }, '已' + (on ? '开启' : '关闭') + '：' + id)
  })
}

module.exports = { regAll }
