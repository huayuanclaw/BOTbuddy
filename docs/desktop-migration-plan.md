# BOTbuddy 微信小程序 → 桌面端（Windows）迁移规划

> 状态：规划 v1（2026-11-04）
> 决策（已与主人确认）：
> 1. **应用形态**：Electron + React（Web SPA 套壳）—— 改动最不易出错、最易上手。
> 2. **运行环境**：仅 Windows 10/11，产物为 `.exe` / `.msi`。
> 3. **功能范围**：首版覆盖全部 200+ 页面（含 garden / huahua / flowerAdmin 等子包）。
> 4. **后端策略**：整体脱离 CloudBase，迁到自托管（腾讯云 Lighthouse），数据库用 MongoDB（与 CloudBase 文档型库语义最接近，改写最小）。

---

## 一、桌面版应用形态

| 维度 | 方案 |
|---|---|
| 外壳 | Electron（Chromium + Node.js 主进程），Windows 单实例 |
| 渲染 | React 18 + TypeScript + Vite |
| 进程模型 | 主进程（窗口/托盘/自动更新）+ 渲染进程（React SPA）+ 可选预加载脚本 |
| 后端连接 | 渲染进程经主进程转发 / 直连自托管 HTTP API（见第七节） |
| 打包 | `electron-builder`，Windows `nsis` 目标，单文件安装 |

**为何选 Electron 而非 Tauri**：现有代码 100% 是 JS/WXML/WXSS，Electron 直接套一个 Chromium 即可原样运行 Web SPA；Tauri 需 Rust 重写系统能力层，对 200 页大迁移反而增加摩擦。Electron 产物偏大（~150MB）但符合"最不易出错"诉求。

---

## 二、目标运行环境

- **OS**：Windows 10 22H2 及以上 / Windows 11。
- **运行时**：Electron 内置 Chromium（无需用户装浏览器）。
- **后端**：腾讯云 Lighthouse（Linux + Docker），Node 18+，MongoDB 6+，Nginx 反代 + HTTPS。
- **最低配置**：4GB RAM、500MB 磁盘；建议 8GB。
- **网络**：桌面端需联网访问自托管 API；断网时本地缓存（localStorage + IndexedDB）降级，与小程序"演示模式"对应。

---

## 三、主要需求

### 功能性需求（桌面端须等价小程序）
1. 账号登录（`session_token` 体系）、QQ 验证码登录、注册、找回密码。
2. 机器人绑定/切换（`{ownerUserId, botAppId}` 双键隔离）。
3. 仪表盘、群管理、订阅中心（含 `daily/index.js` 自动推送配置）、频道管理、富媒体、单聊、控制面板、命令库、后台管理、个人中心、设置、插片中心。
4. 花园/养花全子包（garden / huahua / flowerAdmin，约 230 页，自带登录与云函数）。
5. 游戏、互动、抽奖、语音、音乐等长尾插片。

### 非功能性需求
- **保真度**：交互体验与小程序一致（导航栏、主题明暗、字体缩放、对话式提示）。
- **可维护**：新增/修改页面遵循统一"移植 Playbook"，不逐个特判。
- **安全**：token 不落盘明文；API 走 HTTPS；本地存储仅放非敏感态。
- **更新**：内置自动更新（electron-updater，从 Lighthouse 拉版本）。
- **性能**：首屏 < 2s；长列表虚拟化；云函数调用并发受控（沿用现有 30s TTL 缓存思路）。

---

## 四、小程序 → 桌面端 功能改造映射

核心洞察：**整个前端只有 `utils/request.js` 一个 `wx.cloud.callFunction` 调用点**，且登录是账号制（不依赖 `wx.login`）。因此后端交互可"定点替换"，无需逐页改。

| 小程序机制 | 桌面端改造 | 改造量 |
|---|---|---|
| `wx.cloud.callFunction({name:'qq-bot-api', data:{action,...}})` | `api.call(action, data)` → `fetch(POST /api)` | **集中 1 处**（request.js 改 fetch） |
| `wx.getStorageSync/setStorageSync/removeStorageSync` | `localStorage`（敏感态用 `electron-store` 加密） | 全局 shim |
| `wx.navigateTo/redirectTo/reLaunch/switchTab` | React Router（路由守卫等价 app.js 的 AuthGuard/BotGate） | 全局 shim |
| `wx.showToast/showModal/showLoading/showActionSheet` | 桌面 Toast / Modal / Loading / ActionSheet 组件 | 全局 shim |
| `wx.setClipboardData/getClipboardData` | `navigator.clipboard` | 全局 shim |
| `wx.chooseImage/chooseMedia/previewImage` | `<input type=file>` + 图片灯箱 | 全局 shim |
| `wx.createInnerAudioContext/getRecorderManager` | `HTMLAudioElement` / `MediaRecorder` | 全局 shim |
| `wx.onThemeChange/getSystemInfoSync().theme` | `window.matchMedia('(prefers-color-scheme: dark)')` | 全局 shim |
| `Page()/Component()/App()/getApp()/getCurrentPages()` | `Page()` 运行时仿真（见第六节水） | 运行时层 |
| `setData()` / `this.data` | React state 代理（`this.setData` → `setState`） | 运行时层 |
| `WXML (wx:if/wx:for/bindtap/{{}})` | JSX | 逐页翻译（机械化） |
| `WXSS (rpx)` | CSS（`rpx→px` 按比例，或保留 rpx 用 px 基准） | 逐页翻译 |
| `demo` 演示模式（分包 mock） | 同逻辑迁到 Web 端 mock 模块 | 平移 |

> **关键策略**：采用 **Page/Component/wx 仿真层（Strategy 1）**——保留现有 `.js` 控制器逻辑几乎不动，只翻译视图层 WXML→JSX、WXSS→CSS。这比"逐页用 React 重写"更不易出错，契合"最易上手"。

---

## 五、界面适配方案

- **布局范式转换**：小程序是"单页栈 + 顶部自定义导航栏"；桌面端改为"**左侧主导航 + 右侧内容区 + 顶部工具栏**"的三栏布局，同时保留小程序原有的顶部横向 `navPages`（因为 app.js 已把导航抽象成 `navPages` 数组，直接渲染为侧栏）。
- **响应式**：以 min-width 断点适配窗口缩放；小窗时侧栏收起为图标。
- **字体缩放**：沿用 `app_font_scale` / `font-scale-N` 类，桌面端用 CSS 变量 `--font-scale`。
- **明暗主题**：沿用 `themeMode`（system/light/dark），桌面端用 `data-theme` 属性 + CSS 变量，等价于小程序 `dayMode`/`themeModeClass`。
- **交互差异**：
  - 触摸事件 `bindtap` → `onClick`；长按 → `onContextMenu` / `onMouseDown` 计时。
  - 下拉刷新 `onPullDownRefresh` → 桌面"刷新"按钮 + 列表滚动到底加载更多。
  - `scroll-view` → 原生 `overflow:auto` 容器。
  - 模态 `showModal` → 桌面居中对话框（保留 `confirmText/cancelText/success` 回调语义）。
- **系统能力**：托盘图标（最小化到托盘）、开机自启（可选）、全局快捷键（可选）。

---

## 六、整体结构规划

