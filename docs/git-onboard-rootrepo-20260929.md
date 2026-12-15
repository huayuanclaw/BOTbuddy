# 根仓分批入库报告（2026-09-29）

> 承接 `docs/git-onboard-miniprogram-20260929.md`（`miniprogram/` 独立仓，提交 `d14dd84`）。
> 本报告覆盖**根仓**（`gitee.com/garden-assistant/qq-bot`，分支 `main`）的分批入库。

---

## 一、总览

按「先 scripts/ 新守卫 → 再 docs/ → 最后 src/ 与配置敏感文件」三批推进。第 3 批因内容跨度大（安全止损 vs 功能入库），在批内拆为 2 个提交；收尾时又追补 2 个提交（报告本身 + 行尾修正），共 **6 个提交**：

| # | 提交 | 说明 | 规模 |
|---|---|---|---|
| 1 | `dea4d50` | `chore(scripts)` 新增 12 个守卫/扫描脚本，隔离一次性产物 | 16 文件 `+1988/-10` |
| 2 | `1a10d1a` | `docs` 入库 4 份技术文档 + 根级 `overview.md` | 5 文件 `+1836` |
| 3 | `7bf6d80` | `fix(security)` 停止跟踪 2 个运行时凭证文件 + `.gitignore` 加固 | 3 文件 `+31/-3` |
| 4 | `a710b7d` | `feat(src)` 命令模块拆分成果 + 云函数改动 + 项目配置 + 记录废弃删除 | 95 文件 `+26027/-1853` |
| 5 | `038b8db` | `docs` 补本报告 | 1 文件 |
| 6 | `5c06541` | `fix(eol)` 修正 6 个 `-text` 文件的行尾口径错配（见 7-3） | 6 文件（纯行尾） |

**结果**：工作区干净（`git status --short` 空）、`git diff HEAD --exit-code = 0`、跟踪文件 **184 → 230**；`-text` 文件 143 个 `i`/`w` 全一致、0 错配。

---

## 二、第 1 批 · scripts/ 新守卫（`dea4d50`）

### 入库 12 个新脚本
`verify-content-push` / `verify-admin-pure` / `verify-page-split` / `verify-page-mixin` / `verify-slices-split` / `verify-preload` / `verify-orphan-pages` / `verify-mock-split` / `verify-console-silence` / `verify-bot-gate` / `prepublish-check`（发布前体检总入口）/ `appwxss-orphans`

### 修改 3 个既有守卫
`verify-subscribe-flow`（输入位/字段数断言改为**按区块切片** —— 页面新增 push 区块后整页计数失真）、`verify-subscribe-push`、`verify-c2c-nick`。

### `.gitignore` 隔离一次性产物
```gitignore
scripts/_admin_tiles_verify_out.txt   # verify-admin-tiles 的输出快照
scripts/_audit_input.js               # 一次性审计（成果已固化为 verify-input-box.js）
scripts/_patch_api_greeting.py        # 补丁已应用完毕
```
> ⚠️ **刻意用精确列举而非 `scripts/_*` 通配**：仓库里已存在被跟踪的 `scripts/_baseline_pages.json`，通配会为将来的「确实要入库的 `_` 前缀脚本」埋下**静默忽略**的雷。

---

## 三、第 2 批 · docs/（`1a10d1a`）

| 文件 | 说明 |
|---|---|
| `docs/audit-optimization-20260928.md` | 全项目审计与优化台账（十五节 / 1133 行） |
| `docs/feature-content-push-20260929.md` | 订阅中心「定时内容推送」落地说明 |
| `docs/git-onboard-miniprogram-20260929.md` | `miniprogram/` 独立仓入库报告 |
| `docs/deploy-miniprogram.md` | 小程序部署说明 |
| `overview.md`（根级） | 邮箱绑定（统一账号身份）功能说明 |

> `overview.md` 与既有 `docs/unified_login_impl.md` 主题相邻，后续可考虑归入 `docs/`。

---

## 四、第 3 批 · src/ + 配置敏感文件（`7bf6d80` + `a710b7d`）

