# 多群广播台 + AI 娱乐模块 开发说明

> 在现有 BOTbuddy 架构（官方 QQ Bot Webhook API + 三云函数分离 + 小程序前端 `req.call` 约定）上，
> 补齐规格中**真实缺失**的四个纵向切片。规格里其余页面（sendimage/voice/questionbox/subscribe 等）在本项目早已存在，仅广播台与三个 AI 娱乐页为新增。

## 一、新增/修改文件清单

### 后端（已部署 `qq-bot-api`）
- `cloudfunctions/qq-bot-api/index.js`
  - 集合常量：`broadcast_history` / `ai_diagnosis` / `ai_moments` / `ai_animate`
  - 辅助：`_hashStr`（确定性哈希，用于 AI 趣味生成的多样性）
  - 处理器：`handleBroadcastSend` / `handleBroadcastGetHistory` / `handleAiDiagnose` / `handleAiGetDiagnosisHistory` / `handleAiGenerateMoments` / `handleAiGetMomentsHistory` / `handleAiAnimate`
  - switch 路由：`broadcast/send`、`broadcast/getHistory`、`ai/diagnose`、`ai/getDiagnosisHistory`、`ai/generateMoments`、`ai/momentsHistory`、`ai/animateImage`
  - AI 文案池：`AI_MENTAL_STATES` / `AI_DIAG_KEYWORDS` / `AI_DIAG_ROASTS` / `AI_DIAG_ADVICES` / `AI_MOMENT_TEMPLATES`

### 前端
- `miniprogram/utils/api.js`：新增 `broadcast`（send / getHistory）与 `ai`（diagnose / getDiagnosisHistory / generateMoments / getMomentsHistory / animateImage）命名空间，并加入 `module.exports`
- `miniprogram/utils/slices.js`：新增 4 个插片（broadcast / ai-diagnosis / ai-moments / ai-animate，`nav:false`）
- `miniprogram/app.json`：注册 4 个页面路由
- `miniprogram/pages/group/group.wxml`：在「语音变声」卡片后新增 4 张 `feature-card` 入口
- 新增页面（各 4 文件 js/wxml/wxss/json）：
  - `miniprogram/pages/broadcast/index/` —— 多群广播台
  - `miniprogram/pages/ai/diagnosis/index/` —— AI 精神状态诊断
  - `miniprogram/pages/ai/moments/index/` —— AI 朋友圈生成
  - `miniprogram/pages/ai/animate/index/` —— 老照片动起来

## 二、各项功能用途与设计

### 1. 多群广播台（`broadcast`）
- **用途**：一次勾选多个群，图文广播（直播/公告/活动通知场景）。
- **设计**：前端 `group/list` 拉群 → 多选 → 图片经云存储中转拿临时链接 → `broadcast/send` 由后端 `client.sendGroupMessage` / `sendGroupMedia` 逐群循环发送；按 `ownerUserId + botAppId` 隔离落库历史。
- **复用**：与 `sendimage` 同源的图片中转 + 与既有主动发消息同一套 `qq_api` 客户端。

### 2. AI 精神状态诊断（`ai/diagnose`）
- **用途**：上传图片 → 趣味精神状态报告（能量值/关键词/毒舌点评/建议）。
- **设计**：**无需外部密钥**——按图片特征哈希做确定性插值，输出稳定且多样的文案；`imageUrl` 仅用于哈希与存档，不调用任何视觉模型。历史按 `openid` 查询。

### 3. AI 朋友圈生成（`ai/generateMoments`）
- **用途**：输入主题（如「群主」）→ 生成 9 条九宫格朋友圈动态。
- **设计**：主题哈希种子 + 模板池插值，确定性产出 9 条；`images` 预留给未来的生图能力（当前返回空数组）。可复制到剪贴板或发到选中群。

### 4. 老照片动起来（`ai/animateImage`）
- **用途**：老照片转动态视频的入口占位。
- **设计**：当前环境未接入视频/动效生成服务，后端返回 `supported:false` + 明确「待接入」说明，前端优雅提示；待「AI 配置」绑定对应 Key（腾讯云智影 / 可灵等）后，只需在此 handler 内补充分支即可启用，前端无需改动。

## 三、发群分享约定
诊断/朋友圈的「发到群」使用真实路由 `group/send_message`（`groupOpenid` + `content`），经 `group/list` 单选目标群。
> 注意：原 `api.js` 的 `bot.sendGroupMsg` 映射到 `bot/send_group_msg`，该路由在后端不存在（真实路由为 `group/send_message`）。本批新增页面已改用正确路由；如需保留 `bot.sendGroupMsg` 请在 `api.js` 改指 `group/send_message`。

## 四、验证结果（tcb fn invoke 冒烟）
| 路由 | 结果 |
|---|---|
| `ai/diagnose` | ✅ 返回完整报告（tag/energy/keyword/roast/advice） |
| `ai/generateMoments` | ✅ 返回 9 条动态 |
| `ai/animateImage` | ✅ `supported:false` + 待接入说明 |
| `ai/getDiagnosisHistory` | ✅ `{list:[]}` |
| `ai/momentsHistory` | ✅ `{list:[]}` |
| `broadcast/getHistory` | ✅ `{list:[]}` |

`broadcast/send` 未做云端冒烟（会向真实 QQ 群推送消息），逻辑与既有 `sendGroupMessage` 一致，建议在小程序内以单个测试群验证。

## 五、部署
`C:/Users/Administrator/.workbuddy/binaries/node/versions/22.12.0/tcb fn deploy qq-bot-api --force`
（tcb 为 `#!/bin/sh` 脚本，**不能用 `node` 前缀运行**）
