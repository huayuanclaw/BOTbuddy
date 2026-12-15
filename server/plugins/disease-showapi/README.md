# 在线疾病查询（ShowAPI 疾病 546 · v1.1.0）

文件夹型插件，接入万维易源 ShowAPI「常见疾病查询」接口（接口号 **546**，接入点 `/546-1` 疾病科目、`/546-2` 关键字查询疾病、`/546-3` 取得疾病明细），把上游真实疾病信息映射成 `disease/v1` 结构化结果。与菜谱（1164）/ 新闻（109）/ 健康（90）/ 解梦（1601）/ 热搜（3628）/ 诗词（1620）/ 黄历（856）/ 号码吉凶（1617）/ 星座两款（872）**共用同一份 `showapiAppKey` 凭据**——十五者鉴权完全一致（都是 query 参数 appKey，无需 appSecret / 签名），填一次即可十五用。

官方产品说明（逐字）：**「疾病信息查询工具，覆盖多种常见疾病，方便医生和患者查询症状、诊断、治疗及预防信息。」**

## 一、上游契约（OpenAPI 3.0 逐字核实）

来源：`https://www.showapi.com/openapi/market/546.yaml` 与 `https://www.showapi.com/apis/common-diseases-546`。

| 接入点 | 官方说明 | 主要请求参数 | 返回（`showapi_res_body` 内） |
|---|---|---|---|
| `/546-1` | 通过我们的API接口，您能够查询到各类疾病的科目信息。 | 无 | `ret_code`、`list:[{typeName, typeId, subList:[{subName, subId}]}]` |
| `/546-2` | 通过关键字，在指定分类中查询疾病基本信息列表。 | `key`（关键词）、`typeId`（一级科目id）、`subTypeId`（二级科目id）、`page`（官方逐字「第几页，每页最多20条」） | `ret_code`、`pagebean{ allPages, currentPage, allNum, maxResult, contentlist:[{id, summary, typeName, typeId, subTypeName, subTypeId, name}] }` |
| `/546-3` | 依据疾病ID查询疾病详细信息，可作医疗机构、医务人员及患者等人士诊断与治疗时的参考依据。 | `id`（必填，官方逐字「疾病id，此id从【关键字查询疾病】中获取」） | `ret_code`、`item:{ id, summary, typeName, typeId, subTypeName, subTypeId, name, alias, tagList:[{name, content}] }` |

系统包裹：`showapi_res_code` / `showapi_res_error` / `showapi_res_id`。鉴权：`AppKeyAuth in=query`（参数名 `appKey`），**无 secret / 无签名**。官方 `/546-2` 的 `required` 为空，`key` / `typeId` / `subTypeId` / `page` 均非必填，本插件按模式只传该传的字段，不编造参数值。`/546-1`、`/546-3` 官方未提供分页字段，回复如实注明。

字段映射（`disease/v1`）：`id`→`id`、`name`→`name`、`alias`→`别名`、`summary`→`描述`、`typeName/subTypeName`→`科室`、`tagList[].name/content`→`tags`。缺字段标「上游未提供」，不补占位值。

## 二、如何启用

1. 在「AI 助手 → 第三方 API Keys」或「插件中心 → 在线数据源」填入 ShowAPI AppKey（与菜谱 1164 同一字段，填一次即可十五用，应用 id 不用填）。
2. 点「检查连通」：真调 `1164-2` 验证 Key 有效性，通过即代表 546 也可用。
3. 在「插件中心 → 模块与插件」找到「在线疾病查询（ShowAPI 疾病 546）」，确认已启用（默认启用）。
4. 在插件中心「试运行」输入疾病名称，或在 QQ 里点一级菜单「🏥 疾病查询」进入二级菜单。

## 三、QQ 二级菜单（一级菜单下设置二级菜单，不再发固定示例）

一级按钮 `🏥 疾病查询` 的 `data` 由固定示例「高血压的症状」改为 `疾病查询`，点击后进入 `server/src/data/menuCatalog.js` 的同名二级菜单（**3 行 8 钮：3+3+2**）。主菜单仍是 15 钮 / 5×3，未新增一级按钮。

