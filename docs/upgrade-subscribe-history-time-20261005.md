# 升级说明：订阅「推送历史页」+「推送时间设置页」（2026-10-05）

> 配套文档：`docs/upgrade-wechat-subscribe-pages-20261005.md`（订阅四页完整流程）
> 本次在四页基础上，补齐「推送历史」与「推送时间设置」两个页面，并补齐对应的云端只读/批量路由。

---

## 一、技术栈与依赖版本

| 层 | 技术 | 版本 / 说明 |
|----|------|------------|
| 小程序 | 微信小程序原生（WXML / WXSS / JS） | 分包 `pages/subscribe`，CommonJS `require` |
| 云函数 | CloudBase 云函数 `qq-bot-api` | Nodejs18.15，`wx-server-sdk` 2.6.3 |
| 集合 | `subscribe_sources`（COL_SUBSCRIBES） | **只扩字段，未新建集合** |
| CLI | CloudBase CLI `tcb` | 3.4.0 |
| 守卫 | Node.js 脚本（`vm` 真跑校验） | node v22.12.0 |

---

## 二、代码结构（本次涉及）

```
cloudfunctions/qq-bot-api/index.js        ← 订阅路由 + 各类 handler（CRLF）
  handleSubscribeHistory        (新增, 只读)
  handleSubscribeDigestCfgBatch (新增, 批量写)
  handleSubscribeDigestCfgSet   (扩展字段)
  handleSubscribePushScan       (游标写入改写)
miniprogram/
  pages/subscribe/wechat/history/index.{js,wxml,wxss,json}   (新增 4 文件)
  pages/subscribe/wechat/time/index.{js,wxml,wxss,json}       (新增 4 文件)
  pages/subscribe/utils/digest-tpls.js   (扩展：频率/星期 单一真源)
  pages/subscribe/wechat/common.wxss     (补共用类)
  pages/subscribe/wechat/index/*          (跳转改绝对路径)
  utils/api.js                            (subscribe 段增 history / digestCfgBatch)
  app.json                                (分包注册两页)
scripts/
  verify-subscribe-wechat-pages.js        (扩展至六页 + 修正条件 class 误报)
  verify-subscribe-push.js / -digest-tpl.js (适配新游标写法)
```

---

## 三、升级目标与范围

用户提供的参考实现写法与本项目铁律**冲突**，故本次升级的实质是**按铁律重写**两个页面，而非照搬：

| 冲突点 | 参考实现 | 本项目铁律做法 |
|--------|----------|----------------|
| 数据集合 | 新建 `wechatSubscriptions` / `pendingArticles` / `digestConfigs` 三集合 + 新建 `subscribe` 云函数 | 只扩 `subscribe_sources` 记录字段；复用 `qq-bot-api`，**禁新建集合/云函数** |
| WXML 文案 | `| formatTime` 过滤器 | WXML 不支持过滤器 ⇒ 日期分组/标签/时间**全在服务端算好** |
| 主题 | 浅色（#f5f6fa / #6c5ce7） | 深色主题（group-features 配色，wmp-/tim-/hist- 类） |
| 频率模型 | `frequency`(daily/weekday/weekly) + `pushTime` | 映射为 `digestDays` 数组（空=每天；[1..5]=工作日；自选=自定义星期）+ `digestHour` 白名单 |

**范围**：新增 `history` / `time` 两页（各 4 文件）；云函数新增 `subscribe/history`（只读聚合）、`subscribe/digest_cfg_batch`（批量写该目标下全部订阅）；既有 `digest_cfg_set` 扩字段、`push_scan` 改写游标写入逻辑。

---

## 四、接口契约（保持不变）

- 订阅记录字段模型不变：`digest` / `digestHour` / `digestDays` / `digestTitleOnly` / `digestNoUpdateNotify` 仍挂在 `subscribe_sources` 记录上。
- 推送唯一出口 `_subDeliverOne`、汇总渲染 `_subCardDigest` 不变（即时推送 `digest_send_now` 复用）。
- 前端 `api.js` 新增 `subscribe.history` / `subscribe.digestCfgBatch` 两个封装，调用既有 `subscribe/*` 路由，**不新增裸云函数调用**。
- 与参考实现不同：**未**新建 `digestConfigs` / `pendingArticles` 集合，**未**新建 `subscribe` 云函数。

### 前端 ↔ 云端 字段映射

| 时间页 UI | 云端字段 | 约束 |
|-----------|----------|------|
| 启用每日汇总开关 | `digest` (bool) | off ⇒ 有新文章即刻推送 |
| 频率（每天/工作日/自定义） | `digestDays` (数组, 0-6) | 空=每天；[1..5]=工作日；其余=自定义 |
| 汇总时刻 | `digestHour` | **白名单** `SUB_MP_DIGEST_HOURS = [6,8,12,18,20,22]` |
| 仅推送标题 | `digestTitleOnly` | — |
| 无更新时提醒 | `digestNoUpdateNotify` | 默认关 |
| @全体成员 | —— | **平台不支持**，页面明确说明，不摆假开关 |

---

## 五、具体改动点

