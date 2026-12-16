import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { registerRoute } from '@/wx/router'
import { GroupPage } from '@/pages/group/Group.page'
import { SubscribePage } from '@/pages/subscribe/Subscribe.page'
import { AdminPage } from '@/pages/admin/Admin.page'
import { ChannelPage } from '@/pages/channel/Channel.page'
import { MediaPage } from '@/pages/media/Media.page'
import { C2cPage } from '@/pages/c2c/C2c.page'
// 消息页（QQ 式双栏会话）：/c2c 是主入口；原「单聊控制台」保留在 /c2c/console（历史/撤回/分享链接/官方资料）
import { ChatPage } from '@/pages/c2c/Chat.page'
import { ControlPage } from '@/pages/control/Control.page'
import { CommandsPage } from '@/pages/commands/Commands.page'
import { SettingsPage } from '@/pages/settings/Settings.page'
import { ProfilePage } from '@/pages/profile/Profile.page'
import { PluginsPage } from '@/pages/plugins/Plugins.page'
import { TasksPage } from '@/pages/tasks/Tasks.page'
import { WordfilterPage } from '@/pages/wordfilter/Wordfilter.page'
import { MenuPage } from '@/pages/menu/Menu.page'
import { LogsPage } from '@/pages/logs/Logs.page'
import { EnvcheckPage } from '@/pages/envcheck/Envcheck.page'
import { ServicesPage } from '@/pages/services/Services.page'
// P7：AI 助手独立设置页（对齐小程序 pages/ai「大模型设置」）
import { AiPage } from '@/pages/ai/Ai.page'
import { ProfileEditPage, ProfileSecurityPage, ProfileNotificationsPage } from '@/pages/profile/ProfileSub.page'
// P5：订阅中心 9 个子页（push / daily / keyword / 公众号 6 页）
import { SubscribePushPage } from '@/pages/subscribe/SubscribePush.page'
import { SubscribeDailyPage } from '@/pages/subscribe/SubscribeDaily.page'
import { SubscribeKeywordPage } from '@/pages/subscribe/SubscribeKeyword.page'
import { SubscribeWechatPage } from '@/pages/subscribe/SubscribeWechat.page'
import { SubscribeWechatSearchPage, SubscribeWechatAddPage } from '@/pages/subscribe/SubscribeWechatAdd.page'
import { SubscribeWechatFindPage } from '@/pages/subscribe/SubscribeWechatFind.page'
import {
  SubscribeWechatDetailPage, SubscribeWechatHistoryPage, SubscribeWechatTimePage
} from '@/pages/subscribe/SubscribeWechatDetail.page'
// P6：admin 六个子模块（群日历 / 标签 / 公告 / 链接解析 / 签到任务 / 素材库）
import { AdminCalendarPage } from '@/pages/admin/AdminCalendar.page'
import { AdminTagsPage } from '@/pages/admin/AdminTags.page'
import { AdminAnnouncementPage } from '@/pages/admin/AdminAnnouncement.page'
import { AdminLinkparserPage } from '@/pages/admin/AdminLinkparser.page'
import { AdminCheckinPage } from '@/pages/admin/AdminCheckin.page'
import { AdminMaterialPage } from '@/pages/admin/AdminMaterial.page'
// 平台级数据管理：全工作平台用户 / 机器人（管理员权限服务端判定）
import { AdminUsersPage } from '@/pages/admin/AdminUsers.page'
import { AdminBotsPage } from '@/pages/admin/AdminBots.page'
// P8：群工具中心（4 分类 23 项磁贴）+ 通用工具配置/试运行页
import { GroupToolsPage } from '@/pages/group/GroupTools.page'
import { GroupToolDetailPage } from '@/pages/group/GroupToolDetail.page'
// P9：统一内容维护（我的花园 / 花园游戏 / 同城助手，含「爱花卉」「同城内容」）
import { ContentPage } from '@/pages/content/Content.page'
// 桌面增强：气泡悬浮球 / 信息浮窗（?win=orb 独立窗口，不加载整站路由）
import { OrbPage } from '@/pages/orb/Orb.page'
// 桌面机器人小宠（?win=pet 常驻无边框窗口，不加载整站路由）
import { PetPage } from '@/pages/pet/Pet.page'
// 花友游戏：软件内主页面 + 桌面常驻小窗（?win=garden，不加载整站路由）
import { GardenPage } from '@/pages/garden/Garden.page'
import { GardenMiniPage } from '@/pages/garden/GardenMini.page'