### 4-1 `fix(security)` —— 止损与加固

**停止跟踪**（`git rm --cached`，文件保留在磁盘）：
- `data/baidu_token.json` —— 含百度 `access_token` 明文，属运行时缓存（每次刷新即覆盖）
- `data/bot.pid` —— 进程 PID，每次启动都变

> 两者此前处于 **「已被 `.gitignore` 忽略、却仍被跟踪」的矛盾状态**。
> 关键判据：**`gitignore` 规则对已跟踪文件完全无效** —— 必须显式 `git rm --cached` 才会真正生效。

**`.gitignore` 新增排除**（全部以 `/` 锚定仓库根，避免误伤 `miniprogram/assets/` 等同名子目录）：

| 规则 | 对象 | 理由 |
|---|---|---|
| `/.workbuddy/` | AI 工具目录（记忆 3.3 MB + 临时产物） | 非项目代码，且随会话持续膨胀 |
| `/assets/logos/` | 15 个候选 logo PNG | 最终版已入库 `docs/logo-dist/` |
| `/launch_gui.py` `/_auth.py` `/_env_check.py` | tkinter 桌面版三件套 | 已废弃；`main.py` 不依赖这三者 |
| `/components/` | 桌面版组件 | 与 `miniprogram/components/pet-animation/` 重复 |
| `/_backup_*/` `/_removed_backups/` | 改造快照归档 | 体积大，git 本身已提供历史 |
| `/project.private.config.json` | 微信开发者工具私有配置 | 官方建议不入库（含本机编译条件） |

并补注释澄清 `config.yaml` / `config.prod.yaml` 两条**对已跟踪文件不生效**，安全性依赖「内容全为 `${ENV}` 占位 + 真实值走 `.env`」。

### 4-2 `feat(src)` —— 功能入库

**新增 61 个**：
- **命令模块拆分**（巨型 `command_handlers.py` → 按域子包，每包带 `manifest.yaml`）：`src/modules/{core,group,channel,menu_panel}/`
- 此前从未入库的活跃模块 23 个：`community_features` / `group_features` / `group_events` / `group_welcome` / `group_registry` / `group_leave` / `group_leave_config` / `bind_qq` / `bot_health` / `md_history` / `md_template` / `menu_manager` / `miniprogram_api` / `cloudbase_command_consumer` / `seasonal_care` / `water_assistant` / `water_knowledge` / `water_weather_analyzer` / `weather_alert` / `disease_diagnosis` / `disease_knowledge` / `fun_test` / `module_map`
- **插件体系**：`plugin_api` / `plugin_loader` / `plugin_registry` / `plugin_watcher` / `third_party_loader` / `llm_plugin_descriptor` + 示例插件 `plugins/hello_demo/` + `plugins/README.md`
- **适配与工具层**：`src/adapters/storage.py`、`src/api/miniapp_service.py`、`src/handlers/common.py`、`src/utils/{error_handler,health_server,hot_image,image_utils,rate_limiter,url_safety}.py`
- **项目配置**：`cloudbaserc.json`、`project.config.json`、`config.example.yaml`（**全为 `YOUR_*` 占位**）、`config/mcporter.json`

**云函数改动（含本轮「订阅中心 · 定时内容推送」）**：
| 文件 | 改动量 | 要点 |
|---|---|---|
| `qq-bot-api/index.js` | `+614/-92` | 三源内容构建（`song`/`news`/`wechatMp`）+ `task/build` 统一出口 |
| `qq-bot-scheduler/index.js` | `+87/-33` | 非 text 源统一改走 api `task/build` ⇒「立即执行」≡「到点执行」 |
| `qq-bot-webhook/index.js` | `+100/-16` | C2C AI 轻量冷却（10s）+ AI 关闭标记（兜底文案不泄露内部术语） |

**修改 20 个**：`src/` 下 13 个（`command_router.py` `+205`、`utils/config.py` `+212` 等）+ `main.py` + `requirements.txt`（补 `python-dotenv` / `psutil`）+ `config.yaml` / `config.prod.yaml`（凭证改为 `${ENV}` 占位）。

