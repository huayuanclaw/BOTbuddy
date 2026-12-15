# BOTbuddy 小程序 & QQ 机器人 优化审计报告

> 审查日期：2026-09-28
> 范围：微信小程序（19 主包页 + 24 分包，共 58 注册页）+ QQ 机器人后端（qq-bot-webhook / qq-bot-api / qq-bot-scheduler）
> 方法：目录树核对 + 全量 `require`/路由/页面路径还原 + 群页功能卡数据文件（`data/group-menu-*.js`）可达性核验 + 云函数链路通读
> 原则：**仅审计、未改动任何文件**；所有"可优化"结论以「不破坏现有功能、不改业务逻辑、不降级」为前提。

---

## 〇、先说重要结论与已修正的误判

审查中发现探查阶段有**两处会把"可达页面"误判为孤儿页**的结论，已逐一用群页功能卡数据文件复核，**不能直接删**：

| 页面 | 探查初判 | 实际可达性（已核实） | 处置 |
|---|---|---|---|
| `pages/dashboard/index/index` | 孤儿页 | ✅ **可达**：`data/group-menu-tools.js:177` 的群页工具卡 `path` 指向它 | **保留**，不删 |
| `pages/fortune/index/index`（独立言灵/占卜分包） | 孤儿页 | ❌ 真孤儿：仅自身 `.js/.wxml/.wxss` 引用，无 slice、无功能卡入口 | 确属死页，建议确认后下线或补入口 |
| `pages/services/services` | 孤儿页 + 标志矛盾 | ⚠️ `app.js:13` `BASE_NAV_PAGES` 标 `hidden:true`（注释"页面未开发"），但 `utils/slices.js` 该切片 `nav:true` | **不是删页问题**，是"隐藏 vs nav"标志不一致，需对齐 |

> 以下报告中的"删除/合并"建议，凡涉及可达页面均已过滤；凡标"死页"的都经过独立可达性核验。

**已确认的真实硬伤（P0）**
1. `utils/slices.js:60-65` 的 6 条 `interact-*` 切片 `entry` 写成 `/pages/interact/<x>/index`，但实际页面是 `/pages/interact/<x>/index/index`（对照 `app.json:40-45` 与 `broadcast` 切片 `:58` 写法正确）。后果：`app.js` 的软门控 `getSliceByRoute(route)` 永远查不到 interact 切片 → **管理员在插片中心关掉的 interact 功能、或标 `hidden` 下线的功能，用户仍能通过群页功能卡直达**。属纯配置错位，零业务影响即可修复。

---

## 一、小程序页面审计（按模块）

### 1.0 全局 / 横切问题

| # | 问题点 | 证据 | 优化建议 | 优先级 |
|---|---|---|---|---|
| G1 | interact 6 切片 entry 缺 `/index`，软门控失效 | `slices.js:60-65` vs `app.json:40-45` | 6 行补 `/index`，与 `broadcast` 对齐 | **P0** |
| G2 | "是否需要机器人"判定双源漂移 | `app.js:109-115` 硬编码白名单 vs `slices.js` 各切片 `requiresBot`（`plugins:false` 却不在白名单→每次多调 `mybot/check`） | `_needsBotConfig` 改为读 `slices.requiresBot`，删硬编码数组 | P1 |
| G3 | 每页 `onLoad` 无缓存调 `mybot/check` | `app.js:178-202` 只写 `globalData` 不短路 | `globalData.hasBotConfig` 未失效时跳过请求，或 `_loadSlices` 时统一预检一次 | P1 |
| G4 | 单行 `<input>` 样式不统一，存在裸标签 | 共享类 `.form-input`（`app.wxss:225-241` 已含 `height:76rpx;line-height:76rpx`）已存在；但 `subscribe/add/index.wxml:24/33` 等为裸 `<input>` | 裸标签/零散类统一套 `.form-input`，确保单行输入必有显式高度+等高行高（防暗色主题下内容被压/截断） | P2 |
| G5 | 源码树残留噪音备份 | `pages/admin/admin.js.bak.huahui` | 移出 `miniprogram/`（归档或 `.gitignore`） | P2 |
| G6 | 列表/请求型页缺空态与 loading | 全局扫描约 19 个 `.js` 无 `loading` 字段；多个页未用 `empty-state` 组件 | 对列表/请求页补 `empty-state` 与 `loading` 遮罩，避免白屏观感 | P2 |

### 1.1 主包页

**dashboard（2 页）**
- `dashboard/dashboard` 概览+弹层；`dashboard/index/index` 群数据看板 v2（stats/realtime/compare/report）。
- 问题：`dashboard/index/index` 体量较大但入口藏在群页工具卡（可达，见 §〇），与 `dashboard` 概览功能有重叠。
- 建议（P1）：将两者职责理清——概览页保留"关键指标卡+快捷弹层"，看板 v2 保留"深度分析"，避免用户疑惑"为什么有两个数据页"；或在看板页增加返回/入口说明。

**control（1 页）**
- `control/control.js` 389 行 / 10 方法，启停+日报+配置内聚良好。
- 建议（P2）：`showAddBotDialog`/`onNewBot*` 与 `settings` 的绑定逻辑近似，可抽公共"加机器人"片段。

**group（2 页）**
- `group/group`(2148 行/33 方法) + `group/category/index/index` 中转分类页。
- 问题：群功能卡 → `navigateToCategory` → `category` → `navigateToFeature` → `pages/interact/...`，形成 **group → category → interact 三层栈**。
- 建议（P1）：若 `category` 仅做分类入口，可改为 `group` 页内 `scroll-view` 分区或扁平为二级，减少回退栈深度与用户迷路感。

**channel（1 页，2114 行/33 方法）**
- 多 tab 内聚（帖子/公告/论坛/消息），非冗余但单文件过重。
- 建议（P1）：将 `announce`/`forum`/`mdmsg` 三个 tab 视图抽为独立子组件或子分包页，降低维护与回归风险；交互不变。

**media（1 页，878 行/25 方法）**
- 富媒体发图/视频/语音/文件到群与单聊。
- 建议（P2）：与分包 `sendimage`（微信相册直发群）职责重叠，可在导航上把 `sendimage` 归入 `media` 的"发图"子区，避免两个并列入口（功能保留）。

**c2c（1 页，380 行/16 方法）**：体量适中，收发/收件箱/撤回内聚，**无重大问题**。

**services（1 页）**
- 见 §〇：顶部导航隐藏（`hidden:true`，未开发），但 `slices.js` 标 `nav:true`。
- 建议（P1）：**对齐两个标志**——若该页确可对外，从 `app.js` 取消隐藏并补入口；若仍是未开发桩页，把 `slices.js` 的 `nav` 改为 `false`，避免插片中心出现"点了进未开发页"的矛盾体验。

**community（1 页，726 行/34 方法）**：同城板+签到+提醒内聚，**无重大冗余**；建议补 `empty-state`（P2）。

### 1.2 admin（主包 1 页 + 分包 6 页）

- 主包 `admin/admin.js` **16855 行**、`data` 157 字段、`tabs=['overview','users','bots','commands','mdmsg','system','events']`。
- 分包 6 页 `calendar/tags/announcement/linkparser/checkin/admin` 是**独立功能**（日历/标签/公告/链接解析/签到），与 7 个 tab 不冗余，✅ 不是问题。
- 问题：**单页 16855 行 + 157 字段 = 严重单页过重**，所有管理操作塞在一个 `Page` 实例，回归风险高（虽已用 `wx:if` 分块 + 分离 `cmdError`/`groupsError` 等，质量尚可）。
- 建议（P1，不改业务）：把 `users`/`bots`/`commands`/`system(SMTP)`/`events`/`mdmsg` 各 tab 视图拆为**独立分包子页或组件**，`admin.js` 仅做权限校验+路由；或至少把命令库编辑、SMTP 表单抽成组件。功能/接口/文案全保留。

### 1.3 interact（分包 6 页）

- `tip`/`fortune`(每日运势)/`anonymous`/`truth-dare`/`topic`/`help`，功能彼此不同，**非重复页**。
- 受 **G1** 牵连：6 个切片 entry 错配 → 插片中心开关/下线对 interact 全失效。
- 建议（P0）：先修 G1；功能无需改。各页已做防御（如 fortune 判 `res.ok`、只读/抽签分离、动画），质量高。

### 1.4 subscribe（分包 3 页）

- `index → add → daily`，三层属合理深度；`add` 交互做得细（提交前逐项待办提示），但 `<input>` 为裸标签（见 G4）。
- 建议（P2）：统一输入框样式；其余保持。

### 1.5 profile（4 页）/ settings / plugins

- `profile`(概览)+`edit`/`security`/`lists`/`notifications` 拆分合理，非冗余；建议补 `loading`/`empty-state`（P2）。
- `settings`(659 行/21 方法)：绑定+Intent+SMTP 聚合，用弹层/分区组织可接受；其 `go*` 中枢跳转与顶部导航存在双入口，UI 上可归并（P2）。
- `plugins`(768 行/23 方法)：插片开关唯一管理面，受 G1/G2 牵连（interact 开关失效、每次多调 `mybot/check`）；修 G1/G2 后即时生效。

### 1.6 单页分包（归并建议，P2，功能全保留）

`sendimage`(↔media 重叠)、`silence`/`shake`/`draw`/`lottery`/`music`/`welcome`/`voice`/`broadcast` 等微功能分包 → 可归并为"群工具/娱乐"聚合页（tab 或卡片），减少顶部/群页入口爆炸。**务必保留各自全部功能与接口**。

### 1.7 共享层引用合规性（✅ 已验证）

所有分包 JS 的 `require` 仅指向主包 `utils/`、`plugins/`、`data/` 及**自身分包内** `utils/`；`usingComponents` 引用的 4 个共享组件（`empty-state`/`fortune-wheel`/`loading`/`pet-animation`）均在主包。**未发现主包→分包、分包互引、跨包页面引用违规**——分包改造质量过关。

---

## 二、QQ 机器人回复策略审计

核心链路：`handleMessage`(webhook/index.js:4961) → `runCommand`(:1238) → `dispatchModuleCommand`(:4712) → `matchKeyword`(:350) → `aiReply`(:401) → 兜底(:5125)。

### 2.1 解析与分发：零容错
- 现状：`runCommand` 精确小写匹配；`matchKeyword` 仅 `indexOf`/正则；`dispatchModuleCommand` 用 `===`/`startsWith`。**无任何模糊匹配/错别字容忍**。
- 问题：用户打错字 → 直接掉 AI 兜底（若开启）或被当闲聊，准确性与成本双损。
- 建议（P0）：在 `runCommand` 返 null、进 AI 前加一层「近似命令推荐」——用编辑距离（阈值 1-2）对 `_KNOWN_CMD_SLOTS` 算最近命令，命中回「你是不是想说：/天气 上海？（回复 1 执行）」。

### 2.2 兜底文案：泄露内部术语 + 无引导
- 现状：`handleMessage:5125` 兜底 `收到～（当前为云端 Webhook 模式，暂未配置该问题的自动回复）`；且 `:424` 注释承诺的「AI 已关闭」友好文案**实际缺失**。
- 问题：① 向用户暴露"云端 Webhook 模式"部署细节；② 无引导、无下一步；③ 注释与实现背离。
- 建议（P0）：替换为「🤖 这个我还没学会～\n试试「菜单」看看我能做什么，或换个说法再问我」；补上 AI 关闭时的友好文案；兜底统一带主菜单键盘（复用 `_buildMainMenuKeyboard()`），避免纯文本死胡同。

### 2.3 错误态文案：同质化
- 强项：权限/绑定/接口失败现有文案整体清晰且带 `💡 下一步`。
- 问题：大量复用同一句「请稍后重试」（:1263/1350/1445/1534…），缺针对性；「无法识别你的 QQ 身份」(:1092/1252) 对普通用户不友好。
- 建议（P1）：把「请稍后重试」细化为「原因 + 现在能做的 1 件事」；区分"客户端可自愈"（重试命令）与"服务端问题"（已知、无需操作）两类话术。

### 2.4 语气一致性 / 拟人化
- 强项：整体温暖、emoji 丰富、风格统一（"🌈 早安鸭～"、`api/index.js:17240`）。
- 问题：`:5125` 兜底是明显破音点；通用问答（天气/新闻/订阅）偏工具化、缺人格感。
- 建议（P1）：设定轻量「人格 baseline」（如花小助口吻），在兜底/错误/AI 关闭等边界统一复用；天气/新闻结果加一句人格化收尾（"今天也照顾好自己哦🌿"）。

