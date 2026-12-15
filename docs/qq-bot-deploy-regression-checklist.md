# QQ-Bot 云端部署清单 & 回归测试清单

> 适用范围：BOTbuddy 小程序「花园小助手」纯云端架构（3 个 CloudBase 云函数 + 微信小程序前端）。
> 用途：发版部署核对 + 线上问题回归。每条均含「前置 / 操作 / 期望 / 通过标准」。
> 生成日期：2026-08-31

---

## 一、云函数依赖总览（实测 package.json + require）

| 云函数 | package.json 依赖 | 代码中真实 require | 说明 |
|---|---|---|---|
| `qq-bot-api` | `wx-server-sdk` ~2.6.3、`nodemailer` ~6.9.13 | `nodemailer`（真用，SMTP）；`tweetnacl`（仅 env 探测，非真用） | 出站指令中转 + 邮件发送 |
| `qq-bot-webhook` | `wx-server-sdk` ~2.6.3、`tweetnacl` ~1.0.3 | `tweetnacl`（真用，Ed25519 验签） | QQ 官方 Webhook 入站（HTTP 触发器） |
| `qq-bot-scheduler` | `wx-server-sdk` ~2.6.3 | 无额外 | 定时任务（替代桌面 scheduler.py） |

**关键纠正**：`tweetnacl` 是 **webhook** 的依赖，**nodemailer** 是 **api** 的依赖，二者分属不同函数，不要混装。
`qq-bot-api` 的 env-check 会探测 `tweetnacl`（index.js L2597），但因 api 不真用，探测缺失仅报 warn，**非阻断**，无需把 tweetnacl 加进 api 的 package.json。

三个函数共享 `qq_api.js`（各一份，内容一致）：含 `getToken/refresh`、群/C2C/频道消息、撤回、成员查询/禁言、文件上传等。

---

## 二、部署清单（Deploy Checklist）

### 2.1 前置：环境变量契约（铁律）
三个云函数 **+ QQ 开放平台** 的环境变量必须完全一致：

| 变量 | 用途 | 注意 |
|---|---|---|
| `QQ_APP_ID` | 机器人 AppId | 与开放平台一致 |
| `QQ_APP_SECRET` | 机器人 Secret | **从 `data/bots.json` 复制**；手抄极易混 `I/T`、`O/0`（曾致 100016） |
| `QQ_API_BASE` | BotAPI 基址 | 三函数一致 |
| `QQ_TOKEN_URL` | 取 token 端点 | **必须用新端点 `https://bots.qq.com/app/getAppAccessToken`**；旧 `getAppToken` 已废弃，恒返 503 |

### 2.2 部署步骤
> 三个云函数均**无热重载**：改完必须重新上传并部署。

- [ ] **qq-bot-webhook**：上传部署 → 复制其 **HTTP 触发 URL** → 回填 QQ 开放平台「回调地址」（端口限 80/443/8080/8443）→ 验证 Ed25519 签名通过（op=13 握手）
- [ ] **qq-bot-api**：上传部署 → 确认 `nodemailer` 已随依赖安装（部署日志无 "Cannot find module"）
- [ ] **qq-bot-scheduler**：上传部署 → 确认定时触发器已启用
- [ ] 小程序：微信开发者工具「重新编译」（本次新增 `pages/admin/admin` + app.json 路由 + request 白名单 + WXML 修复）

### 2.3 部署后端到端验证
- [ ] 调环境检查（envcheck 页 / 对应 handler）：`checks` 中 `nodemailer=ok`、`wx-server-sdk=ok`；`tweetnacl` 在 api 函数报 warn 属正常
- [ ] SMTP：设置页「发送测试邮件」成功，正文含发送时间
- [ ] Webhook：QQ 群内发消息 → 机器人能回复（说明事件已入站分发）
- [ ] 验证码：QQ 私聊 bot 发 `/验证码` → 收到 6 位码（说明 SMTP + 验证码链路通）

### 2.4 已知告警（非阻断，勿误判）
| 现象 | 来源 | 结论 |
|---|---|---|
| 环境检查报 `tweetnacl 未安装（签名验证跳过）` | qq-bot-api 的 env 探测 | 正常。签名验证在 webhook，api 不需要 |
| `user_identities` 首次查询报 `collection not exists` | 集合尚未创建 | 首次 `.add()` 自动建集合，后续正常，代码已 try-catch 容错 |

---

## 三、回归测试清单（Regression Test Checklist）

