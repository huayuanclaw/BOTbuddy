# plugins 页「启动/停用」改造说明（2026-09-03 15:46）

## 一、用户问题

> image#1「启用模块 8/8」是哪一页？image#2 plugins.js 增加启动和停用，基础系统模板不能停用。

### 1. 第一个问题回答

`image#1` 的「启用模块 8/8 / 模块覆盖率」**就是 `miniprogram/pages/plugins/plugins.js` 的「高级区」模块统计**。`image#2` 的 8 张模块卡片（核心/频道/群管/菜单面板 + 问候名言/资讯热点/养花护/花园游戏/同城本地）就是这张图的数据来源。

- ❌ **不是 ai.js** —— ai.js 没有"模块"概念，只有 Provider / 自定义模型 / 表单。
- ❌ **不是 commands.js** —— commands.js 是「命令 + Markdown 模板 + 按钮编辑器」，与"启用模块"无直接关系。

**澄清来源**：之前 .workbuddy/memory 2026-09-03 多条记录里也曾把这类统计归属为 ai 或 commands，这里正式归正为 plugins.js 高级区。

### 2. 第二个问题改造：checkbox 入口直控启停用

**用户诉求**：plugins.js 的第三方插件前应有一个明显的"启动 / 停用"入口；基础系统模板（核心/频道/群管/菜单面板 4 个 `isBuiltin=true`）**不能停用**。

---

## 二、改动清单（仅 `miniprogram/pages/plugins/plugins.*`，纯前端）

### 1. `plugins.wxml` —— 卡片头 checkbox 改绑定 `togglePower`，内嵌 ✓/⏸

```xml
<!-- 第三方插件 -->
<view
  wx:if="{{!item.isBuiltin}}"
  class="checkbox checkbox-power {{item.enabled!==false ? 'checkbox-on' : ''}}"
  catchtap="togglePower"
  data-id="{{item._id}}"
>
  <text wx:if="{{item.enabled!==false}}">✓</text>
  <text wx:else class="checkbox-off">⏸</text>
</view>
<!-- 基础系统模板：仍然 🔒 锁定，无启停用 toggle -->
<view wx:else class="checkbox checkbox-locked">🔒</view>
```

- **基础系统模板没有 togglePower 入口**——这就是"不可停用"的硬约束实现（在 UI 层就不暴露按钮）。

### 2. `plugins.wxml` —— 卡片展开后新增「🗑 选中删除」按钮（取代原 checkbox 的批量选择语义）

```xml
<view wx:if="{{!item.isBuiltin}}" class="body-actions">
  <view class="ba-btn {{item.enabled!==false?'ba-on':'ba-off'}}" bindtap="togglePlugin" data-id="{{item._id}}">
    {{item.enabled!==false?'✅ 已启用':'⏸ 已停用'}} 切换
  </view>
  <view class="ba-btn {{selectedIds[item._id]?'ba-del-sel':'ba-detail'}}" catchtap="toggleSelect" data-id="{{item._id}}">
    {{selectedIds[item._id]?'🗑 已选删':'🗑 选中删除'}}
  </view>
  <view class="ba-btn ba-detail" bindtap="viewDetail" data-id="{{item._id}}">📋 详情</view>
  <view class="ba-btn ba-export" catchtap="exportSingle" data-plugin-id="{{item.id}}">📤 导出此插件</view>
</view>
```

- **双通道分工**：
  - 卡片头部 checkbox → 快速启停用（最常用）
  - 卡片展开后按钮区 → 切换 / 选删除 / 详情 / 导出

### 3. `plugins.wxml` —— 统计行加启用数

```xml
<text>共 <text class="stat-num">{{totalBuiltins}}</text> 个内置模块（始终启用） · {{totalThirdParty}} 个第三方插件（已启用 <text class="stat-num">{{thirdPartyOnCount}}</text>）</text>
```

### 4. `plugins.wxss` —— 新增样式

```css
.checkbox-power { cursor: pointer; transition: all 0.15s; }
.checkbox-power:active { transform: scale(0.92); }
.checkbox-on { background: #0f9d58; border-color: #0f9d58; }
.checkbox-off { color: #e74c3c !important; font-size: 18rpx !important; line-height: 36rpx; }
.ba-del-sel { background: rgba(231,76,60,0.18); color: #e74c3c; }
```

