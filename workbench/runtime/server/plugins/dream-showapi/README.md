# 在线周公解梦（ShowAPI 周公解梦 1601 · v1.1.0 二级菜单）

文件夹型插件，接入万维易源 ShowAPI「周公解梦」接口（接口号 **1601**，唯一接入点 `/1601-2` 解梦详细），把上游真实梦境解读映射成 `dream/v1` 结构化结果。**本插件不内置任何解梦数据**；所有内容来自 ShowAPI 真实返回，缺 AppKey / 上游失败 / 0 命中一律如实报错，绝不编造。与菜谱（1164）/ 新闻（109）/ 健康（90）/ 疾病（546）/ 热搜（3628）/ 诗词（1620）/ 黄历（856）/ 号码吉凶（1617）/ 星座运势（872-1）/ 星座配对（872-2）**共用同一份 `showapiAppKey` 凭据**——十五者鉴权完全一致（都是 query 参数 appKey，无需 appSecret / 签名），**填一次即可十五用**。

> 内容参考《周公解梦全书》等民俗资料，**仅供娱乐与参考，请勿迷信、不作为现实决策依据**；上游 1601 接口未声明「不得用于终端展示」，本插件的 disclaimer 是我们负责任添加的诚实声明，而非伪造的上游限制。

## 一、启用前置（照做即可）

1. 在「第三方 API Keys」或「插件中心 → 在线数据源」填入你的 ShowAPI `appKey`（与菜谱/新闻/健康等同一字段，**十五者注册后默认可调用，填一次即可十五用**，应用 id 不用填）。
2. 点「检查连通」：仍只真调 `1164-2` 分类接口并逐字回上游结果，通过即代表新闻 109 / 健康 90 / 解梦 1601 及其余在线插件也可用（鉴权一致）。
3. 插件中心「模块与插件 → 在线数据源」里，把本插件「启用」；需重启桌面端或重扫插件使 `qq.enabled` 生效（若之前已扫过）。

## 二、上游契约（OpenAPI 3.0 逐字核实）

- 基础地址：`https://route.showapi.com/1601-2?appKey={your_appKey}`
- 鉴权：`AppKeyAuth` in=query 参数名 `appKey`，**无 appSecret、无签名**。
- 请求方式：POST / GET，表单编码；参数：
  - `keyWords`（String，**必填**）：梦境关键词（如 `蛇`、`牙掉了`）。
  - `page`（String，可选，默认 `1`）：页码；本插件按 `第N页` / `page=N` 真解析，未指定回 `1`。
- 返回 `showapi_res_body`：
  - `ret_code`：0 成功，其余失败。
  - `contentlist`：结果集合，每项 `{ name: 标题名称, detailList: String[] 解析说明 }`。
  - `maxResult` / `allNum` / `allPages` / `currentPage`：分页信息，**全部逐字取自上游**；`allPages` 缺失时如实标「上游未提供总页数」，绝不猜、绝不编造分页数字。

## 三、QQ 触发用法（一级菜单 → 二级菜单）

### 3.1 不再直接发一个默认解梦内容

主菜单 `🔮 周公解梦` 的 `data` 原为固定示例 `梦见蛇`，点一下就直接回一个预设梦境的解读。v1.1.0 起改为 `data: '周公解梦'`，点击进 `MENU_CATEGORIES` 同名二级菜单（软件端菜单唯一真源 `server/src/data/menuCatalog.js`），**由用户输入自己想解的梦**。

| 按钮 | 填入的前缀 | 用户补完后发出的文本 | 真调接口 |
|---|---|---|---|
| `⌨️ 输入梦境` | `解梦 ` | `解梦 蛇` | `POST /1601-2`（`keyWords=蛇`） |
| `💭 我梦见了…` | `梦见 ` | `梦见 牙掉了` | `POST /1601-2`（`keyWords=牙掉了`） |
| `💤 梦到…` | `梦到 ` | `梦到 飞翔` | `POST /1601-2`（`keyWords=飞翔`） |
| `⬅️ 返回主菜单` | `帮助` | —— | 主菜单 |

三个前缀按钮都是 `enter:false`：只把前缀填进输入框，用户补上**任意**梦境内容后自己发送；插件不内置任何梦境词表或预设解读。`interactionEngine.handleInteraction` 对 `enter:false` 只回「已为你填好指令前缀，请补上参数后发送」，不执行命令、不带键盘。

### 3.2 前缀刻意避开「周公解梦 」（真跑结论，非推测）

`replyCatalog._categoryCmd()` 会 `split(/\s+/)[0]` 退化首词，`categoryByCmd` 用首词匹配 `MENU_CATEGORIES.cmd`。真跑 `replyCatalog.resolve()` 确认：

- `周公解梦` → `menu_category:周公解梦`（一级按钮正确进二级菜单）；
- `周公解梦 蛇` → **仍是 `menu_category`**，只会再次打开二级菜单，**不会查上游**；
- `解梦 蛇` / `梦见 牙掉了` / `梦到 飞翔` / `解梦 蛇 第2页` / `我昨晚梦见蛇` → 全部返回 `null`，真落到 `③ command_defs` 之后、`④ AI` 之前的 `pluginMessage.resolve()` 插件链。

