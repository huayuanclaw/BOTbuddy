# BOTbuddy 机器人 · 云托管（CloudBase Run）部署指南

> 目标：让 QQ 机器人完全脱离你的个人电脑，24×7 在线，且**小程序 / 云函数零改动**。

## 1. 结论先行

**可以，而且用云开发（云托管 CloudBase Run）比买 CVM 更合适。**

- 普通云函数（HTTP 触发器）最多跑 60s、无状态，**无法维持 WebSocket 长连接**——所以"日报生成"这类瞬时请求适合云函数，但机器人本体不行。
- **云托管 CloudBase Run 是常驻容器服务，官方明确支持 WebSocket / SSE / 长连接**，可设「高可用模式 + 最小实例数 = 1」实现永不缩容，深度集成 CloudBase 数据库/存储。
- QQ 开放平台支持 **WebSocket 模式**（机器人主动拨号，不需要公网 IP / 域名）——正好与容器化部署匹配。

```
小程序 → 云函数 qq-bot-api（已部署）→ 写 KV/DB
                                ↓
                    CloudBase Run 容器（本仓库 main.py）
                      ├─ WebSocket 长连接 → QQ 服务器（wss://）  ← 维持在线
                      ├─ 每 5s 轮询 KV → 执行小程序指令（发消息/群管/频道…）
                      ├─ APScheduler 定时任务（提醒/天气/统计）
                      └─ 健康探测服务（PORT，供平台健康检查）
                                ↓
                    QQ 官方管理后台：在线 ✓
                    小程序仪表盘：healthy ✓（读 DB 快照）
```

## 2. 本仓库已做的容器化改造

| 文件 | 改动 | 说明 |
|------|------|------|
| `Dockerfile` | 新增 | python:3.12-slim 基础镜像，装 requirements，CMD `python main.py` |
| `src/utils/health_server.py` | 新增 | aiohttp 极简 `/healthz` 探测服务，绑定 `0.0.0.0:PORT` |
| `main.py`（7.6 段） | 改动 | 设 `CLOUDRUN=1` 时跳过本地 GUI 桥，改起健康探测服务 |
| `.dockerignore` | 新增 | 排除 venv/git/本地数据缓存，缩小镜像 |

本地开发完全不受影响：`CLOUDRUN` 未设时仍走原 GUI 桥路径。

## 3. 部署步骤

### 3.1 准备镜像（任选其一）

**方式 A：源码部署（推荐，最省事）**
1. 登录 [CloudBase 控制台](https://tcb.cloud.tencent.com) → 你的环境 → **云托管** → 新建服务。
2. 上传方式选「本地代码」，上传本仓库（含 `Dockerfile`）。
3. 平台自动识别 `Dockerfile` 并构建镜像。

**方式 B：CLI 部署**
```bash
npm install -g @cloudbase/cli
tcb login
cd BOTbuddy
tcb cloudrun deploy        # 按提示填 环境ID / 服务名 / 访问类型
```

### 3.2 资源配置（关键）

| 配置项 | 值 | 原因 |
|--------|-----|------|
| 副本模式 | **高可用** | 机器人必须常驻 |
| 最小实例数 | **1** | 永不缩容到 0，保证 24×7 在线 |
| 最大实例数 | 1~2 | QQ 机器人单连接，1 个足够；留 1 个冗余 |
| CPU / 内存 | 0.5 核 / 1 GB（或 1 核 / 2 GB） | 满足 `内存 = 2 × CPU` 约束 |
| 访问类型 | **PRIVATE（小程序内网直连）** 或 VPC | 机器人不需要公网入站；健康检查由平台内部完成 |
| 监听端口 | `PORT`（平台注入，默认 8080） | 健康探测服务已绑定 |

> ⚠️ 若选「低成本 / 最小实例 0」模式，机器人会在无流量 30 分钟后缩容到 0 → QQ 显示离线。**必须选高可用 + 最小 1。**

### 3.3 环境变量

把本地 `.env` 的内容**原样**填到云托管「服务配置 → 环境变量」：

```
CLOUDRUN=1
PORT=8080
BOT_ENV=production            # 读 config.prod.yaml
QQ_BOT_APPID=xxx
QQ_BOT_TOKEN=xxx
QQ_BOT_SECRET=xxx
TCB_ENV_ID=cloudbase-xxxx     # 与小程序同一环境
TCB_SECRET_ID=xxx
TCB_SECRET_KEY=xxx
KV_SHARED_TOKEN=Bb@2026cb#kv$tok_8f3a
# …其余与原 .env 一致
```

### 3.4 数据持久化（重要）

容器文件系统是临时的。以下本地 JSON 在重启后会丢失：

- `data/known_groups.json`（已加群记录）
- `data/group_welcome.json` / `data/group_leave_prompts.json`
- `data/stats.json`（统计缓存，DB 有 dashboard_stats 副本，影响较小）

**建议**：在云托管「存储挂载」中把 **CloudBase 存储桶**挂载到容器 `/app/data`，实现跨重启持久化。挂载后上述 JSON 写入存储桶，重启不丢。

> 若不挂载：机器人仍能运行（群事件会重新累积 known_groups），但已知的群欢迎词/退群提示配置需重新设置。

## 4. 小程序 / 云函数需要改吗？

**不需要。** 链路完全不变：
- 小程序 → 云函数 `qq-bot-api` → 写 KV / 读 DB（已部署）
- 容器内的 `cloudbase_command_consumer` 每 5s 轮询 KV，执行指令
- 容器内的 WebSocket 维持 QQ 在线 + 接收事件

唯一前提：云函数与容器使用**同一 CloudBase 环境 + 同一 `_token`**（当前已满足）。

## 5. 成本估算

| 规格 | 月费（约） |
|------|-----------|
| 0.5 核 / 1 GB，最小实例 1 | ¥40–60 |
| 1 核 / 2 GB，最小实例 1 | ¥80–120 |

比独立 CVM 略贵但省去运维，且与云函数/数据库同生态、内网互通、无需公网 IP。

## 6. 验证

1. 部署后看云托管「日志」：`[Health] 健康探测服务已启动` + `正在连接 WebSocket 网关...`
2. 看 `health.json` / 平台是否打印 `WebSocket 已连接`
3. 打开小程序仪表盘 → 状态应为 `healthy` ✓
4. QQ 开放平台管理后台 → 机器人状态应为**在线** ✓
5. 小程序发一条「生成日报 / 群发消息」指令 → 容器内 consumer 轮询执行 → QQ 收到消息

## 7. 与 CVM 方案对比（决策参考）

| 维度 | 云托管 CloudBase Run | 独立 CVM |
|------|---------------------|----------|
| 是否同生态 | ✅ 与云函数/DB 内网互通 | ❌ 跨服务，需配网络 |
| 公网 IP | ❌ 不需要 | ✅ 需要（仅出站，WS 主动拨号） |
| 运维 | 平台托管，自动重启 | 自建 systemd / 监控 |
| 弹性 | 自动扩缩 | 固定规格 |
| 成本 | 略高（按实例计费） | 略低（包月） |
| 部署改动 | Dockerfile（已备） | 同 + systemd 脚本 |

**结论：本仓库已为云托管备好 Dockerfile + 健康探测，直接部署即可。**
