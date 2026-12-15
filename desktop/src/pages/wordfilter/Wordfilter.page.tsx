import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'

// 违禁词（对齐小程序 pages/wordfilter + pages/wordfilter/stats）：
// 作用域（全局/指定群）、五种匹配模式、阶梯处罚、优先级、临时禁言、批量导入、命中统计。
// 关键：正则规则必须在保存前试编译，否则存进去永不命中（假绿）。
const MATCH_TYPES = [
  { key: 'exact', label: '精确' }, { key: 'fuzzy', label: '模糊' }, { key: 'regex', label: '正则' },
  { key: 'pinyin', label: '拼音' }, { key: 'combo', label: '组合词' }
]
const ACTIONS = [
  { key: 'warn', label: '警告' }, { key: 'recall', label: '撤回' }, { key: 'mute', label: '禁言' },
  { key: 'kick', label: '踢出' }, { key: 'block', label: '拦截' }
]
const MATCH_LABEL: any = { exact: '精确', fuzzy: '模糊', regex: '正则', pinyin: '拼音', combo: '组合词' }
const ACTION_LABEL: any = { warn: '警告', recall: '撤回', mute: '禁言', kick: '踢出', block: '拦截' }

function emptyForm() {
  return { word: '', matchType: 'exact', action: 'recall', priority: '0', muteMin: '10', combo: '' }
}