```
BOTbuddy/
├── desktop/                      # 桌面端（Electron + React）
│   ├── electron/
│   │   ├── main.js               # 主进程：窗口、托盘、自动更新、API 代理
│   │   └── preload.js            # 上下文桥接（可选）
│   ├── src/
│   │   ├── wx/                   # ★ wx.* 仿真层（迁移核心）
│   │   │   ├── index.ts          # wx 对象：storage/ui/nav/cloud/clipboard/media/theme
│   │   │   ├── page-runtime.tsx  # Page()/Component() 仿真 → React 组件
│   │   │   ├── router.tsx        # 路由栈 + 守卫（Auth/Bot/Slice）
│   │   │   └── ui.tsx            # Toast/Modal/Loading/ActionSheet 组件
│   │   ├── lib/
│   │   │   ├── api.ts            # 替换 utils/request.js（fetch 到自托管 /api）
│   │   │   └── slices.ts         # 平移 utils/slices.js（插片导航）
│   │   ├── pages/                # 平移小程序 pages/（.tsx + .css）
│   │   │   ├── login/  dashboard/  group/  subscribe/  admin/  ...
│   │   │   └── (garden/ huahua/ flowerAdmin/ 子包镜像)
│   │   ├── App.tsx               # 等价于 app.js（全局 Provider + 路由）
│   │   └── main.tsx
│   ├── package.json
│   └── vite.config.ts
│
├── server/                        # 自托管后端（替代 CloudBase 三云函数）
│   ├── src/
│   │   ├── index.js              # Express + MongoDB，action 调度器（包裹 qq-bot-api 逻辑）
│   │   ├── db.js                 # MongoDB 客户端（替代 wx-server-sdk）
│   │   ├── auth.js               # session_token / JWT 鉴权（平移现有 handler）
│   │   ├── webhook.js            # 替代 qq-bot-webhook（HTTP 端点）
│   │   ├── scheduler.js          # 替代 qq-bot-scheduler（node-cron）
│   │   └── actions/              # 原 qq-bot-api 各 action handler（平移）
│   ├── Dockerfile
│   └── package.json
└── docs/desktop-migration-plan.md
```

### 运行时层（wx 仿真）设计要点
- `Page(spec)` 返回一个 React 组件：把 `spec.data` 作为初始 state，`this.setData(patch)` 合并到 state；`onLoad/onShow/onHide` 映射到 `useEffect`；`this.route` 映射到当前路由；`this.navTo` 映射到 `router.push`。
- 全局 `wx` 对象在渲染进程注入，所有页面 `import { wx } from '@/wx'`（或挂到 `window.wx` 以兼容现有 `const app = getApp()` 写法）。
- `getApp()` → 返回全局 AppContext；`getCurrentPages()` → 返回路由栈数组。

---

## 七、后端整体迁移方案

现有后端已是 **单一 action 调度器**（`qq-bot-api` 按 `event.action` 分发），迁移成本可控：

1. **数据库**：CloudBase 文档库 → **MongoDB**。`db.collection(x).where().get()` 改为 `db.collection(x).find()`；聚合改写。建表/索引脚本从云函数 `_ensureCollection()` 迁为 `migrations/`。
2. **`qq-bot-api`**：包一层 Express：`POST /api` → `{action, token, ...data}` → 复用现有 handler 函数体（仅替换 `cloud.init`/DB 访问）。
3. **`qq-bot-webhook`**：暴露为 `POST /webhook/qq` 公网端点，Nginx 转发到 QQ 开放平台回调。
4. **`qq-bot-scheduler`**：迁为 `node-cron` 常驻任务（Lighthouse 上 `pm2` 守护），保留现有"批量读 + 30s TTL 缓存"优化。
5. **跨函数调用**：原 `wx.cloud.callFunction` 互调 → 改为 `fetch('http://localhost:PORT/api')` 内部调用。
6. **鉴权**：保留现有 `session_token` 校验逻辑，token 改为服务端签发（JWT 或随机串 + MongoDB 会话表），前端 `api.call` 自动带 `token` 不变。
7. **存储/媒体**：`cloud.uploadFile` → 对象存储（**默认腾讯云 COS**，同地域内网访问；仅在必须完全自托管时选 MinIO / Lighthouse 磁盘 + Nginx，见 12.9.1）；图片 `cloud://` → HTTPS URL（沿用现有 `getTempFileURL` 双兜底思路）。库里只存引用，不存二进制。

---

## 八、分阶段实施路线

> 虽首版目标是"全部 200+ 页"，但工程上必须分批，每批可独立验证。

- **P0 地基（1–2 周）**：✅ 已完成。Electron 壳 + wx 仿真层（38 个 API）+ `Page()` 运行时 + 路由守卫 + 后端 Express/Mongo 骨架 + `api.call` 通路 + login/dashboard 示范页。守卫 `verify-wx-shim.js` 全绿。
- **P1 核心闭环**：✅ 已完成第一批 `group` / `subscribe` / `admin` 三页 + 后端 14 个 action，端到端冒烟全过（内存回退模式，admin/admin123）。
- **P2 频道/媒体/单聊**：✅ 已完成 `channel` / `media` / `c2c` 三页核心切片 + 后端 17 个 action（含频道推送复用的 `task/*`）。守卫 `verify-desktop-p2.js` 47/47、全链路冒烟 40/40。broadcast / antispam / wordfilter / logs 为后续子页。
- **P3 核心管理台收尾**：✅ 已完成 `control` / `commands` / `settings` / `profile` / `plugins` 五页核心切片 + 后端 56 个 action（累计 99）。守卫 `verify-desktop-p3.js` 83/83、全链路冒烟 78/78。同时完成**系统性双键隔离整改**：修复 `authUser` 漏 `await`（切换机器人后归属键不变）、`group/list` 全表查询、`subscribe` 硬编码回退 `bot_demo_1`、多处「只按 id」查改、删除 4 处 `ok:true` 空数据骨架；补齐管理员 fail-closed、凭证脱敏、档案字段白名单。
- **P4 花园养花子包（4–6 周）**：garden + huahua + flowerAdmin（约 230 页，自带登录，按子包整包平移；后端新增 gardenApi 等同构服务）。
- **P5 长尾插片 + 打磨（2–3 周）**：games、interact、lottery、voice、music、shake、activity、pet、menu、tasks、welcome、ai、mockdemo；性能、自动更新、安装包签名、Windows 商店/分发、灰度。

> 阶段编号以本表 + `desktop/README.md` 进度表为准（P3 = 五页管理台，P4 = 养花子包）。早期规划曾把养花子包记为 P3，已统一。

### 已完成批次的验证基线
| 批次 | 页面 | 后端 action | 守卫 | 冒烟 |
|---|---|---|---|---|
| P0 | 2（login/dashboard） | 6 | `verify-wx-shim.js` 38/38 | — |
| P1 | 3（group/subscribe/admin） | 14 | wx-shim 回归 | 8 项端到端 |
| P2 | 3（channel/media/c2c） | 17（累计 43） | `verify-desktop-p2.js` 47/47 + wx-shim 38/38 | 40 项端到端 |

⚠️ **沙箱限制**：桌面端 TSX 未做完整类型检查（未装 `node_modules`），需在 Windows 上 `cd desktop && npm install && npm run dev` 验证；后端无 MongoDB 时走内存回退，重启即丢失数据。

---

## 九、风险与对策

