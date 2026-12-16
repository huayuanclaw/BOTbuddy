// action 调度器：等价小程序 qq-bot-api 按 event.action 分发。
// 每个 handler：async (ctx) => { ok, code, message, data }
// ctx = { payload, user, coll(name) }
// ⚠️ 这里仅放「骨架 + 示例」，真实业务 handler 从 cloudfunctions/qq-bot-api/index.js 平移而来。
const handlers = {}

function reg(action, fn) { handlers[action] = fn }

// ── 账号体系：注册 / 登录 / 验证码 / 重置密码（真实实现见 ./auth.js）──
// 早期此处是「示例」：auth/send_code 只回 sent:true 不发码、auth/qq_verify_login 不校验 code，
// 等于任何手机号都能登录（假绿）。现已全部替换为真实校验，禁止再退回占位实现。
require('./auth').regAll(reg)

// ⚠️ P3 起删除四处「空骨架」：dashboard/overview、mybot/check、slice/list、command/list。
//    它们原先返回空数组/空对象却 ok:true，是最典型的「假绿」——前端看起来连通了，
//    实际什么数据都没有。现分别由 control.js / settings.js / plugins.js / commands.js 提供真实实现。

// ── P1 第一批：group / subscribe / admin 三个业务域的 action 注册 ──
require('./groups').regAll(reg)
require('./subscribe').regAll(reg)
require('./admin').regAll(reg)

// ── P2 第二批：channel / media / c2c 三个业务域（含频道推送复用的 task/*）──
require('./channel').regAll(reg)
// 2026-11-16：频道（Guild）真实能力入口 channel/op（发送格式 / 撤回 / 子频道增删改 /
// 成员与身份组 / 禁言 / 私信 DMS / 能力矩阵）。全部登录态，绝不进 PUBLIC。
require('./channelOps').regAll(reg)
require('./media').regAll(reg)
require('./c2c').regAll(reg)

// ── P3 第三批：control / commands / settings / profile / plugins ──
// 注册顺序在骨架之后；每个模块导出 regAll(reg)，内部用 _common.js 统一 scope/guard/响应。
require('./control').regAll(reg)
require('./dashboard').regAll(reg) // 仪表盘概览与明细（覆盖 control.js 旧 dashboard/overview）
require('./commands').regAll(reg)
require('./settings').regAll(reg)
require('./profile').regAll(reg)
require('./plugins').regAll(reg)

// ── P4 第四批：定时任务 / 违禁词 / 菜单面板 / 系统自检 ──
// task/* 由 channel.js 整块迁到 tasks.js（原来只有频道推送用的 5 个极简 action，
// 缺 create / stats / logs / logStats / logClear / c2c_targets）。
require('./tasks').regAll(reg)
require('./wordfilter').regAll(reg)
require('./menu').regAll(reg)
require('./system').regAll(reg)
// ── P5 订阅中心：早报 / 关键词订阅（订阅域 subscribe/* 已在上面注册）──
require('./daily').regAll(reg)
require('./keyword').regAll(reg)
// 标题栏天气跳窗：复用早报的同一套真实天气链（高德优先 → open-meteo 回退），
// 登录态专属、按 botAppId 隔离，绝不进 PUBLIC。
require('./weather').regAll(reg)
// 桌面主人维度的「机器人等级签到」机甲勋章入口：登录态专属、按 botAppId+主人uid 隔离，
// 与群维度 checkin/* 刻意分开，绝不进 PUBLIC。
require('./botCheckin').regAll(reg)

// ── P6 admin 六个子模块：群日历 / 成员标签 / 群公告 / 链接解析 / 签到任务 / 素材库 ──
// 这六个域在云端都在 group_services.js 里，桌面端此前完全没有后端。
// 数据集合名沿用云端（groupEvents / groupTags / groupAnnouncements / linkParserConfigs /
// checkinXxx / bot_media），避免「桌面端另起一套库、两边数据互不可见」。
require('./calendar').regAll(reg)
require('./tags').regAll(reg)
require('./announcement').regAll(reg)
require('./linkparser').regAll(reg)
// 网页版工作台：公众号搜文章的服务端只读代理（桌面端仍走 Electron webview）
require('./wxSearch').regAll(reg)
require('./checkin').regAll(reg)
require('./material').regAll(reg)

