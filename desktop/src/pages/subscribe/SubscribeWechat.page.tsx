import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav, loadTargetOptions, targetFromQuery, setLastTarget, targetLabelOf, go, agoText, MP_ADD_ENABLED, MP_ADD_NOTICE } from './shared'
import { withAllOption } from './subscribeConfig'
import './push.css'

// 📰 公众号订阅 · 二级页：已订阅列表 + 文章源设置（等价小程序 pages/subscribe/wechat/index）
// 🚨 公众号「首页」已改为 /subscribe/wechat（搜狗微信内嵌「搜到 → 解析 → 发送」），
//    本页搬到 /subscribe/wechat/subs，功能 / 路由 / 方法一个不删，首页右上「订阅管理」可进入。
// 承载：目标（群 / 子频道）切换 · 该目标下的公众号订阅列表 · 文章源设置（自建服务地址 + 令牌）
//      · 入口：搜文章 / 详情 / 历史 / 时间设置。
// 🚨 「搜索公众号 / 手动添加」入口由 shared.tsx 的 MP_ADD_ENABLED 统一关掉，
//    代码与方法都保留，等自建文章服务能力具备后把开关改回 true 即可恢复。
// 🚨 公众号「名称」微信没有公开接口可反查 ⇒ 一律由用户填；不会拿 fakeid 冒充名称。
// 🚨 令牌只以「是否配过」回显，任何情况下不回显明文。
export const SubscribeWechatPage = Page({
  name: 'subscribe-wechat',
  data: {
    loading: false,
    msg: '', msgType: 'info',
    groups: [] as any[], channels: [] as any[],
    tType: 'group', tId: '',
    list: [] as any[],
    cfg: { baseUrl: '', hasToken: false, enabled: true } as any,
    cfgDirty: false,
    tokenInput: '',
    tpls: [] as any[]
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    this.setData({ tType: t.pushTargetType, tId: t.pushTargetId })
    this.loadTargets().then(() => this.loadAll())
    this.loadTpls()
  },

  async loadTargets() {
    const { groups, channels } = await loadTargetOptions()
    // 群目标前置「全部群聊」虚拟项（动态展开、非快照）；频道不支持「全部」。
    const patch: any = { groups: withAllOption(groups, 'group'), channels }
    // 只按真实群计数：「全部群聊」是虚拟项，绝不自动替用户选成群发全部
    if (!this.data.tId && groups.length === 1) patch.tId = groups[0].id
    this.setData(patch)
  },

  async loadTpls() {
    const r = await call('subscribe/digest_tpls', {})
    if (r && r.ok) this.setData({ tpls: (r.data && r.data.list) || [] })
  },

  async loadAll() {
    await Promise.all([this.loadList(), this.loadCfg()])
  },

  async loadList() {
    if (!this.data.tId) { this.setData({ list: [] }); return }
    this.setData({ loading: true })
    const r = await call('subscribe/list', { pushTargetType: this.data.tType, pushTargetId: this.data.tId })
    const all = (r && r.ok && r.data && r.data.list) || []
    this.setData({ loading: false, list: all.filter((x: any) => x.type === 'wechatMp') })
    if (r && !r.ok) this.say('订阅列表加载失败：' + (r.message || ''), 'error')
  },

  async loadCfg() {
    const r = await call('subscribe/wechatmp_cfg_get', {})
    if (r && r.ok) this.setData({ cfg: (r.data && r.data.cfg) || this.data.cfg, cfgDirty: false, tokenInput: '' })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  pickTargetType(e: any) {
    this.setData({ tType: e.currentTarget.dataset.t, tId: '', list: [] }, () => this.loadList())
  },
  pickTarget(e: any) {
    const id = e.target.value
    const t = { pushTargetType: this.data.tType as any, pushTargetId: id, label: '' }
    setLastTarget(t)
    this.setData({ tId: id }, () => this.loadList())
  },

  cfgField(e: any) {
    const k = e.target.dataset.field
    if (!k) return
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ ['cfg.' + k]: v, cfgDirty: true })
  },
  tokenField(e: any) { this.setData({ tokenInput: e.target.value, cfgDirty: true }) },

  async saveCfg() {
    const c = this.data.cfg
    const r: any = await callAuto('subscribe/wechatmp_cfg_set', {
      baseUrl: String(c.baseUrl || '').trim(),
      token: String(this.data.tokenInput || ''),
      enabled: c.enabled !== false
    }, '保存中...')
    if (r && r.ok) {
      this.say(r.message || '文章源已保存', 'success')
      this.loadCfg()
    } else this.say('保存失败：' + ((r && r.message) || ''), 'error')
  },

  async checkNow(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('subscribe/check_now', { id }, '真抓一次中...')
    // 如实呈现：抓不到就是抓不到，绝不美化成「已是最新」
    if (r && r.ok) this.say(r.message || '检查完成', 'success')
    else this.say('检查失败：' + ((r && r.message) || '未知错误'), 'error')
    this.loadList()
  },

  async toggleSub(e: any) {
    const id = e.currentTarget.dataset.id
    const r: any = await callAuto('subscribe/toggle', { id }, '切换中...')
    if (r && r.ok) this.loadList()
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },

  async removeSub(e: any) {
    const id = e.currentTarget.dataset.id
    const ok = await wx.showModal({ title: '取消订阅', content: '将停止该公众号的推送，历史推送记录保留。确定取消？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('subscribe/delete', { id }, '删除中...')
    if (r && r.ok) { this.say(r.message || '已取消', 'success'); this.loadList() }
    else this.say('取消失败：' + ((r && r.message) || ''), 'error')
  },

  openHome() { go('/subscribe/wechat?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  openSearch() { go('/subscribe/wechat/search?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  openFind() { go('/subscribe/wechat?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  openAdd() { go('/subscribe/wechat/add?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  openDetail(e: any) {
    go('/subscribe/wechat/detail?id=' + e.currentTarget.dataset.id)
  },
  openHistory() { go('/subscribe/wechat/history?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  openTime() { go('/subscribe/wechat/time?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const c = d.cfg || {}
    const tLabel = targetLabelOf({ pushTargetType: d.tType, pushTargetId: d.tId }, { groups: d.groups, channels: d.channels })
    const options = d.tType === 'group' ? d.groups : d.channels
    const active = d.list.filter((x: any) => x.enabled).length

    return (
      <div className="page-subscribe-wechat">
        <h2><Ico icon="announce" size={18} />公众号 · 订阅管理 / 文章源设置</h2>
        {/* 页头两行说明：与其他子页统一形态（原三行 hint 收敛为两行） */}
        <BriefNote tone="info">
          <span className="subnav-hint-line">本页只管「已订阅的公众号」与自建文章源；搜文章发群请点下方「返回公众号首页」。</span>
          <span className="subnav-hint-line">有新文章即刻推送，或按「时间设置」合并成每日汇总；搜索 / 手动添加入口暂未开放。</span>
        </BriefNote>
        <SubNav active="/subscribe/wechat">
        <div className="btn-row wrap">
          <button className="btn ghost" onClick={ctx.openHome}><Ico icon="search" size={14} />← 返回公众号首页（搜文章 · 解析 · 发送）</button>
        </div>

        {d.msg && (
          <div className="card">
            <div className="btn-row">
              <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
              <button className="link" onClick={ctx.clearMsg}>关闭</button>
            </div>
          </div>
        )}

        <div className="card">
          <div className="btn-row wrap">
            <b>推送目标</b>
            <button className={'badge ' + (d.tType === 'group' ? '' : 'bad')} data-t="group" onClick={ctx.pickTargetType}>群</button>
            <button className={'badge ' + (d.tType === 'channel' ? '' : 'bad')} data-t="channel" onClick={ctx.pickTargetType}>子频道</button>
            <select className="input" value={d.tId} onChange={ctx.pickTarget}>
              <option value="">请选择{d.tType === 'group' ? '群' : '子频道'}</option>
              {options.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="meta">当前：{tLabel} · 公众号订阅 {d.list.length} 个（启用 {active}）</div>
          {options.length === 0 && <div className="meta">暂无可用目标：请确认已绑定激活机器人并在「群管理 / 频道管理」同步一次。</div>}

          <div className="btn-row wrap">
            {MP_ADD_ENABLED && <button className="btn" onClick={ctx.openAdd} disabled={!d.tId}>手动添加</button>}
            {MP_ADD_ENABLED && <button className="btn ghost" onClick={ctx.openSearch} disabled={!d.tId}>搜索公众号</button>}
            <button className="btn ghost" onClick={ctx.openFind}>搜文章 · 解析 · 发送</button>
            <button className="btn ghost" onClick={ctx.openTime} disabled={!d.tId}>时间设置</button>
            <button className="btn ghost" onClick={ctx.openHistory} disabled={!d.tId}>推送历史</button>
            <button className="link" onClick={ctx.loadAll}>刷新</button>
          </div>
          {!MP_ADD_ENABLED && <div className="meta">{MP_ADD_NOTICE}</div>}
          {!d.tId && <div className="meta">先选一个目标，才能查看 / 管理该目标下的公众号订阅。</div>}
        </div>

        {/* 文章源设置 */}
        <div className="card">
          <div className="btn-row">
            <b>文章源设置（自建服务）</b>
            <span className={'badge ' + (c.hasToken ? 'ok' : 'warn')}>{c.hasToken ? '已配令牌' : '未配令牌'}</span>
            <span className={'badge ' + (c.enabled !== false ? '' : 'bad')}>{c.enabled !== false ? '启用' : '停用'}</span>
          </div>
          {/* 与定时推送页同款两列表单：.psh-grid 真分栏，长标签拆成说明行 */}
          <div className="psh-grid">
            <div className="psh-row">
              <label>服务地址</label>
              <div className="psh-control">
                <input className="input" data-field="baseUrl" value={c.baseUrl || ''} onChange={ctx.cfgField} placeholder="https://wechat.example.com" />
                <div className="psh-help">自建文章服务的 HTTPS 地址</div>
              </div>
            </div>
            <div className="psh-row">
              <label>访问令牌</label>
              <div className="psh-control">
                <input className="input" type="password" value={d.tokenInput} onChange={ctx.tokenField} placeholder={c.hasToken ? '已配置，留空保持不变' : '未配置'} />
                <div className="psh-help">留空＝不修改；只走请求 Header，任何时候不回显明文</div>
              </div>
            </div>
          </div>
          <label className="check">
            <input type="checkbox" data-field="enabled" checked={c.enabled !== false} onChange={ctx.cfgField} /> 启用该文章源
          </label>
          <div className="meta">
            此项服务于公众号账号搜索 / fakeid 长期订阅，相关入口暂未开放；设置仍会保存，待入口恢复后直接生效。
            令牌只走请求 Header，且任何时候不回显明文。
          </div>
          <div className="btn-row">
            <button className="btn" onClick={ctx.saveCfg}>保存文章源</button>
          </div>
        </div>

        {d.loading && <div className="card">加载中…</div>}
        {!d.loading && d.list.length === 0 && (
          <div className="card empty">该目标下还没有公众号订阅；添加入口暂未开放，可用「搜文章 · 解析 · 发送」把单篇微信文章发到当前目标。</div>
        )}

        {d.list.map((s: any) => (
          <div key={s.id} className="card">
            <div className="btn-row">
              <b>{s.name || '（未命名公众号）'}</b>
              <span className={'badge ' + (s.enabled ? '' : 'bad')}>{s.enabled ? '推送中' : '已暂停'}</span>
              {s.digest
                ? <span className="badge ok">每日汇总 {s.digestHour}:00 · {s.digestTplName} · {s.digestDaysText}</span>
                : <span className="badge">新文即推</span>}
              {s.hasFeed && <span className="badge warn">聚合源 {s.feedHost}</span>}
            </div>
            <div className="meta">标识：{s.uid}（{s.hasFeed ? 'RSS / 聚合源' : 'fakeid'}）</div>
            <div className="meta">
              {s.pushStatusText || '—'} · 累计推送 {s.pushCount} 次 / {s.pushItemCount || 0} 篇
              {s.lastPushAt ? ' · 上次 ' + agoText(s.lastPushAt) : ''}
            </div>
            {s.lastPushError && <div className="err">上次发送失败：{s.lastPushError}</div>}
            {s.lastFeedError && <div className="err">上次抓取失败：{s.lastFeedError}</div>}
            <div className="sub-actions">
              <button className="link" data-id={s.id} onClick={ctx.checkNow}>立即检查</button>
              <button className="link" data-id={s.id} onClick={ctx.openDetail}>详情</button>
              <button className="link" data-id={s.id} onClick={ctx.toggleSub}>{s.enabled ? '暂停' : '恢复'}</button>
              <button className="link" data-id={s.id} onClick={ctx.openTime}>时间设置</button>
              <button className="link danger" data-id={s.id} onClick={ctx.removeSub}>取消订阅</button>
            </div>
          </div>
        ))}

        <BriefNote tone="info">
          「立即检查」会真的去抓一次源：抓不到会直接告诉你原因（HTTP 状态 / 源未返回条目），不会显示成「已是最新」。
          第一次检查只建立基线（避免把历史文章一次性刷屏）。
        </BriefNote>
        </SubNav>
      </div>
    )
  }
})