| 风险 | 对策 |
|---|---|
| 200 页逐页移植工作量巨大、易漂移 | Page/Component 仿真层让 `.js` 逻辑复用，仅翻译视图；配"移植 Playbook" + 守卫脚本 |
| WXML→JSX 语义差异（wx:for 索引、事件对象） | 提供 `wx:for`→`map`、`bindtap`→`onClick(e.currentTarget.dataset)` 的机械化转换规则与 codemod |
| `rpx` 单位与桌面像素差异 | 统一以 750rpx=桌面某基准宽（如 480px）换算为 `px` 或 `em`；用 CSS 变量 |
| 后端 Mongo 聚合/事务差异 | 先迁读多写少模块；聚合受限处用 JS 端全量 + 处理（沿用小程序既有手法） |
| 自托管鉴权安全 | token 服务端签发 + HTTPS；本地仅存非敏感态 |
| 桌面端断网/弱网 | 本地缓存 + 离线降级（平移 demo 模式） |
| 花园子包自带登录与 BOTbuddy 登录双轨 | 保留子包豁免逻辑（app.js 已有 `subpackages/garden`、`huahua` 整包豁免） |

---

## 十、验证与质量保障

- **单元测试**：`api.call` 返回结构归一化（`{code, ok, message, data}`）沿用现有契约；后端 action 直接复用云函数单测。
- **守卫脚本**：平移现有 `scripts/verify-*.js` 思路，对桌面端新增 `verify-wx-shim.js`（确认所有 `wx.*` 调用都有桌面实现）、`verify-page-port.ts`（确认页面已完成视图翻译）。
- **端到端**：Electron 内登录 → 绑机器人 → 订阅中心配置 → 后台管理，对照小程序真机行为。
- **性能基线**：首屏、云调用延迟、内存占用，对比小程序"云后台"指标。

---

### 本次已交付的基础脚手架（见 `desktop/` 与 `server/`）
- `desktop/electron/main.js`：Windows 单实例窗口 + 托盘 + 自动更新钩子。
- `desktop/src/wx/*`：wx 仿真层（storage / ui / nav / cloud / media / theme）+ `Page()` 运行时。
- `desktop/src/lib/api.ts`：等价 `utils/request.js` 的 `api.call`，走 `fetch` 到自托管 `/api`。
- `desktop/src/pages/login/*`：移植示范页（验证仿真层跑通现有控制器逻辑）。
- `server/src/index.js` + `db.js` + `auth.js`：Express + MongoDB action 调度骨架。

---

## 十一、数据层决策（2026-11-04 用户确认，仅设计、不含实现）

### 11.1 已确认前提
| 项 | 结论 |
|---|---|
| 使用形态 | **多用户 / 多设备同时使用** ⇒ 必须服务端权威库，客户端本地文件方案出局 |
| 与小程序关系 | **过渡期与 CloudBase 共用一份数据 / 双写；后续桌面版独立一套** ⇒ 双写必须限期、分阶段退出 |
| PII 留存 | 单聊历史、用户 openid、昵称**长期保存**，且需**导出与删除能力** |
| 断网行为 | 桌面端**允许离线写队列** |
| 审计 | 操作日志需**防篡改** |
| 存量数据 | CloudBase 历史用户 / 订阅 / 命令库 / 日志**需要迁移** |
| 养花子包 | **同 MongoDB 实例、不同库、不同账号**，另设账号映射表预留统一登录；理由：自带账号体系、PII 与留存策略不同、故障域隔离 |
| 鉴权 / 验证码 | **access 2h + refresh 30d（会话表可吊销）**；验证码走 **Redis**（10 分钟 TTL） |
| 双写期读源 | **PC 端（MongoDB 自托管侧）为权威读源**；截止时点与切流判据按 11.5 三阶段执行；**小程序 CloudBase 云函数同步改造**配合双写 |
| 离线队列 | 允许范围**按 11.4 执行**（已确认） |
| 留存与删除 | **软删 + 30 天宽限期**（期间可撤销、可导出）；到期物理清除；**审计日志留存 3 年（定稿）** |
| 双写截止 | **硬日期 2026-12-31**（最晚停写日，冲突处理见 12.0 / 12.8） |

### 11.2 结论变化：数据层从「配套」升级为「最高风险模块」
上述六项叠加，使数据层新增四项原脚手架不具备的能力：数据主体能力（导出/删除）、离线写队列与幂等重放、防篡改审计、双写与存量迁移一致性。它们需要**独立数据域**，不能塞进现有 23 个业务集合的 handler。

| 新增数据域 | 存放位置 | 作用 |
|---|---|---|
| 离线写队列 | 桌面端**本地持久化**（SQLite / 文件，非内存数组） | 记录 opId、action、payload、入队时间、重试次数、状态；重放时**动态解析当前权威源** |
| 设备会话 / token 版本 | 主库 `botbuddy` | access 2h / refresh 30d；jti、deviceId、refreshHash、revokedAt；删号或改密即撤销全部会话、支持单端下线 |
| 验证码（短 TTL） | **Redis（已确认）** | 10 分钟 TTL，跨进程共享、重启不丢、可限流；不进主库、不进导出范围、不进审计 |
| 导出任务 / 删除请求 | 服务端库 | 状态机：申请 → **软删标记 + 30 天宽限（可撤销 / 可导出）** → 到期物理清除 → 五处确认（主库 / 镜像 / 养花库 / Redis / 本地队列） |
| 防篡改审计日志 | 服务端**独立 append-only 集合** | prevHash 哈希链、业务账号仅 insert 权限、**不存明文 PII**（只存主体 ID 引用）；**只在权威源侧生成** |
| 切流登记 / 迁移批次 | 服务端库 | 每个数据域的权威源标记、批次校验结果、回滚点 |
| 账号映射表 | 主库 `botbuddy` | 主账号 uid ↔ 养花子包账号 uid ↔ 来源系统；两库不共享 JWT 签发密钥与会话表；映射本身属 PII 关联，纳入导出/删除范围 |

### 11.3 边界调整（相对 2026-11-04 首次评估）
- JWT 本身仍无状态（access 2h），但**refresh 30d 与吊销能力由 `device_sessions` 表承载**；纯 `verify()` 的 7 天无状态 token 已被替换，删号/改密可即时失效。
- 验证码从「不入库」调整为「不进主库、进 Redis」（已确认）。
- 养花子包与主库**只在实例层共居**：库、账号、JWT 密钥、会话表、审计链全部隔离；跨库只允许经账号映射表做身份关联，不做跨库 join 与跨库事务；导出/删除请求需同时遍历两个库中对应用户。
- 日志**拆两类**：`bot_logs` 等运行日志可沿用 90 天 / 每任务 300 条清理；`audit_logs` 不可清理，两条策略不能共用。
- 客户端本地存储除会话与偏好外，新增唯一一个业务承载物：离线写队列；它**不是权威数据**，只是写意图缓冲。
- 其余不变：QQ 实时状态不落库、二进制媒体走对象存储、命令库内置基线由代码生成、归属键只由服务端查库得出。

### 11.4 离线写队列的允许边界（已确认，按此执行）
- **允许入队**：偏好与设置草稿、自定义命令 / MD 模板编辑、订阅开关、插件启停、通知已读。
- **禁止入队**：一切产生 QQ 外部副作用的 action（发消息、禁言、撤回、入群审批、MD 下发、频道发帖）、管理员操作、凭证与激活机器人切换、导出与删除请求。
- 理由：外部副作用不可回滚，重放会造成重复发送；现有 `lastRunKey` 幂等只覆盖定时任务，不覆盖手动操作。

### 11.5 数据主权三阶段（权威源已定为 PC 侧，双写必须限期退出）

> 用户确认双写期 **PC 端（MongoDB 自托管侧）为权威读源**，与原方案「A 阶段 CloudBase 权威」相反，故三阶段语义修正如下：权威源从第 0 天起就是 MongoDB，B 阶段不再是「切到 MongoDB」，而是「按域停止向 CloudBase 写」。