### 5. `plugins.js` —— 新增 `togglePower` 方法 + data 字段

```javascript
data: {
  ...
  thirdPartyOnCount: 0,  // 第三方插件启用数（不含内置）
},

/**
 * 点击第三方插件前的 checkbox → 直接切换该插件的 启用/停用 状态。
 * 内置模块（isBuiltin=true）在 wxml 层已渲染为 🔒 锁定，无 togglePower 入口。
 * 与 togglePlugin 的区别：togglePower 走乐观更新 + 即时 UI 反馈，
 * 失败时回滚；togglePlugin 走 wxLoading 全局遮罩。
 */
async togglePower(e) {
  const id = e.currentTarget.dataset.id
  const item = (this.data.allItems || []).find(i => i._id === id)
  if (!item || item.isBuiltin) {
    wx.showToast({ title: '内置模块不可停用', icon: 'none' })
    return
  }
  const newState = !(item.enabled !== false)
  const idx = this.data.allItems.findIndex(i => i._id === id)
  const key = 'allItems[' + idx + '].enabled'
  // 乐观更新 UI
  this.setData({ [key]: newState })
  try {
    await api.callWithLoading('plugin/toggle', { id: item.id, enabled: newState }, '处理中...')
    wx.showToast({ title: newState ? '已启动' : '已停用', icon: 'success' })
  } catch (err) {
    // 失败回滚
    this.setData({ [key]: !newState })
    // api.callWithLoading 内部已 toast
  }
},
```

并在 `loadFullList` 成功/失败两分支的 `setData({...})` 中加 `thirdPartyOnCount` 计算：

```javascript
thirdPartyOnCount: thirdParty.filter(p => p.enabled !== false).length,
// 失败分支：
thirdPartyOnCount: allItems.filter(i => i.enabled !== false).length,
```

---

## 三、行为矩阵

| 卡片类型 | 头部 checkbox | 展开后按钮 |
|---|---|---|
| **基础系统模板**（核心/频道/群管/菜单面板）| 🔒 锁定，不可点击 | 提示文案「不可删除或停用」 |
| **第三方插件**（问候名言/资讯热点/养花护/花园游戏/同城本地）| ✓/⏸ 一键启停 | ✅/⏸ 切换、🗑 选中删除、📋 详情、📤 导出此插件 |

---

## 四、校验

- `node --check plugins.js` ✅ 通过
- wxml view 标签平衡
- 4 处「togglePower」绑定均指向第三方插件（`wx:if="{{!item.isBuiltin}}"`），无残留
- 「toggleSelect」仅在卡片展开后按钮区被引用（不再绑定到头部 checkbox）
- 批量删除按钮（汇总）保留，依赖 `toggleSelect` 数据无影响

---

## 五、部署说明

**纯前端改动**，无需重部署任何云函数。在微信开发者工具中：

1. 点击「编译」按钮重新编译小程序
2. 模拟器中进入「高级区」Tab，应能：
   - 看到 4 张固有卡（核心/频道/群管/菜单面板）头部仍是 🔒 锁定，**无法点击**
   - 看到 4 张第三方卡（问候名言/资讯热点/养花护/花园游戏/同城本地）头部 ✓/⏸ 切换
   - 统计行更新为「共 4 个内置模块（始终启用）· 4 个第三方插件（已启用 N）」
3. 点第三方插件 checkbox → 看到「已启动/已停用」toast + 颜色变化（绿色/红色）
4. 展开第三方卡 → 仍可走原有「✅ 已启用/⏸ 已停用 切换」按钮（双通道兜底）

---

## 六、不变量

- 内置模块的「固有」标签 + 绿底卡片样式保留
- `togglePlugin`（展开后切换按钮）保留，与 `togglePower` 形成"头部快速 + 展开精细"双入口
- 「选中删除」语义（`toggleSelect` + `selectedIds`）从头部 checkbox 平移到展开后按钮，**批量删除能力不丢**
- 卡片展开/收拢逻辑、`toggleExpand`、命令清单渲染、`runPluginCommand` 等全部保留
- `commands` 数组的渲染、模块命令数（17/28/14/7）保持原样