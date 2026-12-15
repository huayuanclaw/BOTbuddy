/**
 * 小程序「发布前体检」——上线前跑一遍，确认包结构正常、体积不超限、守卫全绿。
 *
 * 用法：node scripts/prepublish-check.js
 *       node scripts/prepublish-check.js --json     （机器可读输出，便于 CI 接入）
 *
 * 为什么单独做一个脚本
 *   · 微信上传只给「主包 > 2MB / 总包 > 20MB」这类**兜底报错**，且往往在上传
 *     那一刻才暴露；本地先算一遍能提前拦下。
 *   · 本项目守卫脚本已有 10+ 个，逐个手敲容易漏；这里做统一入口。
 *
 * ⚠️ 体积为**近似值**：
 *    ① 按「分包 root 目录占用」归类，未解 require 图；被主包页面与分包页面共同
 *       引用的模块，微信会各自打包一份（重复计入），本脚本按「文件物理位置」计数；
 *    ② 统计的是**磁盘字节**，未计开发工具对 js/wxml/wxss 的压缩（图片不压缩）。
 *       因此该值偏保守（偏高），仅作健康参考，不是微信上传时的真实体积。
 *    最终以「微信开发者工具 → 详情 → 基本信息 → 代码包大小」为准。
 *    被 project.config.json#packOptions.ignore 排除的文件不计入（它们不上传）。
 *
 * ⚠️ 本脚本**不 spawn 子进程**做检查（某些受限环境 spawn 会 EBUSY）。
 *    守卫脚本的执行是「可选增强」：能 spawn 就顺带跑，不能就打印命令让你手跑。
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const JSON_OUT = process.argv.indexOf('--json') >= 0

const MAIN_LIMIT = 2 * 1024 * 1024        // 主包上限 2MB
const TOTAL_LIMIT = 20 * 1024 * 1024      // 总包上限 20MB
const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git', 'backup', '.workbuddy'])
const GUIDES = [
  'verify-slices-split.js',
  'verify-bot-gate.js',
  'verify-page-split.js',
  'verify-orphan-pages.js',
  'verify-mock-split.js',
  'verify-main-package-js.js',
  'verify-admin-pure.js',
  'verify-task-build-budget.js',
  // 每日早报「花卉三模块」（2026-10-06）：花语花识 / 每日一花（**每天一种、不能重复**）/ 养护知识。
  // 「不重复」不能靠哈希随机（N 天里必然碰撞）⇒ 锁死「按天全池轮转 + 确定性洗牌」，并逐行比对
  // 云端 sections 与前端 _moduleLines 两处渲染；同批修掉真机上显示成空方框的 🪴 图标。
  'verify-daily-flower.js',
  // 水滴字段口径统一（2026-10-17）：`droplets`(旧) 与 `droplet`(当前余额) 长期漂移，
  // rank 曾「复数优先」⇒ 榜上显示虚高值（1415 vs 真实 611）；消费判断也读虚高值 ⇒ 允许超支、出现负余额。
  // 锁死「读取一律 droplet 优先 + 发放路径同时写 droplet」，与 qq-bot-webhook 口径一致。
  'verify-garden-droplet-canonical.js',
  // QQ 机器人回复层同源（2026-10-18）：花卉百科/花语/幸运花不得各自独立硬编码，
  // 统一走与 huahua 首页 index.js 同源的 flowers 集合（经 garden_bridge 的 flower/info、flower/list），
  // 双份 huahua_index_data.js 字节一致 + sourceHash 防漂移。
  'verify-qqbot-huaahua-sync.js',
  'verify-qqbot-garden-content-load.js',
  'verify-qqbot-garden-plant.js',
  'verify-qqbot-miniapp-jump.js',
  // 「历史上的今天」主源必须是结构化聚合接口（2026-10-19）：原实现只走 aiReply，
  // ai_config 没配就回「暂未配置 AI 接口」——功能等于是死的；模型凭记忆编年史也不可信。
  'verify-qqbot-history-today.js',
  // 品牌名统一为 BOTbuddy（2026-10-19）：机器人叫 BOTbuddy，但主菜单标题被
  // md_templates 的 slot=菜单 覆盖成旧名「花园小助手」——改代码改不到用户眼前。
  // 本守卫锁代码侧（可执行字符串 + vm 真跑兜底标题），数据库三张表靠回读确认。
  'verify-qqbot-brand-name.js',
  // `/花卉` 改成按钮分页（2026-10-19）：原来把 73 个花名一次性堆在正文里，QQ 翻不动；
  // 现改为每页 9 朵（3×3）+ 1 行导航，点按钮直接看单花百科。
  // 锁：无参/纯数字分流顺序、每页 9 朵、导航行 ≤3 个按钮（平台每行上限）、
  //     vm 真跑 73 种花翻 9 页不漏不重 + 页码越界夹紧。
  'verify-qqbot-flower-list.js',
  // 花卉内容采集质量（2026-10-19）：flowers 73 条里 41 条简介为空、52 条无浇水、51 条无花语，
  // 单花卡片点进去近乎空白 ⇒ 走「公众号原文 → collect-flower-content.js 解析 → 只填空字段落库」补齐。
  // 锁四类抓串回归：花语残句/引文、简介抓成养护段/科普段/FAQ段/标签行、养护串到「特点：」行、
  // 产物含 U+FFFD 或同条内六项重复。含真跑 parseFlower/cleanFlowerLanguage。
  'verify-flower-content.js',
  // 个人主体合规：敏感能力入口只许出现在后台管理（2026-10-20）
  // 主人诉求：AI 配置等能力不符合个人小程序要求 ⇒ 不删页面，只把入口搬进后台管理
  // （审核人员是普通账号，admin/check 返回 isAdmin=false 就被挡在门外）。
  // 锁 8 组：① /pages/ai/ai 跳转全仓唯一持有者=admin.js ② 快捷操作按钮数 % 列数 === 0（禁半行孤钮）
  // ③ 新入口函数「定义+绑定+目的地+fail 回调」齐备 ④ 后台门控仍是 === true + navigateBack
  // ⑤ 每日运势(AI)插片零残留但页面保留 ⑥ 花园 AI 悬浮球 enabled:false ⑦ 分销横幅带 isAdmin 门控
  // ⑧ Tab 深链 ?tab=users 真落地（onLoad 读参 → 白名单 → 权限通过后才消费，含 vm 真跑 7 个用例）。
  // 配套变异测试：bash scripts/mutate-admin-only-entries.sh（11/11 全拦截）。
  'verify-admin-only-entries.js',
  // 导航可达性（2026-10-20 走查 G1/G2/G3/G7）：
  // G2 navTo 由 redirectTo 清栈改为 navigateTo 压栈（栈内目标回退 / 溢出兜底 redirectTo），
  // 修复「返回键退出小程序、用户迷路」；G1 把个人中心/设置/后台/命令库提进顶部导航；
  // G3 未绑机器人引导由整屏大卡改为顶部内联横幅（不挡内容）；G7 huahua 养花应用加导航项 + 控制页卡片双入口
  // （2026-10-22 卡片自仪表盘迁至控制页「主控按钮」上方，见下方 verify-services-entry 同批迁移说明）。
  // 静态 + sliceNavPages 行为真跑 + 控制页卡片/方法断言 + 仪表盘反向清空锁。
  'verify-nav-access.js',
  'verify-navto-stack.js',
  // services 开放入口（2026-10-20 走查遗留项）：pages/services 功能完整但导航项带
  // hidden:true（注释「页面未开发」已过时）⇒ 注册了却只能从插片中心四级深进入。
  // 摘 hidden 恢复插片清单设计的导航位 + 入口卡片双入口（2026-10-22 卡片随「花园助手」
  // 一起自仪表盘迁至控制页「主控按钮」上方）。
  // 静态（无 hidden + app.js 链条）+ sliceNavPages 行为真跑（默认看得见/显式关闭才隐藏）
  // + goServices vm 真跑（URL/ fail 兜底）+ wxss 类定义 + 仪表盘反向清空锁 + 页面 API 完好；
  // 变异 13/13 拦截（含「卡片被塞回仪表盘」反向变异）。
  'verify-services-entry.js',
  // 「功能中心」8 项管理页直达卡片（2026-10-22 自仪表盘整块迁至控制页）：
  // 主人诉求：仪表盘只留状态概览，操作类入口统一收到「控制」页（主导航常驻），
  // 一处管理、一处维护。锁 5 组：8 卡片绑定 + data-path 按分包根真解析已注册页 +
  // 按钮数 % 列数 === 0（禁半行孤钮）+ hover-class 按压反馈 + goFeature vm 真跑 4 场景 +
  // 图标类双向锁；**E 组反向锁**钉死「仪表盘必须已搬空」（wxml 无卡片 / js 无方法 /
  // wxss 无死样式，防只搬一半 ⇒ 双入口 + 样式漂移）。配套变异 bash scripts/mutate-control-features.sh（12/12）。
  'verify-control-features.js',
  'verify-daily-entry-unify.js',
  'verify-commands-panel.js',
  'verify-menu-panel-spec.js',
  'verify-group-subtab.js',
  // 主题设置页 API 宿主（2026-10-22 线上 TypeError「app.switchTheme is not a function」）：
  // 该页从旧项目移植时把主题能力当成挂 app 上，写了 4 处 app.switchTheme / app.resetToSeasonalTheme /
  // app.registerCustomTheme —— 主包一个都没实现 ⇒ 切主题必崩；registerCustomTheme 被 if 守卫吃掉 ⇒
  // 自定义主题只进 storage 不进 ThemeColors，切过去报「主题不存在」。改调子包 ThemeManager
  // （返回结构本就一致），并给主包补上真属于它的 setThemeMode(mode) + globalData.themeModeClass 维护。
  // 守卫钉：幻觉 API 反向锁（剔注释 + 探测器正对照）+ ThemeManager 调用点/契约 + setThemeMode
  // vm 真跑四用例 + 三份 themeManager 同源 md5 + registerCustomTheme require 真跑两用例；变异 11/11。
  'verify-theme-settings-api.js',
  // P2 推送效果统计（2026-10-20 走查 P2 首项）：早报日志旧代码只在发送成功后落库，
  // 失败只进内存 results 数组 ⇒ 前端统计不到失败侧。本次云函数三条写库路径（手动发送 /
  // 定时扫描 / 页面自动检查）补齐失败落库（status:'fail' + error）+ 成功侧 status:'ok'；
  // daily 页 loadLogs 拉足 100 条并经 _mapLogRow 保留 status/error/periodKey，
  // 纯函数 _derivePushStats 聚合（成败/自动手动/失败原因/时段分布），与明细同源同口径。
  // 守卫钉：定义锚定提取（防路由表 handleXxx(event) 抢匹配）+ vm 真跑聚合 + @import
  // 链解析的双向锁（单引号导入也要认）；变异 12/12 拦截。
  'verify-push-stats.js',
  // P2 操作审计日志（2026-10-20 走查 P2 第二项）：管理操作原先无审计痕迹。本次云函数
  // 新增 admin_audit_logs + _audit 旁路助手（写入失败只 warn 绝不阻断主流程），11 个
  // 关键 handler 埋点（bot.*/command.*/menu.*/panel.*/daily.send），audit/list 仅平台
  // 管理员可读；后台新增「审计日志」Tab（类别筛选 + 展示层纯函数入库 admin-pure.js，
  // 同步 verify-admin-pure 17 项）。守卫钉：精确 action 埋点 + vm 真跑 _audit 四场景
  // （带 ctx 不重复查库/无 ctx 尽力解析/写库失败不抛/身份解析失败仍落库）+ 深链白名单；
  // 变异 12/12 拦截。
  'verify-audit-log.js',
  // P2 死常量清理（2026-10-20）：已下线能力留下 5 个「只定义零引用」的 COL_ 常量
  // （api 侧退群提示重复副本 / AI 朋友圈 / 老照片动起来 / community_points_ad_log /
  // webhook 侧 garden_state），本次移除。守卫防回潮（剔行注释后扫定义，注释里提常量名
  // 不算定义——假红教训）+ 通用扫描两文件新增死常量（扫描器带合成源码正对照自证）；
  // 变异 6/6 拦截。
  'verify-no-dead-cols.js',
  // P2 互动模块增强 · 统一「互动娱乐」入口（2026-10-20 走查 P2 末项）：插片中心有
  // 两个数据源（slices-manifest 权威清单 + group-menu-interact/tools 群页同源补全），
  // 「每日运势」因封建迷信红线从清单摘除后，第二数据源又把运势卡片补回公开页——
  // 清单删了 ≠ 入口没了，双数据源分别设防（BANNED_SOURCE_ENTRIES 两处过滤）。
  // 本次聚合双源 7 项为统一入口块（剔运势、带群内指令与启用态汇总），分类区按 entry
  // 去重不重复列出；goSlice 三条路径补 fail 兜底（页面没了/脏 id/未启用各有反馈）。
  // 守卫钉：定义/方法锚定提取（防注释与调用点抢匹配）+ vm 真跑 _buildInteractUnified
  // （7 卡、truthDare 映射清单 id、禁入项零暴露、变异正对照）+ goSlice 四场景 +
  // wxml/wxss 双向锁（@import 链 + 动态类 token 剔除）+ 布局纪律（纵向 flex 流非
  // 固定列网格，7 项奇数无半行孤钮）；变异 15/15 拦截。
  'verify-interact-unified.js',
  // 仪表盘「今日消息/今日命令」口径（2026-10-20 线上故障：「显示数量，但点击没有实际的数量」）：
  // 卡片数字读 dashboard_stats 快照，而 todayMessages/todayCommands 只在 webhook 收到事件时
  // （markOnline）跨日重置 ⇒ 今天零事件的机器人永久停在最后一次有事件那天。线上实证
  // botAppId=1905499045 的文档 ts 停在 2026-09-06、todayMessages=8/todayCommands=3（正是
  // 截图的 8/3），而明细弹窗按「今日 0 点起」查 bot_logs 得 0 条 ⇒ 数字与明细打架。
  // 守卫钉：写侧计数器带 statsDate + 跨日两计数器一起归零（不依赖心跳自愈）+ markOnline
  // 以 statsDate 为权威；读侧 overview 改与明细同源的日志实时统计（主值）+ 带日期校验的
  // 快照兜底（宁可 0 不显示别的日期）+ 日报同口径；前端降级/截断如实标注。
  // vm 真跑 _todayCountsOf 8 场景 + _incDash 跨日/同日/新建 3 场景 + wxml/wxss 双向锁；
  // 变异 15/15 拦截。
  'verify-dashboard-today-count.js',
  // app.json 注册表↔文件系统一致性（2026-10-20）：按「分包 root + 页面」解析级校验
  // 全部注册页真实存在 + preloadRule 分包名有效 + 5 个已删死目录不得回潮；
  // 自证项锁「活 interact/fortune 与活 waterReminder 仍在册」——防把活页当死页误杀
  // （教训：清理死目录时前缀 pattern 匹配不上 app.json 无前缀注册格式，差点误删活页注册）。
  // 变异 7/7 拦截（断头注册/路径改错/分包名失效/死目录回潮/摘活页自证挂）。
  'verify-appjson-pages-exist.js',
  // 超限 B站视频「云存储中转」（2026-10-06）：手机 QQ 拒载 bilibili.com 网页 ⇒
  // 超 30MB 内嵌软限时必须转存到本站存储，否则用户只能手动复制链接到浏览器。
  'verify-webvideo-relay.js',
  'verify-subscribe-channel-target.js',
  // 关键词订阅的推送目标（群 / 频道 / 私聊）三端口径一致（2026-10-08）：
  // 云端四处统一走 _kwNormPushTo；群成员自助订阅回退全局配置（pushTo + 来源）—— 真跑验回退；
  // 「选了推到频道却没选具体频道」必须拒收，否则落库成永不推送的静默死订阅。
  'verify-keyword-subscribe-target.js',
  'verify-subscribe-wechatmp.js',
  'verify-subscribe-digest-tpl.js',
  'verify-subscribe-wechat-pages.js',
  'verify-channel-deliver.js',
  'verify-tasks-rich-edit.js',
  'verify-subscribe-cands-lazy.js',
  'verify-subscribe-binding.js',
  // 定时内容推送独立子页（2026-10-08 从 subscribe/index 抽离）：JS↔WXML 契约同样钉死，
  // 防止 push 页 data 字段改名/漏拷导致静默空白、bind 方法改名导致死按钮。
  'verify-push-binding.js',
  // 未定义标识符体检（2026-10-05 事故后新增）：node --check 只查语法、既有守卫全是正则，
  // 「漏 this.data. 前缀」这类**运行期 ReferenceError** 三重失守 ⇒ 必须有一条真跑的守卫。
  'verify-no-free-vars.js',
  'verify-group-name-resolve.js',
  'verify-sub-push-idempotent.js',
  'verify-news-hotsearch-card.js',
  'verify-news-source.js',
  'verify-link-as-button.js',
  'verify-direct-media.js',
  'verify-report-label.js',
  'require-path-check.js',
  'wxml-check.js',
  'wxss-check.js',
  'verify-admin-tiles.js',
  // 后台管理鉴权统一（2026-10-16）：「设置页 → 进入后台管理」进不去的事故（admin/check 漏
  // SUPER_ADMIN_IDS 白名单）+ 同族两个越权（stats/group_list/system_status/recent_events 零校验、
  // admin/promote 零鉴权）⇒ 钉死「管理员判定只有 _isPlatformAdmin 一条路」。
  'verify-admin-auth.js',
  // 2026-10-20：超级管理员白名单「只认 userId，不认 openid」—— 修复同微信下切任意
  // BOTbuddy 账号都被误判平台管理员的越权（qqbot/捍卫周末 isAdmin=false 却能进后台）。
  'verify-admin-super-whitelist.js',
  // 2026-10-20：后台仪表盘「跨机器人串数据」—— 主人截图里「最近事件」同屏出现两个不同群，
  // 「私聊会话 1313」却是 c2c_history 全表合计，「消息数/在线时长」取的是最近活跃的另一台机器人快照。
  // 锁：admin/stats 的三处查询 + admin/recent_events 的主源与兜底都必须带 botAppId 过滤，
  //     外加「数据范围（仅统计 XXX）」在前端可见 + webhook 侧三类文档确实写了归属字段。
  'verify-admin-bot-isolation.js',
  // WXML 致命写法守卫（2026-10-16，同属「进入后台管理进不去」事故）：
  // ① 标签属性区内写 <!-- 注释 --> ⇒ 整页编译失败；② <strong>/<b>/<br> 等 HTML 伪标签
  // 被当成「未声明的自定义组件」；③ wx.* 跳转后接 .then/.catch（守卫已注入 success/fail）。
  'verify-wxml-valid.js',
  // 签到页三货币同屏（2026-10-19）：后端 pointsManager.getUserPoints 本来就一次返回
  // currentPoints / droplets / gold，是前端只取了 currentPoints ——金币 195 一直没显示。
  // 锁：花园签到页 + 管理端签到页的 data / 取值 / wxml 渲染 / wxss 类定义，
  //     以及后端 droplet ?? droplets 字段兜底（已有 droplet=12 / droplets=95 的漂移记录）。
  'verify-checkin-wallet.js',
  // 集合命名一致性 + 完整性守卫（2026-10-16，花园小助手完整版合并）：
  // B 段校验 flower 源码所有 collection('X') 引用都已在 initGardenAll 的 ALL_COLLECTIONS 中建好；
  // C 段检测驼峰/蛇形双写（careNotes/care_notes 等）作技术债务报告（不阻断）。
  'verify-collection-naming.js',
  'verify-daily-module-picker.js',
  'verify-input-box.js',
  'verify-profile-security.js',
  'verify-menu-tiles.js',
  'audit-scroll-padding.js',
  // B站频道落地页两端兼容（2026-10-08）：自建已备案域名落地页 + 按 UA 分流，
  // PC 直开网页、手机先唤起 App 再降级网页，解决「单链接只通一端」问题。
  'verify-bili-landing.js',
  // 看板 HUD「Webhook 状态」芯片（2026-10-08）：修掉「Number(ISO 串) === NaN ⇒ 恒定显示
  // 待接入」与「取 _updateTime（每次打开看板被回写刷成 now）⇒ 恒定显示在线」两个叠加的假状态。
  'verify-dashboard-hud-status.js',
  // 花园小助手完整版（subpackages/huahua）路径一致性（2026-10-16）：
  // 整包从 flower-miniprogram 镜像而来，所有 /pages|/components|/images|/styles|/subpackages/content|user
  // 等绝对引用必须已加 /subpackages/huahua 前缀；wx.switchTab 已全部转 wx.reLaunch（子包无 tabBar）；
  // 并确认 app.json 注册的 127 页在磁盘齐全、app.wxss 的 @import 指向有效文件。
  'verify-huahua-paths.js',
  // 播种数据契约 + doc().get() 抛错陷阱（2026-10-16 实机事故）：
  // huahuaSeed/gardenSeed 曾把 `doc(id).get()` 抛出的 "document with _id xxx does not exist"
  // 当成写入失败（该 errMsg 里没有 COLLECTION_NOT_EXIST / 'collection'）⇒ 首次播种返回
  // 「新增 0，失败 18」，集合全空且 success:false 被忽略，页面静默无数据。
  // 本守卫钉死两个播种函数的缺失识别逻辑，并逐条对齐 handler 的 where 条件与 wxml 消费字段。
  'verify-huahua-seed.js',
  // 花园子包「账号隔离 / 账号信息同源」（2026-10-20 主人报障）：
  // ① 身份解析不一致——huahua 首页 loadUserPlants 裸读 storage.openid（+globalData 兜底），
  //    myGarden/addPlant 却走 ensureRealOpenid ⇒ storage 残留 temp_ 假 openid 时，首页按“假身份”
  //    查库，渲染出漂移身份的孤儿数据（云端现存 5 条 openid=temp_1775xxx，_openid 是真身）。
  // ② 账号两套体系——主包 session_token+user_info（下划线）vs huahua openid+userInfo（驼峰）
  //    互不感知 ⇒ 花园 profile 与主包 profile 两个昵称、退出不联动。
  // 本守卫锁：botAccount 唯一真源（vm 真跑 6 情形）+ 首页身份走 ensureRealOpenid +
  //          profile 账号卡读主账号/退出联动/不再污染 globalData.userInfo + wxml↔wxss 双向锁。
  'verify-huahua-account.js',
  // 百度识花已从「前端直连」迁移为「云函数 baiduIdentify 中转」：identify.js 不得直连
  // aip.baidubce.com（wx.request），须经 wx.cloud.callFunction({name:'baiduIdentify'})；并锁定
  // 云函数 baike_num/error_code/token 缓存/config 兜底。防回退直连 + 防注释致断言恒绿。
  'verify-identify-baidu.js',
  // 「this.xxx() 被调用但页面无此方法」（2026-10-18 实机事故）：
  // profile.js quickLogin() 调 this.loadNotifications()（复数拼写，正确定义是三处在用的
  // 单数 loadNotification）⇒ 登录成功后 Promise.all 整体 reject，被 catch 吞成「登录失败」——
  // openid 已拿到、toast「登录成功」已显示，用户却看到失败的**假失败**。node --check 不管
  // （语法合法）、编译期不报，只在真机炸。守卫用 vm 真实执行页面（含 ThemeMixin 注入 +
  // 依赖递归同 vm + ESM 依赖 stub）+ 全量 this.xxx( 调用扫描，白名单/typeof 守卫豁免。
  'verify-page-method-calls.js',
  // gardenApi 管理员判定收敛（2026-10-18 实机事故）：huahua profile「系统管理」入口不显示、
  // 推客管理接口 403——根因是 _src 内 4 处管理员判定各写各的、全部漏 SUPER_ADMIN_IDS
  // 白名单（qq-bot-api 2026-10-16 已收敛为 _isPlatformAdmin，huahua 侧复演同一个坑）。
  // 锁死：① _adminGuard.js 存在且白名单两值与 qq-bot-api 同源 ② 四个判定点全部
  // require('../_adminGuard') ③ 不得回退「裸查 admins/users.isAdmin」旧形态
  // ④ checkAdmin handler 不得保留 flower 老「方式1/2/3」结构（防 _build.py 覆盖回潮）。
  'verify-garden-admin-guard.js',
  // 假 openid 写库防护（2026-10-18 实机事故）：myGarden 等 9 页原用 quickFixLogin.
  // bypassLoginCheck 兜底身份——storage 无 openid 时生成 temp_ 假 openid 写生产集合
  // ⇒ 真登录后按真 openid 查不到 ⇒「添加了但是没有保存」（身份漂移）。锁死：
  // ① ensureRealOpenid.js 存在（storage 真 openid → login 云函数 → null 三档）
  // ② huahua 61 页不得 require/call quickFixLogin ③ 假前缀黑名单在册 ④ 双变异注入自证。
  'verify-no-fake-openid.js',
  // 积分系统口径一致性（2026-10-18 整合）：users.points=积分权威 / users.droplet=水滴权威
  // （后者由 verify-garden-droplet-canonical 锁）；金币 gold 已移除但前端原有 3 处死读取
  // （tasks 展示 / index 读取 / pointsManager 兼容返回）。另修复 daily_tasks 空集合
  // （tasks 页无任务，已播种 5 条并存档 scripts/data/daily-tasks-seed.json）、
  // user_points 镜像漂移（currentPoints -3→42 对齐权威值）、profile 会员徽章 UI 缺失。
  // 守卫锁：tasks/index 无 gold 死读取、水滴单数、pointsManager 链路、会员徽章在册、
  // 播种存档无 gold；自证对变异体调用判定函数本体（规则恒绿时自证先红）。
  'verify-points-consistency.js',
  // 频道页「论坛帖子 + 频道私信 DMS」（2026-10-22，主人明确决定恢复帖子能力）：
  // 参考官方 5 篇文档（channel/message/dms + content/forum 的 get_threads_list / get_thread /
  // put_thread / delete_thread）。后端补 DMS 三件套（建会话 /users/@me/dms、发私信
  // /dms/{gid}/messages、撤回同路径 DELETE?hidetip=）+ channel/dms_op handler（归属校验 +
  // _chanApiForApp 不 fallback 系统机器人 + 私域 403 人话文案）；前端恢复帖子 Tab 并新增私信
  // Tab（7→9 项，正好 3×3 不落孤钮），帖子五 op 全走 channel/post_op，回帖只走已授权的
  // op=reply（op=comment 必报 11253）。
  // ⚠️ 合规留痕：帖子能力 2026-10-12 曾因微信 2.1「社交-笔记」整体下线，
  //    verify-no-banned-tools 的 I15~I20 已同步改为「受控存在」新契约（不再是「零残留」）。
  // 2026-10-22 追加 E 组（68 条）：真机报障「不能填写回复内容」的根因锁 —— 回帖 input/textarea
  //    原本写在 <scroll-view class="td-body"> 内，textarea 是原生组件会被滚动区裁切 + 点击被
  //    滚动容器吃掉 + 无显式高度时渲染 0 高 ⇒ 点不动、打不了字。修法＝回帖区整块移出滚动区
  //    （独立 .td-reply）+ 每控件给显式 rpx 高宽。E1/E2 用嵌套计数截出 scroll-view 内容区做
  //    否定断言，E0 自证「确实截到了 >100 字符」。配套变异 bash scripts/mutate-channel-forum-dms.sh
  //    （17/17 全拦截，含「把 textarea 塞回 scroll-view」「textarea 去高度」「正文区抢回 58vh」）。
  'verify-channel-forum-dms.js',
  // 2026-10-22 新增（16 条）：根治 `Component is not found in path "wx://not-found"`。
  //   该报错**不告诉你是哪个标签**且时有时无，肉眼几乎无法定位 ⇒ 一次扫全 7 类静态成因：
  //   A usingComponents 路径存在 / B WXML 标签必须「内置∪已注册」（白名单绝不放 span 这类
  //   小程序不存在的 HTML 标签）/ C key 命名 / D component:true / E 主包不得引用分包组件
  //   （分包未下载 ⇒ 运行期正好退化成占位组件，所以表现为间歇性）/ F import·include·wxs src
  //   存在 / G 页面 Page()·组件 Component() 定义（js 被清空也会 not-found）。
  //   配套变异 bash scripts/mutate-wxml-components.sh（3/3 全拦截）。
  'verify-wxml-components.js',
  // 2026-10-22 新增（24 条）：后台「最近事件」必须显示真群名，不许退化成「群 B39894…2F29」。
  //   根因＝group_events 历史文档只有 groupId、从来没有 groupName（MCP 实测确认），
  //   而 known_groups 里同一个 groupId 其实存着真名。修法三层：后端 known_groups 批量回填
  //   → 仍缺的 ≤3 群实时问 QQ → 前端用「已加入群」列表做第二层映射并在其晚到后重算。
  //   配套变异 bash scripts/mutate-admin-event-groupname.sh（9/9 全拦截）。
  'verify-admin-event-groupname.js',
  // 2026-10-23 新增（6 条）：-501003 exceed request limit 的根源防线。
  //   个人版额度 InvokeNum 20 万次/月 + 资源点 4 万/月、EnableOverrun=false（不许超额）
  //   ⇒ 触顶后全环境请求被拒（连 auth/session_check 都进不去）。实测本周期网关调用
  //   53.4 万次、DB 读 105 万次，大头来自「只在 onUnload 停表、没有 onHide」的轮询页
  //   （dashboard 10s / dashboard-index 30s / logs 10s）。本守卫要求：凡 setInterval 里
  //   会打网络的页面，必须有 onHide 且真的 clearInterval / 调 _stop*。
  //   配套变异 bash scripts/mutate-poll-lifecycle.sh（3/3 全拦截）。
  'verify-poll-lifecycle.js',
  // 2026-10-23 新增（31 条）：定时触发器降频到 5 分钟一格后，「到点判定」必须与频率解耦。
  //   旧写法 `Number(tMin) !== now.getMinutes()` 是**精确分钟匹配**，只在每分钟触发器下成立
  //   ⇒ 降频后 08:03 这类任务永久静默漏发，且 skipped 里只有 _id，现场看不出是被丢了。
  //   现口径：到点即发 / 迟到 ≤ TASK_GRACE_MIN(30) 补发 / 超容差记 missed 明细 / 跨零点补发，
  //   去重键从「当前分钟」改成「计划日期 + 计划时刻」（否则 08:05 那轮会重发 08:00 的内容）。
  //   B 组把 _taskDueOf 抠出来 vm 真跑，断言「5 分钟与 1 分钟触发器的发射次数完全一致」。
  //   配套变异 bash scripts/mutate-scheduler-due-match.sh（11/11 全拦截）。
  'verify-scheduler-due-match.js',
  // 2026-10-23 新增：调度器「每轮固定查询预算」
  //   -501003 真凶是**云函数内部的数据库调用**（accesslog 里 source:",scf"），不是前端轮询。
  //   scheduler 每跑一轮固定 ≈21 次（song_orders 5 / scheduler_state 4.4 / groups 2.2 /
  //   bot_schedules 2 / scheduled_tasks 2 / InvokeFunction 1.4 / user_bots 1 …），与有无任务无关
  //   ⇒ 频率就是乘数。触发器已 5 分钟一轮（288 轮/天），本轮再把每轮压到 ≈15.7：
  //   ① playing 自愈查询降为每 15 分钟（_dueForSlowScan(3)）、僵尸订单全表扫降为每 30 分钟（(6)）；
  //   ② 周期 job 的 lastRunKey 由「每个 job 各读一次」改成「一轮只批量读一次」，
  //      批量读失败必须 return null 退回逐个认领（最坏等于原逻辑），写标记仍是「谁 due 谁单独写」；
  //   ③ 建表 createCollection 从「每次认领都做」改为模块级只做一次。
  //   B 组把闸门抠出来 vm 真跑一整天，断言放行 96/48 次且间隔精确。
  //   配套变异 bash scripts/mutate-scheduler-query-budget.sh（12/12 全拦截）。
  'verify-scheduler-query-budget.js',
  // 📣 云调用失败必须如实报错（2026-10-23 真机事故：`-501003 exceed request limit`
  //   在登录页被显示成「微信登录失败，请检查网络」）：
  //   ① request.js 的 fail 分支必须经 _parseCloudFail 分类，把 errCode / quota 带出去；
  //   ② 负向锁：旧文案「网络请求失败（请检查云环境是否部署）」不许在代码里复活；
  //   ③ login.js 所有 catch 必须透传 e.message（_failMsg），不许硬编码「网络错误」。
  //   B 组把分类函数抠出来 vm 真跑真机 errMsg 样本。
  //   配套变异 bash scripts/mutate-cloud-fail-message.sh（14/14 全拦截）。
  'verify-cloud-fail-message.js',
  // 🔓 「环境限流不许把小程序登录挡死」（2026-10-23 真机：额度超限时用户卡在登录页）：
  //   ① onLoad 必须先做本地判定（7 天 TTL，与服务端 _createSession 同口径），有效直接放行、0 次云调用；
  //   ② 必须问云时，只有服务端**明确**说未登录才清凭证；抛异常（-501003/超时/未部署）一律放行
  //      ——「云不可达」≠「凭证失效」，真失效会被后续 401 统一踢回；
  //   ③ 登录按钮失败且为 quota 类错误 ⇒ 可弹窗让用户用本机上次登录态进入（绝不静默顶替身份）；
  //   ④ 负向锁：catch 分支内不许清 token、不许空实现。
  //   B 组把 _sessionFresh 抠出来 vm 真跑边界（7 天整点必须过期）。
  //   配套变异 bash scripts/mutate-login-quota-resilience.sh（10/10 全拦截）。
  'verify-login-quota-resilience.js',
  // 💬 QQ 官方 v2 消息能力升级（2026-11-02，依据三份官方文档）：
  //   ① 单聊 POST /v2/users/{oid}/messages：msg_type 0/2/6/7/8 + is_wakeup + message_reference；
  //   ② 群聊 POST /v2/groups/{oid}/messages：msg_type 0/2/7/8（**没有 6**）；
  //   ③ 文本交互 trans/text-chain：<qqbot-at-user> / <qqbot-at-everyone> / <qqbot-cmd-enter|input>。
  //   锁的四件事：
  //     A 纯函数层 vm 真跑：cmd 的 text/show 必须 urlencode，而 **openid 绝不能编码**
  //       （member_openid 含 + / =，编码后平台匹配不到人 ⇒ 消息照发、没人被 @ 到、零报错可查）；
  //     B qq_api 两份实现都要认 card → msg_type=8（漏一份 = 换机器人就发不出卡片）；
  //     C 广播卡片模式每个群**只发一条**（旧链路「图一条 + 文一条」，而群维度是 1000 条/天、
  //       60 条/分钟 ⇒ 卡片直接把这笔账砍半）；
  //     D 页面必须先本地校验再发（注定失败的请求在白烧额度）、卡片模式必须清空 imageUrl。
  //   配套变异 bash scripts/mutate-qq-msg-chain.sh（18/18 全拦截）。
  'verify-qq-msg-chain.js',
  // 同一批升级的「真实出站 payload」守卫：源码正则看不出字段名写错
  //（`payload.card` → `payload.cards`、`is_wakeup` 值写成 1），只有把 https.request 打桩、
  // 把最终序列化的 JSON 抓下来逐字段比对才可靠。两份实现（模块级 + createClient）各验一遍。
  'verify-qq-msg-payload.js',
]

