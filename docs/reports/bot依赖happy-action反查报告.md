# QQ bot 命令对 happy* 依赖反查报告

> 日期：2026-09-05　范围：BOTbuddy webhook ↔ flower-miniprogram(huahui) 双向调用链  
> 背景：huahui 65 个 `wx-server-sdk@2.6.3` 云函数已批量升级到 latest，本报告回答"QQ bot 命令到底依赖哪些 happy*"，以确定云端哪些云函数必须部署、哪些其实与 bot 无关。

---

## 一句话结论

**QQ bot（BOTbuddy webhook）对 flower 的依赖只有 `qq-bot-api` 一个 HTTP 云函数，且只发 `bind/check`、`garden/getList` 两个 action——都不是 `happy/*`，也从不调用任何独立的 `happyXxx` 云函数。**

`happy/*`（网关内嵌版）和 40+ 个独立 `happyXxx` 云函数（小程序版）是**同一套花园业务的两份实现**，消费方完全不同。

---

## 一、两条调用链（务必分清）

### 链 A：QQ bot 触发（走 flower HTTP 网关）

```
QQ 群/私聊命令
  → BOTbuddy qq-bot-webhook (webhook 云端)
      → 命令分发
          ├─「绑定 <码> / bind」→ _flowerApi({action:'bind/check'}, qqId)
          ├─「我的花园 / 花园」→ _flowerApi({action:'garden/getList'}, qqId)
          └─「花园游戏 / happy」→ 走 webhook【内置】_ggGarden（独立，不碰 flower）
  → huahui qq-bot-api (唯一被依赖的 flower 云函数，HTTP)
      → X-QQ-ID 头解析绑定用户 → 读写 my_garden 真实数据
```

- 证据：`qq-bot-webhook/index.js` 中 `_flowerApi(...)` 仅 3 处调用，action 仅 `bind/check` ×2、`garden/getList` ×1（行 515 / 571 / 633）。
- `c === 'happy'` 命令词在行 1692 触发 `_ggGarden`，是 webhook 内置 `garden_state` 集合的游戏，**与 flower 完全无关**。

### 链 B：小程序花园操作（走独立云函数）

```
小程序 pages/garden/*（garden.js / bind.js / exchange / collection / decoration …）
  → wx.cloud.callFunction({ name: 'happyWater' / 'happyPlant' / 'happyMyGarden' / … })
  → 独立 happyXxx 云函数（huahui），用 _openid 身份
```

- 消费者是**小程序用户**，不是 QQ bot。共引用 35 个不同 happy* 云函数名。

---

## 二、flower `qq-bot-api` 内部的 happy/* 是什么？

`qq-bot-api/index.js`（约 2560 行）把花园逻辑**内嵌为本地函数**，非调用独立云函数：

- `happy/water`→`happyWater(data)`、`happy/plant`→`happyPlantSeed(data)`、`happy/sign_in`、`happy/rank`、`happy/shop`、`happy/exchange_gold`…共 14 个 action（行 136–149）。
- 这些 `happyXxx(...)` 函数定义在 index.js **行 428 起**（happyMyGarden/happyWater/happyFertilize/happyPesticide/happyHarvest/happyHarvestAll/happyPlantSeed/happyRemoveDead/happySignIn/happyRank/happyShopList/happyUserInfo/happyExchangeGold/happyExchangePoints），直接操作数据库。
- qq-bot-api 全文件仅 5 处 `cloud.callFunction`，目标为 `getWeather / aiGardener / myGardenManager / distributor`，**无一处调用独立 happy 云函数**。

> 含义：**QQ bot 通过 qq-bot-api 触发花园操作时，用的就是这份内嵌实现，不需要任何独立 happy 云函数在线**。独立 happyXxx 云函数即使全是 2.6.3 甚至不在线，都不影响 QQ bot 命令。

---

## 三、独立 happy* 云函数：谁在用、哪些该部署

独立 happy* 云函数（40+ 个目录）只被**小程序花园页面** `callFunction` 调用。小程序端实际引用到的 35 个：



> 它们是否要部署/升级，取决于**你想不想让小程序花园功能正常**，与 QQ bot 无关。既然本次 65 个都升到 latest 了，若要小程序花园可用，需把这些（含未在小程序直接引用但被 happyAdmin 等间接用的）一并「上传并部署：云端安装依赖」。

---

## 四、本次 65 个已升 latest 的与部署建议

本次已改 65 个（2.6.3→latest）。其中**与 QQ bot 绑定链路直接相关、必须部署**的（链 A 会用到的）其实只有 flower 侧的 `qq-bot-api`（此前已单独升过并 curl 通 `{success:true,message:OK}`）。

若目标是「QQ bot 绑定 + 我的花园」：**只需确认 `qq-bot-api` 已部署即可**，其余 happy* 云函数不影响 bot。

若目标是「小程序花园功能也正常」：需要把小程序引用到的 happy*（见第三节清单）逐一批量部署。

---

## 五、参考事实速查

| 问题                                  | 答案                                                       |
| ----------------------------------- | -------------------------------------------------------- |
| BOTbuddy webhook 发给 flower 的 action | 仅 `bind/check`、`garden/getList`                          |
| BOTbuddy webhook 是否发 `happy/*`      | 否（`happy` 命令词走内置 `_ggGarden`）                            |
| flower qq-bot-api 是否调用独立 happy 云函数  | 否（happy/* 为内嵌本地函数）                                       |
| flower qq-bot-api 调用的外部云函数          | getWeather / aiGardener / myGardenManager / distributor  |
| 独立 happy* 云函数的消费者                   | 小程序 `pages/garden/*`（\_openid 身份），非 QQ bot               |
| QQ bot 命令真正需要 flower 部署的            | 仅 `qq-bot-api` 一个 HTTP 云函数                               |
| distributor 是否被 bot 用到              | 被 qq-bot-api 内 `callFunction`（行2537），属"游戏分享/裂变"类，看业务是否启用 |

---

*说明：以上基于对 `BOTbuddy/cloudfunctions/qq-bot-webhook/index.js` 与 `flower-miniprogram/cloudfunctions/qq-bot-api/index.js` 两文件的静态反查，未跑运行时流量。若未来新增 bot 命令映射到 `happy/*` 或独立 happy 云函数，需重新评估。*
