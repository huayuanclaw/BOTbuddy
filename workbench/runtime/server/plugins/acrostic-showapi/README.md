# 藏头诗生成（acrostic-showapi）

基于 ShowAPI **950-1 藏头诗生成** 接口的在线插件。输入关键字即可生成藏头、藏尾、藏中、递增、递减诗句，支持五言 / 七言与三种押韵方式，适用于情书、生日祝福、新婚贺词等场景。

**结果全部来自真实上游生成，插件不内置任何诗句数据、不本地编诗。**

---

## 一、官方接口口径（逐字核对 OpenAPI 3.0）

文档：<https://www.showapi.com/openapi/market/950.yaml> ｜ 接入点：`https://route.showapi.com/950-1?appKey={your_appKey}`（POST/GET + `application/x-www-form-urlencoded`）

| 参数 | 类型 | 必填 | 取值 |
|---|---|---|---|
| `num` | String | 是 | `5` 五言 / `7` 七言 |
| `type` | String | 是 | `1` 藏头 / `2` 藏尾 / `3` 藏中 / `4` 递增 / `5` 递减 |
| `yayuntype` | String | 是 | `1` 双句一压 / `2` 双句押韵 / `3` 一三四押 |
| `key` | String | 是 | 要藏进诗句的字句，**最多八个字** |

返回：`showapi_res_body.ret_code`（`0` 成功）、`showapi_res_body.list`（`string[]`，生成的多组诗句）；系统级 `showapi_res_code` / `showapi_res_error` / `showapi_res_id` 与所有 ShowAPI 接口一致。

### 关于「选词 / 押韵 / 褒贬优先」的诚实说明

官方产品页写着「支持选词、押韵、褒贬优先」，但 **OpenAPI 文档里只有上面 4 个请求参数**：

- **押韵** → 对应真实的 `yayuntype` 三档，插件完整支持；
- **选词** → 官方只提供 `key`（用户自己输入要藏的字句），插件把用户输入的关键词**原样**传入，不替用户选词、不改写；
- **褒贬优先** → 属上游生成模型的内置倾向，官方**没有**提供独立开关。插件不伪造参数、不本地调整褒贬，只通过「情书寄语 / 生日祝福」等场景页引导用户选用合适的字词。

> 未验证或不存在的参数一个都不往上游传：伪造参数即使不报错，也只会被引擎忽略，等于假装功能生效。这是项目的 fail-closed 铁律。

---

## 二、触发语法

```
藏头 <关键字>
藏尾 [五言|七言] [押韵档] <关键字>
藏中 / 递增 / 递减 [五言|七言] [押韵档] <关键字>
作诗 [藏头|藏尾|...] [五言|七言] [押韵档] <关键字>
```

默认值：五言 · 藏头 · 双句一压。押韵档可写 `押韵1|2|3`、`双句一压`、`双句押韵`、`一三四押`。

示例：

| 输入 | 实际请求 form |
|---|---|
| `藏头 易源数据` | `num=5&type=1&yayuntype=1&key=易源数据` |
| `藏尾 七言 生日快乐` | `num=7&type=2&yayuntype=1&key=生日快乐` |
| `藏中 五言 押韵2 一帆风顺` | `num=5&type=3&yayuntype=2&key=一帆风顺` |
| `递增 五言 心想事成` | `num=5&type=4&yayuntype=1&key=心想事成` |
| `作诗 藏尾 七言 双句押韵 万事如意` | `num=7&type=2&yayuntype=2&key=万事如意` |

关键字超过 8 个字会**如实拒绝**并提示缩短，不会悄悄截断后假装成功。

---

## 三、凭据：与菜谱 / 新闻共用同一 AppKey

本插件 `manifest.network.credential = "showapiAppKey"`，与

`recipe-showapi` / `news-showapi` / `health-showapi` / `dream-showapi` / `disease-showapi` / `hotsearch-showapi` / `poetry-showapi` / `lunar-showapi` / `number-fortune-showapi` / `horoscope-showapi` / `horoscope-pairing-showapi`

**完全共用同一份凭据**（`AppKeyAuth in=query`，域 `route.showapi.com`，无需 appSecret / 签名）。

- 配置入口：桌面端「AI 助手 → 第三方 API Keys / 在线数据源」，`showapiAppKey` 填一次即可；
- 归属严格按 `{ownerUserId, botAppId}` 双键隔离，插件永远拿不到明文，明文只由主程序注入 query；
- **没有新增任何凭据字段或第四张服务卡**。

`manifest.network` 双白名单：`allowHosts = ["route.showapi.com"]`、`allowPaths = ["/950-1"]`，超时 8000ms、响应上限 256KB。

---

## 四、命令库菜单（一级备用组件 + 二~四级按钮）

一级按钮定义真源：`server/src/data/acrosticModule.js`（`menu_acrostic`，备用组件，放在**一级模板库**里，可随时启用 / 替换任意一级按钮 / 收回回退）。

```
L1  ✍️ 藏头诗创作（menu_acrostic · 一级模板库备用组件）
 ├─ L2  🖊 藏头作诗      → L3 五言藏头 / 七言藏头 → L4 三种押韵 → 输入关键字
 ├─ L2  🪶 藏尾作诗      → L3 五言藏尾 / 七言藏尾 → L4 三种押韵 → 输入关键字
 ├─ L2  💌 情书祝福      → L3 情书 / 生日 / 新婚 / 升学（enter:false 前缀，用户补名字）
 ├─ L2  📖 作诗说明      → 参数与用法说明（含上述「选词 / 褒贬」诚实边界）
```

- 二~四级行带 `parent` 字段形成目录树，`command/list` 投射到桌面命令库；节点银行（`command/node_bank` 等）按 2/3/4 级分组照常生效；
- QQ 侧：L1 进子菜单（`userModuleMenuForBot`），逐层点按钮命中同名 `custom_command` 的 `reply + keyboard` 下钻；
- 末层按钮 `enter:false`，只把「藏头 五言 押韵1 」这类前缀填进输入框，用户补上自己的关键字后发送 → 插件 `claim()` 认领 → 真调 950-1。

---

## 五、失败与不编造

| 情况 | 行为 |
|---|---|
| 未配置 AppKey | `SHOWAPI_CREDENTIAL_MISSING`，主程序注入层直接拦下，**不发 HTTP** |
| `showapi_res_code !== 0` | 逐字回上游错误码与原因 |
| `ret_code !== 0` | 逐字回上游原因 |
| `list` 为空 / 缺失 / 全空串 | `AC_NO_POEM`，如实说明上游没给诗句 |
| HTTP 超时 / 非 JSON / 非 200 | 错误码原样透传 |
| 非意图消息（插件中心试运行） | `decline: true` 静默放行，绝不把闲聊变成错误卡片 |

诗句逐条**原样**输出，不补句、不改字、不排序、不编造第 N 首。所有回复固定带娱乐免责声明。

---

## 六、文件清单

```
manifest.json        插件声明（唯一配置真源）
index.js             入口：claim / parseQuery / run
README.md            本文件
assets/placeholder.svg  占位图（本插件不出图）
data/notes.json      不内置诗句数据的显式声明
```