**删除 14 个（如实记录磁盘现状）**：
- **Cloud Run / Docker 路线废弃**：`.dockerignore`、`Dockerfile`、`cloudbase.yaml`、`cloudrun_entry.py`、`CLOUDRUN_DEPLOY.md`（根级，已由 `docs/CLOUDRUN_DEPLOY.md` 取代）
- **桌面版配套**：`start.ps1`、`watchdog.py`
- **已拆分的旧单体**：`src/handlers/command_handlers.py`
- **本就不该入库的一次性脚本**：`check_flower.py`、`check_remind.py`、`generate_report.py`、`test_history.py`
- `assets/miniprogram_qr.jpg`
- **`README.md`**：内容描述的是**已废弃的 WebSocket 直连架构**（其列举的 `start.ps1` / `command_handlers.py` 正是本批删除项），与现状不符 ⇒ 一并删除

---

## 五、核验

| 项目 | 结果 |
|---|---|
| 工作区状态 | `git status --short` 空 |
| 内容一致性 | `git diff HEAD --exit-code = 0`、`git diff --cached --exit-code = 0` |
| **本次改动文件字节级** | 三批涉及文件 `git show HEAD:<f> \| cmp -s - <f>` **全部一致** |
| 夹带检查 | 无 `node_modules` / 备份 / 零改动噪音条目 |
| 凭证扫描 | 新入库 `src/` `plugins/` `config*` **无硬编码密钥**（`baidu_token` 仅变量名） |
| 敏感信息扫描 | 4 份新文档无明文凭证 |
| 临时残留 | 0（`.gitignore.wtmp` 已 mv 归一） |

---

## 六、核验方法的四个坑（本轮实测踩出）

1. **`md5sum` 不能作为唯一判据** —— Git Bash 下对含 CR 文件可能按文本模式读取；本轮实测 `md5sum` 与 `md5sum --binary` 结果相同，但结论不应依赖它。
2. **`git hash-object <file>` 缺 `--path` 不应用按路径的 `.gitattributes`** —— 拿它当「磁盘 == 仓库」的判据会得到**假不一致**（本轮实测误报 7 个文件）。
3. **即使加上 `--path`，`core.autocrlf=true` 仍会在计算时转换** —— 若仓库内某文件恰好存的是 CRLF（入库时 autocrlf 尚未开启），同样**假报不一致**（本轮 `LICENSE` 即此例：磁盘与仓库**字节完全相同**，9441 B / 194 CR）。
4. 🚨 **`git status` / `git diff` 会因 stat 缓存而谎报干净**（本轮追 6 个行尾文件时踩出，详见 7-3）—— 索引条目缓存了入库当时的 `size + mtime`，与当前磁盘一致时 git **直接跳过内容比较**。故「status 干净」既不能证明字节一致，也不能证明行尾口径正确。

> ✅ **单文件权威判据**：`git show HEAD:<f> | cmp -s - <f>`（`cmp` 纯字节比较，不经任何文本模式）。
> ✅ **行尾权威判据**：`git ls-files --eol`（`i/… w/…` 两列 + `attr/`）。**比较时必须去掉 `i/` / `w/` 前缀再比**，否则 `i/crlf` 与 `w/crlf` 必然"全不一致"（本轮误报 230 条）。
> ✅ 整体判据：`git status --porcelain` 空 **且** `git diff --exit-code HEAD` 为 0 —— 但**仅此不够**，必须叠加 `cmp` 与 `--eol`。

---

## 七、遗留问题（需你决策）

### 7-1 🔴 明文凭证已进入 git 历史
| 凭证 | 位置 | 现状 |
|---|---|---|
| QQ `AppSecret` | `config.yaml` 的**旧版本提交** | 现文件已改 `${QQ_APP_SECRET}` 占位，但历史可检索 |
| 百度 `access_token` | `data/baidu_token.json` 的**历史提交** | 本轮已停止跟踪，历史仍在 |