const problems = []
const warns = []
const infos = []

const MB = (n) => (n / 1024 / 1024).toFixed(3)
const human = (n) => (n >= 1024 * 1024 ? MB(n) + ' MB' : (n / 1024).toFixed(1) + ' KB')

/* ── 1. 目录遍历与体积归属 ── */
// 读取 project.config.json 的 packOptions.ignore：被忽略的文件**不上传**，
// 因此必须从体积统计里剔除，否则体检结果永远虚高。
const projectConfigPath = path.join(ROOT, 'project.config.json')
let ignoreRules = []
try {
  const pc = JSON.parse(fs.readFileSync(projectConfigPath, 'utf8'))
  ignoreRules = (pc.packOptions && pc.packOptions.ignore) || []
} catch (e) { warns.push('project.config.json 读取失败：' + e.message) }

function isIgnored(relPath) {
  return ignoreRules.some((r) => {
    const v = String((r && r.value) || '')
    if (!v) return false
    const t = (r && r.type) || 'file'
    if (t === 'file') return relPath === v
    if (t === 'folder') return relPath === v || relPath.indexOf(v.replace(/\/$/, '') + '/') === 0
    if (t === 'suffix') return relPath.slice(-v.length) === v
    if (t === 'prefix') return relPath.indexOf(v) === 0
    // glob / regexp 等：退化为「包含」匹配，够用
    return relPath.indexOf(v.replace(/\*/g, '')) >= 0
  })
}

