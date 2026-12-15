# AI 大模型机器人级隔离修复说明

> 触发问题：即便用户没有配置或启用大模型，仍能使用大模型能力 → 说明系统未做严格的「机器人级」隔离。
> 本次修复覆盖 4 条隔离规则，含真机 QQ 触发层（webhook）、小程序配置/对话层（qq-bot-api）、前端 ai 页门控、以及命令库保存语义。

---

## 一、隔离失效根因

| # | 位置 | 根因 |
|---|------|------|
| 1 | `qq-bot-webhook/index.js` → `aiReply()` | 取 AI 配置时，若本机器人没有专属配置，会**兜底 `db.collection(ai_config).limit(1).get()` 任意取一条**——在机器人 A 未配置时，直接读到机器人 B（或他人）的 AI Key。**这是「没配置也能用大模型」的最直接泄漏点。** |
| 2 | `qq-bot-api/index.js` → `handleAiConfigGet/_getAiConfig` | 用 `_activeBotAppId(event)` 解析 appId，它**未绑定机器人时会回退到系统机器人 env 的 appId**——一个没有任何机器人、也从没配过大模型的用户，会「看到/使用」系统机器人的共享配置。 |
| 3 | `qq-bot-api` → `handleCommandUpdateBuiltin` | ① 不校验该命令归属的机器人是否真为本人/激活，存在写入他人或系统命令库的可能；② 写入失败时**仍返回 ok(persisted:false)**——管理员以为已保存到云端命令库，实际没持久化，属假成功。 |
| 4 | `ai.js`（前端） | 后端返回「未配置」时前端 `aiEnabled = cfg.aiEnabled !== false`，把「无配置」当成了「已启用」，页面误导显示 AI 开着；且未绑机器人时聊天/保存仍可点。 |

---

## 二、修改内容

### A. webhook 真机触发层（核心泄漏点）
`cloudfunctions/qq-bot-webhook/index.js` — `aiReply(userId, text, appId)`
- 删除「任意取一条」的全局兜底。
- 改为严格读取：
  - **系统机器人**（`appId === env.QQ_APP_ID`）：匹配 `{botAppId: appId}` **或** 历史孤儿 `{botAppId: 不存在}`（兼容旧单 bot 全局配置）。
  - **用户机器人**：仅匹配 `{botAppId: appId}`，无则返回 `null` → 走「未配置 AI / 收到～」文案，**绝不借用他人 Key**。
  - 未传 appId：一律视为未配置，返回 `null`。
- 这样机器人 A 没配/关了大模型，真实 QQ 触发时不会再用机器人 B 的配置。

### B. qq-bot-api 小程序配置/对话层
`cloudfunctions/qq-bot-api/index.js`

1. 新增 `_aiTenantAppId(event)`：
   - 显式传 `botAppId` 且**确为本人**的机器人 → 用之；
   - 否则取本人**已绑定且激活**的机器人（`user_bots` 校验 ownerUserId+appId）；
   - 两者皆无 → 返回 `''`（无 AI 归属），**不再回退到系统机器人共享 key**。
2. `handleAiConfigGet`：用 `_aiTenantAppId`；无归属返回 `{ aiEnabled:false, activeProvider:'off', needBot:true }`；**未配置不再默认 `aiEnabled:true`**。
3. `handleAiConfigSet`：无有效归属 → `403「请先绑定并激活一个机器人」`；写入始终打 `botAppId` 标归属。
4. `_getAiConfig`：改为返回 `{ cfg, appId }`；`handleAiChat` 无归属 → `403`，无配置 → `400「尚未配置 AI」`。保证只有「已绑机器人 + 已启用 + 已配 Key」的租户才能真正调起 LLM。

### C. 前端 ai 页门控（`miniprogram/pages/ai/`）
- `ai.js`：
  - `onLoad` 增加 `_checkBotGate()`（调 `mybot/check`）设定 `needsBotConfig/activeBotInfo`；
  - 新增 data `needsBotConfig/botGated/activeBotInfo`；
  - `loadConfig`：未绑机器人或 `needBot` → 显示为关闭态（`off`），并如实反映「未启用」而非默认开启；
  - `saveConfig` / `sendChat`：未绑/无归属时弹窗拦截，禁止保存或发起 AI 对话。
- `ai.wxml`：标题下新增「🔒 机器人隔离」横幅（未绑/未启用时提示），说明每机器人配置彼此隔离。
- `ai.wxss`：新增 `.ai-botgate*` 样式。
- `utils/mock.js`：补 `mybot/check`、`mybot/get_active`（演示模式返回 hasBot=true），避免演示预览被门控误拦截。

### D. 命令库保存语义（规则 4）
`cloudfunctions/qq-bot-api/index.js` — `handleCommandUpdateBuiltin`
- 写入前校验当前激活机器人**确属本人且已激活**，否则 `403`，杜绝把命令改到他人/系统命令库；
- 「系统命令库」= 当前机器人作用域的 `command_overrides + type='builtin_override'`（云端 DB 持久层），与 `custom_commands`（用户自定义命令库）严格分离，绝不混写；
- 去掉「假成功」：写入失败不再返回 `ok(persisted:false)`，改为先尝试 `add` 自愈（CloudBase 自动建集），仍失败则返回明确的 `fail`，保证「保存」= 真正落库。

---

## 三、如何验证

1. **重新上传部署两个云函数**（不热重载）：
   - `qq-bot-api`、`qq-bot-webhook`。
2. **前端重新编译**小程序（含 ai 页 + mock 改动）。
3. 用**未绑定机器人的账号**打开「大模型设置」→ 应显示 🔒 横幅、AI 为关闭态、无法保存/无法发起对话；在 QQ 里对该机器人发 AI 相关命令 → 不会被其他机器人配置接管。
4. 绑定**机器人 A**并配置启用 deepseek → 发命令正常回复；
   - 绑定**机器人 B**（不配置/关闭 AI）→ 发同样命令应提示「未配置/未启用」，**绝不复用 A 的 Key**；
   - 再切回 A → 仍正常，证明各机器人设置彼此独立、互不串用。
5. 管理员在系统机器人的命令库编辑内置命令 → 保存提示「已保存到该机器人的云端命令库」；下拉刷新仍是你改的内容（不再退回系统默认），且不污染普通用户的用户自定义命令库。

---

## 四、说明
- `handleAiChatAbort` 仅翻转取消标志，sessionId 为随机值，跨租户碰撞概率可忽略，未单独加归属校验。
- `_aiTenantAppId` 增加一次 `user_bots` 查询，属轻量读，对性能影响可忽略。
- 本页/本接口之外的零星 `bot_logs` 诊断读取等历史遗留项不属本次范围，如需可另开核查。