| 阶段 | 权威源 | 动作 | 切流 / 停写判据 |
|---|---|---|---|
| **A0 前置：存量导入** | — | CloudBase 历史数据先全量导入 MongoDB 并校验（补全缺失 `botAppId`）；**完成前不得开启双写**，否则权威源缺历史数据 | 条数一致 + 抽样字段一致 + 老数据双键补全率 100% |
| A 共存双写 | **MongoDB（PC 侧）** | 所有写先落 MongoDB，再同步镜像到 CloudBase；小程序云函数同步改造以配合写双落；按域登记权威源；导出/删除以 MongoDB 为主、CloudBase 从属 | 镜像延迟与差异监控连续为 0 |
| B 按域停写 | MongoDB | 逐域停止 CloudBase 写入并转只读归档，新数据域（`c2c_history`、`scheduled_tasks` 等）优先；小程序读源按域路由到权威源 | 条数一致 + 抽样字段一致 + 双写差异 0 连续 N 轮 |
| C 独立 | MongoDB 全量 | 删除双写通道，CloudBase 归档可回读，桌面独立一套 | 归档可回读、回滚点保留 |

**权威源反转带来的六条推论（实现时逐条落实）**
1. **写路径反转**：以 MongoDB 写成功为准，CloudBase 为从属镜像；镜像失败进重试队列并告警，不阻塞主写，但须明确小程序侧镜像可能滞后。
2. **幂等与状态判定只认 MongoDB**：`lastRunKey`、订阅开关、任务启用态、会话状态、删除状态一律以权威源为准，CloudBase 副本不参与判定。
3. **迁移顺序前置**：A0 必须先于 A（见上表），这是权威源提前确立后新增的硬顺序约束。
4. **离线队列重放目标固定为权威源**，但仍保留一层可配置路由、不硬编码端点，便于 C 阶段换端点或故障转移。
5. **删除/导出跨源跨库**：MongoDB 主执行、CloudBase 从属清除，双源确认后才返回完成；账号映射表与养花子包库中同一用户一并处理。
6. **审计只在权威源侧生成**：CloudBase 不生成审计条目，避免两条 `prevHash` 链分叉、无法互证。

> **双写硬截止：2026-12-31**。判据达成可提前申请停写，但最晚不得晚于该日；到期未达判据时**禁止无条件停写**，按 12.0 的兜底流程执行并留审批记录。

> 仍不建议全库长期双写：两边隔离实现细节不一致（如内存集合不支持 `$or`、CloudBase 聚合受限），且最终目标是独立一套，长期双写会持续累积漂移。

### 11.6 已识别的硬约束（实现前必须解决）
1. 现有 `auth.js` 仍是**无状态 JWT（7d、无 jti、无吊销表）**，需按已确认方案替换为 access 2h + refresh 30d + `device_sessions`；否则删号后旧 token 仍可用至过期。
2. 现有删除全为 `deleteOne` **硬删除**，无删除状态机、无双源传播、无导出清单、无跨养花库遍历。
3. 存量数据早于 `{ownerUserId, botAppId}` 双键模型，可能**缺 botAppId**；A0 必须补全或显式标记，否则按双键查询会整体查不到。
4. 离线队列重放目标固定为权威源，但**端点须可配置**，不硬编码，避免 C 阶段换端点或故障转移时失效。
5. 审计「不可篡改/不可删」与用户「删除能力」冲突：解法是审计只留主体引用与脱敏摘要，PII 明文随删除请求清除。
6. `server/src/db.js` 的内存回退在生产必须改为「连不上即启动失败」，绝不能静默降级。
7. **小程序 CloudBase 云函数同步改造是 A 阶段的前置依赖**：写侧双落必须先就绪，否则小程序产生的写不会进入权威源。
8. **软删是全链路改造，不是加一个字段**：99 个 action 的 find / count / update / delete 都要过滤软删记录，漏一处即把已删数据读出来；到期物理清除又依赖常驻定时任务（见 11.7）。
9. **在线迁移有前置依赖**（W2 阻断）：CloudBase 云函数须先补 `updatedAt` + `migration_delta` 影子写，否则 A0 全量导入之后产生的增量写无法追平；除非改走经显式审批的短停服窗口（见 12.9.2）。
10. **权威源不可达必须 fail-closed**：读侧不得静默回落 CloudBase 镜像，否则删除、导出、`lastRunKey` 幂等判定会读到陈旧数据，与「PC 权威」直接冲突（与第 6 条「连不上即启动失败」同一纪律）。

### 11.7 留存与删除策略（已确认：软删 + 30 天宽限期 / 审计单列）

**三套彼此独立的时钟，不得混用**

| 数据类别 | 保留时钟 | 到期动作 |
|---|---|---|
| 用户业务数据（含 PII：`users` / `user_bots` / `c2c_history` / `forum_threads` / 通知 / 账号映射表 / 养花库对应记录） | 长期保存 → 删除申请起 **30 天宽限** | 宽限期内可撤销、可导出；到期物理清除，五处确认 |
| 运行日志（`bot_logs` / `task_logs`） | 沿用既有 90 天 / 每任务 300 条 | 自动清理，可删 |
| 防篡改审计（`audit_logs`） | **3 年（定稿）** | 不随用户删除而删；到期**整段封链归档后移除** |

**软删带来的七条设计推论**

1. **统一查询过滤**：所有业务查询需带 `deletionState` 过滤且仍遵守 `{ownerUserId, botAppId}` 双键；建议收敛到统一查询封装，并用守卫逐模块扫描漏网查询（项目铁律：不能靠人工、不能靠正则假绿）。
2. **状态机**：申请 → 软删标记（记录 `requestedAt` / `scheduledPurgeAt`）→ 30 天宽限（`revokedAt` 可撤销）→ 物理清除。撤销须同步主库、CloudBase 镜像与养花库。
3. **导出分两种**：宽限期内的导出**必须包含软删数据**（否则用户拿不到待删内容）；常规导出默认排除软删数据。两者不能共用一个查询。
4. **scheduler 升级为上线硬依赖**：到期物理清除需要常驻定时任务，自托管 `node-cron` 此前仅标为待办，现为 A 阶段阻断项；清除任务本身必须幂等、可重跑、有执行记录。
5. **离线队列必须一起清**：物理清除时同步清除该用户在桌面端本地队列中的待重放写意图，否则重放会把已删数据「复活」。
6. **审计主体不悬空**：主体物理删除后，审计条目保留，但用不可逆 `subjectKey`（哈希）替代主体引用以维持链连续，且绝不还原 PII。
7. **审计到期不能删单条**：`prevHash` 链删中间节点即断链 ⇒ 按年/按批次**分段封链**，到期整段归档后移除；审计到期动作与用户删除动作完全解耦。

> 删除完成判据 = 主库 + CloudBase 镜像 + 养花库 + Redis（验证码）+ 桌面端本地队列 **五处确认**，缺一不得向用户返回「已删除」。

### 11.8 三项阻断的顺序闭环（W1 → W2 → W4，2026-11-04 第六轮优化）

> 用户把原「剩余待确认 3 项」按阻断周次重排，要求**按顺序优化**。优化方式不是继续追问，而是把每项拆成「默认方案（不回复即按此执行）／真阻塞输入（不答则该周不能开工）／可验收放行门」，并把放行门嵌进 12.8 排期，避免问题跨周漂移。

