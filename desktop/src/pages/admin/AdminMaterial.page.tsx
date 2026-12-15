import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, loadChannels, fmtTime, MsgBar, Empty } from './shared'

// 素材库（对齐小程序 pages/admin/material）。与云端的真实差异：云端把字节传到
// QQ 平台素材接口（imageId + 带 TTL 的 URL）；自托管没有对象存储 ⇒ 这里是
// 「外链登记」：只登记一条公网图片直链（登记前探可达 + Content-Type），发送时用
// Markdown 图片语法下发。本地文件 / base64 / cloudFileId 一律不支持（页面里如实写明）。
export const AdminMaterialPage = Page({
  name: 'admin-material',
  data: {
    loading: true,
    items: [] as any[],
    total: 0,
    quota: 100,
    note: '',
    externalMode: true,
    groups: [] as any[],
    channels: [] as any[],
    form: { url: '', fileName: '', note: '' },
    selected: null as any,
    send: {
      targetType: 'group', targetId: '', width: '', height: '', alt: '图片', content: '',
    },
    resultMd: '',
    msg: '',
    msgType: 'info',
  },

  onLoad() {
    this.reload()
    this.loadTargets()
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },

  async loadTargets() {
    const [gs, cs] = await Promise.all([loadGroups(), loadChannels()])
    this.setData({ groups: gs, channels: cs })
  },

  async reload() {
    this.setData({ loading: true })
    const r: any = await call('material/list', {})
    if (!r.ok) {
      this.setData({ loading: false })
      this.say('加载素材失败：' + (r.message || ''), 'error')
      return
    }
    const d = r.data || {}
    this.setData({
      loading: false,
      items: d.items || [],
      total: d.total || 0,
      quota: d.quota || 100,
      note: d.note || '',
      externalMode: d.externalMode !== false,
    })
  },

  // ── 登记 ──
  onForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ form: Object.assign({}, this.data.form, { [k]: e.target.value }) })
  },

  async doUpload() {
    const url = String(this.data.form.url).trim()
    if (!/^https?:\/\//i.test(url)) {
      this.say('请填以 http(s):// 开头的公网图片直链（本机文件、base64、cloudFileId 都不支持）', 'error')
      return
    }
    const r: any = await callAuto('material/upload', {
      url: url,
      fileName: String(this.data.form.fileName || '').trim(),
      note: String(this.data.form.note || '').trim(),
    })
    if (!r.ok) { this.say('登记失败：' + (r.message || ''), 'error'); return }
    this.setData({ form: { url: '', fileName: '', note: '' } })
    this.say('已登记为外链素材（发送时会以 Markdown 图片下发）', 'ok')
    this.reload()
  },

  async remove(e: any) {
    const imageId = e.currentTarget.dataset.imageid
    const r: any = await callAuto('material/delete', { imageId: imageId })
    if (!r.ok) { this.say('删除失败：' + (r.message || ''), 'error'); return }
    this.say('已删除', 'ok')
    this.reload()
  },

  // ── 发送 ──
  pick(e: any) {
    const imageId = e.currentTarget.dataset.imageid
    const it = (this.data.items || []).filter(function (x: any) { return x.imageId === imageId })[0]
    if (!it) return
    this.setData({ selected: it, resultMd: '' })
  },
  clearPick() { this.setData({ selected: null }) },

  onSend(e: any) {
    const k = e.target.dataset.field
    this.setData({ send: Object.assign({}, this.data.send, { [k]: e.target.value }) })
  },
  onTargetType(e: any) {
    // 切换目标类型时清空已选目标：群 ID 填到频道框里必然 400，不如让用户重选
    this.setData({ send: Object.assign({}, this.data.send, { targetType: e.target.value, targetId: '' }) })
  },

  async doSend() {
    const s = this.data.send
    const sel = this.data.selected
    if (!sel) { this.say('先在列表里点一条素材（选中后才有 imageId）', 'error'); return }
    const targetId = String(s.targetId).trim()
    if (!targetId) { this.say('请选择或填写目标 ID', 'error'); return }
    const r: any = await callAuto('material/send', {
      imageId: sel.imageId,
      targetType: s.targetType,
      targetOpenid: targetId,
      width: Number(s.width) || 0,
      height: Number(s.height) || 0,
      alt: String(s.alt || '图片'),
      content: String(s.content || ''),
    })
    if (!r.ok) {
      const md = (r.data && r.data.mdContent) || ''
      if (md) this.setData({ resultMd: md })
      this.say('发送失败：' + (r.message || '') + (md ? '（正文已放到下方，可直接复制发送）' : ''), 'error')
      return
    }
    this.setData({ resultMd: (r.data && r.data.mdContent) || '' })
    this.say('已发送（messageId ' + ((r.data && r.data.messageId) || '-') + '）', 'ok')
    this.reload()
  },

  render(ctx: any) {
    const d = ctx.data
    const f = d.form
    const s = d.send
    const sel = d.selected
    const targets = s.targetType === 'channel' ? d.channels : d.groups
    return (
      <div className="page-admin">
        <h2>素材库</h2>
        <AdminNav />
        <MsgBar msg={d.msg} type={d.msgType} />

        <div className="card">
          <div className="card-title">运行模式：外链登记</div>
          <BriefNote tone="info" style={{ color: '#e6a23c' }}>
            <b>本机不存图片字节</b>：登记一条公网可直接访问的图片直链，发送时以 Markdown 图片语法（<code>![图片 #宽px #高px](url)</code>）下发。
            平台素材接口 + 对象存储未接入，所以<b>本地文件、base64、cloudFileId 都不支持</b>；
            需要本地图片时，先传到任意图床/静态站点拿到 https 直链，再来这里登记。
          </BriefNote>
          <div className="meta">
            已用 {d.total} / {d.quota} 条{d.note ? (' · ' + d.note) : ''}
          </div>
        </div>

        <div className="card">
          <div className="card-title">登记素材</div>
          <div className="field">
            <span>图片直链</span>
            <input className="input" data-field="url" value={f.url} onChange={ctx.onForm} placeholder="https://your-cdn.com/flower.png" />
          </div>
          <div className="field">
            <span>文件名</span>
            <input className="input" data-field="fileName" value={f.fileName} onChange={ctx.onForm} placeholder="留空则取链接里的文件名" />
          </div>
          <div className="field">
            <span>备注</span>
            <input className="input" data-field="note" value={f.note} onChange={ctx.onForm} placeholder="选填，最长 120 字" />
          </div>
          <div className="btn-row wrap">
            <button className="btn" onClick={ctx.doUpload}>登记</button>
            <button className="btn ghost" onClick={ctx.reload}>刷新列表</button>
          </div>
          <div className="hint">登记前会先抓取一次：链接不可达、或 Content-Type 不是图片类型（image/…）会直接拒绝 —— 免得库里躺一堆永远发不出去的素材。</div>
        </div>

        <div className="card">
          <div className="card-title">素材（{d.items.length}）</div>
          {d.loading && <div className="meta">加载中…</div>}
          {!d.loading && d.items.length === 0 && <Empty text="还没有素材。上面填一条公网图片直链即可登记第一条。" />}
          {d.items.map(function (it: any) {
            const on = sel && sel.imageId === it.imageId
            return (
              <div key={it._id || it.imageId} className="sub-card" style={on ? { border: '1px solid #07c160' } : undefined}>
                <div className="sub-main">
                  <img
                    src={it.url}
                    alt={it.fileName || '素材'}
                    style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 8, background: 'rgba(136,136,136,.15)' }}
                  />
                  <div>
                    <div className="sub-name">{it.fileName || '(未命名)'}</div>
                    <div className="sub-meta">
                      {it.imageId}
                      {it.size ? (' · ' + Math.round(it.size / 1024) + ' KB') : ''}
                      {it.createdAt ? (' · ' + fmtTime(new Date(it.createdAt).getTime())) : ''}
                      {it.lastSentAt ? (' · 上次发送 ' + fmtTime(new Date(it.lastSentAt).getTime())) : ' · 从未发送'}
                    </div>
                    <div className="meta" style={{ wordBreak: 'break-all' }}>{it.url}</div>
                  </div>
                </div>
                <div className="sub-actions">
                  <button className="btn ghost" data-imageid={it.imageId} onClick={ctx.pick}>{on ? '已选中' : '选中发送'}</button>
                  <button className="btn ghost" data-imageid={it.imageId} onClick={ctx.remove}>删除</button>
                </div>
              </div>
            )
          })}
        </div>

        <div className="card">
          <div className="card-title">发送素材</div>
          {!sel && <Empty text="先在上面列表点「选中发送」选一条素材。" />}
          {!!sel && (
            <div>
              <div className="meta" style={{ marginBottom: 8 }}>当前素材：{sel.fileName || '(未命名)'} · {sel.imageId}</div>
              <div className="field">
                <span>发送到</span>
                <select className="input" value={s.targetType} onChange={ctx.onTargetType}>
                  <option value="group">群聊</option>
                  <option value="channel">子频道</option>
                  <option value="c2c">单聊（填 openid）</option>
                </select>
              </div>
              {s.targetType !== 'c2c' && (
                <div className="field">
                  <span>目标</span>
                  <select className="input" data-field="targetId" value={s.targetId} onChange={ctx.onSend}>
                    <option value="">请选择</option>
                    {targets.map(function (t: any) {
                      const id = t.groupId || t.groupOpenid || t.channelId || t.id || ''
                      return <option key={id} value={id}>{t.name || t.channelName || id}</option>
                    })}
                  </select>
                </div>
              )}
              {s.targetType === 'c2c' && (
                <div className="field">
                  <span>openid</span>
                  <input className="input" data-field="targetId" value={s.targetId} onChange={ctx.onSend} placeholder="单聊用户的 openid（不要做 URL 编码）" />
                </div>
              )}
              <div className="field">
                <span>宽×高</span>
                <input className="input" style={{ maxWidth: 100 }} data-field="width" value={s.width} onChange={ctx.onSend} placeholder="宽" />
                <input className="input" style={{ maxWidth: 100 }} data-field="height" value={s.height} onChange={ctx.onSend} placeholder="高" />
                <span className="meta">留空则只发原图（不写尺寸）</span>
              </div>
              <div className="field">
                <span>alt</span>
                <input className="input" data-field="alt" value={s.alt} onChange={ctx.onSend} placeholder="图片替代文字" />
              </div>
              <div className="field"><span>附加文字</span></div>
              <textarea data-field="content" value={s.content} onChange={ctx.onSend} rows={3} placeholder="选填：会拼在图片前面，一起发出去"></textarea>
              <div className="btn-row wrap">
                <button className="btn" onClick={ctx.doSend}>发送</button>
                <button className="btn ghost" onClick={ctx.clearPick}>取消选择</button>
              </div>
              <div className="hint">发送走 QQ 官方接口；MOCK 模式（未配置 APP_ID/SECRET）一律判为失败并如实报错，不会假装成功。</div>
            </div>
          )}
          {d.resultMd && (
            <div>
              <div className="card-title">本次下发的正文</div>
              <pre className="pre">{d.resultMd}</pre>
            </div>
          )}
        </div>
      </div>
    )
  },
})
