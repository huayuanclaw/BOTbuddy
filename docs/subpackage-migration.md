# 小程序分包改造说明

目标：解决上传时「源码包超出最大体积限制」，且不改动任何业务逻辑、交互与界面表现。

---

## 一、改造前的实际情况

| 项目 | 数值 |
| --- | --- |
| 小程序源码总大小 | 3.11 MB（3186.9 KB） |
| 主包上限 | 2 MB |
| 页面数 | 60 |
| 分包数 | 0（全部在主包） |
| tabBar | 无（本项目使用自定义顶部导航条，不受 tabBar 约束） |
| 自定义组件 | 4 个，均在 `/components` |
| 图片资源 | 2 张，共 150.6 KB |

体积分布：`pages` 2593.6 KB、`utils` 321.4 KB（其中 `mock.js` 249 KB）、`assets` 150.6 KB、
`plugins` 29.6 KB、`app.wxss` 26.5 KB、`data` 24.8 KB、`app.js` 18.9 KB、`styles` 10.1 KB、
`templates` 2.9 KB、`components` 4.3 KB。

结论：图片和依赖都不是瓶颈；**唯一问题是 60 个页面全部打进主包**。

---

## 二、跳转入口梳理（改造前全量扫描结果）

| 引用方式 | 数量 | 说明 |
| --- | --- | --- |
| `wx.navigateTo` / `redirectTo` / `reLaunch` / `switchTab` | 16 处 | 全部分布在 11 个页面的 js 中，硬编码 `'/pages/...'` |
| 注入式导航 `navTo`（`data-path`） | 1 处（app.js） | 顶部导航条与页面卡片共用，`path` 取自 `BASE_NAV_PAGES` 与 `data/group-menu-*.js` |
| `<navigator url>` | **0 处** | 无 |
| 页面路径字符串 | 93 处 | 含 `utils/slices.js` 的 `entry`、`app.js` 的白名单路由、`data/group-menu-*.js` 的菜单项 |

关键文件：

- `app.js`：`BASE_NAV_PAGES`（8 个导航页）、`_NO_LOGIN_ROUTES`、`_NO_BOT_CHECK_ROUTES`、
  `_normRouteFromUrl()`、`_guardRedirectToLogin()` 中 `'/pages/' + route` 的拼接
- `utils/slices.js`：`SLICES[].entry`（插片软门控按路由反查）
- `utils/request.js`：`wx.reLaunch({ url: '/pages/login/login' })`
- `data/group-menu-tools.js` / `group-menu-interact.js`：群页功能卡片的跳转路径

**这决定了改造策略**：只要页面路径发生任何变化，上述字符串匹配会集体失效
（白名单失效、软门控失效、`'/pages/' + route` 拼出错误 URL）。

---

## 三、分包划分方案

### 核心技巧：分包 root = 现有页面目录

```json
{ "root": "pages/admin", "name": "admin", "pages": ["admin", "calendar/index/index", ...] }
```

完整页面路径 = `root + '/' + page` = `pages/admin/admin` —— 与改造前**逐字一致**。

因此 `this.route` 不变，`app.js` 的路由归一化、两个路由白名单、插片软门控、`navActive` 高亮
全部天然保持原样，**无需改动任何一行业务代码**。若把页面移到新目录再分包，则必须同步改
`app.js` 的多处字符串处理，风险高且会改变行为。

### 主包（19 个页面 + 共享层，1284.5 KB ≈ 1.25 MB）

| 类别 | 页面 |
| --- | --- |
| 启动页 | `login/login`（必须是 `pages[0]`） |
| 顶部导航全集 | `dashboard/dashboard`、`control/control`、`group/group`、`group/category/index/index`、`channel/channel`、`media/media`、`c2c/c2c`、`services/services`、`community/community` |
| 路由白名单页 | `settings/settings`、`profile/*`（5 页）、`envcheck/envcheck`、`community/community` |
| 守卫重定向目标 | `plugins/plugins`、`dashboard/index/index` |

共享层（留在主包，供分包引用）：`utils`、`assets`、`components`、`templates`、`styles`、`data`、`plugins`。

### 分包（23 个，共 1902.4 KB）

| 分包 root | 大小 | 分包 root | 大小 |
| --- | --- | --- | --- |
| `pages/admin` | 1124.4 KB | `pages/menu` | 26.1 KB |
| `pages/interact` | 134.8 KB | `pages/pet` | 22.6 KB |
| `pages/commands` | 124.1 KB | `pages/activity` | 20.2 KB |
| `pages/ai` | 74.9 KB | `pages/draw` | 16.5 KB |
| `pages/games` | 66.5 KB | `pages/questionbox` | 11.1 KB |
| `pages/wordfilter` | 50.1 KB | `pages/broadcast` | 10.2 KB |
| `pages/subscribe` | 40.6 KB | `pages/sendimage` | 9.0 KB |
| `pages/lottery` | 31.1 KB | `pages/silence` | 7.3 KB |
| `pages/welcome` | 30.2 KB | `pages/logs` | 6.4 KB |
| `pages/voice` | 30.0 KB | `pages/shake` | 5.6 KB |
| `pages/tasks` | 28.5 KB | `pages/fortune` | 5.2 KB |
| `pages/antispam` | 27.0 KB | | |

