# 在线热搜（ShowAPI 热搜 3628）

综合全网实时热搜插件，复用既有的「受控 HTTP 通道 + 凭据双键隔离」体系，与菜谱大全 1164、新闻 109、健康知识 90、周公解梦 1601、疾病查询 546 **共用同一份 `showapiAppKey` 凭据**（鉴权完全一致，都是 query 参数 `appKey`）。在 QQ 里只要说出「热搜」，即可直接拿到最新热搜。

## 上游契约（OpenAPI 3.0 逐字核实）

| 接入点 | 说明 | 请求参数 | 业务返回（`showapi_res_body`） |
|---|---|---|---|
| `/3628-1` | 获取热搜 | 无参数 | `list:[{ url, title, summary, rank }]`、`remark`、`ret_code`（0 成功 / -1 失败） |

系统包裹：`showapi_res_code` / `showapi_res_error` / `showapi_res_id` / `showapi_fee_num`。
鉴权：`AppKeyAuth in=query`（参数名 `appKey`，**无需 appSecret / 签名**）。

字段逐字映射：`list[].title` → 热搜标题、`list[].summary` → 简要说明、`list[].rank` → 排名（热度越高越靠前）、`list[].url` → 新闻链接。

## 启用步骤

1. 在「AI 助手 → 第三方 API Keys」或「模块与插件 → 在线数据源」填入 ShowAPI `appKey`（只需 appKey，应用 id 不用填）。
2. 填一次即可**六用**：菜谱大全 1164、新闻 109、健康知识 90、周公解梦 1601、疾病查询 546、热搜 3628。
3. 插件中心「检查连通」会真调 1164-2 分类接口并逐字回上游结果，通过即代表热搜 3628 也可用（鉴权同源）。
4. 插件中心「试运行」输入「热搜」「微博热搜」「今日热搜榜」即可真查。

## QQ 触发对照

| 用户说 | 行为 |
|---|---|
| `热搜` / `查热搜` / `今日热搜榜` / `微博热搜` / `实时热搜` | 认领 → 调 `/3628-1` → 返回 hotsearch/v1 Markdown 卡 |
| `新闻` / `头条` / `热点新闻` | 不认领（交给 news-showapi 处理 109），互不抢 |
| `你好` / `今天天气` / `红烧肉` / `梦见蛇` | 不认领（不劫持闲聊） |

> 路由确定性：`scanPlugins()` 对目录名 `.sort()`，候选顺序 `dream → disease → health → hotsearch → news → recipe`。
> 因此「热搜」会被 `hotsearch-showapi`（h-o）先于 `news-showapi`（n）认领；而普通新闻词不含「热搜 / 热榜」词，仍由 news 处理。

## 字段映射（hotsearch/v1）

`{ schema, mode:'hotsearch', query, keyword, total, summary, items:[{type:'hotsearch', rank, title, summary, url}], sources[], compliance, replyText }`
- 缺字段：逐项标「上游未提供」。
- 0 命中 / 缺凭据 / 上游错误：原样逐字回，绝不编造热搜内容。

## 错误码

| 错误码 | 触发 |
|---|---|
| `HOTSEARCH_INPUT_EMPTY` | 指令为空 |
| `HOTSEARCH_INPUT_TOO_LONG` | 指令超过 40 字符 |
| `HOTSEARCH_EMPTY` | 上游返回 0 条热搜 |
| `SHOWAPI_RES_CODE` | 系统级错误（如 `appKey err`） |
| `SHOWAPI_BUSINESS` | 业务级 `ret_code !== 0` |
| `HOTSEARCH_REQUEST_ERROR` / `HOTSEARCH_HTTP_ERROR` | 受控 HTTP 通道异常 |
| `HTTP_NOT_AVAILABLE` | 主程序未注入受控 HTTP 通道（插件不能自行联网） |

## 合规边界（如实标注，不伪造）

上游 OpenAPI 明确声明：**「仅供内部数据分析、统计及机器学习使用，不得用于终端展示。版权问题请联系新闻发布者。」**
本插件在 `compliance` 字段与 `replyText` 末尾如实标注该声明，**不伪造合规能力**；是否对外展示由使用者自行评估版权与当地合规要求。

## QQ 图文卡片（2026-11-12）

`replyText` 的每条标题改为 `[标题](原文链接)` 可点 Markdown 链接，**正文不再出现裸 URL / 「链接：」行**；链接缺失或非法时退回纯文字，绝不留死链。官方 3628-1 无图片字段，卡片封面由主程序 `server/src/newsCover.js` 从原文页 `og:image` 解析真实公网 https 图源（`manifest.output.cardCover = true`），抓不到就如实无图降级，绝不编造图源；上游若真给了图片字段则逐字映射到 `items[].image` 优先使用。正文按整行预算列条目，尾部来源与合规声明完整保留。

### 实机「没有显示图片卡片」修复（2026-11-12 第 36 轮）

- 封面不再只试第一条原文链接：`pluginMessage` 按展示顺序取**前 3 条真实链接并行解析**、按序取第一个成功；上游 `items[].image` 仍优先；全部失败如实无图降级，绝不编造图源。
- `metaImage` 扩展 `itemprop="image"` / `<link rel="image_src">` / head 内 JSON-LD / 无引号 `content=`，并把无 `</head>` 的残页截断到 `<body>` 之前。
- 上游 `title` / `summary` 偶发含 HTML（如 `<img src=…>`）：统一 `plainText()` 先解实体再去标签，避免半截 HTML 与裸链接漏出；清洗后为空如实标「上游未提供」。
- `coverReason` 走网关日志（不含 URL / AppKey），便于实机定位无图原因。

## 已知边界

- 未用真实 AppKey 联调 3628（无真实热搜数据作联调证据）。
- `credential/test` 仅真调 1164-2 分类接口作连通验证；鉴权同源，通过即代表 3628 可用。
- 热搜接口无参数，故不支持「按关键词筛选热搜」——永远返回当前全网榜单。