### 2.5 歧义 / 误触发 / 参数被吞
- 误触发：`dispatchModuleCommand` 用 `t.startsWith('天气'|'定位'|'导航'|'快递')`（:4817-4820）→ 「天气真好啊」会被当天气指令，`city="真好啊"` 报错。
- 参数被吞：`runCommand` 命中 `_KNOWN_CMD_SLOTS` 后 `arg` 直接丢弃（:1357-1359 只返模板，不把"上海"传给天气逻辑）；若管理员建了名为「天气」的 `md_templates`，用户发「天气 上海」会返回不含上海的通用模板。
- 归一化缺失：`cleanContent` 未做全角→半角、NFKC 归一，「天气　上海」（全角空格）可能失配。
- 建议（P1）：① `startsWith` 改为「关键词+边界」匹配（后面紧跟空格+实参才是指令，纯闲聊交 AI/兜底）；② "模板+参数"命令优先把 arg 注入实际处理函数，仅无参时回退静态模板；③ `cleanContent` 加全角→半角、`\s+` 折叠归一。

### 2.6 群聊 vs 私聊差异
- 现状：AI 冷却只在群/频道生效（:5111），**私聊 C2C 无冷却，每条私聊都触发 AI**（:5113）；同一套文案不区分场景。
- 问题：逻辑倒置——私聊高频会放大 Token 消耗与"过度热情"观感；未利用场景差异。
- 建议（P1）：给 C2C 也加轻量冷却/频率限制（同用户 10s 内最多 1 次）；高频命令按场景裁剪（群内紧凑版、私聊陪伴版）。

---

## 三、推送内容质量审计

### 3.1 早报 `_dailyBuild`（精彩度）
- 强项：模块极丰富（20+）、7 套模板头尾、文案有温度、多时段预设。
- 问题：
  1. **"早安问候"段是死代码**：`_dailyBuild:17273` 依赖 `data.greeting`，但 morning 预设（:17324 `['date','weather','quote','news','lucky','countdown']`）**不含 'greeting'** → 早报永远不开口说早安，与 `cute` 模板暖意割裂。
  2. **无互动钩子**：整份早报单向广播，看完即走。
  3. **文本墙**：多模块平铺无重点分级；倒计时/活跃榜是裸数字，缺 emoji 进度条等"一眼可读"呈现。
- 建议（P1/P2）：① 把 `'greeting'` 加入 morning 预设或强制注入；② 加 1 条互动钩子（"今天想先聊哪块？回复『天气/新闻/运势』我接着说"）；③ 用 `距离周末 ▓▓▓░░ 3 天`、`活跃 🔥🔥🔥░░ 12人` 等进度条；④ 对 `cute`/`literary` 做"开门金句+1 个今日高光"精简版。

### 3.2 订阅动态推送 `_subCard`（吸引力）
- 强项：每源每轮仅最新 1 条、首订建基线不刷屏、三级降级稳健（已验证频率策略成熟）。
- 问题：文案工具化（"X 更新了 + 标题 + 时间"），无钩子、无类型化语气、无新鲜度信号。
- 建议（P2）：① 按 `item.kind`/来源做文案变体——B站「📺 {name} 又更新啦！摸鱼时间到～」、微博「🧣 {name} 发了新微博」、直播「🔴 {name} 开播了」；② 加钩子+紧迫感「快戳下方看一眼 👇」「{time} 前更新·再不看要沉啦」；③ `ts` 距现在 <30min 标「🔥 刚刚更新」。

### 3.3 推送状态提示 `pushStatusText`（✅ 已较好）
- `_subPushStatusText`(api/index.js:12198) 清晰区分抓取失败/已推送/已建基线/已检查无可推，只读不写（不伪造"已推送"）。
- 可优化（P2）：`err.slice(0,30)` 可能露出技术串（如 `ECONNRESET`），映射为「源站点暂时连不上，下轮自动重试」等用户友好表述。

### 3.4 频率与隔离（✅ 强项）
- 订阅 5 分钟级调度、单群失败隔离、点歌 `SONG_MAX_ATTEMPTS=3` 后转 failed——设计成熟。
- 可优化（P2）：同一 UP 主短时多更只推 1 条会丢内容，可加「距上次推送 < 阈值且有多条 → 合并『X 更新了 N 条』列表」聚合，保完整又不刷屏。

---

## 四、命令库三层镜像不对称（附加发现）

- 三层：`command_defs.js`（代码侧富默认文案）/ DB 三层（custom→override→md_templates）/ 前端命令库。
- 问题：webhook 的 `_lookupTemplate`(:499-581) 内置 `_builtInDefaults` **只覆盖 帮助/菜单/在线 三个 slot**（:583-611），**完全不读取 `command_defs.js`**。后果：管理员没在 DB 建对应模板时，用户发「分享链接/我的花园/天气」会穿透到兜底，**拿到通用文案而非文档承诺的富默认**。命令库"默认文案"名存实亡。
- 建议（P1）：让 webhook `_builtInDefaults` 复用 `command_defs.js` 的 `r` 字段（或 `command_catalog.getDefaultTemplate`，api/command_catalog.js:216）作为第四级兜底，使三层镜像真正闭环；占位符缺失时显示「未设置」而非裸占位。

---

## 五、优先级改动清单（汇总）

### P0 — 准确/友好硬伤（建议立即修，均零业务风险）
1. **修 `slices.js:60-65`** 6 条 interact `entry` 补 `/index`（对齐 broadcast）→ 恢复 interact 开关/下线软门控。
2. **兜底文案改造** `handleMessage:5125`：去内部术语、加「菜单」引导、补 AI 关闭友好提示、带主菜单键盘。
3. **加近似命令推荐**：`runCommand`→AI 之间插入编辑距离推荐，容忍错别字。

### P1 — 体验提升
4. 天气等"模板+参数"命令**参数注入**而非吞参（:1357-1359）；`dispatchModuleCommand` 改「关键词+边界」防误触发（:4817-4820）。
5. 早报补 `'greeting'` 段 + 互动钩子 + emoji 进度条（:17273/:17324）。
6. 命令库三层镜像闭环：`_builtInDefaults` 复用 `command_defs.js`（:583-611）。
7. 错误文案细化（区分原因+可操作一步）；群/私聊场景化话术；私聊加 AI 冷却（:5111）。
8. 路由守卫"需机器人"改读 `slices.requiresBot` 消除双源（G2）；`mybot/check` 加缓存短路（G3）。
9. 拆分 `admin/admin.js`(16855 行) tab 视图（1.2）；`channel.js`(2114 行) 抽 announce/forum/mdmsg 组件（1.1）。
10. `services` 标志对齐（G2 段）；`group` 导航减层（1.1）。

### P2 — 锦上添花
11. 全局 `<input>` 统一套 `.form-input`（G4）；补 `empty-state`/`loading`（G6）。
12. 清理 `admin.js.bak.huahui`（G5）；微功能分包归并（1.6）；`settings` 双入口归并（1.5）。
13. 订阅推送类型化文案+新鲜度钩子（3.2）；失败原因友好映射（3.3）；同 UP 主多更聚合（3.4）。
14. **确认 `pages/fortune/index/index` 独立分包是否弃用**：确属无入口死页，建议确认后下线或补群页功能卡入口。

---

## 六、验证步骤（如需落地改造）

1. **分包/路由回归**：重跑 `scripts/_verify_subpackages.py` 与 `_verify_route_equivalence.py`，确认 60 页路径不变、主包 < 2MB、无跨包违规（改造前基线已通过）。
2. **G1 修复验证**：改 `slices.js` 后，在插片中心关闭任一 interact 功能 → 群页功能卡再点应被"功能已下线/未开启"拦截；开启则正常进入。
3. **回复/推送文案**：
   - 错别字：发「天汽 上海」应得「你是不是想说：/天气 上海？」。
   - 兜底：发无意义串应得带「菜单」引导的友好文案，不再出现"云端 Webhook 模式"。
   - 早报：确认 morning 预设含 `greeting` 后，早报首段出现"早安"问候。
4. **全量跳转冒烟**：开发者工具编译 → 逐一点击顶部导航 + 群页功能卡，确认无白屏/路径失效（首次进分包有下载日志属正常）。

> 下一步：以上均为"方案 + 问题点"。若确认执行，建议从 P0 三项（纯文案/配置改动、零业务风险）先落地，再按 P1 逐项推进；任何结构性拆分（admin/channel）单独评审。

---

## 七、P2 执行结果（2026-09-28）

> 约束：不破坏现有功能、不改业务逻辑、不降级。以下均为实测核验后的结论。

### 11) G4 全局 `<input>` 统一套 `.form-input` —— ✅ 无需改动（已满足）
- 审计点名的"裸 `<input>`"（`subscribe/add`、`admin/*`、`antispam` 等）实际**已由共享样式族覆盖**：`styles/group-features.wxss` 用**后代选择器** `.form-group input` / `.row-inputs>input` / `.search-row input` / `.domain-input input` / `.test-input input` 统一给了深色主题样式 + `height:76rpx` + 等高行高（防截断）。
- 后代选择器特异度 (0,1,1) **高于**裸 `.form-input` 类 (0,1,0) ⇒ 再加类名是**纯 no-op**；且项目自身约定（group-features header）明确"不要在子页 wxss 重定义通用类"，该集中式写法即正解。
- **结论：加 `class="form-input"` 只会产生无收益改动（churn），不做。**

### 12-A) G5 清理源码树噪音备份 —— ✅ 已执行
- `miniprogram/pages/admin/admin.js.bak.huahui`（271 KB，9/8）曾是构建树噪音；grep 确认全仓仅 docs 提及、**无任何代码引用**。
- 已移至 `_removed_backups/admin.js.bak.huahui`（保留可追溯，移出构建树）。全树 `*.bak*/*.huahui/*.old/*.tmp/~` 复扫为空。

### 12-B) 1.6 微功能分包归并 / 12-C) 1.5 settings 双入口归并 —— ⏸ 结构性，留单独评审
- **1.6**：`sendimage/silence/shake/draw/lottery/music/welcome/voice/broadcast` 等微功能分包归并为"群工具/娱乐"聚合页 —— 涉及**页面搬迁 + 全部入口重排**，属导航结构变更，风险面大，不在"不改业务逻辑"范围内盲动。
- **1.5**：`settings`(659 行) 的 `go*` 中枢跳转与顶部导航 UI 归并 —— 属**交互结构变更**，需连同 visual 评审。
- 两者均建议：**先定方案 + 在开发者工具实测导航不回归**，再落地。本轮不改。

### 13) 订阅推送 3.2 / 3.3 / 3.4 —— ✅ 已实现、已部署、已字节级核验
改动集中在 `cloudfunctions/qq-bot-api/index.js`（三云函数中唯一承载抓取投递者）：
- **3.3 失败原因友好映射**：新增 `_subFriendlyErr()`，把技术串（432 登录态 / timeout / -799 风控 / send 失败 …）映射为人话；`_subPushStatusText()` 现已**同时回显抓取失败与发送失败**（`lastFeedError` ∪ `lastPushError`，此前发送失败被隐藏），前端 `pushStatusText` 直接可用。
- **3.2 类型化文案 + 新鲜度钩子**：`_subCard()` 现按 `item.kind` 出人话动词（`_subKindVerb`：视频→"更新了新视频"、动态→"发布了新动态"、专栏→…）；30 分钟内的投稿追加「🔥刚刚更新」。
- **3.4 同 UP 主多更聚合**：新增 `_subNewItems()`（自基线以来的新条目，`items[0..idx-1]`；基线已翻页则全当新）与 `_subCardMulti()`（"X 一口气更新了 N 条" + 罗列标题，最多 `SUB_AGG_MAX=8`）。推送循环改为：单条→类型化卡片、多条→聚合卡片；封面每源只解析一次；基线仍推进到最新一条；**发送失败仍绝不写 `lastPushedItemId`**（下轮重试不丢）。
- **核验**：`node --check` 通过；行尾纯 CRLF（18682/18682）；`tcb fn deploy` 成功；**线上下载包 SHA256 = 本地 `95d8727b…`（逐字节一致）**；对**真实源码抽函数单测 17/17 通过**（`_subNewItems` 边界、`_subFriendlyErr` 映射、单条/聚合卡片结构、键盘与降级）。

### 14) `pages/fortune/index/index` 独立分包 —— ✅ 已确认"无入口死页"
- 全仓检索：`pages/fortune/index/index` **仅其自身文件出现**，无任何 `navigateTo/switchTab/data.*path` 指向它（`data/group-menu-interact.js` 与 `utils/slices.js` 指向的是**另一个**页 `pages/interact/fortune/index/index`）。
- 结论：确属**无入口死页**。处置（**二选一，属产品决策，未擅自执行**）：
  - **(A) 下线**：从 `app.json` 移除分包 `pages/fortune` 声明并删文件 —— 省一个分包体积；需确认无外部二维码/旧分享路径依赖。
  - **(B) 补入口**：言灵占卜在 QQ 群内是真实功能（`admin` 命令库有"言灵占卜"），可在群页功能卡补入口，把小程序端 UI 用起来。

