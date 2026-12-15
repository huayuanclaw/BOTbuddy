# BOTbuddy 机器人管理后台 —— 云函数与数据库设计规范 v3

> 基于 `cloudfunctions/qq-bot-api/index.py`（Python 3.11，50 个 action）与 `data/*.json` 数据模型
>
> **运行环境**：**Python 3.11**（云函数 + 桌面端机器人进程统一）
>
> **最后更新**：2026-08-28（改写为 Python 版本 + 补充部署指南）

---

## 一、架构总览

```
┌──────────────┐     wx.cloud.callFunction      ┌──────────────────┐
│  微信小程序    │ ──────────────────────────▶   │  qq-bot-api 云函数  │
│  (14个页面)   │   { name:'qq-bot-api',         │  (统一入口 + action │
│              │    data:{ action:'...' } }      │   路由分发, 50路)   │
└──────────────┘                                └────────┬─────────┘
                                                        │
                                               ┌────────▼─────────┐
                                               │  CloudBase 云数据库  │
                                               │  (17 个集合)        │
                                               └────────┬─────────┘
                                                        │
┌──────────────┐     轮询消费 bot_kv 队列       ┌────────▼─────────┐
│ 桌面控制面板   │ ◀──────────────────────────── │  Python 3.11      │
│ (Python/Tk)  │     WebSocket + 文件监听        │  机器人主进程      │
└──────────────┘                                └──────────────────┘
```

### 核心设计原则

| 原则 | 说明 |
|------|------|
| **单一云函数** | `qq-bot-api` 通过 `event.action` 字符串路由到 50 个处理函数，避免云函数数量膨胀 |
| **单一数据源** | 桌面面板（Python 3.11）与小程序共享同一套 CloudBase 云数据库 |
| **命令队列模式** | 写操作通过 `bot_kv` 集合下发指令，机器人进程异步消费（解耦小程序与机器人） |
| **OPENID 注入** | 服务端通过 `cloud.getWXContext()` 注入真实 OPENID，防止伪造 |
| **Mock 降级** | 小程序 `request.js` 支持 demo 模式（本地 mock 数据），无需真实云环境即可开发调试 |

---

## 二、云函数清单

### 基本信息

| 属性 | 值 |
|------|-----|
| **名称** | `qq-bot-api` |
| **触发方式** | 小程序端 `wx.cloud.callFunction({ name: 'qq-bot-api', data: { action: 'xxx', ... } })` |
| **运行时** | **Python 3.11**（tcb-cloud-sdk） |
| **入口文件** | `cloudfunctions/qq-bot-api/index.py` |
| **依赖** | `tcb-cloud-sdk>=1.0.0` + `python-dateutil>=2.8.0`（见 requirements.txt） |
| **配置文件** | `config.json`（runtime: Python3.11, memorySize: 256MB, timeout: 60s） |
| **统一返回格式** | `{ code: 0, ok: true, message: 'success', data: {...} }` 或 `{ code: !0, ok: false, message: 'error', data: null }` |

### Action 完整清单（50 个，分 14 个模块）

---

#### 模块 1：仪表盘 Dashboard（1 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 1 | `dashboard/overview` | handleDashboardOverview | 无 | `{ status, pid, uptime, wsConnected, tokenAge, memoryMB, todayMessages, activeUsers, activeGroups, errors1h, hotGroups:[], lastError, todayCommands, pluginCount, modulesEnabled, broadcastGroups, templateCount, pendingEvents, _updateTime }` | 从 `dashboard_stats` 取 `_updateTime` 降序最新一条统计快照 |

**对应页面**：`pages/dashboard/dashboard`

---

#### 模块 2：控制面板 Control（5 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 2 | `control/status` | handleControlStatus | 无 | 同 #1 | 复用仪表盘快照返回当前状态 |
| 3 | `control/command` | handleControlCommand | `command: string` | `{ command }` | 写入 `bot_kv` 队列（key=`control_command`），机器人进程消费执行。合法值：`start` / `stop` / `restart` / `reload` / `clear_cache` / `test_connection` / `report` / `switch_ai` |
| 4 | `config/read` | handleConfigRead | 无 | `{ yamlContent, envFile, prodYamlContent, _updated }` | 读 `bot_config` 中 `type='core_config'` 的文档 |
| 5 | `config/save` | handleConfigSave | `yamlContent?, prodYamlContent?, envFile?` | null | upsert 写入 `bot_config` 的 core_config 文档 |
| 6 | `log/recent` | handleLogRecent | `limit?: number`（默认50，上限200） | `Log[]` | 从 `bot_logs` 按 `_createTime` 降序取最近 N 条 |

**对应页面**：`pages/control/control`

---

#### 模块 3：群管理 Group（10 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 7 | `group/list` | handleGroupList | 无 | `Group[]` | 全量返回 `groups` 集合 |
| 8 | `group/mute` | handleGroupMute | `groupOpenid, memberOpenid, duration?:number` | `{ groupOpenid, memberOpenid, duration }` | 写 KV 队列（key=`group_mute`），机器人执行禁言操作 |
| 9 | `group/welcome_list` | handleGroupWelcomeList | 无 | `Welcome[]` | 全量欢迎词配置 |
| 10 | `group/welcome_update` | handleGroupWelcomeUpdate | `id?, groupId, welcomeText, buttons?, enabled?` | null | id 有则 update 无则 add |
| 11 | `group/welcome_delete` | handleGroupWelcomeDelete | `id: string` | null | 删除单条欢迎词 |
| 12 | `group/strategy_list` | handleGroupStrategyList | 无 | `Strategy[]` | 禁言/管理策略列表 |
| 13 | `group/strategy_create` | handleGroupStrategyCreate | `name, type, rules?, groupId?` | null | 新建策略文档 |
| 14 | `group/strategy_update` | handleGroupStrategyUpdate | `id, ...fields` | null | 更新策略字段 |
| 15 | `group/strategy_delete` | handleGroupStrategyDelete | `id: string` | null | 删除策略 |
| 16 | `group/events` | handleGroupEvents | `page?:number, size?:number, groupId?:string` | `{ list, total, page, size, pages }` | 分页查询群事件记录（支持按 groupId 筛选） |

