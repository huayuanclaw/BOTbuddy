import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import {
  pushCapsuleSources, taskSourceDef,
  PUSH_REPEAT, PUSH_COUNTS, PUSH_WEB_IMG_COUNTS, WEEK_FULL, autoReportLabel
} from '@/data/daily-modules'
import { SubNav, loadTargetOptions, targetFromQuery, targetLabelOf, go, fmtTime } from './shared'
import { ALL_TARGET_KEY, allTargetLabel, isAllTarget, withAllOption } from './subscribeConfig'
import { iconNode } from '@/components/Icon'
import './push.css'

//  定时内容推送（等价小程序 pages/subscribe/push）
// 承载：内容源（早报 / 多媒体 / 新闻 / 文本）· 参数 · 排期 · 目标（群 / 子频道）
//      · 预览（只构建正文，不发）· 已创建推送的管理（立即执行 / 启停 / 编辑 / 删除）。
// 三条硬约束（与小程序同口径）：
//   ① 预览与到点执行共用后端同一个构建器 task/build，绝不造一段「预览专用」假内容；
//   ② 目标只允许「群 / 私聊 / 子频道」中真实存在的；缺 appId 时后端返回空列表，前端不猜；
//   ③ 立即执行必须如实回报是否真的发出（MOCK 模式 = 未真正下发）。
// 版式：专用 .psh-* 网格（push.css），不复用全局 .field/.grid——它们的单行 flex /
//       table 皮肤会把多行内容与模块分组挤成竖条，详见 push.css 文件头。

// 胶囊定义：顺序按「最常用在前」= 早报 → 多媒体 → 新闻 → 自定义文本。
//  多媒体胶囊只是 UI 聚合（内含 webSearch / song / direct 三选一），source.type 仍是具体源，
//    后端不新增任何类型；wechatMp 按小程序口径保持 capsuleHidden（订阅流程已覆盖公众号推文）。
const CAP_LIST: any[] = [
  { key: 'dailyReport', icon: 'news', label: '每日早报', desc: '模块化生成 · 每群独立', defaultTime: '08:00', defaultName: '每日早报' },
  { key: 'media', icon: 'media', label: '多媒体推送', desc: '图片 / 视频 / 音频', defaultTime: '10:00', defaultName: '多媒体推送' },
  { key: 'news', icon: 'globe', label: '新闻速递', desc: '定期推送热点新闻', defaultTime: '08:00', defaultName: '新闻速递' },
  { key: 'text', icon: 'edit', label: '自定义文本', desc: '手写内容 · 支持变量', defaultTime: '', defaultName: '自定义推送' }
]

const PUSH_KEYS = ['dailyReport', 'news', 'webSearch', 'song', 'direct', 'wechatMp', 'text']

// 名称默认值：进页面就填好。
// 🚨 名称留空时点「创建推送」会被校验拦住，而提示条在页面顶部、用户在底部点按钮时看不见 ⇒
//    表现就是「按钮点了没反应」。默认名按内容源 + 时段给，用户可随手改。
function defaultNameOf(f: any) {
  const key = String((f && f.srcKey) || 'dailyReport')
  if (key === 'dailyReport') return autoReportLabel((f && f.hour) || '08')
  const capKey = String((f && f.capsule) || key)
  const cap = CAP_LIST.filter(c => c.key === capKey)[0] || CAP_LIST.filter(c => c.key === key)[0]
  return (cap && (cap.defaultName || cap.label)) || '定时推送'
}

// 在线插件（sa_*）单次真查上限，与后端 daily.MAX_SHOWAPI_MODULES 同口径
const SA_LIMIT = 4

function emptyForm() {
  return {
    capsule: 'dailyReport',
    srcKey: 'dailyReport',
    name: '',
    hour: '08', minute: '00',
    weekdays: [] as number[],
    // 参数
    kw: '', count: 5, mediaKind: 'image', url: '', urlTitle: '', midList: '', songKw: '',
    content: '', customText: '',
    modules: [] as string[], template: 'simple', city: '北京'
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 预览面板 helper（对齐小程序 pages/subscribe/push/index.js 的两层预览）
//   ①  示意：本地按当前配置推算「会发成什么样」，零外部请求，任何源都能看；
//   ②  真实：task/build 现算的结构化真值（封面 / 时长 / 标题 / 列表 / 媒体行）。
// 铁律：示意态必须明确标注「非真实数据」；真实态字段只来自后端 preview，
//       拿不到就留空，绝不本地猜一个像真的标题 / 封面；配置一改立刻撤下过期真实内容。
// ══════════════════════════════════════════════════════════════════════════
function pvHttps(u: any) {
  const s = String(u == null ? '' : u).trim()
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}
function pvMdPlain(s: any) {
  return String(s == null ? '' : s)
    .replace(/!\[[^\]]*\]\(([^)]*)\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function pvImages(s: any) {
  const out: string[] = []
  const re = /!\[[^\]]*\]\(\s*([^)\s]+)[^)]*\)/g
  const text = String(s == null ? '' : s)
  let m: any = null
  while ((m = re.exec(text)) !== null) {
    const u = pvHttps(m[1])
    if (u && out.indexOf(u) < 0) out.push(u)
  }
  return out.slice(0, 3)
}
function pvHeadline(s: any) {
  const lines = String(s == null ? '' : s).split('\n').map((x: string) => x.trim()).filter(Boolean)
  return lines.length ? lines[0].slice(0, 60) : '（本次没有正文）'
}
function pvBodyLong(card: any) {
  const b = String((card && card.body) || '')
  if (!b) return false
  return b.split('\n').filter((x: string) => !!x.trim()).length >= 7 || b.length >= 200
}
function pvClock(ts: number) {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return p(d.getHours()) + ':' + p(d.getMinutes())
}
function pvRepeatText(d: any) {
  const wd: number[] = d.repeatIdx === 3 ? (d.form.weekdays || []) : ((PUSH_REPEAT[d.repeatIdx] || ({} as any)).val || [])
  if (!wd.length) return '每天'
  const names = ['日', '一', '二', '三', '四', '五', '六']
  return wd.map((n: number) => '周' + (names[n % 7] || '日')).join(' ')
}
function pvTimeText(d: any) {
  const p = (s: any) => String(s == null ? '' : s).padStart(2, '0')
  return pvRepeatText(d) + ' ' + p(d.form.hour) + ':' + p(d.form.minute)
}
function pvTargetsText(d: any) {
  const n = d.tType === 'channel' ? '子频道' : '群'
  if (isAllTarget(d.tId)) return allTargetLabel(d.tType) + '（推送时展开为当前全部' + n + '）'
  const pool: any[] = d.tType === 'channel' ? (d.channels || []) : (d.groups || [])
  const hit: any = pool.filter((x: any) => x.id === d.tId)[0]
  return d.tId ? ('1 个' + n + ' · ' + (hit ? hit.name : d.tId)) : '尚未选择目标'
}
function pvSigOf(d: any) {
  return JSON.stringify([d.form, d.tType, d.tId, d.repeatIdx])
}

