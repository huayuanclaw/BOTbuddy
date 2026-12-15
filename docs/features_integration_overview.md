# 5 个趣味功能完整接入 — 集成总览（BOTbuddy）

> 日期：2026-09-07 ｜ 范围：后端 `qq-bot-api` + 小程序 `miniprogram`
> 状态：代码全部落地，自检全通过；云端生效需 `tcb fn deploy qq-bot-api`，draw/voice 真实 AI 待接入。

## 一、接入背景

用户提交一份「qqBot 风格」代码（指向不存在的 `cloudfunctions/qqBot`，且前端仅给出 pet/index 半截 wxml/wxss），要求「加入」。确认 **「完整接入」** 后，将所有逻辑适配到 BOTbuddy 真实架构（云函数 `qq-bot-api` 的 `switch(action)` 范式 + wx-server-sdk），并补齐全部前端页面与组件。

## 二、后端改动

### 新建 `cloudfunctions/qq-bot-api/feature_services.js`
5 个 service，集合常量 `COL = { PET, SILENCE_CFG, SILENCE_KEY, SPELL, DRAW, USER_POINTS }`：
- **petService（机器人养成）**：`petStatus / petFeed / petPet / petConsume / petMoodReply`
  - 修复原代码 `_id` bug：新增私有 `_getPet(groupId)` 始终回带 `_id`，避免 `pet.feed` 写库丢失主键
- **silenceService（沉默螺旋）**：`silenceConfig / silenceUpdateConfig / silenceCheck / silenceExecute / silenceOpenBox`
- **shakeService（摇一摇施法）**：`shakeCast`
- **drawService（指绘画画+识图）**：`drawRecognize / drawList`（识图外部 AI 暂为 TODO 占位）
- **voiceService（语音变声）**：`voiceTransform`（变声外部 AI 暂为 TODO 占位，含暗号检测）

### 修改 `cloudfunctions/qq-bot-api/index.js`
- line 28：`const featureServices = require('./feature_services')`
- `default:` 前新增 **14 个 case**（与 14 个导出函数 1:1 对齐）：
  - pet 5 + silence 5 + shake 1 + draw 2 + voice 1

## 三、前端改动

| 类别 | 文件 | 说明 |
|------|------|------|
| 页面×6 | `pages/pet/index`、`pages/pet/feed`、`pages/silence/index`、`pages/shake/index`、`pages/draw/index`、`pages/voice/index` | 各含 `index.{js,wxml,wxss,json}` |
| 组件 | `components/pet-animation/index.{js,wxml,wxss,json}` | 宠物动画（mood/emoji/level + 浮动动画） |
| 工具 | `utils/audio.js` | 5 种变声类型 + 录音封装 |
| 工具 | `utils/canvas-draw.js` | 8 色调色板 + 笔触状态机 |
| API | `utils/api.js` | 新增 `pet/silence/shake/draw/voice` 5 个命名空间 |
| 演示 | `utils/mock.js` | 新增 petStore/silenceStore 内存态 + 14 个 dispatch 分支 |
| 路由 | `app.json` | 注册 6 条 page 路由 |
| 导航 | `app.js` | BASE_NAV_PAGES 加 5 项（pet/feed 为子页不进导航） |
| 入口 | `pages/group/group.wxml` | 群工具卡后追加 5 张功能卡（data-path 指向各 index 页） |

## 四、自检结果（全通过）

- 13 个 JS `new Function` 语法校验 + 8 个 JSON `JSON.parse` 全 OK
- `index.js` / `feature_services.js` `node --check` PASS
- 14 个路由 case ↔ 14 个函数 1:1 对齐
- 13 个群工具功能卡 `data-path` 全命中 `app.json`
- `BASE_NAV_PAGES` 含 pet/silence/shake/draw/voice 全部 5 项
- `api.js` 5 命名空间齐全；bindtap 方法（`navigateToFeature`/`goFeed` 等）均已定义

## 五、待办（用户侧）

1. **部署云函数**：`tcb fn deploy qq-bot-api`（云端才生效；未部署时前端走 mock 模式可先预览交互）
2. **真实 AI 接入**：draw 识图、voice 变声的外部 API 当前为 `// TODO` 占位，返回趣味描述
3. **真机验证**：5 功能在真机上的云存储上传（录音/画板图）与交互