故二级菜单只用 `解梦 ` / `梦见 ` / `梦到 ` 三个前缀，与新闻 109 避开静态命令 `n:"新闻"` 同一处理；**不改核心回复层**、不改 `commandDefs.js`。直接发「周公解梦 X」不会被解梦，请改用上述三个前缀或自然语言「我昨晚梦见蛇」。

### 3.3 关键词提取修好的三处真实缺陷

v1.1.0 前 `extractKeyword` 会把用户输入改坏，v1.1.0 全部修复并真跑验证：

| 输入 | 旧结果 | 新结果 |
|---|---|---|
| `梦见牙掉了` | `牙掉`（把「了」当语气词删掉） | `牙掉了` |
| `我梦见蛇` / `昨晚梦到水` | `我梦见蛇` / `昨晚梦到水`（口语前缀混进 keyWords） | `蛇` / `水` |
| `解梦 蛇 第2页` | `蛇 第2页`（翻页后缀被当梦境词） | `蛇`（页码由 `pageOf` 解析） |

解梦动词只清理一次，避免「梦见看牙」被二次削成「牙」；疑问后缀（是什么意思 / 代表什么 / 吗 / 呢 …）仍照常清理。

### 3.4 真分页与超长回复

- `解梦 蛇 第2页` / `page=2` / 对象入参 `page` 会真发 `page=2`；越界（<1 / >999 / 非数字）如实回 `1`；`pagination{page,currentPage,allPages,allNum,maxResult}` 全部取自上游，回复末尾标真实页码与总条数。
- `pluginMessage.format` 的 `MAX_REPLY_CHARS=1800` 会截断超长回复，插件自行 `clipReply()` 按上限截取并如实标注「已按 QQ 单条消息上限截取；完整内容可在插件中心试运行查看」，保证截取后仍带免责声明；结构化 `items` 始终保留完整上游内容。

### 3.5 认领边界与失败表现

- 只有**显式解梦意图**才会被认领：`解梦 X`、`梦见 X`、`梦到 X`、`梦境 X`、`做梦 X`、`周公解梦`（菜单）。
- **不劫持聊天**：`claim()` 只认含解梦词、且不带「新闻/菜谱/健康」的语句；`你好`、`今天天气`、`红烧肉`、`健康 感冒` 一律不认领，交给既有命令与 AI。
- 命中后返回 Markdown 图文卡，每条含标题 `name` 与逐段解读 `detailList`，末尾固定附 disclaimer。
- 失败如实回原因：缺凭据 / 上游 `-1004` / 0 命中 / 网络超时都会收到一句说明，**不会静默放行把闲聊变成「插件查询失败」**（认领本就基于显式意图）。

## 四、返回形态（`dream/v1`）

```jsonc
{
  "schema": "dream/v1",
  "mode": "search",
  "query": "蛇", "keyword": "蛇",
  "total": 2,
  "pagination": { "page": "1", "currentPage": 1, "allPages": 1, "allNum": 2, "maxResult": "20" },
  "truncated": false,
  "summary": "「蛇」相关梦境解读共 2 条（展示前 2 条）",
  "items": [
    { "type": "dream", "name": "蛇", "detailList": ["...", "..."], "detail": "...\n..." }
  ],
  "sources": [ /* remote-api + remote-doc，逐字记录 keyWords/page 与 showapi_res_id */ ],
  "disclaimer": "梦境解读来源于 ShowAPI 网络资料……仅供娱乐与参考，请勿迷信",
  "replyText": "**「蛇」的梦境解读（共 2 条）**\n1. **蛇**\n   ...\n\n（第 1 / 1 页，共 2 条）\n来源：ShowAPI 周公解梦 1601-2 ……\n梦境解读来源于……仅供参考"
}
```

## 五、不编造边界（铁律）

- 上游字段缺失 → 逐项标「上游未提供 / 缺则空串」，不补占位值；`allPages` 缺失不补 `1`。
- 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示解梦内容。
- 缺 AppKey：如实回「尚未配置在线数据源凭据，请到插件中心保存 AppKey 后再查询」，绝不编造。
- 本插件**无本地数据**：不内置任何梦境解读，所有内容来自 ShowAPI 真实返回。
- 1601-2 无图片字段，恒不展示图片、绝不编造图源。

## 六、与其余十款在线插件的关系

十五者共用 `manifest.network.credential='showapiAppKey'`，`server/src/pluginCredentials.js` 的 `consumer` 标注了全部插件；`server/src/pluginRuntime.js` / `server/src/pluginMessage.js` / QQ 网关 `qqGateway.js` **零改动**——扫描、认领、桥接对所有 `qq.enabled` 插件自动遍历。本轮只改本插件目录、`menuCatalog.js`（二级菜单）与文档 / 凭据说明。

## 七、验证

- `scripts/verify-plugin-dream-showapi.js`（既有守卫，A 源码契约 / B 真实 HTTP 解析 1601-2 / C 凭据双键 / D 入口 / E QQ 两级链路 / G 变异翻红），v1.1.0 演进 A2 锚点为 `form: { keyWords: keyword, page }`。
- `scripts/verify-plugin-dream-upgrade.js`（升级守卫，A 契约 / B 本机 http server 真往返 / C 凭据 / D 入口五类真跑 / E 二级菜单与 QQ 桥接真链路 / G 变异翻红）。
- 无真实 AppKey，未做真实联网联调；填 Key 后在 QQ 实测即可见真实解梦内容。
