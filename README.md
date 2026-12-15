# BOTbuddy

> ⚠️ **本文描述的是 2026-09 的历史形态（CloudBase 三云函数 + 微信小程序 + Python 早期实现），已不再是当前运行架构。**
> 当前交付物是 **Windows 桌面应用（Electron + React + 本地 Express / MongoDB 后端）**，
> 开发与部署请以 [`docs/开发说明.md`](docs/开发说明.md) 为准；
> 目录冗余与引用核查见 [`docs/目录冗余评估与清理建议.md`](docs/目录冗余评估与清理建议.md)。
> 以下内容仅供追溯迁移来源，**不要按它部署或改代码**。

> QQ 机器人云端控制台 —— 群内指令 + 小程序可视化配置，双入口；运行时**全部在云端**，无需自建服务器。

BOTbuddy 把 QQ 群里能用的机器人能力（群管理、内容推送、互动娱乐、定时任务等）做成两条
入口：**群内发指令**与**小程序点点点**。两条入口读写同一份云数据库，行为一致。

- 接入方式：QQ 官方 Bot API v2（不是 OneBot，不依赖任何第三方协议实现）
- 运行载体：腾讯云 CloudBase 云函数（Node.js）+ 微信小程序管理后台
- 线上环境：`cloudbase-d8gcdoa9h7d98e3aa`

> 仓库内同时保留早期的 Python 实现（`main.py` + `src/`，含命令模块与插件体系的原始定义）。
> **当前线上运行的是上面的云端三函数形态**，Python 侧不再作为生产入口；`main.py` 的
> WebSocket 直连网关属于历史形态，相关说明见 `docs/CVM_MIGRATION.md`、`docs/CLOUDRUN_DEPLOY.md`。

---

## 一、架构总览

### 1.1 三个云函数

| 云函数 | 角色 | 触发方式 | 代码位置 |
|---|---|---|---|
| `qq-bot-webhook` | **入站**：接收 QQ 平台事件回调 → 验签 → 身份解析 → 命令路由 → 直接回帖 | HTTP 访问路径（`/webhook`） | `cloudfunctions/qq-bot-webhook/` |
| `qq-bot-api` | **出站 + 后台 + 内容构建**：小程序的全部 action 路由、QQ 出站发送、内容抓取与拼装 | 无触发器，由小程序 `wx.cloud.callFunction` 与另两个云函数内部调用 | `cloudfunctions/qq-bot-api/` |
| `qq-bot-scheduler` | **定时驱动**：按 crontab 触发，决定「什么时候推、推给谁」 | 定时触发器（当前为每分钟的 `song-consume-timer`） | `cloudfunctions/qq-bot-scheduler/` |

另有一个一次性迁移函数 `points-migrate`，不参与日常运行。

### 1.2 数据流

```
                    ┌──────────────────────────────┐
   QQ 群 / 私聊 ──▶ │  qq-bot-webhook  (HTTP 触发)  │ ──▶ 直接回帖（文本 / Markdown 卡片 / 富媒体）
                    └──────────────────────────────┘
                                  │ 读
                                  ▼
   ┌───────────────────  云数据库（groups / user_bots / scheduled_tasks / … ）  ◀──┐
   │                                                                              │ 读
   │  微信小程序 ──wx.cloud.callFunction──▶ ┌──────────────────────────┐          │
   │                                        │  qq-bot-api  (action 路由)│ ─────────┘
   │                                        └──────────────────────────┘
   │                                                    ▲
   │  定时触发器 ──▶ qq-bot-scheduler ──callFunction──────┘（构建内容后再由 scheduler 投递）
```

### 1.3 关键约定（改代码前请先读）

1. **内容构建统一由 `qq-bot-api` 出口。** `qq-bot-scheduler` 只负责「何时推 / 推到哪」，
   正文一律回调 `qq-bot-api` 的 `task/build` 生成。这样「小程序点『立即执行』」与
   「到点自动执行」走的是**同一份实现**，不会出现两边结果不一致。
2. **新增内容类型只扩 `scheduled_tasks.source` 的取值域，不新建集合。**
   白名单 / 写入侧归一 / 读取侧归一三处必须同口径（`TASK_SRC_TYPES`、`_normTaskSource`、
   `_taskSourceOf`）。
3. **身份判定必须在服务端查库。** 入站层只传身份原料（openid 等），不传判定结果。
4. **资源归属统一用 `botAppId` 单键**；`ownerUserId` 仅用于审计，不参与归属条件。
5. **`qq-bot-api` 与 `qq-bot-scheduler` 之间不能互相 `require`**，因此少数逻辑（如投递
   封装、可内嵌判定）存在**两份独立副本**，由守卫脚本用同一张用例表比对锁死 —— 改一侧
   必须改另一侧。

---

## 二、目录结构

