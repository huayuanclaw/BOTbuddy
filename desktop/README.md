# BOTbuddy 桌面版（Electron + React）

由微信小程序 `miniprogram/` 迁移而来的 Windows 独立桌面应用。

## 架构
- **Electron 主进程** `electron/main.js`：窗口、单实例、托盘、自动更新钩子。
- **渲染进程（React SPA）** `src/`：等价小程序页面，通过 `wx` 仿真层调用桌面能力。
- **`src/wx/`**：★ 迁移核心，`wx.*` 兼容层（`storage/ui/nav/cloud/media/theme`）+ `Page()` 运行时。
- **`src/lib/api.ts`**：等价 `utils/request.js`，统一 `fetch` 到自托管 `/api`。

## 运行（本机，已验证可跑）
```bash
cd desktop
npm install                  # .npmrc 已配 npmmirror + Electron 镜像
node scripts/make-icon.js    # 生成 assets/icon.ico（首次 / 换图标后）

# 终端 A：后端（内存库，重启即丢；生产改 MONGO_URI，见 ../server/README.md）
npm run server               # http://127.0.0.1:3000

# 终端 B：桌面窗口
npm run electron:dev         # vite build + 启动 Electron（内置清环境变量的启动器）
npm run electron:start       # 已有 dist 时只重启窗口
npm run dev                  # 或浏览器访问 http://localhost:5173（/api 由 Vite 代理到 3000）
npm run electron:build       # 产出 Windows nsis 安装包（release/）
```
默认种子账号：`admin` / `admin123`（仅内存演示库；`DEMO_ADMIN_PASSWORD` 可覆盖）。

登录页有三种入口，都走真实后端校验：
- **账号密码**：`auth/login`（bcrypt 比对）；
- **手机号+验证码**：`auth/send_code` → `auth/qq_verify_login`。未接短信通道时后端回 `devCode`，页面弹「演示验证码」并自动填入；
- **注册**：`auth/register`，注册成功直接签发 token 并回跳，无需再登一次。

新注册账号的机器人列表为空（不伪造 QQ AppID），需到「设置」填真实 AppID / Secret。

**三个必知坑（都已踩过并修好，别改回去）**
- 宿主/CI 若注入 `ELECTRON_RUN_AS_NODE=1`，Electron 会退化成纯 Node，主进程 `app` 为 undefined 后秒退。必须走 `npm run electron:dev`（`scripts/run-electron.js` 会 `delete env.ELECTRON_RUN_AS_NODE`），**不要裸跑 `npx electron .`**。
- Electron 打包后是 `file://` 协议，同源 `/api` 会变成 `file:///api`：后端地址由 `electron/preload.js` 注入 `window.botApi.baseUrl`（默认 `http://127.0.0.1:3000/api`，用 `BOTBUDDY_API_BASE` 覆盖），`api.ts` 的优先级为 preload > `VITE_API_BASE` > file 兜底 > 同源。
- 路由必须 `HashRouter`。改回 `BrowserRouter` 后 `file://` 下 pushState 会脱离 index.html，深链/刷新直接白屏。

## 后端
见 `../server/README.md`。浏览器 dev 走 Vite `/api` 代理（`BOTBUDDY_API_TARGET` 可改目标），Electron 走 preload 注入，两条路径都不写死域名。

## 自检
```bash
node scripts/verify-auth-flow.js     # 账号链路静态守卫（33 项，路径按 __dirname 解析，任意目录可跑）
node scripts/smoke-auth.js           # 账号链路真实 HTTP 冒烟（18 项，需后端已启动；API_BASE 可覆盖）
node scripts/verify-wx-shim.js       # wx.* 仿真覆盖
node scripts/verify-desktop-p2.js    # P2 守卫
node scripts/verify-desktop-p3.js    # P3 守卫
node scripts/verify-desktop-p4.js    # P4 守卫（94 项）
node scripts/smoke-p4.js             # P4 真实 HTTP 冒烟（42 项）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-p4-ui.js   # P4 页面 UI 冒烟（9 页 + 交互）
node scripts/diag-render.js          # 需在 Electron 内跑：渲染 + 注入 + 后端连通（零凭据探针）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/diag-render.js
```

## 移植 Playbook（200+ 页机械化）
1. 在 `src/pages/<page>/` 新建 `<Page>.page.tsx`，用 `Page({ data, onLoad, 事件方法, render(ctx) })` 包裹原 `.js` 控制器（逻辑几乎原样）。
2. `render(ctx)` 把原 WXML 翻译为 JSX（`wx:if`→`{cond && ...}`，`wx:for`→`.map`，`bindtap`→`onClick`，`{{x}}`→`{ctx.data.x}`）。
3. WXSS → CSS（放到同目录 `.css`，`rpx` 按比例折算为 `px`）。
4. 在 `main.tsx` 用 `registerRoute('/<route>', PageComp)` 注册（P0 之后已统一在此注册）。
5. 跑守卫：`node scripts/verify-wx-shim.js` + `node scripts/verify-desktop-p2.js` + `node scripts/verify-desktop-p3.js`。

