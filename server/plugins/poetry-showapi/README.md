# 在线诗词（ShowAPI 1620）

接入万维易源 ShowAPI「唐诗宋词元曲等诗词查询」接口（接口号 1620）的文件夹型插件，把上游朝代 / 诗人 / 诗词映射成 `poetry/v1` 结构化结果。官方定位（逐字核实）：

> 本API提供集成唐诗、宋词、元曲等古典诗词的查询服务，汇集众多诗人作品，助您便捷探索中国古典文学精髓。

一级菜单「📜 唐诗宋词」点进去是**同名二级菜单**，可输入任意**诗名 / 人名 / 朝代**，不再只发一个固定示例「静夜思」。三个接入点 1620-3 / 1620-4 / 1620-5 全部真接，官方 `page` 真分页、`note` 标签原样保留。

## 接入点与字段映射（OpenAPI 3.0 逐字核实）

| 接入点 | 官方说明 | 模式 | 请求参数 | 返回关键字段 |
|---|---|---|---|---|
| `/1620-3` 查询朝代列表 | 提供查询朝代列表的API接口，可检索如宋代、唐代、南北朝等朝代的诗词信息。 | overview / dynasty 第一步 | 无 | `dynastyInfo:[{dynasty, dynastyId}]` |
| `/1620-4` 人名或朝代查询诗人 | 这是一个诗词查询API的接口，可根据朝代ID或诗人名称检索诗人信息。 | poet / dynasty 第二步 | `dynastyId` / `poet` / `page` | `poetInfo:[{poet, poetId, dynasty, dynastyId, biography}]`、`allPages` / `currentPage` / `allNum` / `maxResult` |
| `/1620-5` 名称查询诗词列表 | 提供诗词查询接口，通过诗人ID获取对应的诗词集合。 | poem / poet 补全 | `poetId` / `title` / `page` | `poemInfo:[{title, dynasty, dynastyId, poemId, poetId, poet, note, contentlist:[{original, translation, annotation}]}]`、`allPages` / `currentPage` / `allNum` / `maxResult` |

系统包裹：`showapi_res_code` / `showapi_res_error` / `showapi_res_id`；业务包裹：`showapi_res_body{ ret_code, remark, ... }`。本插件同时校验 `showapi_res_code !== 0` 与 `ret_code !== 0`，逐字回上游错误。官方 `title` 明确 **「诗词名称（不支持模糊查询）」**，查不到即如实回「未收录」。三个接入点均为 query 参数 `appKey`。

## 模式分派

`claim`（`isPoetryIntent`）只认显式诗词意图；`run` 内 `parseIntent` 再细分。**二级菜单显式前缀优先**，其余按 诗名 > 诗人 > 朝代 > 泛词：

- **poem 诗词名**：`查诗 <任意诗名>` 或命中已知诗名词 → `/1620-5`（title=诗名）
- **poet 诗人**：`找诗人 <任意人名>` 或命中已知诗人名 → `/1620-4`（poet=人名）取 `poetId` 后，再调 `/1620-5`（poetId）补全其代表诗词
- **dynasty 朝代**：`朝代 <任意朝代>` 或命中「朝代+体裁」词 → `/1620-3` 匹配 `dynastyId` 后，再调 `/1620-4`（dynastyId）列该朝诗人
- **overview 泛词**：`诗词总览` / `朝代总览` 或仅含「古诗 / 诗词」等泛词 → `/1620-3` 列出可查朝代作为引导

**任意关键词**：`查诗 春望`、`找诗人 王维`、`朝代 两汉` 里的关键词由用户任意输入，**不要求命中内置词表**。内置 `POEMS` / `POETS` / `DYNASTY_NAMES` 只用于判断「是否诗词意图」，真正的 `dynastyId` 永远来自 `/1620-3` 上游返回的 `dynastyInfo`，绝不用本地词表推算。

## QQ 触发对照（一级菜单 → 二级菜单）

二级菜单 3 行 8 钮：`📖 查诗名` / `✍️ 找诗人` / `🏛️ 按朝代`（三个 `enter:false` 前缀，只填前缀、用户补内容后自己发送）、`📚 唐诗` / `🎵 宋词` / `🎭 元曲`、`🗂️ 朝代总览` / `⬅️ 返回主菜单`。

| 你说 | 模式 | 真实调用 |
|---|---|---|
| 查诗 春望 / 静夜思 | poem | `/1620-5`（title=诗名） |
| 找诗人 苏轼 / 李白 | poet | `/1620-4` + `/1620-5`（poetId） |
| 朝代 两汉 / 唐诗 / 元曲 | dynasty | `/1620-3` + `/1620-4`（dynastyId） |
| 朝代总览 / 诗词总览 / 古诗 | overview | `/1620-3` |
| 查诗 春望 第2页 / `page=2` | poem（真分页） | `/1620-5`（title + page=2） |

