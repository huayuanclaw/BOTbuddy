import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, fmtTime, MsgBar, Empty } from './shared'

// 群链接解析（对齐小程序 pages/admin/linkparser 与云端 group_services.link*）。
//
// 🚨 三条必须让用户看见的真相：
//   ① 抓不到 OG 就**留空**（ogOk:false）—— 这里绝不显示「示例标题/这是一段描述」，
//      否则用户以为解析成功了，实际群里收到的是一条空卡片。
//   ② 自动解析默认**关闭**：群里来条链接就自动回卡片 = 刷屏。开启后受四道闸门约束
//      （每条消息最多 N 条 / 冷却秒数 / 去重秒数 / 24h 上限），四个数字都由服务端夹取。
//   ③ 桌面端发预览**不带键盘按钮**（qqClient 只支持 content/msgType），页面上如实写明，
//      不要让用户以为「打开」按钮丢了。
export const AdminLinkparserPage = Page({
  name: 'admin-linkparser',
  data: {
    loading: true,
    groups: [] as any[],
    groupId: '',
    cfg: null as any,
    meta: null as any,
    wlInput: '',
    blInput: '',
    testUrl: '',
    parsed: null as any,
    parseNote: '',
    sendMd: '',
    stats: null as any,
    logs: [] as any[],
    tab: 'config',
    msg: '',
    msgType: 'info',
  },

  onLoad() { this.loadGroups() },

  async loadGroups() {
    const gs = await loadGroups()
    const first = (gs[0] && (gs[0].groupId || gs[0].groupOpenid)) || ''
    this.setData({ groups: gs, groupId: this.data.groupId || first }, () => {
      if (this.data.groupId) this.reload()
      else this.setData({ loading: false })
    })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  onGroup(e: any) { this.setData({ groupId: e.target.value }, () => this.reload()) },
  onTab(e: any) { this.setData({ tab: e.currentTarget.dataset.tab }) },

  async reload() {
    if (!this.data.groupId) { this.setData({ loading: false }); return }
    this.setData({ loading: true })
    const r: any = await call('linkparser/getConfig', { groupId: this.data.groupId })
    if (!r.ok) {
      this.setData({ loading: false })
      this.say('读取配置失败：' + (r.message || ''), 'error')
      return
    }
    const d = r.data || {}
    const cfg: any = {}
    for (const k of Object.keys(d)) {
      if (k !== 'meta') cfg[k] = d[k]
    }
    this.setData({ loading: false, cfg: cfg, meta: d.meta || null })
    this.loadStats()
    this.loadLogs()
  },

  async loadStats() {
    if (!this.data.groupId) return
    const r: any = await call('linkparser/getStats', { groupId: this.data.groupId, days: 30 })
    if (r.ok) this.setData({ stats: r.data })
  },
  async loadLogs() {
    if (!this.data.groupId) return
    const r: any = await call('linkparser/getLogs', { groupId: this.data.groupId, limit: 30 })
    if (r.ok) this.setData({ logs: r.data || [] })
  },

  // ── 配置编辑 ──
  toggle(e: any) {
    const k = e.target.dataset.field
    const v = !!e.target.checked
    this.setData({ cfg: Object.assign({}, this.data.cfg, { [k]: v }) })
  },
  onCfg(e: any) {
    const k = e.target.dataset.field
    const v = e.target.value
    this.setData({ cfg: Object.assign({}, this.data.cfg, { [k]: v }) })
  },
  onNum(e: any) {
    const k = e.target.dataset.field
    this.setData({ cfg: Object.assign({}, this.data.cfg, { [k]: e.target.value }) })
  },

  async saveCfg() {
    const c = this.data.cfg || {}
    const nums = ['autoMaxPerMessage', 'autoCooldownSec', 'autoDedupeSec', 'autoDailyCap']
    const payload: any = {}
    const bools = ['enabled', 'showTitle', 'showDescription', 'showImage', 'showFavicon', 'expandShortUrl', 'videoDirectLink', 'notifyRisk', 'autoEnabled']
    for (const k of bools) payload[k] = !!c[k]
    payload.mode = c.mode
    payload.format = c.format
    for (const k of nums) payload[k] = Number(c[k]) || 0
    const r: any = await callAuto('linkparser/updateConfig', { groupId: this.data.groupId, config: payload })
    if (!r.ok) { this.say('保存失败：' + (r.message || ''), 'error'); return }
    this.say('配置已保存（数值越界已由服务端夹回合法区间）', 'ok')
    this.reload()
  },

  // ── 白 / 黑名单 ──
  onWl(e: any) { this.setData({ wlInput: e.target.value }) },
  onBl(e: any) { this.setData({ blInput: e.target.value }) },

  async addDomain(e: any) {
    const list = e.currentTarget.dataset.list
    const value = String(list === 'wl' ? this.data.wlInput : this.data.blInput).trim()
    if (!value) { this.say('先填一个域名，如 bilibili.com', 'error'); return }
    const action = list === 'wl' ? 'linkparser/addWhitelist' : 'linkparser/addBlacklist'
    const r: any = await callAuto(action, { groupId: this.data.groupId, domain: value })
    if (!r.ok) { this.say('添加失败：' + (r.message || ''), 'error'); return }
    this.setData(list === 'wl' ? { wlInput: '' } : { blInput: '' })
    this.say('已添加 ' + value, 'ok')
    this.reload()
  },
  async removeDomain(e: any) {
    const list = e.currentTarget.dataset.list
    const domain = e.currentTarget.dataset.domain
    const action = list === 'wl' ? 'linkparser/removeWhitelist' : 'linkparser/removeBlacklist'
    const r: any = await callAuto(action, { groupId: this.data.groupId, domain: domain })
    if (!r.ok) { this.say('移除失败：' + (r.message || ''), 'error'); return }
    this.say('已移除 ' + domain, 'ok')
    this.reload()
  },

  // ── 测试解析 ──
  onTestUrl(e: any) { this.setData({ testUrl: e.target.value }) },

  async doParse() {
    const url = String(this.data.testUrl).trim()
    if (!/^https?:\/\//i.test(url)) { this.say('请填写以 http(s):// 开头的完整链接', 'error'); return }
    const r: any = await call('linkparser/parse', { groupId: this.data.groupId, url: url })
    if (!r.ok) { this.say('解析失败：' + (r.message || ''), 'error'); return }
    const d = r.data || {}
    if (!d.allowed) {
      this.setData({ parsed: d, parseNote: d.reason || '未通过过滤规则' })
      this.say('已拦截：' + (d.reason || ''), 'error')
      return
    }
    this.setData({
      parsed: d,
      parseNote: d.ogOk === false
        ? ('⚠️ ' + (d.ogNote || '该站点未提供摘要，标题/描述为空是正常结果，不是解析失败') )
        : '解析成功',
      sendMd: d.message || '',
    })
    this.say(d.ogOk === false ? '解析完成，但该站点没有可用的摘要信息（正文为空是如实结果）' : '解析成功', d.ogOk === false ? 'info' : 'ok')
    this.loadLogs()
  },

  async sendPreview() {
    const url = String(this.data.testUrl).trim()
    if (!url) { this.say('先填链接再发送', 'error'); return }
    const r: any = await callAuto('linkparser/sendPreview', { groupId: this.data.groupId, url: url })
    if (!r.ok) {
      // 失败时后端会把正文放在 data.md，方便直接复制 —— 这里也要接住，不能只报错
      const md = (r.data && r.data.md) || ''
      if (md) this.setData({ sendMd: md })
      this.say('发送失败：' + (r.message || '') + (md ? '（正文已放到下方，可复制手动发）' : ''), 'error')
      return
    }
    this.setData({ sendMd: (r.data && r.data.md) || '' })
    this.say('已发送到群' + ((r.data && r.data.keyboard === false) ? '（Markdown 文本，未带键盘按钮）' : ''), 'ok')
    this.loadLogs()
    this.loadStats()
  },

  render(ctx: any) {
    const d = ctx.data
    const c = d.cfg || {}
    const m = d.meta || { modes: [], formats: [], platforms: [], clamp: {} }
    const p = d.parsed
    const st = d.stats
    return (
      <div className="page-admin">
        <h2>链接解析</h2>
        <AdminNav />
        <MsgBar msg={d.msg} type={d.msgType} />

        <div className="card">
          <div className="field">
            <span>群</span>
            <select className="input" value={d.groupId} onChange={ctx.onGroup}>
              <option value="">请选择群</option>
              {d.groups.map(function (g: any) {
                return <option key={g.groupId || g.groupOpenid} value={g.groupId || g.groupOpenid}>{g.name}</option>
              })}
            </select>
          </div>
          <div className="tabs">
            <div className={'tab' + (d.tab === 'config' ? ' active' : '')} data-tab="config" onClick={ctx.onTab}>解析设置</div>
            <div className={'tab' + (d.tab === 'test' ? ' active' : '')} data-tab="test" onClick={ctx.onTab}>测试解析</div>
            <div className={'tab' + (d.tab === 'stats' ? ' active' : '')} data-tab="stats" onClick={ctx.onTab}>统计与流水</div>
          </div>
          <div className="hint">
            自动解析默认<b>关闭</b>：群里来一条链接就自动回卡片，很容易变成刷屏事故。开启后受四道闸门约束，
            数值由服务端夹回合法区间（填 0 或 9999 都不会生效）。
          </div>
        </div>

        {d.tab === 'config' && (
          <div className="card">
            <div className="card-title">解析设置</div>
            {d.loading && <div className="meta">加载中…</div>}
            {!d.loading && !d.cfg && <Empty text="还没选中群，或该群还没有配置（保存一次即创建）。" />}
            {!!d.cfg && (
              <div>
                <label className="check">
                  <input type="checkbox" data-field="enabled" checked={!!c.enabled} onChange={ctx.toggle} />
                  启用链接解析（总开关；关掉后 parse 一律返回「已关闭」）
                </label>
                <div className="field">
                  <span>过滤模式</span>
                  <select className="input" data-field="mode" value={c.mode || 'whitelist'} onChange={ctx.onCfg}>
                    {m.modes.map(function (x: any) { return <option key={x.key} value={x.key}>{x.label}</option> })}
                  </select>
                </div>
                <div className="field">
                  <span>卡片样式</span>
                  <select className="input" data-field="format" value={c.format || 'card'} onChange={ctx.onCfg}>
                    {m.formats.map(function (x: any) { return <option key={x.key} value={x.key}>{x.label}</option> })}
                  </select>
                </div>

                <div className="card-title" style={{ marginTop: 12 }}>展示内容</div>
                <label className="check"><input type="checkbox" data-field="showTitle" checked={!!c.showTitle} onChange={ctx.toggle} />显示标题</label>
                <label className="check"><input type="checkbox" data-field="showDescription" checked={!!c.showDescription} onChange={ctx.toggle} />显示描述</label>
                <label className="check"><input type="checkbox" data-field="showImage" checked={!!c.showImage} onChange={ctx.toggle} />显示封面图</label>
                <label className="check"><input type="checkbox" data-field="showFavicon" checked={!!c.showFavicon} onChange={ctx.toggle} />显示站点图标</label>
                <label className="check"><input type="checkbox" data-field="expandShortUrl" checked={!!c.expandShortUrl} onChange={ctx.toggle} />自动还原短链</label>
                <label className="check"><input type="checkbox" data-field="videoDirectLink" checked={!!c.videoDirectLink} onChange={ctx.toggle} />视频直链直出（B站/抖音取原始地址）</label>
                <label className="check"><input type="checkbox" data-field="notifyRisk" checked={!!c.notifyRisk} onChange={ctx.toggle} />命中黑名单时提示风险（「全部放行」模式下生效）</label>

                <div className="card-title" style={{ marginTop: 12 }}>群内自动解析</div>
                <label className="check">
                  <input type="checkbox" data-field="autoEnabled" checked={!!c.autoEnabled} onChange={ctx.toggle} />
                  开启自动解析（默认关闭，开启前请先确认白名单）
                </label>
                <div className="field">
                  <span>每条上限</span>
                  <input className="input" data-field="autoMaxPerMessage" value={String(c.autoMaxPerMessage ?? '')} onChange={ctx.onNum} placeholder="1~5" />
                </div>
                <div className="field">
                  <span>冷却(秒)</span>
                  <input className="input" data-field="autoCooldownSec" value={String(c.autoCooldownSec ?? '')} onChange={ctx.onNum} placeholder="0~3600" />
                </div>
                <div className="field">
                  <span>去重(秒)</span>
                  <input className="input" data-field="autoDedupeSec" value={String(c.autoDedupeSec ?? '')} onChange={ctx.onNum} placeholder="0~86400" />
                </div>
                <div className="field">
                  <span>24h 上限</span>
                  <input className="input" data-field="autoDailyCap" value={String(c.autoDailyCap ?? '')} onChange={ctx.onNum} placeholder="1~100" />
                </div>

                <div className="btn-row wrap">
                  <button className="btn" onClick={ctx.saveCfg}>保存设置</button>
                  <button className="btn ghost" onClick={ctx.reload}>重新读取</button>
                </div>
              </div>
            )}
          </div>
        )}

        {d.tab === 'config' && !!d.cfg && (
          <div className="card">
            <div className="card-title">白名单（{(c.whitelistDomains || []).length}）</div>
            <div className="hint">
              白名单模式下一律只放行这里的域名。清空整张表会回落到内置平台表（B站/抖音/微博/知乎…），
              不会变成「全部放行」—— 这是刻意的防呆。
            </div>
            <div className="field">
              <input className="input" value={d.wlInput} onChange={ctx.onWl} placeholder="如 bilibili.com（可带 https:// 前缀，会自动归一）" />
              <button className="btn" data-list="wl" onClick={ctx.addDomain}>添加</button>
            </div>
            {(c.whitelistDomains || []).length === 0 && <Empty text="白名单为空：当前使用内置平台表（含 B站、抖音、微博、知乎、小红书等 14 个平台）。" />}
            <div className="btn-row wrap">
              {(c.whitelistDomains || []).map(function (x: string) {
                return (
                  <span key={x} className="badge">
                    {x}
                    <span className="link danger" data-list="wl" data-domain={x} onClick={ctx.removeDomain}> ×</span>
                  </span>
                )
              })}
            </div>
          </div>
        )}

        {d.tab === 'config' && !!d.cfg && (
          <div className="card">
            <div className="card-title">黑名单（{(c.blacklistDomains || []).length}）</div>
            <div className="field">
              <input className="input" value={d.blInput} onChange={ctx.onBl} placeholder="如 ads.example.com" />
              <button className="btn" data-list="bl" onClick={ctx.addDomain}>添加</button>
            </div>
            {(c.blacklistDomains || []).length === 0 && <Empty text="黑名单为空。" />}
            <div className="btn-row wrap">
              {(c.blacklistDomains || []).map(function (x: string) {
                return (
                  <span key={x} className="badge bad">
                    {x}
                    <span className="link danger" data-list="bl" data-domain={x} onClick={ctx.removeDomain}> ×</span>
                  </span>
                )
              })}
            </div>
          </div>
        )}

        {d.tab === 'test' && (
          <div className="card">
            <div className="card-title">测试解析</div>
            <div className="field">
              <input className="input" value={d.testUrl} onChange={ctx.onTestUrl} placeholder="粘贴一条链接，如 https://www.bilibili.com/video/BV1xx" />
              <button className="btn" onClick={ctx.doParse}>解析</button>
              <button className="btn ghost" disabled={!d.groupId} onClick={ctx.sendPreview}>发到群</button>
            </div>
            <BriefNote tone="info">
              「发到群」会真实调用 QQ 接口下发一条 Markdown 消息，失败会如实报错（MOCK 模式一律判失败）。
              桌面端<b>不构造键盘按钮</b>，消息里不会出现「打开」按钮。
            </BriefNote>
            {d.parseNote && <div className={p && p.allowed === false ? 'err' : 'meta'} style={{ margin: '8px 0' }}>{d.parseNote}</div>}

            {!!p && p.allowed !== false && (
              <div>
                <div className="cards">
                  <div className="stat"><span className="meta">站点</span>{p.siteName || p.domain || '-'}</div>
                  <div className="stat"><span className="meta">域名</span>{p.domain || '-'}</div>
                  <div className="stat"><span className="meta">平台</span>{p.platform ? (p.platform.icon + ' ' + p.platform.name) : '未识别'}</div>
                  <div className="stat"><span className="meta">OG 摘要</span>{p.ogOk === false ? '未取到' : '已取到'}</div>
                </div>
                <div className="field"><span>标题</span><div>{p.title || <span className="meta">（站点未提供，如实留空）</span>}</div></div>
                <div className="field"><span>描述</span><div>{p.description || <span className="meta">（站点未提供，如实留空）</span>}</div></div>
                <div className="field"><span>图片</span><div className="meta" style={{ wordBreak: 'break-all' }}>{p.image || '（无）'}</div></div>
                <div className="field"><span>最终链接</span><div className="meta" style={{ wordBreak: 'break-all' }}>{p.url}</div></div>
                {d.sendMd && (
                  <div>
                    <div className="card-title">将发送的正文</div>
                    <pre className="pre">{d.sendMd}</pre>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {d.tab === 'stats' && (
          <div className="card">
            <div className="card-title">近 30 天</div>
            {!st && <Empty text="还没有统计数据（解析一次后才有流水）。" />}
            {!!st && (
              <div>
                <div className="cards">
                  <div className="stat"><span className="meta">解析总数</span><div className="card-big">{st.totalParsed}</div></div>
                  <div className="stat"><span className="meta">成功</span><div className="card-big">{st.successCount}</div></div>
                  <div className="stat"><span className="meta">自动触发</span><div className="card-big">{st.autoCount}</div></div>
                  <div className="stat"><span className="meta">覆盖天数</span><div className="card-big">{(st.dailyStats || []).length}</div></div>
                </div>
                <div className="card-title">按平台</div>
                {(st.platformStats || []).length === 0 && <Empty text="近 30 天没有成功/失败的解析流水。" />}
                {(st.platformStats || []).map(function (x: any) {
                  const max = (st.platformStats[0] && st.platformStats[0].count) || 1
                  return (
                    <div key={x.name} className="list-item">
                      <div className="sub-meta">{x.name} · {x.count} 次</div>
                      <div className="bar"><i style={{ width: Math.round(x.count / max * 100) + '%' }}></i></div>
                    </div>
                  )
                })}
                <div className="card-title">高频域名</div>
                {(st.topDomains || []).length === 0 && <Empty text="暂无。" />}
                {(st.topDomains || []).map(function (x: any) {
                  return <div key={x.domain} className="list-item">{x.domain || '（无域名）'}<span className="sub-meta"> · {x.count} 次</span></div>
                })}
              </div>
            )}
          </div>
        )}

        {d.tab === 'stats' && (
          <div className="card">
            <div className="card-title">最近流水（{d.logs.length}）</div>
            {d.logs.length === 0 && <Empty text="还没有解析流水。被闸门（冷却/去重/上限）跳过的不会写流水，所以这里少不代表没收到链接。" />}
            {d.logs.length > 0 && (
              <table className="grid">
                <thead><tr><th>时间</th><th>域名</th><th>平台</th><th>结果</th><th>来源</th></tr></thead>
                <tbody>
                  {d.logs.map(function (l: any) {
                    return (
                      <tr key={l.id}>
                        <td className="sub-meta">{fmtTime(new Date(l.createdAt || 0).getTime())}</td>
                        <td>{l.domain || '-'}<div className="sub-meta">{l.title || ''}</div></td>
                        <td>{l.platform || '-'}</td>
                        <td>{l.success ? <span className="badge ok">成功</span> : <span className="badge warn">{l.reason || '失败'}</span>}</td>
                        <td className="sub-meta">{l.auto ? '自动' : '手动'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    )
  },
})
