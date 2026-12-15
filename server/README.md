# BOTbuddy 自托管后端

替代 CloudBase 的三云函数（`qq-bot-api` / `qq-bot-webhook` / `qq-bot-scheduler`），迁移到 Lighthouse 上的 Express + MongoDB。

## 结构
- `src/index.js`：Express 入口，`POST /api`（action 调度器）、`POST /webhook/qq`、`GET /health`。**登录门控 fail-closed**：非 `PUBLIC` 白名单的 action 一律先校验 token。
- `src/db.js`：MongoDB 客户端（替代 `wx-server-sdk`）；**连不上 MongoDB 时自动回退进程内内存集合**并播种演示数据，无外部依赖即可启动/冒烟（重启即丢失）。
- `src/auth.js`：JWT 签发/校验（替代小程序 `session_token` 云校验），**`authUser` 为 async 且真 await 查库**，解析出 `{uid, username, botAppId}`；无激活机器人时 `botAppId=''`（fail-closed，绝不回退系统机器人）。
- `src/qqClient.js`：QQ 开放平台 v2 API 适配层。无凭据 / `QQ_API_MOCK=1` 时统一返回 `configured:false` 的降级结果，**绝不假装成功**。填 `QQ_BOT_APP_ID` / `QQ_BOT_SECRET` 即切真实接口。
- `src/actions/index.js`：action 处理器注册表（从 `qq-bot-api/index.js` 平移业务 handler）。P3 起已删除 4 处 `ok:true` 但返回空数据的骨架（`dashboard/overview` / `mybot/check` / `slice/list` / `command/list`）。
  - `auth.js`（账号：注册 / 登录 / 验证码 / 重置密码，见下节）
  - `groups.js` `subscribe.js` `admin.js`（P1）
  - `channel.js` `media.js` `c2c.js`（P2，含频道推送复用的 `task/*`）
  - `control.js` `commands.js` `settings.js` `profile.js` `plugins.js`（P3）
  - `_common.js`：P3 共用的 `scope(user)` / `guard(user)` / `maskSecret` / 统一响应，**所有归属判定的唯一来源**。

## 已移植 action（125 个）
| 域 | action |
|---|---|
| 群 | `group/list` `group/info` `group/bot_state` `group/mute_get` `group/mute_global` `group/mute` `group/welcome_list` `group/join_requests` `group/approve_join` `group/send_message` |
| 订阅 | `subscribe/list` `subscribe/toggle` `subscribe/delete` |
| 后台 | `admin/stats` |
| 频道 | `channel/list` `channel/sync` `channel/post_op` `channel/perm_op` `channel/schedule_op` `channel/pin_op` `channel/send_message` `task/list` `task/update` `task/toggle` `task/run` `task/delete` |
| 富媒体 | `media/search` `media/send_url` `media/upload_rich` `media/send_bili_video` `media/send_fileinfo` `music/get_url` |
| 单聊 | `c2c/history` `c2c/inbox` `c2c/send` `c2c/recall` |
| 控制 | `control/status` `control/command` `config/read` `log/recent` `log/errors` `report/generate` `dashboard/overview` `dashboard/refresh_token` |
| 命令库 | `command/list` `command/get_default` `command/add` `command/update` `command/delete` `command/toggle` `command/module_toggle` `command/reset_builtin` `command/run` `cmd/history` `keyword/add` `keyword/delete` `keyword/list` `keyword/update` `md/template_*` `md/targets` `md/send` `md/sent_list` `md/broadcast` `md/edit` `panel/set` |
| 设置 | `mybot/list` `mybot/add` `mybot/delete` `mybot/switch` `mybot/get_active` `mybot/verify` `mybot/check` `mybot/callback_url` `mybot/selfcheck` `settings/token_info` `settings/intents_get` `settings/intents_set` `admin/check` |
| 个人中心 | `auth/profile_get` `auth/profile_update` `auth/change_password` `auth/bind_email` `profile/notifications` `profile/notification_read` `settings/smtp_task_query` |
| 插片 | `slice/list` `slice/set_enabled` `plugin/full_list` `plugin/toggle` `plugin/delete` `plugin/export` `plugin/import` |
| 定时任务（P4） | `task/list` `task/stats` `task/create` `task/update` `task/toggle` `task/delete` `task/run` `task/logs` `task/logStats` `task/logClear` `task/c2c_targets` |
| 违禁词（P4） | `wordfilter/list` `wordfilter/add` `wordfilter/batch_add` `wordfilter/update` `wordfilter/toggle` `wordfilter/delete` `wordfilter/clear` `wordfilter/stats` `wordfilter/logs` |
| 菜单面板（P4） | `menu/query` `menu/set` `menu/clear` `panel/list` `panel/set` `panel/delete` `panel/scenes` |
| 系统（P4） | `env/check` `services/list` `services/toggle` |

