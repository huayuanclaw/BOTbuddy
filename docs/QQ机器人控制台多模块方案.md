# 「QQ机器人控制台」多模块小程序 —— 接入方案

> 依据：主人提供的全新小程序骨架方案 + 本项目（BOTbuddy）实际架构。
> 核心判断：**本项目已是成熟控制台，不是空项目。正确做法 = 抽取新方案里的功能模块，长进现有项目，而非整包替换。**

---

## 一、结论先行（本质判断）

主人贴的代码是一套**全新独立小程序**骨架（自带 tabBar 首页 `index`、`utils/api.js` 直连云函数、亮色紫主题 `#6c5ce7`）。

但本项目是**带登录 / 多机器人绑定 / 切片插片导航 / 暗色主题 / 双端（QQ群口令+小程序）**的成熟控制台。若照搬整套骨架，会造成：
- 两套登录态与请求封装打架
- 主题（暗色 vs 亮色）冲突
- 出现第二个"首页/tabBar"入口，与切片导航重复
- 身份体系割裂（新方案前端自拼 `nickName`，本方案后端从 `event.token` 解析真实用户）

### ✅ 正确策略
**抽取功能模块，长进现有 app**。违禁词/活跃度/定时任务三处**已实现且已接入导航**，直接复用跳过。真正待做的是补齐：抽卡页面、竞猜页面、谁是卧底、订阅中心、每日早报、发图、匿名提问箱，并对齐其后端出站 API。

---

## 二、两套机制差异与桥接（决定能否跑通）

| 维度 | 新方案（主人贴的） | 本项目现状 | 桥接动作 |
|---|---|---|---|
| 调用入口 | 每页 `API.xxx.method()` 直连 `wx.cloud` | 统一 `api.call(action, data)` → `qq-bot-api` | **全部改用 `utils/request.js` 的 `api.call`** |
| 响应判断 | `res.code === 0` | `res.ok` + 401 自动跳登录 | 用 `res.ok` 判断，业务失败走 `fail`/toast |
| 身份 | 前端自拼 `nickName` 当 userId | 后端 `event.token` 解析真实身份 + `_activeBotAppId` | 前端**不传身份**，由云函数隔离 |
| 群维度 | 全局 `currentGroupId` | 每页群选择器 + 当前激活机器人 `activeBotAppId` | 沿用本项目群选择 + bot 过滤模式 |
| 配色 | 亮色紫 `#6c5ce7` | 暗色 `#1a1a2e` | **新页面统一暗色主题** |
| 导航 | tabBar 4 入口 | `slices.js` 插片清单 + app.js 注入器 | 每模块注册一个 slice（`nav:true`） |
| 群员昵称 | 页面自带 | `group/members` / activity 富昵称 | 后端已富化，前端直接读 |

---

## 三、后端能力盘点（现状核对结果）

### 已在 QQ 群口令侧实现（webhook）
抽卡（`抽卡/卡池/我的卡池/抽卡记录`）、竞猜（`竞猜/押/结算`）、签到/积分体系 —— 这些是**群内口令**玩法，已在 `qq-bot-webhook`。

### 已在出站侧实现（qq-bot-api，供小程序读）
- 违禁词 `wordfilter/*` ✅
- 活跃度 `activity/stats|poke` ✅
- 定时任务 `task/list|create|toggle|delete` ✅
- 抽卡查询 `lottery/history|stats|pool_get|pool_set` ✅（只读/配池，**缺"发起抽卡"出站**）

### 出站侧缺口（小程序要能读写，需补后端）
| 模块 | 缺口 | 说明 |
|---|---|---|
| **竞猜 bet** | `bet/active` 之外全缺 | 群口令玩法在 webhook，但小程序 `bet/create|place|settle|history` 出站 handler **不存在** |
| **谁是卧底 undercover** | 全缺 | 后端从未实现（含发身份词设计问题未决） |
| **订阅中心 subscribe** | 全缺 | 需新建 `subscription-poller` 云函数做 B站/微博轮询 |
| **每日早报 dailyReport** | 依赖 scheduler 已有 early 报 | 需读/写 `group_activity` 式配置 + 生成 |
| **发图 send-image** | `media/*` 已有群图 | 复用现有 `media` 出站发送接口即可，页面适配 |
| **匿名提问箱** | 全缺 | 需新集合 `question_boxes` + 问答 handler |

