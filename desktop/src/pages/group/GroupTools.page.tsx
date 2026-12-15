import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import {
  GROUP_TOOL_CATEGORIES, TOOL_TOTAL, toolById,
  ToolCategory, ToolItem
} from '@/data/groupTools'
import { Ico } from '@/components/Icon'
import './group-tools.css'

// 群工具中心（对齐小程序 pages/group/group.js 的 tools Tab 4 分类卡 +
// pages/group/category/index/index.js 的分类详情 + 详情弹层）。
// 磁贴清单来自本地数据源（23 项真实配置）；「已启用 / 状态」一律取后端
// grouptool/state（失败再退 grouptool/catalog），取不到就显示 0 并注明未加载，
// 绝不写死假状态假装成功。needBot 门控调 mybot/check，未绑定时禁用配置操作。

// 后端返回值 -> 三种展示态。源码里保留这三个字面量，便于静态守卫核对。
const ST_CONFIGURED = '已配置'
const ST_PENDING = '待配置'
const ST_MODULE = '已有模块'

function normalizeStatus(v: any): string {
  if (v === true || v === ST_CONFIGURED || v === 'configured' || v === 'enabled' || v === 'on') return ST_CONFIGURED
  if (v === ST_MODULE || v === 'module' || v === 'builtin') return ST_MODULE
  if (v && typeof v === 'object') {
    if (v.configured === true || v.enabled === true || v.status === 'configured') return ST_CONFIGURED
    if (v.hasModule === true) return ST_MODULE
  }
  return ST_PENDING
}

// 防御式解析：兼容多种返回形态（对象映射 / 数组 / configured 列表 / stats.modulesEnabled）。
function parseState(res: any): { statuses: Record<string, string>; enabled: number; stateLoaded: boolean } {
  const d = res && res.ok ? (res.data || null) : null
  if (!d || typeof d !== 'object') return { statuses: {}, enabled: 0, stateLoaded: false }
  const statuses: Record<string, string> = {}
  const raw = d.statuses || d.states || d.tools || d.items || d.config || null
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const id of Object.keys(raw)) statuses[id] = normalizeStatus(raw[id])
  } else if (Array.isArray(raw)) {
    for (const it of raw) {
      if (typeof it === 'string') statuses[it] = ST_CONFIGURED
      else if (it && (it.id || it.toolId)) statuses[it.id || it.toolId] = normalizeStatus(it)
    }
  }
  if (Array.isArray(d.configured)) for (const id of d.configured) statuses[String(id)] = ST_CONFIGURED
  if (Array.isArray(d.modules)) for (const id of d.modules) if (!statuses[String(id)]) statuses[String(id)] = ST_MODULE
  let enabled = 0
  if (typeof d.enabled === 'number') enabled = d.enabled
  else if (typeof d.enabledCount === 'number') enabled = d.enabledCount
  else if (d.stats && typeof d.stats.modulesEnabled === 'number') enabled = d.stats.modulesEnabled
  else if (d.stats && typeof d.stats.enabled === 'number') enabled = d.stats.enabled
  else enabled = Object.keys(statuses).filter(k => statuses[k] === ST_CONFIGURED).length
  return { statuses, enabled, stateLoaded: true }
}

// 🚨 弹层版式一律走 group-tools.css 的 .gt-mask / .gt-dialog（纸语变量），
//    不再把深色背景 / 微信绿边框 / Element 橙内联进页面，避免与软件其它页面割裂。
// 🚨 图标一律走 Ico（24×24 线性单色），数据里的 emoji 字段由 iconMap 兼容层解析。

