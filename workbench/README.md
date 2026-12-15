# BOTbuddy 个人工作台 · 使用说明

> 版本 v1.0.0 ｜ 2026-11-23
> 完整改造说明见 `../docs/工作台改造说明.md`；工作台档案见 `工作台档案.md`。

## 功能简介

把 BOTbuddy 桌面控制台（Electron + React + Express）变成浏览器里可直接操作的个人工作台：**同一份页面、同一套 125+ action、同一套 JWT + 双键数据隔离**，只是把入口从「Windows 桌面窗口」换成「WorkBuddy 里的在线链接」。桌面版继续可用，两边业务逻辑逐字节同源。

## 快速开始

```bash
# 1) 构建前端（在 desktop/）
cd E:/Desktop/BOTbuddy/desktop && npm run build

# 2) 同步同一份源码/产物到发布包，并清空运行时数据
cd ../workbench
node scripts/sync.js --clean-data

# 3) 安装依赖并启动（单端口 HTTP）
npm install --omit=dev
PORT=3400 JWT_SECRET=<强随机串> DEMO_ADMIN_PASSWORD=<强密码> node index.js
# 浏览器打开 http://127.0.0.1:3400

# 4) 本地验证
node scripts/verify-workbench.js                          # 46/46
WB_BASE=http://127.0.0.1:3400 WB_ADMIN_PASSWORD=<强密码> node scripts/smoke-workbench.js
```

### 上传共享（需主人在 WorkBuddy 里明确要求「发布」）

```bash
WB_RELEASE_CHECK=1 node scripts/verify-workbench.js      # 必须全绿
```
发布参数（以 WorkBuddy「发布为应用」当前版本为准）：

| 参数 | 值 |
|---|---|
| `directory` | `E:\Desktop\BOTbuddy\workbench`（**不要用项目根目录**） |
| `language` | `node` |
| `port` | `PORT`（3000） |
| `installCmd` | `npm install --omit=dev` |
| `startCmd` | `node index.js` |
| `appName` | `BOTbuddy工作台` |

发布前在平台注入 `JWT_SECRET`、`DEMO_ADMIN_PASSWORD`。发布成功后把**分享链接**发给其他用户；管理入口在 **设置—数据管理—发布的应用**。下线会停掉别人正在用的链接，属破坏性操作，需主人明确确认。

## 功能详情

### 工作台页面
- `#/login` → 用账号密码登录（与桌面版同一套 `auth/login`）。当前**已开放自助注册**（主人 2026-11-23 确认），访客填写账号、密码、密保问题与密保答案后即可注册并直接登录；数据仍按 `{ownerUserId, botAppId}` 双键隔离。
- 登录后侧栏与原桌面版完全一致：群管理、订阅中心、后台管理、频道/富媒体/单聊、控制面板、命令库、设置、个人中心、插片、定时任务、违禁词、菜单、日志、环境自检、服务开关、AI、内容维护。
- 路由是 `HashRouter`，刷新/深链不白屏。

### 工作台元接口
| 接口 | 用途 |
|---|---|
| `GET /workbench/manifest.json` | 工作台清单、共享策略、能力边界 |
| `GET /workbench/health` | 健康状态 + **安全告警**（缺 JWT_SECRET / 演示密码 / 开放注册） |
| `GET /workbench/bootstrap.js` | 注入页面的 Web 运行垫片 |
| `GET /workbench/cloud/health` | 云服务只读自检（模型数量 / 数据库连通，不含任何密钥） |
| `GET /workbench/ws-probe?holdMs=6000` | 出站 WebSocket 只读探针：判断沙箱能否承载 QQ 长连接（QQ 握手 / 保持 / echo 辅助；不读凭据、不发 Identify、总超时 ≤20s） |

### 桌面专属能力的降级
| 能力 | Web 表现 |
|---|---|
| 记住密码 | 提示「密码未保存」，密码**不会**写入 localStorage |
| QQ 开放平台内嵌 webview | 隐藏内嵌控件，走「系统浏览器打开 → 复制 AppID / AppSecret → 粘贴绑定」 |
| 公众号搜狗微信搜索 | 网页版走 `linkparser/wxSearch` 服务端只读搜索，搜文章 / 翻页照常可用 |
| 系统浏览器打开 | 白名单校验后新标签页打开 |
| 后端自动拉起 / 换版 | 返回 `ok:false`（工作台后端由平台托管，不需要页面重启） |

### 云端持久化（避免每次发布重置数据）

WorkBuddy 发布沙箱每次 deploy 都是全新容器，容器内 `data/` 不保留。2026-11-23 起发布入口默认开启 `BOTBUDDY_CLOUD_DB=1`：