| 顺序 | 阻断项 | 默认方案（不回复即按此） | 仍需主人答的输入（★＝真正卡开工） | 放行门 | 未过处理 |
|---|---|---|---|---|---|
| ① **W1** | Lighthouse 资源：MongoDB / Redis 是否就绪、备份、RPO/RTO、对象存储选型 | MongoDB 6+ 同地域实例 + 每日 `mongodump --oplog` 全量 & 增量、保留 30 天、**RPO ≤ 5min / RTO ≤ 30min**；Redis 只存验证码（可丢）；对象存储 **腾讯云 COS**（媒体 / 导出副本 / 审计冷归档） | ★ 实例是否已安装、版本与部署形态（单机 / 副本集）；★ Lighthouse 地域与云函数到它的网络路径。RPO/RTO 与 COS 选型不答按默认 | **Gate-1**（12.9.1，8 项清单） | 不建集合、不启双写、W2 顺延；**禁止用内存回退顶替** |
| ② **W2** | A0 迁移窗口：允许停服多久 / 在线迁移、A0 期间小程序是否只读 | **在线迁移**：全量快照 → 增量追平 → **≤ 60s 冻结切流** → 开双写；停服时长 = 0；A0 期间小程序**不整体只读** | 是否允许 W1 前置 `updatedAt` + `migration_delta` 影子写（不答按「允许」）；★ 若不允许，**必须给出可停服时长**（唯一卡开工项）。只读范围不答按默认 | **Gate-2**（12.9.2，8 项清单） | 既无影子写又无停服窗口 ⇒ A0 不得开工（导入后增量写必丢） |
| ③ **W4 前** | 云函数读侧策略 | **默认按域路由到权威源 MongoDB**，`cutover_registry.readSource` 登记，统一 `readRoute(domain)` 单点；权威源不可达 **fail-closed 503**，不静默读镜像 | 无（除非要申请例外） | **Gate-3**：最晚 **11/24（W3 结束）** 登记例外，逾期锁定默认 | 例外须限期 ≤ 12/08 且接受 5 条限制（12.9.3），不得带入 W6 停写 |

**顺序依赖（不可跳步）**：Gate-1 未过 ⇒ 不建表 / 不开 W2；Gate-2 未过 ⇒ 不导入 / 不进 W3 写侧；Gate-3 是 W3→W4 之间的**单向门**，逾期不追溯受理。

**已确认并归档**：养花拓扑（同实例/不同库/不同账号 + 映射表）、JWT 与验证码（2h+30d / Redis）、PC 侧权威读源 + 三阶段判据、小程序云函数同步改造（写侧）、离线队列边界（11.4）、软删 + 30 天宽限期与三套留存时钟（11.7）、**审计留存 3 年**、**双写硬截止 2026-12-31**、**读侧默认按域路由权威源**。详细设计与周计划见第十二章，三项阻断的放行门见 12.9。

---

## 十二、数据层详细设计（2026-11-04 定稿 · 设计契约，非实现代码）

### 12.0 定稿参数与硬日期兜底

| 参数 | 定稿值 | 备注 |
|---|---|---|
| 审计留存 | **3 年** | 到期整段封链归档后移除 |
| 双写硬截止 | **2026-12-31** | 最晚停写日 |
| 软删宽限 | 30 天 | 期间可撤销、可导出 |
| 删除完成判据 | 5 处确认 | 主库 / 镜像 / 养花库 / Redis / 本地队列 |
| 切流判据 | 条数一致 + 抽样字段一致 + 双写差异 0 连续 **N ≥ 12 轮**（约 1 小时，按 5 分钟一轮） | N 可调，须在 W3 前冻结 |
| 读侧默认 | **按域路由权威源 MongoDB** | 例外最晚 11/24 提出、最长到 12/08，见 12.9.3 |
| RPO / RTO | **≤ 5 min / ≤ 30 min**（推荐值，待确认） | 单机 + oplog 增量才可能达标；RPO≈0 须副本集 |
| 对象存储 | **腾讯云 COS** | 媒体 / 导出副本（7d TTL）/ 审计封链冷归档 |
| 阻断门顺序 | **Gate-1（W1）→ Gate-2（W2）→ Gate-3（W4 前）** | 未过不放行、不静默顺延，见 12.9 |

**硬日期兜底（三条，必须写入 `cutover_registry` 与审计链）**
1. 12/31 是**最晚停写日**，不是「无条件停写日」；判据达成可提前申请停写，但不得晚于该日。
2. 到期判据未达成：**冻结 CloudBase 写入、保留双写读链路、生成差异清单、由用户显式审批延期**；**禁止自动停写**，否则小程序侧未同步的写会直接丢失。延期审批本身记入审计。
3. **12/31 与年度审计封链撞期**：审计封链提前到 **12/30**（或顺延 1/1），两动作分人复核，避免同日叠加两个不可逆操作。

### 12.1 集合与索引清单

**主库 `botbuddy`**（养花库 `garden` 同构但账号/会话/审计链独立）

| 组 | 集合 | 关键字段 | 留存时钟 |
|---|---|---|---|
| 身份与会话 | `users`、`user_bots`、`device_sessions`、`account_links`、`user_notifications` | `_id/uid`、脱敏凭证、`isActive`、`jti/revokedAt`、`primaryUid↔gardenUid` | 长期 / 删除后 30 天 |
| 业务资产与配置 | `known_groups`、`known_channels`、`channel_permissions`、`channel_pins`、`group_welcomes`、`forum_threads`、`c2c_history`、`scheduled_subscriptions`、`scheduled_tasks`、`channel_schedule`、`custom_commands`、`keywords`、`md_templates`、`md_sent`、`plugins`、`slice_enabled`、`bot_config`、`bot_control` | `groupOpenid/channelId/id`、`lastRunKey`、`enabled`、`targetChannels/targetGroups`、`alive`、PII（`openid/nickname`） | 长期 / 删除后 30 天 |
| 流水与日志 | `bot_logs`、`task_logs`、`broadcast_history`、`audit_logs` | 时间戳、`runKey`、链式字段 | 运行日志 90 天 / 每任务 300 条；**审计 3 年** |
| 治理 | `export_jobs`、`deletion_requests`、`cutover_registry`、`migration_batches` | 状态机字段、`scheduledPurgeAt`、五处确认位 | 按任务生命周期 |
| 客户端 / 缓存 | `outbox`（桌面端本地持久化）、`verification_codes`（Redis） | `opId/retryCount`、`TTL 10min` | 重放完成即清 / 自动过期 |

**索引规则**
1. 每个业务集合统一复合索引 `{ownerUserId:1, botAppId:1, deletionState:1, createdAt:-1}`（双键 + 软删过滤 + 时间序）。
2. 每个业务集合唯一索引 `{ownerUserId:1, botAppId:1, id:1}`，支撑迁移与双写的幂等 upsert。
3. 特例：`c2c_history` 追加 `{..., direction:1, createdAt:-1}`；`scheduled_tasks` 追加 `{..., enabled:1, lastRunKey:1}`；`device_sessions` 追加 `{uid:1, deviceId:1}` 与 `expiresAt` TTL；`audit_logs` 追加 `{chainId:1, seq:1}`（唯一）与 `{subjectKey:1, ts:-1}`。
4. 双写期 **CloudBase 侧索引需同步配置**；单集合索引 ≤ 3 个，避免写放大。

### 12.2 双键查询封装（契约）

