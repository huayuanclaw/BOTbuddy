# 公众号订阅 · 小程序完整流程四页升级说明

> 目标：把「搜索公众号 → 选群/频道 → 管理订阅 → 每日汇总推送」的完整流程落到本项目现有架构上。
> 状态：**已完成并上线**（云端已部署且逐字节校验一致；小程序代码已提交，待开发者工具上传）。
> 提交：根仓 `de93a7c` / `f360e75`，小程序仓 `0bd7981` / `afb8d3f`。

---

## 一、通读结论（升级前现状）

| 层 | 现状 | 约束 |
|---|---|---|
| 云函数 | `qq-bot-api`（`wx-server-sdk@2.6.3`，**超时 25s**），订阅相关路由全部是 `subscribe/*` | 不新建云函数、不新建集合 |
| 数据 | 订阅源集合 `subscribe_sources`；归属按 `botAppId` 单键；状态挂**订阅记录本身**（`pendingItems` / `digest` / `digestHour` / `digestTpl` / `lastPushedItemId`） | 禁新建 `wechatSubscriptions` / `pendingArticles` / `digestConfigs` |
| 推送目标 | `pushTargetType/Id/Label` 三字段 + `_subTarget()` 归一化（群回退 `groupId`）；可推子频道 `PUSHABLE=[0,10007]` | 前端只放可推类型 |
| 小程序 | 分包 `pages/subscribe`（root 即分包根）；**CommonJS `require`**（非 ESM `import`）；`utils/api.js` 统一 `req.call`；深色主题；wxss 只能**页面级复刻**，类名带页面前缀 | 沿用现有风格 |
| 行尾 | `cloudfunctions` CRLF / `miniprogram` 全 LF | 判据 `git ls-files --eol` |

参考实现里 3 处与上述约束冲突（新建 3 个集合 + 新建 `subscribe` 云函数 + WXML 过滤器），落地时**全部改掉**，详见第三节。

---

## 二、改动清单与升级原因

### A. 小程序（新增 19 文件，改 3 文件）

| # | 文件 | 改动 | 升级原因 |
|---|---|---|---|
| A1 | `pages/subscribe/wechat/index/`（js/wxml/wxss/json，247+90+24+4 行） | 管理主页：群/子频道目标切换、本目标公众号列表、启停 / 立即检查 / 删除、**⚙️ 文章源设置**（唯一写入口）、跳搜索/添加 | 参考稿只支持群；本项目支持「群 + 子频道」两类目标，目标选择必须走统一加载器 |
| A2 | `pages/subscribe/wechat/search/`（98+62+44+4） | 搜索页：关键词搜号（走自建文章服务）、热门词、已订阅标记 → 带参跳 add | 与参考稿一致；已订阅标记改为云端 `subscribe/list` 比对，不依赖本地缓存 |
| A3 | `pages/subscribe/wechat/add/`（144+67+8+4） | 添加页：名称 + fakeid/RSS 地址（自动提示走哪条路）、推送目标、**每日汇总开关 + 时刻（6/8/12/18/20/22）+ 6 种模板** | 参考稿的 template 独立页合并进来（见差异 D4），避免为一个下拉多建一页 |
| A4 | `pages/subscribe/wechat/detail/`（208+100+26+4） | 详情页：状态回显、待发队列、汇总配置一次保存、**预览 / 拉真实最新 / 立即推送汇总**、立即检查、删除 | 参考稿的 `stats`/`recentArticles` 依赖 `pendingArticles` 集合，本项目改为读订阅记录上的 `pendingItems` |
| A5 | `pages/subscribe/wechat/common.wxss` | 共享样式（243 行），类名统一 `wmp-` 前缀 | 小程序 CSS 只能页面级复刻 ⇒ 共享部分必须带页面前缀，防止跨页污染 |
| A6 | `pages/subscribe/utils/targets.js`（64） | 群 + 可推子频道统一加载器（`PUSHABLE=[0,10007]`） | 目标形态两套，各自拼字段易漏；收敛为单一真源 |
| A7 | `pages/subscribe/utils/digest-tpls.js`（30） | 6 模板 + 6 时刻常量 | 与云端 `SUB_DIGEST_TPLS` / `SUB_DIGEST_HOURS` 同口径，避免前端新增模板而云端不认 |
| A8 | `app.json` | 注册 `wechat/index`、`wechat/search`、`wechat/add`、`wechat/detail` 四页 | 分包页面必须显式注册 |
| A9 | `pages/subscribe/index/index.{js,wxml}` | 新增入口「📰 公众号订阅（完整流程）」`goWechatFlow`，沿用当前目标 | 不干扰既有 B站/微博订阅逻辑 |
| A10 | `utils/api.js` | 补 `detail` / `checkNow` / `digestSendNow` / `digestCfgSet` 四个封装 | 参考稿的 `wechatList/wechatAdd/...` 是**新云函数**的 action 名，本项目复用既有 `subscribe/*` |
| A11 | `wechat/index/index.js`、`wechat/search/index.js` | 跳转由相对路径改**绝对路径** `/pages/subscribe/wechat/...` | 分包内相对 url 基准与页面层级不一致，实测会跳错（本次验证中修） |

