import React from 'react'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'

// 自定义菜单 + 指令面板（对齐小程序 pages/menu/menu.js）。
// 平台硬限制在这里就要拦：菜单名 ≤32 字、面板 name ≤32 / desc ≤90、单场景 ≤20 项。
// 超限 QQ 端会静默截断，属于「配了却显示不全」的假成功，所以前端先挡一道。
const SCENES = [
  { key: 'c2c', name: '单聊' }, { key: 'group', name: '群聊' },
  { key: 'channel', name: '频道' }, { key: 'dm', name: '频道私信' }
]
const NAME_MAX = 32
const DESC_MAX = 90
const PANEL_MAX = 20

// 与小程序完全一致的默认菜单（首页展示给用户的兜底内容）
const DEFAULT_MENU = [
  { type: 'send_message', name: '🌿我的花园', send_message: '/菜单 我的花园' },
  { type: 'send_message', name: '🌻花园游戏', send_message: '/菜单 花园游戏' },
  {
    type: 'menu', name: '📋更多', sub_menu_items: [
      { type: 'send_message', name: '⏰我的签到', send_message: '/签到' },
      { type: 'send_message', name: '🆔我的ID', send_message: '/我的id' },
      { type: 'send_message', name: '🌸花卉分类', send_message: '/花卉分类' }
    ]
  }
]