| 按钮 | data | enter | 行为 |
|---|---|---|---|
| ⌨️ 输入病名 | `查疾病 ` | `false` | 只把前缀填进输入框，补**任意病名**后自己发送 |
| 🗂️ 疾病科目 | `疾病科目` | `true` | 真调 `/546-1` 取上游全部科目与 `typeId` / `subId` |
| 🏥 按科室查 | `疾病科室 ` | `false` | 补上游科目列表里的 `typeId`（可再补 `subTypeId`）后发送，真调 `/546-2` |
| 🆔 按 ID 查 | `疾病详情 ` | `false` | 补 24 位疾病 id 后发送，真调 `/546-3` |
| 🤒 感冒 / 🩺 高血压 / 💉 糖尿病 | `查疾病 感冒` 等 | `true` | **只是检索词**，结果全部来自上游，不是预设疾病内容 |
| ⬅️ 返回主菜单 | `帮助` | `true` | 回主菜单 |

**指令前缀刻意不用「疾病查询 」**：`replyCatalog._categoryCmd()` 会退化首词，真跑确认 `疾病查询 感冒` 只会**再次打开二级菜单**、不会查上游。故实际指令用 `查疾病 ` / `疾病科目` / `疾病科室 ` / `疾病详情 `（与新闻 109 避开静态命令 `n:"新闻"`、解梦 1601 与诗词 1620 避开分类首词同一处理），真跑 `replyCatalog.resolve()` 全部返回 `null`，真落到 `pluginMessage.resolve()` 插件链。**未改** `replyCatalog.js` / `commandDefs.js` / 云函数主回复逻辑。

### 3.1 触发语句对照表

| 你说的话 | 接口 | 返回 |
|---|---|---|
| `查疾病 感冒`、`查疾病 三叉神经痛` | `POST /546-2` → 取首项 `POST /546-3` | 任意病名检索结果 + 首项疾病明细（描述 / 科室 / 标签如预防预后） |
| `感冒`、`高血压`、`糖尿病的症状` | 同上（自然语言路径） | 相关疾病列表 + 首项疾病明细 |
| `查疾病 感冒 第2页`、`查疾病 高血压 page=2` | `POST /546-2` 带官方 `page=2` | 真翻页，四个分页数字照上游回显 |
| `疾病科目`、`疾病分类`、`科室列表`、`疾病总览` | `POST /546-1` | 全部疾病科目、子科目与上游 `typeId` |
| `疾病科室 3`、`疾病科室 3 0301`、`疾病科室 3 第2页` | `POST /546-2` 带 `typeId` / `subTypeId` / `page` | 按真实科目 id 检索疾病列表 |
| `疾病详情 55bf03b5c5479fa8da1ea1ce` | `POST /546-3` | 该疾病完整明细 |
| `疾病`（无词）、`查疾病`（无词）、`疾病科室`（无 id） | — | 如实请补充疾病名称 / typeId，绝不编造空查询 |
| 带 24 位 hex 疾病 id 且说「详情」 | `POST /546-3` | 该疾病完整明细 |

认领规则：`claim()` 只认含疾病名称或疾病查询意图的显式语句（含常见病名、症状、以「炎/癌/瘤/综合征」结尾的词、四条显式前缀），`你好`、`今天天气`、`红烧肉`、`养生知识`、`梦见蛇`、`科技新闻` 等一律不认领。显式前缀后的参数**不受内置词表限制**，输入任意病名都真查上游。

### 3.2 返回形态与不编造

命中后以 Markdown 图文卡（`msg_type=2`）下发，含疾病名·科室·描述·标签（预防预后等）、真实分页行、来源行，末尾固定附医疗免责声明。缺凭据 / `-1004 appKey err` / 0 命中 / 上游超时一律逐字回原因，**绝不编造**疾病、科目、科室 id、疾病 id 或分页数字；不把闲聊变成「插件查询失败」。

## 四、v1.1.0 修好的四处真实缺陷（真跑探针坐实）

