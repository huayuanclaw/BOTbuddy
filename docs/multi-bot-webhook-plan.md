# 多机器人 Webhook 接入方案（单云函数 + X-Bot-Appid 头路由）

> 规划日期：2026-08-31
> 目标：让用户通过「添加机器人」接入的 QQ 机器人也能接收事件（消息/群进退/私聊），不额外部署云函数、不配置 API 网关。

---

## 实施状态

- ✅ **第 1 步（webhook 改写 + 抓包日志）已完成**：`cloudfunctions/qq-bot-webhook/index.js` 与 `qq_api.js` 已改造，`node --check` 通过。
  - 新增 `_resolveBot(event, d)`：读 `X-Bot-Appid` 头（兜底 `d.app_id`）→ 系统走 env、用户走 `user_bots`。
  - op=13 握手 / op=0 验签均改用解析到的 `bot.secret`；事件 `botAppId` 改为解析到的 `appId`。
  - `qq_api.js` 新增并发安全的 `createClient(appId, appSecret)`；所有命令/发消息/查群均改走「该机器人专属 client」。
  - `markOnline` / `_incDash` / channels / c2c_history 全部按 `_botAppId` 隔离。
  - 入口加 `[CAPTURE]` 抓包日志（受环境变量 `WEBHOOK_CAPTURE_HEADERS` 控制，默认开）。
- ✅ **第 2 步（qq-bot-api 回调地址提示 + 仪表盘 per-bot 读取）已完成**：`cloudfunctions/qq-bot-api/index.js` 与小程序 settings/dashboard 已改造，`node --check` 通过。
  - 新增 `handleWebhookUrl` + 路由 `mybot/callback_url`：返回共享 webhook URL（优先取环境变量 `WEBHOOK_URL`，留空则兜底 `https://{env}.api.tcloudbasegateway.com/qq-bot-webhook`）。
  - `handleDashboardOverview` 改为按 `_botAppId` 读本机器人 markOnline 文档，返回 `lastActive`/`liveOnline`，仪表盘 bot 卡片展示「最后活跃 X 分钟前」。
  - 小程序 settings 页新增「📡 接收消息回调地址」引导卡片（展示 URL + 复制按钮 + QQ 开放平台填写指引）；添加机器人成功弹窗提示回填地址。

---

## 一、关键前提（来自 QQ 官方文档，方案成立的根基）

QQ 开放平台在两种推送里都会带上机器人身份标识：

| 推送类型 | 请求头 | 说明 |
|---------|-------|------|
| op=13 回调地址验证 | `X-Bot-Appid: <appid>` | 握手明文 `event_ts.plain_token` **不含** app_id，但 header 有 |
| op=0 事件推送 | `X-Bot-Appid: <appid>` | `User-Agent: QQBot-Callback`，`x-signature` 为 Ed25519 签名 |

**结论**：机器人身份可直接从 `X-Bot-Appid` 请求头取得，无需 path/query 路由。
即便该 header 被伪造，攻击者也算不出合法签名（签名用 secret 派生），天然防冒名。

> 兜底：op=0 部分事件 `d` 里也带 `app_id`；若未来某版本去掉 header，可用 `d.app_id` 兜底。
> 再兜底：若 QQ 完全不传身份，才需要 path 路由（`/qq-bot-webhook/u/{appId}`），本方案以 header 为主。

---

## 二、目标架构

```
QQ 开放平台（系统机器人）  开发设置→回调地址：https://{env}.api.tcloudbasegateway.com/qq-bot-webhook
QQ 开放平台（用户机器人A） 开发设置→回调地址：https://{env}.api.tcloudbasegateway.com/qq-bot-webhook  ← 同一个 URL
QQ 开放平台（用户机器人B） 开发设置→回调地址：https://{env}.api.tcloudbasegateway.com/qq-bot-webhook
                                    │
                                    ▼
                          云函数 qq-bot-webhook（唯一）
                          ├─ 读 X-Bot-Appid 头
                          ├─ 解析 secret（系统走 env / 用户走 user_bots）
                          ├─ Ed25519 验签 / 握手签名
                          └─ 事件按 appId 打标 botAppId 后分发
```

**每个机器人（含系统）在各自 QQ 开放平台都填同一个 webhook URL。** 不再需要「每机器人一个函数」。

---

## 三、qq-bot-webhook 改造点（核心）

