# BOTbuddy 桌面→云服务器（CVM）迁移方案

## 一、现状架构

```
你的电脑 (Windows)
  ├── main.py          ← 进程入口
  ├── gateway.py       ← WebSocket 长连接 QQ 服务器（心跳/事件/重连）
  ├── bot_api.py       ← HTTP 调用 QQ Open API
  ├── scheduler.py     ← APScheduler 定时任务（天气/养护推送）
  ├── token_manager.py ← access_token 自动刷新
  ├── consumer.py      ← 轮询 CloudBase KV 队列，执行小程序指令
  ├── handlers/*       ← 40+ 事件处理器（消息/群管/频道/论坛）
  ├── plugins/         ← 第三方插件热加载
  └── data/            ← 本地 JSON 文件（health/stats/groups/events）
        ↓ 同步
CloudBase 云函数 + 数据库
  ├── qq-bot-api       ← 小程序 API 端点
  └── dashboard_stats / group_events / ... ← 数据集合
```

## 二、为什么 QQ 显示"离线"

QQ 官方管理后台的"在线/离线"状态**直接检测 WebSocket 长连接**：
- `gateway.py` 通过 `wss://` 连接 QQ 网关 → **在线**
- WS 断开 / 桌面进程崩溃 / 网络波动 → **离线**

小程序仪表盘显示 "healthy" 是因为读的是 `dashboard_stats` 集合——那是 **consumer 上次同步的快照**，不代表实时连接状态。

## 三、迁移分类

### ❌ 无法移到云函数（必须留在 CVM）

| 组件 | 原因 |
|------|------|
| **`gateway.py`** | WebSocket **持久长连接**（心跳 45s、事件流、断线重连）。CloudBase 函数是无状态 HTTP 触发器，最大执行时间 60s，无法维持长连接 |
| **事件处理器** (`handlers/*`, `group_features.py`, `channel_features.py`) | 实时处理 QQ 推送的事件（消息/进群/退群/频道操作），依赖 gateway 的异步事件循环 |
| **`scheduler.py`** (APScheduler) | 定时任务需要常驻进程。可改用云函数定时触发器，但天气/养护推送需调 `bot_api.send_c2c_message`，仍需 token |
| **`token_manager.py`** | 后台线程每 2 小时刷新 access_token，需常驻 |

### ✅ 已在云端（无需改动）

| 组件 | 位置 |
|------|------|
| 小程序 API | `cloudfunctions/qq-bot-api/index.js` |
| 用户鉴权 | `auth/login`, `auth/session_check` 等 |
| 数据存储 | CloudBase DB（dashboard_stats, cmd_history, group_events...）|
| 日报生成 | `report/generate`（Task70 已迁） |
| 口令中心 | `md/send`, `md/broadcast` 等（Task69）|

### ⚠️ 需适配改造