**对应页面**：`pages/group/group`

---

#### 模块 4：论坛频道 Channel（2 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 17 | `channel/post_op` | handleChannelPostOp | `op, channelId?, postId?, content?, title?, format?` | `{ op, channelId, postId }` | 论坛帖子操作。op 枚举 5 个：`create`（发帖）/ `get`（查帖）/ `thread_list`（帖子列表）/ `delete_thread`（删帖）/ `comment`（回帖＝发表评论）。`comment` 走 `POST /channels/{cid}/threads/{tid}/comment`；`thread_author`（平台必填）由服务端查帖子详情取得，**不接受前端传入**。**帖子的精华 / 置顶确实无接口**（传入旧 op `essence`/`unessence`/`pin`/`unpin`/`get_pins` 会返回明确的「官方未开放」提示）。凭证按 `appId` 分派：系统机器人用全局 client，用户机器人用其自身 client，**严禁 fallback**。 |
| 18 | `channel/member_op` | handleChannelMemberOp | `op, channelId?, memberId?, ...payload` | `{ op, channelId }` | 成员操作。op 枚举：`list`（成员列表，仅私域）/ `get_member`（查指定成员）/ `delete_member`（移除成员）/ `mute` / 身份组系列（`role_list`/`role_create`/`role_update`/`role_delete`/`member_roles`/`set_member_role`/`del_member_role`）。路径统一为官方 guild 级 `/guilds/{gid}/members/...`（旧的 `/channels/{cid}/members/` 已废弃）。 |

**对应页面**：`pages/channel/channel`

**已下线（2026-09-16，对照官方 v2 接口清单审计后移除前端入口）**

| action | 下线的 op | 原因与后端行为 |
|---|---|---|
| `channel/channel_op` | `online_nums` | 官方 `get_online_nums` 仅对「音视频/直播(10005)」子频道有效；本项目频道只有论坛(10007)/应用(10006)/分组(4)，实测 403 `code=505007`。后端已前置拦截并返回 `410` + 明确原因。 |
| `channel/perm_op` | `api_perm` | **申请**类：`POST /guilds/{gid}/api_permission` 创建授权链接，需平台内部标识符 + 人工审核，属开放平台后台运营动作，非终端用户可自助触发。后端已前置拦截返回 `410`，原分支已删除。**注意与 `api_perm_list` 区分**（见下方「接口权限自查」）：一个申请、一个只读查询。 |
| `channel/audio_op` | 全部 6 个（播放/暂停/继续/停止/上麦/下麦） | 官方 `content/audio` 与 `mic` 仅对「音频类机器人 + 语音子频道」开放；本机器人未获该类权限且频道无语音子频道。前端 6 个按钮已移除，**底层能力保留**（将来开通音频权限 + 有语音子频道时可恢复入口）。 |
| `channel/member_op` | `info` / `kick` | 与 `get_member` / `delete_member` 是同一接口的重复别名；官方成员接口只有 3 个（列表(私域)/查指定成员/移除成员），别名已废弃。 |
| `channel/post_op` | `pin` / `unpin` / `essence` / `unessence` / `get_pins` | 官方的帖子接口只有 `get_thread` / `get_threads_list` / `put_thread` / `delete_thread` / **`post_comment`（发表评论＝回帖，官方文档目录未收录）**；**帖子置顶/精华确实无接口**（精华只能作用于子频道普通消息的 `message_id`，不能传 `thread_id`）。前端对应按钮已移除，旧 op 返回明确的「官方未开放」提示。 |

> ⚠️ 本行历史误判更正（2026-10）：「官方无评论接口」的结论是**错的** —— 当年用的路径是 v1 残留的 `POST /channels/{cid}/posts/{pid}/comments`（必然 404/`11001`），据此误判后把后端分支和前端按钮一起删了。正确路径是 `/channels/{cid}/threads/{tid}/comment`，现已恢复实现（见上文 `channel/post_op` 的 `comment` op）。

**接口权限自查（2026-10-05 新增）**：`channel/perm_op` 的 `api_perm_list` 是**只读**查询，调官方 `GET /guilds/{gid}/api_permission`，返回该机器人**实际可用**的接口权限列表（每项含 `path` / `method` / `desc` / `auth_status`；`auth_status=1` 表示已授权）。`guildId` 允许用子频道 ID 反查。

- **用途**：收到 `11253`（官方语义「检查应用权限不通过，该机器人应用未获得调用该接口的权限，需要向平台申请」）时，这是唯一能**问平台要事实**的手段，用于区分两种根因 ——
  - 目标 path **不在列表里** ⇒ **应用级**未开放，只能向 QQ 开放平台申请（代码侧无解）；
  - 目标 path **在列表里但 `auth_status=0`** ⇒ **频道级**缺授权，可由频道管理员在频道内授权后重试。
- **凭证**：必须按 `appId` 分派 client（接口权限是 per-app 的），用系统机器人去查会得到系统机器人的权限、结论完全相反。
- **无副作用**：只读，绝不碰 `POST /guilds/{gid}/api_permission`（那是「申请」，有频控且会向频道发授权链接）。