- 全部业务集合经 `server/src/cloudDb.js` 存到云数据库 `workbench_docs`（`id / collection / data(jsonb) / updated_at`）。业务 action 仍用原来的 `db.collection().findOne/updateOne/...`，**零改动**。
- JWT 密钥也存在云端 `_system/jwt_secret`，重启 / 重新发布后已签发的 token 继续有效，用户无需反复登录。
- 桌面版不设该变量，仍走原来的 MongoDB / 内存集合路径，**零回归**。
- 云端表与应用同域，走 `/.cloud/database/rest/**`，由 `workbuddyCloud.js` 的唯一 SDK client 调用；不另建客户端、不手写 fetch。
- 若云端请求失败会明确报错（不静默回退本地文件，避免"看起来能用但发布就丢"）；环境自检「数据持久化」会显示 `workbench_docs`。

### QQ 接入方式：WebSocket 与 Webhook

工作台默认 **WebSocket（出站长连接）**，不需要在 QQ 开放平台填回调地址；沙箱实测可完成 QQ 网关握手并保持心跳（`/workbench/ws-probe` 的 `cloudGatewayFeasible=true`）。

- 「在线」只表示长连接活着。若私聊 / 群 @ 不回复，先在「仪表盘 → WebSocket 连接状态」看「事件订阅」是否为「群/单聊✓」；若是「群/单聊✗」，到「设置 → 事件订阅」勾选 **单聊消息 C2C_MESSAGE_CREATE** 与 **群聊@消息 GROUP_AT_MESSAGE_CREATE** 并保存，再到仪表盘点「重连」。
- 如需改用 Webhook：QQ 开放平台「开发设置 → 事件订阅与回调 → 接入方式」切到 Webhook，回调地址填「设置 → 认证与连接」自动生成的整条地址，形如
  `https://botbuddy-workbench.app.workbuddy.host/webhook/qq?appId=1905499045&sharecode=4UINSS2CRR`
  - `appId` 用于定位该机器人的 App Secret 验签；
  - `sharecode` 是 WorkBuddy 分享链接必需参数，缺失会被平台在到达后端前 403「链接不完整」；
  - 旧逻辑在未配置 `PUBLIC_API_BASE` 时显示 `http://localhost:3000/...`，那只是本机占位值，QQ 服务器无法访问，已修复为按请求 Host 自动推导。
- 两种方式不要同时用于同一台机器人，避免重复回复或事件分流混乱。
| QQ 实时网关 / 定时调度 | 默认开启（`GATEWAY_OFF=0` / `SCHEDULER_OFF=0`）；沙箱 WS 握手与保活已实测通过 |

### 云服务接入（2026-11-23 已开通）

应用 `wbapp_bHytHFWYUs7rPd03HgYRje` 已开通 WorkBuddy 云服务。四个模块共用一个环境，本工作台按**加法**接入其中两个：

| 模块 | 接入的现有功能 | 落点 |
|---|---|---|
| **LLM（免密钥）** | AI 助手的 `ai/test`、`ai/chat`、群/单聊自动回复 | 「设置 → AI 配置」供应商下拉新增 **WorkBuddy 云服务（免密钥）**；选中后无需填 API Key / Base URL |
| **Database** | AI 调用留痕 `ai_logs` | 每次调用同步一条**脱敏指标**到云端 `workbench_ai_metrics`（provider / model / source / ok / ms，不存对话内容） |
| Auth | 未改动 | 保留原 JWT 账号体系与自助注册，避免破坏现有登录流程 |
| Storage | 未改动 | 现有素材功能是登记公网 URL，暂无文件上传需求 |

- 公开配置在 `cloud-config.json`（`endpoint` / `oauthRelayBaseUrl` / `publishableKey`），由平台激活时下发，可随包发布，**不含长期密钥**；服务端唯一客户端在 `runtime/server/src/workbuddyCloud.js`。
- 仅 `WORKBENCH_MODE=1` 启用：桌面版下拉不会出现该选项，也不会加载 SDK。
- 验证命令：`node scripts/smoke-cloud.js`（模型目录 / 数据库写读删 / 真实流式调用 / 失败路径，10 项）；`node scripts/smoke-workbench.js` 含 10b / 10c 云自检。
- 失败路径均有明确中文提示：`auth_*`（凭据或域名不匹配）、`quota_*`（额度不足）、`gateway_/model_*`（模型临时不可用）、网络不可达；云端写指标失败只告警，**不影响 QQ 自动回复**。
- ⚠️ 配额：模型调用与数据库写入消耗应用额度，耗尽时需在云端管理面板确认配额/账单。
- ⚠️ 边界：`workbench_ai_metrics` 是应用级运行指标表（服务端写入，不含用户隐私字段）；若日后接入云账号登录，应改为 `owner_id TEXT DEFAULT auth.uid()` + 严格 RLS。