// 示意卡：只写「形态」，不冒充真实内容；所有 7 类源都有对应分支。
// 图标位统一存线性图标名交给 <Ico> 渲染，源码里不放彩色 emoji（群工具风格铁律）。
function pvSkeleton(f: any) {
  const key = String(f.srcKey || 'dailyReport')
  const kw = String(f.kw || '').trim()
  const songKw = String(f.songKw || '').trim()
  const kind = String(f.mediaKind || 'image')
  const kindLabel = kind === 'image' ? '图片' : (kind === 'video' ? '视频' : '音频')
  const kindIcon = kind === 'image' ? 'image' : (kind === 'video' ? 'video' : 'music')
  const n = Number(f.count) || 1
  const lines: string[] = []
  let title = '定时推送内容'
  let ph = '本条是纯文字，没有封面图。'
  let phIcon = 'file'

  if (key === 'dailyReport') {
    title = '每日早报 · 模块化生成'
    ph = '这里是早报正文（天气 / 新闻 / 黄历等模块）'
    phIcon = 'news'
    lines.push('已选 ' + ((f.modules || []).length) + ' 个模块；到点由同一构建器现抓真实内容。')
    lines.push('不同群独立生成，版式 / 城市 / 补充说明按上方设置。')
  } else if (key === 'news') {
    title = kw ? ('新闻速递 · 「' + kw + '」') : '今日要闻'
    ph = kw ? '关键词检索到的新闻封面（源提供时）' : '热榜逐条标题（这类内容不带封面图）'
    phIcon = 'news'
    for (let i = 1; i <= Math.min(3, n); i++) lines.push(i + '. 〈标题〉')
    if (n > 3) lines.push('…… 共 ' + n + ' 条')
    lines.push(kw
      ? '填了关键词就按它真检索新浪 / 百度资讯，不再从滚动热榜里筛标题；命中 0 条会如实失败，不拿不相关新闻凑数。'
      : '留空推热点要闻（新浪滚动真数据）；到点逐条发 Markdown 图文卡片。')
    lines.push('检索接口异常时才会退最新滚动新闻，并明确标注「未按关键词筛选」。')
  } else if (key === 'webSearch') {
    title = '网上搜「' + (kw || '〈关键词〉') + '」· ' + kindLabel
    ph = kind === 'image' ? ('这里会出现 ' + Math.min(3, n) + ' 张真实图片缩略图')
      : (kind === 'video' ? '这里会出现 B站视频封面，右下角标时长' : '这里会出现歌曲封面（音源提供时）')
    phIcon = kindIcon
    lines.push('真实结果来自 ' + (kind === 'image' ? '360 / Bing CN' : (kind === 'video' ? 'B站' : 'netease / kuwo / migu')) + '；' + (kind === 'image' ? ('一次最多 ' + Math.min(3, n) + ' 张') : '取第一条') + '。')
    lines.push('到点发 Markdown 图文卡片：标题 + 封面 + 时间行，链接收进「打开」按钮（不是内嵌视频 / 语音条）。')
    lines.push('取不到真实结果会如实拒绝，绝不把演示数据当真内容发送。')
  } else if (key === 'song') {
    // 与服务端 songLabel 同口径：关键词决定名字，「晚安」任务不能显示成「早餐音乐」
    title = songKw ? (/音乐|歌曲|歌$/.test(songKw) ? songKw : songKw + '音乐') : '音乐推送 · 手动歌单'
    ph = '这里会出现歌曲封面（真实音源提供封面时）'
    phIcon = 'music'
    lines.push('到点按歌名走真实音源检索，曲目 / 歌手 / 封面 / 时长都取自本次真结果。')
    lines.push('到点发 Markdown 图文卡片：歌名 + 封面 + 时间行，QQ音乐播放链接收进「播放」按钮（不是语音条 / 下载卡片）。')
    lines.push('没匹配到 QQ音乐版本仍会发无按钮卡片并如实说明；音源全挂时按你填的关键词发纯文本卡，不会整条失败。')
    lines.push('演示曲目一律不采用；拿不到 songmid 就不挂播放按钮（绝不给死链）。')
  } else if (key === 'direct') {
    title = '指定媒体 · ' + kindLabel
    ph = kind === 'image' ? '这里会显示你填的图片直链' : '这类链接没有封面，出无封面的图文卡片'
    phIcon = kindIcon
    lines.push('到点原样发出：' + (String(f.url || '').trim() || '〈媒体链接〉'))
    lines.push('标题：' + (String(f.urlTitle || '').trim() || '（未填，默认「分享」）'))
    lines.push('到点发 Markdown 图文卡片，链接收进底部按钮；卡片发不出去才退成纯文本。')
  } else if (key === 'wechatMp') {
    title = '公众号更新'
    ph = '聚合源条目（这类内容不带封面图）'
    phIcon = 'announce'
    lines.push('按 RSS 地址抓真实文章标题与原文链接。')
    lines.push('微信没有公开文章接口，抓不到会如实报失败。')
  } else {
    title = '自定义推送'
    ph = '本条是纯文字，没有封面图。'
    phIcon = 'edit'
    lines.push(String(f.content || '').trim() || '（正文还没填：上方「正文」里写的内容就是到点原样发出的内容）')
    lines.push('支持 {date} {time} {weekday} {lunar} 变量，预览里显示的是替换前的原文。')
  }
  lines.push('到点按 Markdown 图文卡片发出：头行 / 封面 / 粗体正文 / 时间行 / 打开按钮；无封面出无图卡，平台拒收才退成纯文本。')
  return {
    real: false, title: title, badge: '', sub: '', dur: '', overlay: '',
    mode: '', thumbs: [] as string[], ph: ph, phIcon: phIcon,
    list: [] as string[], body: lines.join('\n'), media: '', note: '', text: '',
    // 示意态也有同形 card 字段（渲染期引用的字段必须在初始 data 里全声明）
    card: { head: '', title: '', meta: '', cover: '', buttonLabel: '', url: '', bullets: [] as string[], detail: '', hasCover: false, mode: '' }
  }
}

// 真实卡：只从 task/build 返回的 preview 真值映射（旧后端无 preview 时从正文兜底，不编造）。
function pvCardFromBuild(r: any) {
  const d = (r && r.data) || {}
  const p = d.preview || {}
  const text = String(d.text || '')
  const thumbs = ((Array.isArray(p.thumbs) ? p.thumbs : []) as any[]).map(pvHttps).filter(Boolean)
  const imgs = thumbs.length ? thumbs : pvImages(text)
  // 后端 task/build 的卡片摘要：预览里照它画「QQ 里实际显示成什么样」，
  // 与 executeTask 发出去的是同一份 head / 封面 / 正文 / 时间行 / 按钮，不本地重排版。
  const c = d.card || {}
  const card = {
    head: String(c.head || ''), title: String(c.title || ''), meta: String(c.meta || ''),
    cover: pvHttps(c.cover || ''), buttonLabel: String(c.buttonLabel || ''),
    url: String(c.url || ''), hasCover: !!c.hasCover, mode: String(c.mode || ''),
    bullets: ((Array.isArray(c.bullets) ? c.bullets : []) as any[]).map(String).filter(Boolean).slice(0, 10),
    // 早报详细正文：与到点下发的是同一份 card.detail，别在本地重新拼
    detail: String(c.detail || ''),
  }
  return {
    real: true,
    title: String(p.title || '').trim() || pvHeadline(text),
    badge: String(p.badge || ''), sub: String(p.sub || ''),
    dur: String(p.dur || ''), overlay: String(p.overlay || ''),
    mode: imgs.length > 1 ? 'grid' : (imgs.length ? 'cover' : ''),
    thumbs: imgs.slice(0, 3),
    list: ((Array.isArray(p.list) ? p.list : []) as any[]).map(String).filter(Boolean).slice(0, 10),
    body: String(p.body || '') || pvMdPlain(text),
    media: String(p.media || ''), note: String(p.note || ''),
    ph: '', phIcon: '', text: text, card: card
  }
}