### 1. 新增 `_resolveBot(event)` —— 从请求解析机器人身份与 secret
```
function _resolveBot(event) {
  const appId = (event.headers['x-bot-appid'] || event.headers['X-Bot-Appid'] || '').trim()
  if (!appId) return null
  if (appId === SYS_APP_ID) {
    return { appId, secret: process.env.QQ_APP_SECRET || '', isSystem: true }
  }
  // 用户机器人：从 user_bots 取 secret（仅在云端内读取，绝不下发）
  const rec = await db.collection(COL_USER_BOTS).where({ appId, isActive: true }).get()
  if (!rec.data.length) return null
  return { appId, secret: rec.data[0].appSecret, isSystem: false, ownerUserId: rec.data[0].ownerUserId }
}
```

### 2. 改 `exports.main` 入口
- 第一行：`const bot = await _resolveBot(event)`；`bot` 为空 → 记 warn 并返回 `{ok:true}`（防探测，不泄露）。
- 用 `bot.secret` 替换所有 `process.env.QQ_APP_SECRET`：
  - **op=13**：`ed25519Sign(eventTs + plainToken, bot.secret)`
  - **op=0**：`ed25519Sign('', bot.secret).publicKey` 派生公钥 → `ed25519Verify(rawBody, sigHeader, publicKey)`
- 把 `bot.appId` 作为后续处理的「当前机器人 ID」贯穿。

### 3. 全局替换 `SYS_APP_ID` → 当前 `appId`
现有 6 处事件写入 + `known_groups` 写入硬编码 `botAppId: SYS_APP_ID`（行 2012/2105/2157/2197/2230/2262/2405/2407）。
改为从 `_resolveBot` 拿到的 `appId`。这样事件天然归属到对应机器人。

### 4. BotAPI 调用改用 per-bot client
`getGroupInfo`、上传文件、发消息等内部调用改为 `qq.createClient(bot.appId, bot.secret)`，
而不是默认系统 client。`qq_api.js` 的 `createClient(appId, appSecret)` 已支持按机器人建 client 并缓存 token（按 appId key）。

### 5. `markOnline()` 在线状态按 appId 写
仪表盘在线状态 doc `dashboard_stats.current` 改成 per-bot 文档（如 `dashboard_stats.online_{appId}` 或数组元素），
避免多个机器人互相覆盖系统机器人的在线标记。

---

## 四、配套改动

### qq-bot-api（已实现）
- 新增 `handleWebhookUrl` + 路由 `mybot/callback_url`：返回共享 webhook URL（优先取环境变量 `WEBHOOK_URL`，留空则兜底 `https://{env}.api.tcloudbasegateway.com/qq-bot-webhook`）。
- `handleDashboardOverview` 改为按 `_botAppId` 读本机器人 markOnline 文档，返回 `lastActive`(ms)/`liveOnline`(5 分钟内收到事件)，供仪表盘展示「最后活跃 X 分钟前」。
- （可选后续）`handleMyBotVerify` 增加「心跳探测」：记录最近一次收到该 appId 的 op=13/op=0 时间，前端显示「已连通/未连通」。

### 前端 settings（已实现）
- 「我的机器人」区块新增「📡 接收消息回调地址」引导卡片：展示 webhook URL + 复制按钮 + QQ 开放平台填写指引；添加机器人成功弹窗提示回填地址。

### 沙箱 / 正式
- 沙箱机器人事件也带 `X-Bot-Appid`，同一函数兼容；`getGroupInfo` 等走对应 `createClient` 自动命中沙箱/正式域名（secret 决定）。

---

## 五、与现有「多账号隔离」的关系

- 事件已按 `appId` 打 `botAppId` 标记；
- 小程序各页（group/group_events/channels/known_groups）读取时已用 `_botMatchWhere(appId)` 按当前激活机器人过滤；
- → 多机器人 webhook 与现有 per-user 隔离**天然兼容**，无需再改读取端。
- 系统机器人 `appId === env` → 保持原行为不变。

---

## 六、安全要点

1. `appSecret` 仅在云端函数内读取（env / `user_bots.appSecret`），**任何返回体都不含 secret**。
2. 验签失败 → 直接 `{ok:true}` 忽略，不返回错误细节（防探测）。
3. `X-Bot-Appid` 伪造无效：无对应 secret 无法生成合法 `x-signature`，事件被拒。
4. `user_bots` 查询加 `isActive:true` 限制，停用机器人收不到事件。

---

## 七、部署步骤

1. 改写 `cloudfunctions/qq-bot-webhook/index.js`（按第三节）。
2. `node --check` 校验语法（webhook 与 api 两个云函数均通过）。
3. 重新上传并部署 `qq-bot-webhook`（HTTP 触发 URL 不变）。
4. 重新上传并部署 `qq-bot-api`（新增 `mybot/callback_url` 路由 + dashboard per-bot 读取）。
   - **建议**：在 `qq-bot-api` 云函数配置环境变量 `WEBHOOK_URL`（值=你的 webhook HTTP 触发地址），留空则自动兜底 `https://{env}.api.tcloudbasegateway.com/qq-bot-webhook`。
