# hotwords-showapi · 网络搜索热词排行（ShowAPI 313）

> 官方产品说明原文：**每日更新两次，提供各分类下的热门搜索词汇，帮助您了解网络热点趋势。**
> 本插件只做「真调 → 逐字展示」，不内置任何热词、不缓存榜单、不推断分类。

## 1. 官方真值（逐字核对 OpenAPI 3.0）

文档：`https://www.showapi.com/openapi/market/313.yaml`（openapi 3.0.3，title「网络搜索热词排行」）

| 项 | 官方真值 |
|---|---|
| 接入点 | **2 个**：`/313-1` 网络搜索热词分类查询、`/313-2` 网络热搜词排行 |
| HTTP 方法 | YAML 的 `paths` 两段都**只有 `post`**（页面写「POST/GET」，实现按 YAML 用 POST） |
| 鉴权 | `AppKeyAuth (in=query, name=appKey)`，无 appSecret / 无签名 |
| 超时 | `/313-1` read 5s / connect 5s；`/313-2` read 10s / connect 5s → 插件统一 `timeoutMs=10000` 覆盖两者 |
| 系统包裹 | `showapi_res_code` / `showapi_res_error` / `showapi_res_id` / `showapi_fee_num` |

### /313-1 分类查询

- `post.parameters: []`，`requestBody(application/x-www-form-urlencoded)` 的 schema **没有任何 properties** ⇒ **零业务参数**。
- 返回 `showapi_res_body.ret: [{ tab: string, category: string[] }]`、`showapi_res_body.ret_code`。
- 官方返回示例只有一个 `tab: novel`，`category` 给的是 `["全部类型","都市","玄幻", ...]`。

### /313-2 热词榜

- `post.parameters: []`；业务参数**全部在 `requestBody(application/x-www-form-urlencoded)`**：

| 参数 | 必填 | 官方描述 |
|---|---|---|
| `tab` | **是** | 主分类字符串（英文参数）例如 `star`；可调用【网络热搜词分类查询】看主分类参考 `tab` 字段 |
| `category` | 否 | 子分类中的类别（汉字参数），例如 `game` 中的「单机游戏」 |
| `country` | 否 | 按地区分类（汉字参数），并不是所有分类都能按地区分类 |

- 返回 `showapi_res_body.list: [{ level, name, num, trend }]`、`showapi_res_body.ret_code`：
  - `level` 热搜级别分数（分高则排名高）、`name` 热搜词、`num` 排名、`trend` 趋势（**up 为升 / down 为降低 / same 为持平**）。

**参数位置是本轮最易踩的坑**：313 的 `tab/category/country` 在 **requestBody 表单体**，所以插件一律走 `form`，`query` 恒空；只有 `appKey` 鉴权才在 URL query。这与上一轮 2219 生肖运势的 `sx/needTomorrow/needMonth` **全部 `in: query`** 恰好相反，绝不能照抄。

```js
r = await c.requestJson({
  path: '/313-2', method: 'POST', credential: 'showapiAppKey',
  form: { tab: 'novel', category: '都市' }, query: {}
})
```

## 2. 诚实边界（不臆造）

1. **分类清单没有公布枚举**。`realtime`（313-2 示例）、`novel`（313-1 返回示例）、`star`（313-1 描述举例）、`game`（313-1 描述举例）都只是**官方示例值**，不是完整分类清单。插件不内置 tab 列表、不硬编码、不推断；完整清单只能真调 `/313-1` 取回。菜单里的示例按钮一律标注「官方示例值」。
2. **「每日更新两次」是上游语料更新频率**，不是本地缓存策略。本插件不缓存、不本地生成热词，每次点击都真调一次。
3. **`country` 的文档不一致**：`/313-2` 描述写「可调用【网络热搜词分类查询】看分类中是否有 country 列表」，但 `/313-1` 的 OpenAPI 返回 schema 只声明 `tab` 与 `category` 两个字段。插件对 `country` 只做 `Array.isArray` 容错逐字展示（**上游真给才显示**），不伪造结构、不声称官方一定有此字段。
4. **category 与 country 都是自由汉字串，官方无区分标记**。若按位置猜第三个 token 会静默查错维度，因此插件强制 `子类=` / `地区=` 显式前缀，绝不猜。
5. **`tab` 必填，缺省只给引导，绝不默认 `realtime`**，也不消耗 API。
6. **没有图片 / 原文链接字段** → `output.cardCover=false`，不做封面解析、不编造图源。
7. 字段逐字来自上游：缺 `num` / `level` / `trend` 就显示「上游未提供」，绝不补占位数值。

## 3. 与既有 `hotsearch-showapi`（3628-1）的关系

