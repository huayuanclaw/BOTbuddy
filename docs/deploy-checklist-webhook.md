# 多机器人 Webhook 部署检查清单（同城助手机器人）

> 配套方案：`docs/multi-bot-webhook-plan.md`
> 配套接口：`qq-bot-api` 的 `mybot/selfcheck`（小程序设置页「🩺 部署自检」按钮可直接跑）
> 官方文档：
> - Webhook 事件推送：https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/webhook.html
> - 签名算法（Ed25519）：https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html

---

## 一、必须重新部署的云函数

| 云函数 | 改动 | 是否必重新部署 |
|--------|------|----------------|
| `qq-bot-webhook` | 多机器人 X-Bot-Appid 路由 + op=0 验签对齐官方 + per-bot 在线状态 | ✅ **必须** |
| `qq-bot-api` | 新增 `mybot/callback_url` / `mybot/selfcheck` + 仪表盘 per-bot 读取 | ✅ **必须** |
| 小程序 | 设置页「回调地址引导」+「部署自检」+ 仪表盘「最后活跃」 | ✅ 重新编译 |

> 三个云函数都不热重载，改完必须重新上传部署。

---

## 二、环境变量（CloudBase 控制台 → 云函数配置）

### qq-bot-webhook（接收端）
- `QQ_APP_ID` / `QQ_APP_SECRET` / `QQ_API_BASE` / `QQ_TOKEN_URL`：与 QQ 开放平台一致（系统机器人）。
- `WEBHOOK_CAPTURE_HEADERS`：抓包开关。**部署后先留 `1`（开）**，用于确认 op=0 带 `X-Bot-Appid`；确认后改 `0` 关闭。

### qq-bot-api（出/入站中转）
- `WEBHOOK_URL`（**建议配**）：共享回调地址，如 `https://d8gcdoa9h7d98e3aa-1425488670.ap-shanghai.app.tcloudbase.com/webhook`。
  - 不配也能用：函数会按 `TCB_ENV` 兜底构造 `https://{envId}.ap-shanghai.app.tcloudbase.com/webhook`，但建议显式配置避免环境名误判。
- `QQ_APP_ID` / `QQ_APP_SECRET`：与 webhook 一致（用于自检里的系统机器人凭证探活）。
- `tweetnacl`：已在 `package.json` 声明依赖，部署时自动安装（自检向量校验用）。

---

## 三、端到端验证步骤

### 步骤 1：部署后跑「部署自检」
小程序 → 系统设置 → 我的机器人 → **🩺 部署自检**。预期结果：
- ✅ 签名向量「通过」（本地用官方 DEMO 反算公钥比对，证明 Ed25519 密钥派生正确）。
- ✅ 回调地址「已配置」或「兜底」。
- 每个机器人「凭证有效」（拉一次 access_token 成功 = AppID/Secret 正确）。

### 步骤 2：确认 op=0 携带 X-Bot-Appid（第 1 步验证项）
1. 触发任意机器人一次事件（在 QQ 里 @机器人 / 发私聊 / 群进退）。
2. CloudBase 控制台 → 云函数 `qq-bot-webhook` → 日志（`bot_logs` 集合，level=`debug`）。
3. 找 `[CAPTURE] op=0 x-bot-appid=111...` 行：
   - **有值且等于对应 AppID** → 多机器人路由成立，可关闭抓包。
   - **为空** → op=0 不带该头，事件将按 `d.app_id`（群事件通常无）兜底，多机器人路由可能错乱；此时应回退为「单系统机器人」或改用路径区分方案。
4. 确认后把 `WEBHOOK_CAPTURE_HEADERS` 设为 `0` 并重新部署 webhook。

### 步骤 3：配回调地址（让用户机器人能收消息）
对每个机器人（系统 + 用户）：
1. 登录 QQ 开放平台 → 你的机器人 → 开发设置 → **回调地址**。
2. 粘贴同一个共享地址（设置页「📡 接收消息回调地址」卡片里可一键复制）。
3. 保存。QQ 会发 op=13 握手，webhook 用该机器人自己的 Secret 签名返回，**通过即连通**。

> 若只填了地址却收不到消息：检查 (a) webhook 是否已重新部署；(b) 开放平台「公网回调」开关；(c) 看 `[CAPTURE]` 日志确认请求到达。

### 步骤 4：手动创建集合
CloudBase 控制台 → 数据库 → 新建集合 `channels`（频道同步用，webhook 写入、小程序读取）。其余集合（`user_bots`/`group_events`/`known_groups`/`dashboard_stats` 等）已存在或运行时自建。

---

## 四、签名算法正确性（已用官方向量证明）

官方 DEMO：
```
secret = naOC0ocQE3shWLAfffVLB1rhYPG7
publicKey(官方) = [215,195,98,254,120,174,248,31,242,50,135,180,147,98,139,93,176,42,60,79,227,11,33,94,77,25,96,155,93,118,103,58]
```
本项目的 `_seedFromSecret` 派生出的种子 = `naOC0ocQE3shWLAfffVLB1rhYPG7naOC`（secret 重复拼接至 ≥32 字节后截断），再经 `tweetnacl` 的 `keyPair.fromSeed` 反算，**与官方公钥逐字节一致**（本地自测 MATCH=true）。

推而广之：
- op=13 握手：`signature = Ed25519.sign(privateKey, event_ts + plain_token)` —— 与官方一致。
- op=0 验签：用 `X-Signature-Ed25519`（hex）+ `X-Signature-Timestamp`，签名体 = `timestamp + 原始body`，公钥由同一 secret 派生 —— 已对齐官方。
  - 实现保持 **fail-open**：验签失败仅记告警、不丢事件（避免网关重序列化 body 导致误判）。

---

## 五、未决 / 风险点

- [ ] **op=0 是否稳定带 `X-Bot-Appid`**：取决于 QQ 实现，官方文档仅示例 op=13 带该头。已用 `[CAPTURE]` 抓包机制待你确认。
- [ ] **多机器人共用同一回调 URL**：QQ 是否允许每机器人填同一个地址，理论上互不影响，建议先接 1 个用户机器人验证。
- [ ] **body 字节一致性**：云函数网关可能对 body 重序列化，导致 op=0 验签失败（已 fail-open 兜底）。
- [ ] **channels 集合**需手动建，漏建会导致频道同步静默失败（不影响群/消息）。

---

## 六、回滚

若多机器人路由异常：把 `qq-bot-webhook` 的 `WEBHOOK_CAPTURE_HEADERS` 设回 `1` 抓包定位；必要时将 `_resolveBot` 在未识别 AppID 时回退为系统机器人（当前是「忽略未知机器人」，更严格）。