**频道精华（pins）的正确姿势**：官方 `PUT|DELETE|GET /channels/{cid}/pins/{message_id}` 只作用于**子频道内的普通消息**，必须传 `message_id`（不能传帖子的 `thread_id`）。频道主动消息需先过 QQ 安全审核（`304023`），审核通过回调 `MESSAGE_AUDIT_PASS` 才拿到 `message_id`，本项目已实现「提交审核 → 回调补设精华」闭环，见 `channel_essence_pending` 集合与 webhook 的 `handleMessageAudit`。

---

#### 模块 5：富媒体 Rich Media（1 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 19 | `media/send_url` | handleMediaSendUrl | `type:string`（image/video/audio/file）, `url`, `targetOpenid`, `targetType?` | `{ type, url, targetOpenid }` | 写 KV 队列（key=`media_send_url`），机器人拉 URL 发送媒体 |

**对应页面**：`pages/media/media`

---

#### 模块 6：单聊 C2C Chat（3 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 20 | `c2c/send` | handleC2cSend | `targetOpenid, content, msgType?:string`（默认text）, `stream?:boolean`（默认false） | `{ targetOpenid, msgType, stream }` | ①写入 `c2c_history` 记录（含 2 分钟撤回窗口）②写 KV 发送队列 |
| 21 | `c2c/history` | handleC2cHistory | `limit?:number`（默认30，上限100） | `C2CRecord[]` | 从 `c2c_history` 按 `sendTime` 降序取最近记录 |
| 22 | `c2c/recall` | handleC2cRecall | `id: string` | null | 校验 2 分钟撤回窗口 → 写 KV 撤回队列 → 标记 status=`recalled` |

**对应页面**：`pages/c2c/c2c`

---

#### 模块 7：菜单面板 Menu & Panel（6 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 23 | `menu/query` | handleMenuQuery | 无 | `{ buttons: [] }` | 取当前自定义菜单（单例文档） |
| 24 | `menu/set` | handleMenuSet | `buttons: Array` | null | upsert 菜单配置到 `c2c_menus` |
| 25 | `menu/clear` | handleMenuClear | 无 | null | 清空按钮数组 |
| 26 | `panel/list` | handlePanelList | `scene?:string` | `Panel[]` | 按 scene 筛选指令面板 |
| 27 | `panel/set` | handlePanelSet | `scene, panels:Array` | null | 按 scene upsert 面板 |
| 28 | `panel/delete` | handlePanelDelete | `id: string` | null | 删除指定面板 |

**对应页面**：`pages/menu/menu`

---

#### 模块 8：服务应用 Services（2 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 29 | `services/list` | handleServicesList | 无 | `Service[]` | 全量服务列表 |
| 30 | `services/toggle` | handleServicesToggle | `id, enabled:boolean` | null | 切换单个服务启用状态 |

**对应页面**：`pages/services/services`

---

#### 模块 9：大模型 AI Models（2 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 31 | `ai/config/get` | handleAiConfigGet | 无 | `{ activeProvider, providers: {} }` | 取 AI 模型配置（含多 Provider 密钥） |
| 32 | `ai/config/set` | handleAiConfigSet | `activeProvider?, providers?` | null | upsert AI 配置 |

**对应页面**：`pages/ai/ai`

---

#### 模块 10：插件中心 Plugins（4 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 33 | `plugin/list` | handlePluginList | 无 | `Plugin[]` | 插件注册表全量 |
| 34 | `plugin/detail` | handlePluginDetail | `id: string` | `Plugin` | 单个插件详情（含 manifest/code） |
| 35 | `plugin/import` | handlePluginImport | `name, manifest, code?` | null | 导入第三方插件 |
| 36 | `plugin/delete` | handlePluginDelete | `id: string` | null | 删除插件 |

**对应页面**：`pages/plugins/plugins`

---

#### 模块 11：口令管理 Commands & Keywords（7 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 37 | `cmd/history` | handleCmdHistory | `page?:number, size?:number` | `{ list, total, page, size, pages }` | 分页口令/Markdown 历史 |
| 38 | `cmd/update` | handleCmdUpdate | `id?, content, target?, msgType?` | null | id 有则更新无则新建 |
| 39 | `cmd/delete` | handleCmdDelete | `id: string` | null | 删除口令记录 |
| 40 | `keyword/list` | handleKeywordList | 无 | `Keyword[]` | 关键词自动回复规则列表 |
| 41 | `keyword/add` | handleKeywordAdd | `pattern, reply, isRegex?:boolean`（默认false）, `enabled?:boolean`（默认true） | null | 新增关键词规则 |
| 42 | `keyword/update` | handleKeywordUpdate | `id, ...fields` | null | 更新关键词规则 |
| 43 | `keyword/delete` | handleKeywordDelete | `id: string` | null | 删除关键词规则 |

**对应页面**：`pages/commands/commands`

---

#### 模块 12：设置 Settings（4 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 44 | `settings/bot_list` | handleSettingsBotList | 无 | `BotProfile[]` | 机器人账号列表（type=bot_profile） |
| 45 | `settings/bot_switch` | handleSettingsBotSwitch | `appId, nickname?` | `{ appId, nickname }` | 写 KV 队列切换活跃机器人 |
| 46 | `settings/env_get` | handleSettingsEnvGet | 无 | `{ appId, appSecret(脱敏前8位+****), environment }` | 读取凭证（Secret 脱敏） |
| 47 | `settings/env_set` | handleSettingsEnvSet | `appId, appSecret, environment?` | null | 保存 AppID/Secret/环境 |

**对应页面**：`pages/settings/settings`

---

#### 模块 13：环境检查 Env Check（1 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 48 | `env/check` | handleEnvCheck | 无 | `{ checks:[{item,status,detail}], summary, passed, total }` | 云端检查 3 项（数据库/sdk/运行时）+ 4 项提示桌面端检查。截图中的 3/5 通过即来源于此（桌面端额外检测 Python 和 Tkinter） |

