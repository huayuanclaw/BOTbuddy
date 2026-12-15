import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { Icon } from '@/components/Icon'

// 服务开关（对齐小程序 pages/services/services.js + services/list 契约）。
// 开关只落 bot_config(type='services')，用于控制群内该域指令是否响应；不影响桌面端页面浏览。
export const ServicesPage = Page({
  name: 'services',
  data: {
    services: [] as any[],
    loading: false,
    note: ''
  },

  onLoad() { this.load() },

  async load() {
    this.setData({ loading: true })
    const res: any = await call('services/list', {})
    if (res && res.ok) this.setData({ services: res.data || [], loading: false, note: res.message || '' })
    else this.setData({ loading: false, note: (res && res.message) || '加载失败' })
  },

  async toggle(e: any) {
    const id = e.currentTarget.dataset.id
    const cur = e.currentTarget.dataset.enabled === 'true'
    const res: any = await callAuto('services/toggle', { id, enabled: !cur }, '切换中...')
    if (res && res.ok) this.load()
    else wx.showModal({ title: '切换失败', content: (res && res.message) || '未知错误', showCancel: false })
  },

  // 带 page 的服务（如 AI 助手）给独立设置页直达入口：
  // 小程序 pages/ai 是导航里的独立页，桌面端不该让用户只在这张卡片上看到一个开关。
  // 整张卡片都可点，所以它右下角的「开关服务」按钮必须阻断冒泡，否则点开关会顺带跳页。
  goPage(e: any) {
    const p = e.currentTarget.dataset.path
    if (p) getRouter()?.navigate({ url: p })
  },

  stopProp(e: any) { e.stopPropagation() },

  render(ctx: any) {
    const d = ctx.data
    const on = d.services.filter((s: any) => s.enabled).length
    return (
      <div className="page-services">
        <h2>服务开关</h2>
        <div className="hint">已开启 {on} / {d.services.length} 项。点击宫格进入设置（AI 助手等）；关闭后群内该域指令不再响应，但历史数据保留。</div>
        {d.note && <div className="card"><span className="meta">{d.note}</span></div>}
        {d.loading && d.services.length === 0 && <div className="card empty">加载中…</div>}

        <div className="services-grid">
          {d.services.map((s: any) => (
            <div key={s.id}
              className={'service-cell' + (s.page ? ' clickable' : '')}
              data-path={s.page || ''}
              onClick={s.page ? ctx.goPage : undefined}>
              <div className="cell-top">
                <span className="cell-icon"><Icon name={s.icon || 'switch'} size={34} /></span>
                <span className={'dot ' + (s.enabled ? 'on' : 'off')} title={s.enabled ? '已开启' : '已关闭'} />
              </div>
              <div className="cell-name">{s.name}</div>
              <div className="cell-desc">{s.desc}{s.note ? ' · ' + s.note : ''}</div>
              {!s.available && <div className="cell-flag">{s.id === 'ai' ? '待配置' : '不可用'}</div>}
              <div className="cell-actions" onClick={ctx.stopProp}>
                <button className={'mini-toggle ' + (s.enabled ? 'on' : 'off')}
                  data-id={s.id} data-enabled={String(!!s.enabled)} onClick={ctx.toggle}>
                  {s.enabled ? '关闭' : '开启'}
                </button>
                {s.page && <button className="mini-set" data-path={s.page} onClick={ctx.goPage}>设置</button>}
              </div>
            </div>
          ))}
        </div>
      </div>
    )
  }
})
