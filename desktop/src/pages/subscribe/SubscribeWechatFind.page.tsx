import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav, loadTargetOptions, targetFromQuery, setLastTarget, targetLabelOf, go } from './shared'
import './push.css'
import './wxfind.css'

// 🔎 微信文章：搜到 → 解析 → 发送（一条链路，三个动作都在本页完成）
// ---------------------------------------------------------------------------
// ① 内嵌 https://wx.sogou.com/pcindex/（Electron <webview>，独立分区 +
//    独立域名白名单，见 electron/wxsearch-guard.js）默认隐藏但保持后台加载：
//    卡片列表已能承载标题/摘要/来源/封面，UI 上不必再占一屏；但结果页的
//    SNUID/SUID cookie 与反爬都由这个真实浏览器会话承担，删掉它抓取链就断了。
//    隐藏用「离屏固定尺寸 + opacity:0」，绝不用 display:none（guest 会不加载）。
//    需要看原文 / 复制链接时点「显示内嵌页」；frame 是 flex 列容器、webview 保持
//    Electron 要求的 display:flex 并 flex:1 铺满，还能「展开」成全宽浮层。
// ② 白名单内的文章链接留在软件内同一个 webview 打开，不跳系统浏览器；
//    站外链接由主进程拦截并提示，只有用户点「系统浏览器打开」才离开应用。
// ③ 「读取本页文章」只做只读 DOM 扫描，按结果条目取标题 / 摘要 / 公众号 /
//    日期 / 封面；抓不到就如实留空，不显示一整串裸链接、不编内容。
// ④ 服务端 linkparser/parse 还原搜狗跳转 → 读微信文章元数据；
//    linkparser/sendArticleCard 以 Markdown 图文卡片 + 「▶ 查看全文」按钮真发。
// ⑤ 「搜文章 / 上一页 / 下一页」只改结果页的 page 参数，加载完自动只读扫描并
//    跨页「累积去重」到列表；人不盯着内嵌页也能连续获取更多文章。
// 🚨 不伪造：抓不到标题/摘要就 ogOk:false 留空；没还原出原文链接就如实拒绝，
//    绝不拿搜狗跳转链接冒充微信原文；浏览器预览环境不假装内嵌页已加载。
// 🚨 搜狗微信搜索入口 2026-11 已改版（2026-11-26 二次核实）：
//    ① 旧格式 weixin.sogou.com/weixin?type=2 实测返回空 body；
//    ② 猜出来的 www.sogou.com/weixin/?...&sessiontime= 在干净会话里直接 403；
//    ③ 真源是微信搜索首页表单 action：https://www.sogou.com/iweixin
//       ?tab=weixin_vertical&query=<kw>&s_from=result_up（服务端实测 6~10 条真实文章，
//       链接就是 mp.weixin.qq.com 原文）。服务端优先走这条，webview 兜底也用同一 URL。
const WX_HOME = 'https://weixin.sogou.com/'
const WX_SEARCH_IWEXIN = 'https://www.sogou.com/iweixin?tab=weixin_vertical&query='
const WX_SEARCH_LEGACY = 'https://weixin.sogou.com/weixin?type=2&query='  // 旧格式兜底，新格式失效时自动回退
// 🚨 webview 默认 UA 带 botbuddy-desktop/... Electron/... 标识，搜狗 WAF 会据此处
//    直接 403（真机 2026-11-26 验证）；覆盖成正常 Chrome UA 才与用户系统浏览器一致。
const WX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const MAX_PAGE = 10          // 搜狗文章结果页通常最多给 10 页，真实上限以页面分页条为准
const MAX_LINKS = 100        // 跨页累积上限，防止一直点「下一页」把渲染树撑爆

// 只读探测分页：优先用搜狗结果页自带的 #sogou_next 链接（含 ie=utf8 等参数），
// 不猜参数、不点击、不改 DOM；探测不到时前端才回退到 &page=N。
const PAGE_SCRIPT = `(function () {
  var out = { current: 1, max: 10, nextUrl: '', total: '' };
  function T(v) { return String(v == null ? '' : v).replace(/\\s+/g, ' ').trim(); }
  function abs(u) { if (!u) return ''; try { return new URL(u, location.href).href; } catch (e) { return ''; } }
  var next = document.getElementById('sogou_next');
  if (next) out.nextUrl = abs(next.getAttribute('href'));
  var nums = [], as = document.querySelectorAll('#pagebar_container a[id^="sogou_page_"], .p-fy a[id^="sogou_page_"]');
  for (var i = 0; i < as.length; i++) {
    var n = Number(T(as[i].textContent));
    if (n > 0) nums.push(n);
  }
  if (nums.length) out.max = Math.max.apply(null, nums);
  var m = (out.nextUrl || '').match(/[?&]page=(\\d+)/);
  if (m) out.current = Math.max(1, Number(m[1]) - 1);
  var mun = document.querySelector('.mun');
  if (mun) out.total = T(mun.textContent).slice(0, 60);
  return JSON.stringify(out);
})()`

