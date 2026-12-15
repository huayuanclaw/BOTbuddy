# 小程序分包 · 按需加载 · 上线发布流程

> 适用：`miniprogram/`（BOTbuddy 微信小程序端）。更新于 2026-09-28。
> 本文回答一个具体诉求：「把 `utils/slices.js` 分包并配置上线发布」。

---

## 一、结论先行：`slices.js` 不能分包，也不应分包

**微信小程序的「分包」是页面级概念，不是文件级。** `app.json` 的 `subPackages` 只登记
`root` + `pages`（页面），根本没有「把某个 JS 文件放进分包」这种配置。一个 JS 模块属于
哪个包，取决于**谁引用它**：

| 引用方 | 所在包 | 结论 |
|---|---|---|
| `app.js`（`require('./utils/slices')`） | **主包**（冷启动必执行） | `slices.js` **必须留在主包** |
| `pages/plugins/plugins.js`（`require('../../utils/slices')`） | **主包**（plugins 页在主包） | 同上 |

而分包代码**只在进入该分包时才会下载/加载**。若把 `slices.js` 移进某个分包：

- `app.js` 冷启动就要 `resolveEnabled()` 算导航与门控 → 取不到模块 → **直接崩**；
- 复制一份又会产生「双源」，两份清单迟早漂移（本项目已因双源踩过 G2 门控不一致的坑）。

所以正确动作**不是**动 `slices.js` 的位置，而是：

1. **模块内部拆分**（数据 / 逻辑分离）——本次已做，见第二节；
2. **配置真正存在的「按需加载」参数**——`lazyCodeLoading` + `preloadRule`，见第三节；
3. **把上线包压到限制内**——见第四节（这才是当初「源码包超出最大体积限制」的真凶）。

---

## 二、已落地：`slices.js` 模块拆分（打包归属不变）

```
miniprogram/utils/
├── slices-manifest.js   ← 新增：只有 SLICES 数组（纯数据，零逻辑）
└── slices.js            ← 只剩运行时工具，并**原样再导出 SLICES**
```

- 对外公开接口**完全不变**：`SLICES / getSliceByRoute / sliceNavPages / resolveEnabled /
  categories / _ROUTE_SLICE`；
- 两个调用方（`app.js`、`pages/plugins/plugins.js`）的 `require` 路径与用法**一行都不用改**；
- 两文件均在**主包**（这是它们唯一正确的位置）。

守卫：`node scripts/verify-slices-split.js` —— 断言「清单是纯数据 / 逻辑文件不再内联 /
运行期接口 6 项齐全且行为自洽 / 调用方 require 未变」。

> 这是**维护性**拆分（数据与逻辑分离），**不产生任何分包或体积收益**——别误会。

---

## 三、按需加载参数（`app.json`）

### 3.1 `lazyCodeLoading` —— 按需注入（真正意义上的「按需加载」）

```json
"lazyCodeLoading": "requiredComponents"
```

- 作用：只注入页面/组件**实际用到**的组件代码，减少启动期注入量。
- 前提：基础库 ≥ 2.11.1；`app.json` 未声明全局 `usingComponents`（本项目满足）。
- **回滚**：删掉这一行即可，无其它影响。

### 3.2 `preloadRule` —— 分包预下载（进入指定页时后台拉取分包）

```json
"preloadRule": {
  "pages/group/group": {
    "network": "wifi",
    "packages": ["lottery","games","pet","shake","voice","admin","welcome","wordfilter","broadcast","activity","tasks","subscribe"]
  }
}
```

- 触发页 `pages/group/group`：群工具中心的入口页。用户从「群管理 → 分类磁贴 → 工具页」
  的路径必经此处，提前预下载可**消除进入工具页时的白屏等待**。
- `packages` 取值不是猜的：等于**群工具中心四个分类「首屏」可达的分包**（由
  `data/group-menu-interact.js`、`data/group-menu-tools.js` 推导）。
- `"network": "wifi"`：仅 Wi-Fi 预下载，避免耗用户流量。
- ⚠️ 预下载有 **2MB 共享限额**（同一命中页触发的预下载总量），超出的部分不会预下载，
  属**正常降级**、不报错。列表顺序即优先级。

**调整方法**：想更保守就把 `packages` 裁到 3–5 个；想换触发时机就把键改成
`pages/group/category/index/index`（分类页，用户已明确要浏览工具，但预下载提前量更小）。

### 3.3 分包构建配置（早已就绪，无需改动）

`app.json#subPackages`：**24 个分包**；主包 19 页 + 分包 39 页 = **58 个注册页**。
`project.config.json#setting`：`minified / minifyWXSS / minifyWXML / es6 / postcss` 均已开启。