### 3.1 SMTP「Greeting never received」修复
**前置**：CloudBase 标准版（3s 硬超时）；SMTP 配置为 QQ 邮箱（smtp.qq.com）。
- [ ] 用例 R1-端口465（SSL）：设置页发测试邮件 → **期望**成功；**通过标准** `elapsedMs < 2800` 且收到邮件
- [ ] 用例 R2-端口587（STARTTLS）：切换 587 重发 → **期望**成功；**通过标准** `elapsedMs < 2200`
- [ ] 用例 R3-超时兜底：故意填错端口/服务器 → **期望**前端显示分类错误（Greeting 专项提示含"端口切换"），**不**报裸 `Greeting never received` 崩溃
- [ ] 用例 R4-配置读取：超时取 `connectionTimeout/greetingTimeout`（465→2800，587→2200）、`tls.rejectUnauthorized=false`、`pool:true`（index.js L92-93）

### 3.2 三合一登录 + `user_identities` 容错
**前置**：`users` 集合已存在；`user_identities` 可能尚未创建（首次关联自动建）。
- [ ] 用例 R5-用户名注册：新邮箱注册 → 账号建立，`users.email` 唯一
- [ ] 用例 R6-微信/QQ 登录合并：已验证邮箱的微信/QQ 登录 → 命中同 `user_id`（合并锚点 = 已验证邮箱）
- [ ] 用例 R7-身份关联容错：`_findIdentity` 遇集合不存在返回 null（不抛 -502095 崩溃）
- [ ] 用例 R8-并发绑定：`(provider, openid)` 重复插入被唯一索引/代码 try-catch 吞掉，不产生两条
- [ ] 用例 R9-QQ 验证码登录：私聊 `/验证码` → 收到码 → 小程序 `qq_verify_login` 校验通过（5 分钟有效）

### 3.3 后台管理入口
**前置**：存在一个 `users.role==='admin'`（或 `isAdmin===true`）的账号。
- [ ] 用例 R10-权限校验：`settings` 页展开「🛠️ 后台管理入口」→ 点「检测权限」→ **期望**显示 ✅ 已有后台管理权限
- [ ] 用例 R11-进入：点「进入后台管理」→ **期望**跳到 `pages/admin/admin` 4 Tab 页
- [ ] 用例 R12-无权限拦截：用普通账号检测 → 显示 ❌ 无管理权限，跳转被拦截（弹窗而非崩溃）
- [ ] 用例 R13-系统状态：admin 页「系统状态」显示 Webhook 在线 / API 健康 / 集合数 / 心跳
- [ ] 用例 R14-最近事件：`recentEvents` 有数据或「暂无记录」占位，**不**报错
- [ ] 路由核对：`admin/check`、`admin/stats`、`admin/system_status`、`admin/recent_events` 均在 api 路由注册（index.js L3602-3605）
- [ ] 白名单核对：`request.js` 的 `AUTH_FLOW_ACTIONS` 含上述 4 个 admin 动作（防 401 跳转登录）

### 3.4 WXML 方法调用修复（admin 页编译）
**前置**：微信开发者工具重新编译。
- [ ] 用例 R15-编译通过：`admin.wxml` 不再报 `unexpected token '.'`（原 L83 的 `.toFixed` 已移除）
- [ ] 用例 R16-在线时长显示：`stats.dashboardUptime` >0 时显示 `X.Xh`（如 3600→`1.0h`），=0 时显示 `--`（由 JS 预计算 `dashboardUptimeText`）
- [x] 用例 R17-同类隐患已修复：新增 `miniprogram/utils/wxs/util.wxs`（WXS 模块，`trunc`/`indexOf`），在 commands/menu/ai/c2c 四个 wxml 引入并把原生 `.slice`/`.indexOf`/`.substring` 改为 `util.*`；全量扫描 wxml 内原生方法调用已清零，admin 页编译通过

---

## 四、字段 / 路由契约速查
- 集合：`users`（账户主表，`email` 建议唯一索引）、`user_identities`（关联表，`(provider,openid)` 建议复合唯一索引）、`user_bots`、`dashboard_stats`、`group_events`、`bot_logs`
- admin 路由：`admin/check`（判 `role==='admin'`）、`admin/stats`、`admin/system_status`、`admin/recent_events`
- 生产加固（非阻断）：CloudBase 控制台为 `users.email`、`user_identities(provider,openid)` 建唯一索引，防并发脏数据

## 五、回滚与排查
- 回滚：云函数「版本管理」回退上一版本；小程序开发者工具「上传」覆盖
- 503 token：查 `QQ_TOKEN_URL` 是否用了旧 `getAppToken` → 改 `getAppAccessToken`
- 100016：查 `QQ_APP_SECRET` 是否手抄错（I/T、O/0）→ 从 `data/bots.json` 复制
- SMTP 超时：优先确认端口（465 压到 2800ms 极限）；反复失败需升级套餐或换腾讯云 SES API
