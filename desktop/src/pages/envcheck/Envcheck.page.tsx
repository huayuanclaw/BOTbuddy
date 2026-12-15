import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call } from '@/lib/api'

// 环境自检（对齐小程序 pages/envcheck/envcheck.js）。
// 每一行判据都来自后端实时状态；未实现的能力（scheduler / webhook 验签）会**如实标红**，
// 不允许为了让页面「全绿」而写死 passed。
export const EnvcheckPage = Page({
  name: 'envcheck',
  data: {
    checks: [] as any[],
    summary: '',
    passed: 0,
    total: 0,
    loading: true,
    deep: false
  },

  onLoad() { this.runCheck() },

  async runCheck() {
    this.setData({ loading: true })
    const res: any = await call('env/check', { deep: this.data.deep })
    if (res && res.ok) {
      const d = res.data || {}
      this.setData({
        checks: d.checks || [], summary: d.summary || '',
        passed: d.passed || 0, total: d.total || 0, loading: false
      })
    } else {
      this.setData({ loading: false, summary: '自检失败：' + ((res && res.message) || '后端无响应') })
    }
  },

  async runDeep() {
    this.setData({ deep: true })
    await this.runCheck()
  },

  render(ctx: any) {
    const d = ctx.data
    const pct = d.total ? Math.round(d.passed / d.total * 100) : 0
    return (
      <div className="page-envcheck">
        <h2>环境自检</h2>
        <div className="hint">检查项对应真实运行态：数据库是否真的连上、QQ 凭据是否真的存在、调度器与 webhook 是否真的实现。未实现的一律标红。</div>

        <div className="card">
          <div className="btn-row">
            {/* 加载中不能显示「0 / 0 通过（0%）」——那看起来像「全部失败」，
                实际只是数据还没回来。两种状态必须区分开。 */}
            {d.loading && !d.total
              ? <b className="meta">自检中…</b>
              : <b className={d.passed === d.total && d.total > 0 ? 'ok' : 'err'}>{d.passed} / {d.total} 通过（{pct}%）</b>}
            <button className="btn ghost" onClick={ctx.runCheck} disabled={d.loading}>重新自检</button>
            <button className="btn ghost" onClick={ctx.runDeep} disabled={d.loading}>含 QQ 连通性</button>
          </div>
          <div className="bar"><i style={{ width: pct + '%' }} /></div>
          {d.summary && !d.loading && <div className="meta">{d.summary}</div>}
        </div>

        {d.loading && d.checks.length === 0 && <div className="card empty">正在读取数据库 / QQ / 调度器运行态…</div>}

        {d.checks.map((c: any) => (
          <div key={c.key} className="list-item">
            <div className="btn-row">
              <span className={'badge ' + (c.passed ? '' : 'bad')}>{c.passed ? '通过' : '未通过'}</span>
              <b>{c.label}</b>
            </div>
            <div className="meta">{c.detail}</div>
          </div>
        ))}
      </div>
    )
  }
})
