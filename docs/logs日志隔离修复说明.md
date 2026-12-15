# logs 页日志跨账号隔离修复说明

## 一、根因诊断

`logs.js` 通过 `log/recent` 读取 `bot_logs` 集合展示「实时运行日志」。该集合是**全局共享诊断库**——QQ 机器人 Webhook（处理多台用户机器人）、桌面端日志同步等多方都往里写。此前：

- **写入端**：`bot_logs` 的每条记录**没有存「属于哪个机器人/用户」**（`bot_logs` 只有 `level/msg/time/_createTime`，无 `botAppId`）。
- **读取端**：`qq-bot-api` 的 `handleLogRecent` / `handleLogErrors` **不加任何过滤，全量拉最新日志**。

→ 任何登录账号都能看到所有机器人/所有人的运行日志，即你观察到的「其他用户的日志也显示在当前账号下」。

> 与 commands 页不同：commands 的数据层本来就有 `ownerUserId+appId` 标记，只是个别 handler 漏了过滤；而日志问题是**连写入端都没有身份标记**，所以必须「写入端打标 + 读取端过滤」双管齐下。

## 二、修复方案（严格按机器人隔离，你已确认此粒度）

### 1. 写入端：给每条日志打 `botAppId`

**`cloudfunctions/qq-bot-webhook/index.js`**（处理多机器人的日志主产地）
- `_log(level, msg, appId?)` 增加模块级上下文 `_logBotAppId` 与 `_logSetBot(appId)`；写行时若已知归属则附加 `row.botAppId`。
- `exports.main` 在 `_resolveBot` 解析出当前机器人后调用 `_logSetBot(bot.appId)`，使后续所有 `_log` 自动带上该请求的 `botAppId`。**集中式改造，无需改动 90+ 个 `_log` 调用点**。
- 说明：`_resolveBot` 之前的抓包/未注册告警日志不标 botAppId → 视为系统旧数据（孤儿），由系统机器人读取端兼容。

**`cloudfunctions/qq-bot-api/index.js`**
- `handleLogSync`（桌面端/旧链路上传日志）写入行补 `botAppId = 环境变量 QQ_APP_ID`（系统机器人）。

### 2. 读取端：按当前账号激活的机器人过滤

**`cloudfunctions/qq-bot-api/index.js`** 新增查询条件构造器：
```js
function _botLogWhere(appId) {
  const sysAppId = (process.env.QQ_APP_ID || '').trim()
  if (appId && appId === sysAppId) {
    // 系统机器人：匹配自身 + 兼容历史无标记孤儿日志（视为系统旧数据）
    return db.command.or([{ botAppId: appId }, { botAppId: db.command.exists(false) }])
  }
  // 用户机器人：严格只看自己的
  return appId ? { botAppId: appId } : { botAppId: '__no_log__' }
}
```
- `handleLogRecent`：`_activeBotAppId(event)` 解析当前账号激活机器人 → `where(_botLogWhere(...))`。
- `handleLogErrors`：用 `db.command.and([{level, time}, _botLogWhere(appId)])` 组合（**不可把 `or` 展开进平铺对象**）。
- `handleDashboardOverview` 内 `agg.errors1h`（仪表盘「近1h错误」）同样按激活机器人过滤，避免聚合计数泄漏他人数据。

### 3. 前端（提示/归属性清晰化）

- `miniprogram/pages/logs/logs.js`：`onLoad` 读 `getApp().globalData.activeBotInfo` 生成 `botLabel`。
- `logs.wxml` / `logs.wxss`：列表上方显示「🔒 <机器人名> 的运行日志」，明确隔离范围。

## 三、改动文件清单

| 文件 | 改动 |
|---|---|
| `cloudfunctions/qq-bot-webhook/index.js` | `_log` 打 `botAppId`；`_logSetBot` 在 bot 解析后调用 |
| `cloudfunctions/qq-bot-api/index.js` | `_botLogWhere`；`log/recent`、`log/errors`、dashboard `errors1h` 按激活机器人过滤；`log/sync` 打标 |
| `miniprogram/pages/logs/logs.js` | `botLabel` 展示当前机器人 |
| `miniprogram/pages/logs/logs.wxml` | 🔒 隔离说明条 |
| `miniprogram/pages/logs/logs.wxss` | `.log-scope` 样式 |

## 四、部署与验证

> ⚠️ 两个云函数改完**不热重载，必须重新上传并部署**。

**验证数据隔离（建议用两个不同账号，各绑不同机器人）：**
1. **A 账号（激活机器人 X）** 进「实时日志」→ 只应看到 X 的日志，顶部显示「🔒 X 的运行日志」。
2. **B 账号（激活机器人 Y）** 进「实时日志」→ 只应看到 Y 的日志，看不到 X 的任何行。
3. **触发验证**：往 X 发一条会写日志的指令/事件（如群进、AI 对话）→ 只有 A 账号能看到该行；B 账号刷新看不到。
4. **系统机器人 owner** 应能看到历史未打标日志（孤儿）；普通用户机器人 owner 看不到他人/旧数据。
5. 仪表盘「近1h错误」计数只统计当前激活机器人的 error，不再混入他人。

**临时回滚**：若某账号看不到自己的日志，多半是历史该机器人的日志还没打标且该机器人≠系统机器人（用户机器人历史孤儿本就该隔离，属预期）；可在小程序「我的机器人」把该 bot 设为系统机器人以兼容查看旧日志。
