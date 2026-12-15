# 多账号登录数据隔离缺陷 — 修复方案

> 日期：2026-08-31
> 影响模块：小程序（miniprogram）+ 云端函数（qq-bot-api）
> 缺陷：非管理员账号登录后，功能页仍显示管理员此前添加的机器人相关信息

---

## 一、根因定位

| 项目 | 说明 |
|------|------|
| 现象 | 用户用非管理员账号登录小程序，仪表盘 / 控制 / 设置等页面展示的是管理员那台机器人的名称、AppID、运行状态等 |
| 直接原因 | `dashboard/overview`、`control/status`、`settings/token_info`、`settings/bot_info` 四个数据接口**完全忽略 `event.token`**，直接读取**全局单文档** `dashboard_stats.current` 与全局 `bot_config(core_config)`，而这些数据属于系统/管理员那台机器人 |
| 能力本就具备 | 前端 `request.js` 每个请求都注入 `payload.token`，云函数路由也把 token 透传为 `event.token`——这四个 handler 只是**没有用**它做隔离 |
| 对照（正确的部分） | `mybot/*`、`profile`、`settings` 的「我的机器人」已按 `user_bots` + `ownerUserId` 隔离，是正确的参照实现 |

**结论**：缺陷不在前端门控（门控 `mybot/check` 已是 per-user），而在「功能页实际拉取的数据」未做按用户隔离——任何登录态都会拿到同一份全局快照。

---

## 二、修复改动

### 1. 后端 `cloudfunctions/qq-bot-api/index.js`

- 新增 `_resolveActiveBot(event)`：从 `event.token` 解析当前用户，取其 `user_bots` 中激活机器人，返回 `{ user, bot }`（`user=null`=匿名，`bot=null`=已登录但未绑机器人）。
- 新增 `_isSystemBot(scope)`：判断激活机器人是否即云端环境变量 `QQ_APP_ID` 指定的系统机器人。
- **`handleDashboardOverview`**（同时修复 `control/status`，因其委托本函数）：
  - 带 session 且已绑定机器人时，`botName/appId/environment/botStatus` **取自本人 `user_bots`**；
  - 仅当「匿名（登录页可用性检测）」或「本人即系统机器人」时，才返回全局 `dashboard_stats.current` 的运行计数（消息数、在线状态、Token 等）；
  - 独立绑定的机器人：运行时计数**清零**并打 `perUser:true`、`scopedTo:appId` 标记，**绝不展示他人/管理员运行数据**；
  - 已登录但无机器人：`needsBot:true` + 中性状态。
- **`handleSettingsTokenInfo`**：未绑定 / 非系统机器人时返回 `perUser:true` 中性文案，禁止越权读取系统 Token。
- **`handleSettingsBotInfo`**：只返回本人激活机器人信息；非系统机器人返回本人绑定信息 + `perUser:true`。

### 2. 前端

- `pages/login/login.js` → `_loginSuccess`：登录成功同步 `globalData` 时，**重置 `activeBotInfo=null`、`hasBotConfig=false`**，避免新账号首帧短暂显示上一账号（管理员）的机器人信息。
- `pages/dashboard/dashboard.js` → `fetchStats`：从按用户隔离的 overview 提取 `bot` 标识（名称/AppID/环境/是否独立绑定）。
- `pages/dashboard/dashboard.wxml` + `.wxss`：新增「当前账号专属机器人」标识卡，直观证明看到的是本人数据，并标注「独立绑定 / 系统机器人」与隔离提示。

> 说明：`settings.js` 经核对已走 `mybot/*`（per-user），无需改动；`mybot/check`、`profile` 本就正确。

---

## 三、隔离验证要点（部署后人工核对）

1. 用管理员账号登录：仪表盘显示系统机器人名称/AppID，状态卡片正常（在线/健康）。
2. 退出 → 用**独立绑定了自有机器人**的非管理员账号登录：仪表盘 `bot` 标识卡显示**该账号自己的**机器人名称/AppID，状态为「独立绑定」，运行计数应为 0/中性；**不得再出现管理员机器人名称**。
3. 用**未绑定机器人**的非管理员账号登录：`needsBot` 提示「尚未绑定机器人」，不展示任何他人信息。
4. 切换账号过程中，首帧不得闪现上一账号的机器人信息（`login.js` 缓存重置生效）。

---

## 四、部署提醒

- **`qq-bot-api` 云函数必须重新上传并部署**（4 个 handler + 2 个 helper 改动，云函数不热重载）。
- 小程序需**重新编译**（`dashboard.js/.wxml/.wxss`、`login.js` 改动）。
- 无需改动数据集合结构（`user_bots` / `ownerUserId` 已具备）。

---

## 五、后续隔离建议（本次未做，按需推进）

群管（`known_groups`）、论坛频道（`channels`）、`bot_logs`、`cmd_history` 等集合当前为**全局共享**，未按 `ownerUserId` 隔离。在「单台系统 QQ 机器人」架构下，这些本就属于系统机器人，前端统一以当前登录用户的激活机器人视角展示即可；若未来演进为「每用户独立 QQ 机器人」真多租户，再将这些集合加 `ownerUserId` 维度并按 `_resolveActiveBot` 过滤。另外 `settings/env_get`、`settings/env_set`（`bot_config core_config`）无管理员校验且为全局写入，建议补 `admin` 权限门禁，避免任意登录用户覆盖系统凭证。