// ── 统一积分钱包（2026-11-19）：跨群一份余额，签到赚 / 模块花 / 广告上报接口 ──
require('./points').regAll(reg)

// ── P7：AI 助手独立设置页（对齐小程序 pages/ai「大模型设置」）──
// 配置集合 ai_config 沿用云端同名集合，键 {ownerUserId, botAppId}；
// ai/config/get|set、ai/chat 与小程序契约同名，另补 toggle/test/logs。
require('./ai').regAll(reg)
// 小程序 pages/ai 的第三方服务卡片（高德 / 百度 / 快递100）：独立集合 service_keys，
// 与 ai_config 互不覆盖，字段严格白名单，只回掩码。
require('./apiKeys').regAll(reg)

// ── P8：小程序全量能力对齐 ──
// 群工具 4 分类 23 项（配置/触发命令/交互流水），以及按钮配置与点击响应。
// 两者都按 {ownerUserId, botAppId} 隔离，缺 botAppId 一律 fail-closed。
require('./groupTools').regAll(reg)
require('./interaction').regAll(reg)

// ── P9：统一内容维护（我的花园 / 花园游戏 / 同城助手，含「爱花卉」「同城内容」）──
// 内容不再只存在于源码常量与本地 JSON 池里：/content 页编辑写 bot_content，
// QQ 网关每条消息实时读取覆盖，保存即生效，无需借助 WorkBuddy 改代码。
require('./content').regAll(reg)

// ── P10：文件夹插件运行时（plugin/runtime/*）──
// 与数据库型 plugin/* 并存，既不改 full_list/import/export 的语义。
// 1.2 新增在线数据源凭据 get/set/test（真调 ShowAPI 1164-2 自检）；
// 全部登录态，所有 plugin/runtime/* action 都不进 PUBLIC。
require('./pluginRuntime').regAll(reg)

function dispatch(action, ctx) {
  const h = handlers[action]
  if (!h) return { ok: false, code: 404, message: '未知 action: ' + action }
  return h(ctx)
}

// 密保资料管理：登录态专属（guard(user) 门控），两个 action 绝不进 PUBLIC。
require('./security').regAll(reg)

// ── P11：按官方 OpenAPI 文档真实获取群基本信息 / 频道详情 ──
// 独立通道，不碰 group/info 的本地真值口径。两个 action 都需登录态（guard），
// 因此**不进 PUBLIC**：入口 /api 会自动用 authUser 挡掉未登录请求；
// 当前机器人的 AppID/AppSecret 由 index.js 的 withBotCredential 绑定。
require('./officialInfo').regAll(reg)

// ── 桌面花友游戏（garden/* + gardenGame/*）：复用 localRuntime 花园真源 ──
// 未绑定时主人维度 botAppId|u:<uid>（隔离）；绑定真实 QQ openid 后走 botAppId|<openid>，
// 与 QQ 花园同一条记录（同源）；绑定关系由 garden/openidBind* 管理。均不进 PUBLIC，
// 登录 + 激活机器人门控。
require('./gardenGame').regAll(reg)

// 无需登录的 action 白名单
// auth/logout 也要在这里：token 可能已过期，被鉴权层挡掉就等于「退不出去」；只作废调用方自己那张票。
// 🚨 找回三 action 必须在这里：登录页是未登录态，只注册 handler 不进 PUBLIC 会被入口 401 挡掉
//    （上一版真实断链，守卫漏了入口鉴权层）。安全性由 handler 保证：只回问题文本 / bcrypt 比对答案 /
//    老账号本机重置必须 confirm===true 并落日志。详见 scripts/verify-account-security.js C 段。
const PUBLIC = [
  'auth/login', 'auth/register', 'auth/qq_verify_login', 'auth/send_code', 'auth/reset_password', 'auth/logout',
  'auth/security_question', 'auth/reset_by_security', 'auth/reset_local'
]

module.exports = { dispatch, PUBLIC, reg, handlers }