| 组件 | 当前问题 | 改造方案 |
|------|---------|---------|
| **`consumer.py`** KV 轮询 | 在桌面进程内运行 | 移到 CVM 的 main.py 启动链中（代码不变，换宿主） |
| **`gui_bridge.py`** | 仅桌面 GUI 用 | CVM 上不启动（加 try/except 或配置开关） |
| **`plugin_watcher.py`** | 文件系统监视 | CVM 上不启动（无 GUI 可通知） |
| **`data/` 本地文件** | health.json / stats.json / groups/*.json | 保留本地写（consumer 读取），同时同步到 CloudBase（已有逻辑） |
| **Windows 路径** | `C:\Users\...` | CVM 上用 Linux 绝对路径 `/opt/botbuddy/data/` |
| **`.env` 配置** | 含 SMTP 密码/API Key 等 | CVM 上通过环境变量或 `.env` 文件注入 |

## 四、目标架构

```
腾讯云 CVM (Linux, 24×7 运行)
  ├── main.py              ← systemd 服务自启动
  ├── gateway.py           ← WebSocket 长连接 QQ（在线状态来源）
  ├── consumer.py          ← 轮询 CloudBase KV，执行小程序指令
  ├── scheduler.py         ← 定时任务（天气/养护推送）
  ├── handlers/*           ← 全部事件处理器
  ├── token_manager.py     ← Token 自动刷新
  └── data/                ← 本地缓存（health.json 等）
        ↓ 每5s 轮询 KV + 每30s 同步 health
CloudBase 云函数 + DB
  ├── qq-bot-api           ← 小程序 API（不变）
  ├── dashboard_stats      ← 仪表盘数据（consumer 写入）
  └── bot_kv               ← 指令队列（小程序写入，consumer 读取）

微信小程序（用户手机）
  └── 所有页面             ← 只调云函数，不直连 CVM
```

**关键变化**：小程序完全不知道 CVM 存在。它只跟 CloudBase 交互。CVM 是"隐形后端"，负责维持 QQ 在线状态和执行指令。

## 五、CVM 部署步骤

### 1. 购买 CVM
- **最低配置**：1核 2G（约 ¥50/月，轻量应用服务器即可）
- **操作系统**：Ubuntu 22.04 LTS 或 CentOS 7.9
- **带宽**：1Mbps 够用（仅 WebSocket + HTTPS API）
- **安全组**：开放 SSH(22) 即可，无需开放其他端口

### 2. 环境准备
```bash
# 安装 Python 3.11+
sudo apt update && sudo apt install -y python3.11 python3.11-venv python3-pip git

# 克隆项目
cd /opt
sudo git clone <your-repo> botbuddy
cd botbuddy

# 创建虚拟环境
python3.11 -m venv venv
source venv/bin/activate

# 安装依赖
pip install -r requirements.txt
```

### 3. 配置文件
```bash
# 复制 .env（从本地或新建）
cp .env.example .env
# 编辑 .env：填入 QQ_APP_ID, QQ_APP_SECRET, MINIPROGRAM_API_URL 等
nano .env

# 确认 config.yaml 的 environment 为 production
```

### 4. 创建 systemd 服务（开机自启 + 崩溃自动重启）
```ini
# /etc/systemd/system/botbuddy.service
[Unit]
Description=BOTbuddy QQ Bot
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/botbuddy
ExecStart=/opt/botbuddy/venv/bin/python main.py
Restart=always
RestartSec=10
Environment=BOT_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable botbuddy
sudo systemctl start botbuddy
sudo journalctl -u botbuddy -f   # 查看日志
```

### 5. 验证
- `systemctl status botbuddy` → active (running)
- 日志出现 `WebSocket 已连接` → QQ 应显示在线
- 小程序仪表盘 → 正常显示数据
- 小程序发指令 → CVM consumer 执行 → QQ 收到消息

## 六、代码适配清单（需改的文件）

### 必须改
- [ ] `main.py`：GUI bridge / plugin watcher 加 `try/except`（CVM 无 GUI 时跳过）
- [ ] `cloudbase_command_consumer.py`：路径适配（`data_dir()` 函数已做 frozen 兼容，确认 Linux 下正常）
- [ ] 新增 `deploy/cvm/systemd/botbuddy.service` 模板

### 建议改
- [ ] `gateway.py`：增加日志输出到文件（非 stdout，方便 `journalctl` 查看）
- [ ] `bot_health.py`：health.json 写入增加异常保护（磁盘满时不崩）
- [ ] 新增 `deploy/cvm/setup.sh` 一键部署脚本

### 不需要改
- [x] 云函数代码（小程序端完全不变）
- [x] 小程序前端代码
- [x] consumer 轮询逻辑（只需跑在 CVM 而非桌面）
- [x] BotAPI 调用（HTTP 请求，任何网络可达处都能用）

## 七、成本估算

| 项目 | 月费 |
|------|------|
| CVM 轻量 1核2G | ~¥50-70 |
| CloudBase 基础版 | 免费（读/写次数够用） |
| 带宽流量 | 包含在 CVM 内 |
| **合计** | **~¥50-70/月** |

对比：电脑 24h 开机耗电 ≈ ¥30-50/月 + 占用一台机器。
