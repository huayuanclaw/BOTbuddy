# 在线号码吉凶插件（ShowAPI 测吉凶 1617 · 五接入点）

把万维易源 [ShowAPI 号码吉凶API](https://www.showapi.com/apis/number-fortune-1617) 五个接入点的真实返回映射成桌面端通用 `number-fortune/v1` 结构化结果。它复用 `recipe-showapi` / `news-showapi` / `health-showapi` / `dream-showapi` / `disease-showapi` / `hotsearch-showapi` / `poetry-showapi` / `lunar-showapi` / `horoscope-showapi` / `horoscope-pairing-showapi` 的 **同一份 AppKey 凭据**——ShowAPI 对 1617 与 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 872 的鉴权完全一致（都是 query 参数 `appKey`），所以「第三方 API Keys / 在线数据源」里填一次，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对十五者都能用。

> ⚠️ **娱乐声明（务必知悉）**：号码吉凶内容来源于网络，**基于周易数理的数字测算属民俗娱乐说法，仅供娱乐参考，请理性看待，不构成任何决策、婚恋、投资或商业建议**。本插件在每条结果中固定附此声明（结果 `disclaimer` 字段与 `replyText` 末尾），这是诚实的责任提示，并非伪造的上游限制（上游 1617 接口未声明「不得用于终端展示」）。**本插件绝不编造任何未核实的返回结构**：缺凭据 / 上游错误 / 未识别对象 / 0 命中一律逐字回，不编演示结果；上游返回的每一行都原样保留，不擅自删改。

## 一、上游契约（官方页面逐字核实）

官方说明：**基于周易数理的数字吉凶分析工具，通过手机号、车牌号、QQ号、公司名等信息，提供吉凶预测及建议，助您在生活中趋吉避凶，做出更适合的选择。** 更新频率「根据用户入参实时去渠道方获取最新数据返回」。

| 接入点 | 地址 | 必填参数 | 返回体 |
|---|---|---|---|
| 手机号测吉凶 | `POST /1617-1` | `mobile` | `showapi_res_body{ ret_code, remark, title, expList:String[] }` |
| 车牌号测吉凶 | `POST /1617-2` | `carNo` | 同上 |
| QQ号测吉凶 | `POST /1617-3` | `qq` | 同上 |
| 公司名测吉凶 | `POST /1617-4` | `companyName` | 同上（`title` 官方示例为「您测试的公司名：昆明秀派科技有限公司」） |
| 姓名打分 | `POST /1617-5` | `surname`（姓）+ `name`（名） | `showapi_res_body{ ret_code, remark, contentList:Object[] }`，每项 `{ title, expList:String[] }` |

- 服务地址 `https://route.showapi.com`；鉴权为 query 参数 `appKey`，`securitySchemes.AppKeyAuth` in=query，**不需要 appSecret / 签名**。
- 系统包裹：`showapi_res_code` / `showapi_res_error` / `showapi_res_id` / `showapi_fee_num` / `showapi_res_body`。`-1004` 为 `appKey err`；业务级 `ret_code != '0'` 为失败。
- 计费：免费服务，注册后默认可调用；平台设有调用档次 / 频率限制，具体额度以控制台为准。

### 1.1 两个必须如实处理的结构差异

1. **1617-1~4 的 `expList` key 并不统一**：手机号 / QQ号用「号码 / 数理 / 签语 / 吉凶 / 详解」；车牌号用「您测试的车牌号 / 命理 / 数理 / 可能给车主带来的性格暗示及运势诱导」；公司名用「易理 / 『数理』」。v1.0.0 只解析固定 5 个 key，导致车牌 / 公司名的上游真实内容被整段丢弃（公司名回复几乎空白）。v1.1.0 把未识别行全部收进 `extraLines` 并原样展示，**绝不丢弃上游内容**。
2. **1617-5 的 `contentList` 官方真实结构是对象数组** `[{title, expList[]}]`（示例共 8 组：打分结果 / 五格 / 三才 / 天格 / 人格 / 地格 / 外格 / 总格）。v1.0.0 的文档误记为字符串，代码 `.join('\n')` 会把对象变成 `[object Object]`。v1.1.0 按对象数组结构化成 `sections`，按组展示；同时兼容字符串 / 字符串数组兜底（上游若改结构也不崩），但**绝不编造分组标题**。

> 全部 5 个接入点及字段以官方页面为准；本插件不做任何字段编造，也不内置任何号码 / 公司名 / 姓名示例数据。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（号码吉凶 1617 为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey（与菜谱大全等**同一份**凭据，二选一即可，两处读的是同一 `plugin_credentials`）：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · 新闻 · 健康 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。
   填好后点 **检查连通**：它真调 `1164-2`（菜谱分类接口）来验证这条 AppKey 是否有效——因为 1617 与 1164 共用同一 AppKey，1164-2 通过即代表号码吉凶 1617 也可用。
3. 确认 `number-fortune-showapi` 为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入意图验证，例如 `测吉凶 手机 13778888777`、`测吉凶 车牌 沪A12345`、`测吉凶 QQ 123456`、`测吉凶 公司 腾讯科技`、`测吉凶 姓名 张三`。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。

## 三、QQ 触发用法（一级菜单 → 二级菜单）

### 3.1 二级菜单（不再只回一个固定示例号码）

主菜单 `🔢 号码吉凶` 点击后进入同名二级菜单（`MENU_CATEGORIES` 的「号码吉凶」项，软件端菜单唯一真源是 `server/src/data/menuCatalog.js`），**不再直接发 `测吉凶 13778888777` 这种固定示例**。二级菜单提供 5 个 `enter:false` 类型前缀按钮，只把前缀填进输入框，用户补上自己的测算对象后自己发送：

| 按钮 | 填入的前缀 | 用户补完后发出的文本 | 真调接口 |
|---|---|---|---|
| `📱 手机号` | `测吉凶 手机 ` | `测吉凶 手机 13778888777` | `POST /1617-1`（`mobile`） |
| `🚗 车牌号` | `测吉凶 车牌 ` | `测吉凶 车牌 沪A12345` | `POST /1617-2`（`carNo`） |
| `💬 QQ号` | `测吉凶 QQ ` | `测吉凶 QQ 123456` | `POST /1617-3`（`qq`） |
| `🏢 公司名` | `测吉凶 公司 ` | `测吉凶 公司 腾讯科技` | `POST /1617-4`（`companyName`） |
| `🪪 姓名打分` | `测吉凶 姓名 ` | `测吉凶 姓名 张三` | `POST /1617-5`（`surname` + `name`） |

- 前缀里的类型词让插件精准选接入点，不靠猜；用户输入的**任意**号码 / 车牌 / QQ / 公司名 / 姓名都原样发给上游，插件不内置任何示例数据。
- 也可以不使用前缀，直接发 `测吉凶 13778888777`、`车牌号 沪A12345 吉凶`、`QQ号 123456 吉凶`、`公司名 腾讯科技 吉凶`、`姓名 张三 打分`，插件按号码 / 车牌 / QQ / 中文兜底自动识别类型。
- 五条前缀指令经真跑 `replyCatalog.resolve()` 确认**不被静态命令库截胡**（全部返回 `null`），全插件 claim 中只有 `number-fortune-showapi` 认领；`recipe-showapi` 虽会宽松认领裸「号码吉凶」短文本，但目录序 `number-fortune-showapi`(n-u) 在 `recipe-showapi`(r) 之前，本插件优先接管。

### 3.2 前置条件（三件同时满足）

1. **已配置 ShowAPI AppKey**：与菜谱 1164 / 新闻 109 / 健康 90 / 解梦 1601 / 疾病 546 / 热搜 3628 / 诗词 1620 / 黄历 856 / 星座运势 872-1 / 星座配对 872-2 **共用同一字段**（填一次十五用）。
2. **机器人已绑定并登录**：QQ 网关能拿到 `ownerUserId` + `botAppId`，插件按 `{ownerUserId, botAppId}` 双键隔离凭据。
3. **插件已启用**：在插件中心停用，QQ 立即不再触发。

### 3.3 返回形态

命中后映射成 `number-fortune/v1` 结构化内容，由主程序以 Markdown 图文卡（`msgType=markdown`）下发：

- 测算对象、上游 `title`、号码 / 数理 / 签语 / **吉凶** / 详解；
- 车牌「命理 / 您测试的车牌号 / 性格暗示」、公司名「易理」等**未识别行原样列在 `extraLines`**，不丢内容；
- 姓名打分按上游真实分组展示，官方 8 组时展示前 6 组并**如实标注**「上游共 8 组结果，此处展示前 6 组；完整内容可在插件中心试运行查看」；单条超过 QQ 上限 1800 字符时按上限截取并标注，**结构化 `sections` 始终保留完整上游内容**；
- 末尾固定附 **娱乐声明**：「号码吉凶内容来源于 ShowAPI 网络数据……仅供娱乐参考，不构成任何决策建议」。

> `pluginMessage.format` 的 `MAX_REPLY_CHARS=1800` 会截断超长回复，因此插件自行先做 `clipReply()`，保证截取后仍带免责声明与「已截取」的诚实标注。

### 3.4 缺凭据 / 失败的真实表现（不编造）

- **未填 AppKey** → 机器人如实回复「尚未配置在线数据源凭据，请到插件中心保存 AppKey 后再查询」，**零编造结果**；
- **AppKey 无效（上游 -1004）** → 逐字回 `appKey err`；
- **未识别对象 / 取值非法**（如「测吉凶」没给号码、「手机号 abc 吉凶」）→ 回「没认出要测算的对象 / 没提取到合法手机号」等，绝不瞎猜；
- **上游 ret_code != 0** → 回上游 `remark / msg`；
- **网络超时 / 结构异常** → 逐字回原因，绝不静默放行把闲聊变成「插件查询失败」（认领本就基于显式意图）。

## 四、字段映射与「不编造」口径

| number-fortune/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `type` / `targetType` / `apiPath` | 识别出的类型（mobile/carNo/qq/company/name）→ `PATHS[type]` | — |
| `number` / `shuli` / `qianyu` / `jixiong` / `xiangjie` | 解析自 `expList` 的「号码/数理/签语/吉凶/详解」行（含 `『数理』` / `『签语』` 变体） | 空串，不补占位值 |
| `extraLines` | `expList` 中所有未识别的行，原样保留 | 空数组 |
| `content` | 1617-5 的 `contentList` 字符串兜底 / 分组展平文本 | 空串 |
| `sections` / `groupCount` / `omittedGroups` | 1617-5 的 `contentList[{title, expList[]}]` | 空数组 / 0 |
| `truncated` | 回复超 1800 字符时置 true 并如实标注 | false |
| `title` / `remark` | 上游 `title` / `remark` | 空串 |
| `disclaimer` | 固定娱乐声明文本 | — |
| `sources` | 真实调用路径 + 官方文档 | 逐条标明「内容来源于网络，仅供娱乐参考」 |

0 命中 / 缺凭据 / 上游错误 / 未识别对象一律逐字回，不编演示结果；1617 全部接入点无图片字段，恒不展示图片、绝不编造图源。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `NF_INPUT_EMPTY` / `NF_INPUT_TOO_LONG` | 未输入指令 / 超过 60 字 |
| `NF_NO_TARGET` | 没认出要测算的对象（手机/车牌/QQ/公司名/姓名） |
| `NF_BAD_MOBILE` / `NF_BAD_CARNO` / `NF_BAD_QQ` / `NF_BAD_COMPANY` / `NF_BAD_NAME` | 各类型取值非法 |
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `NF_FAIL` | `ret_code != 0`，回上游 `remark / msg` |
| `NF_REQUEST_ERROR` / `NF_DATA_INVALID` | 请求异常 / 上游返回结构异常 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码，但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定，插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/number-fortune-showapi/` 目录）即卸载，随后重新扫描刷新。
- 与 `recipe-showapi` / `news-showapi` 等的关系：十五者共用 AppKey，但各自独立声明 `network.allowPaths`（菜谱 1164-x / 新闻 109-x / 健康 90-x / 解梦 1601-x / 疾病 546-x / 热搜 3628-1 / 诗词 1620-x / 黄历 856-2 / 号码吉凶 1617-x / 星座运势 872-1 / 星座配对 872-2），互不影响；QQ 里谁先认领谁处理，未认领的会按 `decline` 规则放行给后续插件或 AI。