**对应页面**：`pages/env/env`

---

#### 模块 14：Meta 元信息（2 个 action）

| # | action | 函数名 | 入参 | 出参 data | 核心逻辑 |
|---|--------|--------|------|-----------|----------|
| 49 | `meta/actions` | handleMetaActions | 无 | `ActionInfo[]`（50 个 action 名称+描述） | 返回完整 API 清单 |
| 50 | `meta/health` | handleMetaHealth | 无 | `{ timestamp, service, collections, status }` | 健康检查端点 |

---

## 三、数据库集合设计（17 个）

### 集合总览

| # | 集合名 | 用途 | 记录规模 | 读写特征 | TTL |
|---|--------|------|----------|----------|-----|
| 1 | `bot_config` | 机器人凭证与核心配置 | 1~5 条 | 低频读写 | — |
| 2 | `dashboard_stats` | 仪表盘统计快照 | 持续追加 | 高频写入/高频读 | 7天 |
| 3 | `groups` | 已知群信息 | ~几十条 | 事件驱动追加 | — |
| 4 | `group_welcome` | 进群欢迎词配置 | 每群 1 条 | 低频 CRUD | — |
| 5 | `group_leave_prompts` | 退群提示词配置 | 每群 0~1 条 | 低频 CRUD | — |
| 6 | `group_strategies` | 群管理策略（禁言/自动管理等） | 每群多条 | 低频 CRUD | — |
| 7 | `group_events` | 群成员变动事件日志 | 大量 | 高频写入/分页查询 | 90天 |
| 8 | `keywords` | 关键词自动回复规则 | ~几十条 | 低频 CRUD | — |
| 9 | `cmd_history` | 口令/Markdown 发送历史 | 中等 | 中频追加+分页 | — |
| 10 | `c2c_menus` | 自定义菜单配置 | 1 条（单例） | 低频更新 | — |
| 11 | `command_panels` | 指令面板模板 | 按场景若干条 | 低频 CRUD | — |
| 12 | `plugins` | 插件注册表 | ~十几条 | 低频 CRUD | — |
| 13 | `ai_config` | 大模型/AI 配置 | 1 条 | 低频更新 | — |
| 14 | `c2c_history` | 单聊发送历史 | 中等 | 中频追加/倒序查询 | 30天 |
| 15 | `bot_logs` | 运行日志 | 大量 | 高频写入/截断读 | **7天** |
| 16 | `services` | 服务应用列表 | ~十条 | 低频 toggle | — |
| 17 | `bot_kv` | 通用命令队列（KV 存储） | 大量 | **极高频写入**/消费 | 24h |

---

### 各集合详细字段设计

#### ① `bot_config` — 机器人凭证与核心配置

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `type` | String | ✅ | `'core_config'` \| `'bot_profile'` | **唯一索引** |
| `appId` | String | ❌ | QQ 机器人 App ID | — |
| `appSecret` | String | ❌ | QQ 机器人 App Secret（敏感字段，服务端脱敏返回） | — |
| `environment` | String | ❌ | `'production'` \| `'development'` | — |
| `yamlContent` | String | ❌ | config.yaml 文件内容 | — |
| `prodYamlContent` | String | ❌ | config.prod.yaml 文件内容 | — |
| `envFile` | String | ❌ | .env 文件内容 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 最后更新时间 | — |

**权限**：仅管理员 OPENID 可读写；`appSecret` 字段服务端脱敏（只返回前 8 位 + `****`）。

**数据来源**：对应本地 `config.yaml` / `config.prod.yaml` / `.env`。

---

#### ② `dashboard_stats` — 仪表盘统计快照

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `status` | String | ✅ | `'running'` \| `'stopped'` \| `'unknown'` | — |
| `pid` | Number | ❌ | 进程 ID | — |
| `uptime` | Number | ❌ | 运行时长（秒） | — |
| `wsConnected` | Boolean | ❌ | WebSocket 是否已连接 | — |
| `tokenAge` | String | ❌ | Token 时长描述 | — |
| `memoryMB` | Number | ❌ | 内存占用 MB | — |
| `todayMessages` | Number | ❌ | 今日消息数 | — |
| `activeUsers` | Number | ❌ | 今日活跃用户数 | — |
| `activeGroups` | Number | ❌ | 今日活跃群数 | — |
| `errors1h` | Number | ❌ | 近 1h 错误数 | — |
| `hotGroups` | Array | ❌ | 热门群 `[{groupId, name, msgCount}]` | — |
| `lastError` | Object | ❌ | 最近错误 `{ time, message }` | — |
| `todayCommands` | Number | ❌ | 今日指令数 | — |
| `pluginCount` | Number | ❌ | 已加载插件数 | — |
| `modulesEnabled` | String | ❌ | 模块启用情况如 `'3/8'` | — |
| `broadcastGroups` | Number | ❌ | 可广播群数 | — |
| `templateCount` | Number | ❌ | MD 模板数 | — |
| `pendingEvents` | Number | ❌ | 待处理事件数 | — |
| `_updateTime` | Date | ✅ | 快照时间 | **排序索引(desc)** |

**写入方**：Python 3.11 机器人主进程定时（每 ~30s）upsert 最新一条。
**读方**：小程序仪表盘页取 `_updateTime` 降序第一条。

---

#### ③ `groups` — 已知群信息

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `group_openid` | String | ✅ | 群 OpenID（QQ 群标识） | **唯一索引** |
| `group_name` | String | ✅ | 群名称 | — |
| `member_count` | Number | ✅ | 群成员数 | — |
| `first_seen_at` | Number | ✅ | 首次发现时间（Unix ts） | — |
| `last_active_at` | Number | ✅ | 最后活跃时间（Unix ts） | **排序索引(desc)** |
| `sources` | Array[String] | ✅ | 发现来源 `['join','leave','add_robot']` | — |

