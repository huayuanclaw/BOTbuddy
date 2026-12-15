/**
 * emoji → 统一线性图标名 的单一真源
 * ------------------------------------------------------------------
 * 目标风格：Services.page.tsx 的 `<Icon size={34} />` —— 24×24 网格、
 * stroke: currentColor / 1.6px / 圆角连接、陶土棕 var(--accent) 单色。
 *
 * 为什么保留 emoji 字符串而不直接改配置：
 *   · subscribeConfig.ts / keywordConfig.ts 会被守卫用 TypeScript 转译后在 vm 里**真跑**，
 *     且后端 `subscribe/digest_tpls` 也会回传 icon 字段 ⇒ 字符串改了就会两处漂移。
 *   · 让渲染层统一走 iconNode(icon) 自动转换，配置与云端数据一律不动，
 *     新出现的 emoji 只要补进本表即可，不必逐页改文案。
 *
 * 本文件保持**纯 TS、无 JSX、无 import**：守卫可 transpile 后在 vm 里真跑 iconNameOf。
 */

/** 键为去掉 U+FE0F 变体选择符后的 emoji；值必须都是 Icon.tsx 里已登记的图标名。 */
export const EMOJI_ICON_MAP: Record<string, string> = {
  // 状态 / 提示
  '✅': 'checkCircle',
  '⚠': 'alert',
  '❌': 'errorCircle',
  '💡': 'infoCircle',
  '✕': 'close',
  '✗': 'close',
  '✓': 'check',
  '➕': 'plus',
  // 导航 / 目标
  '🎯': 'dot',
  '👥': 'group',
  '📢': 'announce',
  '📡': 'subscribe',
  '📣': 'announce',
  '💬': 'chat',
  '🔑': 'search',
  '🔗': 'link',
  '🧰': 'grid',
  '🛎': 'bell',
  // 内容 / 文件
  '📰': 'news',
  '📋': 'copy',
  '📄': 'file',
  '📜': 'file',
  '🗂': 'file',
  '📭': 'file',
  '💾': 'cloud',
  '📺': 'video2',
  '🎴': 'cards',
  '🖼': 'image',
  '📱': 'globe',
  '💻': 'commands',
  '📤': 'send',
  // 动作 / 设置
  '⚡': 'bolt',
  '🔥': 'bolt',
  '⚙': 'settings',
  '🔧': 'settings',
  '🔄': 'refresh',
  '🔍': 'search',
  '👁': 'search',
  '🎨': 'layers',
  '✍': 'edit',
  '☁': 'cloud',
  '🚀': 'rocket',
  '🌸': 'ai',
  '⏰': 'calendar',
  '⏳': 'tasks',

  // 群工具中心 4 分类 + 23 磁贴：groupTools.ts 保留小程序原始 emoji 字段不动，
  // 由渲染层 iconNode / Ico 统一查表转成线性图标（云端/旧数据不必改）。
  // 🚨 键一律去掉 U+FE0F 变体选择符，图标名必须是 Icon.tsx 的 ICON_PATHS 已登记项。
  '🎮': 'gamepad',
  '🛡': 'shield',
  '📊': 'stats',
  '🕵': 'search',
  '🤖': 'bot',
  '🎲': 'dice',
  '🔊': 'mic',
  '🔮': 'crystal',
  '🎵': 'music',
  '🏷': 'tag',
  '👋': 'group',
  '🧹': 'broom',
  '📻': 'channel',
  '🚫': 'ban',
  '🔇': 'mute',
  '📈': 'stats',
  '📅': 'calendar'
}

/**
 * 把一个「图标值」解析成 Icon.tsx 认识的图标名。
 *  - 已是合法图标名 → 原样返回（配置可以逐步迁移到逻辑名，不用一次性改完）
 *  - emoji（含 U+FE0F 变体选择符）→ 归一化后查表
 *  - 其它文本（如 '📺 B站' 这种复合 label）→ 返回 ''，由调用方原样显示
 *    ⇒ 复合 label 必须在配置里拆出独立 icon 字段，页面不要整串丢进来。
 */
export function iconNameOf(icon: any, knownIconNames: string[]): string {
  if (typeof icon !== 'string' || !icon) return ''
  if (knownIconNames.indexOf(icon) >= 0) return icon
  const key = icon.replace(/\uFE0F/g, '')
  if (knownIconNames.indexOf(key) >= 0) return key
  return EMOJI_ICON_MAP[key] || ''
}