## 移植进度
| 阶段 | 页面 | 状态 |
|---|---|---|
| P0 | 地基：Electron 壳 / `wx` 仿真层 / `Page()` 运行时 / 路由守卫 / login + dashboard 示范页 | ✅ |
| P1 | `group` 群管理 · `subscribe` 订阅中心 · `admin` 后台管理 | ✅ |
| P2 | `channel` 频道 · `media` 富媒体 · `c2c` 单聊 | ✅ |
| P3 | `control` 控制面板 · `commands` 命令库 · `settings` 设置 · `profile` 个人中心 · `plugins` 插片中心 | ✅ |
| P4 | `tasks` 定时任务 · `wordfilter` 违禁词（含统计） · `menu` 自定义菜单 + 指令面板 · `logs` 运行日志 · `envcheck` 环境自检 · `services` 服务开关 · `profile/edit|security|notifications` | ✅ |
| P5 | `subscribe` 子页（push/daily/keyword/wechat×6） · `admin` 子模块（calendar/tags/announcement/linkparser/checkin/material） · `ai` · `welcome` · `broadcast` · `antispam` · `pet` | ⏳ |
| P6 | garden / huahua / flowerAdmin 养花子包（114 页，整包平移 + 独立账号映射） | ⏳ |

**P4 说明**（新增 24 个 action，累计 125）：
- `tasks`：新建/编辑/启停/删除/立即执行、多群+私聊目标、周重复、重试次数、执行日志（分页 + 窗口过滤 + 容量统计 + 清空）。**`task/run` 真实发送**，无 QQ 凭据时返回 `ran:false` 并写日志，不假装成功；`task/update` 走字段白名单，编辑内容不会覆盖目标群。
- `wordfilter`：全局/本群作用域、五种匹配（精确/模糊/正则/拼音/组合词）、阶梯处罚（警告/撤回/禁言/踢出/拦截）、优先级、临时禁言、批量导入（≤500，批内与库内重复都计入 skipped）、命中统计（TOP 词/处罚分布/按天趋势/命中日志）。正则保存前试编译，避免「存进去永不命中」。
- `menu`：群菜单（一级 ≤10、二级 ≤5）+ 指令面板（四场景，≤20 项 / 名称 ≤32 / 说明 ≤90）。**`panel/set` 在同一 handler 内分派两种契约**（命令库的 `items` 8/24 严档 + 菜单页的 `panels` 平台档），避免同名双注册静默覆盖。
- `logs`：按级别过滤、错误窗口汇总；轮询只在页面打开时启动（小程序曾因常驻 10s 轮询烧额度）。
- `envcheck`：9 项真实体检，**scheduler / webhook 验签 / 内存库三项如实标红**，不写死 passed。
- `services`：9 个服务域开关，落 `bot_config(type='services')`。

守卫 `scripts/verify-desktop-p4.js`（94 项）+ 冒烟 `scripts/smoke-p4.js`（42 项）+ UI 冒烟 `scripts/smoke-p4-ui.js`（9 页 + 3 处交互）。

**P2 说明**：三个原页合计 3611 行 JS，按 P1 惯例移植「核心切片」——
- `channel`：频道/子频道列表、论坛帖子（增/删/查）、接口权限、今日日程、订阅推送（加入/移出本子频道）、发消息。公告/精华/禁言/身份组/成员/私信/音频等为后续子页。
- `media`：网上搜索（图/视频/音频）、URL 发送、本地上传、file_info 发送。真实分片读取需 Electron 主进程补 `getFileInfo`/文件流。
- `c2c`：文本 / Markdown / 图文卡片发送、最近联系人、收件箱、发送历史、撤回。

守卫 `scripts/verify-desktop-p2.js`（47 项）：锁「前端调用的 action ↔ 后端注册」双向对齐、`main.tsx` 路由、双键隔离、openid 不 urlencode、卡片单条发送、`task/update` 不带 `targetGroups` 等铁律。

**P3 说明**：五页合计约 4057 行原 JS，仍按「核心切片」移植——
- `control`：运行状态、主控指令（启停/重启/刷新/清缓存）、测试连接、日志与错误窗口、配置只读、日报生成。
- `commands`：命令目录+搜索、命令/模块开关、自定义命令增改删、执行、关键词自动回复、Markdown 模板与下发、指令面板规范预检。**不打包任何本地镜像**（`command/list` 云端返回 `modules` + `builtinModules`）。
- `settings`：我的机器人增切删校验、Webhook 地址、Token 状态（脱敏）、Intents、部署自检、管理员 fail-closed 入口。
- `profile`：档案展示/编辑（白名单字段）、通知与已读、修改密码、机器人绑定概览。
- `plugins`：插片开关（常开锁）、内置模块+第三方插件统一列表、开关/删除/导入导出。

守卫 `scripts/verify-desktop-p3.js`（83 项）：除双向 action 对齐外，还锁住本轮系统性整改的安全铁律——`authUser` 必须 async+await、缺 appId 不回退系统机器人、管理员 fail-closed、凭证只回长度+前缀、业务集合查询不得「只按 id / 全表」、反模式检测器自带违规样本自证（防恒 false 假绿）；另含 **TSX import 路径静态解析**（按 vite alias 真实解析到磁盘，在装不上 `tsc` 时抓编译级路径错误）。

详见 `../docs/desktop-migration-plan.md`。
