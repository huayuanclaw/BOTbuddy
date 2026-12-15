# 在线黄历插件（ShowAPI 黄历 856 · 三接入点）

把万维易源 [ShowAPI 黄历API](https://www.showapi.com/apis/lunar-calendar-fortune-856) 的**全部三个接入点**真实返回映射成桌面端通用 `lunar/v1` 结构化结果：`/856-2` 黄历、`/856-3` 十二时辰吉时、`/856-4` 吉神凶煞。它复用 `recipe-showapi` / `news-showapi` / `health-showapi` / `dream-showapi` / `disease-showapi` / `hotsearch-showapi` / `poetry-showapi` / `number-fortune-showapi` / `horoscope-showapi` / `horoscope-pairing-showapi` 的 **同一份 AppKey 凭据**——ShowAPI 对 856 与 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 1617 / 872 的鉴权完全一致（都是 query 参数 `appKey`），所以「第三方 API Keys / 在线数据源」里填一次，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对十五者都能用。

> ⚠️ **民俗文化声明（务必知悉）**：黄历内容来源于网络，**仅供传统民俗文化参考，不构成任何择日、婚嫁、动土等决策建议；吉凶宜忌属民俗说法，请理性看待**。本插件在每条结果中固定附此声明（结果 `disclaimer` 字段与 `replyText` 末尾），这是诚实的责任提示，并非伪造的上游限制（上游 856 接口未声明「不得用于终端展示」）。

## 一、上游契约（来自官方 OpenAPI 3.0 文档，2026-11-10 逐字核实）

官方产品说明（`info.description`）：**「提供黄历信息，辅助您规划日常生活和重要事宜，例如选择吉日、避免冲煞。」**

| 项 | 值 |
|---|---|
| 服务地址 | `https://route.showapi.com` |
| 鉴权 | query 参数 `appKey`，`securitySchemes.AppKeyAuth` in=query；**不需要 appSecret / 签名**（与菜谱 1164、新闻 109 完全相同，故共用 `showapiAppKey`） |
| 系统包裹 | `showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`、`showapi_res_body` |
| `/856-2` 黄历 | 官方逐字「黄历查询API接入点，提供自1901年1月1日起至当前年份的时间范围查询服务。」`ymd` **必填且 `in: query`**（格式 `yyyyMMdd`）→ `showapi_res_body{ ret_code, nongli, zhishen, jieqi24, nayin, tszf, shengxiao, rulueli, xsyj, xingzuo, ganzhi, dizhi, pzbj, zhiri, msg, gongli, jsyq, ji, jieri, qixiang, chongsha, yi, wxcy }` |
| `/856-3` 吉时 | 官方逐字「吉时查询API接入点覆盖1901年1月1日至当前年份的时间范围，可查询该时段内的吉时信息。」`ymd` **必填且 `in: query`** → 12 时辰对象 `zi/chou/yin/mao/chen/si/wu/wei/shen/you/xu/hai`；官方只展开 `zi` 的 `{jixiong 吉凶, jishen 吉神, shijian 时间, xiongshen 凶神, shichong 时冲, shizhu 时柱}`，其余时辰官方仅标 `properties:{}` |
| `/856-4` 吉神凶煞 | 官方逐字「吉神凶煞查询API接入点，可查询从1901年1月1日至当前年份的数据。」`ymd` **必填且 `in: query`** → 31 个业务字段（月支 / 月七煞 / 犯太岁 / 二十八宿 / 财神 / 推荐吉时 / 太岁位 等）+ `ret_code` / `msg` |
| 计费 | 免费服务，注册后默认可调用；平台设有调用档次 / 频率限制，具体额度以控制台为准 |
| 更新 | 每年 1 月 1 日 - 1 月 3 日 9 点更新一次 |

> **口径更正（如实记录）**：v1.0.0 曾写「官方文档未逐字给出 856-3 / 856-4 响应字段结构，本插件**只声明**并接入 `/856-2` 主接入点」。2026-11-10 重新核实官方 `market/856.yaml` 后确认该结论**不成立**：官方逐字给出了三个接入点的参数、返回字段与时辰 / 吉神凶煞清单。v1.1.0 按官方逐字契约接入三接入点，**绝不编造**未声明字段；官方未展开的时辰字段按上游对象自身键原样展示，不补写官方未给的内容。
>
> 同时更正一处参数位置：v1.0.0 把 `ymd` 放进 POST 表单，官方三个接入点实际都标 `in: query`。主程序 `pluginRuntime.makeRequestJson` 已透传 `spec.query`，v1.1.0 改为 `query: { ymd }`，与 `appKey` 一起由主程序注入 URL。

真实联网探测（2026-11-10）：无 appKey 调 `/856-2`、用无效 appKey 带 `ymd=20260211` 真发，都会触发
`{"showapi_res_error":"appKey err","showapi_res_code":-1004,"showapi_fee_num":0,"showapi_res_body":{}}`。
因此**没有有效 AppKey 时拿不到任何真实黄历**；本插件缺凭据时不发请求，也绝不返回演示黄历。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（黄历 856 为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey（与菜谱大全等**同一份**凭据，二选一即可，两处读的是同一 `plugin_credentials`）：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。
   填好后点 **检查连通**：它真调 `1164-2`（菜谱分类接口）来验证这条 AppKey 是否有效——因为 856 与 1164 共用同一 AppKey，1164-2 通过即代表黄历 856 三个接入点也可用。
3. 确认 `lunar-showapi` 为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入黄历意图验证，例如 `查黄历`、`查黄历 2026-02-11`、`查吉时 明天`、`吉神凶煞 20260211`、`一日全览`。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。

## 三、QQ 触发用法（一级菜单 → 二级菜单）

### 3.1 前置条件（三件同时满足）
1. **已配置 ShowAPI AppKey**：在「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」或「插件中心 → 在线数据源」填入，与菜谱 1164 / 新闻 109 / 健康 90 / 解梦 1601 / 疾病 546 / 热搜 3628 / 诗词 1620 / 号码吉凶 1617 / 星座运势 872-1 / 星座配对 872-2 **共用同一字段**（填一次十五用）。
2. **机器人已绑定并登录**：QQ 网关能拿到 `ownerUserId` + `botAppId`，插件按 `{ownerUserId, botAppId}` 双键隔离凭据。
3. **插件已启用**：在插件中心停用，QQ 立即不再触发。

### 3.2 二级菜单（3 行 8 钮：3+3+2）

一级按钮 `📅 黄历查询` 的 `data` 由固定查询 `黄历` 改为 `黄历查询`，点击进 `MENU_CATEGORIES` 的同名二级菜单（软件端菜单唯一真源是 `server/src/data/menuCatalog.js`）：

| 行 | 按钮 → 发送内容 | 形态 |
|---|---|---|
| 1 | `⌨️ 输入日期` → `查黄历 ` / `⏰ 查吉时` → `查吉时 ` / `🌟 吉神凶煞` → `吉神凶煞 ` | 三个 `enter:false` 前缀：只填前缀，用户补任意日期后自己发送 |
| 2 | `📅 今日黄历` → `查黄历` / `🗓️ 一日全览` → `一日全览` / `🌕 明天黄历` → `查黄历 明天` | 固定入口（前两个真调上游，不是预设黄历） |
| 3 | `🎯 黄道吉日` → `黄道吉日` / `⬅️ 返回主菜单` → `帮助` | 自然语言入口 / 回帮助 |

**指令前缀刻意不用「黄历查询 」**：`replyCatalog._categoryCmd()` 会退化首词，真跑确认 `黄历查询 2026-02-11` 只会**再次打开本二级菜单**、不会查上游；`查黄历 ` / `查吉时 ` / `吉神凶煞 ` / `一日全览` 及带日期的指令真跑 `replyCatalog.resolve()` 全部返回 `null`，真正落到 `pluginMessage.resolve()` 插件链（与解梦 1601 / 诗词 1620 / 疾病 546 同一处理，不改核心回复层）。

### 3.3 触发语句对照表
| 你说的话 | 命中模式 | 调用接口 | 返回内容 |
|---|---|---|---|
| `查黄历` / `黄历` / `今日黄历` / `黄道吉日` | lunar | `POST /856-2`（`ymd`=今天，in query） | 公历 / 农历 / 干支 / 宜忌 / 冲煞 / 吉神凶神 / 彭祖百忌 等 |
| `查黄历 2026-02-11` / `20260211黄历` / `2026年2月11日黄历` | lunar | `POST /856-2`（`ymd`=解析值） | 该日黄历全部字段 |
| `查黄历 明天` / `查黄历 后天` / `查黄历 昨天` | lunar | `POST /856-2`（`ymd`=推算值） | 对应日黄历 |
| `查吉时 [日期]` / `吉时 [日期]` | jishi | `POST /856-3` | 12 时辰吉凶逐项展示 |
| `吉神凶煞 [日期]` / `查吉神 [日期]` / `吉神 [日期]` | shensha | `POST /856-4` | 官方 31 字段逐项展示，缺失项如实汇总 |
| `一日全览 [日期]` / `黄历全览 [日期]` | all | **依次真调 `/856-2` + `/856-3` + `/856-4`** | 三段合成一条回复 |

日期支持 `yyyyMMdd` / `yyyy-MM-dd` / `2026/2/11` / `2026年2月11日` / `3月8日` / `明天` / `后天` / `昨天` / `大后天`；不写日期用今天，非法或超范围日期由上游 `ret_code` 判定并逐字回原因。

> 认领规则：`claim()` 只认显式黄历意图（含「黄历 / 老黄历 / 万年历 / 黄道吉日 / 宜忌 / 择日 / 吉日 / 冲煞 / 通胜」等词，或 `查黄历` / `查吉时` / `吉神凶煞` / `一日全览` 四种显式前缀）；`你好`、`今天天气`、`红烧肉`、`静夜思`、`梦见蛇`、`高血压` 一律不认领，零外部请求。含「新闻 / 头条 / 菜谱 / 做法 / 健康 / 养生 / 解梦 / 疾病 / 诗词」的诉求让位给对应在线插件，互不抢认领。`lunar-showapi`（l）目录序在 `recipe-showapi`（r）之前，宽松认领的菜谱插件不会截胡。

### 3.4 返回形态与「不丢上游内容」
命中后，插件把上游结果映射成 `lunar/v1` 结构化内容，**由主程序以 Markdown 图文卡（msgType=markdown）下发**，原文包含：
- `/856-2`：公历 / 农历 / 生肖 / 星座 / 干支 / 纳音 / 值神值日 / 冲煞 /【宜】【忌】/ 吉神宜趋 / 凶神宜忌 / 彭祖百忌 / 胎神占方 / 五行穿衣 / 儒略历 / 地支；
- `/856-3`：12 时辰逐项展示，官方展开的 `zi` 六字段按官方中文名标注，其余时辰按上游对象自身键原样展示；
- `/856-4`：官方 31 字段逐项展示，缺失项汇总为「（上游未提供：…）」；
- **未识别的上游 key 一律原样保留**：`/856-2` 进 `lunarExtraLines`、`/856-4` 进 `shenshaExtraLines`，`/856-3` 的未知时辰键进 `hourExtraKeys`；不编造中文名、不丢内容；
- 末尾固定附 **民俗文化声明**：「黄历内容来源于 ShowAPI 网络数据，仅供传统民俗文化参考……」。

长回复按 QQ 单条 1800 上限截取时只截中间正文，末尾三行（空行 / 来源 / 民俗免责声明）原样保留并如实标注，**另预留 64 字符给 `pluginMessage.format()` 的 label**，保证经过 QQ 桥接层二次格式化后来源与免责声明仍完整。

### 3.5 缺凭据 / 失败的真实表现（不编造）
- **未填 AppKey** → 机器人如实回复「尚未配置在线数据源凭据，请到插件中心保存 AppKey 后再查询」，**零编造黄历**；
- **AppKey 无效（上游 -1004）** → 逐字回 `appKey err`；
- **非法 / 超范围日期** → 回「黄历查询失败：（上游 msg / remark）（支持 1901-01-01 起的日期，格式 yyyyMMdd）」；
- **一日全览任一条路径失败** → 整条如实回失败原因，不返回半截内容，也不把失败的段落编造成「上游未提供」；
- **网络超时 / 结构异常** → 逐字回原因，绝不静默放行把闲聊变成「插件查询失败」（因为认领本就基于显式意图）。

### 3.6 真实链路冒烟证据（2026-11-10）
直接 `require` 生产代码（`pluginMessage.resolve`，与 `qqGateway.js` 的调用完全一致），用桩 http 模拟 ShowAPI 三路径返回：
```
【QQ 消息「查黄历 2026-02-11」】claimed = true | source = plugin:lunar-showapi | markdown = true
  真调 /856-2，query.ymd=20260211 且 form={}（ymd 不再放表单）
【QQ 消息「查吉时 明天」】真调 /856-3，12 时辰逐项展示
【QQ 消息「吉神凶煞 20260211」】真调 /856-4，31 字段 + 未识别 key 原样保留
【QQ 消息「一日全览 2026-02-11」】真调 /856-2 → /856-3 → /856-4，三段合成
【QQ 消息「你好」】claimed = false（零外部请求）
```
（无真实 AppKey，未做真实联网联调；守卫 `verify-plugin-lunar-upgrade.js` 的 B 段用本机 http server 做真往返、E 段覆盖两级菜单与 QQ 桥接链路。）

## 四、字段映射与「不编造」口径

| lunar/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `gongli` / `nongli` / `rulueli` / `dizhi` | 856-2 `gongli` / `nongli` / `rulueli` / `dizhi` | 标「-」 |
| `shengxiao` / `xingzuo` / `ganzhi` / `nayin` | 856-2 同名字段 | 标「-」 |
| `zhishen` / `zhiri` / `chongsha` / `yi` / `ji` | 856-2 同名字段 | 标「-」 |
| `jsyq` / `xsyj` / `pzbj` / `tszf` / `wxcy` | 856-2 吉神宜趋 / 凶神宜忌 / 彭祖百忌 / 胎神占方 / 五行穿衣 | 标「-」 |
| `jieri` / `jieqi24` / `qixiang` | 856-2 同名字段 | 无则省略该行 |
| `lunar` / `hours` / `shensha` | 三接入点的结构化对象 | 该模式未调用则不下发 |
| `lunarExtraLines` / `hourExtraKeys` / `shenshaExtraLines` | 上游未在官方 YAML 声明的 key | 空数组，绝不补写 |
| `shenshaMissing` | 856-4 缺失的官方字段中文名 | 空数组 |
| `disclaimer` | 固定民俗文化声明文本 | — |
| `sources` | 真实调用路径（每个接入点一条）+ 官方文档 | 逐条标明「内容来源于网络，仅供传统民俗文化参考」 |

0 命中 / 缺凭据 / 上游错误 / 非法日期一律逐字回，不编演示黄历；图片恒不展示（856 三个接入点无图，QQ Markdown 也不接受内联图）。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `LUNAR_INPUT_EMPTY` / `LUNAR_INPUT_TOO_LONG` | 未输入黄历指令 / 超过 60 字 |
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `LUNAR_DATE_INVALID` | `ret_code != 0`，回上游 `msg / remark`（多为非法 / 超范围日期） |
| `LUNAR_REQUEST_ERROR` / `LUNAR_DATA_INVALID` | 请求异常 / 上游返回结构异常 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码，但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定（`allowPaths` 为 `/856-2` / `/856-3` / `/856-4` 三条），插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。一日全览会串发三条路径，耗时相应增加。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/lunar-showapi/` 目录）即卸载，随后重新扫描刷新。
- 与 `recipe-showapi` / `news-showapi` 等的关系：十五者共用 AppKey，但各自独立声明 `network.allowPaths`（菜谱 1164-x / 新闻 109-x / 健康 90-x / 解梦 1601-x / 疾病 546-x / 热搜 3628-1 / 诗词 1620-x / 黄历 856-2~4 / 号码吉凶 1617-1~5 / 星座运势 872-1 / 星座配对 872-2），互不影响；QQ 里谁先认领谁处理，未认领的会按 `decline` 规则放行给后续插件或 AI。
- 未用真实 AppKey 联调；守卫用假库 + 桩 / 本机真实 HTTP server 往返断言解析、认领、合规与不编造行为本身。