### 附) 前端 G6（empty-state / loading）实测结论 —— ✅ 仅 1 处真实缺口，已补
- 初筛"约 19 页无 loading / 多页无 empty-state"系**大小写不敏感漏判**：多数页用的是 `api.callWithLoading()`（原生 loading 提示），另有大量列表页已有 `empty-hint` / `class="empty"` / 组件式空态。
- 逐一复核后**真实缺口仅 1 处**：`pages/shake/index/index.wxml` 的空态门控 `{{!loading}}` 所依赖的 `loading` 标志在 `.js` 中从未定义（恒 `undefined`，导致该门控失效）。已补：`shake.js` 增 `loading` 数据位并在 `loadGroups()` 前后 setData；`index.json` 注册 `loading` 组件；`wxml` 增 `<loading visible="{{loading}}" />` 遮罩。语法 / JSON / 行尾（纯 CRLF）均校验通过。
- `games/undercover`（纯本地状态机）、`group/category`（本地静态数据）**无网络请求**，loading/empty 不适用。其余页均已具备空态或加载反馈。

---

## 八、P1-8 / P1-9 / P1-10 独立评审与落地（2026-09-28）

> 约束不变：**改动隔离、不影响现有功能、可回滚**。三项均先做「风险与影响面」评审，再只取**最小侵入切片**落地，
> 并为每项新增可复跑的守卫脚本（`scripts/verify-bot-gate.js`、`scripts/verify-page-split.js`）。

### P1-8 路由守卫优化（G2 双源消除 + G3 请求缓存）—— ✅ 已落地

**评审（风险与影响面）**
- 问题：`app.js` 的硬编码白名单 `_NO_BOT_CHECK_ROUTES`（login/settings/profile/envcheck/community）与 `utils/slices.js` 各切片的 `requiresBot` 是**两套真理**。实测两套口径**并不等价**：`plugins` 在 slices 里是 `false` 却不在白名单（→ 每次进页白调一次 `mybot/check`）；`settings` 在 slices 里被写成 `true`，与白名单直接矛盾。
- 影响面收敛得很清楚：门控只做两件事——「是否在 `onLoad` 发一次 `mybot/check`」+「置 `this.data.needsBotConfig`」。全仓 `needsBotConfig` 的真实消费者**只有 2 处**：`dashboard.wxml`（引 `templates/bot-guide` 引导遮罩）与 `ai.js`（**自带一套** mybot/check 逻辑，不受 app.js 缓存影响）；`hasBotConfig` 只在 `app.js / login.js / profile.js` 三处写。
- 风险：① 若直接「改读 slices」而不修数据，`settings` 会**新增**一次门控 → 可见变化；② 引入缓存会带来「最长 TTL 的结论滞后」。

**落地（最小侵入）**
1. `_needsBotConfig(route)` 改为**单源**读 `slices.getSliceByRoute(route).requiresBot`；对不上插片的路由（分包二级页、`group/category` 等）默认 `true`，与旧「其余全部需要」一致；删除硬编码数组。
2. `slices.js` 的 `settings.requiresBot` 由 `true` 改 **`false`** —— 设置页是「绑机器人」的地方，未绑定必须可达，这正是旧白名单的实际口径 ⇒ 两套判定**逐路由等价**。
3. G3 缓存：`BOT_CHECK_TTL_MS = 30000` + `globalData._botCheckedAt`；命中窗口内直接用上次结论填 `needsBotConfig / activeBotInfo`，**不发请求**；**只有拿到结论才写时间戳**（失败不写 ⇒ 下次进页自动重试）。
4. 失效钩子 `App.invalidateBotCheck()`：设置页增/删机器人（`settings.js#_invalidateBotGate`）与登录/登出（`login.js`、`profile.js`）清 `_botCheckedAt`。

**结果**：58 个注册页的决策表**差异仅 1 处** —— `plugins` 由「需要」变「跳过」（省掉每次进页的无谓请求），其余 57 页**完全等价**；典型「进功能页 → 返回 → 再进」由 2 次 `mybot/check` 降为 1 次。

**验证**：`node scripts/verify-bot-gate.js` ✅ 全部通过（①决策表逐页比对且差异集恰为 `pages/plugins/plugins` ②settings 两套判定均为「跳过」③28 个非插片路由默认口径正确 ④缓存四处接线 + catch 分支不写缓存 ⑤settings/login/profile 五处失效钩子接线）。

### P1-9 拆分 admin / channel 模块 —— ✅ 已落地（只取「静态数据外置」这一最小侵入切片）

**评审（风险与影响面）**
- `pages/admin/admin.js` 原 16855 行，其中**第 25–13843 行（13819 行，占 82%）整个是 `data` 对象字面量**；逐行核查为**纯字面量**：无模板字符串、无箭头函数、无 `function`、无 `this.`、无 `wx.` / `api.` 调用、无 `new` / `Date` / `Math`。
- `pages/channel/channel.js` 原 2114 行，其 `data` 块 159 行（第 67–225 行）同为纯字面量（内含单引号包裹的 JSON 字面量与行注释，扫描闭合边界时须同时识别单引号 / 双引号 / 反引号三种字符串）。
- 因此「静态数据外置」是**可证明零行为变更**的：页面 `data` 本就由该字面量在模块加载期求值一次、被所有实例共享；外置为 `module.exports` 后 `require` 得到**同一对象**，语义逐字节一致。
- 反面（本次**刻意不做**，已如实说明）：把 `users/bots/commands/system/events/mdmsg` 各 tab 拆成组件或子包页 —— 属**页面组成与交互结构变更**，且会让 `verify-admin-tiles.js` 的「bindtap 必须命中 admin.js」文本级断言失效、需重新逐 handler 验证，不满足「最小侵入」。

**落地**
- 新增 `pages/admin/admin-data.js`（13829 行 / CRLF）与 `pages/channel/channel-data.js`（168 行 / CRLF），文件头均写明「本文件是**数据**不是**逻辑**」。
- `admin.js` → `data: require('./admin-data.js')`；`channel.js` → `data: require('./channel-data.js')`。
- 行数：`admin.js` **16855 → 3038**（−82%）；`channel.js` **2114 → 1957**。

**结果与证据**：外置前后对象**深度相等** —— admin **157 键**、`JSON.stringify` **189350 字符逐字节相同**；channel **87 键**、JSON **2985 字符逐字节相同**。`node --check` 通过；两文件**纯 CRLF**（3038/13829、1957/168，无 LF-only 混入）。

**验证**：`node scripts/verify-page-split.js` ✅（①数据模块**仍为纯字面量**——保住当初能做零变更外置的前提 ②运行期断言 `Page.data === require(数据模块)` 且无内联 data 残留 ③键数 / JSON 长度基线）；`scripts/verify-admin-tiles.js` 仍「**全部命中 admin.js**」；`require-path-check` 87 个 js / 124 条 require 无越界无缺失。

### P1-10 削减 group 冗余层级 —— ✅ 已落地

**评审（风险与影响面）**
- 链路：`group`（群工具中心 tab 的 4 张分类卡）→ `navigateToCategory` → `/pages/group/category/index/index`（分页磁贴板 + 详情弹层）→ `_openFeature` → 功能页 = **回退栈 3 层**（从功能页返回要连按两次）。
- `category` 是**中转入口页**而非内容页，进入功能页后已无使用价值。影响面：`category` 仅被 `group.wxml:993` 一处进入；其 `_openFeature` 仅被本页磁贴（`navigateToFeature`）与弹层（`enterDetail`）调用。
- 另查出两处**真冗余**：① `group.js` 的 `navigateToFeature` **全仓无任何 wxml / 脚本引用**（死代码，是「磁贴直跳」旧方案的残留）；② `data.toolCategories[].count` 与 wxml 的「N 项功能」**都是写死的**，与 `data/group-menu-*.js` 双源漂移（interact 写 11 实为 13；总数写 31 实为 28）。

**落地**
1. 删除 `group.js` 死方法 `navigateToFeature`（留一行说明注释）。
2. `category._openFeature` 改用 `wx.redirectTo`（`fail` 回退 `navigateTo`）⇒ 从功能页返回**直接回群页**，回退栈 **3 层 → 2 层**。`app.json` 无原生 `tabBar`，`redirectTo` 对所有目标可用；兜底保证行为不降级。
3. 分类磁贴数与总数改为从 `data/group-menu-interact.js` / `group-menu-tools.js` **派生**（`_TOOL_COUNTS` / `_TOOL_TOTAL`）；`group.wxml` 的「4 个分类 · 31 项功能」改为 `{{toolCategories.length}} / {{toolTotal}}` ⇒ 显示纠正为 **4 个分类 · 28 项功能**，interact 卡计数 **11 → 13**。

**验证**：`node scripts/verify-page-split.js` ④–⑦ 全绿（运行期断言 `Page.navigateToFeature === undefined`；全仓 wxml 无 group 页绑定；四类计数与独立算出的数据源值逐一一致；`toolTotal === 28`；`group.js` 无写死数字；`category` 页同时含 `redirectTo` 与 `navigateTo` 兜底）。

### 回滚指引（三项均小面积、可单点回退）
- **P1-8**：还原 `app.js` 的 `_needsBotConfig` 与门控块、`slices.js` 的 `settings.requiresBot` 即可（或 `git revert`）。
- **P1-9**：把 `data: require('./xxx-data.js')` 换回内联字面量块（数据文件保留），两者**字节等价**。
- **P1-10**：`category/index/index.js` 把 `wx.redirectTo` 改回 `wx.navigateTo` 即恢复原链路；计数可改回字面量。

### 本轮全量守卫结果（均 EXIT 0）
`require-path-check`（87 js / 124 require，无越界）· `eol-check`（伪 diff 0）· `wxml-check`（标签配平 / NUL / 未定义类 / 行尾噪音全绿）· `wxss-check`（66 文件 0 异常）· `verify-admin-tiles`（全部命中）· `verify-input-box`（221/221）· `audit-scroll-padding`（0 处）· **新增** `verify-bot-gate`（20/20）· **新增** `verify-page-split`（23/23）。

---

## 九、`slices.js`「分包 + 上线发布」诉求纠正与真实阻塞项修复（2026-09-28）

> 诉求原文：「对前端项目中的 `slices.js` 进行分包处理并配置上线发布，包括拆分模块、设置分包构建与按需加载参数，以及配置部署流程，确保该文件可独立打包并正常上线运行。」

### 9.1 独立评审：诉求的**技术前提不成立**

| 待证事项 | 结论 | 依据 |
|---|---|---|
| 单文件能否「分包」 | **不能** | 微信**分包是页面级**概念：`app.json#subPackages` 元素只有 `root`/`name`/`pages`，**没有「把某个 JS 文件放进分包」的配置**。文件归属由「谁 `require` 它」决定 |
| `slices.js` 该在哪个包 | **必须主包** | 引用方仅 2 个且都在主包：`app.js`（`require('./utils/slices')`，冷启动 `onLaunch` 即调 `resolveEnabled()` 算导航与门控）、`pages/plugins/plugins.js` |
| 移入分包会怎样 | **崩** | 分包代码**只在进入该分包时才下载并加载** ⇒ `app.js` 冷启动取不到模块 |
| 复制一份进分包 | **双源隐患** | 本项目已因双源吃过 G2 门控不一致的亏（见第八节） |

**影响面**：若按字面执行（把 `slices.js` 挪进某分包），影响的是**全局启动链路**（导航栏渲染 + 每页机器人门控），属最高危改动。

### 9.2 落地方案（三项，均为最小侵入、可逆）

**① 模块内「数据 / 逻辑」拆分（零行为变更）**

| 文件 | 变化 | 行尾 |
|---|---|---|
| `miniprogram/utils/slices-manifest.js` | **新增**：纯数据，只有 `const SLICES = [...]` 与 `module.exports = { SLICES }`（30 项插片） | LF |
| `miniprogram/utils/slices.js` | 121 → 71 行：改 `require('./slices-manifest')`，只保留 `_ROUTE_SLICE` 派生与 5 个函数，并**原样再导出 `SLICES`** | LF（不变） |

- 公开接口**逐项不变**：`SLICES / getSliceByRoute / sliceNavPages / resolveEnabled / categories / _ROUTE_SLICE`；
- 两个调用方的 require 路径与用法**一行未改**；
- ⚠️ **明确声明**：这是**维护性**拆分（数据与逻辑分离，沿用 P1-9「静态数据外置」约定），**不产生任何分包或体积收益** —— 两文件都在主包。

**② `app.json` 按需加载参数**

```json
"lazyCodeLoading": "requiredComponents",
"preloadRule": {
  "pages/group/group": { "network": "wifi", "packages": [ ...12 个分包... ] }
}
```