export const WordfilterPage = Page({
  name: 'wordfilter',
  data: {
    scope: 'global',
    groupId: '',
    groups: [] as any[],
    list: [] as any[],
    form: emptyForm(),
    editingId: '',
    showAdd: false,
    batchText: '',
    showBatch: false,
    showStats: false,
    wfStats: null as any,
    logs: [] as any[],
    msg: '',
    msgType: 'info'
  },

  onLoad() {
    this.loadGroups()
    this.reload()
  },

  async loadGroups() {
    const res: any = await call('group/list', {})
    if (res && res.ok) this.setData({ groups: res.data || [] })
  },

  async reload() {
    const payload: any = {}
    if (this.data.scope === 'group' && this.data.groupId) payload.groupId = this.data.groupId
    const res: any = await call('wordfilter/list', payload)
    if (res && res.ok) this.setData({ list: res.data || [] })
    else this.say('加载失败：' + ((res && res.message) || ''), 'error')
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  onScope(e: any) { this.setData({ scope: e.currentTarget.dataset.key }, () => this.reload()) },
  onGroupPick(e: any) { this.setData({ groupId: e.target.value }, () => this.reload()) },

  openAdd() { this.setData({ showAdd: true, editingId: '', form: emptyForm() }) },
  openEdit(e: any) {
    const t = this.data.list.find((x: any) => x.id === e.currentTarget.dataset.id)
    if (!t) return
    this.setData({
      showAdd: true, editingId: t.id,
      form: { word: t.word, matchType: t.matchType, action: t.action, priority: String(t.priority), muteMin: String(Math.round(t.muteDuration / 60)), combo: (t.combo || []).join(',') }
    })
  },
  closeAdd() { this.setData({ showAdd: false }) },
  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: { ...this.data.form, [k]: e.target.value } })
  },

  async save() {
    const f = this.data.form
    if (!String(f.word).trim()) { this.say('违禁词不能为空', 'error'); return }
    if (f.matchType === 'regex') {
      try { new RegExp(f.word) } catch (err: any) { this.say('正则无效：' + (err && err.message), 'error'); return }
    }
    const combo = String(f.combo || '').split(/[,，\s]+/).filter(Boolean)
    if (f.matchType === 'combo' && combo.length < 2) { this.say('组合词至少需要 2 个片段', 'error'); return }

    const base: any = {
      word: String(f.word).trim(), matchType: f.matchType, ruleAction: f.action,
      priority: Number(f.priority) || 0, muteDuration: (Number(f.muteMin) || 10) * 60,
      combo, groupId: this.data.scope === 'group' ? this.data.groupId : ''
    }
    const action = this.data.editingId ? 'wordfilter/update' : 'wordfilter/add'
    if (this.data.editingId) base.id = this.data.editingId
    const res: any = await callAuto(action, base, '保存中...')
    if (res && res.ok) {
      this.setData({ showAdd: false })
      this.say(res.message || '已保存', 'success')
      this.reload()
    } else this.say('保存失败：' + ((res && res.message) || ''), 'error')
  },

  async batchAdd() {
    const text = String(this.data.batchText || '')
    if (!text.trim()) { this.say('请粘贴要导入的词', 'error'); return }
    const res: any = await callAuto('wordfilter/batch_add', {
      text, matchType: this.data.form.matchType, ruleAction: this.data.form.action,
      muteMin: Number(this.data.form.muteMin) || 10,
      groupId: this.data.scope === 'group' ? this.data.groupId : ''
    }, '导入中...')
    if (res && res.ok) {
      this.setData({ showBatch: false, batchText: '' })
      this.say(res.message || '已导入', 'success')
      this.reload()
    } else this.say('导入失败：' + ((res && res.message) || ''), 'error')
  },

  async toggle(e: any) {
    const res: any = await callAuto('wordfilter/toggle', { id: e.currentTarget.dataset.id }, '切换中...')
    if (res && res.ok) this.reload()
  },

  async remove(e: any) {
    const res: any = await callAuto('wordfilter/delete', { id: e.currentTarget.dataset.id }, '删除中...')
    if (res && res.ok) { this.say(res.message || '已删除', 'success'); this.reload() }
    else this.say('删除失败：' + ((res && res.message) || ''), 'error')
  },

  async clearAll() {
    const scopeText = this.data.scope === 'group' ? '本群规则' : '全局规则'
    const ok = await wx.showModal({ title: '清空' + scopeText, content: '将删除该作用域下全部规则，不可恢复。' })
    if (!ok || !ok.confirm) return
    const res: any = await callAuto('wordfilter/clear', { confirm: true, groupId: this.data.scope === 'group' ? this.data.groupId : '' }, '清空中...')
    if (res && res.ok) { this.say(res.message || '已清空', 'success'); this.reload() }
    else this.say('清空失败：' + ((res && res.message) || ''), 'error')
  },

  async openStats() {
    this.setData({ showStats: true, wfStats: null, logs: [] })
    const [s, l] = await Promise.all([call('wordfilter/stats', { days: 30 }), call('wordfilter/logs', { limit: 30 })])
    if (s && s.ok) this.setData({ wfStats: s.data })
    if (l && l.ok) this.setData({ logs: (l.data && l.data.list) || [] })
  },
  closeStats() { this.setData({ showStats: false }) },

  render(ctx: any) {
    const d = ctx.data
    const f = d.form
    const s = d.wfStats || {}
    const maxDay = ((s.dailyStats || []) as any[]).reduce((m: number, x: any) => Math.max(m, Number(x.count) || 0), 1)
    return (
      <div className="page-wordfilter">
        <h2>违禁词</h2>
        <div className="hint">规则按作用域生效：全局规则对该机器人所有群有效；本群规则只覆盖指定群。匹配按优先级从高到低执行。</div>

        {d.msg && (
          <div className="card"><div className="btn-row">
            <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
            <button className="link" onClick={ctx.clearMsg}>关闭</button>
          </div></div>
        )}

        <div className="card">
          <div className="btn-row wrap">
            <button className={'badge ' + (d.scope === 'global' ? '' : 'bad')} data-key="global" onClick={ctx.onScope}>全局</button>
            <button className={'badge ' + (d.scope === 'group' ? '' : 'bad')} data-key="group" onClick={ctx.onScope}>指定群</button>
            {d.scope === 'group' && (
              <select value={d.groupId} onChange={ctx.onGroupPick}>
                <option value="">（选择群）</option>
                {d.groups.map((g: any) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
            <button className="btn" onClick={ctx.openAdd}>新增规则</button>
            <button className="btn ghost" onClick={() => ctx.setData({ showBatch: !d.showBatch })}>批量导入</button>
            <button className="btn ghost" onClick={ctx.openStats}>命中统计</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新</button>
            <button className="link danger" onClick={ctx.clearAll}>清空</button>
          </div>
          {d.scope === 'group' && !d.groupId && <div className="meta">未选择群时列表显示全部规则，新增的规则会落在全局作用域。</div>}
        </div>

        {d.showAdd && (
          <div className="card">
            <b>{d.editingId ? '编辑规则' : '新增规则'}</b>
            <div className="grid">
              <div className="field"><label>违禁词</label>
                <input className="input" data-field="word" value={f.word} onChange={ctx.onForm} placeholder="精确词 / 正则表达式" />
              </div>
              <div className="field"><label>匹配模式</label>
                <select data-field="matchType" value={f.matchType} onChange={ctx.onForm}>
                  {MATCH_TYPES.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
              </div>
              <div className="field"><label>处罚动作</label>
                <select data-field="action" value={f.action} onChange={ctx.onForm}>
                  {ACTIONS.map(a => <option key={a.key} value={a.key}>{a.label}</option>)}
                </select>
              </div>
              <div className="field"><label>优先级（越大越先）</label>
                <input className="input" data-field="priority" value={f.priority} onChange={ctx.onForm} />
              </div>
              <div className="field"><label>禁言时长（分钟）</label>
                <input className="input" data-field="muteMin" value={f.muteMin} onChange={ctx.onForm} />
              </div>
            </div>
            {f.matchType === 'combo' && (
              <div className="field"><label>组合片段（逗号分隔，需同时命中）</label>
                <input className="input" data-field="combo" value={f.combo} onChange={ctx.onForm} placeholder="如：刷,单" />
              </div>
            )}
            <div className="btn-row">
              <button className="btn" onClick={ctx.save}>保存</button>
              <button className="link" onClick={ctx.closeAdd}>取消</button>
            </div>
          </div>
        )}

        {d.showBatch && (
          <div className="card">
            <b>批量导入</b>
            <div className="hint">支持换行、逗号、顿号、分号、空格分隔；单次最多 500 个词，重复词会自动跳过。</div>
            <textarea value={d.batchText} onChange={(e: any) => ctx.setData({ batchText: e.target.value })}
              placeholder={'加微信\n代开发票\n刷单'} />
            <div className="btn-row">
              <button className="btn" onClick={ctx.batchAdd}>导入</button>
              <button className="link" onClick={() => ctx.setData({ showBatch: false })}>取消</button>
            </div>
          </div>
        )}

        {d.showStats && (
          <div className="card">
            <div className="btn-row"><b>命中统计（近 30 天）</b><button className="link" onClick={ctx.closeStats}>关闭</button></div>
            <div className="meta">累计命中 {s.totalHits || 0} 次 · 今日 {s.todayHits || 0} 次</div>
            {(!s.topWords || s.topWords.length === 0) && <div className="empty">窗口内没有命中记录</div>}
            {(s.topWords || []).map((w: any) => (
              <div key={w.word} className="list-item">
                <div className="btn-row"><b>{w.word}</b><span className="meta">{w.count} 次</span></div>
                <div className="bar"><i style={{ width: Math.round(w.count / (s.topWords[0].count || 1) * 100) + '%' }} /></div>
              </div>
            ))}
            {(s.actionStats || []).length > 0 && (
              <div className="meta">处罚分布：{(s.actionStats || []).map((a: any) => (ACTION_LABEL[a.action] || a.action) + ' ' + a.count).join(' · ')}</div>
            )}
            {(s.dailyStats || []).length > 0 && (
              <div className="spark">
                {(s.dailyStats || []).map((x: any) => (
                  <i key={x.date} title={x.date + '：' + x.count + ' 次'}
                    style={{ height: Math.max(4, Math.round((Number(x.count) || 0) / maxDay * 40)) + 'px' }} />
                ))}
              </div>
            )}
            <b>命中日志</b>
            {d.logs.length === 0 && <div className="empty">暂无命中日志（webhook 接入后才有真实记录）</div>}
            {d.logs.map((l: any) => (
              <div key={l.id} className="meta">
                {new Date(l._createTime).toLocaleString('zh-CN')} · {l.word} · {ACTION_LABEL[l.action] || l.action} · {l.nickname || l.userId}
              </div>
            ))}
          </div>
        )}

        {d.list.length === 0 && <div className="card empty">当前作用域下还没有规则</div>}

        {d.list.map((r: any) => (
          <div key={r.id} className="card">
            <div className="btn-row">
              <b>{r.word}</b>
              <span className="badge">{MATCH_LABEL[r.matchType] || r.matchType}</span>
              <span className="badge">{ACTION_LABEL[r.action] || r.action}</span>
              <span className="badge">{r.scopeText}</span>
              <span className={'badge ' + (r.enabled ? '' : 'bad')}>{r.enabled ? '启用' : '停用'}</span>
              {r.priority ? <span className="meta">优先级 {r.priority}</span> : null}
            </div>
            <div className="meta">
              {r.action === 'mute' && r.muteDuration ? '禁言 ' + Math.round(r.muteDuration / 60) + ' 分钟 · ' : ''}
              {r.combo.length ? '组合：' + r.combo.join(' + ') + ' · ' : ''}
              命中 {r.hits} 次
            </div>
            <div className="sub-actions">
              <button className="link" data-id={r.id} onClick={ctx.toggle}>{r.enabled ? '停用' : '启用'}</button>
              <button className="link" data-id={r.id} onClick={ctx.openEdit}>编辑</button>
              <button className="link danger" data-id={r.id} onClick={ctx.remove}>删除</button>
            </div>
          </div>
        ))}
      </div>
    )
  }
})
