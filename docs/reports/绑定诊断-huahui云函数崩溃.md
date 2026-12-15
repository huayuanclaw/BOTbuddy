# BOTbuddy 绑定「花园小助手」诊断报告

> 检测时间：2026-09-05 15:0x
> 对象：BOTbuddy（QQ 机器人）↔ huahui 花园小助手（flower-miniprogram）绑定链路

## 一、结论（先说重点）

**绑定不成功的真正原因：huahui 环境线上 `/qq-bot-api` 云函数已整体损坏，无论调哪个 action（连最简单的 `health`）都返回 `FUNCTIONS_INVOCATION_FAILED / Function code exception caught`。**

**BOTbuddy 侧的代码与指向是对的**，问题出在小程序侧线上云函数运行时崩溃，与本地源码是否健康无关。

## 二、绑定链路（谁调用谁）

```
QQ 用户发「绑定 <6位码>」 / 「我的花园」
        │
        ▼
BOTbuddy webhook (云函数 d8gcdoa9h-1425488670 环境)
        │  HTTP POST  JSON，带 X-QQ-ID 头
        │  FLOWER_API_URL =
        ▼
huahui 花园小助手云函数 https://huahui-4g27gar67673af20-1257598426.ap-shanghai.app.tcloudbase.com/qq-bot-api
   （flower-miniprogram/cloudfunctions/qq-bot-api/index.js — 含真实植物数据）
```

- BOTbuddy 桌面版（`qq_bot/.env` → `MINIPROGRAM_API_URL`）
- BOTbuddy 云端 webhook（`FLOWER_API_URL`）

**两者都指向同一个 huahui `/qq-bot-api`**——它是唯一的数据桥梁。

## 三、线上实测证据（curl 直连 huahui 云函数）

| 探测请求 | 实际返回 |
|---|---|
| POST `{"action":"health"}` | `FUNCTIONS_INVOCATION_FAILED: Function code exception caught` ❌ |
| POST `{"action":"garden/getList"}` + X-QQ-ID | 同上 ❌ |
| POST `{"action":"bind/check","bind_code":"000000","qq_openid":"..."}` | 同上 ❌ |
| POST `{"action":"totally_unknown_probe_xyz"}`（本应返回「未知操作」） | 同上 ❌ |
| GET `?action=health` | 同上 ❌ |
| POST form-urlencoded | 同上 ❌ |

→ 连**不存在/最简单**的 action 都崩，说明异常发生在 `exports.main` **入口执行之前**（模块加载 / `wx-server-sdk` 初始化 / 依赖缺失 / 云端部署版本损坏），不是业务逻辑问题。

## 四、本地源码体检（flower 本地版是健康的）

- `C:/Users/Administrator/WorkBuddy/Claw/flower-miniprogram/cloudfunctions/qq-bot-api/index.js`（2563 行）
- `node --check` → ✅ 语法通过
- 44 个 action 齐全：`bind/generate · bind/verify · bind/check · bind/direct`、`garden/getList`、`happy/garden`、`happy/sign_in`、`weather/*`、`tools/*`
- 顶层只有 `cloud.init`，无会崩的立即执行代码
- 契约与 BOTbuddy webhook 完全匹配（见下表）

### webhook ↔ flower 参数契约核对（全部匹配 ✅）

| webhook 调用 | flower handler 读取 | 匹配 |
|---|---|---|
| `bind/check` + `bind_code`+`qq_openid` | `handleVerifyBindByCode` 查 `qq_bind_temp` | ✅ |
| `bind/check` + `qq_id`（查询状态） | `getWxOpenidByQqId` 查 `qq_bindings`/`users` | ✅ |
| `garden/getList` + X-QQ-ID 头 | `handleGardenGetList` 读 `qq_id_header`→查 `my_garden` | ✅ |
| 返回结构 `{success,plants,healthyCount,needCareCount}` | webhook `_handleMyGardenCmd` 解析同名字段 | ✅ |

## 五、根因定位（为什么线上崩）

线上 `/qq-bot-api` 崩溃点不在本地源码可复现范围内（本地语法/逻辑健康）。最可能的三个原因：

1. **线上部署的 index.js 是坏版本**——最近某次重传时误传了一份有运行错误的副本（桌面上存在多个 `qq-bot-api-index.js` 副本：`qq_bot/`、`BOTbuddy测试版/` 等），覆盖了 flower 完整版。
2. **云端依赖安装失败**——`wx-server-sdk ~2.6.3` 未正确安装（config.json 需 `installDependency:true`，且需在微信开发者工具里「云端安装依赖」或 npm 安装后上传）。
3. **运行时/配置损坏**——函数被误删重建成异常状态，或 HTTP 触发器配置异常。

## 六、修复步骤（务必按序执行）

### 第 1 步：确认 huahui 云函数真实状态（决定性）
打开 **huahui 环境 CloudBase 控制台 → 云函数 → qq-bot-api → 日志**，看崩溃堆栈。若日志为空或只有 502，多半是「云端安装依赖」未成功。

### 第 2 步：用**正确源码**重新部署
1. 用微信开发者工具打开 **flower-miniprogram**（不是 BOTbuddy）项目。
2. `cloudfunctions/qq-bot-api` **右键 → 上传并部署：云端安装依赖**（关键！选"云端安装依赖"而非"所有文件"）。
3. 确认部署的是本地这份健康源码：`C:/Users/Administrator/WorkBuddy/Claw/flower-miniprogram/cloudfunctions/qq-bot-api/index.js`。
4. 部署后到 **CloudBase 控制台 → 云函数 → qq-bot-api → 访问路径 → 确认 HTTP 访问已启用**（config.json 已配 http_trigger，一般自动开）。

### 第 3 步：重测健康检查（部署后立即验证）
```bash
curl -X POST "https://huahui-4g27gar67673af20-1257598426.ap-shanghai.app.tcloudbase.com/qq-bot-api" \
  -H "Content-Type: application/json" \
  -d '{"action":"health"}'
```
**期望返回** `{"success":true,"message":"OK"}`（不再是 FUNCTIONS_INVOCATION_FAILED）。

### 第 4 步：完整验证绑定（此时 BOTbuddy 无需改动）
1. 小程序「我的 → 绑定QQ」生成 6 位码。
2. QQ 发「绑定 <6位码>」→ 期望「🎉 绑定成功」。
3. QQ 发「我的花园」→ 期望同步小程序真实植物。

> BOTbuddy 侧代码已无需改动；若第 4 步仍失败，再检查 `FLOWER_API_URL` / `MINIPROGRAM_API_URL` 是否被改过（当前值正确）。

## 七、BOTbuddy 侧现有实现（确认正确，勿回滚）

- `qq-bot-webhook/index.js`：
  - `FLOWER_API_URL` = huahui `/qq-bot-api`（正确）
  - `_handleBindCmd`：未绑定不自己生成码，引导小程序生成（对齐桌面版）
  - `_handleBindCmdImpl` 6 位码分支：`bind/check` + 过滤 CloudBase 异常结构
  - `_handleMyGardenCmdImpl`：`garden/getList` 同步真实植物
- 契约、返回结构、X-QQ-ID 头、防御性 try/catch 均已对齐。

## 八、风险提示

- 桌面上有多份 `qq-bot-api-index.js` 副本，**严禁**把副本（尤其 `BOTbuddy测试版/` 969 行那份）上传到 huahui 覆盖真实云函数。
- 真正要维护的线上源码只有一份：`flower-miniprogram/cloudfunctions/qq-bot-api/index.js`。