```
.
├─ cloudfunctions/           三个云函数 + 一次性迁移函数（上线产物，磁盘字节 == 部署包字节）
│  ├─ qq-bot-webhook/        入站：事件回调、命令路由、群内游戏与群工具
│  ├─ qq-bot-api/            出站 / 小程序后台 / 内容构建（单文件 index.js，路由集中在一个 switch）
│  ├─ qq-bot-scheduler/      定时驱动
│  └─ points-migrate/        一次性数据迁移
├─ miniprogram/              ★ 独立 git 仓库（不是本仓的子目录跟踪项，见 §7）
│  ├─ pages/                 主包 19 页
│  ├─ mockdemo/              演示层分包（离线演示数据）
│  ├─ components/ utils/ data/ styles/ plugins/
│  └─ app.json               分包清单（22 个分包，共 37 页）
├─ main.py                   Python 侧进程入口（早期本地运行形态，非当前线上路径）
├─ src/                      Python 侧实现（命令模块、插件体系、适配层）
│  ├─ modules/               命令模块（core/ group/ channel/ menu_panel/ 子包 + 各功能模块）
│  ├─ plugins/ adapters/ api/ utils/
├─ scripts/                  校验与工具脚本（见 §6）
├─ docs/                     设计 / 部署 / 审计文档，docs/reports/ 为历史报告归档
├─ plugins/                  插件示例（hello_demo）
├─ config/                   本地工具配置（如 MCP 配置）
├─ assets/                   品牌资源
├─ cloudbaserc.json          云函数部署配置（envId + functionRoot + 各函数参数）
├─ project.config.json       微信开发者工具项目配置（含 packOptions.ignore）
├─ config.example.yaml       配置模板（值全为占位符，可入库）
└─ requirements.txt          Python 侧依赖
```

---

## 三、技术栈

| 层 | 技术 |
|---|---|
| 机器人协议 | QQ 官方 Bot API v2（Ed25519 验签、`msg_type` 0/2/7） |
| 云函数 | Node.js（线上运行时 `Nodejs16.13`），`wx-server-sdk@2.6.3` |
| 数据库 | CloudBase 云数据库（文档型；`db.command` 聚合能力受限，分组统计走全量 + JS） |
| 管理端 | 微信小程序（原生 WXML/WXSS/JS，无第三方框架） |
| 调度 | CloudBase 定时触发器（crontab） |
| Python 侧 | Python 3.12 + `aiohttp` / `pyyaml` / `apscheduler` / `openai`（见 `requirements.txt`） |

> 云函数内统一设置 `process.env.TZ = 'Asia/Shanghai'`，且必须在任何 `require` 之前执行 ——
> CloudBase 默认 UTC，否则所有时间戳会慢 8 小时。

---

## 四、本地开发与部署

### 4.1 云函数

```bash
# 部署（部署配置读 cloudbaserc.json：envId / functionRoot / 各函数 timeout 等）
tcb fn deploy qq-bot-webhook  --force
tcb fn deploy qq-bot-api      --force
tcb fn deploy qq-bot-scheduler --force
```

- `--force` 覆盖已存在的同名函数（首次部署可省略）。
- 依赖由云端安装（`installDependency: true`），本地无需 `node_modules`。
- ⚠️ `cloudbaserc.json` 里写的 `runtime` 为 `Nodejs18.15`，但 `--runtime` **只对首次部署生效**，
  不会改写已存在函数的运行时（线上实为 `Nodejs16.13`）。不要据此以为线上是 18。
- ⚠️ **函数目录里的一切文件都会随包上传**，包括 `.bak*` / `*副本*` 这类本地备份——
  `.gitignore` 只管「入不入库」，**不管「上不上传」**。`cloudbaserc.json` 的 `ignore`
  已收紧为 `["node_modules", "*.bak*", "*副本*"]` 作为防御；但**根治做法是把备份移出函数目录**
  （统一放 `cloudfunctions/_deploy_backup/<函数名>-<日期>/`，该目录整体不入库也不部署）。
  切勿在 `cloudfunctions/<函数名>/` 下就地留备份。
- ⚠️ **部署成功 ≠ 可服务。** 判据不是命令返回成功，而是「重新下载线上代码与本地逐字节一致」：

```bash
tcb fn code download qq-bot-scheduler /tmp/verify
cmp /tmp/verify/index.js cloudfunctions/qq-bot-scheduler/index.js && echo "线上 == 本地"
```

### 4.2 小程序

用微信开发者工具打开**仓库根目录**（`project.config.json` 在这里），小程序源码在 `miniprogram/`。

- 上传前**必须**先跑体检（见 §6），它同时校验体积预算与各守卫脚本。
- 主包上限 2 MB，总包上限 20 MB（现状见体检输出）。

### 4.3 数据库

