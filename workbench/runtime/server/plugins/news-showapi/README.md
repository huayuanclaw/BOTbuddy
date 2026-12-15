# 在线新闻插件（ShowAPI 新闻 109 · 四接入点）

把万维易源 [ShowAPI 新闻API](https://www.showapi.com/apis/news-channels-109) 的真实返回映射成桌面端通用 `news/v1` 结构化新闻。它复用 `recipe-showapi` 的 **同一份 AppKey 凭据**——ShowAPI 对 109 与 1164 的鉴权完全一致（都是 query 参数 `appKey`），所以「第三方 API Keys / 在线数据源」里填一次，菜谱与新闻都能用。

> 官方口径（逐字）：「**多频道新闻接口，提供新闻频道查询、关键词检索、发布时间检索和热搜榜单四大核心能力。数据约每5-10分钟刷新一次。仅供内部数据分析、统计及机器学习使用，不得用于终端展示。版权问题请联系新闻发布者。**」

> ⚠️ **合规边界（务必知悉）**：ShowAPI 109 的 OpenAPI 文档明确声明「**仅供内部数据分析、统计及机器学习使用，不得用于终端展示**」。本插件如实标注这一限制（结果 `compliance` 字段与 `replyText` 末尾均写明），**不伪造合规能力**；在 QQ 等面向终端用户的场景对外展示前，请自行评估版权与当地合规要求。

## 一、上游契约（来自官方 OpenAPI 文档，逐字核对）

| 项 | 值 |
|---|---|
| 服务地址 | `https://route.showapi.com` |
| ① 新闻频道查询 | `POST /109-34`（无业务参数）→ `showapi_res_body{ totalNum, ret_code, channelList:[{channelId, name}] }` |
| ② 新闻查询接口 | `POST /109-35`（`title` 模糊 / `channelId` 精确 / `channelName` 模糊 / `id` / `page` / `maxResult` 20-100） |
| ③ 用发布时间检索新闻 | `POST /109-36`（`beginTime` / `endTime` 格式 `yyyy-MM-dd HH:mm:ss`、`title` 模糊、`channelId`、`channelName` **必须精确匹配**、`page`、`maxResult`） |
| ④ 热搜新闻 | `POST /109-37`（无业务参数）→ `showapi_res_body{ ret_code, top:[{link, top}], hot:[{hot_research, desc, link}] }` |
| 检索返回体 | /109-35 与 /109-36 同为 `showapi_res_body{ ret_code, remark?, pagebean{ allNum, allPages, currentPage, maxResult, contentlist:[{title, link, pubDate, source, channelId, channelName, id, desc}] } }` |
| 鉴权 | query 参数 `appKey`，`securitySchemes.AppKeyAuth` in=query；**不需要 appSecret / 签名**（与菜谱大全 1164 完全相同，故共用 `showapiAppKey` 凭据） |
| 系统包裹 | `showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`、`showapi_res_body` |
| 时间默认值 | `beginTime` 不传 = 当日 0 点；`endTime` 不传 = 当前时间（上游默认，本插件不编造） |
| 计费 | 免费服务，注册后默认可调用；平台设有调用档次 / 频率限制，具体额度以控制台为准 |
| 更新 / 范围 | 新闻约每 5-10 分钟刷新、热搜约每 8 小时刷新；**只能查询最近 15 天的新闻**（官方口径，不伪造可查范围） |

**两个接入点的官方差异（如实处理）**：/109-35 的 `channelName`「可模糊匹配」，/109-36 的 `channelName`「**必须精确匹配**」。因此时间检索模式默认只传 `title` / `channelId` / `beginTime` / `endTime` / `page` / `maxResult`，**不用模糊文本拼 `channelName`**；只有插件中心的对象入参显式给出 `channelName` 才会带上，避免把模糊词塞给上游造成误报 0 命中。

真实联网探测（2026-11-09）：无 appKey 调 `109-34`、用无效 appKey 带 `title=测试` 表单真发 `109-35`，两次都返回
`{"showapi_res_error":"appKey err","showapi_res_code":-1004,"showapi_fee_num":0,"showapi_res_body":{}}`。
因此**没有有效 AppKey 时拿不到任何真实新闻**；本插件缺凭据时不发请求，也绝不返回演示新闻。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（新闻 109 为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey（与菜谱大全**同一份**凭据，二选一即可，两处读的是同一 `plugin_credentials`）：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。
   填好后点 **检查连通**：它真调 `1164-2`（菜谱分类接口）来验证这条 AppKey 是否有效——因为 109 与 1164 共用同一 AppKey，1164-2 通过即代表新闻 109 四个接入点也可用。
3. 确认 `news-showapi` 为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入新闻意图验证，例如 `查新闻 科技`、`新闻频道`、`新闻时间 2026-11-01 科技`、`新闻榜`。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。

## 三、QQ 里怎么触发（一级菜单 → 二级菜单）

### 3.1 前置条件（三件同时满足）
1. **已配置 ShowAPI AppKey**：在「AI 助手 → 第三方 API Keys」或「插件中心 → 在线数据源」填入，与菜谱 1164 **共用同一字段**（填一次十五用）。
2. **机器人已绑定并登录**：QQ 网关能拿到 `ownerUserId` + `botAppId`，插件按 `{ownerUserId, botAppId}` 双键隔离凭据。
3. **插件已启用**：在插件中心停用后，QQ 立即不再触发。

### 3.2 一级菜单点进去是二级菜单

一级按钮 `📰 新闻头条` **不再直接发固定示例新闻**「今日科技新闻」，点击后进入 `MENU_CATEGORIES` 的同名二级菜单（软件端菜单唯一真源 `server/src/data/menuCatalog.js`），提供四大核心能力入口（4 行 10 钮：3+3+3+1，末行返回主菜单）：

| 二级按钮 | data | 作用 |
|---|---|---|
| `⌨️ 输入关键词` | `查新闻 `，`enter:false` | 只把前缀填进输入框，用户补上**任意关键词**后自己发送 → 真调 /109-35 |
| `📺 新闻频道` | `新闻频道` | 真调 /109-34 取上游真实频道列表（不内置频道词表） |
| `🕐 按时间检索` | `新闻时间 `，`enter:false` | 用户补日期 / 关键词后发送 → 真调 /109-36 |
| `🔥 热搜榜单` | `新闻榜` | 真调 /109-37 取置顶 + 全网热搜词 |
| `💻 科技` / `💰 财经` / `🌍 国际` / `⚽ 体育` / `🔬 科普` | `科技新闻` 等 | 只是**检索词**，结果全部来自上游，不是预设新闻 |

> 为什么前缀是 `查新闻 ` 而不是 `新闻 `：静态命令库里有一条 `n:"新闻"` 的旧占位命令（别名含「热搜 / 热点」），`matchCommand` 会退化首词，发 `新闻 科技` 会被截胡成「暂时无法获取新闻数据」。`查新闻 科技` / `科技新闻` / `新闻时间 …` / `新闻频道` / `新闻榜` 都不落在静态命令首词上，能真正走到 `pluginMessage.resolve()` 的插件链。
>
> 为什么热搜按钮发 `新闻榜` 而不是 `热搜`：`hotsearch-showapi`（ShowAPI 3628）目录名排在 `news-showapi` 前，会优先认领「热搜」家族词；`新闻榜` 只含「榜」、不含热搜词，明确落到本插件的 /109-37。发 `热搜` 仍按既有路由优先由 3628 接管，停用它才降级到本插件。

### 3.3 触发语句对照表
| 你说的话 | 命中模式 | 调用接口 | 返回内容 |
|---|---|---|---|
| `查新闻 科技` / `科技新闻` / `国际新闻` | query | `/109-35` | 相关新闻条目（标题·来源·发布时间·频道·链接） |
| `新闻频道` / `频道列表` / `有哪些栏目` | channels | `/109-34` | 全部新闻频道清单 |
| `新闻时间 2026-11-01 2026-11-10 科技` | time | `/109-36` | 该时间段内标题含「科技」的新闻 |
| `新闻时间 2026-11-01 科技` | time | `/109-36` | 该日 00:00:00 ~ 23:59:59 的新闻 |
| `新闻时间 科技` / `新闻时间` | time | `/109-36` | 不传时间参数，上游按默认「当日 0 点 ~ 当前时间」检索，并如实标注 |
| `新闻榜` / `新闻头条榜` | hot | `/109-37` | 置顶话题 + 热搜词条 |
| `新闻` / `有什么新闻`（无具体词） | hot（降级） | `/109-37` | 热搜头条 |
| `查新闻 科技 第2页` / `新闻时间 科技 page=2` | query / time | 对应接口 | 真分页（页码来自用户指令，总页数来自上游 `pagebean`） |

> 认领规则：`claim()` 只认含「新闻 / 头条 / 热搜 / 热点 / 资讯」且伴有查询 / 列举动词、或以其为前缀 / 后缀的**显式意图**；`你好`、`今天天气`、`红烧肉`、`帮我写代码` 一律不认领，零外部请求，继续走既有命令与 AI。

### 3.4 发布时间检索的「不编造」口径
- 用户给日期 `2026-11-01` → 只做**格式补全**成 `2026-11-01 00:00:00`（单日结束为 `23:59:59`），不推算任何用户没给的时间；
- 用户给两个日期 → 依次为 `beginTime` / `endTime`，其余词当 `title`；
- 用户不给日期 → **一个时间参数都不传**，让上游按官方默认「当日 0 点 ~ 当前时间」检索，`timeRange.note` 与回复头行都如实写明；
- 日期格式写成 `2026/11/01` 这类无法识别的形式 → 如实回 `NEWS_TIME_INVALID`，而不是悄悄忽略；
- 上游只能查最近 15 天，回复里如实标注，不伪造可查范围。

### 3.5 返回形态与失败表现
命中后映射成 `news/v1` 结构化内容，**由主程序以 Markdown 图文卡（msgType=markdown）下发**，原文包含标题、来源、发布时间、可点击链接（上游给 `link` 才给，绝不编造公网链接）、合规声明。时间模式额外带 `timeRange` 与 `pagination`。

- **未填 AppKey** → 如实回复「尚未配置在线数据源凭据」，**零编造新闻**；
- **AppKey 无效（上游 -1004）** → 逐字回 `appKey err`；
- **0 命中** → 回「ShowAPI 未检索到…（上游返回 0 条）」/「ShowAPI 未检索到该时间段的任何新闻」；
- **网络超时 / 结构异常** → 逐字回原因，不静默放行把闲聊变成「插件查询失败」。

## 四、字段映射与「不编造」口径

| news/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `mode` | 意图分派（channels / query / time / hot） | — |
| `items[].type` | 频道 / 文章 / 头条 / 热搜 四类，逐字对应 | — |
| `items[].title` | 频道 `name` / 热搜 `top`·`hot_research` / 文章 `title` | 缺则标「上游未提供标题」 |
| `items[].source` / `pubDate` / `channelName` | 文章 `source` / `pubDate` / `channelName` | 空字符串（前端如实显示「—」） |
| `items[].link` | 文章 / 热搜 `link` | 缺则空串，绝不编造公网链接 |
| `timeRange.beginTime` / `endTime` | 用户显式给的日期 / 时间，或对象入参 | 不传 = 上游默认，标注在 `timeRange.note` |
| `pagination.page` / `allPages` / `allNum` | 用户指令的页码 + 上游 `pagebean` | 不编造分页数字 |
| `total` | `totalNum`（频道）/ `allNum`（检索）/ 条目数（热搜） | — |
| `compliance` | 固定合规声明文本 | — |
| `sources` | 真实调用路径（含 `/109-36`）+ 官方文档 | 逐条标明「数据来源于网络，版权归原作者，仅供参考」 |

0 命中 / 缺凭据 / 上游错误一律逐字回，不编演示新闻。

## 四·补、QQ 图文卡片（2026-11-12）

| 用户诉求 | 实现方式 |
|---|---|
| 不显示链接 | `replyText` 每条标题写成 `[标题](原文链接)`，QQ `msg_type=2` Markdown 渲染成蓝色可点文字；链接缺失 / 非法时退回纯文字，绝不留死链 |
| 点击跳原文 | 标题本身即超链接，不再另发「链接：」行，也不显示裸 URL |
| 出现卡片图片 | 官方 109 返回字段**无图片** ⇒ 由主程序 `server/src/newsCover.js` 从**原文页面自己的 `og:image` / `twitter:image`** 解析真实公网 https 图源，插到正文最前并带显式尺寸 `![封面 #480px #300px](…)`；上游若真给了图片字段，逐字映射到 `items[].image` 优先使用，免一次外网请求 |
| 抓不到图 | **如实无图降级**，绝不编造图源、绝不返回占位图 URL、绝不用本地 `assets/` dataUrl（QQ Markdown 不接受内联） |
| 安全边界 | 封面解析带 SSRF 防护（拒回环 / 私有段 / 链路本地 / 云元数据 / userinfo / 非标准端口 / 重定向到内网）、2.5s 超时、128KB 上限、只扫 `<head>` |
| 长度 | 正文按「整行」预算列条目，尾部来源与合规声明完整保留；桥接层按整行截断，绝不切出半截 `](` 导致整条 Markdown 发送失败 |

`manifest.output.cardCover = true` 是唯一启用开关（主程序 `pluginMessage.js` 读取）。`health-showapi` 因上游 90 明确「图片（无）」**不声明**，如实标注无图源，绝不编造。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `NEWS_INPUT_EMPTY` / `NEWS_INPUT_TOO_LONG` | 未输入关键词 / 超过 64 字 |
| `NEWS_TIME_INVALID` | 时间格式无法识别，须用 `yyyy-MM-dd` 或 `yyyy-MM-dd HH:mm:ss` |
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `SHOWAPI_BUSINESS` | `ret_code != 0`，回上游 `msg / remark` |
| `NEWS_NO_CHANNELS` / `NEWS_NO_HOT` / `NEWS_NOT_FOUND` / `NEWS_TIME_NOT_FOUND` | 上游对应接入点返回 0 条 |
| `NEWS_DATA_INVALID` | 上游返回结构异常 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码，但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定，插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/news-showapi/` 目录）即卸载，随后重新扫描刷新。
- 与 `recipe-showapi` 的关系：两者共用 AppKey，但各自独立声明 `network.allowPaths`（菜谱 1164-x / 新闻 109-x），互不影响；QQ 里谁先认领谁处理，未认领的会按 `decline` 规则放行给后续插件或 AI。
- **未跑 Electron 真机、未发真实 QQ、未用有效 AppKey 真实联网联调**；四个接入点的字段口径来自官方 OpenAPI 文档，本机守卫用 http server 桩做真实往返，填 Key 后在 QQ 实测即见真实新闻。

## 七、实机「没有显示图片卡片」修复（2026-11-12 第 36 轮）

用户实机发「财经新闻」：标题已是蓝色可点链接，但顶部无封面；第 3 条吐出
`3. <img src="https://static.pedaily.cn/head/css/ima`。两个真实根因：

| 根因 | 修复 |
|---|---|
| `resolveCoverImage` 旧版**只试第一条原文链接**；实测中文新闻站并非每条文章页都写 `og:image`（澎湃文章页有、部分门户没有）⇒ 第一条无图就整条消息无图 | 按展示顺序取**前 3 条真实链接并行解析**、按序取第一个成功；候选去重、上限 3、内网 / 非 http(s) 直接挡掉；上游 `items[].image` 仍优先（零外网请求） |
| 上游偶发把整段 HTML 塞进 `title` / `desc`，`mdSafe` 旧版只转义 Markdown 元字符 ⇒ `<img src>` 漏出、被 `slice(0,48)` 切成半截、标签内 URL 被 QQ 染蓝 | 三个 `-showapi` 插件统一 `plainText()`：先解实体再去标签（防 `&lt;img&gt;` 绕过），结构化 `items` 与回复正文一起清洗；清洗后为空 ⇒ 标题如实降级「（上游未提供标题）」，绝不显示半截 HTML |

同时 `newsCover.metaImage` 扩展四类真实页面声明：`itemprop="image"`、
`<link rel="image_src">`、head 内 JSON-LD `"image"`、无引号 `content=`，并把
「无 `</head>` 的残页」截断到 `<body>` 之前，绝不把正文里的假 `og:image` 当封面。

**真实联网验证**（用户机器，非桩）：`https://www.thepaper.cn/newsDetail_forward_34458812`
→ 399ms 拿到 `og:image=https://imgpai.thepaper.cn/client/focusNewsSmall.png`
→ `![封面 #480px #300px](…)` 正确插在标题前。ShowAPI 接口本身仍未用有效 AppKey 联调。

`pluginMessage` 现在返回内部 `coverReason`（只记原因短语，不含 URL / AppKey），
`qqGateway` 写一行「图文卡封面 已出图 / 无图降级 · REASON」日志，实机「为什么没图」可直接查。
守卫：`scripts/verify-news-card-cover.js`（32/0，6 组变异翻红）。
