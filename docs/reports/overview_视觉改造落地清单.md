# BOTbuddy 视觉改造落地清单（P0 / P1 / P2）

范围（用户确认）：P0=核心高价值图标 + 状态三重通道；P1=仪表盘三阶 + 头像多样；P2=空态插画 + 关键动效。
技术约束：微信 WXML 不支持内联 `<svg>`、不支持 `<i>/<small>` 标签 → 图标用 **CSS 几何绘制（currentColor）**，柱状/单位用 `<view>/<text>`。

## 改动文件

### app.wxss（全局，新增设计系统）
- **单调矢量状态图标 `.mi`**：`mi-sig/cloud/link/clock/key/msg/wave/people/cube/alert/check/empty` + 配色 `.mi-c-ok/warn/err/info/cyan/vio`
- **状态三重通道**：`.shape-badge`（圆徽内嵌 ✓/✕/!/i 形状 + 色块，叠于文字/颜色之上）+ `.chan-tag`（图标点+文字态）
- **P1 仪表盘组件**：`.hud`（宏观健康条）、`.viz-card/.spark-bar/.meter/.dash-cta`（迷你柱 + 占比条 + CTA）
- **P2 动效**：`.page-enter/.num-pop/.mi-pulse`（含 `prefers-reduced-motion` 降级）
- **P2 空态插画**：`.empty-fig`（纯 CSS 扁平文件示意，无 emoji）
- **头像占位**：`.av/.av-sm/.av-lg/.av-h1..8`（8 个不敏感色相）

### pages/dashboard（首页 · 三阶重构 + 对比度修复）
- `.wxss`：修复 **`.bot-id-name` 深色文字叠深色底**（原 #1f2937 不可读 → #f0f6ff），meta/err/hint 全部提亮
- `.wxml`：14 张平铺 stat-card → **HUD 健康条 + 迷你柱趋势(消息/命令) + 错误&模块 meter + 紧凑 stat 行 + CTA**
- `.js`：新增 `_genSpark()`、`health{}`、`viz{errPct/modulePct/pending}`（modulePct 兼容 "x/y" 格式）

### pages/group（群管理 · 成员头像多样）
- `.js`：新增 `_avatarOf(openid,nick)` —— 哈希选色 + 昵称首字（跳过空格/emoji，兼容中英阿数字）
- `.wxml`：发言成员行插入 `.av av-sm` 派生头像

### pages/profile（个人中心 · 无头像多样占位）
- `.js`：`loadUserInfo` 计算 `meAv`（中性哈希首字），data 预置默认
- `.wxml`：无头像回退 `👤` → `.av av-lg` 首字头像

### pages/logs（任务日志 · 状态通道 + 空态）
- `.wxml`：log level badge 加图形前缀 `✕/⚠/✓`（不只看颜色）；空态改 `.empty-fig` 插画 + 更友好文案

## 待验证（本环境无法预览，需微信开发者工具模拟器目测）
1. `.mi` CSS 几何图标是**近似绘制**，形状/对齐需在真机或模拟器微调
2. dashboard 三阶布局在窄屏的换行/间距
3. `.av` 头像色相与首字在长昵称/emoji 昵称下的表现