**指令前缀刻意不用「唐诗宋词 」**：真跑 `replyCatalog.resolve()` 确认 `_categoryCmd()` 会退化首词，`唐诗宋词 静夜思` 只会**再次打开二级菜单**，不查上游。用 `查诗 ` / `找诗人 ` / `朝代 ` 三个前缀才真正落到 `pluginMessage.resolve()` 插件链（与新闻 109 避开静态 `n:"新闻"`、解梦 1601 避开分类首词同一处理），未改 `replyCatalog.js` / `commandDefs.js`。

`scanPlugins()` 按目录名 `.sort()` 升序遍历，`poetry-showapi`（p）排在 `news-showapi`（n）之后、`recipe-showapi`（r）之前；本插件只认诗词意图，**不与新闻 / 菜谱 / 健康 / 解梦 / 疾病 / 热搜抢认领**。`recipe-showapi` 的宽松 claim 也会认领「静夜思」等短文本，但目录序在 poetry 之后，不会截胡。

## 真分页与字段不丢

- 官方 `/1620-4` `/1620-5` 都支持 `page` 并返回 `allPages` / `currentPage` / `allNum` / `maxResult`。v1.1.0 起按「第N页 / page=N」真传 `page`，四个字段逐字回显在 `result.pagination` 与回复末尾；上游缺失一律标「上游未提供」，绝不猜页数或条数。`/1620-3` 为无参数接入点、官方未提供分页字段，如实说明。
- 官方 `/1620-5` 返回示例含 `note` 标签（如「辞赋精选，高中文言文，古文观止，写景，饮酒，感叹，哲理」），v1.1.0 起原样保留到 `poems[].note` 并在回复展示；上游没给就是空串、不展示，绝不编造标签。
- 上游返回超过展示上限时，回复如实写出「共 N 首，本条展示前 M 首，其余未展示」，不丢内容也不假装全部展示；结构化 `data` 始终保留完整上游结果。
- 长篇古文（原文 + 译文 + 注释）可超 QQ 单条 1800 字符上限。`clipReply()` **只截中间正文、末尾三行（分页 / 空行 / 来源 + 免责声明）原样保留**，并如实标注「已按 QQ 单条消息上限截取」，不会把内容声明切掉；完整内容可在插件中心「试运行」查看。

## 共用 AppKey（填一次即可十五用）

本插件与 `recipe-showapi`（1164）/ `news-showapi`（109）/ `health-showapi`（90）/ `dream-showapi`（1601）/ `disease-showapi`（546）/ `hotsearch-showapi`（3628）**共用同一份 ShowAPI AppKey**——ShowAPI 对十五者的鉴权完全一致（query 参数 `appKey`，无需 appSecret / 签名）。在「插件中心 → 在线数据源」或「AI 助手 → 第三方 API Keys」填一次即可十五用（全站共十五者注册后默认可调用）。

## 不编造 / 合规边界

- 上游字段缺失 → 逐项标「上游未提供」，不补占位值。
- 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，**绝不编造**诗词内容，不编演示诗词。
- 内容声明：诗词来自 ShowAPI 古典文学数据库，**仅供学习赏析**；引用 / 商用请自行核实版权与出处（写入 `disclaimer` 字段与 `replyText` 末尾，截取时也不丢）。
- 上游 1620 接口未声明「不得用于终端展示」类限制，故采用「来源标注 + 学习赏析用途声明」的诚实模式，不伪造任何合规能力。

## 启用 / 卸载

- 启用：确保 `manifest.json` 存在且 `qq.enabled=true`，在「插件中心」点「重新扫描」即可；启用状态按 `{ownerUserId, botAppId}` 存 `bot_config.disabled`，fail-closed。
- 卸载：点卡片「卸载」并二次确认，平台会真实删除 `server/plugins/poetry-showapi/` 整个目录（含数据 / 资源 / 本 README，不可恢复）；AppKey 凭据独立保存，不随卸载清空。

## 已知边界

- `/1620-3` 朝代列表无关键词模糊检索，`/1620-5` 的 `title` 官方明确不支持模糊查询；因此诗名 / 人名必须能精确命中上游记录，否则如实回「未收录」，不做同义扩展、不编造。
- 本插件不内置任何诗词数据；全部来自 ShowAPI 实时返回。
- 未配置 / 上游失败 / 0 命中一律如实报错，不发请求、不编造诗词内容。
- 未使用有效 AppKey 真实联网验证（守卫 B 段为本机 http server 桩往返）、未跑 Electron GUI 真机、未发真实 QQ 消息、未部署云函数。