// 只读扫描：按搜狗结果页的条目容器（li / .vrwrap / .txt-box）提取「简约内容」。
// 不点击、不改 DOM、不读 cookie / localStorage、不发任何请求；识别不到就返回
// 空数组由界面如实说明。图片 a / 来源 a 常与标题 a 指向同一篇文章，按标题去重，
// 没有可见标题的裸链接一律不收（旧版会把它们渲染成「该条没有可见标题 + 长 URL」）。
const SCAN_SCRIPT = `(function () {
  var MAX = 20, out = [], seen = Object.create(null);
  function T(v) { return String(v == null ? '' : v).replace(/\\s+/g, ' ').trim(); }
  function abs(u) { if (!u) return ''; try { return new URL(u, location.href).href; } catch (e) { return ''; } }
  function https(u) { return u ? u.replace(/^http:\\/\\//i, 'https://') : ''; }
  function host(u) { try { return new URL(u).hostname; } catch (e) { return ''; } }
  function pick(root, sels) {
    for (var i = 0; i < sels.length; i++) {
      var n = root && root.querySelector ? root.querySelector(sels[i]) : null;
      if (n) return n;
    }
    return null;
  }
  function attr(n, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = n && n.getAttribute ? n.getAttribute(keys[i]) : '';
      if (v) return T(v);
    }
    return '';
  }
  function textOf(n) { return n ? T(n.innerText || n.textContent) : ''; }
  // 搜狗把发布时间写在 <script>document.write(timeConvert('1605255350'))</script> 里，
  // innerText 拿不到脚本文本，只有 textContent 能读到；不编造日期，取不到就留空。
  function rawOf(n) { return n ? T(n.textContent || n.innerText) : ''; }
  function dateOf(box) {
    var d = textOf(pick(box, ['.s-p .date', 'span.date', '.date', 'time']));
    var m = d.match(/(20\\d{2}|19\\d{2})[-/.](\\d{1,2})[-/.](\\d{1,2})/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    var sp = rawOf(pick(box, ['.s-p', '.news-meta', '.info'])) || rawOf(box);
    var ts = sp.match(/\\b(1[0-9]{9})\\b/);
    if (ts) {
      var dt = new Date(Number(ts[1]) * 1000);
      return dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2);
    }
    return '';
  }
  function isArticleHref(h) { return /(\\/link\\?url=|mp\\.weixin\\.qq\\.com\\/s|\\/s\\?__biz=)/i.test(h || ''); }
  function normKey(title, u) { return 't:' + title.replace(/[【】\\[\\]\\s]/g, '').slice(0, 60); }
  // 2026-11 微信搜索首页表单落地页结构：<article class="result-card"> 里三个
  // <a data-log> 分别标 linkid=title / summary / metainfo，封面是 background-image div。
  // DOM getAttribute 已解码 HTML 实体，直接匹配 "linkid":"..."。旧结构只抠得到
  // 标题，摘要/公众号/日期/封面全空——这正是用户截图里"无封面"的根因。
  function dataLog(n) { return n && n.getAttribute ? T(n.getAttribute('data-log')) : ''; }
  function iweixinLink(box, kind) {
    var ns = box.querySelectorAll ? box.querySelectorAll('a[data-log]') : [];
    for (var i = 0; i < ns.length; i++) {
      var d = dataLog(ns[i]);
      if (d.indexOf('"linkid":"' + kind + '"') >= 0 ||
          d.indexOf('&quot;linkid&quot;:&quot;' + kind) >= 0) return ns[i];
    }
    return null;
  }
  function iweixinCover(box) {
    var ns = box.querySelectorAll ? box.querySelectorAll('[style*="background-image"]') : [];
    for (var i = 0; i < ns.length; i++) {
      var m = T(ns[i].getAttribute('style')).match(/url\\(["']?([^"')]+)["']?\\)/i);
      if (m) return https(abs(m[1]));
    }
    return '';
  }
  function addIweixinItem(box) {
    var a = iweixinLink(box, 'title');
    if (!a) return;
    var u = abs(attr(a, ['href', 'data-href']));
    if (!/^https?:/i.test(u)) return;
    var title = textOf(a).slice(0, 90);
    if (!title) return;
    var key = normKey(title, u);
    if (seen[key]) return;
    seen[key] = 1;
    var summary = iweixinLink(box, 'summary');
    var meta = iweixinLink(box, 'metainfo');
    var spans = meta && meta.querySelectorAll ? meta.querySelectorAll('span') : [];
    var parts = [];
    for (var i = 0; i < spans.length; i++) parts.push(textOf(spans[i]));
    out.push({
      title: title,
      desc: (summary ? textOf(summary) : '').slice(0, 180),
      account: (parts[0] || '').slice(0, 40),
      date: /^\\d{4}-\\d{2}-\\d{2}$/.test(parts[1] || '') ? parts[1] : '',
      cover: iweixinCover(box), url: u, host: host(u)
    });
  }
  function addItem(box, link) {
    if (!link || out.length >= MAX) return;
    var href = attr(link, ['href', 'data-href']) || '';
    if (!isArticleHref(href)) return;
    var u = abs(href);
    if (!u || !/^https?:/i.test(u)) return;
    var title = textOf(pick(box, ['h3 a', 'h3', '.news-txt h3 a', '.tit a', 'a.title'])) || textOf(link);
    if (!title) return;
    var key = normKey(title, u);
    if (seen[key]) return;
    seen[key] = 1;
    var desc = textOf(pick(box, ['p.txt-info', '.txt-info', '.news-txt p', 'p.desc', '.abstract']));
    var img = pick(box, ['.img-box img', 'img[data-src]', 'img[src*="sogoucdn"]', 'img[src*="qpic"]', 'img']);
    var rawCover = attr(img, ['data-src', 'src', 'data-original']);
    var cover = rawCover ? https(abs(rawCover)) : '';
    var account = textOf(pick(box, [
      '.s-p a.account', 'a.account', '.account', '.news-from a',
      '.s-p [class*="all-time"]', '.s-p span'
    ]));
    out.push({
      title: title.slice(0, 90), desc: desc.slice(0, 180),
      account: account.slice(0, 40), date: dateOf(box),
      cover: cover, url: u, host: host(u)
    });
  }
  var boxes = document.querySelectorAll('article.result-card, ul.news-list > li, .news-list li, .vrwrap, .news-box, .result-item, .txt-box');
  for (var i = 0; i < boxes.length && out.length < MAX; i++) {
    var b = boxes[i];
    // iweixin 新结构单独解析（data-log linkid + 背景图），别用旧 li 选择器猜。
    if (String(b.className || '').indexOf('result-card') >= 0) { addIweixinItem(b); continue; }
    // 同一条结果里图片 a 和标题 a 都指向 /link?url=；优先取标题 a（原文跳转更稳）
    var a = b.querySelector ? (
      b.querySelector('h3 a[href*="/link?url="], h3 a[href*="mp.weixin.qq.com/s"], h3 a[href*="/s?__biz="]') ||
      b.querySelector('a[href*="/link?url="], a[href*="mp.weixin.qq.com/s"], a[href*="/s?__biz="]')
    ) : null;
    addItem(b, a);
  }
  if (!out.length) {
    var as = document.querySelectorAll('a[href]');
    for (var j = 0; j < as.length && out.length < MAX; j++) {
      var l = as[j];
      var p = l.closest ? (l.closest('article.result-card') || l.closest('li') || l.parentElement) : l.parentElement;
      if (p && String(p.className || '').indexOf('result-card') >= 0) addIweixinItem(p);
      else addItem(p || l, l);
    }
  }
  return JSON.stringify(out);
})()`

