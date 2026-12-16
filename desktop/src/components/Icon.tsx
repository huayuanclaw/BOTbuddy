import React from 'react'
import { iconNameOf } from './iconMap'

export { EMOJI_ICON_MAP } from './iconMap'

// 统一线性图标集：24×24 网格，描边 currentColor，1.6px，圆角连接。
// 风格：温和、手感一致的线条图标，取代 emoji 与 neon 图标字体，消除「AI 生成感」。
// 新增图标：在 ICON_PATHS 增加 name -> 若干 path 的 d 字符串即可。
const ICON_PATHS: Record<string, string[]> = {
  // ── 导航 / 服务 ──
  // 品牌标志：B 字母单体字（BOTbuddy），衬线手写感，区别于通用机器人 emoji
  brand: ['M6 4h7a4 4 0 0 1 0 8H6z', 'M6 12h8a4 4 0 0 1 0 8H6z', 'M6 4v16'],
  home: ['M3 11 12 4l9 7', 'M5 10v9h5v-5h4v5h5v-9'],
  control: ['M4 8h8', 'M16 8h4', 'M14 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0', 'M4 16h4', 'M12 16h8', 'M10 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0'],
  group: ['M8 11a3 3 0 1 0 0-6 3 3 0 1 0 0 6Z', 'M2 19a6 6 0 0 1 12 0', 'M17 11a3 3 0 1 0 0-6 3 3 0 1 0 0 6Z', 'M15 14a6 6 0 0 1 7 5'],
  subscribe: ['M12 3v6', 'M8.5 9a4 4 0 0 1 7 0', 'M5.5 9a8 8 0 0 1 13 0', 'M12 13v4', 'M9 21h6'],
  channel: ['M3 6.5h18v11H3z', 'M8 21h8', 'M9.5 11l5 2.5L9.5 16z'],
  media: ['M12 3a9 9 0 1 0 0 .01', 'M10 8.5l5 3.5-5 3.5z'],
  chat: ['M4 5h16v10H9l-4 4v-4H4z'],
  ai: ['M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z'],
  // 花友游戏：五瓣花 + 茎叶（与侧栏「花友游戏」入口同形）
  flower: ['M12 8a2 2 0 1 0 0 4 2 2 0 1 0 0-4Z',
    'M12 4c-2.2 0-3 2.2-1.6 3.5C8.6 6.4 6.4 8 7.4 10c-2 .3-2.6 2.6-.9 3.8 1.5 1 1.5 3 .4 4.2 2 .7 3.6-.7 3.1-2.6h4c-.5 1.9 1.1 3.3 3.1 2.6-1.1-1.2-1.1-3.2.4-4.2 1.7-1.2 1.1-3.5-.9-3.8 1-2-1.2-3.6-3-2.5C15 6.2 14.2 4 12 4Z',
    'M12 18v3', 'M12 20c-1.6 0-2.6-.8-3-2', 'M12 20c1.6 0 2.6-.8 3-2'],
  commands: ['M4 5h16v14H4z', 'M7 9l3 3-3 3', 'M13 15h4'],
  switch: ['M16 8H8a4 4 0 0 0 0 8h8a4 4 0 0 0 0-8Z', 'M16 16a4 4 0 1 0 0-8 4 4 0 1 0 0 8'],
  tasks: ['M12 7v5l3 2', 'M12 3a9 9 0 1 0 0 .01'],
  shield: ['M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  admin: ['M4 8h16v11H4z', 'M9 8V6a2 2 0 0 1 4 0v2', 'M14 8V6a2 2 0 0 1 4 0v2', 'M4 12h16'],
  logs: ['M6 3h9l4 4v14H6z', 'M14 3v5h5', 'M9 12h6M9 16h6'],
  check: ['M14 7a4 4 0 0 1-5 5L5 18l1 1 5-5a4 4 0 0 0 5-5l-2 2-2-2 2-2z'],
  plugins: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  bot: ['M5 13a7 7 0 0 1 14 0v3a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3z', 'M12 3v3', 'M9.5 13h.01M14.5 13h.01'],
  profile: ['M12 12a4 4 0 1 0 0-8 4 4 0 1 0 0 8Z', 'M5 20a7 7 0 0 1 14 0'],
  settings: ['M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6Z', 'M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2'],

  // ── 主控磁贴 ──
  rocket: ['M12 3c3 2 4 5 4 8l-2 4H10l-2-4c0-3 1-6 4-8Z', 'M9 15l-1.5 4L12 17.5 16.5 19 15 15', 'M12 9a1.5 1.5 0 1 0 .01 0'],
  stop: ['M8 8h8v8H8z'],
  cloud: ['M7 17a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1.5A3.5 3.5 0 0 1 17 17z'],
  // 晴：标题栏天气跳窗用（与 cloud 同网格，纯描边，不引入彩色 emoji）
  sun: ['M12 7.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 1 0 0-8.8Z', 'M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22',
    'M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M19.1 4.9l-1.6 1.6M6.5 17.5l-1.6 1.6'],
  refresh: ['M20 11a8 8 0 1 0-2 5', 'M20 5v6h-6'],
  broom: ['M19 4l-7 7', 'M5 20l9-9', 'M13 6l6 6-8 8-3 1 1-3z'],
  link: ['M9 15l6-6', 'M10 7l1-1a4 4 0 0 1 6 6l-1 1', 'M14 17l-1 1a4 4 0 0 1-6-6l1-1'],
  upload: ['M21 3l-9 9', 'M21 3l-7 18-3-8-8-3z'],
  alert: ['M12 4l9 16H3z', 'M12 10v5', 'M12 17h.01'],

  // ── 通用 ──
  // 行内明文切换（第三方 API Keys 卡片）：与小程序 ai.wxml 的眼睛按钮同形，
  // 但走统一线性图标，不引入彩色 emoji / 图标字体。
  eye: ['M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6Z', 'M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6Z'],
  eyeOff: ['M3 3l18 18', 'M10.6 6.2A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.5', 'M6.3 7.7C3.6 9.4 2 12 2 12s4 6 10 6a10 10 0 0 0 3.4-.6', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14Z', 'M20 20l-4-4'],
  send: ['M21 3l-9 9', 'M21 3l-7 18-3-8-8-3z'],
  play: ['M7 5l12 7-12 7z'],
  pause: ['M8 5v14M16 5v14'],
  plus: ['M12 5v14M5 12h14'],
  close: ['M6 6l12 12M18 6 6 18'],
  arrowRight: ['M5 12h14M13 6l6 6-6 6'],
  arrowLeft: ['M19 12H5M11 18l-6-6 6-6'],
  arrowDown: ['M12 5v14M6 13l6 6 6-6'],
  // 折叠箭头（插件中心「文件夹插件」区的展开 / 收起下拉键）：细折线，只用一条 V 型笔画
  chevronDown: ['M6 9l6 6 6-6'],
  chevronRight: ['M9 6l6 6-6 6'],
  checkCircle: ['M12 3a9 9 0 1 0 0 .01', 'M8 12l3 3 5-6'],
  infoCircle: ['M12 3a9 9 0 1 0 0 .01', 'M12 11v5', 'M12 8h.01'],
  errorCircle: ['M12 3a9 9 0 1 0 0 .01', 'M9 9l6 6M15 9l-6 6'],
  copy: ['M9 9h10v10H9z', 'M5 15H4V5h10v1'],
  trash: ['M5 7h14M9 7V5h6v2M7 7l1 13h8l1-13'],
  edit: ['M4 20l4-1 10-10-3-3L5 16z', 'M14 6l3 3'],
  bell: ['M6 16V11a6 6 0 0 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0'],
  calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4M16 3v4'],
  lock: ['M6 10V8a6 6 0 0 1 12 0v2', 'M5 10h14v10H5z'],
  image: ['M4 5h16v14H4z', 'M8 11a1.5 1.5 0 1 0 0-.01', 'M20 15l-5-5L7 17'],
  // 「正在输入」：气泡 + 三个小圆点（QQ 输入区工具栏的 typing 指示）
  typing: ['M4 5h16v10H10l-5 4v-4H4z', 'M9 10a1 1 0 1 0 .01 0', 'M12 10a1 1 0 1 0 .01 0', 'M15 10a1 1 0 1 0 .01 0'],
  // 表情（QQ 输入区工具栏）：笑脸轮廓 + 两眼 + 上扬嘴，与既有线性风格同网格
  smile: ['M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z', 'M9 10h.01M15 10h.01', 'M8.5 14a4 4 0 0 0 7 0'],
  video: ['M4 6h11v12H4z', 'M15 10l5-3v9l-5-3'],
  music: ['M9 18a3 3 0 1 0 0-.01', 'M9 18V6l10-2v12', 'M19 16a3 3 0 1 0 0-.01'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  globe: ['M12 3a9 9 0 1 0 0 .01', 'M3 12h18', 'M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'],
  bolt: ['M13 3 5 13h6l-1 8 8-10h-6z'],
  news: ['M4 5h16v14H4z', 'M7 9h10M7 13h10M7 17h6'],
  stats: ['M4 20V10M10 20V4M16 20v-7M22 20H2'],
  tag: ['M4 12l8-8h7v7l-8 8z', 'M8 8h.01'],
  announce: ['M3 11v2l13 5V6z', 'M17 8a3 3 0 0 1 0 6', 'M6 14v4h3v-4'],
  video2: ['M4 6h11v12H4z', 'M15 10l5-3v9l-5-3'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5'],
  grid: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  list: ['M4 7h16M4 12h16M4 17h16'],
  external: ['M14 5h5v5', 'M19 5l-8 8', 'M12 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6'],
  dot: ['M12 12a1.5 1.5 0 1 0 0-.01'],

  // ── 群工具专用（同一 24×24 网格 / currentColor 描边，取代彩色 emoji）──
  // 只补语义确实需要新图形的 7 个，其余一律复用上方已有图标，避免图标集膨胀。
  gamepad: ['M7 8h10a3 3 0 0 1 2.9 2.2l1.3 5A2 2 0 0 1 17.4 17l-2-2.5H8.6L6.6 17A2 2 0 0 1 2.8 15.2l1.3-5A3 3 0 0 1 7 8Z', 'M7 11v4M5 13h4', 'M16 12h.01M18.5 14h.01'],
  cards: ['M4 6h11v13H4z', 'M8 3h11v13', 'M7 10h5M7 14h5'],
  dice: ['M4 4h16v16H4z', 'M8 8h.01M12 12h.01M16 16h.01M16 8h.01M8 16h.01'],
  mic: ['M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3Z', 'M6 11a6 6 0 0 0 12 0', 'M12 17v4M9 21h6'],
  crystal: ['M12 3a7 7 0 0 0-7 7c0 3 3 6.5 7 10 4-3.5 7-7 7-10a7 7 0 0 0-7-7Z', 'M8.5 10.5a3.5 3.5 0 0 1 3.5-3.5'],
  ban: ['M12 3a9 9 0 1 0 0 .01', 'M6 6l12 12'],
  mute: ['M4 9h4l5-4v14l-5-4H4z', 'M17 9l4 6M21 9l-4 6'],
}

export const ICON_NAMES = Object.keys(ICON_PATHS)

export interface IconProps {
  name: string
  size?: number
  className?: string
  style?: React.CSSProperties
  strokeWidth?: number
}

export function Icon({ name, size = 20, className, style, strokeWidth = 1.6 }: IconProps) {
  const paths = ICON_PATHS[name] || ICON_PATHS.dot
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      {paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  )
}

// 统一渲染入口：逻辑图标名 / emoji 一律转成线性 Icon（与 Services 宫格同款），
// 其它复合文本原样返回，避免把「📺 B站」这类 label 整串吞掉。
export function iconNode(icon: any, size = 15): any {
  const name = iconNameOf(icon, ICON_NAMES)
  if (name) return <Icon name={name} size={size} />
  return icon || null
}

/** 行内图标：与 Services 宫格同源的单色线性图标，替代页面里散落的彩色 emoji。 */
export function Ico({ icon, size = 14, className = '' }: { icon: any; size?: number; className?: string }) {
  return <span className={'ico-accent ' + className}>{iconNode(icon, size)}</span>
}

export default Icon