| 入口 | 契约 | 失败行为 / 约束 |
|---|---|---|
| `scoped(user, extra)` | 产出 `{ownerUserId, botAppId, deletionState: {$ne:'pending'}, ...extra}` | 缺 `botAppId` ⇒ 返回**空查询标记**，handler 直接返回空集，**不查全表、不回退系统机器人/环境变量** |
| `findScoped / countScoped / updateScoped / deleteScoped` | 所有读写一律经 `scoped`；禁止裸 `coll().find({ id })` | 由守卫 G1 逐模块扫描 |
| `includeSoftDeleted: true` | **仅导出任务**可显式开启 | 常规查询默认排除软删数据 |
| 写操作 | 同样注入双键 + 非软删，防止改到已删记录 | `update` 命中 0 不报错 ⇒ **必须回读** |
| 判权 | `_isPlatformAdmin` fail-closed，判权不跨函数 | 入站只传身份原料，服务端查库 |
| 归属来源 | 只认服务端查库得到的 `botAppId` | 前端永不传 appId |

### 12.3 删除 / 导出状态机

**删除**：`requested → pending(soft-deleted, 30d) → purging → purged`；`pending → revoked`（回到 active）；`purging → failed`（重试 + 死信 + 告警）
关键字段：`requestId / requestedAt / scheduledPurgeAt / revokedAt / purgeStartedAt / purgedAt / confirmations{mongo,cloudbase,garden,redis,outbox}`

1. 申请：校验身份 → 生成 `requestId` → 写审计（append-only，只记 `requestId + subjectKey`）。
2. 软删：按 PII 清单遍历所有集合打标记；`device_sessions` 全部 `revokedAt`；Redis 验证码清除。
3. 宽限 30 天：可撤销（清标记、恢复数据）；**撤销不复活旧 token**，用户须重新登录。
4. 宽限期内导出：**必须包含软删数据**；常规导出默认排除；导出文件设 **7 天 TTL + 一次性下载令牌**，且导出副本本身纳入后续物理清除范围。
5. 到期：自托管 scheduler 幂等扫描 `scheduledPurgeAt ≤ now && state === 'pending'`。
6. 物理清除五处并逐处回执；任缺一不得置 `purged`。
7. 写审计「purge completed」，不记 PII。
8. 失败重试 + 死信 + 告警；**绝不提前向用户返回「已删除」**。

**导出**：`queued → collecting → ready → delivered → expired`；按 `ownerUserId` 跨库（主库 + 养花库）聚合，双写期需合并两源并按唯一索引去重。

### 12.4 审计分段封链结构

| 字段 | 说明 |
|---|---|
| `chainId` | 按年分段，如 `audit_2026` |
| `seq` | 链内自增序号，`{chainId, seq}` 唯一 |
| `ts / actorKey / action / targetRef / payloadHash` | `actorKey` 用不可逆 `subjectKey`（HMAC+固定盐），不存明文 uid/openid/昵称 |
| `prevHash / hash` | `hash = SHA256(chainId|seq|ts|actorKey|action|targetRef|payloadHash|prevHash)`；创世 `prevHash = 64 个 0` |

规则：① 业务账号对审计集合**仅 insert 权限**；② 年末生成 `seal` 记录（根 hash + 条目区间 + 封链时间），封链后整链只读；③ **3 年到期按 `chainId` 整段归档到冷存并移除**，不删单条（删单条即断链）；④ 离线校验脚本按 `seq` 重算全链，断点或篡改即告警；⑤ 用户删除不影响审计条目，主体引用靠 `subjectKey` 保持链连续；⑥ 双写期**只在 MongoDB 权威源生成**，CloudBase 不写审计。

### 12.5 A0 迁移批次校验清单

| 批次 | 数据域 | 主要集合 | 依赖 |
|---|---|---|---|
| B0 | 账号 | `users`、`user_bots`、`account_links` | 无 |
| B1 | 配置 | `custom_commands`、`keywords`、`md_templates`、`plugins`、`slice_enabled`、`bot_config` | B0 |
| B2 | 资产 | `known_groups`、`known_channels`、`channel_permissions`、`group_welcomes` | B0 |
| B3 | 订阅与任务 | `scheduled_subscriptions`、`scheduled_tasks`、`channel_schedule` | B2 |
| B4 | 消息与内容 | `c2c_history`、`forum_threads`、`channel_pins`、`md_sent`、`broadcast_history` | B2 |
| B5 | 日志 | `bot_logs`、`task_logs`（仅 90 天窗口内） | — |
| B6 | 审计 | **不迁**（云端无同类链），新链自 A 阶段起 | — |

**每批次必过 9 项校验**：① 源/目标条数一致；② 抽样字段一致（含 PII 与时间字段）；③ **双键补全率 100%**（缺 `botAppId` 按 `user_bots` 激活关系回填，无法回填的显式标 `legacy_unassigned` 并隔离，不混进正常查询）；④ 唯一索引无冲突；⑤ 时间字段类型一致（避免 Date→ISO 串老坑）；⑥ 幂等重跑不产生重复；⑦ 批次前快照 + 可整体回退；⑧ 软删字段初始化；⑨ 差异清单为空。

**不迁项**：命令库内置基线（由 `COMMAND_DEFS` 生成）、已删除的 328KB 本地镜像、Redis 验证码、所有临时态。
**A0 完成判据**：B0–B5 全部 pass + 差异 0 连续 N 轮 + 回滚演练成功 ⇒ 才允许进入 A。

### 12.6 云函数改造点

| 云函数 | 改造 | 风险 |
|---|---|---|
| `qq-bot-api` | 接入统一写路由（先落 MongoDB，再镜像 CloudBase）；读侧经统一 `readRoute(domain)` **按域路由到权威源**；`session_token` 校验兼容 JWT；幂等以 MongoDB 为准；`_isPlatformAdmin` fail-closed 保持 | 写漏一边即权威源缺数据；读散落硬编码即无法按域切 |
| `qq-bot-scheduler` | **A 阶段起云端停止执行发送**，只同步状态；发送统一由自托管 scheduler 承担 | ⚠️ 两套调度器并存会**重复推送**，必须在 W3 前处理 |
| `qq-bot-webhook` | QQ 平台回调仍打 CloudBase，需把事件转发到自托管；或改 webhook URL（需 QQ 开放平台配置） | 事件重复投递需幂等 |
| **前置（W1，`qq-bot-api` 写路径）** | 所有业务写补 `updatedAt` 并同函数内写 `migration_delta` 影子记录，供 A0 在线追增量 | 影子写漏一处 ⇒ A0 追平后有增量丢失（12.9.2） |
| 通用 | `_ensureCollection()` 与 CloudBase 索引同步、诊断日志禁止整串 token（只回长度 + 前 6 位） | 越权 / 泄密 |

改造顺序：**W1 影子写 → 写路由 + webhook 转发（W3）→ 停云端 scheduler 发送（W3）→ Gate-3 → 读侧按域路由（W4）**。

读侧三条纪律（12.9.3）：① 只读经 `readRoute(domain)` 单点，`cutover_registry.readSource` 默认 `mongodb`；② 权威源不可达 **fail-closed 返回 503，禁止静默回落 CloudBase 镜像**；③ W3 尚未切读时，差异监控须把小程序读源标为 `pending`，不得把「读旧源」误判为「双写一致」。

### 12.7 守卫断言项（沿用项目铁律：先自证提取数 > 0、剔注释、vm 真跑、喂违规样本自证）