---

## 四、前端新增页面清单（对齐本项目结构）

每个页面 = `js/wxml/wxss/json` 四件套，统一暗色。**所有新建页面均不新建 tabBar**，而是：
1. `miniprogram/app.json` 注册页面路径
2. `utils/slices.js` 增加 slice（`nav:true, requiresBot:true`），进主导航或聚合入口

| # | 页面 | 类别 | 对应 slice id | 后端依赖 |
|---|---|---|---|---|
| 1 | `pages/games/lottery/lottery` | 游戏 | `lottery` | lottery/pool_* + 新增出站开抽 |
| 2 | `pages/games/bet/bet` | 游戏 | `bet` | **补 bet 出站** |
| 3 | `pages/games/undercover/undercover` | 游戏 | `undercover` | **补 undercover（先定发词设计）** |
| 4 | `pages/subscribe/subscribe` | 订阅 | `subscribe` | **补 subscribe + poller** |
| 5 | `pages/subscribe/daily` | 订阅 | （并入 daily 切片或 subscribe 子页） | dailyReport 配置 |
| 6 | `pages/bridge/send-image` | 双端 | `media` 已有，可并 | 复用 media 出站 |
| 7 | `pages/bridge/anonymous` | 双端 | `question` | **补 question_boxes** |

> 抽卡/竞猜在 webhook 已能群口令玩；小程序页的价值是**可视化建局/下注/看榜/管理卡池**，二者共用同一批集合与积分，非双数据源。

---

## 五、建议分批顺序（与主人 1→5 决策一致，已在推进）

**已交付（不重做）**：违禁词、活跃度、定时任务（前端页面 + 出站 API + webhook 均已部署）。
**已交付（2026-09-09）**：微信发图页（`pages/sendimage`，复用 media/upload_cloud）+ 匿名提问箱（集合 question_boxes，出站 question/list|create|answer|delete|reopen + 页面 `pages/questionbox`，均部署上线，20/20 单测 + 线上 invoke 闭环验证）。均注册进 slices.js/plugins 中心。
**进行中**：竞猜（webhook 群口令已部署，小程序出站 bet 接口待补 + 页面待做）。

**待主人拍板的排期**：
- **Step 3 收尾**：谁是卧底 —— 需先定「身份词如何送达玩家」：
  - A. QQ C2C 私发（需确认机器人对每位成员可发单聊；部分群成员非好友会失败）
  - B. 明牌简化版（游戏内所有人可见词面，靠流程防偷看）
  - C. 跳过（群内直播不适用私发身份）
- **Step 4**：匿名提问箱 + 微信发图（发图复用 media 出站，成本低，可先做）
- **Step 5**：订阅中心 + 每日早报（订阅需新建 subscription-poller 云函数轮询，工作量最大）

---

## 六、需要主人确认的点

1. **谁是卧底发词方式**（A 私发 / B 明牌 / C 跳过）—— 唯一阻塞项，定完即可开工
2. **发图/提问箱是否并入现有「服务/社区」导航**，还是独立切片？
3. **订阅平台范围**：只 B站+微博，还是也要知乎？（决定 poller 抓取适配数）
4. 新功能页主题：确认统一走**暗色**（贴的代码是亮色，需全量转色）

---

## 七、风险提示

- 订阅轮询（B站/微博）依赖外部站点 HTML/接口，需反爬兜底与降级文案
- 抽卡出站开抽（非只读）若要做真实扣分，必须复用 `community_points` `_.inc` + 防刷（同日上限），与群口令同源
- 所有新集合务必带 `botAppId`，走 `_botMatchWhere` 严格隔离
