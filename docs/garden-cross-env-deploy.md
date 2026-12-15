# 花园游戏跨环境控制 · 部署完成说明

> ⚠️ **本文档已废弃（历史归档）**：描述的是「QQ 机器人经 HTTP 跨环境读写旧 `huahui-4g27gar67673af20` 花园环境」的旧架构，**该方案已于 2026-10 整体下线**。
> 当前架构见 [`花园小助手阶段一迁移说明.md`](./花园小助手阶段一迁移说明.md)：花园数据唯一权威 = 本环境 `cloudbase-d8gcdoa9h7d98e3aa` 的 `gardenApi`，QQ 机器人经 `garden_bridge.js` 同环境 `callFunction` 桥接，**不再有任何跨环境 HTTP 调用**。
> 本文档仅作历史记录，**请勿按其中步骤操作**。

## 目标
让 QQ 机器人（BOTbuddy）通过「口令 + 键盘按钮」全程控制 `huahui-4g27gar67673af20` 环境中小程序「花园小助手」花园游戏的全部功能，命令与按钮可在后台 admin 页「命令库」维护。

## 架构（关键纠正）
- 花园游戏真实数据在 **`huahui-4g27gar67673af20`**（flower-miniprogram 环境），不在 BOTbuddy 环境。
- BOTbuddy 的 `qq-bot-webhook`（env `cloudbase-d8gcdoa9h7d98e3aa`）经 HTTP 调 flower-miniprogram 的 `qq-bot-api`，用 `X-QQ-ID` 头标识 QQ 用户，API 经 `qq_bindings` 映射到微信 OpenID → **数据同源**（QQ 操作 = 小程序操作）。
- 复用现成 `_flowerApi` 通道 + `FLOWER_API_URL` 默认地址，无需新增环境变量。

## 本次改动
1. **`cloudfunctions/qq-bot-webhook/index.js`**：重写花园模块，全部玩法改走 `happy/*` API —— garden / water / fertilize / pesticide / harvest / harvest_all / plant / remove_dead / sign_in / rank / shop / user_info / exchange_gold / exchange_points。landIndex 1-based，seedId 支持花名模糊匹配，未绑定回引导。
2. **`miniprogram/pages/admin/admin.js`**：更新花园 13 条命令的 description/reply 文案（补「需先绑定小程序」提示），按钮 data 本就匹配运行时路由。

## 部署与验证
- 已部署 `qq-bot-webhook` 至 `cloudbase-d8gcdoa9h7d98e3aa`，Runtime 锁定 Nodejs16.13，状态 Deployment completed。
- `/webhook` HTTP 入口 POST 返 **200**。
- huahui `/qq-bot-api` health 返 `{"success":true,"message":"OK"}`。

## 待你操作
1. 在真实 QQ 群里发 `/花园游戏`、`种 玫瑰 3`、`浇水` 等口令实测；或点键盘按钮。
2. 若用户未绑定：发 `绑定` 获取验证码 → 在小程序「我的 → 绑定QQ」完成绑定。
3. admin 页改动需在微信开发者工具重新编译小程序后才可见。