集合在 CloudBase 控制台管理，代码中不建表语句。新增集合前先确认是否真的需要 ——
多数「新功能」应当扩已有集合的字段（例如定时推送只扩 `scheduled_tasks.source`）。

---

## 五、配置与密钥

| 文件 | 是否入库 | 说明 |
|---|---|---|
| `config.example.yaml` | ✅ | 模板，值全部是 `YOUR_*` 占位符 |
| `config.yaml` / `config.prod.yaml` | ✅（内容必须占位化） | 曾被运行时读取，故保留跟踪；值必须写成 `${ENV}` 形式 |
| `cloudfunctions/qq-bot-api/config.prod.yaml` | ✅ | 同上，部署包必需 |
| `.env` / `*.key` / `*.pem` | ❌ 已 ignore | 任何情况下都不要提交 |
| `data/` 下的运行时缓存 | ❌ 已停止跟踪 | 如 token 缓存、pid 文件 |

**云函数敏感配置走环境变量**（例如 `QQ_APP_ID` / `QQ_APP_SECRET`），在 CloudBase 控制台配置，
不写进代码。仓库内禁止出现任何明文密钥。

---

## 六、校验体系

改动后请至少跑：

```bash
node scripts/prepublish-check.js     # 发布前体检：体积预算 + 13 个守卫脚本，无阻塞项才可上传
```

仓库另有 26 个 `scripts/verify-*.js` 专项守卫，可单独运行或批量跑：

```bash
for f in scripts/verify-*.js; do node "$f" || echo "FAIL $f"; done
```

常用脚本：

| 脚本 | 作用 |
|---|---|
| `prepublish-check.js` | 发布前总入口（体积 + 守卫汇总） |
| `verify-*.js` | 各功能契约/结构守卫（分包、门控、内容推送、双副本比对等） |
| `require-path-check.js` | 分包内 `require` 路径层级校验 |
| `wxml-check.js` / `wxss-check.js` | 模板与样式合规扫描 |
| `audit-scroll-padding.js` | 滚动容器内边距审计 |
| `appwxss-orphans.js` | 全局样式孤儿规则扫描 |
| `eol-check.js` | 行尾检查（⚠️ 依赖 spawn，部分受限环境会**静默假通过**，请以 `git ls-files --eol` 为准） |

> ⚠️ **守卫会滞后于实现。** 新增页面 / 区块后，若某个守卫是按「整页计数」断言的，
> 它会先失效 —— 必须同批修守卫（改成按区块切片统计），而不是放宽阈值。

---

## 七、版本控制约定

**本仓库是「根仓」；`miniprogram/` 是一个独立的 git 仓库**（有自己的 `.git`），
根仓 `.gitignore` 已排除它。改动小程序必须在 `miniprogram/` 里单独 `git add/commit`：

```bash
cd miniprogram && git add -A && git commit -m "..."
```

行尾口径（`.gitattributes` 已声明，勿随意改动）：

| 路径 | 属性 | 约定 |
|---|---|---|
| `cloudfunctions/**`、`docs/**`、`scripts/**`、`*.md`、`.gitignore`、`.gitattributes` | `-text` | 禁用换行转换 ⇒ **磁盘字节 == 仓库字节** |
| `miniprogram/**` | `* -text` | 同上，且**全 LF** |

- 原因：`cloudfunctions/` 下的文件「磁盘字节 == 上线产物」，部署是直接读盘上传的。
  若发生 LF↔CRLF 自动转换，`git checkout` 出来的内容与线上历史版本不一致。
- **行尾的权威判据是 `git ls-files --eol`**（`git status` / `git diff` 会因 stat 缓存
  （size+mtime 命中索引）**谎报干净**）。`-text` 文件必须 `i` 与 `w` 一致：

```bash
git ls-files --eol | awk '{a=$1;b=$2;sub(/^[a-z]+\//,"",a);sub(/^[a-z]+\//,"",b); if(a!=b) print "MISMATCH "$4}'
```

---

## 八、文档索引

| 文档 | 内容 |
|---|---|
| `docs/audit-optimization-20260928.md` | 全项目审计与优化台账（分节累计） |
| `docs/cloud-function-and-db-design.md` | 云函数清单与数据库集合设计 |
| `docs/feature-content-push-20260929.md` | 订阅中心「定时内容推送」落地说明 |
| `docs/deploy-miniprogram.md` | 小程序部署说明 |
| `docs/deploy-checklist-webhook.md` | Webhook 部署回归清单 |
| `docs/qq-bot-deploy-regression-checklist.md` | 云函数部署回归清单 |
| `docs/git-onboard-*.md` | 两个仓的入库范围 / 核验 / 回滚记录 |
| `docs/reports/` | 历史专项报告归档（视觉改造、输入框截断、插件化、绑定诊断等） |