- `lazyCodeLoading`：**按需注入**（真正意义上的按需加载）。前提：基础库 ≥2.11.1；`app.json` 无全局 `usingComponents`（本项目满足）。回滚＝删该行。
- `preloadRule`：**分包预下载**。触发页取群工具中心入口页 `pages/group/group`；`packages` **不是猜的** = 群工具中心四个分类「首屏」可达的分包（由 `data/group-menu-interact.js` + `data/group-menu-tools.js` 首屏 items 推导）：`lottery games pet shake voice admin welcome wordfilter broadcast activity tasks subscribe`。
- ⚠️ 预下载有 **2MB 共享限额**，超额**静默降级**（不报错）；`packages` 顺序即优先级。

**③ 上线包体积（这才是「源码包超出最大体积限制」的真凶）**

体检（磁盘字节近似）显示**主包 2.27MB > 2MB 上限**；主包图片（png+jpg）占 **1.02MB**，而**图片不参与上传压缩**：

| 文件 | 体积 | 判定 | 处置 |
|---|---|---|---|
| `assets/logo/logo-appicon-1024.png` | **693KB** | **代码零引用**（全仓 grep 无 js/wxml/wxss/json 命中）；按 `docs/logo-guide.md` 用途是「**后台上传**到公众平台的小程序图标 / 海报源图」 | **排除出上传包** |
| `assets/botbuddy-banner.jpg` | 260KB | `dashboard.wxml` 在用 | 保留 |
| `utils/mock.js` | 253KB | `request.js` 演示模式 + `commands` 页兜底 → **真实运行时依赖** | **保留**（排除会 require 解析失败） |
| `assets/bot.png` | 68KB | `bot-guide.wxml` / `admin.wxml` 头像兜底在用 | 保留 |

处置：`project.config.json#packOptions.ignore`（**只影响上传包，文件仍在磁盘与 git，完全可逆**）新增 3 条：

```json
{ "value": "assets/logo/logo-appicon-1024.png", "type": "file" },
{ "value": ".gitattributes", "type": "file" },
{ "value": ".gitignore",    "type": "file" }
```

**效果**：主包 2.27 → **1.59 MB（79.4% 上限）**；总计 4.09 → 3.42 MB。

### 9.3 验证方式

**新增守卫** `scripts/verify-slices-split.js`（**27/27 通过**）

- ① 清单纯数据不变量：**先剥注释再扫**（避免文件头「说明里提到 `this./wx./api./require`」自我误报 —— 这是本项目守卫老坑，P1-9 用 `slice(9)` 跳头注释，注释一变长即失效）；
- ② `slices.js` 已无内联 `SLICES` 字面量、且从 `./slices-manifest` 引入；
- ③ 运行期公开接口与行为自洽：6 项导出齐全、`_ROUTE_SLICE` 与由 `SLICES` 重算的映射逐条一致（30 条）、`getSliceByRoute` 双向归一化、未登记路由返回 `null`、`locked` 恒 true 且忽略覆盖、`categories()` 6 类、`sliceNavPages` 过滤数正确；
- ④ `app.json` 接线：`lazyCodeLoading === "requiredComponents"`；`preloadRule` 触发页与 12 个分包名**均已注册**、`network` 合法；24 个分包 root 目录存在；
- ⑤ 调用方 require 路径未变。

**新增脚本** `scripts/prepublish-check.js`（发布前体检，**尊重 `packOptions.ignore`**）

输出：注册页数（主包 19 + 分包 39 = **58**）/ 分包数（**24**）/ 忽略清单 / 主包·Σ分包·总计体积与占比 / 分包明细 Top 12 / 守卫结果。**exit 0 才建议上传**；主包 >2MB 或总计 >20MB 记 `🔴 必须处理`，主包 >85% 记 `🟡 建议关注`。
> 体积为**磁盘字节近似**（按目录归属、未计 js/wxml/wxss 压缩、图片不压缩）⇒ **偏保守**，真值以开发者工具「详情 → 基本信息 → 代码包大小」为准。

**全量回归（均 EXIT 0）**：`verify-slices-split`(27/27) · `verify-bot-gate`(20/20) · `verify-page-split`(23/23) · `require-path-check`(88 js / 125 require) · `wxml-check` · `wxss-check`(66 文件 0 异常) · `verify-admin-tiles` · `verify-input-box` · `audit-scroll-padding`；6 个改动文件 `vm.Script` 语法校验 + 2 个 JSON 合法。
行尾：`utils/slices.js`/`slices-manifest.js`/`scripts/*.js`/`docs/*.md` 全 **LF**（符合各自目录约定）；`app.json`/`project.config.json` 保持 **CRLF**；无 MIXED。

### 9.4 回滚指引

| 改动 | 回滚 |
|---|---|
| `slices.js` 拆分 | 把 `SLICES` 数组搬回 `slices.js`、删 `slices-manifest.js`（公开接口不变，调用方无需动） |
| `lazyCodeLoading` | 删 `app.json` 该行 |
| `preloadRule` | 删 `app.json` 该字段 |
| `packOptions.ignore` | 删对应条目（如恢复 `logo-appicon-1024.png` 进包） |

四项**单点、可逆、互不耦合**。

### 9.5 未处理项（如实声明）

- **`miniprogram/app.wxss` 为 MIXED 行尾**（历史遗留，不在本次改动集）—— 未擅自归一化，已在 `REFERENCE.md` 记录，建议后续单独修。
- **`utils/mock.js`（253KB）的瘦身**属产品决策（演示模式是否保留），未动。
- **`botbuddy-banner.jpg`（260KB）压缩**需设计侧配合，未动。
- 小程序端改动需在**微信开发者工具「上传/发布」**后生效，**不在云函数重传动作内**。

---

## 十、剩余可优化点盘点（证据驱动 · 2026-09-28）

### 10.0 盘点方法与当前基线

全仓 **287 个文件**静态扫描（遍历 + 引用图 + 关键词命中），不依赖印象。当前基线：

| 指标 | 数值 |
|---|---|
| 注册页面 | 主包 **19 页** + 24 个分包 **39 页** = **58 页** |
| 主包体积 | **1.587 MB** / 2 MB（**79.4%**） |
| 总包体积 | **3.415 MB** / 20 MB（17.1%） |
| 已忽略不上传 | `assets/logo/logo-appicon-1024.png`、`.gitattributes`、`.gitignore` |

⚠️ 本节的体积均按**源码字节**统计（保守值）；开发者工具上传时会做 JS/WXSS/WXML 压缩，实包更小。**图片与 JSON 字面量不受代码压缩影响**，所以对「图片瘦身」与「data 瘦身」的判断不因压缩而失效。

---

### 10.1 P0 · 零行为风险，建议立即执行

#### P0-1 ｜ admin 首屏 `data` 剥离 `cmdModulesLocal`（**439 KB**）

**证据**

- `pages/admin/admin-data.js` 共 **157 键 / 449.2 KB**，其中 `cmdModulesLocal` **单键 438.8 KB（占 97.7%）**，内含 **495 条命令 / 9 个模块**（`core`、`community`、`plant_care` …）。
- `admin.wxml` 对该键引用 **0 次**（不是视图数据）。
- `admin.js` 中**无任何 `setData({ cmdModulesLocal })` 写入**（纯只读），仅 4 处读取：L961（merged 基线）、L1031（`_fallbackToLocal`）、L1121（`reloadFromLocal` 计数）。
- 但 `admin.js` L26 是 `data: require('./admin-data.js')` ⇒ 这 **438.8 KB 在页面加载瞬间就进入 `data`**，并被克隆进渲染层。

**修改方向**

1. 新建 `pages/admin/admin-cmd-mirror.js`：只放 `module.exports = { cmdModulesLocal: [...] }`，纯字面量（仍属 admin 分包，**包体积不变**）。
2. `admin-data.js` 移除 `cmdModulesLocal` 键（157 → 156 键）。
3. `admin.js` 加惰性读取器，4 处改为调用它：

```js
let _cmdMirrorCache = null
function _cmdMirror() {
  if (!_cmdMirrorCache) _cmdMirrorCache = require('./admin-cmd-mirror.js').cmdModulesLocal || []
  return _cmdMirrorCache
}
```

**预期收益**

- admin 页**首屏 `data` 载荷 449 → 约 10 KB（−97.7%）**，省掉一次 439 KB 的数据克隆与序列化。
- 438 KB 的**解析推迟到「打开命令库 Tab / 切到本地镜像」**时才发生 ⇒ 页面首次可见时间显著改善（低端机更明显）。
- 包体积不变（同分包），**纯运行时收益**。

**风险与回滚**：极低（只读、无视图绑定、无写入）。回滚＝把键放回 `admin-data.js` 并还原 4 处读取。

**配套守卫**：`scripts/verify-page-split.js` 的 `BASELINE` 需同步（admin-data 键数 157→156、`jsonLen` 变化），并**新增断言**：`admin.wxml` 不得引用 `cmdModulesLocal`、`admin.js` 不得出现 `setData({ cmdModulesLocal`。

---

#### P0-2 ｜ 图片资源瘦身（**主包 −约 283 KB**）

| 文件 | 现状 | 处置 | 预期 |
|---|---|---|---|
| `assets/botbuddy-banner.jpg` | **2848×1600 / 260.5 KB**；`dashboard.wxml` 以 `width:100%` + `mode="widthFix"` 展示（750rpx 设计稿下实需宽 ≈800px，**超采样 3.5×**） | 压到 **800×450 / q80** | ≈30 KB（**−230 KB**） |
| `assets/bot.png` | **256×231 PNG / 68.0 KB**；3 处在用（`admin.wxml`、`plugins.js`、`templates/bot-guide.wxml`） | 压 PNG（保守）或转 WebP | ≈15 KB（**−53 KB**） |
| `assets/logo/logo-appicon-1024.png` | 1024×1024 / 693.2 KB，**源码零引用** | 已用 `packOptions.ignore` 排除 | −693 KB（已生效） |

**预期收益**：主包 **1.587 → 约 1.30 MB（79.4% → 65%）**。图片不参与代码压缩，是**纯净减重**。

**风险与回滚**：低，需目视比对 2 个展示位。回滚＝换回原图（原图留在 git 历史）。

---

#### P0-3 ｜ `console.log` 生产静默（**33 处 / 9 文件**）

**证据**：`console.log/debug/info` 共 **33 处**，其中含 `JSON.stringify(res).slice(0, 500)`（`control.js:338`）、`JSON.stringify(parsedRows).slice(0, 300)`（`commands.js:437`）等**生产环境白跑且带序列化开销**的调试输出。`console.warn/error` 86 处**应保留**。

**修改方向**：新增 `utils/log.js`，导出 `log()`——仅当 `getApp().globalData.debug === true` 时透传；把 33 处 `console.log` 替换为 `log(`（机械替换，逐文件 `vm.Script` 校验）。

**预期收益**：生产日志干净；去掉若干 `JSON.stringify` 大对象开销；体积略减。

**风险与回滚**：低。回滚＝替换回 `console.log`。

---

### 10.2 P1 · 低风险，但每项都需要一次「产品/策略确认」

#### P1-1 ｜ 孤儿页处置：3 个主包页 + 3 个死人分包

**证据**（对全部 58 个注册路由做「非自身源码是否提及该路径」的全量检索）

| 路由 | 实现体积 | 引用数 | 判断 |
|---|---|---|---|
| `pages/profile/security`（账户安全） | 14.5 KB | **0** | 主包 · 已实现、**无入口** |
| `pages/profile/lists`（我的数据） | 5.8 KB | **0** | 主包 · 同上 |
| `pages/profile/notifications`（消息通知） | 4.6 KB | **0** | 主包 · 同上 |
| `pages/draw/index/index` | 22.3 KB / 5 文件 | **0** | 整个分包无人引用 |
| `pages/silence/index/index` | 7.6 KB | **0** | 同上 |
| `pages/fortune/index/index` | 5.4 KB | **0** | 同上；**在用的是 `pages/interact/fortune`** |

（`profile.js` 的 `navigateTo` 只有 6 处：`edit` / `settings` / `envcheck` / `logs` / `ai` / `login`；`profile.wxml` 菜单项为 `goLogs`/`goSettings`/`goEnvCheck`/`goEdit`/`doLogout`。三者确实无入口。）

**修改方向（二选一，不要悬置）**

- **方案 A（推荐）**：补入口——`profile.wxml` 菜单加 3 项（账户安全 / 我的数据 / 消息通知），`profile.js` 加 3 个 `navigateTo`。**已实现的功能立刻可用**，0 删码风险。
- **方案 B**：从 `app.json` 摘除 3 个主包页 + 3 个分包（`pages/draw`、`pages/silence`、`pages/fortune`），页面文件保留在磁盘（可随时恢复）。