**数据来源**：对应本地 `data/known_groups.json`，由机器人群事件驱动写入。

---

#### ④ `group_welcome` — 进群欢迎词配置

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `group_openid` | String | ✅ | 所属群 OpenID | **普通索引** |
| `enabled` | Boolean | ✅ | 是否启用 | — |
| `message_template` | String | ✅ | 欢迎词模板（支持占位符 `{nickname}/{group_name}/{join_time}/{operator}/{event_time}/{member_count}`） | — |
| `send_mode` | String | ✅ | `'immediate'` \| `'delayed'` | — |
| `send_delay` | Number | ❌ | 延迟发送秒数（默认 5） | — |
| `include_rules` | Array[String] | ❌ | 包含的群规条目（`['all']` = 全部） | — |
| `include_buttons` | Boolean | ❌ | 是否附带按钮 | — |
| `welcome_buttons` | Array[Array] | ❌ | 按钮二维数组（QQ Markdown 按钮） | — |
| `updated_at` | Number | ❌ | 本地更新时间戳（Unix ts） | — |
| `_createTime` | Date | 系统 | 云端创建时间 | — |
| `_updateTime` | Date | 系统 | 云端更新时间 | — |

**按钮内层结构**：
```json
{
  "text": "按钮文字",
  "data": "回调数据",
  "action_type": 0,
  "permission": 2
}
```
- `action_type`: 0=链接 1=回传 2=指令按钮（必须显式 permission.type=2）
- `permission`: 权限类型

**数据来源**：对应本地 `data/group_welcome.json`。

---

#### ⑤ `group_leave_prompts` — 退群提示词配置

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `group_openid` | String | ✅ | 所属群 OpenID | **普通索引** |
| `enabled` | Boolean | ✅ | 是否启用 | — |
| `message_template` | String | ✅ | 退群提示词模板（支持 `{member}/{nickname}/{group}/{group_name}/{leave_kind}/{operator}/{leave_time}/{event_time}/{member_count}` 占位符） | — |
| `send_mode` | String | ❌ | 发送模式 | — |
| `send_delay` | Number | ❌ | 延迟秒数 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

**数据来源**：对应本地 `data/group_leave_prompts.json`。

---

#### ⑥ `group_strategies` — 群管理策略

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `name` | String | ✅ | 策略名称 | — |
| `type` | String | ✅ | `'mute'` \| `'auto_reply'` \| `'anti_spam'` \| `'keyword_filter'` | **普通索引** |
| `rules` | Object | ❌ | 策略规则详情（JSON 对象，按 type 结构不同） | — |
| `groupId` | String | ❌ | 限定生效群 ID（空=全局） | **普通索引** |
| `enabled` | Boolean | ✅ | 是否启用 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

**rules 示例（mute 类型）**：
```json
{
  "duration_minutes": 30,
  "trigger_keywords": ["广告", "刷屏"],
  "whitelist_roles": ["admin", "owner"],
  "max_warnings": 3
}
```

---

#### ⑦ `group_events` — 群成员事件日志

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `event_type` | String | ✅ | `'join'` \| `'leave'` \| `'add_robot'` \| `'remove_robot'` | **普通索引** |
| `group_openid` | String | ✅ | 群 OpenID | **普通索引** |
| `member_openid` | String | ✅ | 成员 OpenID | — |
| `member_name` | String | ❌ | 成员昵称（24h TTL 缓存） | — |
| `operator_openid` | String | ❌ | 操作者 OpenID（踢人场景） | — |
| `operator_name` | String | ❌ | 操作者昵称 | — |
| `ts` | Number | ✅ | 事件时间戳（Unix float） | **排序索引(desc)** |
| `extra` | Object | ❌ | 扩展信息 `{ group_name, member_count, leave_kind, join_time }` | — |
| `_createTime` | Date | 系统 | 云端写入时间 | — |

**数据来源**：对应本地 `data/group_events.json`。高写入量，建议定期归档。

---

#### ⑧ `keywords` — 关键词自动回复规则

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `pattern` | String | ✅ | 匹配模式（文本或正则表达式） | — |
| `reply` | String | ✅ | 回复内容 | — |
| `isRegex` | Boolean | ✅ | 是否正则模式（默认 false） | — |
| `enabled` | Boolean | ✅ | 是否启用（默认 true） | — |
| `usageCount` | Number | ❌ | 触发次数统计 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

---

#### ⑨ `cmd_history` — 口令 / Markdown 发送历史

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `content` | String | ✅ | 口令/MD 内容 | — |
| `target` | String | ❌ | 发送目标（群 openid 或用户 openid） | — |
| `msgType` | String | ❌ | `'markdown'` \| `'text'` \| `'image'` | — |
| `sendTime` | Date | ✅ | 发送时间 | **排序索引(desc)** |
| `operatorId` | String | ❌ | 操作者 OPENID | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

**数据来源**：对应本地 `data/md_templates.json`（口令模板）+ 发送时动态记录。

---

#### ⑩ `c2c_menus` — 自定义菜单配置

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `buttons` | Array[Object] | ✅ | 菜单按钮数组（QQ 自定义菜单 JSON 格式） | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

**设计说明**：全局只保留 1 条文档（单例模式），每次 set 做 upsert。

---

#### ⑪ `command_panels` — 指令面板模板

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `scene` | String | ✅ | `'group_chat'` \| `'c2c'` \| `'channel'` | **普通索引** |
| `panels` | Array[Object] | ✅ | 面板定义数组 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

---

