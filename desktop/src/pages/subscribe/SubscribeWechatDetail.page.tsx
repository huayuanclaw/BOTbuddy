import React from 'react'
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav, go, fmtTime, agoText } from './shared'

// 📄 公众号订阅详情（等价 pages/subscribe/wechat/detail）
// 回显：订阅元信息 + 抓取/推送统计 + 待发队列 + 最近错误。
// 操作：立即检查（真抓）· 立即推送汇总 · 预览汇总（走与到点同一渲染器）· 切换模板 · 暂停 / 取消。
// 🚨 待发队列空就是空：绝不造几条「示例文章」来撑场面。
export const SubscribeWechatDetailPage = Page({
  name: 'subscribe-wechat-detail',
  data: {
    id: '',
    loading: false,
    msg: '', msgType: 'info',
    item: null as any,
    stats: null as any,
    pending: [] as any[],
    tpls: [] as any[],
    preview: null as any,
    previewing: false
  },

  onLoad(query: any) {
    const id = String((query && query.id) || '')
    this.setData({ id })
    if (!id) { this.say('缺少订阅 ID，请从列表进入', 'error'); return }
    this.load()
    this.loadTpls()
  },

  async loadTpls() {
    const r = await call('subscribe/digest_tpls', {})
    if (r && r.ok) this.setData({ tpls: (r.data && r.data.list) || [] })
  },

  async load() {
    this.setData({ loading: true })
    const r = await call('subscribe/detail', { id: this.data.id })
    if (!r || !r.ok) {
      this.setData({ loading: false })
      this.say('加载失败：' + ((r && r.message) || ''), 'error')
      return
    }
    this.setData({ loading: false, item: r.data.item || null, stats: r.data.stats || null, pending: r.data.pending || [] })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  async checkNow() {
    const r: any = await callAuto('subscribe/check_now', { id: this.data.id }, '真抓一次中...')
    if (r && r.ok) this.say(r.message || '检查完成', 'success')
    else this.say('检查失败：' + ((r && r.message) || '未知错误'), 'error')
    this.load()
  },

  async sendDigest() {
    const ok = await wx.showModal({ title: '立即推送汇总', content: '将把待发队列（若为空则现场抓最新几篇）合并成一条推送。确定发送？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('subscribe/digest_send_now', { id: this.data.id }, '发送中...')
    if (r && r.ok) this.say(r.message || '已推送', 'success')
    else this.say('推送失败：' + ((r && r.message) || '未知错误'), 'error')
    this.load()
  },

  async preview(e: any) {
    const tpl = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tpl) || (this.data.item && this.data.item.digestTpl) || 'plain'
    this.setData({ previewing: true })
    const r = await call('subscribe/digest_preview', { id: this.data.id, digestTpl: tpl, live: true })
    this.setData({ previewing: false })
    if (!r || !r.ok) { this.say('预览失败：' + ((r && r.message) || ''), 'error'); return }
    this.setData({ preview: r.data })
    if (r.data && r.data.empty) this.say(r.data.hint || '暂无可预览内容', 'warn')
    else this.say('已生成预览（来自' + (r.data.from === 'live' ? '现场抓取' : '待发队列') + '）', 'success')
  },

  async pickTpl(e: any) {
    const tpl = e.currentTarget.dataset.key
    const r: any = await callAuto('subscribe/digest_tpl_set', { id: this.data.id, digestTpl: tpl }, '切换中...')
    if (r && r.ok) { this.say(r.message || '已切换', 'success'); this.load() }
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },

  async toggle() {
    const r: any = await callAuto('subscribe/toggle', { id: this.data.id }, '切换中...')
    if (r && r.ok) { this.say(r.message || '已切换', 'success'); this.load() }
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },

  async remove() {
    const ok = await wx.showModal({ title: '取消订阅', content: '将停止该公众号的推送，历史记录保留。确定取消？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('subscribe/delete', { id: this.data.id }, '删除中...')
    if (r && r.ok) { this.say(r.message || '已取消', 'success'); go('/subscribe/wechat/subs') }
    else this.say('取消失败：' + ((r && r.message) || ''), 'error')
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const it = d.item
    const st = d.stats
    return (
      <div className="page-subscribe-wechat-detail">
        <h2><Ico icon="file" size={18} />订阅详情</h2>
        <SubNav active="/subscribe/wechat">

        {d.msg && (
          <div className="card">
            <div className="btn-row">
              <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
              <button className="link" onClick={ctx.clearMsg}>关闭</button>
            </div>
          </div>
        )}

        {d.loading && <div className="card">加载中…</div>}

        {it && (
          <div className="card">
            <div className="btn-row">
              <b>{it.name}</b>
              <span className={'badge ' + (it.enabled ? '' : 'bad')}>{it.enabled ? '推送中' : '已暂停'}</span>
              <span className="badge">{it.pushTargetTypeName} {it.pushTargetLabel || it.pushTargetId}</span>
              {st && st.hasBaseline ? <span className="badge ok">已建基线</span> : <span className="badge warn">未建基线</span>}
            </div>
            <div className="meta">标识：{it.uid}（{st && st.sourceKind === 'rss' ? 'RSS / 聚合源' : (st && st.sourceKind === 'wechat-api' ? '自建文章服务' : (st && st.sourceKind) || '—')}）</div>
            <div className="meta">
              累计推送 {st ? st.pushCount : it.pushCount} 次 / {it.pushItemCount || 0} 篇 · 失败 {it.pushFailCount || 0} 次
            </div>
            <div className="meta">
              上次检查 {st ? st.lastCheckedText : agoText(it.lastCheckedAt)} · 上次推送 {st ? st.lastPushText : agoText(it.lastPushAt)}
            </div>
            <div className="meta">状态：{st ? st.pushStatusText : it.pushStatusText}</div>
            {st && st.lastFeedError && <div className="err">上次抓取失败：{st.lastFeedError}</div>}
            {st && st.lastPushError && <div className="err">上次发送失败：{st.lastPushError}</div>}
            <div className="meta">
              汇总：{st && st.digest ? ('每天 ' + st.digestHour + ':00 · ' + st.digestTplName) : '未开启（有新文章即刻推送）'}
            </div>

            <div className="btn-row wrap">
              <button className="btn" onClick={ctx.checkNow}>立即检查（真抓）</button>
              <button className="btn ghost" onClick={ctx.preview}>{d.previewing ? '生成中…' : '预览汇总（不发）'}</button>
              <button className="btn ghost" onClick={ctx.sendDigest}>立即推送汇总</button>
              <button className="link" onClick={ctx.toggle}>{it.enabled ? '暂停推送' : '恢复推送'}</button>
              <button className="link danger" onClick={ctx.remove}>取消订阅</button>
            </div>
          </div>
        )}

        {it && (
          <div className="card">
            <div className="btn-row">
              <b>汇总模板</b>
              <span className="meta">当前：{it.digestTplName}（{it.digestTpl}）</span>
            </div>
            <div className="btn-row wrap">
              {d.tpls.map((t: any) => (
                <button key={t.key} className={'badge ' + (it.digestTpl === t.key ? '' : 'bad')}
                  data-key={t.key} onClick={ctx.pickTpl}>{t.icon} {t.name}</button>
              ))}
            </div>
            <div className="meta">{(d.tpls.filter((t: any) => t.key === it.digestTpl)[0] || {}).desc || ''}</div>
          </div>
        )}

        {d.preview && !d.preview.empty && (
          <div className="card">
            <div className="btn-row">
              <b>汇总预览</b>
              <span className="badge">{d.preview.tplName}</span>
              <span className="badge">{d.preview.from === 'live' ? '现场抓取' : '待发队列'}</span>
              <span className="meta">{d.preview.count} 篇 · {fmtTime(Date.now())}</span>
            </div>
            <pre className="pre">{d.preview.plain || d.preview.markdown || '（空）'}</pre>
            <div className="hint">这条预览走的是与到点推送**同一个渲染器**（renderDigest），所以看到什么就到点发什么。</div>
          </div>
        )}

        <div className="card">
          <div className="btn-row">
            <b>待发队列（{d.pending.length}）</b>
            <button className="link" onClick={ctx.load}>刷新</button>
          </div>
          {d.pending.length === 0 && (
            <div className="empty">
              队列为空。开启「每日汇总」后，白天采集到的新文章才会入队；也可以点「立即推送汇总」现场抓最新几篇。
            </div>
          )}
          {d.pending.map((p: any, i: number) => (
            <div key={i} className="list-item">
              <div className="btn-row">
                <b>{p.title || '（无标题）'}</b>
                <span className="meta">{p.ts ? fmtTime(p.ts) : ''}</span>
              </div>
              {p.url && <a className="meta" href={p.url} target="_blank" rel="noreferrer">{p.url}</a>}
            </div>
          ))}
        </div>
        </SubNav>
      </div>
    )
  }
})

// ─────────────────────────────────────────────────────────────
// 推送历史（等价 pages/subscribe/wechat/history）
// ─────────────────────────────────────────────────────────────
const DAY_RANGES = [
  { label: '全部', days: 0 }, { label: '近 1 天', days: 1 }, { label: '近 7 天', days: 7 }, { label: '近 30 天', days: 30 }
]

export const SubscribeWechatHistoryPage = Page({
  name: 'subscribe-wechat-history',
  data: {
    tType: 'group', tId: '',
    loading: false, msg: '', msgType: 'info',
    timeline: [] as any[], accounts: [] as string[], stats: null as any,
    days: 0, account: '', page: 1, hasMore: false,
    retained: 0, logCap: 0, hint: ''
  },

  onLoad(query: any) {
    const t = String((query && query.pushTargetType) || 'group')
    this.setData({ tType: t, tId: String((query && query.pushTargetId) || '') })
    this.load(true)
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  async load(reset: boolean) {
    if (!this.data.tId) { this.say('缺少推送目标，请从「公众号」页进入', 'error'); return }
    this.setData({ loading: true })
    const page = reset ? 1 : this.data.page + 1
    const r = await call('subscribe/history', {
      pushTargetType: this.data.tType, pushTargetId: this.data.tId,
      days: this.data.days, account: this.data.account, page: page, pageSize: 20
    })
    this.setData({ loading: false })
    if (!r || !r.ok) { this.say('历史加载失败：' + ((r && r.message) || ''), 'error'); return }
    const d = r.data || {}
    const tl = d.timeline || []
    this.setData({
      timeline: reset ? tl : this.data.timeline.concat(tl),
      accounts: (d.accounts || []).length ? d.accounts : this.data.accounts,
      stats: d.stats || null, page: page, hasMore: !!d.hasMore,
      retained: d.retained || 0, logCap: d.logCap || 0, hint: d.hint || ''
    })
  },

  pickRange(e: any) { this.setData({ days: Number(e.currentTarget.dataset.days) }, () => this.load(true)) },
  pickAccount(e: any) { this.setData({ account: e.currentTarget.dataset.a }, () => this.load(true)) },
  loadMore() { if (this.data.hasMore) this.load(false) },
  refresh() { this.load(true) },
  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const s = d.stats || {}
    return (
      <div className="page-subscribe-wechat-history">
        <h2><Ico icon="logs" size={18} />推送历史</h2>
        <SubNav active="/subscribe/wechat">

        {d.msg && (
          <div className="card">
            <div className="btn-row">
              <b className="err">{d.msg}</b>
              <button className="link" onClick={ctx.clearMsg}>关闭</button>
            </div>
          </div>
        )}

        <div className="card">
          <div className="btn-row wrap">
            <b>累计</b>
            <span className="badge">共推送 {s.totalPushed || 0} 篇</span>
            <span className="badge">今天 {s.todayPushed || 0}</span>
            <span className="badge">近 7 天 {s.weekPushed || 0}</span>
            <span className={'badge ' + (s.failCount ? 'bad' : '')}>失败 {s.failCount || 0}</span>
            <button className="link" onClick={ctx.refresh}>刷新</button>
          </div>
          <div className="btn-row wrap">
            {DAY_RANGES.map(r => (
              <button key={r.days} className={'badge ' + (d.days === r.days ? '' : 'bad')} data-days={r.days} onClick={ctx.pickRange}>{r.label}</button>
            ))}
          </div>
          {d.accounts.length > 0 && (
            <div className="btn-row wrap">
              <button className={'badge ' + (d.account === '' ? '' : 'bad')} data-a="" onClick={ctx.pickAccount}>全部公众号</button>
              {d.accounts.map((a: string) => (
                <button key={a} className={'badge ' + (d.account === a ? '' : 'bad')} data-a={a} onClick={ctx.pickAccount}>{a}</button>
              ))}
            </div>
          )}
          {d.hint && <div className="meta">{d.hint}</div>}
        </div>

        {d.loading && d.timeline.length === 0 && <div className="card">加载中…</div>}
        {!d.loading && d.timeline.length === 0 && (
          <div className="card empty">该范围内没有推送记录（还没推过，或更早的明细已被滚动覆盖）</div>
        )}

        {d.timeline.map((g: any) => (
          <div key={g.dayKey} className="card">
            <div className="btn-row">
              <b>{g.dayLabel}</b>
              <span className="meta">{g.articles.length} 条</span>
            </div>
            {g.articles.map((a: any, i: number) => (
              <div key={i} className="list-item">
                <div className="btn-row">
                  <span className="badge">{a.timeText}</span>
                  <b>{a.title || '（无标题）'}</b>
                  <span className="badge">{a.account}</span>
                  {a.digest ? <span className="badge ok">汇总</span> : null}
                </div>
                {a.url && <a className="meta" href={a.url} target="_blank" rel="noreferrer">{a.url}</a>}
              </div>
            ))}
          </div>
        ))}

        {d.hasMore && <button className="btn ghost" onClick={ctx.loadMore}>加载更多</button>}
        </SubNav>
      </div>
    )
  }
})

// ─────────────────────────────────────────────────────────────
// 时间设置（等价 pages/subscribe/wechat/time）—— 批量写到该目标下全部订阅
// ─────────────────────────────────────────────────────────────
const DAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export const SubscribeWechatTimePage = Page({
  name: 'subscribe-wechat-time',
  data: {
    tType: 'group', tId: '',
    loading: false, msg: '', msgType: 'info',
    subCount: 0,
    digest: true, hour: 20, days: [] as number[], titleOnly: false, noUpdateNotify: false,
    hours: [6, 8, 12, 18, 20, 22],
    saving: false
  },

  onLoad(query: any) {
    const t = String((query && query.pushTargetType) || 'group')
    this.setData({ tType: t, tId: String((query && query.pushTargetId) || '') })
    this.load()
  },

  async load() {
    if (!this.data.tId) { this.say('缺少推送目标，请从「公众号」页进入', 'error'); return }
    this.setData({ loading: true })
    const [r, t] = await Promise.all([
      call('subscribe/list', { pushTargetType: this.data.tType, pushTargetId: this.data.tId }),
      call('subscribe/digest_tpls', {})
    ])
    const all = (r && r.ok && r.data && r.data.list) || []
    const mp = all.filter((x: any) => x.type === 'wechatMp')
    // 用第一条已开汇总的订阅作为回显初值（该目标下通常同配置）；都没有则保持默认
    const first = mp.filter((x: any) => x.digest)[0] || mp[0]
    const patch: any = { loading: false, subCount: mp.length }
    if (t && t.ok && (t.data || {}).hours) patch.hours = t.data.hours
    if (first) {
      patch.digest = !!first.digest
      patch.hour = Number(first.digestHour) || 20
      patch.days = Array.isArray(first.digestDays) ? first.digestDays.slice() : []
      patch.titleOnly = !!first.digestTitleOnly
      patch.noUpdateNotify = !!first.digestNoUpdateNotify
    }
    this.setData(patch)
    if (r && !r.ok) this.say('订阅列表加载失败：' + (r.message || ''), 'error')
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  toggleDigest(e: any) { this.setData({ digest: e.target.checked }) },
  toggleTitleOnly(e: any) { this.setData({ titleOnly: e.target.checked }) },
  toggleNoUpdate(e: any) { this.setData({ noUpdateNotify: e.target.checked }) },
  pickHour(e: any) { this.setData({ hour: Number(e.currentTarget.dataset.h) }) },
  toggleDay(e: any) {
    const n = Number(e.currentTarget.dataset.n)
    const cur: number[] = this.data.days || []
    const next = cur.indexOf(n) >= 0 ? cur.filter(x => x !== n) : cur.concat([n]).sort((a, b) => a - b)
    this.setData({ days: next })
  },
  pickRange(e: any) {
    const k = e.currentTarget.dataset.k
    if (k === 'all') this.setData({ days: [] })
    else if (k === 'work') this.setData({ days: [1, 2, 3, 4, 5] })
    else this.setData({ days: [0, 6] })
  },

  async save() {
    if (!this.data.tId) { this.say('缺少推送目标', 'error'); return }
    if (!this.data.subCount) { this.say('该目标下还没有公众号订阅，无法设置推送时间', 'error'); return }
    this.setData({ saving: true })
    const r: any = await callAuto('subscribe/digest_cfg_batch', {
      pushTargetType: this.data.tType, pushTargetId: this.data.tId,
      digest: !!this.data.digest, digestHour: Number(this.data.hour),
      digestDays: this.data.days, digestTitleOnly: !!this.data.titleOnly,
      digestNoUpdateNotify: !!this.data.noUpdateNotify
    }, '保存中...')
    this.setData({ saving: false })
    if (r && r.ok) {
      const d = r.data || {}
      this.say((r.message || '已保存') + (d.tplUntouched ? '（各订阅的模板保持不变）' : ''), 'success')
    } else this.say('保存失败：' + ((r && r.message) || ''), 'error')
  },

  goto(p: string) { go(p) },

  render(ctx: any) {
    const d = ctx.data
    const daysText = !(d.days || []).length ? '每天'
      : (d.days.join(',') === '1,2,3,4,5' ? '工作日'
        : (d.days.join(',') === '0,6' ? '周末' : '每周' + d.days.map((n: number) => DAY_LABEL[n].slice(-1)).join('、')))
    return (
      <div className="page-subscribe-wechat-time">
        <h2><Ico icon="calendar" size={18} />推送时间设置</h2>
        <SubNav active="/subscribe/wechat">
        <div className="hint">
          这里的设置会**批量写入该目标下的全部公众号订阅**（共 {d.subCount} 条）：
          用户心智是「给这个群设几点推」，只改一条会出现「明明设了 20:00，早上 8 点也收到」。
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
          <label className="check">
            <input type="checkbox" checked={d.digest} onChange={ctx.toggleDigest} /> 开启每日汇总（关闭 = 有新文章即刻推送）
          </label>

          {d.digest && (
            <>
              <div className="field">
                <label>汇总时刻</label>
                <div className="btn-row wrap">
                  {d.hours.map((h: number) => (
                    <button key={h} className={'badge ' + (Number(d.hour) === h ? '' : 'bad')} data-h={h} onClick={ctx.pickHour}>{h}:00</button>
                  ))}
                </div>
                <div className="meta">只允许 6/8/12/18/20/22 点（后端白名单，其它值会被夹回 20 点）。</div>
              </div>

              <div className="field">
                <label>汇总频率：{daysText}</label>
                <div className="btn-row wrap">
                  <button className={'badge ' + (!(d.days || []).length ? '' : 'bad')} data-k="all" onClick={ctx.pickRange}>每天</button>
                  <button className={'badge ' + (d.days.join(',') === '1,2,3,4,5' ? '' : 'bad')} data-k="work" onClick={ctx.pickRange}>工作日</button>
                  <button className={'badge ' + (d.days.join(',') === '0,6' ? '' : 'bad')} data-k="week" onClick={ctx.pickRange}>周末</button>
                </div>
                <div className="btn-row wrap">
                  {[1, 2, 3, 4, 5, 6, 0].map(n => (
                    <button key={n} className={'badge ' + ((d.days || []).indexOf(n) >= 0 ? '' : 'bad')} data-n={n} onClick={ctx.toggleDay}>{DAY_LABEL[n]}</button>
                  ))}
                </div>
                <div className="meta">一个都没选 = 每天。</div>
              </div>

              <label className="check">
                <input type="checkbox" checked={d.titleOnly} onChange={ctx.toggleTitleOnly} /> 只要标题（不抓摘要，省流量但信息少）
              </label>
              <label className="check">
                <input type="checkbox" checked={d.noUpdateNotify} onChange={ctx.toggleNoUpdate} /> 没更新时不发提示
              </label>
            </>
          )}

          <div className="btn-row">
            <button className="btn" onClick={ctx.save}>{d.saving ? '保存中…' : '保存到该目标下全部订阅'}</button>
            <button className="link" onClick={() => ctx.goto('/subscribe/wechat/subs')}>返回列表</button>
          </div>
          {!d.loading && d.subCount === 0 && <div className="meta">该目标下没有公众号订阅，先添加一个再来设置时间。</div>}
        </div>
        </SubNav>
      </div>
    )
  }
})
