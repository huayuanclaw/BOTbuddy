# miniprogram/ 未提交改动入库报告（2026-09-29）

> 结清历史遗留：此前多轮改造（分包 / 静态数据外置 / mock 分层 / P0-P2 优化 / 订阅中心定时内容推送）**只存在于工作区，无任何回滚能力**。本轮已全部入库并逐字节核验。
> 提交：**`d14dd84`** — `chore(miniprogram): 补齐多轮未提交改动并入库`

---

## 一、先判仓库归属（避免在错误的仓里敲 git）

| 检查 | 结论 |
|---|---|
| `miniprogram/.git` | **存在 ⇒ `miniprogram/` 是独立仓**，所有 git 命令都 `cd miniprogram` 执行 |
| 根仓 `.gitignore` | 第 49 行已 `miniprogram/` 排除 ⇒ **不存在「仓中仓」双份跟踪** |
| 根仓 vs miniprogram 仓 | 两套历史互不干扰；本轮**只动 miniprogram 仓** |

---

## 二、🚨 第一个坑：`git status` 的 M 数量 ≠ 待提交文件数

| 口径 | 数量 |
|---|---|
| `git status --short` 报 ` M` | **64** |
| `git diff --name-only`（真实内容改动） | **43** |
| 差额 = **纯 stat 噪音** | **21** |

那 21 个文件（`pages/community/community.js`、`pages/logs/logs.js`、`data/group-menu-interact.js`、`pages/ai/ai.wxml` …）只是 **mtime 变了、内容逐字节相同**。

**判据（两条同时成立即为噪音）**：
```bash
git diff --numstat    -- <f>    # 空
git diff -w --numstat -- <f>    # 空
# 且 磁盘 CR 数 == HEAD CR 数
```

⇒ `git add -u` 会**自动跳过**它们，不污染 commit。**报「提交了 N 个文件」必须用 `git diff --cached --name-only | wc -l`，不能用 status 计数。**

---

## 三、行尾体检：确认没有「整文件换行重写」淹没真改动

对 43 个真改动文件逐个比对 **磁盘 CR 数 vs HEAD CR 数**：

- **全部为 0 / 0**（`assets/*.png|jpg` 是二进制，CR 计数无意义）
- 该仓 `.gitattributes` 早已是 `* -text`（`git check-attr text` 返回 **`text: unset`**）⇒ 无 autocrlf 转换，diff 全是真实内容改动

⇒ **不存在**前几轮踩过的「编辑器把整份文件写成 CRLF，导致真实几行修复被全文件 diff 淹没」问题。

---

## 四、提交范围（55 项 = 43 M + 11 A + 1 R）

`16207 insertions(+), 14668 deletions(-)`

### 4.1 新增文件（11 个，全部为源码，无依赖 / 无手工备份）

| 文件 | 体积 | 被谁引用 |
|---|---:|---|
| `pages/admin/admin-cmd-modules.js` | 492 886 B | `admin.js`、`admin-data.js` |
| `utils/mock-builtin.js` | 108 267 B | `request.js`、`commands.js`、`mockdemo/*` |
| `pages/admin/admin-data.js` | 13 882 B | `admin.js` |
| `utils/slices-manifest.js` | 11 049 B | `utils/slices.js` |
| `pages/channel/channel-data.js` | 9 153 B | `channel.js` |
| `pages/admin/lib/admin-pure.js` | 6 066 B | `admin.js` |
| `utils/page-mixin.js` | 1 247 B | 13 个页面 |
| `mockdemo/index/index.js` `.json` `.wxml` `.wxss` | 978 / 167 / 820 / 772 B | 分包页面（`app.json` 注册） |

> 口径：**所有这些文件都先验证了「有引用方」才入库**（`grep -rl <name> --include=*.js/--include=*.json`），不是无引用残留。

### 4.2 改名 / 删除

```
R058  utils/mock.js  →  mockdemo/mock-demo.js
```

- `utils/mock.js`（3 000 行 / 258 758 B）在磁盘已删，系 P1⑤「mock 分层」主动拆分。
- **入库前先确认删除安全**：`grep -rn "utils/mock'" --include=*.js .` ⇒ **空**（无任何残留 require）。
- git 自动识别为 `R058`（58% 相似度）⇒ 该文件的**历史得以延续**，不会被当成「删一个 + 加一个」。

### 4.3 修改文件（43 个，按来源归类）

| 来源 | 代表文件 |
|---|---|
| 分包改造 / `slices.js` 拆分 | `app.json`、`utils/slices.js`、`utils/request.js`、`app.js` |
| 静态数据外置（P1-9/P1-10） | `pages/admin/admin.js`（16855 → 2944 行）、`pages/channel/channel.js`、`pages/group/*` |
| 按纯度分层（P2-2） | `pages/admin/admin.js`（挂 `lib/admin-pure.js`） |
| P0①②③ | `admin.js`（本地镜像剥离）、`assets/bot.png`、`assets/botbuddy-banner.jpg`（图片治理） |
| P2-1 死规则清理 | `app.wxss`（-28 行，49 217 → 47 989 B） |
| 输入框 / 文字截断一族 | 13 个页面（改用 `utils/page-mixin.js`） |
| 订阅中心 · 定时内容推送 | `pages/subscribe/index/*`、`pages/subscribe/daily/*`、`pages/tasks/tasks.js`、`utils/api.js`、`data/daily-modules.js` |
| 配置加固 | `.gitignore` |