---

## 四、上线包的体积（真正的阻塞项）

体检发现主包曾逼近上限，最大元凶是**图片**与**无引用的品牌源图**：

| 文件 | 体积 | 处理 |
|---|---|---|
| `assets/logo/logo-appicon-1024.png` | **693 KB** | **已从上传包剔除**（代码零引用；按 `docs/logo-guide.md` 它的用途是「后台上传到公众平台」与「海报源图」，无需进包） |
| `assets/botbuddy-banner.jpg` | 260 KB | 保留（`dashboard.wxml` 在用） |
| `utils/mock.js` | 253 KB | 保留（`request.js` 演示模式 + `commands` 页兜底，**是真实运行时依赖**） |
| `assets/bot.png` | 68 KB | 保留（`bot-guide.wxml`、`admin.wxml` 头像兜底在用） |

剔除方式（`project.config.json`，只影响**上传包**，文件仍在磁盘与 git 中）：

```json
"packOptions": {
  "ignore": [
    { "value": "assets/logo/logo-appicon-1024.png", "type": "file" },
    { "value": ".gitattributes", "type": "file" },
    { "value": ".gitignore",    "type": "file" }
  ],
  "include": []
}
```

效果（磁盘字节近似）：

| | 剔除前 | 剔除后 |
|---|---|---|
| 主包 | 2.27 MB（113% 上限）❌ | **1.59 MB（79%）** ✅ |
| 总计 | 4.09 MB | 3.42 MB |

> 有意恢复该图进包：删掉 `ignore` 里对应那一项即可。**可逆。**

---

## 五、上线发布流程

### 5.1 发布前体检（每次上传前跑一遍）

```bash
node scripts/prepublish-check.js
```

输出：注册页数 / 分包数 / 主包·分包·总计体积与占比 / 分包明细 Top 12 /
`packOptions.ignore` 清单 / 守卫结果。**exit 0 才继续**。

- 主包 > 2MB 或总计 > 20MB ⇒ 报 `🔴 必须处理` 并 exit 1；
- 主包 > 85% 上限 ⇒ `🟡 建议关注`（提前瘦身）。

> 体积是**近似值**（按目录归属、未计 JS/WXML/WXSS 压缩、图片不压缩）。真实值以
> **微信开发者工具 → 详情 → 基本信息 → 代码包大小** 为准。
> 在受限环境（无法 spawn 子进程）下，脚本会改为打印守卫命令让你手跑。

### 5.2 逐项守卫（建议全绿再上传）

```bash
node scripts/verify-slices-split.js
node scripts/verify-bot-gate.js
node scripts/verify-page-split.js
node scripts/require-path-check.js
node scripts/wxml-check.js
node scripts/wxss-check.js
node scripts/verify-admin-tiles.js
node scripts/verify-input-box.js
node scripts/audit-scroll-padding.js
```

### 5.3 上传与发布

1. 微信开发者工具打开本项目（`miniprogramRoot = miniprogram/`）→ 确认**模拟器编译无报错**；
2. 右上角 **上传** → 填版本号与备注（版本号建议 `x.y.z`，备注写清本次改动）；
3. 「详情 → 基本信息」确认**代码包大小**与第 5.1 节估算同量级；
4. 微信公众平台 → 管理 → 版本管理 → 选中刚上传的版本 → **提交审核**；
5. 审核通过后 → **发布**（可先「设为体验版」自测真机）。

> ⚠️ 云函数与小程序的发布是**两条独立链路**：本文件只管小程序端。云函数改动走
> CloudBase 重传（见项目根 `cloudbaserc.json` 与相关文档），与本流程无交集。

### 5.4 真机冒烟（发布前必做）

- 进任意插片功能页 → 返回 → 再进：确认 `mybot/check` 只打一次（30s 缓存生效）；
- 插片中心开关任一插片：确认不再多发一次无谓的机器人校验请求；
- 群管理 → 群工具中心：确认显示「4 个分类 · 28 项功能」，且进入分类页后返回直接回群页；
- 首次进 `pages/group/group` 后（Wi-Fi）快速点进任一工具页：确认无明显白屏（预下载生效）。

---

## 六、回滚

| 改动 | 回滚动作 |
|---|---|
| `slices.js` 拆分 | 把 `SLICES` 数组搬回 `slices.js`，删 `slices-manifest.js`（公开接口不变，调用方无需动） |
| `lazyCodeLoading` | 删 `app.json` 中该行 |
| `preloadRule` | 删 `app.json` 中该字段 |
| `packOptions.ignore` | 删对应条目（如恢复 `logo-appicon-1024.png` 进包） |

全部为**单点、可逆**改动，互不耦合。