### B. 云端 `cloudfunctions/qq-bot-api/index.js`（+327 行，已部署）

| # | 改动 | 升级原因 |
|---|---|---|
| B1 | 新增路由 `subscribe/detail` | 详情页需要「一条订阅的完整状态」：回显 + 待发队列 + 汇总配置 + 源形态（RSS / 自建服务） |
| B2 | 新增路由 `subscribe/check_now` | 手动触发**刻意不受 30 分钟降频**；无基线只建基线（防刚订阅被历史文章刷屏）；汇总模式入队+推游标，非汇总立刻发 |
| B3 | 新增路由 `subscribe/digest_send_now` | 立即推送汇总：队列空则现场真抓（`from=live`），发完清队 + 写 `pendingDigestDate` |
| B4 | 新增路由 `subscribe/digest_cfg_set` | `digest` / `digestHour`（白名单校验）/ `digestTpl` 一次保存 + **回读确认**（`where().update()` 命中 0 条不报错） |
| B5 | 新增判权 helper `_subOwned(event, id)` | 铁律：判权不得跨函数传递 ⇒ 只传身份原料，**归属必须服务端查库**比对 `botAppId` |
| B6 | 🚨 抽出 `_subDeliverOne` 作为**订阅推送唯一出口**（群三级降级 + 频道按子频道 type 分派），`push_scan` 改为调用它 | 保证「手动发的 / 立即推送的 / 到点扫的」走同一条降级链，不会三处漂移 |
| B7 | 路由表注册 4 个新 case | — |

### C. 守卫 / 体检

| # | 改动 | 原因 |
|---|---|---|
| C1 | 新增 `scripts/verify-subscribe-wechat-pages.js`（**100 条断言**，已挂进 `prepublish-check.js#GUIDES`） | 页面注册/文件齐备、禁新建集合、`_subDeliverOne` 双调用点、模板键跨端一致、wxml 方法存在 + wxss 类有定义、input 等高、LF、跳转绝对路径 |
| C2 | 修 `verify-subscribe-push.js`（缺 `_subBrand`/`_isHttpUrl`/`_chanTitleOf` 注入直接 ReferenceError；A1b 调用点数；C9c/D7/D15c 随实现变化） | 这 3 个守卫长期假红/崩溃（不在 GUIDES 里没人跑），借本次一起修 |
| C3 | 修 `verify-subscribe-channel-target.js`（`scanCode` 需并上 `_subDeliverOne`） | 同上 |

---

## 三、与参考实现的差异（必须知情）