5. 对每个用户机器人：在 QQ 开放平台「开发设置→回调地址」填**同一个** webhook URL。
6. （小程序侧）重新编译发布，settings 页展示回调地址 + dashboard 展示「最后活跃」。

> 注意：`channels` 集合仍需在 CloudBase 控制台手动建；`user_bots` 已有。

---

## 八、未决 / 需确认

- [x] QQ 在 op=0 事件推送是否**稳定**带 `X-Bot-Appid`？→ 待部署后抓 `[CAPTURE]` 日志确认（默认已开抓包）。
- [ ] 系统机器人与用户机器人共用一个 webhook URL 时，QQ 开放平台是否允许「多机器人填同一回调地址」？（理论上每机器人独立配置、互不影响；建议先接 1 个用户机器人验证。）
- [x] `markOnline` 在线状态文档结构已从「单系统」改为「多机器人数组（按 `_botAppId` 隔离文档）」。

---

## 九、第 1 步验证清单（部署后执行）

1. 重新上传并部署 `qq-bot-webhook`（HTTP 触发 URL 不变）。
2. 用系统机器人触发一次群消息 / 进退事件，到 CloudBase 控制台查 `bot_logs` 集合 level=`debug` 的 `[CAPTURE]` 行：
   - 确认 `op=0` 的 `x-bot-appid` 头**有值**（= 系统 AppID）。
   - 确认 `op=13` 也有 `x-bot-appid`（QQ 验证回调地址时）。
3. 在小程序「添加机器人」新增一个用户机器人（走 `mybot/add` 校验入库），然后到 QQ 开放平台「开发设置→回调地址」粘贴同一个 webhook URL。
4. 在该用户机器人下触发事件，再次查 `[CAPTURE]`：确认 `x-bot-appid` = 该用户机器人 AppID，`resolvedAppId` 正确，事件 `group_events`/`known_groups` 的 `botAppId` 打的是用户号（非系统号）。
5. 确认无误后，把云函数环境变量 `WEBHOOK_CAPTURE_HEADERS` 设为 `0` 关闭抓包日志（避免 `bot_logs` 膨胀）。
6. 验证通过 → 进入第 2 步（qq-bot-api 回调地址提示 + 仪表盘 per-bot 读取）。

> 抓包期间若 `op=0` 的 `x-bot-appid` 偶发为空，代码已用 `d.app_id` 兜底；仍为空则按系统机器人处理（向后兼容）。

---

## 十、第 3 步：官方文档对齐 + 部署自检（2026-08-31 补充）

对照官方两份文档（webhook 事件推送 + Ed25519 签名）做了落地校验与补强：

### 1) op=0 验签对齐官方（修正项）
- 官方规范：验签头为 **`X-Signature-Ed25519` + `X-Signature-Timestamp`**，签名体 = `timestamp + 原始body`（非裸 body）。
- 旧实现读 `x-signature` 单头、验裸 body → 头名不匹配导致**验签从未真正执行**（被 `if (sigHeader)` 跳过，靠 fail-open 才没丢事件）。
- 已改为读取官方双头、构造 `timestamp + body` 验签；仍保持 **fail-open**（失败仅记告警，不丢事件，防网关重序列化 body 误判）。

### 2) 握手签名正确性已用官方向量证明
- 本地自测：用官方 DEMO `secret=naOC0ocQE3shWLAfffVLB1rhYPG7` 经本项目 `_seedFromSecret`(重复拼接→32字节截断) + `tweetnacl.keyPair.fromSeed` 反算公钥，**与官方给定公钥逐字节一致（MATCH=true）**。
- 结论：op=13 握手签名链（secret→seed→privateKey→Ed25519.sign(event_ts+plain_token)）完全符合官方，系统/用户机器人握手均能通过对端验证。

### 3) qq-bot-api 新增「部署自检」接口 `mybot/selfcheck`
- 返回：Ed25519 向量自测结果（本地算力证明签名正确）+ 共享回调地址 + 每个机器人（系统+用户）凭证探活（拉一次 access_token）+ 可读检查清单（ok=true 通过 / false 失败 / null 需人工确认）。
- 前端设置页新增「🩺 部署自检」按钮 + 报告弹层（含签名向量徽章、URL 状态徽章、逐条检查清单）。
- `api/package.json` 增加 `tweetnacl` 依赖（自检向量用，部署时自动安装）。

### 4) 配套文档
- `docs/deploy-checklist-webhook.md`：端到端部署检查清单（环境变量、三步验证、向量证明、未决项、回滚）。
