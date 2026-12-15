import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { SubNav, loadTargetOptions, targetFromQuery, setLastTarget, targetLabelOf, go, MP_ADD_ENABLED, MP_ADD_NOTICE } from './shared'

// 🔍 搜索公众号（等价 pages/subscribe/wechat/search）
// 🚨 搜索必须依赖「自建文章服务」（后端 subscribe/wechatmp_search）：
//    微信没有公开的公众号搜索接口。未配置服务时后端会明确拒绝并告知怎么配 —— 前端不做任何假结果填充。
export const SubscribeWechatSearchPage = Page({
  name: 'subscribe-wechat-search',
  data: {
    msg: '', msgType: 'info',
    kw: '', searching: false,
    results: [] as any[],
    rawNote: '',
    tType: 'group', tId: '',
    groups: [] as any[], channels: [] as any[],
    adding: ''
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    this.setData({ tType: t.pushTargetType, tId: t.pushTargetId })
    this.loadTargets()
  },

  async loadTargets() {
    const { groups, channels } = await loadTargetOptions()
    const patch: any = { groups, channels }
    if (!this.data.tId && groups.length === 1) patch.tId = groups[0].id
    this.setData(patch)
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  onKw(e: any) { this.setData({ kw: e.target.value }) },
  pickTargetType(e: any) { this.setData({ tType: e.currentTarget.dataset.t, tId: '' }) },
  pickTarget(e: any) { this.setData({ tId: e.target.value }) },

  async search() {
    const kw = String(this.data.kw || '').trim()
    if (!kw) { this.say('请输入公众号名称关键词', 'error'); return }
    this.setData({ searching: true, results: [], rawNote: '' })
    const r = await call('subscribe/wechatmp_search', { keyword: kw })
    this.setData({ searching: false })
    if (!r || !r.ok) { this.say((r && r.message) || '搜索失败', 'error'); return }
    const list = (r.data && r.data.list) || []
    this.setData({ results: list, rawNote: String((r.data && r.data.raw) || '') })
    this.say(r.message || ('搜到 ' + list.length + ' 个'), list.length ? 'success' : 'warn')
  },

  async addOne(e: any) {
    const uid = e.currentTarget.dataset.uid
    const name = e.currentTarget.dataset.name
    if (!this.data.tId) { this.say('请先选择推送目标（群 / 子频道）', 'error'); return }
    this.setData({ adding: uid })
    const r: any = await callAuto('subscribe/add_wechatmp', {
      uid: uid, name: name,
      feedUrl: /^https?:\/\//i.test(uid) ? uid : '',
      pushTargetType: this.data.tType, pushTargetId: this.data.tId
    }, '添加中...')
    this.setData({ adding: '' })
    if (r && r.ok) { this.say(r.message || '已添加', 'success'); go('/subscribe/wechat/subs?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) }
    else this.say('添加失败：' + ((r && r.message) || ''), 'error')
  },

  openFind() { go('/subscribe/wechat?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId)) },
  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const options = d.tType === 'group' ? d.groups : d.channels
    const tLabel = targetLabelOf({ pushTargetType: d.tType, pushTargetId: d.tId }, { groups: d.groups, channels: d.channels })

    return (
      <div className="page-subscribe-wechat-search">
        <h2><Ico icon="search" size={18} />搜索公众号</h2>
        <SubNav active="/subscribe/wechat">
        {!MP_ADD_ENABLED && <div className="card"><div className="meta">{MP_ADD_NOTICE}</div></div>}
        <BriefNote tone="info">
          这里搜的是「公众号账号」，依赖你在「公众号」页配置的<b>自建文章服务</b>（负责扫码登录微信、提供 searchbiz 接口）。
          微信官方没有公开的公众号搜索接口 —— 没配服务就一定搜不到，这是能力边界，不是 bug。
          若要找的是某一篇微信文章，请改用「搜文章 · 解析 · 发送」：内嵌搜狗微信搜索，不需要自建服务。
        </BriefNote>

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
              <option value="">请选择</option>
              {options.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="meta">当前目标：{tLabel}</div>

          <div className="field">
            <label>公众号名称关键词</label>
            <div className="btn-row">
              <input className="input" value={d.kw} onChange={ctx.onKw} placeholder="如：人民日报" />
              <button className="btn" onClick={ctx.search}>{d.searching ? '搜索中…' : '搜索'}</button>
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn ghost" onClick={ctx.openFind}>搜文章 · 解析 · 发送（内嵌搜狗微信）</button>
          </div>
        </div>

        {d.results.length === 0 && !d.searching && <div className="card empty">还没有搜索结果</div>}
        {d.rawNote && <div className="card"><div className="meta">服务返回：{d.rawNote}</div></div>}

        {d.results.map((x: any) => (
          <div key={x.uid} className="card">
            <div className="btn-row">
              {x.avatar && <img src={x.avatar} alt="" style={{ width: 36, height: 36, borderRadius: 18 }} />}
              <b>{x.name}</b>
              <span className="meta">{x.uid}</span>
            </div>
            {x.desc && <div className="meta">{x.desc}</div>}
            <div className="sub-actions">
              <button className="link" data-uid={x.uid} data-name={x.name} onClick={ctx.addOne}>
                {d.adding === x.uid ? '添加中…' : '添加到当前目标'}
              </button>
            </div>
          </div>
        ))}

        <div className="hint">
          该入口暂未开放：微信没有公开的公众号搜索接口，按名称直接取文章目前做不到。
          只想找一篇文章发到群，点上方「搜文章 · 解析 · 发送」。
        </div>
        </SubNav>
      </div>
    )
  }
})

// ─────────────────────────────────────────────────────────────
// 手动添加（等价 pages/subscribe/wechat/add）
// ─────────────────────────────────────────────────────────────
export const SubscribeWechatAddPage = Page({
  name: 'subscribe-wechat-add',
  data: {
    msg: '', msgType: 'info',
    name: '', uid: '', feedUrl: '',
    digest: false, digestHour: 20, digestTpl: 'plain',
    tType: 'group', tId: '',
    groups: [] as any[], channels: [] as any[],
    hours: [6, 8, 12, 18, 20, 22],
    tpls: [] as any[],
    saving: false
  },

  onLoad(query: any) {
    const t = targetFromQuery(query)
    this.setData({ tType: t.pushTargetType, tId: t.pushTargetId })
    this.loadTargets()
    this.loadMeta()
  },

  async loadTargets() {
    const { groups, channels } = await loadTargetOptions()
    const patch: any = { groups, channels }
    if (!this.data.tId && groups.length === 1) patch.tId = groups[0].id
    this.setData(patch)
  },

  async loadMeta() {
    const r = await call('subscribe/digest_tpls', {})
    if (r && r.ok) {
      this.setData({ tpls: (r.data && r.data.list) || [], hours: (r.data && r.data.hours) || this.data.hours })
    }
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  onField(e: any) {
    const k = e.target.dataset.field
    if (!k) return
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ [k]: v })
  },
  pickTargetType(e: any) { this.setData({ tType: e.currentTarget.dataset.t, tId: '' }) },
  pickTarget(e: any) { this.setData({ tId: e.target.value }) },
  pickHour(e: any) { this.setData({ digestHour: Number(e.currentTarget.dataset.h) }) },
  pickTpl(e: any) { this.setData({ digestTpl: e.currentTarget.dataset.key }) },

  async save() {
    const name = String(this.data.name || '').trim()
    const uid = String(this.data.uid || '').trim()
    if (!name) { this.say('请填写公众号名称（微信无法自动识别，必须手填）', 'error'); return }
    if (!uid) { this.say('请填写公众号标识：fakeid，或一个 https 的 RSS / 聚合源地址', 'error'); return }
    if (!this.data.tId) { this.say('请选择推送目标（群 / 子频道）', 'error'); return }
    if (/^https?:\/\//i.test(uid) && uid.indexOf('https://') !== 0) {
      this.say('聚合源必须是 https 链接（后端只允许 https 出站）', 'error'); return
    }
    if (this.data.feedUrl && String(this.data.feedUrl).indexOf('https://') !== 0) {
      this.say('聚合源地址必须是 https 链接', 'error'); return
    }
    this.setData({ saving: true })
    const r: any = await callAuto('subscribe/add_wechatmp', {
      uid: uid, name: name,
      feedUrl: String(this.data.feedUrl || '').trim(),
      pushTargetType: this.data.tType, pushTargetId: this.data.tId,
      digest: !!this.data.digest, digestHour: Number(this.data.digestHour) || 20, digestTpl: this.data.digestTpl
    }, '添加中...')
    this.setData({ saving: false })
    if (r && r.ok) {
      setLastTarget({ pushTargetType: this.data.tType as any, pushTargetId: this.data.tId, label: '' })
      this.say(r.message || '已添加', 'success')
      go('/subscribe/wechat/subs?pushTargetType=' + this.data.tType + '&pushTargetId=' + encodeURIComponent(this.data.tId))
    } else this.say('添加失败：' + ((r && r.message) || ''), 'error')
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const options = d.tType === 'group' ? d.groups : d.channels
    const isRss = /^https?:\/\//i.test(String(d.uid || ''))

    return (
      <div className="page-subscribe-wechat-add">
        <h2><Ico icon="plus" size={18} />添加公众号订阅</h2>
        <SubNav active="/subscribe/wechat">
        {!MP_ADD_ENABLED && <div className="card"><div className="meta">{MP_ADD_NOTICE}</div></div>}

        {d.msg && (
          <div className="card">
            <div className="btn-row">
              <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
              <button className="link" onClick={ctx.clearMsg}>关闭</button>
            </div>
          </div>
        )}

        <div className="card">
          <div className="field">
            <label>公众号名称（必填）</label>
            <input className="input" data-field="name" value={d.name} onChange={ctx.onField} placeholder="如：人民日报" />
            <div className="meta">微信没有公开接口能由 fakeid 反查名称，所以这一步必须手填 —— 乱填会让推送卡片对不上号。</div>
          </div>

          <div className="field">
            <label>标识：fakeid 或 RSS 聚合地址</label>
            <input className="input" data-field="uid" value={d.uid} onChange={ctx.onField} placeholder="MzA5... 或 https://example.com/wechat.xml" />
            <div className="meta">
              {isRss
                ? '识别为 RSS / 聚合源地址：将直接抓这个 Feed（无需自建文章服务）。'
                : '识别为 fakeid：需要「公众号」页配置的自建文章服务才能取到文章列表。'}
            </div>
          </div>

          <div className="field">
            <label>聚合源地址（可选，单独填则优先用它抓）</label>
            <input className="input" data-field="feedUrl" value={d.feedUrl} onChange={ctx.onField} placeholder="https://example.com/wechat.xml" />
          </div>

          <div className="field">
            <label>推送目标</label>
            <div className="btn-row wrap">
              <button className={'badge ' + (d.tType === 'group' ? '' : 'bad')} data-t="group" onClick={ctx.pickTargetType}>群</button>
              <button className={'badge ' + (d.tType === 'channel' ? '' : 'bad')} data-t="channel" onClick={ctx.pickTargetType}>子频道</button>
              <select className="input" value={d.tId} onChange={ctx.pickTarget}>
                <option value="">请选择</option>
                {options.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </div>
          </div>

          <div className="field">
            <label>推送方式</label>
            <label className="check">
              <input type="checkbox" data-field="digest" checked={d.digest} onChange={ctx.onField} /> 每日汇总（关闭 = 有新文章即刻推送）
            </label>
            {d.digest && (
              <div className="btn-row wrap">
                {d.hours.map((h: number) => (
                  <button key={h} className={'badge ' + (Number(d.digestHour) === h ? '' : 'bad')} data-h={h} onClick={ctx.pickHour}>{h}:00</button>
                ))}
              </div>
            )}
            {d.digest && (
              <div className="btn-row wrap">
                {d.tpls.map((t: any) => (
                  <button key={t.key} className={'badge ' + (d.digestTpl === t.key ? '' : 'bad')} data-key={t.key} onClick={ctx.pickTpl}>{t.icon} {t.name}</button>
                ))}
              </div>
            )}
            {d.digest && <div className="meta">汇总时刻只能取 6/8/12/18/20/22 点（与后端白名单一致）；模板可稍后在「时间设置」里改。</div>}
          </div>

          <div className="btn-row">
            <button className="btn" onClick={ctx.save}>{d.saving ? '添加中…' : '添加订阅'}</button>
            <button className="link" onClick={() => ctx.goto('/subscribe/wechat/subs')}>返回列表</button>
          </div>
        </div>
        </SubNav>
      </div>
    )
  }
})
