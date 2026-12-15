# zodiac-horoscope-showapi · 生肖运势查询（ShowAPI 2219-1）

> 在线插件，真调 ShowAPI **2219-1**，按 12 生肖取回**今日 / 明日 / 本月**运势。
> 与菜谱 1164、新闻 109、唐诗宋词 1620、星座 872、藏头诗 950、毒鸡汤 2784
> **共用同一个 `showapiAppKey`**，在「AI 助手 → 第三方 API Keys」填一次即可全部使用。

## 1. 官方口径（逐字核对 OpenAPI 3.0）

文档：<https://www.showapi.com/openapi/market/2219.yaml>（生成时间 2026-11-11）
产品页：<https://www.showapi.com/apis/zodiac-horoscope-2219>

| 项 | 官方真值 |
|---|---|
| 接入点 | **仅 1 个**：`POST https://route.showapi.com/2219-1?appKey={your_appKey}`（paths 里只有 `post`） |
| 鉴权 | `AppKeyAuth (type=apiKey, in=query, name=appKey)`，无 appSecret、无签名 |
| 超时 | `x-read-timeout: 15` / `x-connect-timeout: 15` → `network.timeoutMs = 15000` |
| 更新频率 | 官方页面原文：**每两小时更新12生肖最新运势** |

### 请求参数（共 3 个，**全部 `in: query`**）

| 参数 | 必填 | 取值 | 官方描述 |
|---|---|---|---|
| `sx` | **是** | `shu` `niu` `hu` `tu` `long` `she` `ma` `yang` `hou` `ji` `gou` `zhu` | 十二生肖（官方在 description 里逐字列出这 12 个拼音） |
| `needTomorrow` | 否 | `1` | 1为需要（默认不需要） |
| `needMonth` | 否 | `1` | 1为需要（默认不需要） |

**没有任何第 4 个参数**；`Header content-type: application/x-www-form-urlencoded` 标注为「否 / 非必填」，由主程序固定。

> 因为三个业务参数全部 `in: query`，插件走 `spec.query` 传参、`spec.form` 恒为 `{}`。
> 项目里 `lunar-showapi` 的 `ymd` 曾有「旧版误放 POST 表单」的真实修复先例，本插件沿用该口径。
> `appKey` 由主程序 `pluginRuntime.makeRequestJson` 注入 URL，插件拿不到明文。

### 返回体（字段名逐字取自官方 YAML）

外层信封：`showapi_res_code` / `showapi_res_error` / `showapi_res_id` / `showapi_fee_num`。

`showapi_res_body`：

| 字段 | 说明 |
|---|---|
| `ret_code` | 0 成功，其它失败 |
| `remark` | 提示信息 |
| `shenxiao` | 生肖中文（如「申猴」） |
| `sx` | 属相拼音 |
| `day` | 今日运势（12 字段） |
| `tomorrow` | 明日运势（7 字段，需 `needTomorrow=1`） |
| `month` | 本月运势（8 字段，需 `needMonth=1`） |

- `day`：`time` / `love_txt` / `love_star` / `career_txt` / `career_star` / `money_txt` / `money_star` / `lucky_noble` / `lucky_jewelry` / `lucky_color` / `lucky_num` / `lucky_direction`
- `tomorrow`：`time` / `love_txt` / `love_star` / `career_txt` / `career_star` / `money_txt` / `money_star`
- `month`：`time` / `total_txt` / `summary_txt` / `love_txt` / `career_txt` / `money_txt` / `health_txt` / `advice_txt`

## 2. 诚实边界：产品描述 ≠ 请求参数

官方产品页写「可获取每日每月运势，包括**桃花、事业、财运**等，以及 **12 生肖注意事项、开运转运小窍门，提供个性化运势指导**」。这些全是**上游返回字段的内容特征**，不是可传的请求参数：

| 产品说法 | 真实来源（返回字段） |
|---|---|
| 桃花 | `love_txt` + `love_star` |
| 事业 | `career_txt` + `career_star` |
| 财运 | `money_txt` + `money_star` |
| 注意事项 / 开运转运小窍门 | `day` 的 `lucky_noble` / `lucky_jewelry` / `lucky_color` / `lucky_num` / `lucky_direction`，`month` 的 `advice_txt` / `summary_txt` |
| 每日每月运势 | 查询范围 `day` / `tomorrow` / `month`，不是本地缓存周期 |
| 个性化运势指导 | 按用户选定的 `sx` + 周期取回上游对应内容，本地不撰写任何指导 |