// 注册路由（P1：group/subscribe/admin；P2：channel/media/c2c；P3：control/commands/settings/profile/plugins；
// P4：tasks/wordfilter/menu/logs/envcheck/services + 个人中心三个子页）
registerRoute('/group', GroupPage)
registerRoute('/subscribe', SubscribePage)
registerRoute('/admin', AdminPage)
registerRoute('/channel', ChannelPage)
registerRoute('/media', MediaPage)
registerRoute('/c2c', ChatPage)
registerRoute('/c2c/console', C2cPage)
registerRoute('/control', ControlPage)
registerRoute('/commands', CommandsPage)
registerRoute('/settings', SettingsPage)
registerRoute('/profile', ProfilePage)
registerRoute('/plugins', PluginsPage)
registerRoute('/tasks', TasksPage)
registerRoute('/wordfilter', WordfilterPage)
registerRoute('/menu', MenuPage)
registerRoute('/logs', LogsPage)
registerRoute('/envcheck', EnvcheckPage)
registerRoute('/services', ServicesPage)
registerRoute('/ai', AiPage)
registerRoute('/profile/edit', ProfileEditPage)
registerRoute('/profile/security', ProfileSecurityPage)
registerRoute('/profile/notifications', ProfileNotificationsPage)
// P5：订阅中心子页
registerRoute('/subscribe/push', SubscribePushPage)
registerRoute('/subscribe/daily', SubscribeDailyPage)
registerRoute('/subscribe/keyword', SubscribeKeywordPage)
// 公众号首页 = 搜狗微信内嵌「搜到 → 解析 → 发送」（用户实际能用的链路）。
// 原「已订阅列表 + 文章源设置」不删，搬到 /subs 二级页，从首页右上可进入。
registerRoute('/subscribe/wechat', SubscribeWechatFindPage)
registerRoute('/subscribe/wechat/subs', SubscribeWechatPage)
registerRoute('/subscribe/wechat/search', SubscribeWechatSearchPage)
registerRoute('/subscribe/wechat/find', SubscribeWechatFindPage) // 旧链接 / 子页跳转发过来的兼容别名（同一页面）
registerRoute('/subscribe/wechat/add', SubscribeWechatAddPage)
registerRoute('/subscribe/wechat/detail', SubscribeWechatDetailPage)
registerRoute('/subscribe/wechat/history', SubscribeWechatHistoryPage)
registerRoute('/subscribe/wechat/time', SubscribeWechatTimePage)
// P6：admin 六个子模块（顺序与 pages/admin/shared.tsx 的 ADMIN_SUBS 一致）
registerRoute('/admin/calendar', AdminCalendarPage)
registerRoute('/admin/tags', AdminTagsPage)
registerRoute('/admin/announcement', AdminAnnouncementPage)
registerRoute('/admin/linkparser', AdminLinkparserPage)
registerRoute('/admin/checkin', AdminCheckinPage)
registerRoute('/admin/material', AdminMaterialPage)
registerRoute('/admin/users', AdminUsersPage)
registerRoute('/admin/bots', AdminBotsPage)
// P8：群工具中心与工具详情（详情页 id 走 query 或 wx.setStorageSync 兜底）
registerRoute('/group/tools', GroupToolsPage)
registerRoute('/group/tool', GroupToolDetailPage)
// P9：内容不再只存在于源码常量里，/content 可直接编辑保存并即时作用于 QQ 回复
registerRoute('/content', ContentPage)
// 花友游戏：接后端 gardenGame/*（与 QQ 花园同一套 localRuntime 真源）
registerRoute('/garden', GardenPage)

// 悬浮球是独立无边框窗口，走轻量渲染树；绝不能加载整站路由与侧栏。
// 判定以 URL query 为准（主进程 loadFile 时注入 win=orb），浏览器预览不带该参数。
const isOrbWindow = (() => {
  try { return new URLSearchParams((location && location.search) || '').get('win') === 'orb' }
  catch (e) { return false }
})()

// 机器人小宠：与小悬浮球并列的独立常驻窗口，同样不加载整站路由与侧栏。
const isPetWindow = (() => {
  try { return new URLSearchParams((location && location.search) || '').get('win') === 'pet' }
  catch (e) { return false }
})()

// 花友游戏桌面小窗：独立常驻无边框窗口，不加载整站路由与侧栏。
const isGardenWindow = (() => {
  try { return new URLSearchParams((location && location.search) || '').get('win') === 'garden' }
  catch (e) { return false }
})()

if (isGardenWindow) {
  ReactDOM.createRoot(document.getElementById('root')!).render(<GardenMiniPage />)
} else if (isPetWindow) {
  ReactDOM.createRoot(document.getElementById('root')!).render(<PetPage />)
} else if (isOrbWindow) {
  ReactDOM.createRoot(document.getElementById('root')!).render(<OrbPage />)
} else {
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
}