function walk(dir, out) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const e of ents) {
    if (SKIP_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    const relPath = path.relative(MP, p).replace(/\\/g, '/')
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile() && !isIgnored(relPath)) out.push(p)
  }
  return out
}

const appJsonPath = path.join(MP, 'app.json')
if (!fs.existsSync(appJsonPath)) {
  console.error('❌ 找不到 miniprogram/app.json，路径不对？')
  process.exit(1)
}
const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'))

const allFiles = walk(MP, [])
let totalBytes = 0
for (const f of allFiles) totalBytes += fs.statSync(f).size

const subPackages = appJson.subPackages || appJson.subpackages || []
const subSizes = []
let subTotal = 0
for (const sp of subPackages) {
  const rootAbs = path.join(MP, sp.root)
  if (!fs.existsSync(rootAbs)) { problems.push('分包 root 目录不存在：' + sp.root); continue }
  const files = walk(rootAbs, [])
  let bytes = 0
  for (const f of files) bytes += fs.statSync(f).size
  subTotal += bytes
  const pages = (sp.pages || []).length
  subSizes.push({ name: sp.name || sp.root, root: sp.root, bytes, files: files.length, pages })
  if (bytes > MAIN_LIMIT) warns.push('分包 ' + (sp.name || sp.root) + ' 体积 ' + MB(bytes) + ' MB 已超单个分包 2MB 上限')
}
const mainApprox = totalBytes - subTotal