export const SubscribePushPage = Page({
  name: 'subscribe-push',
  data: {
    loading: false,
    msg: '', msgType: 'info',
    groups: [] as any[], channels: [] as any[],
    tType: 'group', tId: '',
    form: emptyForm(),
    repeatIdx: 0,
    modulesMeta: [] as any[],
    templatesMeta: [] as any[],
    cities: [] as string[],
    preview: null as any,
    previewing: false,
    // 两层预览：pvReal=false 时渲染「示意」，true 时渲染 task/build 的真实结果。
    // 初始就声明 pvCard / pvErr 等 render 会读的全部字段（渲染期缺字段会整棵树崩掉）。
    pvOpen: true,
    pvReal: false,
    pvAt: '',
    pvErr: '',
    pvTip: '',
    pvBodyOpen: false,
    pvCard: pvSkeleton(emptyForm()),
    pvSig: '',
    pvLastAt: 0,
    tasks: [] as any[],
    editingId: '',
    showForm: true
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    this.setData({ tType: t.pushTargetType, tId: t.pushTargetId })
    // 目标候选回来后再拉早报模块：默认源本来就是「每日早报」，
    // 旧版只在点击早报胶囊时才 ensureDailyMeta ⇒ 首次进页面模块清单永远为空、
    // 且保存必报「请至少勾选一个早报模块」。
    this.loadTargets().then(() => {
      if (this.data.form.srcKey === 'dailyReport') this.ensureDailyMeta()
      // 名称默认值：空着点「创建推送」必被拦，且旧版提示在页面顶部看不到 ⇒ 进来就填好
      if (!String(this.data.form.name || '').trim()) {
        this.setData({ 'form.name': defaultNameOf(this.data.form) })
      }
    })
    this.loadTasks()
  },

  async loadTargets() {
    const { groups, channels } = await loadTargetOptions()
    // 群目标前置「全部群聊」虚拟项（动态展开、非快照）；频道不支持「全部」。
    const groupOpts = withAllOption(groups, 'group')
    const patch: any = { groups: groupOpts, channels }
    // 只有在没选过目标时才自动兜底到第一个**真实**群：绝不覆盖已保存选择，
    // 也绝不因为候选里多了「全部」就悄悄替用户选成群发全部。
    if (!this.data.tId && groups.length === 1) patch.tId = groups[0].id
    this.setData(patch)
  },

  async loadTasks() {
    this.setData({ loading: true })
    const r = await call('task/list', {})
    const list = ((r && r.ok && r.data) || []).filter((t: any) => {
      const ty = (t.source && t.source.type) || 'text'
      return PUSH_KEYS.indexOf(ty) >= 0
    })
    this.setData({ loading: false, tasks: list })
    if (r && !r.ok) this.say('推送列表加载失败：' + (r.message || ''), 'error')
  },

  // 早报模块清单：只有当用户真的选到「每日早报」才去拉，避免每次进页面都打接口
  async ensureDailyMeta() {
    if (this.data.modulesMeta.length) return
    const r = await call('daily_report2/get', { groupId: this.data.tType === 'group' ? this.data.tId : '' })
    if (r && r.ok) {
      this.setData({
        modulesMeta: r.data.modulesMeta || [], templatesMeta: r.data.templatesMeta || [],
        cities: r.data.cities || []
      })
      // 首次进早报：沿用后端默认模块（后端 config.modules 为空时 normalizeCfg 给的是默认集）
      if (!this.data.form.modules.length) {
        const defs = (r.data.modulesMeta || []).filter((m: any) => m.def).map((m: any) => m.key)
        this.setData({ 'form.modules': defs })
      }
    } else this.say('早报模块清单加载失败：' + ((r && r.message) || ''), 'error')
  },

  // 统一提示：写顶部横幅 + 走全局 toast。
  // 🚨 本页很长（44 个模块 + 预览面板），横幅在页面顶部，用户在底部点「创建推送」时
  //    完全看不到 —— 过去校验失败等于「点了没反应」。所以失败必须同时 toast 并把横幅滚进视野。
  say(text: string, type = 'info') {
    const t = String(text || '')
    this.setData({ msg: t, msgType: type })
    try {
      const ui = (window as any).__botUI
      if (ui && typeof ui.toast === 'function') {
        ui.toast({ title: t, icon: type === 'success' ? 'success' : 'none' })
      }
    } catch (e) { /* 守卫沙箱无 UI 桥：静默 */ }
    if (type === 'error' || type === 'warn') {
      try {
        const el = document.getElementById('psh-msg')
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      } catch (e) { /* 同上 */ }
    }
  },
  clearMsg() { this.setData({ msg: '' }) },

  // 校验失败时把出问题的控件滚进视野并高亮 2.6 秒：让「为什么没创建成功」看得见。
  markFieldErr(sel: string) {
    try {
      const el: any = document.querySelector(sel)
      if (!el) return
      el.classList.add('is-field-err')
      if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      if (typeof el.focus === 'function') { try { el.focus({ preventScroll: true }) } catch (e) { el.focus() } }
      setTimeout(function () { try { el.classList.remove('is-field-err') } catch (e) { /* 已卸载 */ } }, 2600)
    } catch (e) { /* 守卫沙箱无 document */ }
  },

  // 配置一改，旧的「真实内容」立刻过期：撤下真实态、重建示意卡，绝不让用户照着过期内容核对。
  // 关键：只算一次 patch 再 setData（page-runtime 的 setData 同步可见，但绝不能写完再读一半旧值）。
  pvPatch(patch: any) {
    const d = this.data
    const f = patch.form ? Object.assign({}, patch.form) : Object.assign({}, d.form)
    if (!patch.form) {
      Object.keys(patch).forEach(k => { if (k.indexOf('form.') === 0) f[k.slice(5)] = patch[k] })
    }
    const merged: any = Object.assign({}, d, patch, { form: f })
    return Object.assign({}, patch, {
      pvCard: pvSkeleton(f),
      pvReal: false, pvAt: '', pvErr: '', pvBodyOpen: false,
      pvTip: d.pvReal ? '配置已改，下面是内容形态示意；点「拉取真实内容」重新获取。' : '',
      pvSig: pvSigOf(merged),
      preview: null
    })
  },

  onField(e: any) {
    const k = e.target.dataset.field
    if (!k) return
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    const patch: any = {}
    // 排期/名称/参数统一走 'form.xxx' 路径（page-runtime 支持点路径 setData）
    if (['name', 'hour', 'minute', 'kw', 'count', 'mediaKind', 'url', 'urlTitle', 'midList', 'songKw', 'content', 'customText', 'template', 'city'].indexOf(k) >= 0) {
      patch['form.' + k] = v
    } else patch[k] = v
    this.setData(this.pvPatch(patch))
  },

  pickCapsule(e: any) {
    const key = e.currentTarget.dataset.key
    const caps = CAP_LIST
    const cap: any = caps.filter(c => c.key === key)[0]
    if (!cap) return
    const patch: any = { 'form.capsule': key }
    if (key === 'media') {
      const subs = pushCapsuleSources('media')
      patch['form.srcKey'] = (subs[0] && subs[0].key) || 'webSearch'
    } else {
      patch['form.srcKey'] = key
    }
    // 源变了就重置预览，避免「看到的是上一个源的正文」
    patch.preview = null
    // 名称/时间只在用户没手动改过时套默认值（不覆盖手填）
    const f = this.data.form
    if (!String(f.name).trim()) patch['form.name'] = cap.defaultName || cap.label
    if (cap.defaultTime && f.hour === '08' && f.minute === '00') {
      const p = String(cap.defaultTime).split(':')
      patch['form.hour'] = p[0]; patch['form.minute'] = p[1]
    }
    this.setData(this.pvPatch(patch))
    if (key === 'dailyReport') this.ensureDailyMeta()
  },

  pickSubSource(e: any) {
    const key = e.currentTarget.dataset.key
    this.setData(this.pvPatch({ 'form.srcKey': key }))
  },

  pickMediaKind(e: any) {
    this.setData(this.pvPatch({ 'form.mediaKind': e.currentTarget.dataset.key }))
  },

  pickCount(e: any) {
    this.setData(this.pvPatch({ 'form.count': Number(e.currentTarget.dataset.val) }))
  },

  toggleModule(e: any) {
    const key = e.currentTarget.dataset.key
    const cur: string[] = this.data.form.modules || []
    const next = cur.indexOf(key) >= 0 ? cur.filter(x => x !== key) : cur.concat([key])
    this.setData(this.pvPatch({ 'form.modules': next }))
    // 在线插件单次最多真查 4 个（共享插件中心的 AppKey 额度）：
    // 勾多了必须当场说清，否则用户以为 5 个都查了、结果只来 4 段 ⇒「不行」。
    const sa = next.filter((k: string) => /^sa_/.test(String(k))).length
    if (sa > SA_LIMIT) {
      this.say('已勾选 ' + sa + ' 个在线插件：单次最多真查 ' + SA_LIMIT + ' 个，超出的不会查询（其它模块照常发送）', 'warn')
    } else if (String(this.data.msgType) === 'warn' && sa <= SA_LIMIT) {
      // 回落到上限内就把这条警告撤掉，别让旧提示一直挂着
      this.clearMsg()
    }
  },
  pickAllModules(e: any) {
    const all = String(e.currentTarget.dataset.all) === '1'
    const meta = this.data.modulesMeta || []
    this.setData(this.pvPatch({ 'form.modules': all ? meta.map((m: any) => m.key) : [] }))
  },

  pickRepeat(e: any) {
    const idx = Number(e.currentTarget.dataset.idx)
    const val = PUSH_REPEAT[idx].val
    this.setData(this.pvPatch({ repeatIdx: idx, 'form.weekdays': val ? val.slice() : [] }))
  },
  toggleWeek(e: any) {
    const n = Number(e.currentTarget.dataset.n)
    const cur: number[] = this.data.form.weekdays || []
    const next = cur.indexOf(n) >= 0 ? cur.filter(x => x !== n) : cur.concat([n])
    this.setData(this.pvPatch({ 'form.weekdays': next, repeatIdx: 3 }))
  },

  pickTargetType(e: any) {
    const t = e.currentTarget.dataset.t
    this.setData(this.pvPatch({ tType: t, tId: '' }))
  },
  pickTarget(e: any) {
    this.setData(this.pvPatch({ tId: e.target.value }))
  },

  // ── 内容源 → 后端 source 结构（唯一口径，被预览与保存共用）──
  buildSource() {
    const f = this.data.form
    const k = String(f.srcKey)
    if (k === 'dailyReport') {
      return {
        type: 'dailyReport',
        modules: f.modules || [], template: f.template || 'simple',
        city: f.city || '北京', customText: f.customText || '',
        label: autoReportLabel(f.hour)
      }
    }
    if (k === 'news') {
      return { type: 'news', count: Number(f.count) || 5, keywords: String(f.kw).split(/[,，\s]+/).filter(Boolean) }
    }
    if (k === 'webSearch') {
      return { type: 'webSearch', keyword: String(f.kw).trim(), mediaType: f.mediaKind, count: f.mediaKind === 'image' ? Math.min(3, Number(f.count) || 3) : 1 }
    }
    if (k === 'direct') {
      return { type: 'direct', url: String(f.url).trim(), kind: f.mediaKind, title: String(f.urlTitle).trim() }
    }
    if (k === 'song') {
      const mids = String(f.midList).split(/[,，\s]+/).filter(Boolean)
      const kw = String(f.songKw || '').trim()
      // 桌面端 QQ 音乐 mid→直链未接通；填了歌名关键词就走真实音源检索（后端 task/build 同口径）。
      return { type: 'song', pool: kw ? 'search' : 'manual', keyword: kw, songs: mids.map(m => ({ mid: m, name: m })) }
    }
    if (k === 'wechatMp') {
      return { type: 'wechatMp', feedUrl: String(f.url).trim(), count: Number(f.count) || 5, keywords: String(f.kw).split(/[,，\s]+/).filter(Boolean) }
    }
    return { type: 'text', content: String(f.content) }
  },

  targetPayload() {
    const t = this.data
    return {
      groupIds: t.tType === 'group' && t.tId ? [t.tId] : [],
      channelIds: t.tType === 'channel' && t.tId ? [t.tId] : []
    }
  },

  // 拉取真实内容：与到点发送共用后端 task/build，只构建不发送。
  // 失败绝不静默、绝不用假内容顶上 —— 保留「示意」并把真实原因写在面板里。
  async previewNow() {
    if (!this.data.tId) { this.say('请先选择推送目标（群 / 子频道）', 'error'); return }
    if (this.data.previewing) return
    const now = Date.now()
    const sig = pvSigOf(this.data)
    // 同配置 20 秒内不重复生成：外部图源 / 音源会限流，连点是最坏习惯
    if (this.data.pvReal && this.data.pvLastAt && (now - this.data.pvLastAt) < 20000 && this.data.pvSig === sig) {
      this.say('刚生成过，稍等几秒再试（外部源会限流）', 'info'); return
    }
    this.setData({ previewing: true, pvErr: '' })
    const src = this.buildSource()
    const tp = this.targetPayload()
    let r: any = null
    try {
      // 外部源（B站 / 音源 / 图库）可能很慢：给请求 15 秒预算，超时如实报，
      // 不让按钮一直转圈。守卫 vm 沙箱没有 AbortSignal ⇒ 自动退化成无超时（不崩）。
      const sig = (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function')
        ? (AbortSignal as any).timeout(15000) : undefined
      r = await call('task/build', { source: src, groupIds: tp.groupIds, channelIds: tp.channelIds }, sig ? { signal: sig } : {})
    } catch (e: any) {
      r = { ok: false, message: String((e && e.message) || e) }
    }
    this.setData({ previewing: false })
    if (!r || !r.ok) {
      const err = (r && r.message === '已停止生成')
        ? '预览超时：外部源 15 秒未返回，请稍后重试'
        : ('预览失败：' + ((r && r.message) || '未知错误'))
      this.setData({ pvErr: err, pvTip: '真实构建未成功，下面保留内容形态示意。' })
      this.say(err, 'error'); return
    }
    const d = r.data || {}
    if (d.error || !d.text) {
      const err = String(d.error || '构建未返回正文')
      this.setData({
        pvReal: false, pvAt: '', pvErr: err, pvBodyOpen: false,
        pvTip: '真实构建未成功，下面保留内容形态示意。',
        preview: { text: '', error: err, ts: now, sourceType: d.sourceType || '' }
      })
      this.say('构建未成功：' + err, 'error'); return
    }
    this.setData({
      pvReal: true, pvAt: pvClock(now), pvCard: pvCardFromBuild(r),
      pvErr: '', pvTip: '', pvBodyOpen: false, pvSig: sig, pvLastAt: now, pvOpen: true,
      preview: { text: d.text, error: '', ts: now, sourceType: d.sourceType }
    })
    this.say('已构建真实内容 ' + String(d.text).length + ' 字（未发送）', 'success')
  },

  togglePreview() { this.setData({ pvOpen: !this.data.pvOpen }) },
  togglePreviewBody() { this.setData({ pvBodyOpen: !this.data.pvBodyOpen }) },
  async copyPreview() {
    const d = this.data
    const text = d.pvReal ? String((d.preview && d.preview.text) || '') : String((d.pvCard && d.pvCard.body) || '')
    if (!text) { this.say('当前没有可复制的正文', 'error'); return }
    try {
      await (navigator as any).clipboard.writeText(text)
      this.say(d.pvReal ? '已复制真实正文（未发送）' : '已复制示意说明（非真实内容）', 'success')
    } catch (e: any) {
      this.say('复制失败：' + String((e && e.message) || e), 'error')
    }
  },

  async save() {
    const f = this.data.form
    const src = this.buildSource()
    if (!String(f.name).trim()) { this.say('请填写推送名称', 'error'); this.markFieldErr('input[data-field="name"]'); return }
    // 时刻必须在前端先校验：非法值过去会被后端 clampInt 静默兜成 08:00（用户设的时间不生效）
    const hh = String(f.hour).trim(), mm = String(f.minute).trim()
    if (!/^\d{1,2}$/.test(hh) || Number(hh) > 23) { this.say('时刻的「时」必须是 0~23 的整数', 'error'); this.markFieldErr('input[data-field="hour"]'); return }
    if (!/^\d{1,2}$/.test(mm) || Number(mm) > 59) { this.say('时刻的「分」必须是 0~59 的整数', 'error'); this.markFieldErr('input[data-field="minute"]'); return }
    if (!this.data.tId) { this.say('请选择推送目标（群 / 子频道）', 'error'); this.markFieldErr('[data-field="target"]'); return }
    if (src.type === 'text' && !String(src.content || '').trim()) { this.say('文本内容不能为空', 'error'); this.markFieldErr('[data-field="content"]'); return }
    if (src.type === 'webSearch' && !String((src as any).keyword || '').trim()) { this.say('网上搜索需要填写关键词', 'error'); this.markFieldErr('input[data-field="kw"]'); return }
    if (src.type === 'direct' && !/^https?:\/\//i.test(String((src as any).url || ''))) { this.say('指定媒体需要填写 http(s) 直链', 'error'); this.markFieldErr('input[data-field="url"]'); return }
    if (src.type === 'song' && !(src as any).songs.length && !String((src as any).keyword || '').trim()) {
      this.say('音乐推送请填「歌名关键词」（走真实音源）或歌曲 mid', 'error'); this.markFieldErr('input[data-field="songKw"]'); return
    }
    if (src.type === 'dailyReport' && !((src as any).modules || []).length) { this.say('请至少勾选一个早报模块', 'error'); this.markFieldErr('.psh-mods'); return }

    const tp = this.targetPayload()
    const content = src.type === 'text' ? String((src as any).content) : ''
    const payload: any = {
      name: String(f.name).trim(),
      hour: Number(hh), minute: Number(mm),
      weekdays: f.weekdays || [],
      content: content, source: src,
      targetGroups: tp.groupIds, targetChannels: tp.channelIds, targetC2C: [],
      enabled: true
    }
    if (this.data.editingId) payload.id = this.data.editingId
    const r: any = await callAuto(this.data.editingId ? 'task/update' : 'task/create', payload, '保存中...')
    if (r && r.ok) {
      this.say(r.message || '已保存', 'success')
      this.setData({ editingId: '' })
      await this.loadTasks()
      // 创建成功要看得见：把「已创建的推送」滚进视野（旧版只写顶部横幅，用户以为没成功）
      try {
        const el = document.getElementById('psh-tasks')
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
      } catch (e) { /* 沙箱无 document */ }
    } else this.say('保存失败：' + ((r && r.message) || ''), 'error')
  },

  resetForm() {
    // 重置后同样带上默认名：空名点「创建推送」只会被拦，用户以为是按钮坏了
    const f = emptyForm()
    f.name = defaultNameOf(f)
    this.setData(this.pvPatch({ form: f, repeatIdx: 0, editingId: '' }))
  },

  openEdit(e: any) {
    const id = e.currentTarget.dataset.id
    const t = this.data.tasks.filter((x: any) => x.id === id)[0]
    if (!t) return
    const s = t.source || { type: 'text', content: t.content || '' }
    const key = String(s.type || 'text')
    const capsule = ['webSearch', 'song', 'direct'].indexOf(key) >= 0 ? 'media' : key
    const f = emptyForm()
    f.capsule = capsule
    f.srcKey = key
    f.name = t.name || ''
    f.hour = String(t.hour).padStart(2, '0')
    f.minute = String(t.minute).padStart(2, '0')
    // 旧记录把周日写成 0，定时侧统一 1~7（周一~周日），编辑时才不会漏选周日
    f.weekdays = (t.weekdays || []).map((n: any) => Number(n) === 0 ? 7 : Number(n))
    f.kw = String(s.keyword || (Array.isArray(s.keywords) ? s.keywords.join(',') : '') || '')
    f.count = Number(s.count) || 5
    f.mediaKind = String(s.mediaType || s.kind || 'image')
    f.url = String(s.url || s.feedUrl || '')
    f.urlTitle = String(s.title || '')
    f.midList = (Array.isArray(s.songs) ? s.songs : []).map((x: any) => x.mid).join(',')
    f.songKw = String(s.keyword || '')
    f.content = String(s.content || t.content || '')
    f.customText = String(s.customText || '')
    f.modules = Array.isArray(s.modules) ? s.modules.slice() : []
    f.template = String(s.template || 'simple')
    f.city = String(s.city || '北京')
    const ridx = PUSH_REPEAT.findIndex(r => JSON.stringify(r.val) === JSON.stringify(f.weekdays))
    this.setData(this.pvPatch({
      editingId: id, form: f, repeatIdx: ridx >= 0 ? ridx : (f.weekdays.length ? 3 : 0),
      tType: (t.targetChannels && t.targetChannels.length) ? 'channel' : 'group',
      tId: (t.targetChannels && t.targetChannels.length) ? t.targetChannels[0] : ((t.targetGroups || [])[0] || ''),
      showForm: true
    }))
    if (key === 'dailyReport') this.ensureDailyMeta()
    this.scrollToEditor()
  },

  // 任务列表在页面底部、编辑卡在上方：点「编辑」后自动把编辑卡带回视口顶部，
  // 不让用户手动上拉。setData 同步更新数据，但 DOM 要等下一帧才切成「编辑推送」态，
  // 因此延迟一帧再滚；滚动只是增强能力，拿不到锚点或抛错时如实写进状态行，绝不静默吞错。
  scrollToEditor() {
    setTimeout(() => {
      try {
        const el: any = (typeof document !== 'undefined') ? document.getElementById('psh-editor') : null
        if (!el || typeof el.scrollIntoView !== 'function') {
          this.say('编辑内容已载入上方「编辑推送」卡片，请手动上拉查看', 'warn')
          return
        }
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } catch {
        this.say('编辑内容已载入上方「编辑推送」卡片，请手动上拉查看', 'warn')
      }
    }, 80)
  },

  async toggleTask(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('task/toggle', { id }, '切换中...')
    if (r && r.ok) this.loadTasks()
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },

  async runTask(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('task/run', { id }, '执行中...')
    if (r && r.ok) {
      const d = r.data || {}
      // 如实回报：ran=false 意味着没真正发出去（多半是 QQ 未配置）
      this.say((r.message || '已执行') + (d.ran === false ? '（未真正下发）' : ''), d.ran === false ? 'warn' : 'success')
      this.loadTasks()
    } else this.say('执行失败：' + ((r && r.message) || ''), 'error')
  },

  async removeTask(e: any) {
    const id = e.currentTarget.dataset.id
    const ok = await wx.showModal({ title: '删除推送', content: '删除后不可恢复，执行日志会保留。确定删除？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('task/delete', { id }, '删除中...')
    if (r && r.ok) { this.say(r.message || '已删除', 'success'); this.loadTasks() }
    else this.say('删除失败：' + ((r && r.message) || ''), 'error')
  },

  viewLogs(e: any) {
    const id = e.currentTarget.dataset.id
    go('/tasks?focus=' + encodeURIComponent(id))
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const f = d.form
    const caps = CAP_LIST
    const cap = caps.filter((c: any) => c.key === f.capsule)[0]
    const subSources = f.capsule === 'media' ? pushCapsuleSources('media') : []
    const srcDef: any = taskSourceDef(f.srcKey)
    const targetOpt = { groups: d.groups, channels: d.channels }
    const tLabel = targetLabelOf({ pushTargetType: d.tType, pushTargetId: d.tId }, targetOpt)
    const meta: any[] = d.modulesMeta || []
    const selected: string[] = f.modules || []
    const saSel = selected.filter((k: string) => /^sa_/.test(String(k))).length
    const byCat: Record<string, any[]> = {}
    meta.forEach((m: any) => { const c = m.category || '其他'; if (!byCat[c]) byCat[c] = []; byCat[c].push(m) })
    const targetList: any[] = d.tType === 'group' ? d.groups : d.channels
    // 渲染期绝不读未声明字段：pvCard 初始就在 data 里，这里再做一次兜底。
    const pvCard: any = d.pvCard || pvSkeleton(f)
    const pvThumbs: string[] = (pvCard.thumbs || []).filter(Boolean)
    const pvList: string[] = (pvCard.list || []).filter(Boolean)

    return (
      <div className="page-subscribe-push">
        <h2><Ico icon="calendar" size={18} />定时内容推送</h2>
        <BriefNote tone="info">
          <span className="psh-hint-line">与「定时任务」页共用同一套内容源与到点执行链：这里只负责「内容源 + 排期 + 目标」的快捷配置。</span>
          <span className="psh-hint-line">预览与到点发送走同一个构建器，看到什么就发什么；下方「预览推送内容」对所有内容源都可用。</span>
        </BriefNote>
        <SubNav active="/subscribe/push">

        {d.msg && (
          <div id="psh-msg" className={'psh-msg ' + (d.msgType === 'error' ? 'is-err' : (d.msgType === 'success' ? 'is-ok' : (d.msgType === 'warn' ? 'is-warn' : '')))}>
            <span className="psh-msg-text">{d.msg}</span>
            <button type="button" className="link psh-msg-close" onClick={ctx.clearMsg}>关闭</button>
          </div>
        )}

        <div className="card psh-card" id="psh-editor">
          <div className="psh-card-head">
            <span className="psh-card-title">{d.editingId ? '编辑推送' : '新建推送'}</span>
            <span className="psh-card-sub">{d.editingId ? '修改后点「保存修改」' : '配置内容源、参数、排期与目标'}</span>
          </div>

          {/* 01 内容源：胶囊 + 说明独占各自的行，不再与说明横向抢宽度 */}
          <div className="psh-section">
            <div className="psh-section-title"><span className="psh-section-no">01</span>内容源</div>
            <div className="psh-row">
              <label>内容源</label>
              <div className="psh-control">
                <div className="psh-chips">
                  {caps.map((c: any) => (
                    <button key={c.key} type="button" className={'psh-chip ' + (f.capsule === c.key ? 'is-on' : '')}
                      data-key={c.key} onClick={ctx.pickCapsule}>{iconNode(c.icon, 15)} {c.label}</button>
                  ))}
                </div>
                {cap && <div className="psh-help">{cap.desc}{cap.timeHint ? ' · ' + cap.timeHint : ''}</div>}
              </div>
            </div>

            {f.capsule === 'media' && (
              <div className="psh-row">
                <label>怎么拿内容</label>
                <div className="psh-control">
                  <div className="psh-chips">
                    {subSources.map((s: any) => (
                      <button key={s.key} type="button" className={'psh-chip ' + (f.srcKey === s.key ? 'is-on' : '')}
                        data-key={s.key} onClick={ctx.pickSubSource}>{iconNode(s.icon, 15)} {s.label}</button>
                    ))}
                  </div>
                  <div className="psh-help">{srcDef.desc}</div>
                  {f.srcKey === 'webSearch' && (
                    <div className="psh-help">
                      桌面端按所选媒体类型真检索：图片 360+Bing、视频 B站、音频 netease/kuwo/migu。
                      只有真实结果才会构建；源不可达时如实拒绝（不把演示数据当真内容发出），可改用「指定媒体」填直链。
                      桌面端到点发 Markdown 图文卡片：标题 + 封面 + 时间行，链接收进底部按钮；预览里的缩略图只是搜索结果的真图。
                    </div>
                  )}
                  {f.srcKey === 'song' && (
                    <div className="psh-help">音乐推送：按填的歌名真搜曲目，发封面卡片 + QQ音乐播放按钮（不是语音条 / 下载卡片）。卡片标题随关键词变化（例如「晚安」显示晚安音乐），不会写死成早餐音乐。没匹配到播放入口仍会发无按钮卡片并如实说明，不会整条失败。</div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 02 内容参数：随源变化，两列字段共用同一套 92px 标签列 */}
          <div className="psh-section">
            <div className="psh-section-title"><span className="psh-section-no">02</span>内容参数</div>

            {/* 音乐推送固定按音频曲目检索，没有「媒体类型」这一项：旧版 fallback 会显示「图片」胶囊，看着像选错源 */}
            {(f.srcKey === 'webSearch' || f.srcKey === 'direct' || f.srcKey === 'news' || f.srcKey === 'wechatMp') && (
              <div className="psh-row">
                <label>媒体类型</label>
                <div className="psh-control">
                  <div className="psh-chips">
                    {((srcDef.mediaTypes || [{ key: 'image', icon: 'image', label: '图片' }]) as any[]).map((mt: any) => (
                      <button key={mt.key} type="button" className={'psh-chip ' + (f.mediaKind === mt.key ? 'is-on' : '')}
                        data-key={mt.key} onClick={ctx.pickMediaKind}>{iconNode(mt.icon, 15)} {mt.label}</button>
                    ))}
                  </div>
                  {((srcDef.mediaTypes || []) as any[]).filter((x: any) => x.key === f.mediaKind).map((mt: any) => (
                    <div key={mt.key} className="psh-help">{mt.sourceNote}</div>
                  ))}
                </div>
              </div>
            )}

            {f.srcKey === 'webSearch' && (
              <div className="psh-grid">
                <div className="psh-row">
                  <label>搜索关键词</label>
                  <div className="psh-control">
                    <input className="input" data-field="kw" value={f.kw} onChange={ctx.onField} placeholder={srcDef.keywordPlaceholder || '如：治愈系猫咪'} />
                  </div>
                </div>
                <div className="psh-row">
                  <label>条数</label>
                  <div className="psh-control">
                    <div className="psh-chips">
                      {(f.mediaKind === 'image' ? PUSH_WEB_IMG_COUNTS : [{ label: '1 条', val: 1 }]).map(c => (
                        <button key={c.val} type="button" className={'psh-chip ' + (Number(f.count) === c.val ? 'is-on' : '')}
                          data-val={c.val} onClick={ctx.pickCount}>{c.label}</button>
                      ))}
                    </div>
                    {f.mediaKind === 'image' && <div className="psh-help">图片一次最多 3 张（与云端 TASK_WEB_MAX_IMAGES 同口径）</div>}
                  </div>
                </div>
              </div>
            )}

            {f.srcKey === 'direct' && (
              <div className="psh-grid">
                <div className="psh-row">
                  <label>媒体直链</label>
                  <div className="psh-control">
                    <input className="input" data-field="url" value={f.url} onChange={ctx.onField} placeholder="https://example.com/a.mp3" />
                  </div>
                </div>
                <div className="psh-row">
                  <label>标题</label>
                  <div className="psh-control">
                    <input className="input" data-field="urlTitle" value={f.urlTitle} onChange={ctx.onField} placeholder="分享标题（可选）" />
                  </div>
                </div>
              </div>
            )}

            {f.srcKey === 'news' && (
              <div className="psh-grid">
                <div className="psh-row">
                  <label>关键词</label>
                  <div className="psh-control">
                    <input className="input" data-field="kw" value={f.kw} onChange={ctx.onField} placeholder={srcDef.keywordPlaceholder} />
                    <div className="psh-help">可选，逗号分隔；填了按关键词真检索新闻，留空推热点要闻</div>
                  </div>
                </div>
                <div className="psh-row">
                  <label>条数</label>
                  <div className="psh-control">
                    <div className="psh-chips">
                      {PUSH_COUNTS.map(c => (
                        <button key={c.val} type="button" className={'psh-chip ' + (Number(f.count) === c.val ? 'is-on' : '')}
                          data-val={c.val} onClick={ctx.pickCount}>{c.label}</button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {f.srcKey === 'song' && (
              <div className="psh-grid">
                <div className="psh-row">
                  <label>歌名关键词</label>
                  <div className="psh-control">
                    <input className="input" data-field="songKw" value={f.songKw} onChange={ctx.onField} placeholder="如：轻音乐 / 花好月圆" />
                    <div className="psh-help">推荐：按歌名走真实音源检索（netease / kuwo / migu），再用 QQ音乐按歌名命中播放页；发的是点开即播的卡片，不是音频文件。</div>
                  </div>
                </div>
                <div className="psh-row">
                  <label>歌曲 mid</label>
                  <div className="psh-control">
                    <input className="input" data-field="midList" value={f.midList} onChange={ctx.onField} placeholder="如：0039MnYb0qxYhV（备用）" />
                    <div className="psh-help">备用：只填歌曲 mid 时桌面端 mid→直链接口尚未接通，会如实失败；建议改填歌名关键词。</div>
                  </div>
                </div>
              </div>
            )}

            {f.srcKey === 'wechatMp' && (
              <div className="psh-grid">
                <div className="psh-row">
                  <label>聚合源</label>
                  <div className="psh-control">
                    <input className="input" data-field="url" value={f.url} onChange={ctx.onField} placeholder="https://example.com/feed.xml" />
                    <div className="psh-help">RSS 地址</div>
                  </div>
                </div>
                <div className="psh-row">
                  <label>关键词</label>
                  <div className="psh-control">
                    <input className="input" data-field="kw" value={f.kw} onChange={ctx.onField} placeholder="命中标题才推" />
                    <div className="psh-help">可选</div>
                  </div>
                </div>
              </div>
            )}

            {f.srcKey === 'text' && (
              <div className="psh-row">
                <label>正文</label>
                <div className="psh-control">
                  <textarea data-field="content" value={f.content} onChange={ctx.onField} placeholder="到点原样发送的内容" />
                  <div className="psh-help">支持 {'{date} {time} {weekday} {lunar}'} 变量</div>
                </div>
              </div>
            )}

            {f.srcKey === 'dailyReport' && (
              <>
                <div className="psh-grid">
                  <div className="psh-row">
                    <label>版式</label>
                    <div className="psh-control">
                      <select className="input" data-field="template" value={f.template} onChange={ctx.onField}>
                        {(d.templatesMeta.length ? d.templatesMeta : [{ key: 'simple', label: '简约' }]).map((t: any) => (
                          <option key={t.key} value={t.key}>{t.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="psh-row">
                    <label>天气城市</label>
                    <div className="psh-control">
                      <select className="input" data-field="city" value={f.city} onChange={ctx.onField}>
                        {(d.cities.length ? d.cities : ['北京']).map((c: string) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </div>
                </div>

                {/* 模块分组：一行一个分类，分类名与胶囊区互证不挤压 */}
                <div className="psh-row">
                  <label>模块</label>
                  <div className="psh-control">
                    <div className="psh-mods">
                      <div className="psh-mods-head">
                        <span className={'psh-mods-count' + (saSel > SA_LIMIT ? ' is-warn' : '')}>
                          已选 {selected.length} / {meta.length} 项
                          {saSel > 0 ? '（在线插件 ' + saSel + '/' + SA_LIMIT + '）' : ''}
                        </span>
                        <div className="psh-mods-ops">
                          <button type="button" className="psh-chip is-mini" data-all="1" onClick={ctx.pickAllModules}>全选</button>
                          <button type="button" className="psh-chip is-mini" data-all="0" onClick={ctx.pickAllModules}>全不选</button>
                        </div>
                      </div>
                      {meta.length === 0 && <div className="psh-help">模块清单加载中…（若长时间为空，说明后端 daily_report2/get 不可用）</div>}
                      {Object.keys(byCat).map(cat => (
                        <div key={cat} className="psh-cat">
                          <span className="psh-cat-name">{cat}</span>
                          <div className="psh-chips">
                            {byCat[cat].map((m: any) => (
                              <button key={m.key} type="button" className={'psh-chip ' + (selected.indexOf(m.key) >= 0 ? 'is-on' : '')}
                                data-key={m.key} title={m.note || ''} onClick={ctx.toggleModule}>{iconNode(m.icon, 15)} {m.label}</button>
                            ))}
                          </div>
                        </div>
                      ))}
                      <div className="psh-help">
                        「在线插件」15 项来自插件中心的 ShowAPI，按时自动真查询（共用插件中心那一个 AppKey，无需在这里填）。
                        单次最多查 4 项；没配 AppKey / 上游失败时卡片里如实写失败原因，不会拿本地词库冒充在线内容。
                        在哪里配：插件中心 → 在线数据源 · ShowAPI → 粘贴 AppKey → 保存。
                      </div>
                    </div>
                  </div>
                </div>

                <div className="psh-row">
                  <label>补充说明</label>
                  <div className="psh-control">
                    <input className="input" data-field="customText" value={f.customText} onChange={ctx.onField} placeholder="如：今天下午 3 点群活动" />
                    <div className="psh-help">附在正文末尾，可选</div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* 03 预览推送内容：布局对齐小程序 pages/subscribe/push 的两层预览面板。
              示意态常驻（任何源都能看形态）→ 真实态由「拉取真实内容」用 task/build 现算覆盖。 */}
          <div className="psh-section psh-pv-sec">
            <div className="psh-section-title psh-pv-head" onClick={ctx.togglePreview}>
              <span className="psh-section-no">03</span>
              <span className="psh-pv-title">预览推送内容</span>
              <span className="psh-pv-sec-sub">正文预览 · {d.pvOpen ? '点此收起' : '创建前先看一眼会发成什么样'}</span>
              <span className="psh-pv-caret">{d.pvOpen ? '▴' : '▾'}</span>
            </div>

            {d.pvOpen && (
              <div className="psh-pv-body">
                <div className="psh-pv-meta">
                  <span className="psh-pv-meta-line">目标：{pvTargetsText(d)}</span>
                  <span className="psh-pv-meta-line">时间：{pvTimeText(d)}</span>
                </div>

                <div className={'psh-pv-card ' + (d.pvReal ? 'is-real' : '')}>
                  <div className={'psh-pv-badge ' + (d.pvReal ? 'is-real' : '')}>
                    {d.pvReal ? ('真实内容 · ' + d.pvAt + ' 生成（未发送）') : '内容形态示意（本地推算，非真实数据）'}
                  </div>

                  {pvThumbs.length > 1 && (
                    <div className="psh-pv-thumbs">
                      {pvThumbs.map((u: string, i: number) => (
                        <img key={i} className="psh-pv-thumb" src={u} alt={'搜索结果缩略图 ' + (i + 1)}
                          onError={(ev: any) => { const el = ev && ev.currentTarget; if (el && el.style) el.style.visibility = 'hidden' }} />
                      ))}
                    </div>
                  )}
                  {pvThumbs.length === 1 && (
                    <div className="psh-pv-cover">
                      <img className="psh-pv-cover-img" src={pvThumbs[0]} alt="内容封面"
                        onError={(ev: any) => { const el = ev && ev.currentTarget; if (el && el.style) el.style.visibility = 'hidden' }} />
                      {pvCard.dur && <span className="psh-pv-dur">{pvCard.dur}</span>}
                      {pvCard.overlay && <span className="psh-pv-overlay">{pvCard.overlay === '▶' ? '▶' : '音乐'}</span>}
                    </div>
                  )}
                  {pvThumbs.length === 0 && !d.pvReal && (
                    <div className="psh-pv-ph">
                      <span className="psh-pv-ph-ico"><Ico icon={pvCard.phIcon} size={22} /></span>
                      <span className="psh-pv-ph-txt">{pvCard.ph}</span>
                    </div>
                  )}

                  <div className="psh-pv-line">
                    <span className="psh-pv-card-title">{pvCard.title}</span>
                    {(pvCard.badge || pvCard.sub) && (
                      <div className="psh-pv-card-sub">
                        {pvCard.badge && <span className="psh-tag is-on">{pvCard.badge}</span>}
                        {pvCard.sub && <span className="psh-pv-suber">{pvCard.sub}</span>}
                      </div>
                    )}
                  </div>

                  {pvList.length > 0 && (
                    <div className="psh-pv-list">
                      {pvList.map((x: string, i: number) => (
                        <div key={i} className="psh-pv-list-row">
                          <span className="psh-pv-list-no">{i + 1}</span><span className="psh-pv-list-t">{x}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {pvCard.body && (
                    <div className={'psh-pv-text ' + (d.pvBodyOpen ? 'is-open' : 'is-fold')}>
                      <pre className="pre psh-pre">{pvCard.body}</pre>
                      {pvBodyLong(pvCard) && !d.pvBodyOpen && <div className="psh-pv-fade" />}
                    </div>
                  )}
                  {pvBodyLong(pvCard) && (
                    <button type="button" className="link psh-pv-more" onClick={ctx.togglePreviewBody}>
                      {d.pvBodyOpen ? '收起 ▴' : '展开全文 ▾'}
                    </button>
                  )}
                  {pvCard.media && <div className="psh-pv-media">{pvCard.media}</div>}
                  {pvCard.note && <div className="psh-pv-note">{pvCard.note}</div>}
                </div>

                {/* QQ 里实际收到的 Markdown 图文卡片：头行 / 封面 / 粗体正文 / 时间行 / 打开按钮 */}
                {d.pvReal && pvCard.card && pvCard.card.head && (
                  <div className="psh-pv-qq">
                    <div className="psh-pv-qq-cap">QQ 里实际显示 · Markdown 图文卡片</div>
                    <div className="psh-pv-qq-box">
                      <div className="psh-pv-qq-head">{pvCard.card.head}</div>
                      {pvCard.card.cover && (
                        <img className="psh-pv-qq-cover" src={pvCard.card.cover} alt="卡片封面"
                          onError={(ev: any) => { const el = ev && ev.currentTarget; if (el && el.style) el.style.visibility = 'hidden' }} />
                      )}
                      <div className="psh-pv-qq-title">{pvCard.card.title}</div>
                      {(pvCard.card.bullets || []).length > 1 && (
                        <div className="psh-pv-qq-list">
                          {(pvCard.card.bullets || []).map((s: string, i: number) => (
                            <div className="psh-pv-qq-li" key={i}>{(i + 1) + '. ' + s}</div>
                          ))}
                        </div>
                      )}
                      {!!pvCard.card.detail && (
                        <div className="psh-pv-qq-detail">
                          {String(pvCard.card.detail).split('\n').filter(Boolean).map((s: string, i: number) => (
                            <div key={i}>{s}</div>
                          ))}
                        </div>
                      )}
                      <div className="psh-pv-qq-meta">{pvCard.card.meta}</div>
                      {pvCard.card.buttonLabel && <div className="psh-pv-qq-btn">{pvCard.card.buttonLabel}</div>}
                    </div>
                    <div className="psh-pv-qq-note">
                      {(pvCard.card && pvCard.card.buttonLabel)
                        ? '按钮里的链接与上方真实内容同源；平台拒收卡片时依次退成无封面卡、纯文本，不会假报已发送。'
                        : '本次内容没有可打开的链接，卡片不挂按钮（绝不给死链）；平台拒收卡片时依次退成无封面卡、纯文本。'}
                    </div>
                  </div>
                )}

                {d.pvReal && (
                  <div className="psh-pv-tip">提示：上方是构建出来的真值（已擦掉 markdown 标记方便阅读）；到点发到 QQ 的是 Markdown 图文卡片，会渲染成粗体正文、封面{(pvCard.card && pvCard.card.buttonLabel) ? '与底部按钮' : '；本次没有播放入口，不挂按钮'}。</div>
                )}
                {d.pvTip && <div className="psh-pv-tip is-warn">注意：{d.pvTip}</div>}
                {d.pvErr && <div className="psh-pv-tip is-err">注意：{d.pvErr}</div>}

                <div className="psh-pv-ops">
                  <button type="button" className="btn ghost" onClick={ctx.previewNow}>
                    {d.previewing ? '生成中…' : '拉取真实内容'}
                  </button>
                  <button type="button" className="btn ghost" onClick={ctx.copyPreview}>可复制文本</button>
                  <span className="psh-card-sub">只构建、不发送，不会打扰任何群或用户</span>
                </div>
                <div className="psh-pv-foot">
                  提示：「拉取真实内容」由后端现算，与到点发送走同一条代码路径，能提前发现「关键词搜不到 / 音源不可用」。
                  它会真去外部源取数，同配置 20 秒内不会重复请求；构建失败时保留示意并如实写明原因。
                </div>
              </div>
            )}
          </div>

          {/* 04 排期与目标 */}
          <div className="psh-section">
            <div className="psh-section-title"><span className="psh-section-no">04</span>排期与目标</div>
            <div className="psh-grid">
              <div className="psh-row">
                <label>名称</label>
                <div className="psh-control">
                  <input className="input" data-field="name" value={f.name} onChange={ctx.onField} placeholder="如：每日早报" />
                </div>
              </div>
              <div className="psh-row">
                <label>时刻</label>
                <div className="psh-control">
                  <div className="psh-inline">
                    <input className="input" data-field="hour" value={f.hour} onChange={ctx.onField} placeholder="08" />
                    <span className="psh-inline-sep">:</span>
                    <input className="input" data-field="minute" value={f.minute} onChange={ctx.onField} placeholder="00" />
                  </div>
                  <div className="psh-help">24 小时制，时 : 分</div>
                </div>
              </div>
            </div>

            <div className="psh-row">
              <label>重复</label>
              <div className="psh-control">
                <div className="psh-chips">
                  {PUSH_REPEAT.map((r, i) => (
                    <button key={i} type="button" className={'psh-chip ' + (d.repeatIdx === i ? 'is-on' : '')}
                      data-idx={i} onClick={ctx.pickRepeat}>{r.label}</button>
                  ))}
                </div>
                {d.repeatIdx === 3 && (
                  <div className="psh-chips">
                    {[1, 2, 3, 4, 5, 6, 7].map(n => (
                      <button key={n} type="button" className={'psh-chip ' + ((f.weekdays || []).indexOf(n) >= 0 ? 'is-on' : '')}
                        data-n={n} onClick={ctx.toggleWeek}>周{WEEK_FULL[n] || '日'}</button>
                    ))}
                  </div>
                )}
                {d.repeatIdx === 3 && !(f.weekdays || []).length && <div className="psh-help">自定义却一天都没选 ⇒ 后端按「每天」处理，请注意</div>}
              </div>
            </div>

            <div className="psh-row">
              <label>推送目标</label>
              <div className="psh-control">
                <div className="psh-chips">
                  <button type="button" className={'psh-chip ' + (d.tType === 'group' ? 'is-on' : '')} data-t="group" onClick={ctx.pickTargetType}>群</button>
                  <button type="button" className={'psh-chip ' + (d.tType === 'channel' ? 'is-on' : '')} data-t="channel" onClick={ctx.pickTargetType}>子频道</button>
                </div>
                <select className="input" data-field="target" value={d.tId} onChange={ctx.pickTarget}>
                  <option value="">请选择{d.tType === 'group' ? '群' : '子频道'}</option>
                  {targetList.map((x: any) => (
                    <option key={x.id} value={x.id}>{x.name}{x.memberCount ? '（' + x.memberCount + '人）' : ''}</option>
                  ))}
                </select>
                {targetList.length === 0 && (
                  <div className="psh-help">
                    暂无可用{d.tType === 'group' ? '群' : '子频道'}：请确认已绑定激活机器人，并到「{d.tType === 'group' ? '群管理' : '频道管理'}」页同步一次。
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="psh-actions">
            <button type="button" className="btn ghost" onClick={ctx.previewNow}>{d.previewing ? '构建中…' : '预览正文（不发）'}</button>
            <button type="button" className="btn" onClick={ctx.save}>{d.editingId ? '保存修改' : '创建推送'}</button>
            {d.editingId && <button type="button" className="link" onClick={ctx.resetForm}>取消编辑</button>}
          </div>
        </div>

        <div className="card psh-card" id="psh-tasks">
          <div className="psh-card-head">
            <span className="psh-card-title">已创建的推送（{d.tasks.length}）</span>
            <div className="psh-card-tools">
              <button type="button" className="link" onClick={ctx.loadTasks}>刷新</button>
              <span className="psh-card-sub">目标：{tLabel}</span>
            </div>
          </div>
        </div>

        {d.loading && <div className="psh-loading">加载中…</div>}
        {!d.loading && d.tasks.length === 0 && <div className="psh-empty">还没有内容推送任务</div>}

        {d.tasks.map((t: any) => {
          const def: any = taskSourceDef((t.source && t.source.type) || 'text')
          return (
            <div key={t.id} className="card psh-task">
              <div className="psh-task-head">
                <span className="psh-task-name">{t.timeText} · {t.name}</span>
                <span className="psh-tag">{iconNode(def.icon, 15)} {def.label}</span>
                <span className={'psh-tag ' + (t.enabled ? 'is-on' : 'is-off')}>{t.enabled ? '启用' : '暂停'}</span>
                <span className="psh-tag">{t.repeatText}</span>
              </div>
              <div className="psh-task-meta">目标：{(t.targetGroups || []).map((g: string) => isAllTarget(g) ? allTargetLabel('group') : ((d.groups.filter((x: any) => x.id === g)[0] || {}).name || g))
                .concat((t.targetChannels || []).map((c: string) => '频道 ' + ((d.channels.filter((x: any) => x.id === c)[0] || {}).name || c)))
                .concat((t.targetC2C || []).map((c: string) => isAllTarget(c) ? allTargetLabel('c2c') : ('私聊 ' + String(c).slice(-4))))
                .join('、') || '无'}</div>
              <div className="psh-task-meta">内容：{t.summary || '（空）'}</div>
              <div className="psh-task-meta">累计执行 {t.runCount} 次 · 成功 {t.successCount} · 失败 {t.failCount}{t.lastRunAt ? ' · 上次 ' + fmtTime(t.lastRunAt) : ''}</div>
              <div className="psh-task-ops">
                <button type="button" className="link" data-id={t.id} onClick={ctx.runTask}>立即执行</button>
                <button type="button" className="link" data-id={t.id} onClick={ctx.toggleTask}>{t.enabled ? '暂停' : '启用'}</button>
                <button type="button" className="link" data-id={t.id} onClick={ctx.openEdit}>编辑</button>
                <button type="button" className="link" data-id={t.id} onClick={ctx.viewLogs}>日志</button>
                <button type="button" className="link danger" data-id={t.id} onClick={ctx.removeTask}>删除</button>
              </div>
            </div>
          )
        })}
        </SubNav>
      </div>
    )
  }
})