| # | 参考实现 | 本项目落地 | 原因 |
|---|---|---|---|
| D1 | 新建集合 `wechatSubscriptions` / `pendingArticles` / `digestConfigs` | 全部不建；状态挂在订阅记录上 | 项目铁律：只扩 `type`，禁新建集合 |
| D2 | 新建云函数 `subscribe` | 复用 `qq-bot-api` 的 `subscribe/*` 路由 | 三云函数分工已定，新增函数会分散判权与超时预算 |
| D3 | WXML 用 `{{x \| formatTime}}` 过滤器 | 时间/状态文案**服务端算好**再回显 | WXML 不支持过滤器，写了会直接渲染失败 |
| D4 | 独立 `wechat/template` 页选模板 | 模板并入 add（新建时选）+ detail（随时改并预览） | 少一页跳转，且与「预览必须走同一条渲染函数」的铁律一致 |
| D5 | `wechat/history` 推送历史页 | **未做** | 无独立历史数据源，做出来只能是空壳；如需请明确存哪里 |
| D6 | 浅色配色 `#f5f6fa` / `#6c5ce7` | 沿用项目深色主题 | 与订阅中心其它页视觉一致 |

---

## 四、验证证据

| 项 | 结果 |
|---|---|
| 新守卫 `verify-subscribe-wechat-pages.js` | **100 条断言，失败 0** |
| `prepublish-check.js` 全量 GUIDES | **33 个守卫逐个跑，失败 0** |
| 部署后 `tcb fn code download` + `cmp` + `md5` | 一致，`b02c3690e1f04d7e66bedeeda5cf804b`（本次再次复验仍一致） |
| 线上正向冒烟 `subscribe/detail`（真实订阅 `ea7765a5…`） | `code:0`：`pushCount:42`、`digestTpl:"plain"`、`sourceKind:"bilibili"`、`pending:[]` ✅ |
| 线上负向冒烟 4 个新路由（不存在 id） | 均返回「订阅不存在或已被删除」；未注册 action 返回「未知 action」——可区分 ✅ |
| 行尾 | 19 个新文件全 LF；`qq-bot-api/index.js` 全 CRLF |

---

## 五、需要你手动确认 / 处理的兼容性风险点

1. 🚨 **自建文章服务未部署** ⇒ 搜索公众号走不通。需确认服务地址与 token（token 只走 Header），填在管理主页「⚙️ 文章源设置」；在此之前只能用 **RSS 地址手动添加**。
2. 🚨 **微信登录态约 4 天过期**（fakeid 路线的固有风险）⇒ 到期后所有 fakeid 订阅会集体抓取失败，页面会如实显示原因而不是「没有更新」。RSS 路线无此问题。
3. ⚠️ **QQ 主动消息限频**：≤20 条/天/子频道、每 guild 每天 ≤2 子频道、需过安全审核。四页支持「群 + 子频道」多选目标，用量会被放大，请先估量。
4. ⚠️ **flex `gap` 兼容性**：新样式用了 `gap`（与项目现有 53 个页面一致）；旧 Android WebView（Chromium < 84）可能间距塌陷。你若覆盖低版本机型，我可改成 margin 写法。
5. ⚠️ **小程序需重新上传**：代码只在本地两个仓库，开发者工具需重新编译上传体验版才能看到这四页。
6. ⚠️ **`digestHour` 白名单 = 6/8/12/18/20/22**：旧记录的 `0` 不在白名单，保存时会被服务端规整。「关闭汇总」请用 `digest:false`，不要靠 `hour=0`。
7. ⚠️ **分包配置**：四页在 `pages/subscribe` 分包内，未改 `packOptions.ignore` 与 `preloadRule`；若你后续调整分包，需复跑 `require-path-check.js`。
8. 🧹 **临时目录需手动删除**：`.tmp_dl_wechat/`、`.tmp_dl_wechat2/`（已 gitignore，删除被安全策略拦下，请手动清）。
9. 📌 **未端到端**：`detail` 的汇总模板真实队列预览、`check_now` 的真实推文链路，因线上暂无 `wechatMp` 订阅未能实跑（B站/微博源的正向链路已验证）。建议先加一个 RSS 源订阅跑一遍。