| # | 旧行为 | 修后 |
|---|---|---|
| ① 关键词污染 | `查疾病 感冒` 经 `extractKeyword` 把「查」削掉、留下「疾病 感冒」，真发 `key=疾病 感冒` | 新增 `parseExplicit()` 显式分派，前缀后原样取用户词，`key=感冒`；翻页后缀由 `cleanKeyword()` 单独剥离，不混进病名 |
| ② 三接入点未串通 | `疾病科室 3` 被「科室」误判成 `/546-1` 科目列表，官方 `typeId` / `subTypeId` 从未进表单 | 新增 `department` 模式，`疾病科室 <typeId> [subTypeId]` 真传 `/546-2`；`/546-1` 返回的科目 id 原样回显并提示按科室检索，检索首项 id 再真调 `/546-3` |
| ③ 分页写死 | `form = { key, page: '1' }`，`allPages/currentPage/allNum/maxResult` 一个没用 | `pageOf()` + `paginationOf()` 真传官方 `page` 并逐字回显四字段，上游缺失标「上游未提供」，`/546-1`/`/546-3` 如实注明官方无分页字段 |
| ④ 免责声明被切 | 长明细超 QQ 单条 1800 上限时从尾部截断，医疗免责声明被切掉 | `clipReply()` 只截中间正文、末尾三行原样保留；并预留 64 字符给 `pluginMessage.format()` 的 label，保证经过 QQ 桥接层后免责声明仍完整；结构化 `data` 始终保留完整上游原文 |

另外 `omitLine()` 对超过 50 个科目 / 8 条检索结果如实写出「共 N 个，展示前 M 个，其余未展示」，不假装全部展示。

## 五、真分页与字段不丢

`data.pagination` 形如：

```json
{
  "requestedPage": "2",
  "currentPage": "1",
  "allPages": "3",
  "allNum": "57",
  "maxResult": "20"
}
```

上游未给某字段时该字段逐字为 `"上游未提供"`，绝不补 1、不猜总页数。回复末行含「来源：ShowAPI 疾病查询 546-2 / 546-3」与免责声明；超长时 `data.truncated=true` 且回复如实标注「已按 QQ 单条消息上限截取」，完整内容可在插件中心「试运行」查看。

## 六、不编造与合规边界（如实标注）

- 未配置 AppKey 不联网、不返回演示疾病数据；0 命中 / 缺凭据 / 上游错误均逐字回原因。
- 医疗安全：返回内容固定带 disclaimer（"仅供参考，不能替代专业医师诊断、治疗与用药建议；如有身体不适请及时就医"），这是负责任的诚实声明，不是伪造的上游限制——上游 546 接口未声明「不得用于终端展示」。
- 路由：因 `scanPlugins` 字典序遍历，`disease-showapi`（d-i）在 `health-showapi`（h）之前被认领，故具体病名优先走本插件；纯养生保健词仍由健康知识插件处理。
- 546 三个接入点均无图片字段，本插件不内联图片（QQ Markdown 不接受本地 dataUrl），绝不编造公网图源。

## 七、错误码

`DISEASE_INPUT_EMPTY` / `DISEASE_INPUT_TOO_LONG` / `DISEASE_KEYWORD_EMPTY` / `DISEASE_EXPLICIT_EMPTY` / `DISEASE_ID_REQUIRED` / `DISEASE_TYPEID_REQUIRED` / `HTTP_NOT_AVAILABLE` / `DISEASE_REQUEST_ERROR` / `SHOWAPI_RES_CODE` / `SHOWAPI_BUSINESS` / `DISEASE_NOT_FOUND` / `DISEASE_DETAIL_NOT_FOUND` / `DISEASE_NO_CATEGORIES` / `DISEASE_DATA_INVALID`。

## 八、已知边界（如实写明）

- 未用真实 AppKey 联调，守卫用假库 + 桩 / 本机真实 HTTP server 往返断言解析、认领、合规与不编造行为本身；填 Key 后在 QQ 实测即见真实疾病内容。
- `credential/test` 仍只真调 1164-2 验证 Key 有效性（已知边界），但「检查连通通过即代表 546 也可用」。
- 未跑 Electron 真机、未发真实 QQ、未真实联网调 ShowAPI、未部署云函数。