**本轮仅止损**（不再继续记录）。按你的决定，历史改写与密钥轮换另行安排：
- **请尽快到 QQ 开放平台重置 AppSecret**（`https://q.qq.com` → 应用详情 → 基本配置）
- 百度 token 已过有效期（`expires_at` ≈ 2026-07），风险较低

### 7-2 ⚠️ 仓库已无 `README.md`
根 README 随废弃架构一并删除。建议补写一份反映**「CloudBase 云函数 + 微信小程序双端」**现状的新版。

### 7-3 ✅ 6 个文件的行尾口径错配（历史遗留，已修复 → `5c06541`）
`docs/logo-dist/{mark,mark-mono,mark-reverse,safe-zone}.svg`、`docs/logo-dist/spec.html`、`scripts/_baseline_pages.json` —— 入库时（2026-09-27）被 `core.autocrlf=true` 转成 LF，之后 `.gitattributes` 才给 `docs/**`、`scripts/**` 加上 `-text`（= 不做任何换行转换），于是形成 **仓库 LF / 磁盘 CRLF** 错配。

**为什么这不是"无害的不一致"，而是潜伏的 diff 地雷**：`-text` 意味着 git 的 clean 过滤器是恒等映射 ⇒ 只要该文件 mtime 被任何工具触碰，git 就会重新哈希并把 CRLF 原样写进版本库 ⇒ 表现为「整文件重写」的假 diff。

**修复**：`git add --renormalize -- <6 个文件>` ⇒ 版本库存 CRLF，与磁盘逐字节一致，**磁盘文件未做任何改动**。验证：numstat 为等量 `+/−`（8/8、11/11、106/106、61/61），且 `git diff -w` 为空 ⇒ 纯行尾差异。修复后 `git ls-files --eol` 显示 `i/crlf w/crlf`。

> 🚨 **本轮最重要的核验教训：`git status` / `git diff` 会因 stat 缓存（size+mtime 与索引条目一致）而谎报干净。**
> 判行尾口径的**唯一权威判据是 `git ls-files --eol`**（`i/… w/…` 两列 + `attr/`）。补充三点：
> 1. `attr/-text` 的文件**必须** `i` 与 `w` 两列一致（否则就是地雷）；
> 2. `attr/` 为空的文件出现 `i/lf w/crlf` 是 `core.autocrlf=true` 的**正常态**（clean 过滤器会归一，git 比较不会误报），无需处理 —— 本仓 48 个属此类（`src/**`、`config.example.yaml` 等）；
> 3. 比较两列时必须**去掉 `i/` 与 `w/` 前缀**再比（`i/crlf` 与 `w/crlf` 字符串本就不同，直接比必然全部"不一致"）。

### 7-4 待归档的有价值文档
`.workbuddy/artifacts/`（6 份）与 `.workbuddy/documents/`（4 份）共 10 份设计/审查报告，因 `.workbuddy/` 整体排除，建议手工复制到 `docs/` 后入库。

### 7-5 `data/` 下仍有敏感文件（当前安全）
`admin_creds.json`、`smtp_config.json`、`user_accounts.json`、`bots.json` 等均**未跟踪且被 `data/` 规则忽略** ⇒ 安全。**切勿**用 `git add -A` 或 `git add -f data/`。

---

## 八、回滚

```bash
cd C:/Users/Administrator/Desktop/BOTbuddy

# 单独撤销某一批（保留后续提交，仅反向应用该提交的改动）
git revert --no-commit dea4d50 && git commit -m "revert: 撤回 scripts 批次"
git revert --no-commit 1a10d1a && git commit -m "revert: 撤回 docs 批次"
git revert --no-commit 7bf6d80 && git commit -m "revert: 撤回安全止损批次"
git revert --no-commit a710b7d && git commit -m "revert: 撤回 src 批次"

# 若只需恢复单个文件的删除（例：找回 README.md）
git checkout a710b7d^ -- README.md
```

> ⚠️ 注意：`7bf6d80` 的 `git rm --cached` 使 `data/baidu_token.json`、`data/bot.pid` 退出跟踪；
> revert 后它们会重新被跟踪 —— 除非同时修正 `.gitignore`，否则等于**又把凭证放回版本控制**。