**预期收益**：方案 A 用户可多得 3 个功能；方案 B **主包 −约 25 KB、分包 24 → 22、总包 −约 60 KB、少 3 个下载单元**。

**风险**：低。注意 `utils/api.js` 里的 `draw` / `silence` **API 封装保留不动**，只摘页面。

---

#### P1-2 ｜ 演示数据层 `utils/mock.js` 隔离（**主包 −约 140 KB**）

**证据**

- `app.js` L254 `envId: 'cloudbase-d8gcdoa9h7d98e3aa'`（**真实环境**）⇒ `isPlaceholder=false` ⇒ `cloudMode=true` ⇒ `utils/request.js` 的演示分支**在生产永不执行**。
- 但 `utils/request.js` **L12 顶层** `const mock = require('./mock')` ⇒ 253 KB **必然打进主包**。
- 253 KB 构成（实测行区间字节）：`MOCK_BUILTIN_MODULES` 主体 **103.4 KB** + 命令相关分支 **9.2 KB**（← `pages/commands/commands.js` **真用**：L208 兜底 `dispatch('command/list')`、L1395 `MOCK_BUILTIN_MODULES` 回填键盘）+ 其余**约 140 KB**（纯演示，生产不可达）。共 226 个 `dispatch` case。
- 直接 `require('./mock')` 的只有 2 处：`utils/request.js`、`pages/commands/commands.js`。

**修改方向**

1. 抽 `utils/commands-seed.js`（约 113 KB）：只放 `MOCK_BUILTIN_MODULES` + `command/list` 构造，供 `commands.js` 兜底；`commands.js` 改 require 它。
2. `request.js` 演示分支改为**懒 require + try/catch 显式降级**（不再顶层 require）。
3. `mock.js` **移出 `miniprogramRoot`**（如 `dev/mock.js`，或直接删除、留 git 历史）。

**预期收益**：主包 **−约 140 KB**；主包内「生产永不执行」的代码清零。

**风险：中**（需产品确认）

- 代价：**失去「未配置云环境也能预览」的离线演示能力**。若坚持保留演示模式，则**体积无收益**，只能做「数据/逻辑分层」。
- ⚠️ **不推荐 `packOptions.ignore` 方案**：`ignore` 一个仍被 `require` 的文件，在部分工具链版本会直接报「模块未找到」构建错误。**移出目录 / 删除**才是干净做法。
- 回滚：`git revert` 单文件即可。

---

#### P1-3 ｜ `preloadRule` 收敛（**预下载 −903 KB**）

**证据**：触发页 `pages/group/group`，wifi 预下载 **12 个分包合计 1401.5 KB**，其中 **`admin` 单包 903 KB，占 64%**；2 MB 共享限额已占用 **70%**。用户一进「群工具中心」就在后台拉 1.4 MB，弱网下会与首屏渲染争带宽。

**修改方向**：从 `packages` 移除 `admin`（群管理是深链、非首屏高频），其余 11 包合计约 498 KB；或把触发页改为 `pages/admin/admin` 自身。

**预期收益**：预下载流量 **−903 KB（−64%）**，共享限额占用降到 25%，弱网首屏更稳。

**风险**：低但**是权衡**——移除后进 admin 页需现下 903 KB（首次会有等待）。回滚＝恢复数组。

---

#### P1-4 ｜ 公共 Behavior 抽取（消除**约 60 处**重复）

**证据**（跨页同名方法统计，全仓**无 `behaviors/` 目录**）

| 方法 | 出现文件数 | 是否同源 |
|---|---|---|
| `_groupId()` | **14** | ✅ **逐字节相同**（`groupPickerList[groupIndex].id`） |
| `onGroupPick(e)` | **20** | 主体相同，仅回调不同（各自 `buildCalendar()` / `loadEvents()` …） |
| `noop() {}` | **17** | ✅ 完全相同 |
| `onGroupChange` | **10** | 需逐页比对 |
| `stopPropagation(e)` | **9** | ✅ 基本相同 |

**修改方向**：新建 `behaviors/group-picker.js`，暴露 `_groupId()` / `noop()` / `stopPropagation()`，并留 `onGroupPicked(item)` 钩子由页面覆写；页面加 `behaviors: [groupPicker]`。

**建议分两步走**

- **第一步（零交互风险）**：只抽 `_groupId` + `noop` + `stopPropagation`（纯函数，行为可证等价，**40 处 → 1 处**）。
- **第二步**：再抽 `onGroupPick` / `onGroupChange`（需逐页回归群选择交互）。

**预期收益**：群选择相关逻辑从「改 14~20 个文件」变成「改 1 个文件」。

**风险**：第一步低；第二步中。回滚＝页面内恢复本地实现。

---

### 10.3 P2 · 需较大改造或设计配合

| 编号 | 环节 | 现象与证据 | 修改方向 | 预期收益 | 风险 |
|---|---|---|---|---|---|
| P2-1 | `app.wxss` 全局样式 | **49.2 KB / 286 个顶层选择器**，历史累积（如 `av-h1/av-h3/av-h5/av-h7`、`.badge-*` 多套） | 做「定义 → 引用」比对后清理孤儿选择器 | −10~20 KB + 可维护性 | 低（需全页回归目视） |
| P2-2 | `pages/admin/admin.js` | 外置数据后仍 **3038 行 / 123 KB**，6 个 Tab 逻辑混在一处 | 按 Tab 拆 `admin-cmd.js` / `admin-announce.js` / … | 可维护性 | 中高（大范围重构） |
| P2-3 | 分包粒度 | **24 个分包**，其中 `fortune/shake/logs/silence/sendimage/broadcast/questionbox` 均为「1 页 / 4 文件 / < 30 KB」 | 按业务归并成 2~3 个分包 | 减少下载单元数 | 中（粒度变粗，进一页要多下一个分类包） |
| P2-4 | 同步存储 | `getStorageSync/setStorageSync` **43 处**，App 启动路径上多次同步 IO | 合并为 1~2 次批量读取 + 内存缓存 | 冷启动略快 | 低，收益小 |
| P2-5 | 行尾卫生 | `miniprogram/app.wxss` 为 **MIXED**（历史遗留，不在任何改动集内） | 按多数行风格归一化 | 消除伪 diff | 低，但会产生整文件 diff，建议单独一次提交 |
| P2-6 | 索引策略 | `sitemap.json` 为 `action: allow / page: *`（全量索引） | 若不想让分包页被「微信搜一搜」收录，可收紧 | 产品策略 | — |

> 说明：`miniprogram/plugins/*.js`（community / garden_game / news / plant_care / hello_demo）**是被 `admin.js` 与 `plugins.js` 真实 require 的运行时模块**，非死代码，**不要清理**（已核实）。

---

### 10.4 汇总：优先级与累计收益

| 档 | 项 | 主包 | 运行时 | 风险 |
|---|---|---|---|---|
| **P0** | P0-1 admin `data` 剥离 | — | **−439 KB / 页** | 极低 |
| | P0-2 图片瘦身 | **−约 283 KB** | — | 低 |
| | P0-3 `console.log` 静默 | 略减 | 去掉调试序列化 | 低 |
| **P1** | P1-1 孤儿页（摘除） | −25 KB | — | 低（需决策） |
| | P1-2 `mock.js` 隔离 | **−约 140 KB** | — | 中（需决策） |
| | P1-3 预下载收敛 | — | 预下载 **−903 KB** | 低（权衡） |
| | P1-4 Behavior 第一步 | — | 40 处 → 1 处 | 低 |

**P0 全做完**：主包 **1.587 → 约 1.30 MB（65%）**，admin 首屏 −439 KB。
**再加 P1-1 + P1-2**：主包 **→ 约 1.14 MB（57%）**，为 2 MB 上限留出 **43% 余量**（当前 20.6%）。

**建议执行顺序**：`P0-1 → P0-2 → P0-3 → P1-4(第一步) → P1-1 → P1-3 → P1-2`。
理由：先做**零决策、纯收益**的运行时项（P0-1 收益最大且包体积不动），再做需一次确认的项；`P1-2` 收益大但代价明确（失去离线预览），放最后单独拍板。

### 10.5 每项的统一验证方式

1. `node scripts/prepublish-check.js` —— 体积 / 注册完整性 / 守卫全绿（**上传前必须 exit 0**）。
2. 全量守卫：`verify-slices-split` · `verify-bot-gate` · `verify-page-split` · `require-path-check` · `wxml-check` · `wxss-check` · `verify-admin-tiles` · `verify-input-box` · `audit-scroll-padding`。
3. 语法与 JSON：改动文件逐个 `new vm.Script` + `JSON.parse`（**不要用 `node --check` / `spawnSync`，沙箱内必 EBUSY**）。
4. 行尾终检：`tr -cd '\r' | wc -c`（**禁用 `grep -c $'\r'`，Bash 工具会把 `$'\r'` 吞成字母 `r`，CR 计数全假**）。
5. 微信开发者工具冒烟：admin 页打开耗时、命令库 Tab 首次展开、群工具中心、3 个新入口（若选 P1-1 方案 A）。

---

## 十一、P0①②③ / P1⑦⑥ 落地（2026-09-28 续）

> 按第十节末尾的推荐顺序开工。本节记录**逐项实测数据**、**两处上轮结论的纠正**，以及一项**必须修复的既有隐患**。

### 11.1 P0① admin 首屏 data 剥离 `cmdModulesLocal`

**实测**：`admin-data.js` 中 `cmdModulesLocal` 占第 **158–13685 行**（13528 行 / **505434 字节**）、9 模块 217 命令；`admin.wxml` 引用 **0 次**、`admin.js` **4 处只读**、**无 `setData` 写入**。因 `data: require('./admin-data.js')`，该 493 KB 会随每次打开页面被克隆进渲染层。

**落地**：外置为 `pages/admin/admin-cmd-modules.js`（`module.exports = [...]` 纯字面量），`admin-data.js` 删除该键，`admin.js` 改惰性加载：

```js
let _cmdModulesLocalCache = null
function _cmdModulesLocal() {
  if (_cmdModulesLocalCache) return _cmdModulesLocalCache
  try { _cmdModulesLocalCache = require('./admin-cmd-modules.js') || [] }
  catch (e) { console.error('[admin] 命令库本地镜像加载失败', e); _cmdModulesLocalCache = [] }
  return _cmdModulesLocalCache
}
```

**结果**：`admin-data.js` 键 **157→156**、JSON **189350→6011 字符（−96.8%）**；**包体积不变**（两文件同在 admin 分包），纯运行时收益。

**守卫**：`verify-page-split.js` ⑧ 节（`admin.js` 无 `this.data.cmdModulesLocal`、有惰性加载器、`admin-data.js` 已无该键、新文件 = 9 模块 / 217 命令）；基线更新为 `admin-data.js: {156, 6011}` + 新增 `admin-cmd-modules.js: {9, 183320}`。

### 11.2 P0② 图片超采样治理

| 文件 | 处理前 | 处理后 | 依据 |
|---|---|---|---|
| `assets/botbuddy-banner.jpg` | 2848×1600 / **260.5 KB** | 800×450 / **47.3 KB** | `width:100%` + `widthFix`，容器 718rpx≈359pt ⇒ @2x 需 718px |
| `assets/bot.png` | 256×231 RGBA / **68.0 KB** | 192×173 / **8.5 KB** | 最大展示 `120rpx`(guide icon) ⇒ @3x 需 180px；**含透明不可转 JPEG**，量化 128 色（FASTOCTREE 保 alpha） |

**结果**：−272.7 KB；**主包 1.587 → 1.321 MB（79.4% → 66.0%）**。原图备份于 `backup/assets-orig-20260928/`（仓外、不进包、可还原）。

### 11.3 P0③ 生产环境 debug 日志静默

全仓 `console.log/debug/info` **33 处 / 9 文件**。**单点开关**（`app.js#onLaunch` 首部）：

```js
const env = (wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram.envVersion) || 'develop'
if (env === 'release') {
  const noop = function () {}
  console.log = noop; console.debug = noop; console.info = noop
}
```

develop / trial 原样保留（调试不受影响）；**`warn`/`error` 一律不动**（下线线索）；整体 `try/catch` 包裹（取不到环境信息不阻断启动）。守卫 `verify-console-silence.js`。

### 11.4 P1⑦ 页面公共方法混入（**前提纠正**）

**纠正**：上轮「`_groupId` 14 份 / `onGroupPick` 20 份**逐字节相同**」是**假结论**——当时的函数体提取器把 `()`/`[]` 也计入深度，**只提到签名就返回**。修正为「只对 `{}` 计数」后实测：

