# 在线星座运势插件（ShowAPI 星座运势查询 872-1）

把万维易源 [ShowAPI 星座运势查询](https://www.showapi.com/apis/horoscope-query-872-1) 的真实返回映射成桌面端通用 `horoscope/v1` 结构化结果。它复用 `recipe-showapi` / `news-showapi` / `health-showapi` / `dream-showapi` / `disease-showapi` / `hotsearch-showapi` / `poetry-showapi` / `lunar-showapi` / `number-fortune-showapi` / `horoscope-pairing-showapi` 的 **同一份 AppKey 凭据**——ShowAPI 对 872 与 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 1617 的鉴权完全一致（都是 query 参数 `appKey`），所以「第三方 API Keys / 在线数据源」里填一次，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对**十五者都能用**。

> ⚠️ **娱乐声明（务必知悉）**：星座运势内容来源于网络，**属民俗娱乐分析，仅供娱乐参考，请理性看待，不构成任何决策、婚恋、投资或商业建议**。本插件在每条结果中固定附此声明（结果 `disclaimer` 字段与 `replyText` 末尾），这是诚实的责任提示，并非伪造的上游限制。**本插件绝不编造任何未核实的返回结构**：缺凭据 / 上游错误 / 未识别星座 / 0 命中一律逐字回，不编演示结果。

## 一、上游契约（来自官方 OpenAPI 文档，逐字核对）

| 项 | 值 |
|---|---|
| 服务地址 | `https://route.showapi.com` |
| 星座运势查询 | `POST /872-1`（`star` 或 `date` 二选一，本插件始终传 `star`） |
| `star` 取值 | `baiyang` 白羊 / `jinniu` 金牛 / `shuangzi` 双子 / `juxie` 巨蟹 / `shizi` 狮子 / `chunv` 处女 / `tiancheng` 天秤 / `tianxie` 天蝎 / `sheshou` 射手 / `mojie` 摩羯 / `shuiping` 水瓶 / `shuangyu` 双鱼 |
| 其它参数 | `date`（MMdd，自动转查询日）、`needTomorrow` / `needWeek` / `needMonth` / `needYear`（`1` 需要，其它不需要） |
| 鉴权 | query 参数 `appKey`，`securitySchemes.AppKeyAuth` in=query；**不需要 appSecret / 签名**（与菜谱大全 1164、新闻 109 完全相同，故共用 `showapiAppKey` 凭据） |
| 系统包裹 | `showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`、`showapi_res_body` |
| 业务体 | `showapi_res_body{ star, ret_code, day, tomorrow, week, month, year }`（`tomorrow/week/month/year` 仅在对应 needXxx=1 时返回） |
| 更新频率 | 上游每天 1 点、7 点、17 点更新 |
| 计费 | 免费服务，注册后默认可调用；平台设有调用档次 / 频率限制，具体额度以控制台为准 |

**周期对象字段（逐字）**

| 周期 | 星级（最高 5 分） | 星座 / 幸运 / 提醒 | 文字 |
|---|---|---|---|
| `day` / `tomorrow` | `summary_star` `love_star` `money_star` `work_star` | `grxz`(贵人星座) `lucky_num` `lucky_time`(吉时) `lucky_direction`(吉利方位) `lucky_color`(吉色) `day_notice`(今日提醒) | `general_txt` `love_txt` `work_txt` `money_txt` `time` |
| `week` | 同上 | 上述 + `xrxz`(小人星座) `lucky_day`(幸运日期) `week_notice`(本周提醒) | 上述 + `health_txt` |
| `month` | 同上 | `yfxz`(缘份星座) `grxz` `xrxz` `lucky_direction` `month_advantage`(本月优势) `month_weakness`(本月弱势) | `general_txt` `love_txt` `work_txt` `money_txt` `time` |
| `year` | `general_index` `love_index` `money_index` `work_index`（最高 100 分） | `oneword`(一句话简评) | `general_txt` `love_txt` `work_txt` `money_txt` `health_txt` `time` |

> 说明：`缘分星座`（`yfxz`）来自 `month`、`贵人星座`（`grxz`）来自 day/week/month、`小人星座`（`xrxz`）来自 week/month、`吉利颜色`（`lucky_color`）来自 day/week、`幸运数字`（`lucky_num`）来自 day/week/month——上游各周期字段并不完全一致，本插件按各自真实字段映射，缺的标「（上游未提供）」，绝不拿别的周期字段冒充。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（星座运势 872 为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey（与菜谱大全等**同一份**凭据，二选一即可，两处读的是同一 `plugin_credentials`）：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。
   填好后点 **检查连通**：它真调 `1164-2`（菜谱分类接口）来验证这条 AppKey 是否有效——因为 872 与 1164 共用同一 AppKey，1164-2 通过即代表星座运势 872-1 也可用。
3. 确认 `horoscope-showapi`（及 `horoscope-pairing-showapi`）为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入验证，例如 `白羊座`、`金牛座 明日`、`双子座 本周`、`巨蟹座 今年`。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。

## 三、QQ 触发用法（对着说即可）

### 3.1 前置条件（三件同时满足）
1. **已配置 ShowAPI AppKey**：在「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」或「插件中心 → 在线数据源」填入，与菜谱 1164 / 新闻 109 / 健康 90 / 解梦 1601 / 疾病 546 / 热搜 3628 / 诗词 1620 / 黄历 856 / 号码吉凶 1617 / 星座配对 872-2 **共用同一字段**（填一次十五用）。
2. **机器人已绑定并登录**：QQ 网关能拿到 `ownerUserId` + `botAppId`，插件按 `{ownerUserId, botAppId}` 双键隔离凭据。
3. **插件已启用**：在插件中心停用，QQ 立即不再触发。

### 3.2 触发语句对照表
| 你说的话 | 命中意图 | 调用接口 | 返回内容 |
|---|---|---|---|
| `白羊座` / `今天双子座运势` | 单星座·缺省全部 | `POST /872-1`（`star` + 四个 needXxx 全 1） | 今日 / 明日 / 本周 / 本月 / 本年度全部运势 |
| `金牛座 明日` / `明天狮子座` | 单星座·明日 | `POST /872-1`（`needTomorrow=1`） | 今日 + 明日 |
| `双子座 本周` / `巨蟹座 周运` | 单星座·本周 | `POST /872-1`（`needWeek=1`） | 今日 + 本周 |
| `天蝎座 本月` | 单星座·本月 | `POST /872-1`（`needMonth=1`） | 今日 + 本月（含缘份星座） |
| `水瓶座 今年` / `双鱼座 年度` | 单星座·年度 | `POST /872-1`（`needYear=1`） | 今日 + 本年度 |
| `白羊座 配 金牛座` / `狮子座和处女座` | 双星座 | 交给 `horoscope-pairing-showapi` → `POST /872-2` | 配对指数 / 缘分解析 / 恋爱建议 |

> **认领规则**：`claim()` 只认含十二星座之一（中文「白羊座」或拼音 `baiyang` 等）且**不是配对场景**的消息；`你好`、`今天天气`、`红烧肉`、`静夜思`、`梦见蛇`、`黄历`、`测吉凶 137...` 一律不认领，零外部请求，继续走既有命令与 AI。含「新闻 / 头条」的诉求让位给 news-showapi，含「健康 / 养生」的让位给 health-showapi，含「菜谱 / 做法」的让位给 recipe-showapi，含「解梦 / 梦见」的让位给 dream-showapi，含「疾病」的让位给 disease-showapi，含「诗词 / 唐诗」的让位给 poetry-showapi，含「黄历 / 黄道吉日」的让位给 lunar-showapi，含「吉凶」的让位给 number-fortune-showapi。
>
> **路由顺序**：`scanPlugins` 按目录名 `.sort()` 升序遍历，`horoscope-pairing-showapi`（`horoscope-p`）排在 `horoscope-showapi`（`horoscope-s`）之前，故「说出两个星座」或「配对 / 速配」优先由配对插件接管；`horoscope-pairing-showapi` 的 claim 也会把纯新闻 / 菜谱 / 黄历等诉求让位，两个 horoscope 插件互不抢认领。

### 3.3 返回形态
命中后，插件把上游结果映射成 `horoscope/v1` 结构化内容，**由主程序以 Markdown 图文卡（msgType=markdown）下发**，原文包含：
- 星座名与周期标题（今日 / 明日 / 本周 / 本月 / 本年度）；
- 综合 / 爱情 / 财富 / 事业星级（5 分制，年度为 100 分制指数）；
- **缘份星座**、贵人 / 小人星座、**吉利颜色**、**幸运数字**、吉时、吉利方位、幸运日期、今日 / 本周提醒、本月优势 / 弱势；
- 运势简评与爱情 / 事业 / 财富 / 健康详解（长文本做截断标注，不丢关键字段）；
- 末尾固定附 **娱乐声明**：「星座运势内容来源于 ShowAPI 网络数据……仅供娱乐参考，不构成任何决策建议」。
- **超长保护**：主程序 `pluginMessage.format` 有 `MAX_REPLY_CHARS=1800` 硬截断。一次返回五个周期时，插件会自动降级为「紧凑模式」——所有短字段（缘份星座 / 贵人 / 小人 / 吉利颜色 / 幸运数字 / 吉时 / 方位 / 提醒）一个不丢、五个周期标题全保留，只把爱情 / 事业 / 财富 / 健康的**长文本**折叠掉，并在 `replyText` 里如实标注「可在插件中心试运行查看」；结构化 `data.day/tomorrow/week/month/year` 里的文字始终是上游原文全文，`data.compact` 标记本次是否降级。绝不让硬截断悄悄切掉「本年度运势」。

### 3.4 缺凭据 / 失败的真实表现（不编造）
- **未填 AppKey** → 机器人如实回复「尚未配置在线数据源凭据，请到插件中心保存 AppKey 后再查询」，**零编造结果**；
- **AppKey 无效（上游 -1004）** → 逐字回 `appKey err`；
- **未识别星座 / 只说「星座」** → 回「没认出星座，请说出十二星座之一」，绝不瞎猜；
- **上游 ret_code != 0** → 回上游 `remark / msg`；
- **网络超时 / 结构异常** → 逐字回原因，绝不静默放行把闲聊变成「插件查询失败」（认领本就基于显式星座词）。

### 3.5 真实链路冒烟证据
直接 `require` 生产代码（`pluginMessage.resolve`，与 `qqGateway.js` 的调用完全一致），用桩 http 模拟 ShowAPI 返回：
```
【QQ 消息「白羊座」】claimed = true | source = plugin:horoscope-showapi | markdown = true
  content 含「今日运势 / 明日运势 / 本周运势 / 本月运势 / 本年度运势」? true
  content 含「缘份星座 / 吉利颜色 / 幸运数字」? true
  content 含娱乐声明? true
【QQ 消息「白羊座 配 金牛座」】claimed = true | source = plugin:horoscope-pairing-showapi（配对插件优先）
【QQ 消息「你好」】claimed = false (应为 false，零外部请求)
✅ QQ 星座运势链路冒烟通过
```
（无真实 AppKey，未做真实联网联调；填 Key 后在 QQ 实测即见真实结果。守卫 `verify-plugin-horoscope-showapi.js` 的 E 段两级链路覆盖认领 / 不认领 / 停用 / 让位。）

## 四、字段映射与「不编造」口径

| horoscope/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `star` / `starLabel` | 识别出的星座（英文值 / 中文名） | — |
| `period` | 请求标记 + 各周期是否真有数据 | — |
| `day` / `tomorrow` / `week` / `month` | `mapPeriod`：逐字取各周期对象的星级 / 星座 / 幸运 / 提醒 / 文字字段 | 逐项标「（上游未提供）」 |
| `year` | `mapYear`：四项 100 分指数 + `oneword` + 五段文字 | 逐项标「（上游未提供）」 |
| `disclaimer` | 固定娱乐声明文本 | — |
| `sources` | 真实调用路径 + 官方文档 | 逐条标明「内容来源于网络，仅供娱乐与民俗参考」 |

0 命中 / 缺凭据 / 上游错误 / 未识别星座一律逐字回，不编演示结果；图片恒用随插件提供的本地占位图，绝不编造图源（872 接口本身无图）。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `HS_INPUT_EMPTY` / `HS_INPUT_TOO_LONG` | 未输入指令 / 超过 40 字 |
| `HS_NO_STAR` | 没认出十二星座之一 |
| `HS_PAIRING` | 检测到两个星座（应由配对插件处理） |
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `HS_FAIL` | `ret_code != 0`，回上游 `remark / msg` |
| `HS_REQUEST_ERROR` / `HS_DATA_INVALID` | 请求异常 / 上游返回结构异常 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码，但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定，插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/horoscope-showapi/` 目录）即卸载，随后重新扫描刷新。
- 与 `recipe-showapi` / `news-showapi` 等的关系：十五者共用 AppKey，但各自独立声明 `network.allowPaths`（本插件只声明 `/872-1`，配对插件只声明 `/872-2`），互不影响；QQ 里谁先认领谁处理，未认领的会按 `decline` 规则放行给后续插件或 AI。