export const MenuPage = Page({
  name: 'menu',
  data: {
    tab: 'menu' as 'menu' | 'panel',
    buttons: [] as any[],
    configured: false,
    scene: 'group',
    panels: [] as any[],
    scenes: SCENES,
    // 菜单编辑
    mName: '', mMsg: '',
    subIndex: -1, subName: '', subMsg: '',
    // 面板编辑
    pForm: { type: 'command', name: '', desc: '', command: '', url: '' },
    msg: '', msgType: 'info'
  },

  onLoad() {
    this.loadMenu()
    this.loadPanels()
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  switchTab(e: any) { this.setData({ tab: e.currentTarget.dataset.key }) },

  // ── 菜单 ──
  async loadMenu() {
    const res: any = await call('menu/query', {})
    if (res && res.ok) this.setData({ buttons: res.data.buttons || [], configured: res.data.configured })
    else this.say('菜单加载失败：' + ((res && res.message) || ''), 'error')
  },
  onMName(e: any) { this.setData({ mName: e.target.value }) },
  onMMsg(e: any) { this.setData({ mMsg: e.target.value }) },
  addButton() {
    const name = String(this.data.mName || '').trim().slice(0, NAME_MAX)
    const msg = String(this.data.mMsg || '').trim()
    if (!name) { this.say('菜单名称不能为空', 'error'); return }
    if (!msg) { this.say('请填写点击后要发送的指令', 'error'); return }
    if (this.data.buttons.length >= 10) { this.say('一级菜单最多 10 项（平台限制）', 'error'); return }
    this.setData({
      buttons: this.data.buttons.concat([{ type: 'send_message', name, send_message: msg }]),
      mName: '', mMsg: ''
    })
  },
  removeButton(e: any) {
    const i = Number(e.currentTarget.dataset.i)
    this.setData({ buttons: this.data.buttons.filter((_: any, idx: number) => idx !== i) })
  },
  pickSubParent(e: any) { this.setData({ subIndex: Number(e.currentTarget.dataset.i) }) },
  onSubName(e: any) { this.setData({ subName: e.target.value }) },
  onSubMsg(e: any) { this.setData({ subMsg: e.target.value }) },
  addSub() {
    const i = this.data.subIndex
    if (i < 0 || i >= this.data.buttons.length) { this.say('先选择要加子项的菜单', 'error'); return }
    const name = String(this.data.subName || '').trim().slice(0, NAME_MAX)
    const msg = String(this.data.subMsg || '').trim()
    if (!name || !msg) { this.say('子菜单名称与指令都不能为空', 'error'); return }
    const buttons = this.data.buttons.slice()
    const cur = buttons[i]
    const subs = (cur.sub_menu_items || []).concat([{ type: 'send_message', name, send_message: msg }])
    if (subs.length > 5) { this.say('子菜单最多 5 项（平台限制）', 'error'); return }
    buttons[i] = { type: 'menu', name: cur.name, sub_menu_items: subs }
    this.setData({ buttons, subName: '', subMsg: '' })
  },
  async saveMenu() {
    const res: any = await callAuto('menu/set', { buttons: this.data.buttons }, '保存中...')
    if (res && res.ok) { this.say(res.message || '已保存', 'success'); this.loadMenu() }
    else this.say('保存失败：' + ((res && res.message) || ''), 'error')
  },
  async resetDefault() {
    this.setData({ buttons: JSON.parse(JSON.stringify(DEFAULT_MENU)) })
    this.say('已载入默认菜单，点「保存菜单」后生效', 'info')
  },
  async clearMenu() {
    const ok = await wx.showModal({ title: '清空菜单', content: '清空后群内菜单会变成默认样式。' })
    if (!ok || !ok.confirm) return
    const res: any = await callAuto('menu/clear', { confirm: true }, '清空中...')
    if (res && res.ok) { this.say(res.message || '已清空', 'success'); this.loadMenu() }
  },

  // ── 面板 ──
  async loadPanels() {
    const res: any = await call('panel/list', { scene: this.data.scene })
    if (res && res.ok) this.setData({ panels: res.data.panels || [] })
  },
  onScene(e: any) { this.setData({ scene: e.currentTarget.dataset.key }, () => this.loadPanels()) },
  onPForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ pForm: { ...this.data.pForm, [k]: e.target.value } })
  },
  addPanel() {
    const f = this.data.pForm
    const name = String(f.name || '').trim().slice(0, NAME_MAX)
    if (!name) { this.say('面板项名称不能为空', 'error'); return }
    if (String(f.desc || '').length > DESC_MAX) { this.say('说明最多 ' + DESC_MAX + ' 字（平台限制）', 'error'); return }
    if (f.type === 'command' && !String(f.command || '').trim()) { this.say('指令类必须填指令内容', 'error'); return }
    if (f.type === 'link' && !/^https?:\/\//i.test(String(f.url || ''))) { this.say('链接必须以 http(s):// 开头', 'error'); return }
    if (this.data.panels.length >= PANEL_MAX) { this.say('单场景最多 ' + PANEL_MAX + ' 项（平台限制）', 'error'); return }
    const item = {
      id: 'pn_' + Date.now().toString(36),
      type: f.type, name, desc: String(f.desc || '').slice(0, DESC_MAX),
      command: f.type === 'command' ? String(f.command).trim() : '',
      url: f.type === 'link' ? String(f.url).trim() : ''
    }
    this.setData({ panels: this.data.panels.concat([item]), pForm: { type: 'command', name: '', desc: '', command: '', url: '' } })
  },
  removePanelLocal(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ panels: this.data.panels.filter((p: any) => p.id !== id) })
  },
  async savePanels() {
    const res: any = await callAuto('panel/set', { scene: this.data.scene, panels: this.data.panels }, '保存中...')
    if (res && res.ok) { this.say(res.message || '已保存', 'success'); this.loadPanels() }
    else this.say('保存失败：' + ((res && res.message) || ''), 'error')
  },

  render(ctx: any) {
    const d = ctx.data
    return (
      <div className="page-menu">
        <h2>自定义菜单</h2>
        <div className="hint">菜单名 ≤{NAME_MAX} 字；面板单场景 ≤{PANEL_MAX} 项、说明 ≤{DESC_MAX} 字。超限平台会静默截断，这里已前置拦截。</div>

        {d.msg && (
          <div className="card"><div className="btn-row">
            <b className={d.msgType === 'error' ? 'err' : (d.msgType === 'success' ? 'ok' : '')}>{d.msg}</b>
            <button className="link" onClick={ctx.clearMsg}>关闭</button>
          </div></div>
        )}

        <div className="tabs">
          <button className={'tab' + (d.tab === 'menu' ? ' active' : '')} data-key="menu" onClick={ctx.switchTab}>群菜单</button>
          <button className={'tab' + (d.tab === 'panel' ? ' active' : '')} data-key="panel" onClick={ctx.switchTab}>指令面板</button>
        </div>

        {d.tab === 'menu' && (
          <>
            <div className="card">
              <b>新增一级菜单</b>
              <div className="grid">
                <div className="field"><label>名称</label><input className="input" value={d.mName} onChange={ctx.onMName} placeholder="🌿我的花园" /></div>
                <div className="field"><label>点击发送的指令</label><input className="input" value={d.mMsg} onChange={ctx.onMMsg} placeholder="/菜单 我的花园" /></div>
              </div>
              <div className="btn-row">
                <button className="btn" onClick={ctx.addButton}>添加</button>
                <button className="btn ghost" onClick={ctx.resetDefault}>载入默认菜单</button>
                <button className="btn" onClick={ctx.saveMenu}>保存菜单</button>
                <button className="link danger" onClick={ctx.clearMenu}>清空</button>
              </div>
              <div className="meta">当前 {d.buttons.length} / 10 项 · {d.configured ? '已配置（以自定义为准）' : '未配置（QQ 端用默认菜单）'}</div>
            </div>

            <div className="card">
              <b>为某个菜单添加子项</b>
              <div className="grid">
                <div className="field"><label>父菜单</label>
                  <select value={String(d.subIndex)} onChange={(e: any) => ctx.setData({ subIndex: Number(e.target.value) })}>
                    <option value="-1">（选择父菜单）</option>
                    {d.buttons.map((b: any, i: number) => <option key={i} value={String(i)}>{b.name}</option>)}
                  </select>
                </div>
                <div className="field"><label>子项名称</label><input className="input" value={d.subName} onChange={ctx.onSubName} /></div>
                <div className="field"><label>子项指令</label><input className="input" value={d.subMsg} onChange={ctx.onSubMsg} placeholder="/签到" /></div>
              </div>
              <button className="btn" onClick={ctx.addSub}>添加子项</button>
            </div>

            {d.buttons.length === 0 && <div className="card empty">还没有菜单项，可「载入默认菜单」再改</div>}
            {d.buttons.map((b: any, i: number) => (
              <div key={i} className="card">
                <div className="btn-row">
                  <b>{b.name}</b>
                  <span className="badge">{b.type === 'menu' ? '二级菜单' : '发消息'}</span>
                  {b.type !== 'menu' && <span className="meta">{b.send_message}</span>}
                  <button className="link danger" data-i={i} onClick={ctx.removeButton}>移除</button>
                </div>
                {(b.sub_menu_items || []).map((s: any, j: number) => (
                  <div key={j} className="meta">↳ {s.name} · {s.send_message}</div>
                ))}
              </div>
            ))}
          </>
        )}

        {d.tab === 'panel' && (
          <>
            <div className="card">
              <div className="btn-row wrap">
                {d.scenes.map((s: any) => (
                  <button key={s.key} className={'badge ' + (d.scene === s.key ? '' : 'bad')} data-key={s.key} onClick={ctx.onScene}>{s.name}</button>
                ))}
                <button className="btn" onClick={ctx.savePanels}>保存面板</button>
                <button className="btn ghost" onClick={ctx.loadPanels}>刷新</button>
              </div>
              <div className="meta">当前场景 {d.scene} · {d.panels.length} / {PANEL_MAX} 项</div>
            </div>

            <div className="card">
              <b>新增面板项</b>
              <div className="grid">
                <div className="field"><label>类型</label>
                  <select data-field="type" value={d.pForm.type} onChange={ctx.onPForm}>
                    <option value="command">指令类</option>
                    <option value="link">链接类</option>
                  </select>
                </div>
                <div className="field"><label>名称</label><input className="input" data-field="name" value={d.pForm.name} onChange={ctx.onPForm} /></div>
                <div className="field"><label>说明</label><input className="input" data-field="desc" value={d.pForm.desc} onChange={ctx.onPForm} /></div>
                {d.pForm.type === 'command'
                  ? <div className="field"><label>指令</label><input className="input" data-field="command" value={d.pForm.command} onChange={ctx.onPForm} placeholder="/签到" /></div>
                  : <div className="field"><label>链接</label><input className="input" data-field="url" value={d.pForm.url} onChange={ctx.onPForm} placeholder="https://" /></div>}
              </div>
              <button className="btn" onClick={ctx.addPanel}>添加</button>
            </div>

            {d.panels.length === 0 && <div className="card empty">该场景还没有面板项</div>}
            {d.panels.map((p: any) => (
              <div key={p.id} className="card">
                <div className="btn-row">
                  <b>{p.name}</b>
                  <span className="badge">{p.type === 'link' ? '链接' : '指令'}</span>
                  <span className="meta">{p.type === 'link' ? p.url : p.command}</span>
                  <button className="link danger" data-id={p.id} onClick={ctx.removePanelLocal}>移除</button>
                </div>
                {p.desc && <div className="meta">{p.desc}</div>}
              </div>
            ))}
          </>
        )}
      </div>
    )
  }
})