/* ── 2. 页面注册完整性 ── */
function pageFiles(route) {
  const base = path.join(MP, route)
  return ['.js', '.wxml', '.json', '.wxss'].map((ext) => ({ ext, ok: fs.existsSync(base + ext) }))
}
const mainPages = appJson.pages || []
const subPageCount = subPackages.reduce((n, sp) => n + (sp.pages || []).length, 0)
let brokenPages = 0
mainPages.forEach((r) => {
  const miss = pageFiles(r).filter((x) => !x.ok && x.ext !== '.wxss')   // wxss 可缺省
  if (miss.length) { brokenPages++; problems.push('主包页缺文件：' + r + ' 缺 ' + miss.map((m) => m.ext).join('/')) }
})
subPackages.forEach((sp) => {
  ;(sp.pages || []).forEach((p) => {
    const r = sp.root + '/' + p
    const miss = pageFiles(r).filter((x) => !x.ok && x.ext !== '.wxss')
    if (miss.length) { brokenPages++; problems.push('分包页缺文件：' + r + ' 缺 ' + miss.map((m) => m.ext).join('/')) }
  })
})

/* ── 3. app.json 关键字段 ── */
const requiredRootFiles = ['app.js', 'app.json', 'app.wxss', 'sitemap.json']
requiredRootFiles.forEach((f) => {
  if (!fs.existsSync(path.join(MP, f))) problems.push('缺少根文件：' + f)
})
if (appJson.lazyCodeLoading !== 'requiredComponents') {
  warns.push('未开启 lazyCodeLoading: requiredComponents（按需注入，可减小启动开销）')
}
const pr = appJson.preloadRule || {}
const subNames = subPackages.map((s) => s.name)
Object.keys(pr).forEach((k) => {
  if (mainPages.concat(subPackages.flatMap((sp) => (sp.pages || []).map((p) => sp.root + '/' + p))).indexOf(k) < 0) {
    problems.push('preloadRule 触发页未注册：' + k)
  }
  ;((pr[k] || {}).packages || []).forEach((n) => {
    if (subNames.indexOf(n) < 0) problems.push('preloadRule 引用未注册分包：' + n)
  })
})