| | 3628-1 既有「在线热搜」 | 313 本插件 |
|---|---|---|
| 参数 | 无 | `tab` 必填 + `category` / `country` 可选 |
| 返回 | `list:[{url,title,summary,rank}]`，带原文链接 | `list:[{level,name,num,trend}]`，无链接 |
| 版权声明 | 上游明确「不得用于终端展示」 | 官方产品说明只写「每日更新两次」 |
| QQ 触发词 | 「热搜 / 热榜」 | **只用「热词」** |

两者**并存、互不替代**。为避免抢认领：

- 本插件目录名 `hotwords-showapi` 按 `.sort()` 排在 `hotsearch-showapi` 之后，既有插件优先遍历；
- `claim()` 的 `STOP_RE` 明确包含「热搜 / 热榜」，对所有含这两个词的消息一律放行；
- 菜单与触发串一律用「热词」，不出现「热搜 / 热榜」；
- `verify-plugin-hotsearch-showapi.js` E1/E3/E4 与 `verify-plugin-news-showapi.js` E2 的「热搜」认领契约因此完全不受影响。

## 4. 指令语法

| 输入 | 行为 |
|---|---|
| `热词分类` / `查热词分类` / `热词类别` / `分类热词` / `热词目录` | 真调 `/313-1`，`form: {}`，列出上游 `ret[]` |
| `热词榜 realtime` | 真调 `/313-2`，`form: { tab: 'realtime' }` |
| `热词 novel` | 同上（`热词` 是 `热词榜` 的简写） |
| `热词榜 novel 子类=都市` | 加上 `category` |
| `热词榜 realtime 地区=中国` | 加上 `country` |
| `热词榜 novel 子类=都市 地区=中国` | 三个参数齐发 |
| `热词榜`（无 tab） | **不联网**，只回引导，让先去查分类 |

`tab` 只做英文字符形态校验（`/^[A-Za-z][A-Za-z0-9_-]*$/`），不做白名单枚举 —— 真值以 `/313-1` 返回为准。

## 5. 命令库与 QQ 菜单

一级备用组件 `menu_hot_words` / **📈 热词趋势馆** 放在命令库页面最下方「一级模板库」，默认不占主菜单，可启用替换任意一级按钮、可收回回退，只动自身记录。菜单树 L2:4 / L3:4 / L4:12 共 20 行：

```
L1 📈 热词趋势馆
 ├─ L2 🔍 分类清单   → 真调「热词分类」+ 说明「分类必须真调获取」
 ├─ L2 📊 分类榜单   → L3 四组（官方示例 tab / 自定义 tab / 子类 / 地区）→ L4 十二页
 ├─ L2 🧩 子类与地区 → 「子类=」「地区=」显式前缀说明
 └─ L2 📖 玩法说明   → 官方 3 参数 / 每日两次 / 不臆造 / 与 3628 的区别
```

**真调按钮刻意不建同名 `custom_command`**：QQ 网关 `lookupTemplate` 优先于插件认领，只有没有同名模板行的 `enter:true` 按钮才会落到 `pluginMessage.resolve()` → `claim()` → 真调；目录按钮才建行，逐级下钻。零网关改动、零会话状态。

## 6. 共享 AppKey

与 `recipe-showapi`（1164）、`news-showapi`（109）、`hotsearch-showapi`（3628）、`horoscope-showapi`（872）、`acrostic-showapi`（950）、`poison-soup-showapi`（2784）、`zodiac-horoscope-showapi`（2219）等**共用同一个 `showapiAppKey`**。`server/src/pluginCredentials.js` 的 `CREDENTIALS` 仍只有 1 项，未新增凭据字段、未新增服务卡；凭据入口仍是「AI 助手 → 第三方 API Keys」。AppKey 由主程序注入 `query.appKey`，插件永远拿不到明文。

## 7. 失败行为（fail-closed）

缺凭据 / `showapi_res_code !== 0` / `ret_code !== 0` / `ret` 或 `list` 为空 / 网络异常 / 受控 HTTP 通道缺失 / 无 tab / 参数歧义 —— 全部逐字回原因，**绝不用演示热词兜底**。`data/notes.json` 显式声明 `builtinWords: []`、`builtinTabs: []`。

## 8. 文件清单

```
server/plugins/hotwords-showapi/
 ├─ manifest.json          两个官方路径白名单 / 10s 超时 / 共用凭据 / qq.claim
 ├─ index.js               claim / parseQuery / run / 两套字段映射
 ├─ README.md              本文件
 ├─ data/notes.json        显式声明不内置热词与分类
 └─ assets/placeholder.svg 插件资源占位图
server/src/data/hotWordsModule.js   一级备用组件 + 20 行菜单树唯一真源
scripts/verify-hot-search-ranking.js 专属守卫（含变异翻红）
```