| 守卫 | 断言 |
|---|---|
| G1 双键隔离 | 扫全部 action 的查询调用，参数必须含 `scoped/scope`；喂「裸 `find({id})`」违规样本自证能抓到 |
| G2 软删过滤 | 所有读查询经封装注入 `deletionState`；仅导出入口可 `includeSoftDeleted` |
| G3 fail-closed | 缺 `botAppId` 返回空；源码不含 `process.env.QQ_APP_ID` 回退 |
| G4 删除状态机 | 五处确认齐全才置 `purged`；撤销不复活旧 token |
| G5 审计链 | 只在权威源生成、CloudBase 无 audit 写入；用真实样本 vm 重算 hash 链 |
| G6 幂等 | `lastRunKey` 只在 MongoDB 判定；双写不产生双份任务执行 |
| G7 迁移 | 双键补全率、唯一索引、幂等重跑、回滚点、时间类型 |
| G8 队列目标源 | 重放端点可配置、不硬编码 CloudBase |
| G9 硬日期 | 12/31 前 `cutover_registry` 有停写记录；**判据未达成不得自动停写**，延期须有审批标记 |
| G10 回归 | `verify-wx-shim` 38/38、`verify-desktop-p2` 47/47、`verify-desktop-p3` 83/83 持续全绿 |
| **G11 读路由（新）** | 读入口统一经 `readRoute(domain)`，默认 `mongodb`；喂「handler 内硬编码读 `cloudbase`」违规样本自证能抓到；例外须有 `approvedBy` + `expiresAt` 且不得晚于 12/08 |
| **G12 fail-closed（新）** | 源码中不存在「权威源异常 → 回落 CloudBase 镜像」分支；生产 `isMemory()` 关闭；`cutover_registry.writeMode='off'` 期间零双写调用 |
| **G13 迁移增量（新）** | `migration_delta` 与业务写在同一函数内；切流前差异 0 连续 N 轮；冻结期 webhook 事件按事件 id 去重落队、不丢不重放 |

### 12.8 A0 → A → B → C 实施顺序（2026-11-04 → 12-31，8 周）

| 周次 | 日期 | 阶段 | 主要交付 | 退出判据 / 回滚 |
|---|---|---|---|---|
| W1 | 11/04–11/10 | A0 准备 | 资源就绪（Mongo/Redis/COS）、**Gate-1 八项清单**、建集合与索引、**`migration_delta` 影子写**、`cutover_registry` 初始化、双键封装、删除/导出状态机、审计链基础、守卫 G1/G2/G3/G11/G12 | **Gate-1（12.9.1）全过**；回滚＝不启用新代码、保持 CloudBase 单写 |
| W2 | 11/11–11/17 | A0 迁移 | 在线迁移四步（快照 → 追平 → ≤60s 冻结切流 → 开双写）、B0–B5 批次 + 9 项校验 + 回滚演练 | **Gate-2（12.9.2）全过**：差异 0 连续 N 轮、双键补全 100%、回滚演练成功；回滚＝批次快照整体回退 |
| W3 | 11/18–11/24 | A 启动 | 云函数写侧双落、webhook 转发、**停云端 scheduler 发送**、自托管 scheduler 接入、差异监控（读源标 `pending`） | 写双落 100% 覆盖、无重复推送；**Gate-3：11/24 前登记读侧例外，逾期锁定默认**；回滚＝暂停双写、回 A0 |
| W4 | 11/25–12/01 | A 稳态 | 读侧按域路由（`readRoute` 单点 + fail-closed）、软删/导出/审计上线、五处确认删除、守卫 G4–G8/G11 | 差异 0 连续 N ≥ 12 轮；读例外未在 12/08 前收回则告警 |
| W5 | 12/02–12/08 | A 验证 | 端到端回归 + G10 三守卫回归 + 故障演练（Mongo 不可达不静默降级、镜像失败重试）、**读例外的最后回收日** | 全绿；失败则回 W4 |
| W6 | 12/09–12/15 | B 逐域停写 | 按域停 CloudBase 写：先新数据域（`c2c_history`、`scheduled_tasks`），后核心域 | 每域单独走判据，未过则该域回退双写；**读镜像例外不得带入境** |
| W7 | 12/16–12/22 | B 收尾 | 全域停写、CloudBase 转只读归档、小程序读源验证 | 全域差异 0、归档可回读 |
| W8 | 12/23–12/31 | C 独立 | 删双写通道、保留回滚点、正式停写记录入 `cutover_registry` + 审计 | **12/31 硬截止** |

**W8 当日动作清单（顺序执行，分人复核）**：① 12/30 完成年度审计封链；② 12/31 核对全域判据；③ 达标 → 停 CloudBase 写、删除双写通道、归档可回读；④ 未达标 → 走 12.0 兜底（冻结写入 + 差异清单 + 显式审批延期）；⑤ 写 `cutover_registry` 与审计链；⑥ 跑 G9/G10 全量守卫。

---

### 12.9 阻断项放行门详细设计（W1 → W2 → W4 顺序优化，2026-11-04 第六轮）

#### 12.9.1 ① W1 / Gate-1：Lighthouse 资源就绪与容灾

**选型默认值（主人不另行指定即按此执行）**

| 组件 | 默认选型 | 用途 | 不承诺 / 边界 |
|---|---|---|---|
| MongoDB | 6+，与云函数同地域，`MONGO_URI` 显式配置；**生产连不上即启动失败** | 主库 `botbuddy` + 养花库 `garden`（同实例、不同库、不同账号） | 单机**做不到 RPO = 0**；要 RPO≈0 须副本集（≥3 节点 / 跨可用区），成本与运维另计 |
| 备份 | 每日 02:00 `mongodump --oplog` 一致性全量 + oplog 增量；备份落 COS，保留 **30 天**；**每季度一次真恢复演练** | A0 批次快照、W8 停写回滚点 | 备份没演练＝不算可用；A0 前必须有一次成功恢复记录 |
| RPO / RTO | **≤ 5 min / ≤ 30 min**（推荐值，待确认） | 灾难恢复目标 | 单机 + 仅每日全量只能给 RPO≈24h；达标需 oplog 增量 + 可快速拉起的一键部署脚本 |
| Redis | 单实例，AOF everysec 可选；仅验证码 / 限流 / 短 TTL 态 | `verification_codes` 10 分钟 TTL | **可丢**：验证码可重发；绝不存会话、审计、PII；不进导出范围 |
| 对象存储 | **腾讯云 COS**（同地域，走内网 / 私有网络） | ① 富媒体二进制；② 导出副本（7 天 TTL + 一次性令牌）；③ 审计 3 年封链后的冷归档 | 库里**只存引用**（key / fileId），不存 base64；`cloud://` → HTTPS 双兜底沿用 |
| 网络 | CloudBase 云函数 → Lighthouse MongoDB 的连通、IP 白名单、TLS、连接池与超时 | A 阶段读权威源 / 写双落的前提 | 跨地域公网须评估延迟与费用；不通则 Gate-1 不通过 |

> 与第 148 行的差异：早期骨架写「自建对象存储（MinIO / Lighthouse 磁盘 + Nginx）」，本轮按「同地域托管、免自运维、媒体 / 导出 / 审计冷归档统一」改为 **COS 优先**，MinIO 降级为「必须完全自托管」时的备选，该行已同步。