/* ── 4. 体积阈值 ── */
if (mainApprox > MAIN_LIMIT) problems.push('主包体积近似 ' + MB(mainApprox) + ' MB 超 2MB 上限')
else if (mainApprox > MAIN_LIMIT * 0.85) warns.push('主包体积近似 ' + MB(mainApprox) + ' MB 已用超 85% 上限，建议继续瘦身')
if (totalBytes > TOTAL_LIMIT) problems.push('总包体积近似 ' + MB(totalBytes) + ' MB 超 20MB 上限')

/* ── 5. 守卫脚本（可选增强：能 spawn 就跑） ── */
let guardAvailable = true
const guardResults = []
const guardToRun = GUIDES.filter((g) => fs.existsSync(path.join(ROOT, 'scripts', g)))
try {
  const probe = cp.spawnSync(process.execPath, ['-e', '0'], { encoding: 'utf8' })
  if (probe.error) guardAvailable = false
} catch (e) { guardAvailable = false }

if (guardAvailable) {
  for (const g of guardToRun) {
    const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'scripts', g)], { encoding: 'utf8' })
    guardResults.push({ name: g, code: r.status, ok: r.status === 0 })
    if (r.status !== 0) problems.push('守卫失败：scripts/' + g + '（exit ' + r.status + '）')
  }
}