## 配置说明

| 配置项 | 说明 | 默认值 | 必填 |
|---|---|---|---|
| `WORKBENCH_MODE` | 是否挂载工作台（桌面版不设） | `1`（仅发布包入口设置） | 是 |
| `PORT` | 监听端口，绑定 `0.0.0.0` | 平台注入 / 3000 | 是 |
| `JWT_SECRET` | JWT 签发密钥 | 无（内置开发密钥，**不可用于公网**） | ✅ |
| `DEMO_ADMIN_PASSWORD` | 首次启动播种的演示管理员密码 | 无（公开文档记录过默认口令） | ✅ |
| `BOTBUDDY_PERSIST_DIR` | JSON 落盘目录 | `workbench/data` | 否 |
| `BOTBUDDY_CLOUD_DB` | **云端持久化**（业务集合存到云数据库 `workbench_docs`），发布沙箱重建后账号 / 凭据不丢 | `1`（发布入口强制开启） | 否 |
| `BOTBUDDY_PERSIST_COLLS` | 本地落盘集合（`*` = 全部），仅作云端不可用时的兜底 | `*` | 否 |
| `GATEWAY_OFF` / `SCHEDULER_OFF` | 关闭 QQ 网关 / 调度 | `0`（发布入口强制默认开启；探针已验证沙箱可承载长连接） | 否 |
| `workbuddy.json → sharing.allowRegistration` | 是否允许访客自助注册 | `true`（主人已确认开放；改回 `false` 即恢复 403 拦截） | — |
| `workbuddy.json → sharing.denyActions` | 禁用高危 action | `[]`（公网建议用 `recommendedDenyActionsForPublicShare`） | — |
| `workbuddy.json → security.externalHosts` | 站外跳转 / 代理白名单 | QQ + 微信/搜狗相关域名 | — |

> ⚠️ `workbuddy.json` 是**本项目自定义的工作台清单**，不是 WorkBuddy 平台官方配置字段。
> ⚠️ 本目录**不要创建 `.env`**：包内出现指向本机的数据库连接串会被发布预检查拒绝。模板见 `.env.example`。

## 常见问题

### Q1：打开是空白页 / 控制台报 `__WB_ALLOWED_HOSTS__ is not defined`
A：垫片占位符没被替换。确认 `server/src/workbench.js` 用的是 **全局替换** `replace(/__WB_ALLOWED_HOSTS__/g, hosts)`；重跑 `node scripts/sync.js` 后重启服务。冒烟第 6 项专门守这个。

### Q2：所有接口都 401
A：先确认已登录；`PUBLIC` 白名单之外的 action 一律要求 JWT，这是原项目既有设计，不是改造引入的。

### Q3：注册按钮点了返回 403
A：当前已开放自助注册（`workbuddy.json → sharing.allowRegistration: true`），注册页需填账号、密码、密保问题、密保答案，成功后直接登录。若要收回，把该字段改回 `false` 并重新发布，门控会重新返回 403。开放注册会在 `/workbench/health` 触发安全告警，属预期提示。

### Q4：发布时被判成小程序 / 提示依赖外部数据库
A：确认 `directory` 指向的是 `workbench/` 子目录而不是项目根（根有 `project.config.json`、`.env`、`mongodb` 依赖）。跑 `WB_RELEASE_CHECK=1 node scripts/verify-workbench.js`，B 节就是为这个准备的。

### Q5：页面能开但样式/JS 全 404
A：发布工具可能把 `public/` 当构建输出排除了。确认上传清单里有 `public/assets/*.js`；必要时调整发布目录内资源目录名并同步 `WORKBENCH_STATIC_DIR`。

### Q6：重启后配置/订阅/任务没了
A：检查 `BOTBUDDY_PERSIST_COLLS` 是否为 `*`、`BOTBUDDY_PERSIST_DIR` 是否可写；`GET /workbench/health.storage` 会回报实际值。桌面版默认仍只落 `users`，这是刻意的零回归设计。

## 故障排查指南

