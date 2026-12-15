# 毒鸡汤生成插件（ShowAPI 2784-1）

一句话：真调 `https://route.showapi.com/2784-1`，取回 `showapi_res_body.emposion` 的一句原文，
逐字输出。不内置语料、不本地编句、不伪造请求参数。

产品定位来自官方产品页：专为 Z 世代打造的暗黑文学引擎，单次调用可获取 170 字内的灵魂暴击金句，
融合社会热点与网络热梗，每日更新，覆盖职场、催婚等 21 类痛点话题，用反鸡汤实现另类治愈。

---

## 1. 官方接口（逐字核对 OpenAPI 3.0）

文档地址：<https://www.showapi.com/openapi/market/2784.yaml>
产品页：<https://www.showapi.com/apis/poison-chicken-soup-2784>

| 项目 | 官方口径 |
| --- | --- |
| 接口地址 | `https://route.showapi.com/2784-1?appKey={your_appKey}` |
| 请求方式 | `POST` / `GET`（本插件固定 `POST`） |
| Header | `content-type: application/x-www-form-urlencoded`（**非必填**，由主程序固定） |
| 业务请求参数 | **无**。`paths./2784-1.post.parameters` 为 `[]` |
| 鉴权 | `AppKeyAuth`：`type=apiKey, in=query, name=appKey`（无 appSecret / 无签名） |
| 超时 | `x-read-timeout: 5`、`x-connect-timeout: 5` → 插件 `timeoutMs = 5000` |
| 返回格式 | JSON |

外层公共字段：`showapi_res_code`、`showapi_res_error`、`showapi_res_id`、`showapi_fee_num`。

业务体 `showapi_res_body`：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `ret_code` | Number | `0` 生成成功，`-1` 失败 |
| `remark` | String | 错误信息 |
| `emposion` | String | 毒鸡汤文（**官方原始拼写，不是 `emotion`**） |

官方返回示例：

```json
{
  "showapi_res_id": "",
  "showapi_res_error": "",
  "showapi_res_code": 0,
  "showapi_res_body": {
    "ret_code": 0,
    "remark": "",
    "emposion": "你以为只要长得漂亮就有男生喜欢？……这些都是真的！"
  }
}
```

---

## 2. 诚实边界（本插件的核心约束）

产品描述里的下面这些内容，**全部是上游语料的内容特征，不是可传的请求参数**：

- 「170 字内」——官方措辞是「语句长度建议控制在 170 个中文字符以内」，是建议值，不是截断指令；
- 「融合社会热点与网络热梗」「每日更新」——由上游语料维护，本插件不缓存、不筛选、不自行更新；
- 「覆盖职场、催婚等 21 类痛点话题」——官方接入指南明确写 **「不可按主题」**，且**未公布 21 类的完整清单**。

因此实现里：

1. `requestJson({ form: {} })` 恒为空对象，**绝不传** `topic` / `category` / `type` / `scene` / `keyword` 等文档外参数；
2. 命令库「场景打卡」里的职场、催婚等词只是**机器人侧打卡引导标签**，
   回复里会同时写明「仅为打卡标签，接口不支持按主题筛选，本句为上游随机返回」；
   它们**不是官方 21 类分类清单**，也不能保证返回内容命中该话题；
3. 不按场景本地编句、不对上游结果做二次筛选或「主题匹配」，不假装已按主题查询；
4. 上游 `emposion` 逐字原样输出；若超过官方建议的 170 字，**如实标注长度并保留原文**，不截断、不改字。

> 这与既有的「藏头诗 950-1 不臆造『褒贬优先』参数」是同一条铁律：
> 产品宣传语 ≠ OpenAPI 请求参数。未验证的参数一个都不往上游传。

---

## 3. 命令库菜单树

一级备用组件 `menu_poison_soup` / `☠️ 毒鸡汤铺` 放在**命令库页面最下方「一级模板库」**，
默认不占 QQ 主菜单；`command/template_activate` 启用后可替换任意一级按钮，
`command/template_bank` 可收回为备用，状态可回退，只动自身记录。

菜单树唯一真源：`server/src/data/poisonSoupModule.js`，共 **L2:4 + L3:4 + L4:12 = 20 行**。

