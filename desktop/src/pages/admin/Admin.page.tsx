import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { AdminNav, fmtTime } from './shared'

// 后台管理 · 系统状态：机器人信息、集合计数、QQ API 可连通性、数据源模式，
// 外加**定时调度器运行态**（node-cron 是否真在跑、跑了多少轮、最近一轮结果）。
//
// 🚨 调度器这块必须给「真话」：
//    之前这里写死一句「未接入，到点不会自动发送」，属于拿静态文案冒充状态。
//    现在读的是 scheduler.status() 的真实运行态：started / runs / lastTickAt / lastPlanKey。
//    「已启动但还没跑过一轮」与「未启动」是两种不同的事故形态，分开显示。
export const AdminPage = Page({
  name: 'admin',
  data: {
    loading: true,
    stats: null as any,
    platform: null as any,
    platformErr: '' as string,
    sch: null as any,
    tick: null as any,
    ticking: false,
  },

  onLoad() { this._load() },

  async _load() {
    this.setData({ loading: true })
    // 系统状态（单用户运行态）+ 平台级统计（全工作平台）+ 调度器状态，三者互不阻塞。
    const [r, p, s] = await Promise.all([
      call('admin/stats'), call('admin/platform/stats'), call('scheduler/status')
    ])
    if (r.ok) this.setData({ stats: r.data, loading: false })
    else { this.setData({ loading: false }); wx.showToast({ title: r.message || '加载失败', icon: 'none' }) }
    if (p.ok) this.setData({ platform: p.data })
    else this.setData({ platformErr: p.message || '平台统计不可用（需平台管理员）' })
    if (s.ok) this.setData({ sch: s.data })
  },

  nav(path: string) {
    const r: any = getRouter()
    if (r) r.navigate({ url: path })
  },

  async refreshSch() {
    const s: any = await call('scheduler/status')
    if (s.ok) this.setData({ sch: s.data })
    else wx.showToast({ title: s.message || '读取调度器状态失败', icon: 'none' })
  },

  // dryRun=true 只判定到点什么、不真发；false 才真发（需要已绑定机器人 = user.botAppId）
  async runTick(e: any) {
    const dry = e.currentTarget.dataset.dry === '1'
    if (this.data.ticking) return
    this.setData({ ticking: true, tick: null })
    const r: any = await callAuto('scheduler/tick', { dryRun: dry })
    this.setData({ ticking: false })
    if (!r.ok) {
      this.setData({ tick: { ok: false, message: r.message || '执行失败', steps: [] } })
      return
    }
    this.setData({
      tick: {
        ok: !r.data.skipped,
        message: r.message || '',
        skipped: r.data.skipped || '',
        planKey: r.data.planKey || '',
        sent: r.data.sent || 0,
        steps: r.data.steps || [],
      },
    })
    this.refreshSch()
  },

  render(ctx: any) {
    const d = ctx.data
    const s = d.stats
    const sch = d.sch
    const tk = d.tick
    const started = !!(sch && sch.started)
    const ran = !!(sch && sch.lastTickAt)
    return (
      <div className="page-admin">
        <h2>后台管理 · 系统状态</h2>
        <AdminNav active="/admin" />
        {d.loading && <div className="card">加载中…</div>}
        {!d.loading && s && (
          <div>
            {/* 平台全局统计：覆盖全工作平台所有用户 / 机器人 / 群 / 订阅，非单用户口径 */}
            {!!d.platform && (
              <div className="card">
                <div className="card-title">🌐 全平台数据概览（所有用户 · 所有机器人）</div>
                <div className="hint">以下为整个工作平台的全局数据，与当前登录账号无关；仅平台管理员可见。</div>
                <div className="cards" style={{ marginTop: 10 }}>
                  <div className="card"><div className="card-big">{d.platform.counts.users}</div><div className="card-title">注册用户</div><div className="card-sub">其中管理员 {d.platform.counts.admins}</div></div>
                  <div className="card"><div className="card-big">{d.platform.counts.bots}</div><div className="card-title">注册机器人</div><div className="card-sub">在线 {d.platform.counts.botsOnline}</div></div>
                  <div className="card"><div className="card-big">{d.platform.counts.groups}</div><div className="card-title">群（全平台）</div></div>
                  <div className="card"><div className="card-big">{d.platform.counts.subscriptions}</div><div className="card-title">订阅（全平台）</div></div>
                </div>
                <div className="btn-row wrap" style={{ marginTop: 10 }}>
                  <button className="btn ghost" onClick={function () { ctx.nav('/admin/users') }}>管理全平台用户</button>
                  <button className="btn ghost" onClick={function () { ctx.nav('/admin/bots') }}>管理全平台机器人</button>
                </div>
              </div>
            )}
            {!!d.platformErr && <div className="card meta">平台数据概览：{d.platformErr}</div>}

            <div className="cards">
              <div className="card">
                <div className="card-title">数据源</div>
                <div className={'badge ' + (s.dataMode === 'memory' ? 'warn' : 'ok')}>{s.dataMode === 'cloud' ? '云端数据库' : (s.dataMode === 'mongodb' ? 'MongoDB' : '内存模式')}</div>
                <div className="card-sub">版本 {s.version}</div>
              </div>
              <div className="card">
                <div className="card-title">QQ API</div>
                <div className={'badge ' + (s.qqConfigured ? 'ok' : 'warn')}>{s.qqConfigured ? '已配置' : '未配置'}</div>
                <div className="card-sub">{s.qqConfigured ? '可真实调用' : '走 MOCK 降级'}</div>
              </div>
              <div className="card">
                <div className="card-title">机器人</div>
                <div className="card-big">{s.bot ? (s.bot.nickname || s.bot.appId) : '未绑定'}</div>
                <div className="card-sub">{s.bot ? (s.bot.isSystem ? '系统机器人' : '用户机器人') : '请先绑定'}</div>
              </div>
            </div>
            <div className="cards">
              <div className="card"><div className="card-big">{s.counts.groups}</div><div className="card-title">群数</div></div>
              <div className="card"><div className="card-big">{s.counts.subscriptions}</div><div className="card-title">订阅数</div></div>
              <div className="card"><div className="card-big">{s.counts.bots}</div><div className="card-title">机器人数</div></div>
            </div>

            <div className="card">
              <div className="card-title">定时调度器（node-cron）</div>
              {!sch && <div className="meta">读取不到调度器状态（后端版本可能较旧）。</div>}
              {!!sch && (
                <div>
                  <div className={'badge ' + (started && ran ? 'ok' : 'warn')}>
                    {started ? (ran ? '运行中' : '已启动 · 尚未跑过一轮') : '未启动'}
                  </div>
                  <div className="cards" style={{ marginTop: 10 }}>
                    <div className="stat"><span className="meta">已运行轮次</span><div className="card-big">{sch.runs || 0}</div></div>
                    <div className="stat"><span className="meta">最近一轮</span><div>{sch.lastTickAt ? fmtTime(new Date(sch.lastTickAt).getTime()) : '—'}</div></div>
                    <div className="stat"><span className="meta">计划键</span><div className="meta" style={{ fontSize: 13 }}>{sch.lastPlanKey || '—'}</div></div>
                    <div className="stat"><span className="meta">累计真实发送</span><div className="card-big">{sch.totalSend || 0}</div></div>
                  </div>
                  {sch.lastError ? <div className="err">最近一轮报错：{sch.lastError}</div> : null}
                  <BriefNote tone="info">
                    调度器每分钟判定一次：喂料 → 汇总 → 早报 → 关键词 → 定时任务。判的是<b>库里每条记录自己的 cron</b>，
                    不是进程内注册的表达式，所以改完 cron 不用重启。同一分钟只跑一轮，多进程靠库锁（40 秒 TTL）互斥。
                  </BriefNote>
                  <div className="btn-row wrap">
                    <button className="btn ghost" onClick={ctx.refreshSch}>刷新状态</button>
                    <button className="btn ghost" data-dry="1" disabled={d.ticking} onClick={ctx.runTick}>预演一轮（不真发）</button>
                    <button className="btn" data-dry="0" disabled={d.ticking} onClick={ctx.runTick}>立即执行一轮</button>
                  </div>
                  <div className="meta">
                    「立即执行」会真实发送，且只跑<b>当前绑定机器人</b>名下的订阅（没绑定机器人会直接拒绝，避免误跑别人的）。
                  </div>
                </div>
              )}
            </div>

            {!!tk && (
              <div className="card">
                <div className="card-title">本轮结果</div>
                <div className={tk.ok ? 'ok' : 'err'}>{tk.message}</div>
                {tk.planKey ? <div className="meta">计划键：{tk.planKey}</div> : null}
                {tk.steps.length === 0 && <div className="meta">没有任何环节被执行（上面的提示已说明原因）。</div>}
                {tk.steps.length > 0 && (
                  <table className="grid">
                    <thead><tr><th>环节</th><th>结果</th><th>扫描</th><th>到点</th><th>发送</th><th>失败</th><th>耗时</th></tr></thead>
                    <tbody>
                      {tk.steps.map(function (x: any) {
                        return (
                          <tr key={x.name}>
                            <td>{x.name}</td>
                            <td>{x.ok ? <span className="badge ok">ok</span> : <span className="badge bad">失败</span>}</td>
                            <td>{x.scanned}</td>
                            <td>{x.due}</td>
                            <td>{x.sent + (x.pushed || 0)}</td>
                            <td>{x.failed}</td>
                            <td className="sub-meta">{x.ms} ms</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            <div className="card meta">
              <div>更新时间：{s.generatedAt}</div>
              {!s.qqConfigured && <div className="hint">⚠️ QQ API 未配置：群信息/禁言/发消息等实时操作将返回降级结果。生产环境请设置 QQ_BOT_APP_ID / QQ_BOT_SECRET。</div>}
            </div>
          </div>
        )}
      </div>
    )
  },
})