### 云函数 `cloudfunctions/qq-bot-api/index.js`
- **`handleSubscribeHistory`**：只读。取该目标下全部订阅的 `pushLog`（有界 `SUB_LOG_MAX=60` 条），按 `ts` 折叠成按天分组的时间轴；统计用**累计计数**（`pushItemCount` / `pushDayCount` / 近 7 天明细数 / `pushFailCount`），不受明细上限影响；支持按账号名 + 时间范围内存过滤 + 分页。回包 `{timeline, accounts, stats, page, pageSize, hasMore, matched, retained, logCap, hint}`。
- **`handleSubscribeDigestCfgBatch`**：把「频率 + 时刻 + 高级项」**一次性写该目标下全部订阅**（否则同群其它订阅仍按各自时刻走，用户会看到「设了 20:00 早上也收到」）。`digestTpl` **传了才写**（不抹平用户挑的 6 种模板）。逐条回读确认，返回 `{applied, total, failed, ...}`。
- **`handleSubscribeDigestCfgSet`**：扩展接收 `digestDays` / `digestTitleOnly` / `digestNoUpdateNotify`（传了才改，老调用方行为逐字节不变）。
- **`handleSubscribePushScan`**：改写为「**发送成功才写游标**」（lastPushedItemId / lastPushAt / pushCount），失败写 `lastPushError` 且不写游标；digestQueue 发完清 `pendingItems` + 写 `pendingDigestDate`。
- 路由表新增 `case 'subscribe/history'` / `case 'subscribe/digest_cfg_batch'`。

### 小程序
- **`history/index.js`**：`API.subscribe.history` 拉取，服务端已算好 `dayKey/dayLabel/timeText`，前端只做分组合并与弹窗；统计卡 + 账号/时间范围筛选 + 分页 + 复制链接。
- **`time/index.js`**：读 `subscribe/list` 回显（服务端归一化 `digestDays/digestDaysText`），保存走 `digestCfgBatch`，即时推送走 `digestSendNow`；下次推送时间按北京时间推算并如实说明扫描粒度。
- **`digest-tpls.js`**：新增 `DIGEST_FREQS` / `DIGEST_WEEK_LABELS` / `normDays` / `freqIndexOf` / `daysText` 单一真源（与云端 `_subDaysOf` / `SUB_DAYS_WEEKDAY` 同口径）。
- **`api.js`**：`subscribe.history` / `subscribe.digestCfgBatch` 封装。
- **`app.json`**：分包 `pages/subscribe` 注册 `wechat/history/index` / `wechat/time/index`。
- **`common.wxss`** + 两页 wxss：深色主题 `wmp-` / `tim-` / `hist-` 类。

### 守卫
- `verify-subscribe-wechat-pages.js`：`PAGES` 由四页扩至**六页**，新增 I 段断言（history/time 路由+实现+回包形态+api 封装+无 `| formatTime`+批量写/即时推送/无假 @全员开关）；修正条件 class 提取误报（`class="a {{x ? 'b' : ''}}"` 被拆成 `?`/`'b'`/`:` 假类）。
- `verify-subscribe-push.js` / `-digest-tpl.js`：断言适配新游标写法。

---

## 六、兼容性风险

1. **历史明细上限**：明细存在订阅记录 `pushLog`（有界 60 条），更早的滚动覆盖；统计用累计计数不缩水。风险：只能看最近 60 条/订阅 —— 已在页面用 `hint` 如实说明。
2. **汇总时刻白名单**：仅 6 个整点。参考实现允许任意分钟，但云端是「当前小时 ≥ 设定小时就发」，任意分钟会错位（设 20:30，20:31 那轮才扫到 20:31 ⇒ 实际 20:31 才发）。已限制 picker 只给白名单。
3. **@全体成员**：QQ 群机器人主动消息平台不支持 ⇒ 页面明确说明不支持，未摆假开关。若用户预期有此功能会失望，但属平台限制，非缺陷。
4. **频率模型映射**：回显时 `freqIndexOf` / `daysText` 把 `digestDays` 归一化为「每天/工作日/自定义」，与云端 `_subDaysOf` 严格同口径；守卫锁这条。
5. **线上无 wechatMp 订阅**：历史页/即时推送的正向端到端冒烟尚未跑（线上暂无公众号订阅数据）。只读路由已 `tcb fn invoke` 验证返回契约形态。

---

## 七、回退方案

- **代码**：`git` 回退至本次提交（根仓 `15d79e5` / 小程序仓对应 commit）即可移除两页与路由。
- **云函数**：保留本次部署前的 `index.js` 快照，重新 `tcb fn deploy qq-bot-api` 即可回滚；部署已通过 download + cmp + md5 三重校验，回滚可同样校验。
- **数据**：本次**只扩字段、未迁数据、未清旧字段**，回退不影响既有订阅与已推送记录。

---

## 八、验证结果

| 项 | 结果 |
|----|------|
| `verify-subscribe-wechat-pages.js` | 142 条断言，0 失败 |
| `verify-subscribe-push.js` | 121 条断言，0 失败 |
| `verify-subscribe-digest-tpl.js` | 52 条断言，0 失败 |
| 语法 `node --check` | 所有 JS 通过 |
| 部署 `tcb fn deploy qq-bot-api` | 成功；download + cmp + md5 **三重一致**（md5 `2daaa11ab2c53a40121986a8b7e22ac6`） |
| 冒烟 `tcb fn invoke subscribe/history` | 返回契约形态 `{timeline,accounts,stats,hasMore,...}`，无崩溃（91ms） |
| git | 根仓 `15d79e5` / 小程序仓 已提交 |