| 方法 | 出现文件 | 真实变体 |
|---|---|---|
| `onGroupPick` | 20 | **19** |
| `switchTab` | 15 | 15 |
| `onPullDownRefresh` | 14 | 14 |
| `onShow` | 38 | 35 |
| `noop` | 17 | 2（16 同 + 1） |
| `_groupId` | 14 | 2（**13 同** + 1） |
| `stopPropagation` | 9 | **全同** |

**前提纠正**：`behaviors` 是 **`Component` 专有特性**（官方文档），普通 `Page()` **不支持** ⇒ 与上轮 `slices` 分包同类的「技术前提不成立」。

**落地（第一步）**：新建纯 JS 混入器 `utils/page-mixin.js`——`withPageCommon(pageObj)` 返回新对象，**页面自身定义优先**、仅在未定义时注入公共实现（与 behaviors 的同名覆盖规则一致 ⇒ 可证明零行为变更）。接入**唯一有真实逻辑且 13 份同源**的 `_groupId`：`Page({...})` → `Page(withPageCommon({...}))`，并删除页面内自有定义。`antispam` 为变体，**自动跳过、保留原样**。

**守卫** `verify-page-mixin.js`：混入器语义（页面优先 / 未定义注入 / 不改入参）+ 13 页逐个**桩加载后实调** `_groupId`（有选中项→返回 id、空表→返回空串）+ 已无自有定义 + 语法与行尾。

**未做（如实声明）**：`noop`/`stopPropagation` 虽同源但为**空函数**，抽出需动 25 个文件而体积收益≈0，**本轮未做**；其余方法多为「同名不同实现」，**不具备抽取条件**。

### 11.5 P1⑥ preloadRule 自洽化（**方向纠正**）

**纠正**：上轮把 P1⑥ 描述为「**收敛**」（理由：`admin` 单包 903 KB 占预下载 64%、疑为深链）。实测**相反**——由 `data/group-menu-*.js` 推 root→name 得四分类可达分包 **15 个**，而 `admin` 的 5 个子页**全部在分类首屏**：

| admin 子页 | 位置 |
|---|---|
| `announcement` | 群务管理 **第 1 项** |
| `tags` | 群务管理 第 2 项 |
| `linkparser` | 群务管理 第 4 项 |
| `checkin` | 数据标签 第 3 项 |
| `calendar` | 定时订阅 第 4 项 |

⇒ **admin 不能减**。反而实测**缺** `interact`(135.8 KB) / `music` / `antispam`(27.8 KB)。

**落地**：preloadRule 由 12 包 **补齐为 15 包**，`network: "wifi"`、触发页 `pages/group/group` 不变。合计 ≈ **1575.2 KB**（wifi 后台下载，**不占主包 2 MB 限制**）。

**守卫** `verify-preload.js`：触发页已注册、分包名全部合法、**覆盖**四分类可达分包全集（缺一即失败）、报告总量。

### 11.6 行尾漂移修复（**既有隐患，非本轮引入**）

`eol-check` 报出 **10 个伪 diff**：`admin.js` / `channel.js` / `group.wxml` / `login.js` / `app.json` / `group.wxss` / `profile.js` / `shake/{js,wxml,json}`。逐文件比对确认 **HEAD 全为 LF、磁盘全为 CRLF**。

- 本仓 `.gitattributes` 为 `* -text`（**字节直存、不做转换**）⇒ 磁盘字节应 == HEAD 字节。
- `shake/*` **本轮完全未改动**却在名单内 ⇒ 证明是**既有**漂移（此前由本机写入工具产出 CRLF 所致）。
- 上轮的 `eol-check` 因沙箱 `spawn git` 报 `EBUSY` 被 catch 吞掉而**静默假通过**，掩盖了该问题。

**修复**：将 10 个漂移文件 + 本轮新写但不应为 CRLF 的 2 个文件（`admin-data.js` / `admin-cmd-modules.js`）**统一归一化为 LF**。修复后 `admin.js` 的 `git diff` 从「19908 行噪音」变为真实的 **+21 / −13823**，`eol-check` 报「伪 diff ✅ 无」。

> ⚠️ **教训**：`eol-check` 在受限环境可能**假绿**（`spawn git` EBUSY 被吞）；行尾判据应直接取 `git cat-file blob HEAD:<path> | tr -cd '\r' | wc -c`。

### 11.7 全量验证（13/13 EXIT 0）

```
verify-slices-split ✅  verify-bot-gate ✅  verify-page-split ✅（25/25）
verify-console-silence ✅  verify-page-mixin ✅（13 页 + 混入器语义）
verify-preload ✅（15 包全覆盖）  require-path-check ✅  eol-check ✅（伪 diff 0）
wxml-check ✅  wxss-check ✅（66 文件 0 异常）  verify-admin-tiles ✅
verify-input-box ✅  audit-scroll-padding ✅
prepublish-check：主包 1.319 MB / 2 MB（65.9%），无阻塞项
```

语法：改动文件逐个 `new vm.Script` + 2 个 JSON `JSON.parse` 全通过。行尾：涉及文件无 MIXED。临时脚本已清理。

### 11.8 回滚

| 项 | 回滚方式 |
|---|---|
| P0① | 把 `cmdModulesLocal` 移回 `admin-data.js`、`admin.js` 4 处改回 `this.data.cmdModulesLocal` |
| P0② | 从 `backup/assets-orig-20260928/` 覆盖回两张图 |
| P0③ | 删除 `app.js#onLaunch` 首部 12 行开关 |
| P1⑦ | 删 `utils/page-mixin.js`；13 页 `Page(withPageCommon({` 改回 `Page({` 并补回 `_groupId` |
| P1⑥ | preloadRule 删掉 `interact`/`music`/`antispam` 三项 |
| 行尾 | 归一化是单向修复；如需还原旧状态，`git checkout` 对应文件即可（但**不建议**） |

### 11.9 待决策（本轮**未做**）

- **P1④ 孤儿页**：3 个主包页（`profile/security`/`lists`/`notifications`，功能已实现、零入口）+ 3 个分包（`draw`/`silence`/`fortune`）⇒ **补入口 or 摘除**。
- **P1⑤ `mock.js`**：`envId` 已是真实环境 ⇒ 演示模式线上永不触发；**保留分层 or 停用**（停用可省主包约 253 KB）。

---

## 十二、P1④ / P1⑤ 落地（2026-09-28 续 2）

### 12.1 P1④ 孤儿页：补入口 + 摘分包

**问题**：3 个主包页（`pages/profile/security`、`lists`、`notifications`）功能完整实现，却在全仓**没有任何入口**；另有 3 个旧玩法分包（`draw` / `silence` / `fortune`）无人引用。

**处置**（按「补入口 + 摘分包」决策）：

| 对象 | 动作 |
|---|---|
| `profile/security`（账户安全：改密/手机/邮箱/关联账号） | `profile.wxml` 加入口 + `profile.js#goSecurity` |
| `profile/lists`（我的数据：订单/作品/收藏） | `profile.wxml` 加入口 + `profile.js#goLists` |
| `profile/notifications`（消息通知） | `profile.wxml` 加入口 + `profile.js#goNotifications` |
| `pages/draw`、`pages/silence`、`pages/fortune` | 从 `app.json#subPackages` 摘除（`fortune` 与在用的 `interact/fortune` 重复） |

> ⚠️ **关键坑：摘分包 ≠ 文件消失**。文件不再属于任何分包 root ⇒ **整体落回主包**（主包 2 MB 立刻吃紧，且体检不报错，只表现为主包变大）。真正「不上传」的唯一手段是 `project.config.json#packOptions.ignore`。⇒ 已同步加 3 条 `folder` 忽略项（`draw`/`silence`/`fortune`，合计 ≈ 35 KB）。**「摘分包」与「加 ignore」必须成对出现**。

分包数 24 → 21；主包 19 页不变。

**守卫** `scripts/verify-orphan-pages.js`（16 条）：

- A 段：三页四件套齐全 + 在 `app.json#pages` 注册；wxml 有 `bindtap`、js 有同名方法、方法跳对路由；**反向校验「wxml 每个 bindtap 都有同名方法」**（防死入口）——白名单 `navTo` 必须同时验证 `app.js` 真的注入它（白名单不能是黑洞）。
- B 段：摘除的分包不在 `subPackages`、**必被 `packOptions.ignore(folder)` 覆盖**、除自身外全仓零引用。
- C 段：`preloadRule` 触发页与分包名全部仍注册。

### 12.2 P1⑤ `mock.js` 分层：主包 −142 KB

**问题**：`utils/mock.js` 单文件 **258.8 KB** 全在主包。真实引用只有两处：`utils/request.js`（演示模式整层）、`pages/commands/commands.js`（云端数据异常时的**同步**兜底 + 键盘回填）。

**判据**：`MOCK_BUILTIN_MODULES` 字面量占 **103.6 KB（40%）**，而它正是 commands 页同步兜底所需 ⇒ 必须留主包；余下 **152.7 KB** 演示层只在「未配置云环境」时使用。

**拆法**（三条依赖方向全部合规）：

```
utils/mock-builtin.js   108.3 KB  主包   MOCK_BUILTIN_MODULES + buildCatalog(state) + dispatchBuiltin
mockdemo/mock-demo.js   152.7 KB  分包   内存态 + 全部 action（含 dispatch）
utils/mock.js           已删除
```

- `mock-builtin.js` 的 `buildCatalog(state)` 由原 `buildMockCmdCatalog()` **仅改签名**（函数体一字未动；原实现读模块级 `state`，现由调用方传入）。
- `mock-demo.js` = 原文件去掉字面量段 + 薄包装 `buildMockCmdCatalog() { return buildCatalog(state) }`；`./time` 重指为 `../utils/time`。
- `request.js`：演示分支改为**分包异步化** `require('../mockdemo/mock-demo.js', ok, err)`（官方 `require` 文档示例即「主包页面 → 分包模块」，基础库 ≥2.11.2）；加载失败**如实报错**并给出可操作指引，不假装成功。
- `commands.js`：两处改用主包 `mock-builtin`（保持**同步**，不引入分包依赖）。
- 新增分包 `mockdemo`（1 页 `index/index`，「离线演示模式」说明页）。**入口只挂在演示模式**（`profile.wxml` `wx:if="{{demoMode}}"`）⇒ 云端模式入口隐藏、分包**永不下载**、且不写入 `preloadRule`。

**体积**：主包 **1.315 → 1.173 MB（65.7% → 58.7%）**，`mockdemo` 分包 151.7 KB 仅在演示模式下载。

**行为差异（唯 1 处，属修正）**：此前 commands 页在云端走兜底时会拿到「演示内存态」的目录，多出 2 条演示自定义命令（`团建报名`/`值班表`）。分层后兜底目录 = **纯内置 155 条**。已用「旧实现 vs 新实现」双跑比对确认：**除这 2 条外逐字段完全一致**（`buildCatalog` 传入等价状态可复现 157）。

**守卫** `scripts/verify-mock-split.js`（21 条）：结构 / 依赖方向（主包内**零**静态跨分包 require）/ 真跑（进程内假 require 加载真源码，比对目录与 `customTotal`）/ 体积与预下载。

### 12.3 顺带修复的三个既有守卫失配（**非本轮引入**）

| 守卫 | 症状 | 根因 | 处置 |
|---|---|---|---|
| `verify-subscribe-push.js` | 抛 `ReferenceError`；D 段 4 条 FAIL | 实现已重构（`_subCard` 新增 `_subKindVerb` 依赖；判新抽成 `_subNewItems`；封面变量改名 `topCoverMd`），守卫的**注入表与正则**未跟上 | 补齐注入表（`_subKindVerb`/`_subFriendlyErr`）+ 更新 4 条正则 + 新增 D4b（`_subNewItems` 语义）。102/102 通过 |
| `verify-c2c-nick.js` | 「md/targets 目标下拉同样反查昵称」FAIL | 实现已改走共用 `_collectC2CTargets`，守卫仍要求直连 `_resolveC2cNicknames(` | 放宽为「直连或复用」，并**新增 2 条**断言锁死 helper 内部确有反查与兜底文案 |
| `verify-subscribe-flow.js` | H2~H6 指向已迁走的文件 | P1⑤ 把演示层移入分包 | 断言目标改指 `mockdemo/mock-demo.js` |

> 这三条都是「守卫滞后于实现」而非实现缺陷 —— **守卫失配会静默给出假信号**，必须与实现同批修。

### 12.4 全量验证（24/24 EXIT 0）

```
verify-* 共 24 个守卫全部 EXIT 0（新增 verify-orphan-pages 16 条、verify-mock-split 21 条）
prepublish-check：主包 1.173 MB / 2 MB（58.7%），Σ 分包 1.923 MB，无阻塞项
```

### 12.5 回滚