| 现象 | 可能原因 | 排查步骤 | 解决方案 |
|---|---|---|---|
| 服务起不来 | `PORT` 被占用 / Node < 20.12 | 看启动日志、`node -v` | 换端口 / 升级 Node（`process.loadEnvFile` 需要 ≥20.12） |
| 页面白屏 | 垫片未注入、CSP 拦截、静态资源缺失 | `curl /`、`curl /workbench/bootstrap.js`、`curl /assets/*.js` | 重跑 sync；检查 `buildIndexHtml` 注入 |
| `/api` 全失败 | 后端未启动 / 共享中间件误拦 | `curl /health`；看 `/workbench/health.storage` | 按日志定位；`denyActions` 是否误配 |
| 登录后立刻掉线 | `JWT_SECRET` 每次启动不同 | 固定平台环境变量 | 用稳定强随机值，勿用内置开发密钥 |
| 数据串号 | 双键隔离被绕过 | 冒烟 17/20 项 | 检查 `_common.scope(user)` 是否被改动；本改造未碰该文件 |
| 发布被拒 | 包内混入 `.env` / 数据库驱动 / 小程序标记 | `WB_RELEASE_CHECK=1` 守卫 | `node scripts/sync.js --clean-data` 后重跑 |

## UAT 验收单（请主人逐项签收）

```
✅ 工作台验收单 —— BOTbuddy 个人工作台（v1.0.0）

一、功能验收
| # | 承诺功能 | 验证方式 | 结果 | 主人确认 |
| 1 | 浏览器打开工作台，页面与桌面版一致 | 打开 / 并逐页点侧栏 | ✅ 线上首页/JS/CSS 实测 200；逐页点侧栏待主人 | ⬜ |
| 2 | 原有 action 全部可用（登录/群/订阅/任务等） | WB_ADMIN_PASSWORD 冒烟 | ✅ 本地 24/24 全通过 | ⬜ |
| 3 | 桌面版功能与数据不受影响 | PORT=3401 对照 + 原 launch.vbs 启动 | ✅ 零回归对照通过（launch.vbs 真机未跑） | ⬜ |
| 4 | 上传后拿到分享链接 | 主人明确要求发布后执行 | ✅ 已发布并二次覆盖，链接不变 | ⬜ |
| 5 | 第二个用户可用自己账号访问且数据不串号 | 自助注册账号充当第二用户 | ✅ 本地 17–20 全通过（0 SKIP） | ⬜ |

二、异常与兜底验收
| 检查项 | 结果 | 主人确认 |
| 未登录访问受保护 action 返回 401 | ✅ 本地 + 线上均通过 | ⬜ |
| 开放注册后 auth/register 可建档并返回 JWT | ✅ 本地 + 线上均通过（线上已创建 1 个测试账号） | ⬜ |
| 断网/后端不可用时页面有明确提示而非静默白屏 | ⬜ 未实测 | ⬜ |
| 密码不落 localStorage（浏览器存储里查不到口令） | ✅ 守卫 C8 静态断言；浏览器实测待主人 | ⬜ |

三、文档与资产验收
| 检查项 | 结果 | 主人确认 |
| 收到《工作台改造说明》《使用说明》《工作台档案》 | ✅ 已交付 | ⬜ |
| 密钥全部在平台环境变量，包内无 .env / 无明文 | ⚠️ 包内无 .env 已达成；平台发布能力**不提供环境变量注入**，线上仍用内置开发密钥 + 默认演示账号，待收紧 | ⬜ |
| 发布前检查（F 节）全绿、data/ 为空 | ✅ 55/55，data/ 已清空 | ⬜ |
| 云服务四模块可初始化、模型目录非空 | ✅ `smoke-cloud.js` 10/10 | ⬜ |
| 云数据库写入可读回、验证数据已清理 | ✅ insert 201 / select 200 / delete 200 | ⬜ |
| 现有 AI 功能走真实云模型 | ✅ 下拉新增供应商、`ai/test` 1807ms、`ai/chat` 均返回真实文本 | ⬜ |
| 桌面版云服务零回归 | ✅ 下拉无云选项、原 DeepSeek 解析正常、`enabled()=false` | ⬜ |
| 线上云服务自检与 AI 云供应商 | ✅ `/workbench/cloud/health` models:14 / database:true；线上 `ai/test` 1513ms 真实返回 | ⬜ |

签收：______（主人）  日期：______
未通过项处理：转《工作台档案》「待优化项」→ 下次迭代卡
```

## 更新日志

- v1.0.0（2026-11-23）：首次交付。工作台发布包、Web 垫片、共享策略、文件型持久化、46 项守卫与 21 项 HTTP 冒烟；修复垫片占位符全局替换缺陷。

---

📌 **下次迭代卡**
- 本次已交付：可上传共享的个人工作台发布包（本地全绿，未执行真实发布）
- 下次回来做什么：主人确认后发布拿分享链接，分配第二个账号跑完线上多用户隔离冒烟，并按公网场景收紧 `denyActions`
- 需带来的材料：分享链接、第二账号、平台环境变量截图、多用户页面截图

> 工作台用起来后每 1-2 周回来迭代一轮，比一次搭完更贴合实际流程。