#### ⑫ `plugins` — 插件注册表

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `name` | String | ✅ | 插件名称 | — |
| `manifest` | Object | ❌ | 插件清单 `{ version, description, author, permissions }` | — |
| `code` | String | ❌ | 插件代码（第三方导入时存储） | — |
| `enabled` | Boolean | ✅ | 是否启用 | — |
| `isThirdParty` | Boolean | ✅ | 是否第三方插件（内置=false） | — |
| `_createTime` | Date | 系统 | 创建时间 | — |

**内置插件白名单**（来自 `src/modules/module_map.py`）：`core` / `channel` / `group` / `menu_panel` —— 这 4 个以外的均为第三方。

---

#### ⑬ `ai_config` — 大模型配置

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `activeProvider` | String | ✅ | 当前激活 Provider：`'deepseek'` \| `'openai'` \| `'hunyuan'` \| `'qwen'` | — |
| `providers` | Object | ✅ | 多 Provider 配置（见下方结构） | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

**providers 结构示例**：
```json
{
  "deepseek": {
    "apiKey": "sk-xxx",
    "baseUrl": "https://api.deepseek.com/v1",
    "model": "deepseek-chat",
    "enabled": true
  },
  "hunyuan": {
    "secretId": "AKIDxxx",
    "secretKey": "xxx",
    "model": "hunyuan-pro",
    "enabled": false
  }
}
```

**安全注意**：`apiKey` / `secretKey` 为敏感字段，读取时需在服务端做脱敏处理。

**数据来源**：对应本地 `data/ai_status.json`。

---

#### ⑭ `c2c_history` — 单聊发送历史

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `targetOpenid` | String | ✅ | 接收者 OpenID | **普通索引** |
| `content` | String | ✅ | 消息内容 | — |
| `msgType` | String | ✅ | `'text'` \| `'markdown'` \| `'image'` \| `'video'` | — |
| `stream` | Boolean | ❌ | 是否流式发送 | — |
| `status` | String | ✅ | `'sent'` \| `'recalled'` \| `'failed'` | **普通索引** |
| `operatorId` | String | ❌ | 操作者 OPENID | — |
| `sendTime` | Date | ✅ | 发送时间 | **排序索引(desc)** |
| `recallableUntil` | Date | ✅ | 可撤回截止时间（sendTime + 2分钟） | — |

**数据来源**：对应本地 `data/c2c_sent.json`。

---

#### ⑮ `bot_logs` — 运行日志

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `level` | String | ✅ | `'INFO'` \| `'WARN'` \| `'ERROR'` \| `'DEBUG'` | **普通索引** |
| `module` | String | ❌ | 来源模块名 | — |
| `message` | String | ✅ | 日志内容 | — |
| `extra` | Object | ❌ | 附加上下文 | — |
| `_createTime` | Date | ✅ | 日志时间 | **排序索引(desc) + TTL(7d)** |

**容量规划**：高写入量，**TTL 7 天** 自动清理。

---

#### ⑯ `services` — 服务应用列表

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `name` | String | ✅ | 服务名称 | — |
| `description` | String | ❌ | 服务描述 | — |
| `icon` | String | ❌ | 图标标识 | — |
| `category` | String | ❌ | `'tool'` \| `'entertainment'` \| `'utility'` | — |
| `enabled` | Boolean | ✅ | 是否启用 | — |
| `config` | Object | ❌ | 服务特有配置 | — |
| `_createTime` | Date | 系统 | 创建时间 | — |
| `_updateTime` | Date | 系统 | 更新时间 | — |

---

#### ⑰ `bot_kv` — 通用命令队列（⚠️ 关键集合）

| 字段名 | 类型 | 必填 | 说明 | 索引 |
|--------|------|------|------|------|
| `_id` | auto | 系统 | 文档 ID | 主键 |
| `key` | String | ✅ | 队列键名（决定消费逻辑） | **复合索引(key,_createTime ASC)** |
| `value` | String/Object | ✅ | 命令载荷（通常 JSON 序列化） | — |
| `source` | String | ✅ | `'miniprogram'` \| `'desktop'` \| `'scheduler'` | — |
| `operatorId` | String | ❌ | 操作者 OPENID | — |
| `consumed` | Boolean | ✅ | 是否已被消费（默认 false） | **普通索引** |
| `consumedAt` | Date | ❌ | 消费时间 | — |
| `_createTime` | Date | ✅ | 入队时间 | **复合索引(key,_createTime ASC)** |

**key 值枚举与消费者映射**：

| key 值 | 消费者模块 | value 载荷结构 |
|--------|-----------|---------------|
| `control_command` | 机器人主进程 | `"start"` / `"stop"` / `"restart"` / `"reload"` / `"clear_cache"` |
| `group_mute` | 群管模块 | `{ groupOpenid, memberOpenid, duration }` |
| `media_send_url` | 富媒体模块 | `{ type, url, targetOpenid, targetType }` |
| `c2c_send` | 单聊模块 | `{ targetOpenid, content, msgType, stream }` |
| `c2c_recall` | 单聊模块 | `{ msgId, targetOpenid }` |
| `channel_post_*` | 频道模块 | `{ channelId, postId, ...payload }` |
| `channel_member_*` | 频道模块 | `{ channelId, memberId, ...payload }` |
| `active_bot_switch` | 机器人主进程 | `{ appId, nickname }` |

**消费机制**（FIFO）：
1. 机器人进程轮询 `bot_kv.where({ key: 'xxx', consumed: false }).orderBy('_createTime', 'asc').limit(1)`
2. 取出 oldest 未消费记录
3. 根据 key 分发到对应模块执行
4. 执行后标记 `{ consumed: true, consumedAt: new Date() }`

**容量规划**：极高频写入，**TTL 24h** 自动清理已消费记录。

---

## 四、索引汇总（共 19 条）