```
L1  ☠️ 毒鸡汤铺
 ├─ L2 🎲 今日暴击   → ⌨️ 真调按钮「毒鸡汤」「再来一句毒鸡汤」+ 跳场景打卡
 ├─ L2 💼 场景打卡   → L3 四组场景 → L4 十二个场景词 → ⌨️ 真调按钮「毒鸡汤 <场景>」
 ├─ L2 🗓️ 每日一剂   → 每日更新说明 + 真调按钮「毒鸡汤 每日」
 └─ L2 📖 玩法说明   → 官方零参数 / 不可按主题 / 不臆造 / 不编句
```

L3 四组：`职场生存`、`情感催婚`、`钱包身材`、`社交内卷`；
L4 各 3 个场景词，共 12 个。所有场景词都明确标注为非官方分类、非请求参数。

> 触发词按钮（`毒鸡汤`、`再来一句毒鸡汤`、`毒鸡汤 职场` …）**刻意不建同名
> `custom_command`**：QQ 网关的 `lookupTemplate` 优先于插件认领，只有没有同名模板行的
> 按钮才会落到插件真调。目录页按钮才建行，形成逐级下钻。

---

## 4. QQ 接入链路（零网关改动）

```
点一级钮 → userModuleMenuForBot() 只取 parent==='' 的 4 个 L2
        → 点 L2 → lookupTemplate 命中同名行 → 出 L3 键盘
        → 点 L3 → 命中同名 L4 行 → 出场景键盘
        → 点 L4 → 出 enter:true 真调按钮（data = '毒鸡汤 <场景>'）
        → 消息无同名模板 → pluginMessage.resolve() → claim() 认领
        → 真调 2784-1 → 逐字输出 emposion
```

全过程零会话状态、零写库，天然按 `{ownerUserId, botAppId}` 隔离。
`replyCatalog.js` 的顶层过滤扩展为同时支持 `menu_acrostic` 与 `menu_poison_soup`，
其它用户模块行为一字不变。

---

## 5. 共享 AppKey

`manifest.network.credential` = `showapiAppKey`，与菜谱 1164、新闻 109、
唐诗宋词 1620、星座 872、藏头诗 950 等所有在线插件**共用同一凭据**。
`pluginCredentials.CREDENTIALS` 仍只有 1 项，未新增字段、未新增服务卡。

凭据入口：**AI 助手 → 第三方 API Keys / 在线数据源**，填一次全部可用。
明文只由主程序注入请求，插件拿不到。

---

## 6. 失败行为（全链路 fail-closed）

| 情况 | 行为 |
| --- | --- |
| 未配置 AppKey / 凭据读取失败 | 逐字回提示，不回演示金句 |
| 主程序未给 `requestJson` | `HTTP_NOT_AVAILABLE`，插件不自行联网 |
| 请求异常 / 网络错误 | `PS_REQUEST_ERROR`，逐字回原因 |
| `showapi_res_code !== 0` | `SHOWAPI_RES_CODE`，回上游错误码与原因 |
| `ret_code !== 0` | `PS_FAIL`，回 `remark` |
| `emposion` 缺失 / 空 / 非字符串 | `PS_NO_TEXT`，不编造兜底 |
| 无显式触发词 / 撞上别的业务词 | `PS_NO_INTENT`，不认领、不消耗 API 额度 |
| 指令超 40 字 | `PS_INPUT_TOO_LONG` |

`data/notes.json` 的 `builtinQuotes` 恒为 `[]`，不存在任何本地兜底金句。

---

## 7. 文件清单

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | 插件声明：`/2784-1` 白名单、共享凭据、QQ claim、零参数说明 |
| `index.js` | `claim()` / `parseQuery()` / `run()`，真调 + fail-closed |
| `README.md` | 本文件 |
| `data/notes.json` | 显式声明不内置语料 |
| `assets/placeholder.svg` | 插件运行时校验占位图 |
| `server/src/data/poisonSoupModule.js` | 一级备用组件 + 20 行菜单树 |
| `scripts/verify-poison-chicken-soup.js` | 专属守卫（源码契约 / 真跑 / 变异翻红） |

跑守卫：

```bash
cd E:/Desktop/BOTbuddy
node scripts/verify-poison-chicken-soup.js
```
