# 插片中心 AI 配置卡片「img:/assets/bot.png」显示错误修复

## 现象（用户截图）
```
img:/assets/bot.png  AI 配置 [已启用]  [●开关]  [进入]
```
卡片左边的图标位置直接显示了原始字符串 `img:/assets/bot.png`，没有按预期渲染为 `<image src="/assets/bot.png">`。

## 根因
- `miniprogram/utils/slices.js:52` 给 AI slice 配的 icon 是字符串 `'img:/assets/bot.png'`
- 原本的 wxml 模板（slice 卡片 L78 + sel-chip L48）通过字符串前缀判断决定是否渲染 `<image>`：
  ```wxml
  <block wx:if="{{s.icon && s.icon.indexOf('img:')===0}}">
    <image src="{{s.icon.slice(4)}}" />
  </block>
  <text wx:else>{{s.icon}}</text>
  ```
- 实际渲染结果走入了 `wx:else` 分支——`img:/assets/bot.png` 被当成 emoji/纯文本输出。
- 这种「wxml 表达式里用 indexOf 解析字符串前缀」的做法在某些情况（缓存、表达式重解析、特殊字符转义）下不稳定，可靠做法是**在数据层就把 icon 归一化**。

## 修复（纯前端）

### 1. `plugins.js` 顶部加归一化函数
```js
function _splitIcon(raw) {
  const s = (raw == null ? '' : String(raw))
  if (s.indexOf('img:') === 0) return { type: 'image', value: s.slice(4).trim() }
  return { type: 'emoji', value: s }
}
```

### 2. `_rebuildSlices` 数据层转换
```js
const flat = slices.SLICES.map(s => {
  ...
  return {
    ...
    icon: _splitIcon(s.icon),     // ← 关键：data 层就转好结构
    ...
  }
})
```
`sliceSelectedList` 同理：
```js
sliceSelectedList: flat.filter(s => s.on).map(s => ({
  id: s.id, name: s.name,
  icon: _splitIcon(s.icon),        // ← 已选 chip 同步转换
  nav: s.nav,
}))
```

### 3. wxml 改用结构化判断（**两处**）

**slice 卡片**（plugins.wxml L77-81）：
```wxml
<view class="sc-left">
  <block wx:if="{{s.icon.type==='image'}}">
    <image class="sc-icon-img" src="{{s.icon.value}}" mode="aspectFit"></image>
  </block>
  <text wx:else class="sc-icon">{{s.icon.value}}</text>
  ...
</view>
```

**已选 chip**（plugins.wxml L48-51）：
```wxml
<block wx:if="{{item.icon.type==='image'}}">
  <image class="sel-chip-img" src="{{item.icon.value}}" mode="aspectFit"></image>
</block>
<block wx:else>{{item.icon.value}} </block>
```

## 改动文件清单
| 文件 | 改动 |
|---|---|
| `miniprogram/pages/plugins/plugins.js` | 顶部加 `_splitIcon`；`_rebuildSlices` 把 `s.icon = _splitIcon(s.icon)`；`sliceSelectedList` 同步转换 |
| `miniprogram/pages/plugins/plugins.wxml` | slice 卡片 L77-81 改用 `s.icon.type==='image'`；sel-chip L48-51 改用 `item.icon.type==='image'` |
| `miniprogram/pages/plugins/plugins.wxss` | 不变（`.sc-icon-img` / `.sel-chip-img` 样式已存在） |

## 校验
- `node --check plugins.js` ✅
- wxml 标签平衡 ✅
- 全文再无 `indexOf('img:')` 的字符串前缀判断（除 js 内部 `_splitIcon` 自身）
- 全部 emoji 卡片（📋/🌆/⌨️/🛡️/🩺 等）走 `wx:else` 分支正常显示；
  AI 卡片（`'img:/assets/bot.png'`）走 `wx:if` 分支显示 `bot.png` 图标。

## 部署
**纯前端改动**——只需在微信开发者工具点「编译」即生效，云函数不需要动。

## 复用价值
凡 icon 字段带前缀协议（`img:` / `emoji:` / `text:` 等），都应在**数据层**转 `{type, value}` 结构，
避免 wxml 表达式解析字符串前缀造成原始协议文本漏出。已记入 2026-09-03.md。