| 项 | 回滚方式 |
|---|---|
| P1④ 入口 | 删 `profile.wxml` 3 个 `menu-item` + `profile.js` 3 个方法 |
| P1④ 摘分包 | `app.json` 加回 `draw`/`silence`/`fortune` 三个 `subPackages`；删 `project.config.json` 3 条 ignore |
| P1⑤ 分层 | `git checkout` 恢复 `utils/mock.js`；删 `utils/mock-builtin.js` + `mockdemo/`；`request.js`/`commands.js` 各 2 处改回 `require('./mock')`；`app.json` 删 `mockdemo` 分包 |
| P1⑤ 演示页入口 | 删 `profile.wxml` 的 `goDemoInfo` 项 + `profile.js` 的 `demoMode`/`goDemoInfo` |

### 12.6 上线注意

- `mockdemo` 分包 + `profile` 入口属**前端改动**：需在微信开发者工具「上传/发布」后生效（不在云函数重传动作内）。
- 分包异步化需**基础库 ≥ 2.11.2**（本仓已因 `lazyCodeLoading` 要求 ≥2.11.1，几乎无额外门槛）。演示模式若在更低基础库上运行，`request.js` 会返回可读错误而非崩溃。

### 12.7 待决策 / 下一步

- **P2 项**（用户已选「继续 P2」）：`admin.js` 按 Tab 拆分、24 个分包按分类归并、`app.wxss` 49 KB 去重、43 处同步存储合并。
- 历史遗留单独评审：1.5 settings 双入口归并、1.6 微功能分包归并。


## 十三、P2 项实测与结论（2026-09-28 续 3）

> 四项在动手前先量化。结论：**只有 P2-1 有一点真实收益（≈1.2 KB），另三项经测量为负优化或高风险微收益**。

### 13.1 P2-1 `app.wxss` 去重 / 清孤儿 —— 已完成（实际 1.2 KB，远低于预估的 −10~20 KB）

**先证伪「重复规则」这条线。** 一次性分析器（`_tmp_wxss_dup.js`，已删）解析结构：

| 指标 | 实测 |
| --- | --- |
| 文件体积 / 顶层规则数 | 48.1 KB / 278 条 |
| 同一选择器定义多次 | **0** |
| 完整重复规则（sel+body 全同） | **0 组，可回收 0 B** |
| 选择器列表内 token 重复 | 2 处（`.btn-delete` / `.btn-cancel` 同一条规则内被列两次） |

⇒ **49 KB 里没有任何「重复」可去**，原估 −10~20 KB **被证伪**。

**再看真孤儿。** `scripts/appwxss-orphans.js`（本次修了两个 bug，见 13.2）报出 22 个可证真死的 token，合计 1.8 KB。其中 12 条是**干净的单类选择器规则**，用一次性脚本（`_tmp_wxss_prune.js`，已删）按**原始字节区间**剪除：

```
49217 B → 47989 B（−1228 B），顶层规则 295 → 283，CR 计数 0（LF 未漂）
diff：删除 28 行，新增 0 行（纯减法）
```

剪除的 12 条：`.nav-tab-icon` `.table-header` `.bot-id-name-icon` `.bot-state-icon` `.btn-icon-inline` `.demo-bar-link` `.state-warn` `.state-err` `.state-info` `.state-idle` `.btn-indigo` `.tip-text`。

**剩余 12 个 token（706 B）暂不剪**：它们落在「复合选择器 / `@media` 内混排」里（`.chan-tag.ok`、`.shape-badge.sb-info`、`.form-picker .fp-placeholder`、`@media` 内的 `.mi-pulse::after, .status-dot, .state-ok, …`），要剪得做**选择器分量级**改写，收益 ≈600 B，不划算。

### 13.2 修掉分析器的一个严重假阳性（假阳性会误删活样式）

原判据是「token 的任一长度 ≥3 的真前缀**以引号紧邻形式**（`'pfx'`）出现在 js」。它漏检了 `app.js` 的真实写法：

```js
// 母串前面带空格 ⇒ 引号并不紧邻 'font-family-'
const rootClass = (isLight ? 'day ' : '') + 'font-scale-' + fs + ' font-family-' + ff
```

⇒ `.font-family-0..3` 被**误判为孤儿**（实际是运行时拼接的活样式，一删全站字号/字体档位失效）。

修法迭代两版（教训都写进了注释）：
1. 退化为「前缀是任一字面量子串就算」⇒ 3 字符前缀（`btn`/`state`…）命中面过大 ⇒ 孤儿数**归零**（假阴性，工具失去意义）。
2. **最终版＝只认真实拼接位点**：js 里「字符串字面量紧跟 `+`」的**尾段标识符**（`' font-family-'` → 母串 `font-family-`），加 wxml 里「紧邻 `{{` 的前缀」。⇒ 22 个孤儿，且 `.font-family-0..3` 被正确排除。

**教训：类名静态扫描工具必须先证明「不误报」，再谈「查得全」。** 本轮是靠人工复核（`grep -rn 'font-family-'` 命中 `app.js`）才发现工具在骗人。

### 13.3 P2-3 分包归并 —— **建议不做（负优化）**

22 个分包中 **15 个是单页包**（`shake` 5.9 KB、`logs` 6.3 KB、`sendimage` 9.0 KB、`broadcast` 10.3 KB…），最大 `admin` 886.5 KB / 6 页。

**为什么归并是负优化**：微信分包是「**按需下载边界**」。合并 6 个单页小包成一个 misc 包后，点开 `shake`（原本只下 5.9 KB）会变成下载整包（≈63 KB，10 倍）。而总包 3.1 MB / 20 MB、单包最大 886 KB / 2 MB，**没有任何上限压力**。⇒ 归并只换「目录好看」，代价是首屏进入变慢 + 全量路由/预下载回归。**保持现状**。

### 13.4 P2-4 同步存储合并 —— **建议不做（风险 > 收益）**

实测同步存储调用 **51 处**（get 25 / set 18 / remove 8）：`app.js` 14、`pages/login` 8、`pages/voice` 7、`pages/profile` 6、`utils/request.js` 4，其余零散。

- **真正的重复读很少**：`session_token` 被读 3 次（`app.js:36`、`app.js:415`、`utils/request.js:135`），其余基本一文件一次。
- **「合并」的可行做法只剩「加一层内存缓存」**，而缓存失效一旦漏掉任一处 `setStorageSync`/`removeStorageSync`，就是**登录态/主题错乱**这类难查故障；收益只有冷启动几毫秒。
- ⇒ **不动**。将来若要提速，正确方向是「冷启动同步读改异步 + 首屏骨架」，属交互改造。

### 13.5 验证与回滚

- 验证：`scripts/wxss-check.js` 67 文件 0 异常；`prepublish-check` 全绿、主包 **1.172 MB（58.6%）**；`app.wxss` CR=0；diff 为**纯删除 28 行**。
- 回滚：`cp %TEMP%\app.wxss.p2-1.bak miniprogram/app.wxss`（备份仍在该路径）。
- 上线：属**前端改动**，须在微信开发者工具「上传/发布」后生效。

### 13.6 待决策

- **P2-2 `pages/admin/admin.js` 按 Tab 拆分**（3053 行 / 123.9 KB / 218 处 `setData` / 6 个 Tab）：**零运行时收益**，只换可维护性；是整个小程序最复杂的一页，回归面最大。做法已列，待选。
- 历史遗留单独评审：1.5 settings 双入口归并、1.6 微功能分包归并。

## 十四、P2-2 落地：admin.js 按「纯度」分层抽离（2026-09-29）

### 14.1 结论先行

`pages/admin/admin.js`（3053 行 / 123.9 KB / 218 处 `setData` / 6 个 Tab）**没有按 Tab 拆**，而是按**纯度**抽离：

| 指标 | 改动前 | 改动后 | 变化 |
|---|---|---|---|
| `admin.js` 行数 | 3053 | **2945** | −108 |
| `admin.js` 字节 | 123 943 | **119 410** | −4 533 |
| 新增 `lib/admin-pure.js` | — | 6 066 B | +6 066 |
| **运行时包体积** | — | — | **不变**（分包内文件搬移，总量守恒） |

⇒ **零运行时收益，换的是可维护性**：纯函数从 3000 行巨型 `Page` 里分出来后，可单测、可复用，且不再随页面逻辑被误改。

### 14.2 为什么边界选「纯度」而不是「Tab」

原方案是按 6 个 Tab 拆成 6~7 个模块再 `Object.assign` 合并进 `Page`。放弃理由：

1. 218 处 `setData` 与 `this.data.xxx`、`this._xxx()` **跨 Tab 交织**，拆完仍需大量跨模块 `this` 访问 ⇒ **边界是假的**；
2. 收益同样是「可维护性」，但回归面**大一个数量级**（方法名冲突、生命周期覆盖顺序、`data` 合并语义）；
3. 既有约束是「低侵入、可回滚、不破坏现有功能」⇒ 选**客观可判**的边界：纯度。

### 14.3 判据：什么叫「零外部依赖」

用脚本解析 `Page({…})` 的 **152 个顶层成员**，逐个取函数体，**必须不出现**：

```
this  |  wx.  |  getApp(  |  api.  |  setData  |
pluginRegistry  |  _cmdModulesLocal(  |  fmtCST*  |  console
```

（`api` / `pluginRegistry` 是文件级 `require` 的模块对象；`fmtCST*` 来自 `utils/time`）

结果：**14 个方法 / 5 498 B**；其余 138 个成员含依赖，保持原位。

| 抽出的纯函数 | 字节 | 抽出 | 字节 |
|---|---|---|---|
| `_relativeTimeText` | 1311 | `_exportTimestamp` | 232 |
| `_mergeCmdSources` | 789 | `_fmtCollectionSize` | 210 |
| `_mdKbNewEmptyRow` | 717 | `_filterCollectionList` | 158 |
| `_cmdSourceHintText` | 495 | `_shortGroupId` | 150 |
| `_fmtUptimeText` | 397 | `_typeToIdx` | 134 |
| `_cmdMatch` | 340 | `noop` | 12 |
| `_eventName` | 302 | | |
| `_exportISO` | 251 | **合计** | **5498** |

> ⚠️ 原估「约减 300 行」偏乐观：实际只减 **101 行 / 4.5 KB**。

### 14.4 手法：原样搬迁 + Page 直挂引用（零 wrapper）

```js
// pages/admin/admin.js
const _pure = require('./lib/admin-pure.js')

Page({
  data: require('./admin-data.js'),
  // ── 纯函数：已迁至 ./lib/admin-pure.js（方法名与行为不变，直挂引用） ──
  _relativeTimeText: _pure._relativeTimeText,
  // …
})
```

关键：**不做** `this._x = function () { return pure.x.apply(this, arguments) }` 式包装。

- 包装多一层调用、改变 `fn.length` / `fn.name`，且日后有人往里加逻辑就**悄悄偏离**「纯」的契约；
- 直挂 ⇒ `this._x === pure.x`（**同一函数对象**）⇒ 全部 `this._x(...)` 调用点**逐字节无需改动**。

### 14.5 等价性怎么证明（三层）

| 层 | 手段 | 结果 |
|---|---|---|
| **字节层** | 从成员表取原函数体切片，与新 lib 中同名片段**逐字节比对** | 14 / 14 相同 |
| **语法层** | `new vm.Script(src, { filename })`（in-process，不用 `spawn`） | lib + admin.js 均通过 |
| **运行层** | `vm` + **假 require** 加载真 `admin.js`，断言 `page[n] === lib[n]` 且逐个带参调用 | 14 / 14 同一对象、零异常 |

运行层价值最高：它能抓到「**函数体引用了外部常量、搬迁时没带走**」这类**语法检查抓不到**的问题（未定义变量只在运行时抛 `ReferenceError`）。本次 `_typeToIdx` 的 `BTN_TYPE_VALS` 恰好在函数体内定义，已随函数一起搬迁 ⇒ 通过。

### 14.6 新增守卫 `scripts/verify-admin-pure.js`

- **A 结构**：lib 存在 / `require` 锚点 / 14 个引用各 1 处 / `admin.js` 内无同名定义
- **B 纯度**：正则扫 lib 函数体，不得出现黑名单引用
- **C 真跑**：假 require 加载 `admin.js`，断言方法同一性 + 逐个调用不抛异常
- **抽样行为**：锁定 9 条搬迁前实测输出（防实现漂移）

已注册进 `scripts/prepublish-check.js` 的 `GUIDES`。

### 14.7 顺手清理

- 删除方法块后残留 **2 处 3 连续空行** ⇒ 用 `\n\n\n+ → \n\n` 收敛，风格与文件既有（方法间 1 空行）一致；
- 全程 **LF**（`admin.js` 磁盘 CR=0，HEAD 亦 CR=0；新 lib CR=0）。

### 14.8 验证与回滚

