import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { Icon } from '@/components/Icon'

// 统一内容维护（2026-11-07）
// ─────────────────────────────────────────────────────────────
// 小程序停运后，「我的花园 / 花园游戏 / 同城助手」的内容散在源码常量与本地
// JSON 池里，改一句花语都得改代码。本页把这些内容做成 BOTbuddy 内可直接
// 编辑、保存、恢复默认的数据：后端 content/* 写 bot_content，QQ 网关每条
// 消息实时读覆盖，保存即生效，不必再借助 WorkBuddy 改源码。
//
// 覆盖范围：三个模块 Tab；内容组按主人命名保留「爱花卉」「同城内容」。
// 保存后呈现：卡片状态变「已自定义 · 更新时间」+ 下方用本机真实渲染链
// 生成的「QQ 实际回复」预览（不是示意文案）。
export const ContentPage = Page({
  name: 'content',
  data: {
    loading: true,
    modules: [] as any[],
    items: [] as any[],
    tab: 'plant_care' as string,
    draft: {} as Record<string, string>,
    preview: {} as Record<string, any>,
    msg: '',
    msgType: 'info',
    needBot: false,
    persisted: true,
    note: '',
    busy: '' as string,
  },

  onLoad() {
    this.reload()
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },

  async reload() {
    this.setData({ loading: true })
    const r: any = await call('content/list', {})
    if (!r.ok) {
      this.setData({ loading: false })
      this.say('加载内容失败：' + (r.message || ''), 'error')
      return
    }
    const d = r.data || {}
    const items: any[] = d.items || []
    const draft: Record<string, string> = {}
    for (const it of items) draft[it.key] = String(it.value == null ? '' : it.value)
    this.setData({
      loading: false,
      modules: d.modules || [],
      items: items,
      draft: draft,
      preview: {},
      needBot: !!d.needBot,
      persisted: d.persisted !== false,
      note: String(d.note || ''),
    })
  },

  switchTab(e: any) {
    this.setData({ tab: String(e.currentTarget.dataset.tab || '') })
  },

  onEdit(e: any) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key) return
    const draft = Object.assign({}, this.data.draft)
    draft[key] = e.target.value
    this.setData({ draft: draft })
  },

  valueOf(key: string) {
    const d: any = this.data.draft
    if (Object.prototype.hasOwnProperty.call(d, key)) return String(d[key])
    const it = (this.data.items || []).filter((x: any) => x.key === key)[0]
    return it ? String(it.value || '') : ''
  },

  async doSave(e: any) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key || this.data.busy) return
    this.setData({ busy: key })
    const value = this.valueOf(key)
    const r: any = await callAuto('content/save', { key: key, value: value })
    this.setData({ busy: '' })
    if (!r.ok) {
      this.say('保存失败：' + (r.message || ''), 'error')
      return
    }
    const d = r.data || {}
    const item = d.item
    const items = (this.data.items || []).map((x: any) => (x.key === key && item ? item : x))
    const preview = Object.assign({}, this.data.preview)
    if (d.preview) preview[key] = d.preview
    else delete preview[key]
    const draft = Object.assign({}, this.data.draft)
    draft[key] = item ? String(item.value || '') : value
    this.setData({ items: items, draft: draft, preview: preview, persisted: d.persisted !== false })
    this.say(
      (d.persisted === false ? '已保存到本机内存（数据库不可用，未持久化），当前会话内生效；' : '已保存并生效，QQ 回复将立即使用新内容；') +
      '下方为保存后的 QQ 实际回复预览。',
      d.persisted === false ? 'warn' : 'ok'
    )
  },

  async doReset(e: any) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key || this.data.busy) return
    this.setData({ busy: key })
    const r: any = await callAuto('content/reset', { key: key })
    this.setData({ busy: '' })
    if (!r.ok) {
      this.say('恢复默认失败：' + (r.message || ''), 'error')
      return
    }
    const item = (r.data && r.data.item) || null
    const items = (this.data.items || []).map((x: any) => (x.key === key && item ? item : x))
    const draft = Object.assign({}, this.data.draft)
    draft[key] = item ? String(item.value || '') : ''
    const preview = Object.assign({}, this.data.preview)
    delete preview[key]
    this.setData({ items: items, draft: draft, preview: preview })
    this.say('已恢复内置默认内容，QQ 回复不再使用覆盖值', 'ok')
  },

  async doPreview(e: any) {
    const key = String(e.currentTarget.dataset.key || '')
    if (!key || this.data.busy) return
    this.setData({ busy: key })
    const r: any = await callAuto('content/preview', { key: key, value: this.valueOf(key) })
    this.setData({ busy: '' })
    if (!r.ok) {
      this.say('预览失败：' + (r.message || ''), 'error')
      return
    }
    const preview = Object.assign({}, this.data.preview)
    preview[key] = r.data
    this.setData({ preview: preview })
    this.say('已用本机真实回复渲染链生成预览（尚未保存）', 'ok')
  },

  render(ctx: any) {
    const d = ctx.data
    const tabItems = (d.items || []).filter((x: any) => x.module === d.tab)
    const groupNames: string[] = []
    for (const it of tabItems) if (groupNames.indexOf(it.group) < 0) groupNames.push(it.group)
    return (
      <div className="page-content">
        <h2>内容维护</h2>

        <div className="card ct-intro">
          <div className="card-title">
            <Icon name="edit" size={16} /> 三模块内容，一处维护
          </div>
          <div className="ct-intro-text">
            这里编辑的内容按当前激活机器人保存在本机，<b>保存后立即作用于 QQ 回复</b>（每条消息实时读取），
            无需改源码、无需重启软件、也不必再借助 WorkBuddy。未编辑的内容继续使用内置真值；
            点「恢复默认」即删除覆盖。
          </div>
          <div className="meta">
            覆盖范围：我的花园 / 花园游戏 / 同城助手　·　内容组：爱花卉 / 花园内容 / 同城内容　·　共 {(d.items || []).length} 项
          </div>
          {d.persisted === false && (
            <div className="hint">数据库当前不可用：编辑结果仅保存在本机内存，重开软件会丢失（页面不会假装已持久化）。</div>
          )}
          {d.needBot && <div className="hint">未绑定激活机器人，内容维护不可用。</div>}
        </div>

        <div className={'ct-msg ' + (d.msgType || 'info')} style={{ display: d.msg ? 'block' : 'none' }}>
          {d.msg}
        </div>

        <div className="tabs">
          {(d.modules || []).map((m: any) => (
            <button
              key={m.key}
              className={'tab ' + (d.tab === m.key ? 'active' : '')}
              data-tab={m.key}
              onClick={ctx.switchTab}
            >
              {m.label}
              <span className="ct-tab-count">{m.count || 0}</span>
            </button>
          ))}
        </div>

        {(d.modules || []).filter((m: any) => m.key === d.tab).map((m: any) => (
          <div className="ct-module-desc" key={m.key}>{m.desc}</div>
        ))}

        {d.loading && <div className="card"><div className="meta">正在读取本机内容…</div></div>}

        {!d.loading && groupNames.map((gname: string) => (
          <div className="ct-group" key={gname}>
            <div className="ct-group-title">
              <Icon name="layers" size={16} /> {gname}
            </div>
            {tabItems.filter((x: any) => x.group === gname).map((it: any) => (
              <div className={'card ct-card' + (it.isCustom ? ' is-custom' : '')} key={it.key}>
                <div className="ct-card-head">
                  <div className="ct-card-name">
                    <b>{it.label}</b>
                    <span className="ct-key">{it.key}</span>
                  </div>
                  <span className={'badge ' + (it.isCustom ? 'ok' : '')}>
                    {it.isCustom ? '已自定义' : '内置默认'}
                  </span>
                </div>
                <div className="ct-hint">{it.hint}</div>
                <div className="ct-cmds">
                  <span className="ct-cmds-label">生效命令</span>
                  {(it.commands || []).map((c: string) => <span className="chip ct-chip" key={c}>{c}</span>)}
                </div>
                <textarea
                  className="input ct-editor"
                  data-key={it.key}
                  value={Object.prototype.hasOwnProperty.call(d.draft, it.key) ? d.draft[it.key] : String(it.value || '')}
                  onChange={ctx.onEdit}
                  spellCheck={false}
                />
                <div className="ct-meta">
                  {it.isCustom
                    ? ('已保存：' + (it.updatedAt ? String(it.updatedAt).replace('T', ' ').slice(0, 19) : '本机'))
                    : '当前显示内置默认内容'}
                  <span className="ct-type">{it.kind === 'json' ? 'JSON' : (it.kind === 'lines' ? '每行一条' : '单行文本')}</span>
                </div>
                <div className="btn-row ct-actions">
                  <button className="btn" data-key={it.key} onClick={ctx.doSave} disabled={d.busy === it.key}>
                    <Icon name="checkCircle" size={14} /> 保存并生效
                  </button>
                  <button className="btn ghost" data-key={it.key} onClick={ctx.doPreview} disabled={d.busy === it.key}>
                    <Icon name="eye" size={14} /> 预览效果
                  </button>
                  <button className="btn ghost" data-key={it.key} onClick={ctx.doReset} disabled={d.busy === it.key}>
                    <Icon name="refresh" size={14} /> 恢复默认
                  </button>
                </div>
                {d.preview[it.key] && (
                  <div className="ct-preview">
                    <div className="ct-preview-title">
                      <Icon name="chat" size={14} /> 保存后呈现效果（QQ 实际回复 · 发「{(d.preview[it.key] as any).command || it.previewCmd}」）
                    </div>
                    <pre className="ct-preview-text">{String((d.preview[it.key] as any).text || '')}</pre>
                    <div className="meta">{String((d.preview[it.key] as any).note || '')}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    )
  },
})
