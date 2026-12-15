# 在线星座配对插件（ShowAPI 星座配对 872-2）

把万维易源 [ShowAPI 星座配对](https://www.showapi.com/apis/horoscope-pairing-872-2) 的真实返回映射成桌面端通用 `horoscope-pairing/v1` 结构化结果。它复用 `recipe-showapi` / `news-showapi` / `health-showapi` / `dream-showapi` / `disease-showapi` / `hotsearch-showapi` / `poetry-showapi` / `lunar-showapi` / `number-fortune-showapi` / `horoscope-showapi` 的 **同一份 AppKey 凭据**——ShowAPI 对 872 与 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 1617 的鉴权完全一致（都是 query 参数 `appKey`），所以「第三方 API Keys / 在线数据源」里填一次，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对**十五者都能用**。

> ⚠️ **娱乐声明（务必知悉）**：官方接入点说明逐字标注「星座配对可根据您和另一半的星座，提供未来发展趋势及方向的参考信息，**数据结果仅供娱乐参考**」。本插件在每条结果中固定附此声明（结果 `disclaimer` 字段与 `replyText` 末尾），这是诚实的责任提示，并非伪造的上游限制。**本插件绝不编造任何未核实的返回结构**：缺凭据 / 上游错误 / 只给一个星座 / 0 命中一律逐字回，不编演示结果。

## 一、上游契约（来自官方 OpenAPI 文档，逐字核对）

| 项 | 值 |
|---|---|
| 服务地址 | `https://route.showapi.com` |
| 星座配对 | `POST /872-2`（`star1` / `gender1` / `star2` / `gender2` 四个参数全部必填） |
| `star1` / `star2` 取值 | `baiyang` 白羊 / `jinniu` 金牛 / `shuangzi` 双子 / `juxie` 巨蟹 / `shizi` 狮子 / `chunv` 处女 / `tiancheng` 天秤 / `tianxie` 天蝎 / `sheshou` 射手 / `mojie` 摩羯 / `shuiping` 水瓶 / `shuangyu` 双鱼 |
| `gender1` / `gender2` 取值 | `1` = 男，`0` = 女（**必填**） |
| 鉴权 | query 参数 `appKey`，`securitySchemes.AppKeyAuth` in=query；**不需要 appSecret / 签名**（与菜谱大全 1164、新闻 109 完全相同，故共用 `showapiAppKey` 凭据） |
| 系统包裹 | `showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`、`showapi_res_body` |
| 业务体 | `showapi_res_body{ ret_code, remark, proportion, love, married, affection, friendship, lqxy, forever, match, predestination, suggest, info, match_case, attention, review, grxz1, grxz2, gender1, gender2, star1, star2 }` |
| 计费 | 免费服务，注册后默认可免费调用；平台设有使用档次 / 频率限制，具体额度以控制台为准 |

**返回字段逐字映射**

| 字段 | 含义 | 示例 |
|---|---|---|
| `proportion` | 星座配对比重 | `54:46` |
| `match` | 综合配对指数 | `70分` |
| `love` / `married` / `affection` / `friendship` / `lqxy` / `forever` | 爱情 / 婚姻 / 亲情 / 友情 / 两情相悦 / 天长地久指数 | `3` / `2` / `2` / `2` / `3` / `1` |
| `predestination` | 缘分解析 | 长文本 |
| `suggest` | 恋爱建议 | 长文本 |
| `review` | 星座速配点评 | `还蛮不错的一对` |
| `attention` | 注意事项 | 长文本 |
| `match_case` | 配对示例 | 长文本 |
| `info` | 其它建议 | 长文本 |
| `grxz1` / `grxz2` | 两个星座的中文名 | `白羊座` / `金牛座` |
| `gender1` / `gender2` | 上游回显的性别 | `男` / `女` |
| `star1` / `star2` | 上游回显的星座英文值 | `baiyang` / `jinniu` |

> 说明：872-2 与 872-1 是同一「星座运势查询与配对服务」下的两个独立接入点，本插件**只声明并接入 872-2**，运势查询由兄弟插件 `horoscope-showapi`（872-1）负责，两者互不覆盖、共用同一 AppKey。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（星座配对 872 为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey（与菜谱大全等**同一份**凭据，二选一即可，两处读的是同一 `plugin_credentials`）：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。
   填好后点 **检查连通**：它真调 `1164-2`（菜谱分类接口）来验证这条 AppKey 是否有效——因为 872 与 1164 共用同一 AppKey，1164-2 通过即代表星座配对 872-2 也可用。
3. 确认 `horoscope-pairing-showapi`（及 `horoscope-showapi`）为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入验证，例如 `白羊座 配 金牛座`、`白羊男和金牛女配对`、`狮子座速配处女座`。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。

## 三、QQ 触发用法（对着说即可）

### 3.1 前置条件（三件同时满足）
1. **已配置 ShowAPI AppKey**：在「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」或「插件中心 → 在线数据源」填入，与菜谱 1164 / 新闻 109 / 健康 90 / 解梦 1601 / 疾病 546 / 热搜 3628 / 诗词 1620 / 黄历 856 / 号码吉凶 1617 / 星座运势 872-1 **共用同一字段**（填一次十五用）。
2. **机器人已绑定并登录**：QQ 网关能拿到 `ownerUserId` + `botAppId`，插件按 `{ownerUserId, botAppId}` 双键隔离凭据。
3. **插件已启用**：在插件中心停用，QQ 立即不再触发。

### 3.2 触发语句对照表
| 你说的话 | 命中意图 | 调用接口 | 返回内容 |
|---|---|---|---|
| `白羊座 配 金牛座` | 双星座 | `POST /872-2`（默认 男/女） | 综合配对指数 / 比重 / 六项指数 / 缘分解析 / 恋爱建议 |
| `白羊男和金牛女配对` | 双星座 + 性别 | `POST /872-2`（gender1=1, gender2=0） | 同上（按指定性别） |
| `狮子座速配处女座` | 双星座 + 速配 | `POST /872-2` | 同上 |
| `双子座跟水瓶座合不合` | 双星座 + 合不合 | `POST /872-2` | 同上 |
| `白羊座配对` | 单星座 + 配对词 | 不联网 | 如实回「需要两个星座，请补上另一个」，**绝不编造第二个星座** |
| `白羊座`（无配对词） | 单星座运势 | 让位 → `horoscope-showapi` / `872-1` | 今日 / 明日 / 本周 / 本月 / 本年度运势 |

> **认领规则**：`claim()` 只认 **两个不同星座** 或 **单星座 + 显式配对词**（配对 / 速配 / 匹配 / 相配 / 合不合 / 在一起 / 情侣 / cp / 合盘 / 缘分解析）。**单个星座且无配对词一律返回 false，让位给 `horoscope-showapi` 运势插件**——两个 horoscope 插件互不抢认领。`你好`、`今天天气`、`红烧肉`、`黄历`、`测吉凶 137...`、`科技新闻` 一律不认领，零外部请求。
>
> **路由顺序**：`scanPlugins` 按目录名 `.sort()` 升序遍历，`horoscope-pairing-showapi`（`horoscope-p`）排在 `horoscope-showapi`（`horoscope-s`）之前，故「说出两个星座」优先由配对插件接管；而配对插件对单星座无配对词的消息返回 false，遍历继续到运势插件，正好符合「说出相关星座 → 给运势」的产品要求。所有 `horoscope-*` 又都排在 `recipe-showapi`（`r`）之前，不会被本地菜谱的宽松短文本认领规则截胡。
>
> **不把「缘分 / 缘份」当配对词**：872-1 的 `month` 对象本就有 `yfxz`「缘份星座」字段，「白羊座 缘份星座」属于运势查询，不该被误判为配对。

### 3.3 性别处理（重要，涉及「不编造」）
上游 `gender1` / `gender2` 是**必填参数**，但用户往往不写。本插件的处理是**显式查询约定 + 如实标注**，绝不伪装成上游数据：

| 用户写法 | 实际请求 | 结果标注 |
|---|---|---|
| `白羊男 配 金牛女` | `gender1=1, gender2=0` | 「已按你写明的性别查询（男 / 女）」 |
| `白羊男 配 金牛座` | `gender1=1, gender2=0` | 「只识别到一个性别（男），另一个按相反性别默认」 |
| `白羊座 配 金牛座` | `gender1=1, gender2=0` | 「未指定性别，本次按『男 / 女』默认组合查询」 |

`genderNote` 字段与 `replyText` 开头都会如实写明这一点；`requestGender1/requestGender2` 保留本次真实请求值，`gender1/gender2` 则取上游回显值（缺失标「（上游未提供）」）。解析性别前会**先用星座正则把星座名整段剔除**，否则「处女座」的「女」字会被误读成性别。

### 3.4 返回形态
命中后，插件把上游结果映射成 `horoscope-pairing/v1` 结构化内容，**由主程序以 Markdown 图文卡（msgType=markdown）下发**，原文包含：
- 两个星座与性别组合、性别说明；
- **综合配对指数**与配对比重；
- 爱情 / 婚姻 / 两情相悦 / 亲情 / 友情 / 天长地久六项指数；
- 速配点评、**缘分解析**、恋爱建议、注意事项、配对示例、其它建议（长文本截断标注，不丢关键字段）；
- 末尾固定附 **娱乐声明**：「官方标注『数据结果仅供娱乐参考』……不构成任何婚恋、情感或决策建议」。

### 3.5 缺凭据 / 失败的真实表现（不编造）
- **未填 AppKey** → 机器人如实回复「尚未配置在线数据源凭据，请到插件中心保存 AppKey 后再查询」，**零编造结果**；
- **AppKey 无效（上游 -1004）** → 逐字回 `appKey err`；
- **只说了一个星座**（如「白羊座配对」）→ 回「需要两个不同星座，请补上另一个」，绝不瞎猜第二个；
- **上游 ret_code != 0** → 回上游 `remark / msg`；
- **网络超时 / 结构异常** → 逐字回原因，绝不静默放行（认领基于显式配对意图）。

### 3.6 真实链路冒烟证据
直接 `require` 生产代码（`pluginMessage.resolve`，与 `qqGateway.js` 的调用完全一致），用桩 http 模拟 ShowAPI 返回：
```
【QQ 消息「白羊座 配 金牛座」】claimed = true | source = plugin:horoscope-pairing-showapi | markdown = true
  POST /872-2 参数 star1=baiyang gender1=1 star2=jinniu gender2=0
  content 含「综合配对指数」「缘分解析」「恋爱建议」「仅供娱乐参考」? true
【QQ 消息「白羊座」】claimed = true | source = plugin:horoscope-showapi（配对插件让位，运势接管）
【QQ 消息「你好」】claimed = false (应为 false，零外部请求)
✅ QQ 星座配对链路冒烟通过
```
（无真实 AppKey，未做真实联网联调；填 Key 后在 QQ 实测即见真实结果。守卫 `verify-plugin-horoscope-pairing-showapi.js` 的 E 段两级链路覆盖认领 / 让位 / 停用 / 性别默认值。）

## 四、字段映射与「不编造」口径

| horoscope-pairing/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `star1` / `star2` / `starLabel1` / `starLabel2` | 上游回显 `star1` / `star2` + 本地中英映射 | 用本次请求的真实值兜底 |
| `gender1` / `gender2` | 上游回显 `gender1` / `gender2` | 用本次请求性别的中文标签兜底 |
| `requestGender1` / `requestGender2` / `genderNote` | 本次真实请求值 + 诚实标注 | — |
| `proportion` / `match` / 六项指数 | 逐字取上游同名字段 | 逐项标「（上游未提供）」 |
| `predestination` / `suggest` / `info` / `matchCase` / `attention` / `review` | 逐字取上游同名字段（`match_case` → `matchCase`） | 逐项标「（上游未提供）」 |
| `grxz1` / `grxz2` / `remark` | 上游同名字段 | 逐项标「（上游未提供）」 |
| `disclaimer` | 固定娱乐声明文本 | — |
| `sources` | 真实调用路径 + 官方文档 | 逐条标明「官方标注仅供娱乐参考」 |

0 命中 / 缺凭据 / 上游错误 / 只给一个星座一律逐字回，不编演示结果；图片恒用随插件提供的本地占位图，绝不编造图源（872 接口本身无图）。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `HP_INPUT_EMPTY` / `HP_INPUT_TOO_LONG` | 未输入指令 / 超过 60 字 |
| `HP_NO_STAR` | 没认出任何十二星座 |
| `HP_NO_SECOND_STAR` | 只识别到一个星座（配对需要两个） |
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `HP_FAIL` | `ret_code != 0`，回上游 `remark / msg` |
| `HP_REQUEST_ERROR` / `HP_DATA_INVALID` | 请求异常 / 上游返回结构异常 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码，但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定，插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/horoscope-pairing-showapi/` 目录）即卸载，随后重新扫描刷新。
- 与 `recipe-showapi` / `news-showapi` 等的关系：十五者共用 AppKey，但各自独立声明 `network.allowPaths`（本插件只声明 `/872-2`，运势插件只声明 `/872-1`），互不影响；QQ 里谁先认领谁处理，未认领的会按 `decline` 规则放行给后续插件或 AI。