- `verify-*` **25 / 25 EXIT 0**（含新增 1 个）
- `prepublish-check`：**无阻塞项**；主包 **1.172 MB / 2 MB（58.6%）**、Σ 分包 1.925 MB、总计 3.097 MB / 20 MB
- 回滚：`%TEMP%\admin.js.p2-2.bak`（SHA256 `ff82a5551dfcdf85bc0273c4270f6550a7dee356996d04433c8459d147a6df38`）+ 删除 `pages/admin/lib/` + 移除 `admin.js` 的 `require` 与引用块

### 14.9 遗留观察（按约束未改动）

- `_typeToIdx(t)` 传**字符串**时恒返回 `0`：其实现为 `BTN_TYPE_VALS.indexOf(Number(t))`（`[2,1,0,0]`），调用方本应传**数字**（按钮 type 值）。当前全部调用点为数字，**无实际影响**；但若未来有人传字符串会静默得 `0`。已记录，未改。

## 十五、MEMORY.md 注入截断判据修正与二次压缩（2026-09-29）

### 15.1 判据修正：是「字节」不是「字符」

原记录写「先量 `[...s].length`（字符）」——**不准确**。本次拿到明确证据：

- 本次注入在**第 64 行**处截断，该处**累计 10 986 字节**（脚本按行累计字节定位）；
- 12 397 字节（7231 字符）被截断；10 874 字节（6198 字符）**未被截断**。

⇒ **注入预算 ≈ 11 000 字节**（≈6250 字符，中文 3 字节/字），且**截断发生在尾部**（保留前 N 字节）。原文件 12397 字节时丢失的是末尾第 64–68 行（约 1411 字节）。

### 15.2 二次压缩：7231 → 6198 字符（−14%）

| 轮次 | 动作 | 字节 |
|---|---|---|
| 基线 | — | 12 397 |
| ① | 整节重写「前端约定」 | 11 819 |
| ② | 「前端约定」细节下沉 REFERENCE + 去冗余 | 11 010 |
| ③ | 合并「订阅动态推送」两条、去冗余括号 | 10 778 |
| ④ | 删 1 条已在 REFERENCE 归档的方法论 + 补回 `mockdemo` | **10 874** |

被删条目均先确认 REFERENCE 已有承接（`#定时任务` 抑制性 bug、`#空头承诺` 指标恒空四类根因、分包与体积节）。

### 15.3 🚨 新坑：脚本里模板字符串的 `\\r` 会被写入工具拆行

用 Write 写「一次性替换脚本」时，脚本内**模板字符串**含 `\\r`（用于匹配 `tr -cd '\r'`），落盘后该处被**插入换行**，后果：

- 脚本的 `OLD` 与被替换文件内容**不再相等** ⇒ 精确匹配 0 命中，静默失败；
- 若该脚本本身是「生成文件内容」的，会把**半行断裂**写进目标文件（本次 MEMORY.md 就出现过一条被拆成两行的条目）。

**对策（已固化）**：

1. 跨行模板串一律经 `norm = t => t.replace(/\r\n/g, '\n')` 后再比对；
2. 优先用**行区间替换**（`Array#splice`）而非长串匹配；
3. 需字面 `\r` 时用 `${String.fromCharCode(92)}r` 拼接，**不在模板串里出现 `\\r`**；
4. 写盘后必跑**异常行扫描**：非空行首字符 ∉ `{ '-', '#', '>' }` 即为断行残留。

## 十六、订阅中心·定时内容推送落地（2026-09-29）

> 需求原文：「在 `miniprogram/pages/subscribe/index` 页面中新增……支持订阅早餐音乐并按设定时间自动发送到群聊；支持订阅公众号文章和新闻并定期推送……说明入口、交互流程、可配置项以及与现有订阅逻辑的衔接方式，并明确实现思路与关键改动点。」
> 完整落地说明见 `docs/feature-content-push-20260929.md`，本节只记**决策依据**与**实测踩坑**。

### 16.1 核心决策：「何时推 / 推到哪」不是新功能

需求里"按设定时间自动发送"容易被读成一个新机制。**实测盘点后确认 `scheduled_tasks` 已完整具备**：`botAppId / targetGroups[] / targetC2C[] / hour / minute / weekdays[] / enabled / retryCount / lastRunKey / runCount / successCount / failCount`，且调度、重试、日志、开关一应俱全。

⇒ **只扩展 `source.type`，零新建集合**。若另建一套表，会立刻得到第二套「谁在什么时间发给谁」机制，两套口径必然分歧。

`source` 的扩展遵循既有**三件套统一范式**：`TASK_SRC_TYPES`（白名单）+ `_normTaskSource`（写入侧归一）+ `_taskSourceOf`（读取侧归一），**两侧必须同口径**（守卫 A 段锁死）。

### 16.2 内容源构建契约：把「推什么」从「发给谁」里解耦

统一产出 `{ targetId, groupId, kind, ok, text, media, error }`：

- `text` ＝ 纯文本档（媒体发不出时的兜底）
- `media` ＝ 可内嵌媒体档 `{ url, fileType, caption }`
- **`groupId` 与 `targetId` 同时携带** ⇒ 新旧 scheduler 都能取到正文（部署顺序防御）

投递统一走 `_taskDeliver`：媒体优先 → 成功补发 `caption` → 失败落回 `text`。

**最大收益**：api「▶ 立即执行」与 scheduler「到点执行」**共用同一构建实现 `_taskBuildContent`** ⇒ 彻底杜绝两条路径结果不一致。

### 16.3 🚨 双副本锁死（两云函数不互 require）

`qq-bot-api` 与 `qq-bot-scheduler` 各自持有一份 `_taskDeliver` 与一份「能否内嵌」判定。**不能靠注释提醒，必须用同一张用例表真跑比对**：

- 守卫 `C1b`：两份「能否内嵌」判定 **16 例**逐条同值
- 守卫 `C2b`：两份 `_taskDeliver` **10 例**行为一致（`vm` 真跑 + 假 sender 记录调用序列）
- 守卫 `C3`：无 `fileType: 4` 兜底

### 16.4 🚨 上游函数提取的坑：`Page` 方法提不出来 ⇒ 空集合假通过

守卫原用 `extractFn`（只认 `function NAME(`）抓页面方法（`Page({ _x() {} })`）⇒ 得到**空集合**，于是 `B2`/`B3` 变成**假通过**（0 项自然 0 失败）。

**修法**：新增 `extractMethod`（按 2 空格缩进 + `\n  }` 收尾定位），并加 `B0` 断言「**提取失败即判失败**」。
⚠️ **不能用花括号计数**定位函数体 —— 函数体含 `/\.([a-z]{1,5})$/` 正则字面量，`{}` 会提前收尾。

### 16.5 🚨 非文本源上限只数群 ⇒ 可被私聊绕过

初版上限判定 `tg.length > maxTg`（只看群）。**10 个私聊目标直接绕过** —— 而 `song` 源对私聊同样要单独上传音频流（重操作），成本与群一致。

**修法**：写入侧 / 构建侧 / 前端**三处统一为「群 + 私聊」总数**，守卫加 `B6c/B6d/B6e`。

### 16.6 🚨 守卫滞后于实现（本轮第二例）

新增 push 区块后，`verify-subscribe-flow.js#I2d`（全页 `<input>` 计数 ≤2）被污染 —— 它统计的是**整页**输入位，页面加了 6 个输入框自然超标。

**修法**：改为**按区块切片**统计（`kbSection` 用 `<view class="kb-card">`→`<!-- 订阅类型切换 -->` 切片），并新增 `I2e` 给 push 区块自己一个有界断言（`push-card`→`<!-- 已创建的定时推送 -->` 切片 ≤8）。

> 教训：**全页级断言在页面增长时必然误报**。凡是"数量类"守卫，一律**按区块切片**，不要对整页计数。

### 16.7 🚨 WXML 模板不支持方法调用

模板里没有 `indexOf / map / join` ⇒ 「周几选中态」「目标提示语」**必须**在 JS 预计算后 `setData`（`_weekOpts` / `_targetHint`）。守卫 D 段专门断言"模板无方法调用"。

### 16.8 能力边界：不做「按公众号抓取」

**微信没有公开的公众号文章列表接口。** 因此**不做**"订阅某号、有新文就推" —— 那要么依赖第三方付费接口，要么只能**伪造**「某号发了新文」，后者绝不可接受。

如实收敛为三档：**关键词订阅** + **热榜筛选**（微博热搜 → 知乎热榜，真实联网）+ **可选自建 RSS/Atom 聚合源**。边界在 UI `timeHint` 与推送正文中**双重明示**。

### 16.9 验证结果

| 项 | 结果 |
|---|---|
| 语法（`vm.Script`） | api / scheduler / subscribe·index / utils·api / daily-modules / tasks 全 OK |
| 守卫 | **26 / 26 EXIT 0**（含新增 `verify-content-push.js` **49 条**、修好的 `verify-subscribe-flow.js` **151 条**） |
| `prepublish-check` | **无阻塞项**；主包 **1.175 MB / 2 MB（58.7%）**、Σ 分包 1.954 MB、总计 3.129 MB / 20 MB |
| `wxss-check` | 67 文件 0 异常 |
| 行尾 | `api/index.js` 纯 CRLF（19114，裸 LF=0）；scheduler / miniprogram / scripts 全 LF |

### 16.10 部署注意（**两个云函数都要重传**）

`qq-bot-api` + `qq-bot-scheduler` 缺一不可（只传一个会出现"手动能发、定时不发"或反之）。三层部署防御：① `daily_report2/build_task` 保留兼容壳；② item 同时带 `groupId`/`targetId`；③ `text` 源不受新上限约束。

回滚：前端摘掉 `.push-card` / `.push-list` 两区块即可（上层订阅功能不受影响）；云函数重传上一版；**数据无需迁移** —— 旧版会把未知 `source` 当 `text` 处理，任务不崩。

---

## 后续变更（2026-09-29）：内置命令目录也搬出主包

> 🚨 本文前面关于「`utils/mock-builtin.js` 108.3 KB（主包）」的表格与「P1⑤ 回滚步骤」**已过期**。
> 变更原因：微信开发者工具「代码质量 → 主包 → JS文件」报 **未通过**：
> ```
> 主包内不应存在主包未使用的JS文件：data/task-templates.js、utils/mock-builtin.js
> ```

**根因**：这两个文件都只有**分包**在用，却住在主包里 —— 等于让所有用户下载他们用不到的东西：

| 文件 | 体积 | 真实消费方 | 处置 |
|---|---|---|---|
| `utils/mock-builtin.js` | 105.9 KB | `pages/commands/commands.js`、`mockdemo/mock-demo.js`（**两个不同分包**） | 各分包自带一份（逐字节一致） |
| `data/task-templates.js` | 3.1 KB | `pages/tasks/tasks.js`（唯一消费方） | 直接移入 `pages/tasks/` |

**为什么 mock-builtin 要两份、不能「一份共用」**：小程序**禁止分包互相引用**（同步 require 直接不行；
异步形式也要求对方分包已下载，而 commands 页的兜底是**同步**路径，不能接受「分包未下载」的失败态）。
⇒ `pages/commands/mock-builtin.js` + `mockdemo/mock-builtin.js`，由
`scripts/verify-mock-split.js#A2c/C1b` 双重锁死（逐字节 + 真跑输出比对）。
代价只有「总包 +105.9 KB」，而生产环境只下发「主包 + 用到的分包」⇒ **线上用户零额外成本**。

**效果**（`node scripts/prepublish-check.js`）：

| | 改造前 | 改造后 |
|---|---|---|
| 主包 | 1.194 MB | **1.088 MB**（-106 KB，占上限 54.4%） |
| Σ 分包 | 2.057 MB | 2.269 MB |
| 总计 | 3.251 MB | 3.357 MB |

**回滚**（与 P1⑤ 一起看）：两条 `git mv` 反向搬回（`pages/commands/mock-builtin.js` → `utils/`、
`pages/tasks/task-templates.js` → `data/`），删掉 `mockdemo/mock-builtin.js`，
再把 `commands.js` / `mock-demo.js` / `tasks.js` 三处 require 路径改回跨包形式。**无需数据迁移**。

**新增守卫**：`scripts/verify-main-package-js.js` —— 从主包入口（`app.js` + `app.json#pages` + 其
`usingComponents`）沿**静态 require** 做可达性 BFS，判定「主包内不存在主包用不到的 JS **模块**」。
口径与 devtools 对齐（分包 → 主包 的静态 require 不算；`require(x, cb, err)` 异步形式不算；
`packOptions.ignore` 的文件不参与）。⚠️ 组件 / 页面**入口**（有同名 `.wxml` 的 JS）不适用本条规则 ——
2026-09-29 实测：devtools 只点名了 2 个普通模块，4 个只被分包声明的组件（`components/*`）未报。