// 用户可能复制的是整段文字 / 相对 /link?url=，统一归一成可提交的单条 https 链接
function normalizeLink(raw: any): string {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  if (/^\/link\?url=/i.test(s)) return 'https://www.sogou.com' + s
  const m = s.match(/https?:\/\/[^\s"'<>]+/i)
  return m ? m[0] : ''
}

// 搜狗签名链接在服务端必被人机验证拦住（2026-11-16 实测）；但搜索结果里本就有
// 用户已看到的标题 / 摘要 / 封面。随请求一起提交，只给服务端补「微信没抓到」的空字段。
function metaOfUrl(links: any[], url: string): any {
  const hit = (Array.isArray(links) ? links : []).filter((x) => x && x.url === url)[0]
  if (!hit) return null
  return {
    title: hit.title || '', description: hit.desc || '',
    image: hit.cover || '', siteName: hit.account || '', date: hit.date || '',
  }
}

// 跨页累积去重：桌面 webview 扫描与网页版服务端搜索共用同一份规则，
// 避免「同一篇文章在不同入口重复出现 / 同标题不同 token 算两条」。
function mergeLinks(old: any[], fresh: any[]): any[] {
  const seen: any = {}
  const merged: any[] = []
  ;(Array.isArray(old) ? old : []).forEach((x: any) => {
    const k = String(x && (x.url || x.title) || '')
    if (k && !seen[k]) { seen[k] = 1; merged.push(x) }
  })
  ;(Array.isArray(fresh) ? fresh : []).forEach((x: any) => {
    if (!x || !x.url || !x.title) return
    const k = String(x.url)
    const t = String(x.title || '')
    if (seen[k] || merged.some((y: any) => String(y.title || '') === t)) return
    seen[k] = 1; merged.push(x)
  })
  return merged.slice(0, MAX_LINKS)
}

export const SubscribeWechatFindPage = Page({
  name: 'subscribe-wechat-find',
  data: {
    msg: '', msgType: 'info',
    tType: 'group', tId: '',
    groups: [] as any[], channels: [] as any[],
    isElectron: false,
    webReady: false, webStatus: '', webNotice: '', currentUrl: WX_HOME,
    webZoom: 1, zoomAuto: true, frameLarge: false, webHidden: true,
    keyword: '',
    page: 1, maxPage: MAX_PAGE, pagingNote: '', pendingScan: false, scanTries: 0,
    links: [] as any[],
    linkUrl: '',
    parsed: null as any,
    parseNote: '', cardMd: '', sendMode: '',
    // 频道主动消息（官方 304023）只算「已排队等人工审核」，不等于送达：
    // 这里记下本次待核对的对象，页面给「核对该子频道是否已显示」按钮，避免只凭一句回执下结论。
    auditInfo: null as any, verifyBusy: false, verifyNote: '', verifyOk: false,
    scanning: false, parsing: false, sending: false,
    // 长说明统一收进「使用说明」弹窗，默认不占页面；唯一真源，初始就声明
    helpOpen: false,
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    const api: any = (window as any).botApi
    this.setData({ tType: t.pushTargetType, tId: t.pushTargetId, isElectron: !!(api && api.isElectron) })
    this.loadTargets()
    // webview 的 partition / src 必须在插入 DOM 之前设好，等容器渲染出来再挂
    setTimeout(() => this.mountWeb(), 100)
  },

  onUnload() {
    const off = (this as any).unlistenWxNotice
    if (typeof off === 'function') { try { off() } catch (e) { /* 通道已随窗口销毁 */ } }
    const rh = (this as any).resizeHandler
    if (rh && typeof window !== 'undefined' && window.removeEventListener) {
      try { window.removeEventListener('resize', rh) } catch (e) { /* 窗口已销毁 */ }
    }
    const wv = this.webview()
    try { if (wv && wv.parentNode) wv.parentNode.removeChild(wv) } catch (e) { /* 卸载时节点已销毁 */ }
  },

  async loadTargets() {
    const { groups, channels } = await loadTargetOptions()
    const patch: any = { groups, channels }
    if (!this.data.tId && groups.length === 1) patch.tId = groups[0].id
    this.setData(patch)
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },
  openHelp() { this.setData({ helpOpen: true }) },
  // 公众号订阅首页＝本页；「已订阅列表 + 文章源设置」保留为二级页，带上当前目标过去，
  // 不让用户重新选一遍群（也不删任何既有功能 / 路由）。
  openSubs() {
    go('/subscribe/wechat/subs?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId))
  },
  closeHelp() { this.setData({ helpOpen: false }) },

  webview(): any {
    return typeof document !== 'undefined' ? document.getElementById('wx-find-webview') : null
  },

  mountWeb() {
    const host = document.getElementById('wx-find-frame')
    if (!host || this.webview()) return
    const api: any = (window as any).botApi
    if (!api || !api.isElectron) {
      this.setData({ webStatus: '内嵌浏览器仅打包后的桌面客户端可用' })
      return
    }
    // 站外链接被主进程拦截时推一条提示；组件卸载时退订，不给旧实例发通知
    if (api.onWxNotice) {
      try {
        ;(this as any).unlistenWxNotice = api.onWxNotice((n: any) => {
          const text = String((n && n.text) || '内嵌页有链接被拦截')
          this.setData({ webNotice: text, webStatus: text })
          this.say(text, 'info')
        })
      } catch (e) { /* 旧客户端没有该通道，不假装收到通知 */ }
    }
    const wv: any = document.createElement('webview')
    wv.id = 'wx-find-webview'
    wv.setAttribute('partition', 'persist:wxsearch')
    wv.setAttribute('src', WX_HOME)
    wv.setAttribute('allowpopups', 'true')
    // 🚨 覆盖默认 botbuddy/Electron UA：搜狗 WAF 据此直接 403，正常 Chrome UA
    //    才与用户系统浏览器一致。webview 的 setUserAgent 会作用于该 guest 会话。
    try { wv.setUserAgent(WX_UA) } catch (e) { /* 旧客户端不支持则忽略 */ }
    wv.addEventListener('dom-ready', () => {
      let u = ''
      try { u = wv.getURL() } catch (e) { /* 拿不到就用默认值 */ }
      // 🚨 dom-ready 在空白页 / 验证页上也会触发，只代表「框架就绪」，不代表
      //    搜狗真的返回了内容。搜狗微信搜索自 2021 起逐步下线，实测首页与结果页
      //    对当前环境均返回空 body；文案必须诚实，别让用户以为「已加载=有结果」。
      this.setData({ webReady: true, currentUrl: u || WX_HOME, webStatus: '页面框架已就绪（内容由搜狗决定，可能为空 / 验证码 / 反爬；看不到结果请用「系统浏览器打开」或剪贴板链接）' })
      this.fitZoom(wv)
      // 搜索 / 翻页挂了 pendingScan：加载完自动只读扫描，不必人工再点按钮
      if (this.data.pendingScan) setTimeout(() => {
        if (this.data.pendingScan && !this.data.scanning) this.scanLinks()
      }, 350)
    })
    // 隐藏态可能 dom-ready 时序不同，再挂一次加载完成事件；pendingScan 保证只扫一次
    wv.addEventListener('did-finish-load', () => {
      if (this.data.pendingScan) setTimeout(() => {
        if (this.data.pendingScan && !this.data.scanning) this.scanLinks()
      }, 350)
    })
    wv.addEventListener('did-fail-load', (e: any) => {
      if (e && (e.isMainFrame === false || e.errorCode === -3)) return
      this.setData({ webStatus: '页面加载失败（错误码 ' + (e && e.errorCode) + '），可点「系统浏览器打开」。' })
    })
    wv.addEventListener('did-navigate', (e: any) => {
      const u = String((e && e.url) || '')
      if (u) this.setData({ currentUrl: u })
    })
    host.appendChild(wv)
    // 窗口 / 展开态改变宽度后重算自动适配；卸载时按同一函数引用退订
    const onResize = () => this.fitZoom()
    ;(this as any).resizeHandler = onResize
    if (typeof window !== 'undefined' && window.addEventListener) {
      try { window.addEventListener('resize', onResize) } catch (e) { /* 预览环境不注册 */ }
    }
  },

  // 自动适配：按容器宽度把搜狗约 1040px 的桌面版式收进可视区，消除横向滚动条。
  // 只在「自动」模式生效；用户手动缩放后不再覆盖其选择，点「适应宽度」可回来。
  // 客户端不支持 setZoomFactor 时什么都不做，也不假装已适配。
  fitZoom(wv?: any) {
    if (!this.data.zoomAuto) return
    const v: any = wv || this.webview()
    const host: any = typeof document !== 'undefined' ? document.getElementById('wx-find-frame') : null
    if (!v || typeof v.setZoomFactor !== 'function') return
    const w = Number(host && host.clientWidth) || 0
    if (!w) return
    const z = Math.min(1, Math.max(0.75, Math.round(((w - 12) / 1040) * 100) / 100))
    try { v.setZoomFactor(z) } catch (e) { return }
    this.setData({ webZoom: z })
  },

  fitWeb() {
    const wv: any = this.webview()
    if (!wv || typeof wv.setZoomFactor !== 'function') {
      this.say('当前客户端不支持内嵌页缩放，可点「展开」全宽查看', 'info')
      return
    }
    this.setData({ zoomAuto: true })
    this.fitZoom(wv)
  },

  zoomWeb(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const wv: any = this.webview()
    if (!wv || typeof wv.setZoomFactor !== 'function') {
      this.say('当前客户端不支持内嵌页缩放，可点「展开」全宽查看', 'info')
      return
    }
    let z = 1
    if (!ds.reset) {
      z = Math.min(1.6, Math.max(0.7, Math.round((Number(this.data.webZoom || 1) + Number(ds.step || 0)) * 10) / 10))
    }
    try { wv.setZoomFactor(z) } catch (err) { this.say('缩放失败：' + String(err), 'error'); return }
    // 手动缩放 / 还原都退出自动模式，避免下一次 resize 把用户选的比例改回去
    this.setData({ webZoom: z, zoomAuto: false })
  },

  toggleFrame() {
    this.setData({ frameLarge: !this.data.frameLarge })
    // 展开 / 收起后容器宽度变了，等布局稳定再按新宽度重算自动适配
    setTimeout(() => this.fitZoom(), 80)
  },

  hideCover(e: any) {
    try { if (e && e.currentTarget) e.currentTarget.style.display = 'none' } catch (err) { /* 封面加载失败就隐藏 */ }
  },

  // 显式 loadURL 不触发主进程 will-navigate，必须在渲染侧再过一次同一份白名单
  async goWx(url: string): Promise<boolean> {
    const u = String(url || '').trim()
    const api: any = (window as any).botApi
    let allowed = /^https:\/\/(?:[a-z0-9-]+\.)*(?:sogou\.com|weixin\.qq\.com)(?:\/|$)/i.test(u)
    if (api && api.wxCheckUrl) {
      try { allowed = !!(await api.wxCheckUrl(u)) } catch (e) { allowed = false }
    }
    if (!u || !allowed) { this.say('地址不在微信搜索白名单内，已拒绝加载：' + (u || '（空）'), 'error'); return false }
    const wv: any = this.webview()
    if (!wv || !wv.loadURL) { this.say('内嵌浏览器未就绪（仅打包后的桌面客户端可用）', 'error'); return false }
    try { wv.loadURL(u); this.setData({ currentUrl: u, webStatus: '正在打开…' }); return true }
    catch (e) { this.say('打开失败：' + String(e), 'error'); return false }
  },

  onKw(e: any) { this.setData({ keyword: e.target.value }) },
  onLinkInput(e: any) { this.setData({ linkUrl: e.target.value, parsed: null, cardMd: '', parseNote: '' }) },
  // 真源是微信搜索首页表单 action=/iweixin（单页返回全部结果，page 参数无效）；
  // legacy=true 时用旧格式兜底（新入口万一被反爬/改版，仍能退回旧结果页）。
  pageUrl(n: number, legacy?: boolean) {
    const kw = String(this.data.keyword || '').trim()
    const p = Math.min(MAX_PAGE, Math.max(1, Number(n) || 1))
    if (legacy) return WX_SEARCH_LEGACY + encodeURIComponent(kw) + '&page=' + p + '&ie=utf8'
    return WX_SEARCH_IWEXIN + encodeURIComponent(kw) + '&s_from=result_up'
  },

  // dom-ready 万一没触发（隐藏 webview 的时序差异），1.2s 后兜底扫一次；
  // 两条路径共用 pendingScan，只会真正扫一次，不会重复刷列表。
  scheduleScan() {
    setTimeout(() => { if (this.data.pendingScan && !this.data.scanning) this.scanLinks() }, 1200)
  },

  // 页面还没就绪时保留 pendingScan 做有限重试（最多 2 次）：不把「空结果」
  // 误判成搜狗没有文章，也不无限重试刷页面。
  retryOrFinish(note: string): boolean {
    const tries = Number(this.data.scanTries || 0) + 1
    if (this.data.pendingScan && tries <= 2) {
      this.setData({ scanning: false, scanTries: tries })
      this.say(note + '（页面还在加载，将自动重试）', 'info')
      this.scheduleScan()
      return true
    }
    this.setData({ scanning: false, pendingScan: false, scanTries: 0 })
    return false
  },

  // 网页版工作台（isElectron=false）没有 webview，改用服务端只读搜索。
  // 返回的卡片形状与 SCAN_SCRIPT 完全一致，下面「选用 / 解析并发送」链路零改动。
  async webSearch(page: number, keepOld: boolean) {
    const kw = String(this.data.keyword || '').trim()
    if (!kw) { this.say('请填写要搜索的关键词', 'error'); return }
    this.setData({ scanning: true, pagingNote: '服务端正在搜索第 ' + page + ' 页…' })
    let r: any
    try { r = await call('linkparser/wxSearch', { keyword: kw, page }) }
    catch (e) { r = null; this.say('搜索请求失败：' + String(e), 'error') }
    if (!r || !r.ok) {
      this.setData({ scanning: false, pagingNote: '' })
      this.say('搜索失败：' + ((r && r.message) || '服务暂时不可用'), 'error')
      return
    }
    const data: any = r.data || {}
    const old = keepOld && Array.isArray(this.data.links) ? this.data.links : []
    const fresh = (Array.isArray(data.items) ? data.items : []).slice(0, 20)
    const links = mergeLinks(old, fresh)
    const p = Math.min(MAX_PAGE, Math.max(1, Number(data.page) || page))
    const maxPage = Math.min(MAX_PAGE, Math.max(1, Number(data.maxPage) || MAX_PAGE))
    const note = data.note ? String(data.note) : ''
    this.setData({
      scanning: false, links, page: p, maxPage,
      currentUrl: String(data.currentUrl || ''),
      pagingNote: (String(data.total || '') ? String(data.total) + ' · ' : '') + '第 ' + p + ' / ' + maxPage + ' 页',
      webStatus: '网页版：结果由服务端只读搜索获取（无需内嵌浏览器）',
    })
    this.say(fresh.length
      ? ('服务端读到 ' + fresh.length + ' 篇，' + (keepOld ? ('新增 ' + (links.length - old.length) + ' 篇，累计 ') : '') + links.length + ' 篇；点「选用」或「解析并发送」')
      : (note || '本页没有识别到文章条目，请换关键词或稍后重试；若服务端也读不到，搜狗微信搜索可能已下线，请改用「从剪贴板读取链接」'), fresh.length ? 'success' : 'info')
  },

  // 服务端只读搜索（带搜狗 cookie 预热 + 正常 Chrome UA + 本机真实网络出口）。
  // 桌面端 2026-11-26 起优先走这条：真机证实 webview 的 botbuddy-desktop/Electron
  // UA + 独立分区（无 SNUID/SUID）在搜狗结果页被 WAF 403，而系统浏览器同网络能搜到；
  // 服务端搜索跑在本机 Node、用正常 UA 与 cookie，能让「搜文章」真正出结果。
  // 返回 true=已渲染结果（调用方直接 return）；false=服务端拿不到，走 webview 兜底。
  async searchViaServer(page: number, keepOld: boolean) {
    const kw = String(this.data.keyword || '').trim()
    if (!kw) return false
    this.setData({ scanning: true, pagingNote: '服务端正在搜索第 ' + page + ' 页…' })
    // 🚨 搜狗对「裸 Node 请求」和「真实浏览器会话」区别对待：把本应用 wxsearch
    //    webview 分区里已有的搜狗 cookie 交给本机服务端，等于复用同一会话出口。
    let cookie = ''
    const api: any = (window as any).botApi
    if (api && typeof api.wxGetCookies === 'function') {
      try { cookie = String((await api.wxGetCookies()) || '') } catch (e) { cookie = '' }
    }
    let r: any
    try { r = await call('linkparser/wxSearch', { keyword: kw, page, cookie }) }
    catch (e) { r = null }
    if (!r || !r.ok || !Array.isArray(r.data && r.data.items) || !r.data.items.length) {
      this.setData({ scanning: false, pagingNote: '' })
      return false
    }
    const data: any = r.data
    const old = keepOld && Array.isArray(this.data.links) ? this.data.links : []
    const fresh = data.items.slice(0, 20)
    const links = mergeLinks(old, fresh)
    const p = Math.min(MAX_PAGE, Math.max(1, Number(data.page) || page))
    const maxPage = Math.min(MAX_PAGE, Math.max(1, Number(data.maxPage) || MAX_PAGE))
    this.setData({
      scanning: false, links, page: p, maxPage, pendingScan: false,
      currentUrl: String(data.currentUrl || ''),
      pagingNote: (String(data.total || '') ? String(data.total) + ' · ' : '') + '第 ' + p + ' / ' + maxPage + ' 页',
      webStatus: '结果由服务端只读搜索获取（正常 UA + cookie，无需内嵌浏览器）',
    })
    this.say('服务端读到 ' + fresh.length + ' 篇，' + (keepOld ? ('新增 ' + (links.length - old.length) + ' 篇，累计 ') : '') + links.length + ' 篇；点「选用」或「解析并发送」', 'success')
    return true
  },

  async doSearch() {
    const kw = String(this.data.keyword || '').trim()
    if (!kw) { this.say('请填写要搜索的关键词', 'error'); return }
    if (!this.data.isElectron) {
      this.setData({ page: 1, maxPage: MAX_PAGE, links: [], pagingNote: '', pendingScan: false })
      await this.webSearch(1, false)
      return
    }
    // 桌面端：服务端优先（本机出口 + cookie + UA），失败才回退 webview 扫描。
    this.setData({ page: 1, maxPage: MAX_PAGE, links: [], pagingNote: '', pendingScan: false })
    if (await this.searchViaServer(1, false)) return
    this.setData({ pagingNote: '正在加载第 1 页…', pendingScan: true, scanTries: 0, legacyTried: false })
    const ok = await this.goWx(this.pageUrl(1, false))
    if (!ok) { this.setData({ pendingScan: false, pagingNote: '' }); return }
    this.scheduleScan()
  },

  async openPage(n: number, url?: string) {
    const p = Math.min(MAX_PAGE, Math.max(1, Number(n) || 1))
    const u = String(url || '').trim() || this.pageUrl(p)
    this.setData({ pendingScan: true, scanTries: 0, pagingNote: '正在加载第 ' + p + ' 页…' })
    const ok = await this.goWx(u)
    if (!ok) { this.setData({ pendingScan: false, pagingNote: '' }); return }
    this.setData({ page: p })
    this.scheduleScan()
  },

  async prevPage() {
    const cur = Number(this.data.page || 1)
    if (cur <= 1) { this.say('已经是第 1 页', 'info'); return }
    if (!this.data.isElectron) { await this.webSearch(cur - 1, true); return }
    // 若当前列表来自服务端（上一页走的服务端），继续用服务端翻页保持一致
    if (/服务端只读搜索/.test(String(this.data.webStatus || '')) && await this.searchViaServer(cur - 1, true)) return
    await this.openPage(cur - 1)
  },

  async nextPage() {
    const cur = Number(this.data.page || 1)
    const max = Math.min(MAX_PAGE, Math.max(1, Number(this.data.maxPage) || MAX_PAGE))
    if (cur >= max) { this.say('已经是最后一页（搜狗最多提供 ' + max + ' 页）', 'info'); return }
    if (!this.data.isElectron) { await this.webSearch(cur + 1, true); return }
    // 当前列表来自服务端时优先服务端翻页，失败再落回 webview。
    if (/服务端只读搜索/.test(String(this.data.webStatus || '')) && await this.searchViaServer(cur + 1, true)) return
    // 优先用页面自带的「下一页」真实链接；若它指向的页码不是 cur+1，说明 DOM
    // 还是上一页的旧数据，不采信，回退到自己拼的 &page=N。
    const pg: any = await this.readPaging()
    let nextUrl = pg && pg.nextUrl ? String(pg.nextUrl) : ''
    const m = nextUrl.match(/[?&]page=(\d+)/)
    if (m && Number(m[1]) !== cur + 1) nextUrl = ''
    await this.openPage(cur + 1, nextUrl)
  },

  // 只读分页探测：从页面自己的分页条取真实链接与上限，不猜参数、不点击
  async readPaging() {
    const wv: any = this.webview()
    if (!wv || !wv.executeJavaScript) return null
    try {
      const raw = await wv.executeJavaScript(PAGE_SCRIPT)
      const o: any = JSON.parse(String(raw || '{}'))
      if (!o || typeof o !== 'object') return null
      const max = Math.min(MAX_PAGE, Math.max(1, Number(o.max) || MAX_PAGE))
      const total = String(o.total || '')
      this.setData({ maxPage: max, pagingNote: (total ? total + ' · ' : '') + '当前第 ' + (Number(this.data.page) || 1) + ' / ' + max + ' 页' })
      return o
    } catch (e) { return null }
  },

  toggleWeb() {
    this.setData({ webHidden: !this.data.webHidden, frameLarge: false })
    setTimeout(() => this.fitZoom(), 80)
  },

  clearLinks() {
    this.setData({ links: [], pagingNote: '列表已清空，可重新搜索或翻页' })
  },

  goHome() { this.setData({ pendingScan: false }); this.goWx(WX_HOME) },
  reloadWeb() { const wv: any = this.webview(); if (wv && wv.reload) wv.reload() },
  backWeb() { const wv: any = this.webview(); if (wv && wv.canGoBack && wv.canGoBack() && wv.goBack) wv.goBack() },
  openSystem() {
    let url = this.data.currentUrl || WX_HOME
    try { const wv: any = this.webview(); url = (wv && wv.getURL && wv.getURL()) || url } catch (e) { /* 用当前结果页地址 */ }
    const api: any = (window as any).botApi
    if (api && api.wxOpenExternal) {
      const r: any = api.wxOpenExternal(url)
      if (r && r.ok === false) { this.say('打开失败：' + String(r.reason || '地址不在允许名单内'), 'error'); return }
    } else if (typeof window !== 'undefined') window.open(url, '_blank')
    this.say('已在系统浏览器打开当前页面（这是唯一会离开软件的入口）', 'info')
  },

  // 只读扫描内嵌页已显示出来的文章（不点击、不改页面）
  async scanLinks() {
    if (!this.data.isElectron) {
      // 网页版没有 webview：按钮改为「用服务端重读当前页」，而不是报「内嵌浏览器未就绪」
      await this.webSearch(Number(this.data.page || 1), true)
      return
    }
    const wv: any = this.webview()
    if (!wv || !wv.executeJavaScript) {
      this.setData({ pendingScan: false })
      this.say('内嵌浏览器未就绪（仅桌面客户端可用）：可直接把链接粘贴到下方输入框。', 'error')
      return
    }
    this.setData({ scanning: true })
    try {
      const raw = await wv.executeJavaScript(SCAN_SCRIPT)
      let arr: any[] = []
      try { arr = JSON.parse(String(raw || '[]')) } catch (e) { arr = [] }
      const fresh = (Array.isArray(arr) ? arr : []).filter((x: any) => x && x.url && x.title).slice(0, 20)
      // 跨页累积：按 url 去重，同标题不同加密 token 也只留一条；老条目保持原顺序
      const old = Array.isArray(this.data.links) ? this.data.links : []
      const links = mergeLinks(old, fresh)
      const added = links.length - old.length
      // retryOrFinish 返回 true = 还要继续重试（直接 return）；false = 重试已耗尽。
      if (!fresh.length && this.retryOrFinish('本页暂时没读到文章')) return
      // 重试耗尽仍 0 结果：新入口若还没回退过旧格式，自动试一次旧结果页 URL。
      if (!fresh.length && !this.data.legacyTried) {
        this.setData({ legacyTried: true, pendingScan: true, scanTries: 0, pagingNote: '新入口无结果，正在回退旧结果页…' })
        await this.goWx(this.pageUrl(Number(this.data.page || 1), true))
        this.scheduleScan()
        return
      }
      if (!fresh.length) {
        // 🚨 两条入口都空时必须清掉扫描中标志，否则「读取本页文章链接」永远禁用。
        this.setData({ scanning: false, pendingScan: false, scanTries: 0 })
        this.say('新入口与旧结果页都读不到文章：搜狗可能触发反爬，请用系统浏览器搜到文章后「从剪贴板读取链接」', 'info')
        return
      }
      this.setData({ scanning: false, links, pendingScan: false, scanTries: 0 })
      await this.readPaging()
      this.say(fresh.length
        ? ('本页读到 ' + fresh.length + ' 篇，新增 ' + added + ' 篇，累计 ' + links.length + ' 篇；点「选用」或「解析并发送」')
        : '本页没有识别到文章条目：若页面空白 / 验证码，请改用系统浏览器搜索后「从剪贴板读取链接」', fresh.length ? 'success' : 'info')
    } catch (e) {
      if (!this.retryOrFinish('读取本页文章失败：' + String(e))) {
        this.say('读取本页文章失败：' + String(e) + '（可改用「从剪贴板读取」）', 'error')
      }
    }
  },

  pickLink(e: any) {
    const ds = e.currentTarget.dataset || {}
    this.setData({ linkUrl: String(ds.url || ''), parsed: null, cardMd: '', parseNote: '' })
    this.say('已选用：' + (String(ds.title || '') || '（无标题）') + '，可点「解析」或「解析并发送」', 'success')
  },

  async copyLink(e: any) {
    const u = normalizeLink((e.currentTarget.dataset || {}).url)
    if (!u) return
    wx.setClipboardData({
      data: u,
      success: () => this.say('链接已复制到剪贴板', 'success'),
      fail: () => this.say('复制失败：请手动选中下方输入框里的链接', 'error'),
    })
  },

  // 用户主动复制才读剪贴板；不轮询、不自动后台读取
  async fromClipboard() {
    const api: any = (window as any).botApi
    let raw = ''
    if (api && api.readClipboard) raw = String((await api.readClipboard()) || '')
    else { try { raw = String((await navigator.clipboard.readText()) || '') } catch (e) { raw = '' } }
    const u = normalizeLink(raw)
    if (!u) { this.say('剪贴板里没识别到链接：请在搜狗页面点「复制链接地址」，或直接粘贴到输入框', 'error'); return }
    this.setData({ linkUrl: u, parsed: null, cardMd: '', parseNote: '' })
    this.say('已取到链接，可点「解析」或「解析并发送」', 'success')
  },

  pickTargetType(e: any) {
    // 换推送目标就把上一轮的「待核对」清掉：审核单属于上一个子频道，留着会误导核对
    this.setData({ tType: e.currentTarget.dataset.t, tId: '', auditInfo: null, verifyNote: '', verifyOk: false })
  },
  pickTarget(e: any) {
    const id = e.target.value
    setLastTarget({ pushTargetType: this.data.tType as any, pushTargetId: id, label: '' })
    this.setData({ tId: id, auditInfo: null, verifyNote: '', verifyOk: false })
  },

  async doParse() {
    const url = normalizeLink(this.data.linkUrl)
    if (!url) { this.say('请先选用一条链接，或粘贴微信文章链接', 'error'); return }
    this.setData({ parsing: true, parsed: null, cardMd: '', parseNote: '' })
    const r: any = await call('linkparser/parse', {
      url, groupId: this.data.tType === 'group' ? this.data.tId : '',
      meta: metaOfUrl(this.data.links, url) || undefined,
    })
    this.setData({ parsing: false })
    if (!r || !r.ok) { this.say('解析失败：' + ((r && r.message) || '未知错误'), 'error'); return }
    const d = r.data || {}
    if (d.allowed === false) { this.say('已拦截：' + (d.reason || '未通过过滤规则'), 'error'); return }
    const note = d.wxMetaUsed
      ? ('⚠️ 微信原文被人机验证拦住，卡片已用搜狗结果里的' + ((d.metaFields || []).join(' / ') || '真实字段') + '（来源已标注）')
      : (d.ogOk === false
        ? ('⚠️ ' + (d.ogNote || '该页面未提供摘要，标题 / 描述为空是如实结果'))
        : (d.wxResolved ? '已把搜狗跳转还原成微信原文链接，解析成功' : '解析成功'))
    this.setData({
      parsed: d,
      cardMd: String(d.cardMarkdown || d.message || ''),
      parseNote: note,
    })
    this.say(d.ogOk === false ? '解析完成，但没有取到可用摘要（正文留空，不是解析失败）' : '解析成功', d.ogOk === false ? 'info' : 'success')
  },

  // 列表里的「解析并发送」直接带 data-url；底部的按钮用输入框里的链接。
  // 🚨 事件方法只接 (e) 单参数，dataset 走 data-*，绝不写成双参数形式。
  async doSend(e?: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : null
    const url = normalizeLink(ds && ds.url ? ds.url : this.data.linkUrl)
    if (!url) { this.say('请先选用一条链接，或粘贴微信文章链接', 'error'); return }
    if (!this.data.tId) { this.say('请先选择推送目标（群 / 子频道）', 'error'); return }
    if (this.data.sending) return
    this.setData({ sending: true, sendMode: '', linkUrl: url })
    // 这一步串了两段：服务端还原搜狗跳转 / 抓微信原文，再真发一次；常见 5~20 秒。
    // 文案说明耗时来源，避免用户以为卡死（旧文案只有一句「正在解析并发送...」）。
    const r: any = await callAuto('linkparser/sendArticleCard', {
      url,
      targetType: this.data.tType,
      groupId: this.data.tType === 'group' ? this.data.tId : '',
      channelId: this.data.tType === 'channel' ? this.data.tId : '',
      meta: metaOfUrl(this.data.links, url) || undefined,
    }, '正在解析并发送…（抓取微信原文 + 发送，通常 5–20 秒）')
    const md = (r && r.data && r.data.md) || ''
    const audit = !!(r && r.ok && r.data && r.data.audit === true)
    this.setData({
      sending: false,
      sendMode: (r && r.ok && r.data && !audit && r.data.mode) || '',
      cardMd: md || this.data.cardMd,
      auditInfo: audit
        ? {
          channelId: this.data.tId,
          title: String((r.data.article && r.data.article.title) || '') || this.data.parsed?.title || '',
          auditId: String(r.data.auditId || ''),
          at: new Date().toISOString(),
        }
        : null,
      verifyNote: '', verifyOk: false,
    })
    if (audit) {
      // 🚨 官方 304023 = PUSH_MSG_ASYNC_OK「推送消息异步调用成功，等待人工审核」。
      //    文字子频道的主动消息在人工审核通过前**不会出现**在子频道里，机器人也查不到进度。
      //    这里按「未送达」报，不能写成"已发送/已提交"让人干等。
      //    ⚠️ 这与公域/私域无关：私域机器人在**文字**子频道发主动消息同样要过审核；
      //       论坛子频道已由服务端自动走发帖接口（PUT /threads），不会再拿到 304023。
      this.say((r.message || '未送达子频道：官方 304023 等待人工审核') +
        '。文字子频道的主动消息需经平台人工审核，机器人无法查询进度或加急；' +
        '要立刻可见：① 改发到群 / 单聊（一般即时到达）② 在文字子频道里 @机器人 说话触发被动回复 ③ 改选论坛子频道（会自动发帖，通常即时可见）', 'error')
    } else if (r && r.ok) {
      this.say((r.message || '已发送') + (r.data && r.data.note ? '（' + r.data.note + '）' : ''), 'success')
    } else {
      this.say('发送失败：' + ((r && r.message) || '未知错误') + (md ? '（正文已放到下方，可复制手动发）' : ''), 'error')
    }
  },

  // 核对频道：真去拉该子频道最近 50 条消息，按标题找这条有没有真的出现。
  // 查不到就如实说「最近 N 条里没有」，不写"发送失败"（可能还在审核队列里）。
  async verifyChannel() {
    const info = this.data.auditInfo
    if (!info || !info.channelId || !info.title) { this.say('没有可核对的频道消息（或没取到标题）', 'error'); return }
    if (this.data.verifyBusy) return
    this.setData({ verifyBusy: true, verifyNote: '' })
    const r: any = await callAuto('linkparser/channelVerify', {
      channelId: info.channelId, title: info.title,
    }, '正在核对子频道最近消息…')
    const okFound = !!(r && r.ok && r.data && r.data.found)
    this.setData({
      verifyBusy: false,
      verifyOk: okFound,
      verifyNote: r && r.ok
        ? String(r.message || '') + (r.data ? '（已扫 ' + r.data.scanned + ' 条，核对标题：' + r.data.needle + '）' : '')
        : ('核对失败：' + ((r && r.message) || '未知错误')),
    })
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const options = d.tType === 'group' ? d.groups : d.channels
    const tLabel = targetLabelOf({ pushTargetType: d.tType, pushTargetId: d.tId }, { groups: d.groups, channels: d.channels })
    const p = d.parsed

    return (
      <div className="page-subscribe-wechat-find">
        <div className="wxf-page-head">
          <h2><Ico icon="search" size={18} />公众号订阅 · 搜文章 / 解析 / 发送</h2>
          <div className="wxf-head-actions">
            <button className="btn ghost" onClick={ctx.openSubs}><Ico icon="news" size={14} />订阅管理 · 文章源</button>
            <button className="btn ghost" onClick={ctx.openHelp}><Ico icon="infoCircle" size={14} />使用说明</button>
          </div>
        </div>
        <BriefNote tone="info">
          <span className="subnav-hint-line">公众号订阅首页：搜到微信文章 → 解析 → 以图文卡片发到群 / 子频道，粘贴文章链接即可开始。</span>
          <span className="subnav-hint-line">已订阅的公众号与文章源在右上「订阅管理」；用法细节见右上「使用说明」。</span>
        </BriefNote>
        <SubNav active="/subscribe/wechat">

        {d.msg && (
          <div className={'psh-msg ' + (d.msgType === 'error' ? 'is-err' : (d.msgType === 'success' ? 'is-ok' : ''))}>
            <span className="psh-msg-text">{d.msg}</span>
            <button className="link psh-msg-close" onClick={ctx.clearMsg}>关闭</button>
          </div>
        )}

        {/* ① 发送目标 */}
        <div className="wxf-card">
          <div className="wxf-head">
            <div className="wxf-title">发送目标</div>
            <div className="wxf-status">当前：{tLabel}</div>
          </div>
          <div className="psh-grid">
            <div className="psh-row">
              <label>目标类型</label>
              <div className="psh-control">
                <div className="psh-chips">
                  <button className={'psh-chip ' + (d.tType === 'group' ? 'is-on' : '')} data-t="group" onClick={ctx.pickTargetType}>群</button>
                  <button className={'psh-chip ' + (d.tType === 'channel' ? 'is-on' : '')} data-t="channel" onClick={ctx.pickTargetType}>子频道</button>
                </div>
              </div>
            </div>
            <div className="psh-row">
              <label>具体目标</label>
              <div className="psh-control">
                <select className="input" value={d.tId} onChange={ctx.pickTarget}>
                  <option value="">请选择{d.tType === 'group' ? '群' : '子频道'}</option>
                  {options.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </div>
            </div>
          </div>
          {/* 选「子频道」前就把平台限制说清楚：主动消息一律进人工审核，别等发完再猜为什么没显示 */}
          {d.tType === 'channel' && (
            <div className="wxf-status" style={{ marginTop: 8 }}>
              注意：子频道的机器人主动消息由平台人工审核（官方 304023），审核通过前频道里看不到，
              机器人也查不到进度；要立刻可见请改选「群」，或在子频道里 @机器人 触发被动回复。
            </div>
          )}
        </div>

        {/* ② 内嵌搜狗微信搜索 */}
        <div className="wxf-card">
          <div className="wxf-head">
            <div className="wxf-title">搜狗微信搜索（内嵌）</div>
            <div className="wxf-tools">
              {/* 网页版没有 Electron webview：隐藏全部纯内嵌控件，避免点了没反应 */}
              {d.isElectron && (
                <>
                  <button className="btn ghost" onClick={ctx.goHome}>首页</button>
                  <button className="btn ghost" onClick={ctx.backWeb}>后退</button>
                  <button className="btn ghost" onClick={ctx.reloadWeb}>刷新</button>
                  <button className="btn ghost" onClick={ctx.toggleWeb}>{d.webHidden ? '显示内嵌页' : '隐藏内嵌页'}</button>
                  <button className="btn ghost" onClick={ctx.toggleFrame}>{d.frameLarge ? '收起' : '展开'}</button>
                  <div className="wxf-zoom">
                    <button className="btn ghost" data-step="-0.1" onClick={ctx.zoomWeb}>缩小</button>
                    <span className="wxf-zoom-label">{Math.round(d.webZoom * 100) + '%'}</span>
                    <button className="btn ghost" data-step="0.1" onClick={ctx.zoomWeb}>放大</button>
                    <button className="btn ghost" data-reset="1" onClick={ctx.zoomWeb}>还原</button>
                    <button className="btn ghost" data-fit="1" onClick={ctx.fitWeb}>适应宽度</button>
                    <span className="wxf-zoom-mode">{d.zoomAuto ? '自动' : '手动'}</span>
                  </div>
                </>
              )}
              <button className="btn ghost" onClick={ctx.openSystem}>系统浏览器打开</button>
            </div>
          </div>
          <div className="psh-grid">
            <div className="psh-row">
              <label>搜索关键词</label>
              <div className="psh-control">
                <div className="psh-inline">
                  <input className="input" value={d.keyword} onChange={ctx.onKw} placeholder="如：祝桥 / 花园养护" />
                  <button className="btn" onClick={ctx.doSearch}>搜文章</button>
                </div>
              </div>
            </div>
            <div className="psh-row">
              <label>页面链接</label>
              <div className="psh-control">
                <div className="wxf-status">{d.currentUrl}</div>
              </div>
            </div>
          </div>
          <div className="wxf-status" style={{ marginTop: 8 }}>
            {d.webStatus || (d.isElectron ? '内嵌页加载中…' : '网页版由服务端只读搜索，填关键词点「搜文章」即可。')}
          </div>
          {d.isElectron ? (
            <div className={'wxf-frame' + (d.frameLarge ? ' is-expanded' : '') + (d.webHidden && !d.frameLarge ? ' is-hidden' : '')} id="wx-find-frame">
              {d.frameLarge && (
                <div className="wxf-float-bar">
                  <span className="wxf-status" title={d.webNotice || d.webStatus}>{d.webNotice || d.webStatus || '内嵌页已展开，点「收起」回到页面'}</span>
                  <button className="btn ghost" onClick={ctx.toggleFrame}>收起</button>
                </div>
              )}
            </div>
          ) : (
            <div className="wxf-fallback">网页版工作台不加载 Electron 内嵌页；「搜文章 / 翻页 / 读取本页文章链接」已改走服务端只读搜索，结果同样能选用、解析、发送。需要人工核对搜狗页面时点「系统浏览器打开」。</div>
          )}
          <div className="psh-actions">
            <button className="btn" onClick={ctx.scanLinks} disabled={!!d.scanning}>
              {d.scanning ? '读取中…' : (d.isElectron ? '读取本页文章链接' : '重读本页文章链接')}
            </button>
            <button className="btn ghost" onClick={ctx.fromClipboard}>从剪贴板读取链接</button>
          </div>
        </div>

        {/* ③ 本页识别到的文章：标题 / 摘要 / 来源日期 / 封面 */}
        <div className="wxf-card">
          <div className="wxf-head">
            <div className="wxf-title">已获取文章（{d.links.length}）</div>
            <div className="wxf-status">翻页会继续累积，按链接 / 标题去重，最多 {MAX_LINKS} 条</div>
          </div>
          <div className="wxf-pager">
            <button className="btn ghost" onClick={ctx.prevPage} disabled={Number(d.page) <= 1}>← 上一页</button>
            <span className="wxf-pager-now">第 {d.page} / {d.maxPage} 页</span>
            <button className="btn" onClick={ctx.nextPage} disabled={Number(d.page) >= Number(d.maxPage)}>下一页 →</button>
            <span className="wxf-status">{d.pagingNote}</span>
            <button className="link" onClick={ctx.clearLinks}>清空列表</button>
          </div>
          {d.links.length === 0 && <div className="wxf-status">还没读到文章：填关键词点「搜文章」会自动读取。若内嵌页和系统浏览器都是空白，多半是搜狗微信搜索已下线 / 触发反爬，本工具无法取回内容——请直接在微信或系统浏览器里搜到文章，复制链接后用下方「从剪贴板读取链接」→「解析并发送」，这条链路不依赖搜狗搜索页。</div>}
          <div className="wxf-links">
            {d.links.map((x: any) => (
              <div key={x.url} className="wxf-link">
                <div className="wxf-link-main">
                  <div className="wxf-link-title">{x.title || '（该条没有可见标题）'}</div>
                  <div className="wxf-link-desc">{x.desc || '（搜狗未提供摘要，解析后会尝试从微信正文取）'}</div>
                  <div className="wxf-link-meta">
                    {!!x.account && <span>{x.account}</span>}
                    {!!x.date && <span>{x.date}</span>}
                    <span className="wxf-link-host" title={x.url}>{x.host || '文章链接'}</span>
                  </div>
                </div>
                {x.cover
                  ? <img className="wxf-link-cover" src={x.cover} alt="" onError={ctx.hideCover} />
                  : <div className="wxf-link-cover wxf-link-cover-empty">无封面</div>}
                <div className="wxf-link-ops">
                  <button className="link" data-url={x.url} data-title={x.title} onClick={ctx.pickLink}>选用</button>
                  <button className="link" data-url={x.url} onClick={ctx.copyLink}>复制链接</button>
                  <button className="link" data-url={x.url} data-title={x.title} onClick={ctx.doSend}>解析并发送</button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ④ 链接解析与发送 */}
        <div className="wxf-card">
          <div className="wxf-head">
            <div className="wxf-title">解析并发送</div>
          </div>
          <div className="psh-row">
            <label>文章链接</label>
            <div className="psh-control">
              <input className="input" value={d.linkUrl} onChange={ctx.onLinkInput} placeholder="https://mp.weixin.qq.com/s?... 或搜狗文章结果链接" />
            </div>
          </div>
          <div className="psh-actions">
            <button className="btn ghost" onClick={ctx.doParse} disabled={!!d.parsing}>
              {d.parsing ? '解析中…' : '解析'}
            </button>
            <button className="btn" onClick={ctx.doSend} disabled={!!d.sending}>
              {d.sending ? '发送中…' : '解析并发送'}
            </button>
          </div>

          {d.parseNote && <div className="wxf-status" style={{ marginTop: 10 }}>{d.parseNote}</div>}

          {/* 频道主动消息 304023：平台只收下排队等人工审核，审核通过前频道里看不到。
              这里把「未送达」讲清楚，并给一个真查消息列表的核对按钮，不靠回执下结论。 */}
          {!!d.auditInfo && (
            <div className="wxf-audit">
              <div className="wxf-audit-head">
                <b>未送达子频道 · 等待人工审核</b>
                <span className="wxf-audit-code">官方 304023 PUSH_MSG_ASYNC_OK</span>
              </div>
              <div className="wxf-audit-body">
                平台已收下这条消息（审核单号 {d.auditInfo.auditId || '未返回'}），但文字子频道的机器人主动消息必须经平台人工审核，
                审核通过前子频道里不会出现，机器人也查不到进度或加急——所以「回执已提交」不等于「频道里能看到」。
                这与公域 / 私域无关：私域机器人在文字子频道发主动消息同样要审核。
                要立刻可见：① 改发到群 / 单聊；② 在文字子频道里 @机器人 说话（被动回复不经审核）；③ 改选论坛子频道（服务端自动发帖，通常即时可见）。
              </div>
              <div className="wxf-audit-ops">
                <button className="btn ghost" onClick={ctx.verifyChannel} disabled={!!d.verifyBusy}>
                  {d.verifyBusy ? '正在核对…' : '核对该子频道是否已显示'}
                </button>
                <span className="wxf-status">真去读该子频道最近 50 条消息，按标题找这一条</span>
              </div>
              {!!d.verifyNote && (
                <div className={'wxf-status' + (d.verifyOk ? ' is-ok' : '')} style={{ marginTop: 6 }}>{d.verifyNote}</div>
              )}
            </div>
          )}

          {!!p && (
            <div className="wxf-grid" style={{ marginTop: 12 }}>
              <div className="wxf-kv"><span>标题</span><div>{p.title || '（微信未提供，如实留空）'}</div></div>
              <div className="wxf-kv"><span>公众号 / 作者</span><div>{p.siteName || p.author || '—'}</div></div>
              <div className="wxf-kv"><span>摘要</span><div>{p.description || '（微信未提供，如实留空）'}</div></div>
              <div className="wxf-kv"><span>原文链接</span><div className="wxf-link-url">{p.url || '—'}</div></div>
              <div className="wxf-kv"><span>摘要状态</span><div>{p.ogOk === false ? '未取到（不伪造内容）' : '已取到'}</div></div>
              <div className="wxf-kv"><span>最近一次发送</span><div>{d.auditInfo ? '未送达 · 频道待人工审核（官方 304023）' : (d.sendMode ? ('成功 · ' + d.sendMode) : '尚未发送')}</div></div>
            </div>
          )}
          {d.cardMd && (
            <div style={{ marginTop: 12 }}>
              <div className="wxf-title" style={{ fontSize: 13 }}>将发送的卡片正文</div>
              <pre className="pre wxf-pre">{d.cardMd}</pre>
            </div>
          )}
        </div>

        {/* 长说明统一收进这一个弹窗：默认不占页面；遮罩 / 关闭 / 知道了 都能关，
            点弹窗内容本身不关闭（stopPropagation）。*/}
        {d.helpOpen && (
          <div className="modal-mask" onClick={ctx.closeHelp}>
            <div className="modal wxf-help" onClick={(e: any) => e.stopPropagation()}>
              <div className="wxf-help-head">
                <b>使用说明 · 微信文章搜到 / 解析 / 发送</b>
                <button className="link" onClick={ctx.closeHelp}>关闭 ×</button>
              </div>
              <div className="wxf-help-body">
                <div className="wxf-help-sec">
                  <div className="wxf-help-t">1 · 三步完成</div>
                  <ol>
                    <li>填关键词点「搜文章」，结果会自动读成下方卡片；点「下一页 →」继续累积，按链接 / 标题去重，最多 {MAX_LINKS} 条。</li>
                    <li>在卡片上点「选用」把链接填到下方，或直接点「解析并发送」。</li>
                    <li>选好群 / 子频道，服务端还原搜狗跳转为微信原文地址、真抓一次元数据，最后以图文卡片（带「▶ 查看全文」按钮）发到目标。这一步不需要「自建文章服务」。</li>
                  </ol>
                </div>
                <div className="wxf-help-sec">
                  <div className="wxf-help-t">2 · 为什么看不到内嵌浏览器</div>
                  <p>内嵌页默认隐藏但在后台保持加载（隐藏不等于删除）：结果页的 cookie 与反爬都由这个真实浏览器会话承担，删掉它抓取链就断了。搜索与翻页会自动只读扫描结果；要看原文或复制链接时点「显示内嵌页」。</p>
                  <p>显示后铺满整个框、框高随窗口自适应，宽度不够会自动适配；也可「展开」全宽查看，或用缩小 / 放大 / 还原 / 适应宽度调整比例。</p>
                </div>
                <div className="wxf-help-sec">
                  <div className="wxf-help-t">3 · 链接与白名单</div>
                  <p>白名单内的文章链接留在软件内打开，点开文章会留在软件内；站外链接会被拦截并提示，需要时再点「系统浏览器打开」，那是唯一会离开软件的入口。</p>
                  <p>链接可以是搜狗 /link 跳转，也可以是 mp.weixin.qq.com 原文；也能点「复制链接」或「从剪贴板读取链接」。发送时按当前激活机器人的凭据下发，未选目标不会发消息。</p>
                </div>
                <div className="wxf-help-sec">
                  <div className="wxf-help-t">4 · 如实边界</div>
                  <p>服务端抓不到标题 / 摘要就如实留空，不编内容。搜狗微信搜索自 2021 年起逐步下线，内嵌页与系统浏览器都可能返回空白 / 验证码 / 反爬页——这不是软件故障，本工具无法取回内容。此时请直接在微信或系统浏览器里搜到文章，复制 mp.weixin.qq.com 原文链接，用「从剪贴板读取链接」→「解析并发送」；这条链路不依赖搜狗搜索页，仍然可用。</p>
                  <p>发送失败会如实报错并给出可复制正文，MOCK 模式一律判失败，不会假装已下发。网页版工作台没有 Electron 内嵌页，「搜文章 / 翻页 / 重读本页」由服务端只读搜索完成，也可直接粘贴链接解析。</p>
                </div>
              </div>
              <div className="wxf-help-foot">
                <button className="btn" onClick={ctx.closeHelp}>知道了</button>
              </div>
            </div>
          </div>
        )}
        </SubNav>
      </div>
    )
  }
})
