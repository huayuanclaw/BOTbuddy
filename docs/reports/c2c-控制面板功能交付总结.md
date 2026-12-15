# 单聊（C2C）控制面板功能 — 交付总结

**日期**：2026-08-21

## 完成内容

根据 4 个官方 QQ API v2 文档（发送单聊消息 / 流式发送 / 撤回消息 / C2C 收到消息事件），为「花园小助手」控制面板新增 **💬 单聊** 页签，并重建可移植打包 `dist/QQBot/`。

## 代码改动（4 处）

| 文件 | 改动 |
|---|---|
| `src/modules/bot_api.py` | 新增 `recall_c2c_message()`（DELETE 撤回，空响应体容错）、`send_c2c_stream_message()`（segments 字符串列表逐片 append 流式发送） |
| `src/modules/gui_bridge.py` | 新增 C2C 收件箱/已发送内存队列 + 落盘（`data/c2c_inbox.json`、`data/c2c_sent.json`）；注册并实现 5 个 op：`c2c_send` / `c2c_recall` / `c2c_stream` / `c2c_inbox_poll` / `c2c_sent_list` |
| `src/handlers/message_handler.py` | `on_c2c_message_create` 收到单聊消息时推送事件入队（供 GUI 轮询） |
| `launch_gui.py` | 新增「💬 单聊」页签：收件箱（刷新轮询，since_ts 防重复）、发送区（最近用户下拉 + 消息类型 + 内容）、流式发送区（分片逐段发送）、最近发送列表（支持撤回） |

## 架构说明

- GUI↔bot 无反向事件推送 → 收件箱采用 **bot 侧内存队列 + 持久化 + GUI 轮询** 方案。
- 桥端口 18790，`X-Gui-Token` 鉴权，路径 `/api/gui/command`。

## 验证结果

- ✅ 源码 py_compile 全部通过
- ✅ 逻辑层自测通过（发送/流式/撤回/收件箱轮询/已发送列表）
- ✅ 生产 bot 重启后线上验证 5 个新 op 生效
- ✅ 打包重建 `dist/QQBot/`：qqbot.exe 冒烟（health/stats 落到 `QQBot/data/`）、control_panel.exe 主窗口启动正常
- ✅ 生产 bot（PID 11404，桥 18790）全程不受影响

## 交付物

- **`dist/QQBot/`**（91MB 可移植包）：`qqbot.exe` + `control_panel.exe` + `_internal/` + 配置/资源/data 种子 + `启动.bat`
- 拷贝到其他 Windows 电脑双击 `启动.bat` 即可开箱即用

## 备注

- `dist/` 根目录保留 `QQBot_old/`（旧版备份）、`main_auto2/`、`data/` 历史目录未删除（用户取消清理）。
- 冒烟后曾出现 2 个 qqbot.exe 残留实例（git bash `taskkill` 杀不净），已用 PowerShell 清理。

## 增量优化（同日 16:1x）

「机器人直接在控制面板里发送单聊信息」：

- **bot 自动回复接入「最近发送」**：`message_handler.py` 新增 `_record_c2c_reply()`，`_reply` / `_reply_image` / `_reply_ark` / `_reply_markdown_keyboard` 四个回复函数的 C2C 分支均记录（含 msg_id，可撤回，`auto=True` 标记）。AI 对话/命令/关键词/菜单触发的每条单聊回复都会出现在控制面板。
- **收件箱一键回复**：新增「↩ 回复选中」按钮 + 双击消息行 → 目标 OpenID 自动填入发送框并聚焦内容，直接打字发送。
- **自动回复可视化**：最近发送列表类型列以 `🤖文本`/`🤖Markdown` 等前缀标识 bot 自动回复，与 GUI 手动发送区分。
- 生产 bot 已重启（PID 19340）生效；**控制面板 GUI 需重启**才能看到新按钮（tkinter 不热重载）。