### 4.4 配置加固：`.gitignore` 补 4 条

原 `.gitignore` **未列 `.env`**（只有 `*tmp_*`、`*.log`、`*.bak` 等）⇒ 存在「任何一次 `git add -A` 都可能把明文凭证推上去」的隐患。本轮补齐：

```
.env
.env.*
*.pem
*.key
```

> 核验：修改前后磁盘上**都不存在** `.env` / `token` / `*.key` / `*.pem` 文件，本项是**纯预防性加固**，未涉及任何真实凭证。

---

## 五、交付前核验（三项全绿）

| 核验项 | 结果 |
|---|---|
| **逐字节一致** | **295 / 295** —— `git show HEAD:<f> \| md5sum` == 磁盘 `md5sum` |
| 工作区状态 | `git status --short` **空**（干净） |
| 夹带检查 | `git diff --cached --name-only` 中无 `node_modules` / `副本` / `.bak` / `_backup` / `*.log` / `*.tmp` |
| 零改动噪音 | 暂存区**无** `0+/0-` 条目 |
| 空白错误 | `git diff --cached --check` 无输出 |
| CRLF 警告 | `git add` 全程 **0 条** `will be replaced` |
| 属性核验 | `git check-attr text` ⇒ `text: unset`（字节保护生效） |

**仓库现状**：跟踪文件 **295 个**。

---

## 六、回滚说明书

```bash
cd miniprogram

git log --oneline -3                # 找到目标版本
git checkout <sha> -- <某个文件/目录>   # 取出旧版（例：git checkout 40e2210 -- pages/admin/admin.js）
git checkout <sha> -- .             # 整棵工作树回到该版本
```

⚠️ `miniprogram/` 是**独立仓**，回滚命令必须 `cd miniprogram` 后再执行；根仓的同名路径不适用。

---

## 七、遗留：根仓仍未结清（**需你拍板，本轮未动**）

根仓（`cloudfunctions/` `scripts/` `docs/`）现状：

| 类别 | 数量 |
|---|---|
| ` D`（桌面版 tkinter 文件已在磁盘删除但仍被跟踪） | 14 |
| ` M` 已修改 | 25 |
| `??` 未跟踪条目 | 77（展开约 160+ 文件） |

未跟踪条目的实际构成（**不是单纯的源码**）：

| 分组 | 内容 | 建议 |
|---|---|---|
| `.workbuddy/`（73 文件） | 本项目工作记忆（`memory/` `REFERENCE.md` `MEMORY.md` …） | 你定：入库（跨机器可续）还是 ignore |
| `src/`（约 45 文件） | **已废弃的 tkinter 桌面版源码**（`modules/` `utils/` `adapters/` `api/`） | 与 14 个 ` D` 一起决策：要么整目录入库，要么连删除一起提交 |
| `scripts/` 新守卫（约 12 个） | `prepublish-check.js`、`verify-content-push.js`、`verify-page-mixin.js`、`verify-mock-split.js` … | ✅ 应入库（发布前体检链依赖它们） |
| `docs/` 4 个 | 含本轮新增的 2 份（`feature-content-push-20260929.md`、本报告） | ✅ 应入库 |
| `components/` `plugins/` `config/` `assets/logos/` | 4 + 3 + 1 + 15 文件 | 逐个判：运行时是否读取 |
| 根目录单文件 | `cloudbaserc.json`、`config.example.yaml`、`project.config.json`、`launch_gui.py`、`overview.md`… | 逐个判 |
| 🚨 噪音（**不要入库**） | `_backup_命令库菜单_20260911/`、`_removed_backups/`、`scripts/_admin_tiles_verify_out.txt`、`scripts/_audit_input.js`、`scripts/_patch_api_greeting.py` | 手工备份 / 一次性脚本 / 临时输出 |

**两个必须先决策的点**：

1. 🚨 **追踪中的敏感文件**（历史遗留，非本轮引入）：
   `config.yaml`、`config.prod.yaml`、`data/baidu_token.json`、`cloudfunctions/qq-bot-api/config.prod.yaml`。
   其中 `config.prod.yaml` 被运行时 `readFileSync` 读取（部署 pack 必需）⇒ **不能简单 ignore**。需先通读确认是占位符 `${ENV}` 还是明文密钥，再决定「保留跟踪 + 轮换密钥」还是 `git rm --cached`。
2. 🚨 **未跟踪项里含手工备份目录**：`_removed_backups/`、`_backup_命令库菜单_20260911/` ⇒ 入库前必须显式排除，**不得 `git add -A`**。

> 本轮未动根仓：用户诉求仅限 `miniprogram/`，且根仓混着 14 个删除与 77 个未跟踪，一把梭风险高。