> ⚠️ 必须在 CloudBase 控制台 → 数据库 → 各集合 → 索引管理 中手动创建，或通过初始化云函数批量创建。

| # | 集合 | 索引字段 | 类型 | 用途 |
|---|------|----------|------|------|
| 1 | `bot_config` | `type` | **唯一** | 配置类型去重（core_config / bot_profile） |
| 2 | `dashboard_stats` | `_updateTime` | **降序** | 仪表盘取最新快照 |
| 3 | `groups` | `group_openid` | **唯一** | 群查找/去重 |
| 4 | `groups` | `last_active_at` | **降序** | 活跃群排序 |
| 5 | `group_welcome` | `group_openid` | 普通 | 按群筛选欢迎词 |
| 6 | `group_leave_prompts` | `group_openid` | 普通 | 按群筛选退群提示 |
| 7 | `group_strategies` | `type` | 普通 | 按策略类型筛选 |
| 8 | `group_strategies` | `groupId` | 普通 | 按群筛选策略 |
| 9 | `group_events` | `event_type` | 普通 | 按事件类型筛选 |
| 10 | `group_events` | `group_openid` | 普通 | 按群筛选事件 |
| 11 | `group_events` | `ts` | **降序** | 时间线查询 |
| 12 | `cmd_history` | `sendTime` | **降序** | 分页排序 |
| 13 | `c2c_history` | `targetOpenid` | 普通 | 按联系人筛选 |
| 14 | `c2c_history` | `status` | 普通 | 按状态筛选 |
| 15 | `c2c_history` | `sendTime` | **降序** | 倒序查询 |
| 16 | `command_panels` | `scene` | 普通 | 按场景筛选 |
| 17 | `bot_logs` | `level` | 普通 | 按级别筛选 |
| 18 | `bot_logs` | `_createTime` | **降序** | 最近日志 |
| 19 | `bot_kv` | `key` + `_createTime` | **复合升序** | FIFO 队列消费（核心索引！） |
| — | `bot_kv` | `consumed` | 普通 | 筛选未消费项 | （附加） |

---

## 五、TTL 清理策略

| 集合 | TTL | 实现方式 | 原因 |
|------|-----|----------|------|
| `bot_logs` | **7 天** | 在集合属性中设置 `expireAfterSeconds` 或由 SDK 写入时指定 | 日志量大，仅需近期排查 |
| `bot_kv`（consumed=true） | **24 小时** | 同上 | 已消费命令无需长期保存 |
| `group_events` | **90 天** | 同上 | 事件审计需较长保留期 |
| `dashboard_stats` | **7 天** | 同上 | 旧快照无意义，只看最新 |
| `c2c_history` | **30 天** | 同上 | 聊天记录保留一个月 |

> **CloudBase TTL 设置方法**：控制台 → 数据库 → 集合详情 → 属性 → 设置「数据过期时间」，选择对应字段（如 `_createTime`）和秒数。

---

## 六、安全规则（数据库权限矩阵）

| 集合 | 读权限 | 写权限 | 说明 |
|------|--------|--------|------|
| `bot_config` | 管理员 OPENID | 管理员 OPENID | 含 AppSecret 敏感凭证 |
| `dashboard_stats` | 所有登录用户 | **仅机器人进程** | 小程序只读 |
| `groups` | 所有登录用户 | **仅机器人进程** | 事件驱动写入 |
| `group_welcome` | 管理员 OPENID | 管理员 OPENID | — |
| `group_leave_prompts` | 管理员 OPENID | 管理员 OPENID | — |
| `group_strategies` | 管理员 OPENID | 管理员 OPENID | — |
| `group_events` | 管理员 OPENID | **仅机器人进程** | 小程序只读审计 |
| `keywords` | 管理员 OPENID | 管理员 OPENID | — |
| `cmd_history` | 管理员 OPENID | 管理员 OPENID | — |
| `c2c_menus` | 管理员 OPENID | 管理员 OPENID | — |
| `command_panels` | 管理员 OPENID | 管理员 OPENID | — |
| `plugins` | 管理员 OPENID | 管理员 OPENID | — |
| `ai_config` | 管理员 OPENID | 管理员 OPENID | 含 API Key |
| `c2c_history` | 管理员 OPENID | 管理员 + 机器人进程 | 双向写入 |
| `bot_logs` | 管理员 OPENID | **仅机器人进程** | 小程序只读 |
| `services` | 管理员 OPENID | 管理员 OPENID | — |
| `bot_kv` | 管理员 OPENID | 管理员 + 机器人进程 | 命令队列双向写入 |

> **实现方式**：CloudBase 安全规则使用 `doc.OPENID == auth.openid` 或自定义云函数角色标签校验。

---

## 七、部署实操指南

### 前置条件

| 项目 | 要求 | 当前状态（截图） |
|------|------|------------------|
| 微信开发者工具 | ≥ 2.02.2608192 | ✅ 正常 |
| **Python 运行时** | **≥ 3.11（云函数 + 桌面端统一）** | ⚠️ 需确认 |
| CloudBase 环境 | 已开通且有真实 envId | ❌ **异常** — 当前为示例模式 |
| 云函数 qq-bot-api (Python) | 已部署到云端 | ❌ **异常** — 需上传部署 |
| 网络连通性 | 可访问 CloudBase API | ✅ 正常 |

### 步骤 1：开通 CloudBase 环境