/* ── 输出 ── */
if (JSON_OUT) {
  console.log(JSON.stringify({
    mainApprox, totalBytes, subTotal, mainPages: mainPages.length, subPageCount,
    subPackages: subSizes, problems, warns, guards: guardAvailable ? guardResults : null,
  }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

console.log('══════════ 小程序发布前体检 ══════════')
console.log('注册页面：主包 ' + mainPages.length + ' 页 + 分包 ' + subPageCount + ' 页 = ' + (mainPages.length + subPageCount) + ' 页')
console.log('分包数量：' + subPackages.length + ' 个')
if (ignoreRules.length) console.log('已忽略·不上传：' + ignoreRules.map((r) => r.value).join('、'))
console.log('')
console.log('── 体积概览（近似）──')
console.log('  ' + '主包'.padEnd(22) + human(mainApprox).padStart(10) + '   / 上限 2 MB      ' + (mainApprox / MAIN_LIMIT * 100).toFixed(1) + '%')
console.log('  ' + 'Σ 分包'.padEnd(20) + human(subTotal).padStart(10))
console.log('  ' + '总计'.padEnd(22) + human(totalBytes).padStart(10) + '   / 上限 20 MB     ' + (totalBytes / TOTAL_LIMIT * 100).toFixed(1) + '%')
console.log('')
console.log('── 分包明细（按体积倒序，Top 12）──')
subSizes.sort((a, b) => b.bytes - a.bytes).slice(0, 12).forEach((s) => {
  console.log('  ' + s.name.padEnd(16) + human(s.bytes).padStart(10) + '   ' + String(s.pages).padStart(2) + ' 页 / ' + s.files + ' 文件')
})

console.log('')
if (guardAvailable) {
  console.log('── 守卫脚本 ──')
  guardResults.forEach((g) => console.log('  ' + (g.ok ? '✅' : '❌') + ' ' + g.name))
} else {
  console.log('── 守卫脚本（本环境无法 spawn 子进程，请手动运行）──')
  guardToRun.forEach((g) => console.log('  · node scripts/' + g))
}

console.log('')
if (problems.length) {
  console.log('🔴 必须处理（' + problems.length + '）：')
  problems.forEach((p) => console.log('  ❌ ' + p))
}
if (warns.length) {
  console.log('🟡 建议关注（' + warns.length + '）：')
  warns.forEach((w) => console.log('  ⚠️ ' + w))
}
if (!problems.length && !warns.length) console.log('✅ 无阻塞项，可上传发布')
console.log('══════════════════════════════════════')
process.exit(problems.length ? 1 : 0)