export const GroupToolsPage = Page({
  name: 'group-tools',
  data: {
    loading: false,
    loaded: false,
    error: '',
    note: '',
    needBot: false,
    botChecked: false,
    botAppId: '',
    activeCat: 'interact',
    enabled: 0,
    enabledTotal: TOOL_TOTAL,
    stateLoaded: false,
    statuses: {} as Record<string, string>,
    detailId: ''
  },

  onLoad() { this.load() },

  async load() {
    this.setData({ loading: true, error: '', note: '' })
    // 三路并行：机器人门控、真实状态、目录兜底。call 不会 reject（内部兜底成 ok:false），
    // 但仍逐路 try/catch，避免任一异常把整页拖垮。
    let botRes: any = null, stateRes: any = null, catalogRes: any = null
    try { botRes = await call('mybot/check', {}) } catch (e: any) { botRes = { ok: false, message: e && e.message } }
    try { stateRes = await call('grouptool/state', {}) } catch (e: any) { stateRes = { ok: false, message: e && e.message } }
    try { catalogRes = await call('grouptool/catalog', {}) } catch (e: any) { catalogRes = { ok: false, message: e && e.message } }

    // ── needBot 门控：只有后端明确返回 hasBot=false 才拦截；接口异常不误伤（对齐 app.js 口径）──
    const bd = botRes && botRes.ok ? (botRes.data || {}) : null
    const hasBot = !!(bd && (bd.hasBot || bd.hasBotConfig || bd.activeBot))
    const botChecked = !!(botRes && botRes.ok)
    const needBot = botChecked && !hasBot

    // ── 配置完成度 / 状态：state 优先，catalog 兜底；都不可用则 0 + 未加载 ──
    let parsed = parseState(stateRes)
    if (!parsed.stateLoaded) parsed = parseState(catalogRes)
    const stateLoaded = parsed.stateLoaded
    const errMsgs: string[] = []
    if (stateRes && !stateRes.ok) errMsgs.push('grouptool/state：' + ((stateRes && stateRes.message) || '不可用'))
    if (!stateLoaded && catalogRes && !catalogRes.ok) errMsgs.push('grouptool/catalog：' + ((catalogRes && catalogRes.message) || '不可用'))
    if (!botChecked) errMsgs.push('mybot/check：' + ((botRes && botRes.message) || '不可用'))

    this.setData({
      loading: false,
      loaded: true,
      needBot,
      botChecked,
      botAppId: (bd && (bd.appId || bd.botAppId || (bd.activeBot && bd.activeBot.appId))) || '',
      enabled: stateLoaded ? parsed.enabled : 0,
      statuses: stateLoaded ? parsed.statuses : {},
      stateLoaded,
      // 如实呈现失败，不写死假数据假装成功
      error: errMsgs.length ? errMsgs.join('；') : '',
      note: stateLoaded ? '' : '后端状态未加载：配置完成度显示 0，磁贴状态仅作占位，请点「刷新」重试。'
    })
  },

  reload() { this.load() },

  goGroup() { getRouter()?.navigate({ url: '/group' }) },
  goSettings() { getRouter()?.navigate({ url: '/settings' }) },

  switchCat(e: any) {
    const cat = e.currentTarget.dataset.cat
    if (cat) this.setData({ activeCat: cat })
  },

  statusOf(id: string): string {
    return (this.data.statuses && this.data.statuses[id]) || ST_PENDING
  },

  // 「待配置」是中性默认状态，不是错误：旧版给它套 .badge.bad（错误红）与
  // 定时推送页/每日早报页犯过同一个语义错误，这里改回中性。
  badgeCls(s: string): string {
    return s === ST_CONFIGURED ? 'ok' : s === ST_MODULE ? 'warn' : ''
  },

  openDetail(e: any) {
    const id = e.currentTarget.dataset.id
    if (id) this.setData({ detailId: String(id) })
  },

  closeDetail() { this.setData({ detailId: '' }) },

  openSettings() {
    const tool = toolById(this.data.detailId)
    if (!tool) return
    if (this.data.needBot) {
      wx.showModal({ title: '未绑定机器人', content: '请先在「设置 → 我的机器人」绑定并激活机器人，再配置群工具。', showCancel: false })
      return
    }
    // 双保险：部分路由实现会丢弃 url 上的 query，把 id 一并写入本地存储供详情页兜底读取。
    try { wx.setStorageSync('grouptool.activeId', tool.id) } catch (e) { /* 存储不可用时仍走 query */ }
    getRouter()?.navigate({ url: '/group/tool?id=' + encodeURIComponent(tool.id) })
  },

  copyCmd() {
    const tool = toolById(this.data.detailId)
    const cmd = tool ? tool.cmd : ''
    if (!cmd) return
    const fallback = () => wx.showModal({
      title: '请手动复制', content: '当前环境不支持剪贴板，群内指令为：' + cmd, showCancel: false
    })
    try {
      const api: any = wx
      if (api && typeof api.setClipboardData === 'function') {
        api.setClipboardData({
          data: cmd,
          success: () => wx.showToast({ title: '已复制指令', icon: 'success' }),
          fail: fallback
        })
      } else fallback()
    } catch (e) { fallback() }
  },

  render(ctx: any) {
    const d = ctx.data
    const cats: ToolCategory[] = GROUP_TOOL_CATEGORIES
    const active: ToolCategory = cats.find(c => c.id === d.activeCat) || cats[0]
    const detail: ToolItem | undefined = d.detailId ? toolById(d.detailId) : undefined
    const detailCat: ToolCategory | undefined = detail
      ? cats.find(c => (c.items || []).some(i => i.id === detail.id)) : undefined
    const countBadge = (n: number) => <span className="gt-count">{n} 项</span>

    return (
      <div className="page-group-tools">
        <div className="gt-head">
          <h2>群工具</h2>
          <button className="link" onClick={ctx.goGroup}><Ico icon="arrowLeft" size={13} />返回群管理</button>
          <div className="gt-head-actions">
            <button className="btn ghost" onClick={ctx.reload} disabled={d.loading}><Ico icon="refresh" size={13} />刷新</button>
          </div>
        </div>

        {/* 总数 + 配置完成度：后端状态取不到时显示 0 并明确注明未加载 */}
        <div className="gt-summary">
          共 {TOOL_TOTAL} 项 · 已启用 {d.stateLoaded ? d.enabled : 0} / {TOOL_TOTAL} 配置完成度
          {!d.stateLoaded && '（后端状态未加载，暂按 0 显示）'}
        </div>
        <div className="bar"><i style={{ width: (d.stateLoaded ? Math.min(100, Math.round(d.enabled / TOOL_TOTAL * 100)) : 0) + '%' }} /></div>

        {/* 加载中 / 失败 / 空 三态如实显示 */}
        {d.loading && !d.loaded && <div className="gt-notice">加载中…正在读取机器人状态与群工具状态…</div>}
        {d.error && <div className="gt-notice is-err"><b>接口不可用</b><span className="gt-meta">{d.error}</span></div>}
        {d.note && <div className="gt-notice"><span className="gt-meta">{d.note}</span></div>}

        {/* needBot 门控横幅：纸语变量语义竖条，未绑定时禁用配置操作 */}
        {d.needBot && (
          <div className="gt-notice is-warn">
            <b>尚未绑定 / 激活机器人</b>
            <div className="gt-meta">群工具的配置、试运行与交互记录按机器人隔离。请先在「设置 → 我的机器人」绑定并激活机器人，再回来配置；未绑定时「打开设置」等配置操作已禁用。</div>
            <div className="btn-row"><button className="btn ghost" onClick={ctx.goSettings}>前往「设置」绑定机器人</button></div>
          </div>
        )}
        {d.botChecked && !d.needBot && d.botAppId &&
          <div className="gt-meta"><Ico icon="bot" size={12} />当前机器人：{d.botAppId}</div>}

        {/* 4 张分类卡（带 count 角标，点击切换当前分类）；选中态与侧栏同源 */}
        <div className="gt-section-label">工具分类</div>
        <div className="cards gt-cats">
          {cats.map(c => (
            <div key={c.id} className={'card gt-cat' + (d.activeCat === c.id ? ' is-active' : '')}
              data-cat={c.id} onClick={ctx.switchCat}>
              <div className="gt-cat-top">
                <span className="gt-ico"><Ico icon={c.icon} size={17} /></span>
                <b className="gt-cat-name">{c.name}</b>
                {countBadge(c.items.length)}
              </div>
              <div className="gt-cat-desc">{c.items.slice(0, 3).map(i => i.name).join(' · ')}…</div>
            </div>
          ))}
        </div>

        {/* 分类切换 tabs：沿用全局 .tabs/.tab 皮肤，图标同样线性化 */}
        <div className="tabs">
          {cats.map(c => (
            <button key={c.id} className={'tab ' + (d.activeCat === c.id ? 'active' : '')}
              data-cat={c.id} onClick={ctx.switchCat}>
              <Ico icon={c.icon} size={13} />{c.name}（{c.items.length}）
            </button>
          ))}
        </div>

        <div className="gt-summary">当前分类：{active.name} · {active.items.length} 项</div>
        {!d.stateLoaded && <div className="gt-meta">状态未加载，以下徽标仅为占位，不代表后端真实状态。</div>}

        {/* 当前分类磁贴网格：图标 / 名称 / 状态 / 说明 / 指令 / 页码各占一行，
            不再把内部 CSS 类名 fc-* 当用户信息展示，也不再内联微信绿左边框 */}
        <div className="gt-section-label">工具清单</div>
        {active.items.length === 0 && <div className="gt-notice">暂无磁贴</div>}
        <div className="cards gt-grid">
          {active.items.map(t => {
            const st = ctx.statusOf(t.id)
            return (
              <div key={t.id} className="card gt-tile" data-id={t.id} onClick={ctx.openDetail}>
                <div className="gt-tile-head">
                  <span className="gt-ico"><Ico icon={t.emoji} size={17} /></span>
                  <b className="gt-tile-name">{t.name}</b>
                  <span className={'badge ' + ctx.badgeCls(st)}>{st}</span>
                </div>
                <div className="gt-tile-desc">{t.desc}</div>
                <div className="gt-tile-cmd"><Ico icon="commands" size={12} />群内指令：{t.cmd}</div>
                <div className="gt-tile-foot"><span>第 {t.page} 页</span><Ico icon="arrowRight" size={13} /></div>
              </div>
            )
          })}
        </div>

        {/* 详情弹层：纸语卡片 + 分区标题 + 键值行，功能字段一个不少 */}
        {detail && (
          <div className="gt-mask" onClick={ctx.closeDetail}>
            <div className="gt-dialog" onClick={(e: any) => e.stopPropagation()}>
              <div className="gt-dialog-head">
                <span className="gt-ico is-lg"><Ico icon={detail.emoji} size={21} /></span>
                <div className="gt-dialog-title">
                  <b>{detail.name}</b>
                  <span className="gt-dialog-sub">{detailCat ? detailCat.name : '群工具'} · 第 {detail.page} 页</span>
                </div>
                <span className={'badge ' + ctx.badgeCls(ctx.statusOf(detail.id))}>{ctx.statusOf(detail.id)}</span>
                <button className="link" onClick={ctx.closeDetail}><Ico icon="close" size={12} />关闭</button>
              </div>
              <div className="gt-dialog-body">
                <div className="gt-section-label">功能说明</div>
                <p className="gt-detail-text">{detail.detail}</p>
                <div className="gt-section-label">功能亮点</div>
                <ul className="gt-highlights">
                  {detail.highlights.map((h: string, i: number) => <li key={i}>{h}</li>)}
                </ul>
                <div className="gt-kv"><label>群内指令</label><code className="pre">{detail.cmd}</code></div>
                <div className="gt-kv"><label>状态</label><span>{ctx.statusOf(detail.id)}{d.stateLoaded ? '' : '（后端状态未加载）'}</span></div>
                {/* 桌面软件不跳小程序路径，如实标成「原小程序页面」避免误导 */}
                <div className="gt-kv"><label>原小程序页面</label><span className="gt-path">{detail.path}</span></div>
              </div>
              <div className="gt-dialog-foot">
                <span className="gt-foot-hint">配置与试运行在本软件内完成，无需打开小程序。</span>
                <button className="btn" onClick={ctx.openSettings} disabled={d.needBot}>
                  {d.needBot ? '打开设置（需先绑定机器人）' : '打开设置'}
                </button>
                <button className="btn ghost" onClick={ctx.copyCmd}><Ico icon="copy" size={13} />复制指令</button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }
})