1. 打开 [腾讯云 CloudBase 控制台](https://console.cloud.tencent.com/tcb/env/index)
2. 点击「新建环境」，选择「空模板」
3. 记下 **环境 ID**（格式如 `tcb-xxxxx`）
4. 进入环境 → **设置** → **版本管理** → 确认计费模式（按量付费即可）

### 步骤 2：在小程序中绑定 CloudBase 环境

编辑 `miniprogram/project.config.json` 或在微信开发者工具中：
```
项目设置 → 云开发 → 选择刚创建的环境
```
或直接修改 `miniprogram/app.js` 中的 `wx.cloud.init`：

```javascript
wx.cloud.init({
  env: 'tcb-你的环境ID',  // 替换为真实 envId
  traceUser: true
})
```

同时修改 `project.config.json`：
```json
{
  "cloudfunctionRoot": "cloudfunctions/",
  "cloudbaseRoot": "cloudbaseroot/",
  "setting": {
    "cloudfunctionTemplateRoot": "template/"
  }
}
```

### 步骤 3：上传部署云函数

在微信开发者工具中：
1. 右键 `cloudfunctions/qq-bot-api` 文件夹
2. 选择「上传并部署：云端安装依赖」
3. 等待部署完成（首次约 1~2 分钟）
4. 控制台确认状态为「已部署」

或用 CLI：
```bash
# 安装 tcb CLI（如果未安装）
npm install -g @cloudbase/cli

# 登录
tcb login

# 部署云函数
tcb fn deploy qq-bot-env qq-bot-api
```

### 步骤 4：创建数据库集合

在 CloudBase 控制台 → 数据库 → 「新建集合」，依次创建以下 **17 个集合**：

```
bot_config
dashboard_stats
groups
group_welcome
group_leave_prompts
group_strategies
group_events
keywords
cmd_history
c2c_menus
command_panels
plugins
ai_config
c2c_history
bot_logs
services
bot_kv
```

### 步骤 5：创建索引

对每个集合进入「索引管理」→「添加索引」，按第四章索引汇总表逐条创建。

**最关键的索引**（不建会导致性能问题）：
- `bot_kv` 的 `(key, _createTime)` 复合升序索引 —— 队列消费核心
- `groups` 的 `group_openid` 唯一索引 —— 群去重
- `dashboard_stats` 的 `_updateTime` 降序索引 —— 仪表盘查询

### 步骤 6：设置 TTL

对需要自动清理的集合，在集合属性中设置数据过期时间（见第五章）。

### 步骤 7：验证部署

1. 在微信开发者工具中编译小程序
2. 进入「环境检查」页面，点击「重新检查」
3. 确认 **CloudBase 环境** 和 **云函数 qq-bot-api** 从「异常」变为「正常」
4. 目标：**5/5 全部通过**

### 步骤 8：启动桌面端机器人（Python 3.11）

```bash
# 确认 Python 版本
python --version  # 应显示 Python 3.11.x

# 启动 GUI（会自动 spawn 机器人进程）
python launch_gui.py
```

机器人进程启动后会：
- 定时向 `dashboard_stats` 写入统计快照
- 监听 `bot_kv` 队列并消费指令
- 将群事件写入 `groups` / `group_events` 等集合

---

## 八、小程序端调用示例

```javascript
// miniprogram/utils/request.js 已封装，实际使用方式：

// ===== 1. 仪表盘数据 =====
const dash = await wx.cloud.callFunction({
  name: 'qq-bot-api',
  data: { action: 'dashboard/overview' }
})
// dash.result => { code:0, ok:true, data:{ status:'running', pid:12345, ... } }

// ===== 2. 发送控制指令（重启机器人）=====
const ctrl = await wx.cloud.callFunction({
  name: 'qq-bot-api',
  data: { action: 'control/command', command: 'restart' }
})

// ===== 3. 分页查群事件 =====
const events = await wx.cloud.callFunction({
  name: 'qq-bot-api',
  data: { action: 'group/events', page: 1, size: 20 }
})
// events.result.data => { list:[...], total:100, page:1, size:20, pages:5 }

// ===== 4. 设置 AI 配置 =====
await wx.cloud.callFunction({
  name: 'qq-bot-api',
  data: {
    action: 'ai/config/set',
    activeProvider: 'deepseek',
    providers: {
      deepseek: { apiKey: 'sk-xxx', model: 'deepseek-chat', enabled: true }
    }
  }
})

// ===== 5. 发送单聊消息 =====
await wx.cloud.callFunction({
  name: 'qq-bot-api',
  data: {
    action: 'c2c/send',
    targetOpenid: 'user_xxx',
    content: '你好！',
    msgType: 'text'
  }
})
```

---

## 九、源码修复记录

| 文件 | 行号 | 问题 | 修复内容 |
|------|------|------|----------|
| `cloudfunctions/qq-bot-api/index.js` | 889 | 变量名拼写错误 `wxCCtx` | 改为 `wxCtx`（否则 OPENID 注入永远失败） |
| `cloudfunctions/qq-bot-api/index.js` | 20 | `COL_GROUP` 缺少 `const` 声明 | 补充 `const`（严格模式下会报错） |

---

## 十、快速参考卡片

```
┌─────────────────────────────────────────────────────────┐
│  BOTbuddy 云后端速查                                      │
├─────────────────────────────────────────────────────────┤
│  云函数: qq-bot-api (1个, 50个action)                     │
│  数据库: 17个集合, 19条索引, 5个TTL                       │
│  核心队列: bot_kv (FIFO消费, 24h TTL)                    │
│                                                         │
│  部署顺序:                                               │
│  ① 开通CloudBase → ② 绑定envId → ③ 上传云函数           │
│  ④ 建17个集合 → ⑤ 建19条索引 → ⑥ 设TTL → ⑦ 验证5/5     │
│                                                         │
│  环境检查 5项:                                            │
│  ✅ 微信开发者工具  ✅ Node.js  ✅ 网络连通性              │
│  ⬜ CloudBase环境  ⬜ 云函数qq-bot-api                     │
│  (前3项本地检测, 后2项需部署后才通过)                      │
└─────────────────────────────────────────────────────────┘
```