数据归属一律 `{ownerUserId, botAppId}` 双键隔离；`task/update` 用字段白名单，禁止 `targetGroups` 覆盖原目标。

**P3 系统性安全整改**（守卫 `desktop/scripts/verify-desktop-p3.js` 的 G 节锁死防回退）：
- `authUser` 原漏 `await`（`findOne` 返回 Promise 被当成对象）⇒ 切换机器人后归属键不变、数据串号。已改 async + `await`，`server/index.js` 同步 `await authUser(payload)`。
- `group/list` 原为全表 `find({alive:...})`、`subscribe/list` 硬编码回退 `'bot_demo_1'`、`subscribe/toggle|delete` / `task/toggle` / `c2c/recall` 只按 `id` 查改、`admin/stats` 计数只按 `ownerUserId` ⇒ 全部收敛到 `_common.scope(user)`。
- `admin/check` 只认库里 `platformAdmin === true`（fail-closed）；凭证一律经 `maskSecret` 只回长度+前 6 位；`auth/profile_update` 字段白名单杜绝提权。

## 账号体系（`src/actions/auth.js`）

| action | 说明 | 关键约束 |
|---|---|---|
| `auth/register` | 注册并直接签发 token | 账号 3–32 位不含空格、密码 6–64 位、bcrypt(10) 入库；分两次查重（内存集合不支持 `$or`）；写后回读。**不伪造机器人 AppID**（AppID 必须 8–12 位纯数字，造假会变成「设置页显示已绑定、实际全部调用失败」） |
| `auth/login` | 账号密码登录 | 无 `passwordHash` 的账号提示改用验证码登录 |
| `auth/send_code` | 发验证码 | 5 分钟 TTL、60s 重发间隔、5 次错误上限；未配 `SMS_PROVIDER` 时返回 `{demo:true, devCode}`，**明示演示**，不假装短信已发 |
| `auth/qq_verify_login` | 手机号+验证码登录 | 必须先有未消费的验证码记录，否则 401；手机号未注册则自动建档 |
| `auth/reset_password` | 验证码重置密码 | 同样强制校验 code |

> 历史坑：这三处曾是「示例」——`send_code` 只回 `sent:true` 不发码、`qq_verify_login` 不校验 code ⇒ 任何手机号都能登录。守卫 `desktop/scripts/verify-auth-flow.js`（33 项）锁死，禁止退回占位实现。

**演示账号**：`admin` / `admin123`（可用 `DEMO_ADMIN_PASSWORD` 覆盖）。
**内存模式的账号持久化**：仅 `users` 集合落盘到 `server/.data/users.json`（已 gitignore），重启后仍可登录；其余集合仍是「重启回种子」。接 MongoDB 后该逻辑完全不生效。

## 运行
```bash
cd server
npm install
MONGO_URI=mongodb://127.0.0.1:27017 MONGO_DB=botbuddy JWT_SECRET=xxx npm start
```

## 迁移要点
- 原 `wx.cloud.callFunction({name:'qq-bot-api', data:{action,...}})` → 桌面端 `POST /api {action, token, ...}`。
- 原云函数互调（`qq-bot-api`→`qq-bot-scheduler`）→ 改为内部 `fetch('http://localhost:3000/api')`。
- 鉴权：前端 `api.call` 自动带 `token`（JWT）；后端 `authUser(payload)` 校验（等价 `event.token`）。
- 调度器：把 `qq-bot-scheduler` 的逐轮逻辑迁为 `node-cron` 常驻任务（保留 30s TTL 缓存 / 批量读优化）。

详见 `../docs/desktop-migration-plan.md`。
