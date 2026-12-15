# 在线菜谱插件（ShowAPI 菜谱大全 1164 · 三接入点）

把万维易源 [ShowAPI 菜谱大全](https://www.showapi.com/apis/recipe-collection-1164) 的真实返回映射成桌面端通用 `recipe/v1` 结构化菜谱。官方标注「**十万多条菜谱数据，可按分类或关键词检索，包含菜名、原料/配方及制作流程；信息来源于网络，仅供交流学习**」。

它是本地 `recipe` 插件的**在线兜底**：本地 5 道菜优先且全程不联网，本地未收录的菜名才走这里。插件本身**不内置任何菜谱与分类词**，一切内容来自上游真实返回。

## 一、上游契约（官方文档逐字核对）

| 接入点 | 用途 | 地址 | 请求参数 | 返回要点 |
|---|---|---|---|---|
| `1164-1` | 菜谱查询（按 id / 菜名取详情） | `POST https://route.showapi.com/1164-1?appKey={your_appKey}` | `id`、`cpName`、`maxResults`(1-50)、`page` | `showapi_res_body.datas[]`、`allNum`、`page`、`allPage`、`msg`、`flag`、`maxResult`、`ret_code` |
| `1164-2` | 菜谱分类（三级分类树） | `POST https://route.showapi.com/1164-2?appKey={your_appKey}` | **无业务参数** | `showapi_res_body` 的动态 key：一级分类 → `{ 二级分类: String[] 三级词 }`，另有 `remark`、`ret_code` |
| `1164-4` | 菜谱查询-关键词（默认） | `POST https://route.showapi.com/1164-4?appKey={your_appKey}` | `cpName`、`maxResults`(1-50)、`page` | `showapi_res_body.datas[]`、`ret_code`、`flag`、`remark`、`page`、`allNum`、`msg`、`allPage` |

| 项 | 值 |
|---|---|
| 鉴权 | query 参数 `appKey`，`AppKeyAuth` in=query；**不需要 appSecret / 签名**，三接入点完全一致 |
| 请求体 | `application/x-www-form-urlencoded` |
| 系统包裹 | `showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`、`showapi_res_body` |
| `datas[]` 业务字段 | `cpName`(菜名)、`des`(描述)、`yl[]{ylName,ylUnit}`(原料/配方)、`steps[]{orderNum,content,imgUrl}`(制作流程)、`tip`、`type_v1/v2/v3`、`type`、`id`、`ct`(1164-1)、`largeImg/smallImg`(文档标注「已无」) |
| 分类结构 | 官方：「本分类采用三级层级结构，例如：蛋奶豆制品（一级）→ 蛋类（二级）→ 鸡蛋（三级），可用于查询」 |
| 计费 / 更新 | 免费服务，注册后默认可调用（额度以控制台为准）；每天 22:45 更新菜谱详细信息 |

真实联网探测（2026-11-09）：无 appKey 调 `1164-2`、用无效 appKey 带 `cpName=黄金鸡蛋盅` 表单真发 `1164-4`，两次都返回
`{"showapi_res_error":"appKey err","showapi_res_code":-1004,"showapi_fee_num":0,"showapi_res_body":{}}`。
因此**没有有效 AppKey 时拿不到任何真实菜谱**；本插件缺凭据时不发请求，也绝不返回演示菜谱。

## 二、启用步骤

1. 到 `www.showapi.com` 注册并登录，在「控制台 → 我的应用 / 查看 appKey」页复制自己的 `appKey`（菜谱大全为免费接口）。**只需 appKey，页面上的「应用」「应用 id」都不用填**，上游鉴权只认 query 参数 `appKey`。
2. 桌面端任选一处填入 AppKey：
   - 「AI 助手 → 第三方 API Keys → 菜谱大全 · ShowAPI」→ 点 **保存凭据**；
   - 「插件中心 → 模块与插件 → 在线数据源」→ 点 **保存**。

   两处读的是同一份 `plugin_credentials`，改一处另一处刷新即同步。填好后点 **检查连通**：它会真调 `1164-2`，成功回显真实一级分类数与耗时；失败逐字回上游错误（如 `-1004 appKey err`）。
3. 确认 `recipe-showapi` 为「已启用」（启用状态按 `{ownerUserId, botAppId}` 双键隔离）。
4. 在插件中心「试运行」里输入任意菜名（例如 `佛跳墙`、`黄金鸡蛋盅`）、`菜谱 家常菜`、`菜谱分类` 或 `菜谱详情 <id>` 验证。

> AppKey 存在本机 `plugin_credentials` 集合，按登录账号 + 激活机器人隔离；界面只回掩码，明文不落渲染层、不写日志，插件目录里也没有密钥。菜谱与新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对**共用同一份 AppKey（十五者填一次十五用）**。

## 三、QQ 里怎么触发（一级菜单 → 二级菜单）

一级菜单的「🍳 菜谱大全」按钮**不再直接发固定示例菜名**，点击后进入同名的**二级菜单**（`server/src/data/menuCatalog.js` 的 `MENU_CATEGORIES`）：

| 二级菜单按钮 | 行为 |
|---|---|
| `⌨️ 输入菜名` | `enter:false`：把 `菜谱 ` 前缀填进输入框，用户补任意关键词后发送，真查上游 |
| `📚 浏览分类` | 发 `菜谱分类` → 真调 `1164-2`，回**一级分类按钮**（点它展开对应二级分类） |
| `🆔 按 ID 查` | `enter:false`：把 `菜谱详情 ` 填进输入框，补菜谱 id 后发送，真调 `1164-1` |
| 常用分类词按钮 | 发 `菜谱 家常菜` / `菜谱 面条` 等，只是**检索词**，结果全部来自上游，不是内置菜谱 |
| `⬅️ 返回主菜单` | 回到一级菜单 |

其它触发方式（不必点按钮）：

- **直接发任意菜名关键词**，如 `佛跳墙`、`番茄炒蛋` → 真查 `1164-4`，回完整菜谱（菜名 / 原料 / 制作流程 / 小贴士）。
- `菜谱 <关键词>`、`X 怎么做`、`X 的做法` → 同上，属显式提问，失败会如实回原因。
- `菜谱 <分类词>` → 按分类检索；分类词可先发 `菜谱分类` 从上游真实分类树里取。
- `菜谱分类 <一级分类>` → 只展开该一级分类下的全部二级 / 三级词（真数据）；键盘与正文按每页 9 项同步分页，导航行有「🔙 返回分类 / ⬅️ 上页 / ➡️ 下页 / 🏠 主菜单」。二级按钮 data 为 `菜谱 <二级>`，点击走既有按分类词检索，不是死链。

### 分类浏览的层级与联动（2026-11-18）
发 `菜谱分类` 只显示**一级分类列表**（按钮 3 列排版，data=`菜谱分类 <一级>`），点某颗一级按钮才展开该一级下的**二级分类列表**（data=`菜谱 <二级>`）。两级名称全部取自 `1164-2` 上游真实 key，插件不内置任何分类词表，也不预先规划固定类目；「统一规律」体现在排版、口令与分页规则上，而不是造一份本地分类。一级/二级共用同一份分页真源（`categoryPager`），正文列出的条目与键盘按钮逐项对应；页码从口令尾部剥掉，绝不当成分类名。
- `菜谱详情 <id>` 或 `菜谱详情 <菜名>` → 真调 `1164-1` 取完整详情。
- `菜谱 面条 第2页` → 真分页（form 的 `page` 真的变 2），结构化结果带 `pagination` / `matches` 候选列表；有下一页时正文下方直接出「下页菜品」按钮，点按钮等价于发这条口令。
- 本地插件已收录的 5 道菜（`红烧肉` 等）仍由本地插件回复，全程不联网。
- **不劫持聊天**：`claim()` 排除问候、疑问句、口语后缀与命令词；裸菜名在「未配置 / 上游失败 / 0 命中」时 `data.decline=true`，桥接层静默放行给 AI。显式提问与分类/详情指令则如实回原因。
- QQ 消息只下发文字：上游图片字段已无，绝不编造公网图源。

### 检索结果按钮（2026-11-16）

检索命中多道菜时，正文下方自动生成 QQ 内联按钮，不再要求用户手打编号：

| 按钮 | `data` | 行为 |
|---|---|---|
| 每道候选菜一颗（label 取菜名，超 9 字补省略号） | `菜谱详情 <上游真实 id>` | 点它直达该菜详情（`1164-1`），同名菜靠 id 区分 |
| `⬅️ 上页菜品` / `下页菜品 ➡️` | `菜谱 <原查询> 第N页` | 点它重新检索目标页（真分页，`form.page` 变 N） |
| 详情页 `🔙 返回列表` | `菜谱 <菜名>` | 回到该菜名的候选列表 |

键盘硬上限 3 行 × 3 钮：候选最多 2 行（6 颗），翻页占第 3 行。长内容分屏时主程序会再追加 2 行统一导航（上一页 / 下一页 / 显示全部 / 返回菜单），总行数正好 5 行，插件自有按钮不会被挤掉。候选与页码全部来自本次真实上游返回，0 候选 / 仅 1 页时不生成任何死按钮。

> 主程序 `pluginMessage.format` 有 `MAX_REPLY_CHARS=1800` 硬截断，因此回复里只列少量候选菜名与分页提示，完整候选在结构化 `data.matches` 中；长文本菜谱本身仍逐字保留。检索结果已按钮化，正文提示同步改为「点下方按钮」，同时保留文字口令兜底（按钮失效时仍可手打）。**有按钮时正文只列菜名**：24 位上游 id 属技术字段，点击由按钮 `data` 承载，正文不再印出（只有确实无法出按钮时才回退成「（编号 …）」方便手打）。

## 四、字段映射与「不编造」口径

| recipe/v1 字段 | 上游来源 | 上游没有时 |
|---|---|---|
| `dish` / `summary` | `cpName` / `des` | 简介为空显示「（上游未提供菜品简介）」，超 300 字标注截断 |
| `ingredients` | `yl[].ylName` / `ylUnit` | `ylUnit` 空 → `上游未标注用量`；分类 → `上游未分类`；空数组 → `上游未提供原料清单` |
| `steps` | `steps[]` 按 `orderNum` 排序 | 空数组 → `上游未提供制作步骤`；`title` 固定「第 N 步」（结构性标签，非编造工序） |
| `tips` | `tip` 原文一条 | 无 → 空数组 |
| `cookingTime` / `difficulty` / `servings` | **上游无此字段** | 一律标「上游未提供」，不填 0 分钟、不猜难度份量 |
| `image` | 文档标注图片字段「已无」 | `source:'none'`、`dataUrl:''`，前端显示文字卡片 |
| `sources` | 真实调用路径 + 官方文档 | 逐条标明「数据来源于网络，仅供参考」 |
| `mode` / `query` / `matchedBy` | 本次分派模式 / 关键词 / 命中方式 | `dish` / `categories` / `detail` 三态 |
| `matches` / `pagination` | `datas[]` 真实候选、`allNum` / `allPage` / `page` | 候选菜名与 id 均取自上游，不补占位条目 |
| `keyboard` | 由 `matches` / `pagination` 派生（行数组 `[[{label,data}]]`） | 无候选且仅 1 页 → 空数组，不下发键盘 |
| `groups`（分类模式） | `1164-2` 的真实 key | 一级 / 二级 / 三级词全来自上游；0 个一级分类如实失败 |

命中策略：优先 `cpName` 与输入菜名精确相等；否则取上游第一条，并在 `sources` 里如实标注「取上游第一条」，绝不假装精确命中。分类模式返回 `recipe-categories/v1`，QQ 侧仍只取 `replyText` 下发文字。

## 五、错误码（逐字回给用户，不包装成成功）

| code | 含义 |
|---|---|
| `SHOWAPI_CREDENTIAL_MISSING` | 未保存 AppKey 或凭据读取失败（主程序注入层给出，不联网） |
| `HTTP_NOT_AVAILABLE` / `HTTP_NOT_DECLARED` / `HTTP_PATH_FORBIDDEN` / `HTTP_CREDENTIAL_FORBIDDEN` | 受控 HTTP 通道未就绪 / 声明或参数越界 |
| `HTTP_HOST_FORBIDDEN` / `HTTP_TIMEOUT` / `HTTP_STATUS` / `HTTP_INVALID_JSON` / `HTTP_TOO_LARGE` / `HTTP_TRANSPORT` | 网络层真实失败，逐字回原因 |
| `SHOWAPI_RES_CODE` | `showapi_res_code != 0`，回上游 `showapi_res_error`（如 `-1004 appKey err`） |
| `SHOWAPI_BUSINESS` | `ret_code != '0'` 或 `flag === false`，回上游 `msg / remark` |
| `SHOWAPI_NOT_FOUND` | `1164-4` 上游 `datas` 为 0 条 |
| `SHOWAPI_CATEGORY_EMPTY` / `SHOWAPI_CATEGORY_NOT_FOUND` | `1164-2` 未返回任何一级分类 / 指定一级分类不在真实分类树中 |
| `SHOWAPI_DETAIL_NOT_FOUND` | `1164-1` 未返回该 id / 菜名的详情 |
| `SHOWAPI_DATA_INVALID` | 上游条目缺少菜名字段 |
| `SHOWAPI_INPUT_EMPTY` / `SHOWAPI_INPUT_TOO_LONG` | 未给菜名 / 关键词超长 |

## 六、边界

- 需要自己的 AppKey 与可用网络；**未配置时功能如实不可用**，不删代码、不放假按钮。
- 插件是本机可信 Node 代码（不是沙箱），但只拿到 `ctx.requestJson`：域名、路径、协议、端口、超时、响应上限全由主程序按本目录 `manifest.json` 固定，插件不能访问数据库、QQ 客户端、用户身份或环境变量。
- 单次在线查询预算 = `network.timeoutMs(6500) + 1500ms`；上游返回体上限 512KB。分类树是动态 key 的大对象，回复文字只作节选并如实标注，完整结构在 `data.groups`。
- 「十万多条」是官方口径，插件不声称本地存有任何数据；实际命中数一律以 `allNum` 真实返回为准。
- 停用插件后 QQ 立即不再触发；点插件中心卡片的「卸载」按钮（二次确认后真实删除整个 `server/plugins/recipe-showapi/` 目录）即卸载，随后重新扫描刷新。