因此本插件：

- **绝不传** `topic` / `type` / `dimension` / `scene` 等文档外参数，官方也**不支持按维度筛选**；
- 命令库里的「桃花 / 事业 / 财运」只是**字段分组展示名**，不是请求参数；
- **不内置任何运势语料**（`data/notes.json` 里 `builtinReadings: []`），不本地生成、不改写、不补写、不美化上游文字；
- 未识别的上游字段原样收进「其它上游字段」，绝不补写官方没给的字段；
- `sx` 是唯一必填参数：用户不给生肖就返回引导，**绝不默认猜一个生肖**，也不按当天日期推算。

## 3. 命令库菜单树（唯一真源 `server/src/data/zodiacModule.js`）

一级备用组件 `menu_zodiac_horoscope` / **🐲 生肖运势馆** 放在「命令库 → 一级模板库」，默认不占主菜单，
可启用替换任意一级按钮、可收回回退，只动自身记录。`spec.commands` 共 **20 行：L2:4 / L3:4 / L4:12**：

```
L1 🐲 生肖运势馆
 ├─ L2 🐭 挑选生肖 → L3 四组（鼠牛虎 / 兔龙蛇 / 马羊猴 / 鸡狗猪）→ L4 十二生肖
 │                   每个 L4 页给 3 个真调按钮：今日 / 明日 / 本月
 ├─ L2 🌅 今日运势 → day 12 字段说明 + 3 个真调示例按钮
 ├─ L2 🗓️ 明日与月运 → needTomorrow / needMonth 说明 + 3 个真调示例按钮
 └─ L2 📖 玩法说明 → 官方 3 参数 / 不臆造 / 不编句 / 每两小时更新
```

**关键分层**：真调按钮的 `data`（如 `生肖运势 鼠 今日`）**刻意不建同名 `custom_command`**——
QQ 网关 `lookupTemplate()` 优先于插件认领，只有无同名模板行的 `enter:true` 按钮才会落到
`pluginMessage.resolve()` → 本插件 `claim()` → 真调 2219-1。目录按钮才建行、逐级下钻。
零网关改动、零会话状态、天然按 `{ownerUserId, botAppId}` 隔离。

模块名带「馆」、触发词不含裸「今日 / 本月」，并让位 12 星座与其它业务词，均为避免撞车 / 劫持。

## 4. 失败行为（全链路 fail-closed）

| 情况 | 行为 |
|---|---|
| 未给生肖（`sx` 缺失） | 返回引导文案，**不发起请求**、不消耗额度 |
| 缺凭据 / 受控 HTTP 通道不可用 | 原样透传错误码，不假装查到 |
| `showapi_res_code ≠ 0` | 逐字回系统级错误 |
| `ret_code ≠ 0` | 逐字回 `remark` |
| 对应周期对象缺失或全空 | `ZODIAC_NO_SECTION`，不用内置文案兜底 |
| 网络异常 / 超时 | 逐字回异常原因 |
| 非意图文本（插件中心试运行） | `decline` 静默放行，零外部请求 |

## 5. 文件清单

| 文件 | 作用 |
|---|---|
| `manifest.json` | 插件声明：`/2219-1` 白名单、凭据名、`qq.claim=true`、官方 3 参数口径 |
| `index.js` | `claim()` / `parseQuery()` / `officialQuery()` / `mapSection()` / `run()` |
| `README.md` | 本文件 |
| `data/notes.json` | 显式 `builtinReadings: []`，不内置运势语料 |
| `assets/placeholder.svg` | 插件运行时校验占位图 |

---

**本插件未跑 GUI 真机、未向 QQ 真实发消息、未对 ShowAPI 发起真实联网请求**；
逻辑由 `scripts/verify-zodiac-horoscope.js` 的 mock `requestJson` 守卫验证，
线上真调需在「AI 助手 → 第三方 API Keys」填入 ShowAPI AppKey 后实测。