**Gate-1 放行清单（8 项，全过才进 W2）**
1. `MONGO_URI` 连通；`botbuddy` / `garden` 两库两账号建好；12.1 索引逐集合 `getIndexes()` 核对齐全。
2. 生产 `isMemory()` 关闭：拔掉 `MONGO_URI` 启动必须失败并告警，**不得静默回退内存集合**。
3. Redis `PING` 与 `SET EX 600` 验证码 TTL 实测；确认「重启丢验证码」行为可接受。
4. COS 上传 / 签名下载 / 删除 / 7 天生命周期规则实测；导出副本与审计归档按桶或前缀隔离。
5. 备份任务实跑一次 + **恢复演练一次**（恢复到临时库并跑条数校验），记录时间与结果。
6. 云函数 → Lighthouse 连通 + 白名单 + TLS 握手实测，记录 P95 延迟。
7. `cutover_registry` 初始化：每域 `authority='mongodb'`、`readSource='mongodb'`、`writeMode='off'`（A0 期间不得开双写）。
8. 部署配置清单归档：版本、端口、凭据**只记位置不记明文**（诊断日志铁律：只回长度 + 前 6 位）。

**需主人确认的输入（4 项，其中只有 ①② 真正卡开工）**：① MongoDB / Redis 是否已安装、版本、单机还是副本集；② Lighthouse 地域及云函数到它的网络路径（同地域内网 / 跨地域公网）——**①② 不答则 W1 无法开工**；③ 是否接受 RPO ≤5min / RTO ≤30min、④ 是否接受 COS（否则需明确 MinIO 自运维责任人）——**③④ 不答即按推荐执行**。

#### 12.9.2 ② W2 / Gate-2：A0 迁移窗口（依赖 Gate-1）

**为什么是阻断**：权威源已定为 MongoDB（11.5），而 A0 完成前 W3 的写侧改造尚未上线 ⇒ 小程序仍在写 CloudBase。若只做一次全量导入就开双写，**导入之后产生的增量写会永久丢失**。因此必须二选一：在线追增量，或在停服窗口内一次搬完。

**默认方案：在线迁移，A0 期间小程序不整体只读**

| 步 | 动作 | 一致性保障 |
|---|---|---|
| 1 前置（W1 内完成） | 云函数所有业务写补 `updatedAt`，并在**同一函数内**写 `migration_delta`（集合 + 文档 id + 操作类型 + 时间） | CloudBase 无可消费的 oplog，老数据也无 `updatedAt` ⇒ 无影子写就**无法可靠追增量** |
| 2 全量快照 | B0–B5 按 12.5 批次导入 MongoDB，记录 `snapshotAt` 与每批快照 | 幂等 upsert（`{ownerUserId,botAppId,id}` 唯一索引），可整体回退 |
| 3 增量追平 | 重放 `snapshotAt` 之后的 `migration_delta`，再用 `updatedAt` 差量扫描兜底；循环至差异 0 连续 N 轮 | 幂等重放不产生重复；追平期间小程序**照常读写** |
| 4 冻结切流 | **≤ 60 秒**冻结 CloudBase 业务写 → 排空在途 `migration_delta` → 原子打开写双落开关（W3 写路由已就绪） | 开关必须可一键回退；冻结期 QQ webhook 事件仍接收并**按事件 id 去重落队、先回 200**，避免平台重试风暴 / 丢事件 |

**回退方案（若不允许 W1 前置改造）**：改为**短停服窗口**，A0 期间小程序只读（或维护公告），窗口内完成导入 + 9 项校验；超时未完成即整体回退快照并恢复 CloudBase 写入。需主人给出可接受时长（推荐 ≤ 60 min），停服期 QQ 回调同样落队、恢复后重放。

**窗口与只读的默认回答**：停服时长 = **0（不停服）**；A0 期间小程序 = **不整体只读**，仅切流瞬间 ≤ 60s 冻结写。主人若另给数值，按给定值调整 W2 排期与公告文案。

**Gate-2 放行清单（8 项）**：① 影子写已上线且抽样可见（或停服窗口已审批）；② B0–B5 九项校验全过（含双键补全 100%、Date 类型一致、幂等重跑）；③ 差异 0 连续 N 轮；④ 回滚演练成功；⑤ 切流 / 回退开关实测；⑥ webhook 冻结期队列不丢事件；⑦ `cutover_registry` 记录 `authority='mongodb'` 生效时间；⑧ Gate-1 仍全为通过态。

**需主人确认的输入（3 项，其中只有 ② 真正卡开工）**：① 是否允许 W1 前置 `migration_delta` 影子写改造（不答按推荐「允许」）；② 若选「不允许影子写」，则**必须给出可接受停服时长**（推荐 ≤ 60 min）——这是唯一真正卡住 W2 的输入；③ A0 期间是否允许小程序整体只读（不答按默认「否」）。

#### 12.9.3 ③ W4 前 / Gate-3：云函数读侧策略（默认已定稿）

**默认（主人本轮已给）**：按域路由到**权威源 MongoDB**。落地要求：
- `cutover_registry` 每域增 `readSource`（默认 `'mongodb'`）与 `readSourceException{reason, approvedBy, expiresAt}`；读只允许经统一 `readRoute(domain)` 单点，禁止在 99 个 action / 云函数 handler 里散落写死 `cloudbase`（守卫 G11）。
- **权威源不可达 ⇒ fail-closed**：返回明确 503 / 「数据服务暂不可用」，**绝不静默回落 CloudBase 镜像**；否则「PC 权威」形同虚设，删除 / 导出 / 幂等判定会读到陈旧数据。
- 与 12.6 顺序一致：W3 之前小程序仍读 CloudBase 属**过渡态**，差异监控须标 `readSource='pending'`，不得把「读旧源」误判为「双写一致」。

**例外申请（短期读镜像）**：若 W4 前发现改造成本过高，**最晚 11/24（W3 结束、Gate-3）** 提出，逾期不再受理、永久锁定默认。例外须登记并同时接受 5 条限制：
1. 只限白名单数据域，逐域写清原因、期限与退出判据；
2. UI / 接口必须标注「非权威 / 最终一致」与镜像延迟；
3. 镜像上**禁止**删除、导出、`lastRunKey` 幂等判定、审计生成、软删状态判定；
4. 镜像延迟超阈值（建议 > 60s）自动回权威源并告警；
5. 最长到 **12/08（W5 结束）** 自动收回，**不得带入 W6 按域停写**（届时镜像停止写入，读镜像必然读到陈旧数据）。

**真阻塞输入**：无。默认方案已可执行；只有「申请例外」才需要主人动作，且须在 11/24 前。

#### 12.9.4 顺序依赖、逾期处理与守卫增补

**Gate-1（11/10 前）→ Gate-2（11/17 前）→ W3 写侧 / 停云端发送（11/24 前）→ Gate-3（11/24 读侧冻结）→ W4 读侧上线 → W8（12/31 停写）**。

| 逾期 / 未过 | 处理（不假装、不静默顺延） |
|---|---|
| Gate-1 未过 | W2 起整条排期顺延；**12/31 硬截止不因此自动顺延**，如需顺延走 12.0 显式审批延期 |
| Gate-2 未过 | 保持 CloudBase 单写、不导入、不进 A 阶段；影子写或停服窗口二选一必须先定 |
| Gate-3 未提例外 | 直接按默认「按域路由权威源」执行，W4 正常开工，之后不再受理例外 |
| 任一项顺延 / 审批 | 写 `cutover_registry` 与审计链，记录原因、审批人、新的时点 |

守卫同步：12.7 新增 **G11 读路由 / G12 fail-closed / G13 迁移增量**；11.6 新增第 9、10 条硬约束；12.6 新增「W1 影子写」行与读侧三条纪律；12.8 的 W1/W2/W3/W4/W6 行已按三个 Gate 更新退出判据。