### 跨包引用规则（已全量核查）

| 方向 | 是否允许 | 本项目实际情况 |
| --- | --- | --- |
| 分包 → 主包 | ✅ 允许 | 分包页面 `require('../../utils/request')`、`@import '../../../styles/group-features.wxss'`、`<wxs src="../../utils/wxs/util.wxs">`、`usingComponents: "/components/empty-state/index"`、`<image src="/assets/bot.png">` |
| 主包 → 分包 | ❌ 禁止 | 0 处 |
| 分包 A → 分包 B | ❌ 禁止 | 0 处 |

跨分包跳转本身是允许的（微信在跳转时自动下载目标分包），所有 `wx.navigateTo` 的 url 保持不变即可。

---

## 四、改动清单

### 修改的文件（1 个）

| 文件 | 变更 |
| --- | --- |
| `miniprogram/app.json` | `pages` 由 60 项缩减为 19 项（主包）；新增 `subPackages` 数组共 23 项；`window` / `darkmode` / `sitemapLocation` 原样保留 |

### 新增文件

| 文件 | 用途 |
| --- | --- |
| `scripts/_make_subpackages.py` | 生成分包版 app.json（内含路径集合一致性断言，失败即中止） |
| `scripts/_verify_subpackages.py` | 校验：路径集合 / 体积 / 跨包引用 / 路由可达性 |
| `scripts/_verify_route_equivalence.py` | 逐页证明改造前后路由逻辑等价 |
| `scripts/_baseline_pages.json` | 改造前 60 个页面路径基线 |
| `backup/miniprogram/app.json.bak.20260912_221747` | 原 app.json 备份 |

### 移动 / 删除的文件

**无。** 目录结构零变动，页面文件全部留在原路径。

### 未改动

业务代码、WXML、WXSS、图片、依赖、云函数 —— 全部未动。

---

## 五、验证步骤与结果

```bash
python scripts/_verify_subpackages.py        # 结构 / 体积 / 跨包引用 / 路由可达
python scripts/_verify_route_equivalence.py  # 路由行为等价性
```

已执行结果：

**`_verify_subpackages.py` → PASSED**

- 页面集合与基线完全一致（60 个，路径逐字不变），无丢失 / 新增 / 重复
- 60 个页面的 `.js/.json/.wxml` 均存在
- 启动页 `pages/login/login` 在主包；无 tabBar 约束
- 分包 root 之间无嵌套
- 主包 **1284.5 KB < 2048 KB**；最大分包 admin **1124.4 KB < 2048 KB**；总计 3186.9 KB < 30 MB
- 176 处引用检查：**0 处** 主包→分包 / 分包 A→分包 B 违规
- 93 处路由字符串：无一因本次改造而失效

**`_verify_route_equivalence.py` → PASSED**

逐页比对 60 个页面，改造前后全部一致：`this.route`、`_normRouteFromUrl()`、
登录态守卫判定、机器人配置门控判定、插片软门控归属、`navActive`。
`pages/` 下 36 个目录全部有归属（主包 13 + 分包 23）。

---

## 六、人工验证步骤（请在微信开发者工具执行）

1. 打开微信开发者工具 → 导入/打开本项目（项目根目录 `BOTbuddy`）。
2. 点「编译」，确认控制台无 `app.json` 相关报错。
3. 详情 → 基本信息 → **代码包大小**：确认主包 < 2 MB（预期约 1.25 MB 源码、压缩后更小）。
4. 逐页跳转冒烟（60 个页面）：
   - 登录 → 仪表盘 → 顶部导航 8 个页签逐个点
   - 设置页 → 后台管理 / 命令与消息 / 插片中心 / AI 配置 / 自定义菜单
   - 个人中心 → 环境检查 / 运行日志 / 编辑资料 / 安全 / 通知
   - 群管理 → 各类功能卡（互动 6 项、AI 3 项、签到、日历、标签、公告、链接解析、违禁词统计）
   - 富媒体 / 单聊 / 同城生活 / 服务应用 / 竞猜 / 谁是卧底 / 订阅 / 宠物 / 抽签 / 画板 / 变声 / 广播台 / 提问箱 / 发图 / 禁言 / 摇一摇 / 欢迎词 / 反广告 / 运势 / 任务 / 活跃度
5. 确认每个分包页面首次打开时控制台出现分包下载日志，且能正常进入（非白屏）。
6. 真机预览重复第 4 步的关键路径。

---

## 七、回滚方式

```bash
cp backup/miniprogram/app.json.bak.20260912_221747 miniprogram/app.json
```

（仅此一个文件，无其它副作用）

---

## 八、已知既有问题（本次未改，避免改变行为）

`utils/slices.js` 中 6 个 `interact-*` 插片的 `entry` 写作 `pages/interact/xxx/index`，
而实际声明页面是 `pages/interact/xxx/index/index` —— 软门控永不命中。
改造前后完全一致，属既有问题，如需修复请单独提出。

## 九、可选的后续优化（当前空间已充足，非必需）

- 图片仅 2 张 151 KB，可压缩或改 CDN（收益有限）
- `utils/mock.js` 249 KB 被主包 `utils/request.js` 依赖，无法移入分包；若确认演示数据可裁剪，可进一步瘦身
