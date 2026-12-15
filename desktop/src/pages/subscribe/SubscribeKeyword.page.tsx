import React from 'react'
import { Ico } from '@/components/Icon'
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { SubNav } from './shared'
import { normalizeChannels, channelPickerView, ALL_TARGET_KEY, ALL_GROUP_LABEL } from './subscribeConfig'
import {
  KW_SOURCES, KW_SOURCE_LABELS, KW_DEFAULT_SOURCES, KW_MAX_KEYWORDS, KW_MAX_ITEMS,
  KW_PUSH_TOS, KW_PUSH_TOS_CFG, KW_STYLES, KW_CRON_PRESETS,
  KW_WEEKDAY_LABELS, KW_WEEKDAY_CRON_DAYS, KW_REPEAT_OPTS, KW_FILTER_BASE,
  C2C_ALL_KEY, C2C_MANUAL_KEY,
  cfgIdxOf, pushToIdxOf, validCron5, presetLabelOf, timeFromCron, cronFromTime,
  cronLabel, cronSummary, cronFromTimeRepeat, kwScheduleCron, parseCronTimeRepeat,
  subView, filterSubs, filterByPushKind, buildC2COptions, pushResultSummary
} from './keywordConfig'
import './keyword.css'

/**
 * 关键词订阅（1:1 对齐小程序 pages/subscribe/keyword/index/index.wxml 的布局层级与设置方式）
 * ------------------------------------------------------------------
 * 层级顺序（与参考 wxml 一致，不可调换）：
 *   ① header（t-head 图标 + 标题 + 副标题）  ② loading
 *   ③ 全局配置（折叠头 + 摘要；展开体：总开关 / 抓取来源 / 默认推送方式（三态 + 频道两级）/
 *      单条最多条目 / 推送时间预设 + 自定义 / 当前生效文案 / 保存配置 + 跑一遍 + 新增订阅）
 *   ④ 订阅者列表（标题 + 计数 + 「+ 添加」；筛选查看四档；空态；订阅卡片信息层 + 编辑/测试/删除）
 *   ⑤ 一键推送（立即 / 定时段控；三开关筛选 + 计数 + 立即推送；定时写全局 cron）
 *   ⑥ 新增 / 编辑弹层（① 推送到哪里 → ② 推什么（含抓取探测）→ ③ 备注）
 *   ⑦ 底部常驻「推送结果」条（success / degraded / fail）
 *
 * 🚨 归属只按 botAppId；本页不直连数据库，9 个 action 全部是 server/src/actions/keyword.js 既有登记项。
 * 🚨 「筛选查看」只做视图过滤；「这条订阅推到哪里」一律在弹层里选，两者互不影响。
 * 🚨 一键推送三开关真实生效：按筛选逐条走 keyword_subscribe/test_push（真抓 + 真发），
 *    绝不是「摆三个开关但后端全量推」的假功能。
 * 🚨 全局配置改动需点「保存配置」，未保存时折叠头与按钮会如实标脏，不假装已生效。
 * 🚨 弹窗 fixed 居中 + 自身滚动，杜绝「点击无反应 / 黑屏」。
 */

const SOURCE_ROWS = KW_SOURCES.map(k => ({ key: k, label: KW_SOURCE_LABELS[k] || k }))
const EMPTY_DAYS = [false, false, false, false, false, false, false]

function emptyForm(): any {
  return {
    editingId: '', addUserName: '', addUserOpenid: '', addKeywords: '',
    addSources: KW_DEFAULT_SOURCES.slice(), addPushTo: 'group', addPushToIdx: 0,
    addStyle: 'list', addGroupId: '', addGroupAll: false, addChannelId: '',
    addGuildId: '', addGuildIndex: 0, addSubIndex: 0,
    addCronMode: 'global', addCronTime: '08:00', addCronRepeat: 0,
    addCronDays: EMPTY_DAYS.slice(), addCronPreview: '',
    c2cIndex: 0, addC2cAll: false, addC2cManualOpenid: '',
    addC2cIsAll: false, addC2cIsManual: true
  }
}

export const SubscribeKeywordPage = Page({
  name: 'subscribe-keyword',
  data: {
    loading: true,
    msg: '', msgType: 'info',

    // ── ③ 全局配置 ──
    cfg: {
      enabled: false, sources: KW_DEFAULT_SOURCES.slice(), maxItems: 5,
      cron: '0 8 * * *', pushTo: 'group', pushTargetId: ''
    } as any,
    meta: { sources: SOURCE_ROWS, maxKeywords: KW_MAX_KEYWORDS } as any,
    cfgOpen: false,
    cfgDirty: false,
    cfgSummary: cronSummary(false, '0 8 * * *'),
    cronMode: 'preset',
    cronCustomTime: '08:00',
    cronText: '每天 08:00',
    cfgPushToIdx: 0,
    cfgGuildNames: ['选择频道'], cfgGuildIndex: 0, cfgGuildId: '',
    cfgSubs: [] as any[], cfgSubIndex: 0,

    // ── 目标候选 ──
    groups: [] as any[], channels: [] as any[], c2cUsers: [] as any[],
    groupNames: KW_FILTER_BASE.slice(),
    filterIndex: 0,
    groupError: '',

    // ── ④ 订阅者列表 ──
    subs: [] as any[], allSubs: [] as any[], total: 0, testingId: '',

    // ── ⑥ 弹层表单 ──
    showAdd: false, saving: false, form: emptyForm(),
    addGuildNames: ['选择频道'], addSubs: [] as any[],
    c2cNames: [] as any[],
    probe: null as any, probing: false,

    // ── ⑤ 一键推送 ──
    kwPushMode: 'now', kwPushTime: '08:00', kwRepeatIdx: 0,
    kwGroupOn: true, kwChannelOn: true, kwC2COn: true,
    kwPushing: false, kwFilteredCount: 0,

    // ── ⑦ 结果条 ──
    pushStatus: null as any
  },

  onLoad() {
    // 本页 onLoad 不读 query：订阅中心「关键词订阅」入口不带目标参数（避免假上下文）。
    this.loadAll()
  },

  onUnload() {
    const t = (this as any)._pushTimer
    if (t) { clearTimeout(t); (this as any)._pushTimer = null }
  },

  async loadAll() {
    this.setData({ loading: true })
    await Promise.all([this.loadCfg(), this.loadTargets()])
    // config 与 channels 并行取回，两级 picker 回填必须等两者都就绪
    this.syncCfgChannelView()
    await this.loadSubs()
    this.setData({ loading: false })
  },

  say(text: string, type = 'info') { this.setData({ msg: text, msgType: type }) },
  clearMsg() { this.setData({ msg: '' }) },

  // ── 数据加载 ──
  async loadCfg() {
    const r = await call('keyword_subscribe/config_get', {})
    if (!r || !r.ok) {
      this.say('配置加载失败：' + ((r && r.message) || ''), 'error')
      return
    }
    const d = r.data || {}
    const c = d.config || {}
    const pushTo = c.pushTo === 'c2c' ? 'c2c' : (c.pushTo === 'channel' ? 'channel' : 'group')
    const cfg = {
      enabled: c.enabled !== false,
      sources: (Array.isArray(c.sources) && c.sources.length) ? c.sources.slice() : KW_DEFAULT_SOURCES.slice(),
      maxItems: Math.min(KW_MAX_ITEMS, Math.max(1, Number(c.maxItems) || 5)),
      cron: c.cron || '0 8 * * *',
      pushTo: pushTo,
      pushTargetId: c.pushTargetId || ''
    }
    this.setData({ cfg: cfg, meta: d.meta || this.data.meta, cfgPushToIdx: cfgIdxOf(pushTo) })
    this.initCronFromCfg()
  },

  async loadTargets() {
    const [g, c, u] = await Promise.all([
      call('group/list', {}).catch(() => null),
      call('channel/list', {}).catch(() => null),
      call('task/c2c_targets', {}).catch(() => null)
    ])
    const grows = (g && g.ok) ? (Array.isArray(g.data) ? g.data : ((g.data && g.data.list) || [])) : []
    const groups = (Array.isArray(grows) ? grows : [])
      .filter(x => x && x.alive !== false && (x.groupId || x.groupOpenid || x.id))
      .map(x => ({
        id: String(x.groupId || x.groupOpenid || x.id),
        name: String(x.name || '未命名群'),
        memberCount: Number(x.memberCount || x.member_count || 0)
      }))
    const crows = (c && c.ok && c.data && c.data.list) || []
    const channels = normalizeChannels(Array.isArray(crows) ? crows : [])
    const uraw = (u && u.ok && Array.isArray(u.data)) ? u.data : []
    const c2cUsers = buildC2COptions(uraw)
    const addView = channelPickerView(channels, '', '', { autoSoleGuild: false, autoFirst: false })
    this.setData({
      groups: groups,
      channels: channels,
      groupNames: KW_FILTER_BASE.concat(groups.map(x => x.name)),
      c2cUsers: c2cUsers,
      c2cNames: c2cUsers.map(x => x.label),
      groupError: groups.length ? '' : '暂无可用群，请先在「群管理」里同步群列表',
      addGuildNames: addView.guildNames,
      addGuildIndex: addView.guildIndex,
      addSubs: addView.subs,
      cfgGuildNames: addView.guildNames,
      cfgSubs: []
    })
    this.syncC2cFlags()
  },

  async loadSubs() {
    const r = await call('keyword_subscribe/list', {})
    if (!r || !r.ok) {
      this.say('订阅列表加载失败：' + ((r && r.message) || ''), 'error')
      ;(this as any)._rawSubs = []
      this.rebuildSubs()
      return
    }
    ;(this as any)._rawSubs = ((r.data && r.data.list) || []).slice()
    this.rebuildSubs()
  },

  // ── 两级频道 picker：真值存 id，下标只做展示；配置 / 弹层各一套，互不覆盖 ──
  chanGuildOf(channelId: string): string {
    const hit = (this.data.channels || []).filter((x: any) => x.id === channelId)[0]
    return hit ? String(hit.guildId || '') : ''
  },
  applyChannelView(scope: string, guildId: string, channelId: string, opts: any) {
    const v = channelPickerView(this.data.channels || [], guildId, channelId, opts || {})
    if (scope === 'cfg') {
      this.setData({
        cfgGuildNames: v.guildNames, cfgGuildIndex: v.guildIndex, cfgGuildId: v.guildId,
        cfgSubs: v.subs, cfgSubIndex: v.subs.findIndex(c => c.id === v.channelId),
        'cfg.pushTargetId': v.channelId
      })
      this.markDirty()
    } else {
      this.setData({
        addGuildNames: v.guildNames,
        'form.addGuildId': v.guildId, 'form.addGuildIndex': v.guildIndex,
        addSubs: v.subs,
        'form.addSubIndex': v.subs.findIndex(c => c.id === v.channelId),
        'form.addChannelId': v.channelId
      })
    }
    return v
  },
  syncCfgChannelView() {
    const tid = String((this.data.cfg && this.data.cfg.pushTargetId) || '')
    if (!tid) return
    this.applyChannelView('cfg', this.chanGuildOf(tid), tid, { autoFirst: false })
    // 回填不是用户改动：把脏标记清掉，避免「一进页面就显示未保存」
    this.setData({ cfgDirty: false, cfgSummary: cronSummary(this.data.cfg.enabled, this.data.cfg.cron) })
  },

  // ── 订阅记录 → 列表视图（原始记录留在实例上，全局时间变了可整体重算）──
  rebuildSubs() {
    const raw = (this as any)._rawSubs || []
    const mapped = raw.map((s: any) => subView(s, {
      groups: this.data.groups, channels: this.data.channels,
      globalCron: (this.data.cfg && this.data.cfg.cron) || '0 8 * * *'
    }))
    const subs = filterSubs(mapped, Number(this.data.filterIndex) || 0, this.data.groups)
    this.setData({ subs: subs, total: subs.length, allSubs: mapped })
    this.recomputeKwCount()
  },

  // ══════════════ ③ 全局配置 ══════════════
  markDirty() {
    const c = this.data.cfg || {}
    this.setData({ cfgDirty: true, cfgSummary: cronSummary(!!c.enabled, c.cron) })
  },
  toggleCfgOpen() { this.setData({ cfgOpen: !this.data.cfgOpen }) },
  initCronFromCfg() {
    const cron = String((this.data.cfg && this.data.cfg.cron) || '0 8 * * *')
    const hit = presetLabelOf(cron)
    const t = timeFromCron(cron)
    if (hit) this.setData({ cronMode: 'preset', cronCustomTime: '08:00', cronText: hit })
    else if (t) this.setData({ cronMode: 'custom', cronCustomTime: t, cronText: cronLabel(cron) + '（自定义）' })
    else this.setData({ cronMode: 'custom', cronCustomTime: '08:00', cronText: cron + '（自定义）' })
    this.markDirty()
    this.setData({ cfgDirty: false })
  },
  cfgEnabled(e: any) {
    this.setData({ 'cfg.enabled': !!e.target.checked })
    this.markDirty()
  },
  toggleCfgSource(e: any) {
    const k = e.currentTarget.dataset.key
    const cur: string[] = (this.data.cfg.sources || []).slice()
    const next = cur.indexOf(k) >= 0 ? cur.filter(x => x !== k) : cur.concat([k])
    if (!next.length) { this.say('至少保留一个抓取来源', 'error'); return }
    this.setData({ 'cfg.sources': next })
    this.markDirty()
  },
  cfgMaxItems(e: any) {
    const v = Math.min(KW_MAX_ITEMS, Math.max(1, Number(e.target.value) || 5))
    this.setData({ 'cfg.maxItems': v })
    this.markDirty()
  },
  cfgPushToChange(e: any) {
    const idx = Number(e.target.value)
    const val = (KW_PUSH_TOS_CFG[idx] || KW_PUSH_TOS_CFG[0]).val
    this.setData({ 'cfg.pushTo': val, cfgPushToIdx: idx })
    if (val === 'channel' && !this.data.cfg.pushTargetId) {
      const first = (this.data.channels || [])[0]
      if (first) this.applyChannelView('cfg', first.guildId, first.id, { autoFirst: true })
    }
    this.markDirty()
  },
  cfgGuildChange(e: any) {
    const idx = Number(e.target.value)
    const view = channelPickerView(this.data.channels || [], '', '', {})
    const gid = idx > 0 ? (view.guilds[idx - 1] || {}).id : ''
    this.applyChannelView('cfg', gid || '', '', { autoFirst: true })
  },
  cfgSubChange(e: any) {
    const idx = Number(e.target.value)
    const hit = (this.data.cfgSubs || [])[idx] || {}
    this.applyChannelView('cfg', this.data.cfgGuildId || '', hit.id || '', { autoFirst: false })
  },
  pickCronPreset(e: any) {
    const key = e.currentTarget.dataset.key
    const preset = KW_CRON_PRESETS.filter(p => p.key === key)[0]
    if (!preset) return
    if (key === 'custom') {
      const t = timeFromCron(cronFromTime(this.data.cronCustomTime)) || '08:00'
      this.setData({ cronMode: 'custom', cronCustomTime: t, 'cfg.cron': cronFromTime(t), cronText: '每天 ' + t + '（自定义）' })
    } else {
      this.setData({ cronMode: 'preset', 'cfg.cron': preset.cron, cronText: preset.label })
    }
    this.markDirty()
    this.rebuildSubs()
  },
  cronCustomTimeChange(e: any) {
    const v = String(e.target.value || '')
    const cron = cronFromTime(v)
    if (!cron) { this.say('时间格式不正确（需 HH:MM）', 'error'); return }
    this.setData({ cronCustomTime: timeFromCron(cron), 'cfg.cron': cron, cronText: cronLabel(cron) + '（自定义）' })
    this.markDirty()
    this.rebuildSubs()
  },
  async saveCfg(silent?: boolean) {
    const c = this.data.cfg || {}
    if (!(c.sources || []).length) { this.say('至少选择一个抓取来源', 'error'); return false }
    if (!validCron5(String(c.cron || ''))) {
      this.say('定时表达式需 5 段标准 cron（如 0 8 * * *）', 'error')
      return false
    }
    if (c.pushTo === 'channel' && !c.pushTargetId) {
      this.say('默认推送方式选了「推到频道」，请先选择具体子频道', 'error')
      return false
    }
    const payload = {
      enabled: c.enabled !== false, sources: c.sources,
      maxItems: Number(c.maxItems) || 5, cron: String(c.cron).trim(),
      pushTo: c.pushTo, pushTargetId: c.pushTargetId || ''
    }
    const r: any = silent
      ? await call('keyword_subscribe/config_set', payload)
      : await callAuto('keyword_subscribe/config_set', payload, '保存中...')
    if (!r || !r.ok) {
      if (!silent) this.say('保存失败：' + ((r && r.message) || ''), 'error')
      else this.say('定时写入失败：' + ((r && r.message) || ''), 'error')
      return false
    }
    const back = (r.data && r.data.config) || c
    this.setData({
      cfg: {
        enabled: back.enabled !== false,
        sources: (Array.isArray(back.sources) && back.sources.length) ? back.sources : c.sources,
        maxItems: Number(back.maxItems) || c.maxItems,
        cron: back.cron || c.cron,
        pushTo: back.pushTo || c.pushTo,
        pushTargetId: back.pushTargetId !== undefined ? back.pushTargetId : c.pushTargetId
      },
      cfgDirty: false
    })
    this.setData({ cfgSummary: cronSummary(this.data.cfg.enabled, this.data.cfg.cron) })
    this.initCronFromCfg()
    this.rebuildSubs()
    if (!silent) this.say(r.message || '配置已保存', 'success')
    return true
  },
  async runScheduled() {
    const ok = await wx.showModal({ title: '按定时规则跑一遍', content: '将立刻对所有启用的关键词订阅抓取并推送（不等定时器）。确定执行？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('keyword_subscribe/run_scheduled', {}, '执行中...')
    const d = (r && r.data) || {}
    if (r && r.ok) {
      const fails = (d.results || []).filter((x: any) => !x.ok).slice(0, 2).map((x: any) => x.reason)
      this.say((r.message || '已执行') + (d.failed ? ('；失败 ' + d.failed + ' 条：' + fails.join('；')) : ''), d.failed ? 'warn' : 'success')
      this.setPushStatus(d.failed ? 'degraded' : 'success',
        d.failed ? '本轮有订阅未推送成功' : '本轮全部推送成功',
        '检查 ' + (d.checked || 0) + ' 条 · 成功 ' + (d.pushed || 0) + ' 条 · 失败 ' + (d.failed || 0) + ' 条')
    } else {
      this.say('执行失败：' + ((r && r.message) || ''), 'error')
      this.setPushStatus('fail', '执行失败', String((r && r.message) || '未知错误'))
    }
  },

  // ══════════════ ④ 订阅者列表 ══════════════
  onFilterChange(e: any) {
    const idx = Number(e.target.value) || 0
    // 切档位只做本地重建，不再打网络：弱网时「下拉换了、列表没变」是假故障
    this.setData({ filterIndex: idx }, () => this.rebuildSubs())
  },
  patchRaw(id: string, patch: any) {
    const raw: any[] = (this as any)._rawSubs || []
    const i = raw.findIndex(x => x.id === id || x._id === id)
    if (i >= 0) raw[i] = Object.assign({}, raw[i], patch)
  },
  async toggleSub(e: any) {
    const id = e.currentTarget.dataset.id
    const it = (this.data.subs || []).filter((x: any) => x.id === id)[0]
    if (!it) return
    const r: any = await callAuto('keyword_subscribe/update', { id, enabled: !it.enabled }, '切换中...')
    if (r && r.ok) { this.patchRaw(id, { enabled: !it.enabled }); this.rebuildSubs() }
    else this.say('切换失败：' + ((r && r.message) || ''), 'error')
  },
  async removeSub(e: any) {
    const id = e.currentTarget.dataset.id
    const ok = await wx.showModal({ title: '删除订阅', content: '删除后不可恢复。确定删除该关键词订阅？' })
    if (!ok || !ok.confirm) return
    const r: any = await callAuto('keyword_subscribe/remove', { id }, '删除中...')
    if (r && r.ok) {
      ;(this as any)._rawSubs = ((this as any)._rawSubs || []).filter((x: any) => x.id !== id && x._id !== id)
      this.rebuildSubs()
      this.say(r.message || '已删除', 'success')
    } else this.say('删除失败：' + ((r && r.message) || ''), 'error')
  },
  async testPush(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ testingId: id })
    const r: any = await callAuto('keyword_subscribe/test_push', { id, maxItems: 5 }, '抓取并发送中...')
    this.setData({ testingId: '' })
    if (r && r.ok) {
      const d = r.data || {}
      this.setPushStatus('success', '推送成功',
        '已推送到 ' + (d.targetLabel || '目标') + '（' + (d.count || 0) + ' 条 · ' + (d.styleLabel || '') + '）')
    } else {
      this.setPushStatus('fail', '推送失败', String((r && r.message) || '未知错误'))
    }
  },

  // ══════════════ ⑥ 新增 / 编辑弹层 ══════════════
  openAdd() {
    const f = emptyForm()
    const users = this.data.c2cUsers || []
    // 「全部用户」刻意不放首位：默认落在具体某人，没人私聊过时落到「手动输入」
    f.c2cIndex = 0
    f.addC2cIsManual = !!(users[0] && users[0].key === C2C_MANUAL_KEY)
    const v = channelPickerView(this.data.channels || [], '', '', { autoSoleGuild: false, autoFirst: false })
    this.setData({
      showAdd: true, form: f, probe: null, probing: false,
      addGuildNames: v.guildNames, addSubs: v.subs
    })
  },
  hideAdd() { this.setData({ showAdd: false, form: emptyForm(), probe: null }) },
  formField(e: any) {
    const k = e.target.dataset.field
    if (!k) return
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ ['form.' + k]: v })
  },
  addSourceTap(e: any) {
    const k = e.currentTarget.dataset.key
    const cur: string[] = (this.data.form.addSources || []).slice()
    const next = cur.indexOf(k) >= 0 ? cur.filter(x => x !== k) : cur.concat([k])
    if (!next.length) { this.say('至少保留一个抓取来源', 'error'); return }
    this.setData({ 'form.addSources': next })
  },
  addPushToChange(e: any) {
    const idx = Number(e.target.value)
    const val = (KW_PUSH_TOS[idx] || KW_PUSH_TOS[0]).val
    this.setData({ 'form.addPushTo': val, 'form.addPushToIdx': idx })
    if (val === 'channel' && !this.data.form.addChannelId) {
      const first = (this.data.channels || [])[0]
      if (first) this.applyChannelView('add', first.guildId, first.id, { autoFirst: true })
    }
  },
  addGuildChange(e: any) {
    const idx = Number(e.target.value)
    const v = channelPickerView(this.data.channels || [], '', '', {})
    const gid = idx > 0 ? (v.guilds[idx - 1] || {}).id : ''
    this.applyChannelView('add', gid || '', '', { autoFirst: true })
  },
  addSubChange(e: any) {
    const idx = Number(e.target.value)
    const hit = (this.data.addSubs || [])[idx] || {}
    this.applyChannelView('add', this.data.form.addGuildId || '', hit.id || '', { autoFirst: false })
  },
  addStyleChange(e: any) {
    const idx = Number(e.target.value)
    this.setData({ 'form.addStyle': (KW_STYLES[idx] || KW_STYLES[0]).val })
  },
  syncC2cFlags() {
    const users = this.data.c2cUsers || []
    const hit = users[Number(this.data.form.c2cIndex) || 0] || {}
    this.setData({
      'form.addC2cIsAll': hit.key === C2C_ALL_KEY,
      'form.addC2cIsManual': hit.key === C2C_MANUAL_KEY,
      'form.addC2cAll': hit.key === C2C_ALL_KEY
    })
  },
  addC2cChange(e: any) {
    this.setData({ 'form.c2cIndex': Number(e.target.value) || 0 }, () => this.syncC2cFlags())
  },
  addCronModeTap(e: any) {
    this.setData({ 'form.addCronMode': e.currentTarget.dataset.mode }, () => this.setCronPreview())
  },
  addCronTimeChange(e: any) {
    const v = String(e.target.value || '')
    const at = timeFromCron(cronFromTime(v))
    if (!at) { this.say('时间格式不正确（需 HH:MM）', 'error'); return }
    this.setData({ 'form.addCronTime': at }, () => this.setCronPreview())
  },
  addCronRepeatTap(e: any) {
    this.setData({ 'form.addCronRepeat': Number(e.currentTarget.dataset.rep) || 0 }, () => this.setCronPreview())
  },
  addCronDayTap(e: any) {
    const i = Number(e.currentTarget.dataset.di)
    const days = (this.data.form.addCronDays || EMPTY_DAYS).slice()
    days[i] = !days[i]
    this.setData({ 'form.addCronDays': days }, () => this.setCronPreview())
  },
  setCronPreview() {
    const f = this.data.form
    const sel: number[] = []
    for (let i = 0; i < KW_WEEKDAY_LABELS.length; i++) {
      if (f.addCronDays && f.addCronDays[i]) sel.push(KW_WEEKDAY_CRON_DAYS[i])
    }
    const cron = cronFromTimeRepeat(f.addCronTime, Number(f.addCronRepeat) || 0, sel)
    const prefix = Number(f.addCronRepeat) === 1 ? '工作日 '
      : (Number(f.addCronRepeat) === 2 ? '周末 '
        : (Number(f.addCronRepeat) === 3 ? (sel.length ? KW_WEEKDAY_LABELS.filter((_, i) => f.addCronDays[i]).join('、') + ' ' : '未选星期 · ') : '每天 '))
    this.setData({ 'form.addCronPreview': cron ? (prefix + f.addCronTime + ' · ' + cron) : '请选择时间 / 星期' })
  },
  editSub(e: any) {
    const id = e.currentTarget.dataset.id
    const s = (this.data.subs || []).filter((x: any) => x.id === id)[0]
    if (!s) return
    const f = emptyForm()
    f.editingId = id
    f.addUserName = s.userName || ''
    f.addUserOpenid = s.userOpenid || ''
    f.addKeywords = (s.keywords || []).join(' ')
    f.addSources = (Array.isArray(s.sources) && s.sources.length) ? s.sources.slice() : KW_DEFAULT_SOURCES.slice()
    f.addPushTo = s.pushTo === 'c2c' ? 'c2c' : (s.pushTo === 'channel' ? 'channel' : 'group')
    f.addPushToIdx = pushToIdxOf(f.addPushTo)
    f.addStyle = s.style || 'list'
    f.addGroupId = s.groupAll ? ALL_TARGET_KEY : (s.groupOpenid || '')
    f.addGroupAll = !!s.groupAll
    f.addChannelId = s.channelId || ''
    const cron = String(s.cron || '').trim()
    const parsed = cron ? parseCronTimeRepeat(cron) : null
    if (cron && parsed) {
      f.addCronMode = 'custom'
      f.addCronTime = parsed.time
      f.addCronRepeat = parsed.repeat
      f.addCronDays = KW_WEEKDAY_LABELS.map((_, i) => parsed.days.indexOf(KW_WEEKDAY_CRON_DAYS[i]) >= 0)
    } else if (cron) {
      // 复杂 cron：不硬解析成整点，原样保留在预览里，避免编辑时静默改掉用户设置
      f.addCronMode = 'custom'
      f.addCronPreview = cron + '（复杂表达式，保存时将原样保留）'
    }
    const users = this.data.c2cUsers || []
    if (s.c2cAll) {
      const i = users.findIndex((u: any) => u.key === C2C_ALL_KEY)
      f.c2cIndex = i >= 0 ? i : 0
      f.addC2cAll = true
      f.addC2cIsAll = true
      f.addC2cIsManual = false
    } else if (s.userOpenid) {
      const i = users.findIndex((u: any) => u.openid && u.openid === s.userOpenid)
      if (i >= 0) { f.c2cIndex = i; f.addC2cIsManual = false }
      else {
        const j = users.findIndex((u: any) => u.key === C2C_MANUAL_KEY)
        f.c2cIndex = j >= 0 ? j : 0
        f.addC2cManualOpenid = s.userOpenid
        f.addC2cIsManual = true
      }
    }
    const v = channelPickerView(this.data.channels || [], this.chanGuildOf(s.channelId || ''), s.channelId || '', { autoFirst: false })
    f.addGuildId = v.guildId
    f.addGuildIndex = v.guildIndex
    f.addSubIndex = v.subs.findIndex(c => c.id === v.channelId)
    this.setData({
      showAdd: true, form: f, probe: null, probing: false,
      addGuildNames: v.guildNames, addSubs: v.subs
    })
    if (f.addCronMode === 'custom' && parsed) this.setCronPreview()
  },

  // 抓取探测（只抓不发）：逐源回答「哪个源真的能出数」
  async probeFetch() {
    const f = this.data.form
    const kw = String(f.addKeywords || '').trim()
    if (!kw) { this.say('请先填写关键词再探测', 'error'); return }
    this.setData({ probing: true, probe: null })
    const r = await call('keyword_subscribe/fetch_probe', { keywords: kw, sources: f.addSources, maxItems: 5 })
    this.setData({ probing: false })
    if (!r || !r.ok) { this.say('探测失败：' + ((r && r.message) || ''), 'error'); return }
    this.setData({ probe: r.data })
    this.say(r.message || '探测完成', (r.data && r.data.count) ? 'success' : 'warn')
  },

  async submitAdd() {
    const f = this.data.form
    const kw = String(f.addKeywords || '').trim()
    if (!kw) { this.say('请填写关键词（空格或逗号分隔）', 'error'); return }
    if (!(f.addSources || []).length) { this.say('至少选择一个抓取来源', 'error'); return }
    let cron = ''
    if (f.addCronMode === 'custom') {
      const sel: number[] = []
      for (let i = 0; i < KW_WEEKDAY_LABELS.length; i++) {
        if (f.addCronDays && f.addCronDays[i]) sel.push(KW_WEEKDAY_CRON_DAYS[i])
      }
      // 复杂 cron 编辑回填时未解析成功 ⇒ 原样保留，绝不静默改成跟随全局
      const kept = /（复杂表达式/.test(String(f.addCronPreview || ''))
        ? String(f.addCronPreview || '').split('（')[0]
        : ''
      cron = kept || cronFromTimeRepeat(f.addCronTime, Number(f.addCronRepeat) || 0, sel)
      if (!cron) { this.say('自定义时间未选完整（时间 / 星期）', 'error'); return }
      if (!validCron5(cron)) { this.say('推送时间表达式不正确（需 5 段标准 cron）', 'error'); return }
    }
    const users = this.data.c2cUsers || []
    const c2cHit = users[Number(f.c2cIndex) || 0] || {}
    const c2cAll = !!(f.addPushTo === 'c2c' && c2cHit.key === C2C_ALL_KEY)
    const c2cManual = !!(f.addPushTo === 'c2c' && c2cHit.key === C2C_MANUAL_KEY)
    const userOpenid = f.addPushTo === 'c2c'
      ? (c2cAll ? '' : (c2cManual ? String(f.addC2cManualOpenid || '').trim() : String(c2cHit.openid || '')))
      : (f.addPushTo === 'group' ? String(f.addUserOpenid || '').trim() : '')
    if (f.addPushTo === 'group' && !f.addGroupId) { this.say('请选择目标群', 'error'); return }
    if (f.addPushTo === 'channel' && !f.addChannelId) { this.say('请选择目标子频道', 'error'); return }
    if (f.addPushTo === 'c2c' && !c2cAll && !userOpenid) { this.say('私聊需要选择对象或手动填 OpenID', 'error'); return }
    // 「全部群聊」哨兵 → groupAll=true，groupOpenid 留空（名单在推送时动态展开）
    const groupAll = !!(f.addPushTo === 'group' && String(f.addGroupId) === ALL_TARGET_KEY)
    const groupOpenid = f.addPushTo === 'group' ? (groupAll ? '' : String(f.addGroupId)) : ''
    const payload: any = {
      keywords: kw, sources: f.addSources, pushTo: f.addPushTo, style: f.addStyle,
      cron: cron, enabled: true, userName: String(f.addUserName || '').trim(),
      groupOpenid: groupOpenid, groupAll: groupAll,
      channelId: f.addPushTo === 'channel' ? f.addChannelId : '',
      userOpenid: userOpenid, c2cAll: c2cAll
    }
    const isEdit = !!f.editingId
    if (isEdit) payload.id = f.editingId
    this.setData({ saving: true })
    const r: any = await callAuto(isEdit ? 'keyword_subscribe/update' : 'keyword_subscribe/add', payload, '保存中...')
    this.setData({ saving: false })
    if (r && r.ok) {
      this.setData({ showAdd: false, form: emptyForm(), probe: null })
      this.say(r.message || '已保存', 'success')
      this.loadSubs()
    } else this.say('保存失败：' + ((r && r.message) || ''), 'error')
  },

  // ══════════════ ⑤ 一键推送 ══════════════
  onKwPushMode(e: any) { this.setData({ kwPushMode: e.currentTarget.dataset.mode }) },
  onKwTime(e: any) {
    const v = String(e.target.value || '')
    const at = timeFromCron(cronFromTime(v))
    if (!at) { this.say('时间格式不正确（需 HH:MM）', 'error'); return }
    this.setData({ kwPushTime: at })
  },
  onKwRepeat(e: any) { this.setData({ kwRepeatIdx: Number(e.target.value) || 0 }) },
  onKwSwitch(e: any) {
    const kind = e.currentTarget.dataset.kind
    const on = !!e.target.checked
    const patch: any = {}
    if (kind === 'group') patch.kwGroupOn = on
    else if (kind === 'channel') patch.kwChannelOn = on
    else if (kind === 'c2c') patch.kwC2COn = on
    else return
    this.setData(patch, () => this.recomputeKwCount())
  },
  recomputeKwCount() {
    const n = filterByPushKind(this.data.allSubs || [], this.data.kwGroupOn, this.data.kwChannelOn, this.data.kwC2COn).length
    this.setData({ kwFilteredCount: n })
  },
  async kwPushNow() {
    if (this.data.kwPushing) return
    const list = filterByPushKind(this.data.allSubs || [], this.data.kwGroupOn, this.data.kwChannelOn, this.data.kwC2COn)
    if (!list.length) { this.say('没有符合筛选的订阅', 'error'); return }
    this.setData({ kwPushing: true, pushStatus: null })
    let okCount = 0, degraded = 0, failCount = 0
    const failNames: string[] = []
    for (const s of list) {
      let r: any = null
      try { r = await call('keyword_subscribe/test_push', { id: s.id }) }
      catch (err: any) { r = { ok: false, message: String((err && err.message) || err) } }
      if (r && r.ok) {
        if (r.data && r.data.sendMode === 'text') degraded++
        else okCount++
      } else {
        failCount++
        if (s.whoText) failNames.push(s.whoText)
      }
    }
    this.setData({ kwPushing: false })
    const res = pushResultSummary(okCount, degraded, failCount, failNames)
    this.setPushStatus(res.type, res.title, res.detail)
  },
  async kwSetSchedule() {
    const t = String(this.data.kwPushTime || '08:00')
    const cron = cronFromTime(t)
    if (!cron) { this.say('时间格式不正确（需 HH:MM）', 'error'); return }
    // 星期域一律由纯函数构造（下标 4），绝不手拼 parts[3]（那是月域，会让「仅工作日」静默失效）
    const full = kwScheduleCron(t, Number(this.data.kwRepeatIdx) || 0)
    if (!full) { this.say('时间格式不正确（需 HH:MM）', 'error'); return }
    this.setData({ 'cfg.cron': full, kwPushTime: timeFromCron(cron) || '08:00' })
    const saved = await this.saveCfg(true)
    if (!saved) return
    this.say('已设置定时：' + cronLabel(full), 'success')
    this.setPushStatus('success', '定时推送已设置', '当前生效：' + cronLabel(full) + '，由既有调度器到点抓取并推送全部启用订阅。')
  },

  // ══════════════ ⑦ 底部结果条 ══════════════
  setPushStatus(type: string, title: string, detail: string) {
    const t = (this as any)._pushTimer
    if (t) { clearTimeout(t); (this as any)._pushTimer = null }
    this.setData({ pushStatus: { type, title, detail } })
    if (type === 'success') {
      ;(this as any)._pushTimer = setTimeout(() => {
        if (this.data.pushStatus && this.data.pushStatus.type === 'success') this.setData({ pushStatus: null })
        ;(this as any)._pushTimer = null
      }, 5000)
    }
  },
  dismissPushStatus() {
    const t = (this as any)._pushTimer
    if (t) { clearTimeout(t); (this as any)._pushTimer = null }
    this.setData({ pushStatus: null })
  },

  render(ctx: any) {
    const d = ctx.data
    const c = d.cfg || {}
    const f = d.form || emptyForm()
    const srcRows: any[] = (d.meta && d.meta.sources) || SOURCE_ROWS
    const pr = d.probe
    const ps = d.pushStatus
    const cfgChans: any[] = d.cfgSubs || []
    const addChans: any[] = d.addSubs || []
    const c2cNames: string[] = d.c2cNames || []
    const isChannel = c.pushTo === 'channel'
    const addIsChannel = f.addPushTo === 'channel'
    const addIsC2c = f.addPushTo === 'c2c'
    const addIsGroup = f.addPushTo === 'group'
    const isNow = d.kwPushMode === 'now'

    return (
      <div className="kwc-page">
        <div className="kwc-header">
          <div className="kwc-t-head">
            <span className="kwc-sig" />
            <span className="kwc-title">关键词订阅</span>
          </div>
        </div>
        {/* 页头两行说明：与其他子页统一形态（原 kwc-sub 单行并入两行说明） */}
        <div className="hint subnav-hint">
          <span className="subnav-hint-line">群成员在群里发「订阅 关键词」即可自助订阅；多用户版，数据存库。</span>
          <span className="subnav-hint-line">「全局配置」里设来源与生效时间（默认收起）；下方逐个管理关键词与订阅者。</span>
        </div>
        <SubNav active="/subscribe/keyword">

        {d.msg && (
          <div className={'kwc-msg is-' + d.msgType}>
            <span>{d.msg}</span>
            <button className="kwc-msg-close" onClick={ctx.clearMsg}><Ico icon="close" size={12} /></button>
          </div>
        )}
        {d.loading && <div className="kwc-loading">加载中…</div>}

        {!d.loading && (
          <div className="kwc-body">

            {/* ③ 全局配置（默认收起，收起态常显总开关 + 全局生效时间） */}
            <div className="kwc-card">
              <div className="kwc-cfg-head" onClick={ctx.toggleCfgOpen}>
                <span className="kwc-cfg-title"><Ico icon="settings" size={15} />全局配置</span>
                <span className="kwc-cfg-summary">{d.cfgSummary}</span>
                {d.cfgDirty && <span className="kwc-cfg-dirty">未保存</span>}
                <span className={'kwc-cfg-arrow' + (d.cfgOpen ? ' is-open' : '')}>▾</span>
              </div>

              {d.cfgOpen && (
                <div className="kwc-cfg-body">
                  <div className="kwc-row">
                    <span className="kwc-row-label">总开关</span>
                    <label className="kwc-switch">
                      <input type="checkbox" checked={!!c.enabled} onChange={ctx.cfgEnabled} />
                      <span className="kwc-switch-track" />
                      <span className="kwc-switch-text">{c.enabled ? '启用关键词订阅' : '已关闭关键词订阅'}</span>
                    </label>
                  </div>
                  <div className="kwc-help">开启后，按下方「推送时间」定时抓取各订阅者关键词并推送（改动需点「保存配置」）。</div>

                  <div className="kwc-field">
                    <label className="kwc-label">抓取来源</label>
                    <div className="kwc-chips">
                      {srcRows.map((s: any) => (
                        <button key={s.key} type="button"
                          className={'kwc-chip' + ((c.sources || []).indexOf(s.key) >= 0 ? ' on' : '')}
                          data-key={s.key} onClick={ctx.toggleCfgSource}>{s.label}</button>
                      ))}
                    </div>
                    <div className="kwc-help">推荐保留「新浪新闻」（实测最稳）；微博 / 知乎常被风控拦截（432 / 403），百度偶发验证码。所选来源全部抓不到时会自动回退到新浪新闻，不会推空。</div>
                  </div>

                  <div className="kwc-field">
                    <label className="kwc-label">默认推送方式（群成员自助订阅的回退值）</label>
                    <select className="kwc-select" value={d.cfgPushToIdx} onChange={ctx.cfgPushToChange}>
                      {KW_PUSH_TOS_CFG.map((t: any, i: number) => <option key={t.val} value={i}>{t.label}</option>)}
                    </select>
                    <div className="kwc-help">实际推送以「每个订阅者各自设置的目标」为准；此处仅作为群成员在群里发「订阅 关键词」时的默认目标。</div>
                  </div>

                  {isChannel && (
                    <div className="kwc-field">
                      <label className="kwc-label">默认频道（Guild）<span className="kwc-req">*</span></label>
                      <select className="kwc-select" value={d.cfgGuildIndex} onChange={ctx.cfgGuildChange}>
                        {(d.cfgGuildNames || []).map((n: string, i: number) => <option key={i} value={i}>{n}</option>)}
                      </select>
                      <label className="kwc-label kwc-label-sub">默认子频道（Channel）<span className="kwc-req">*</span></label>
                      <select className="kwc-select"
                        value={cfgChans.length ? (d.cfgSubIndex < 0 ? -1 : d.cfgSubIndex) : -1}
                        onChange={ctx.cfgSubChange} disabled={!cfgChans.length}>
                        <option value={-1}>选择子频道</option>
                        {cfgChans.map((x: any, i: number) => <option key={x.id} value={i}>{x.name}</option>)}
                      </select>
                      <div className="kwc-help">群成员自助订阅时，快讯将直接推到该子频道（无需 @成员、不占用群消息）；频道订阅不归属任何群，会在下方订阅者列表里单列成档。</div>
                    </div>
                  )}

                  <div className="kwc-grid">
                    <div className="kwc-field">
                      <label className="kwc-label">单条最多条目</label>
                      <input className="kwc-input" type="number" min={1} max={KW_MAX_ITEMS}
                        value={String(c.maxItems || 5)} onChange={ctx.cfgMaxItems} />
                    </div>
                    <div className="kwc-field">
                      <label className="kwc-label">推送时间（定时发送）</label>
                      <div className="kwc-chips">
                        {KW_CRON_PRESETS.map((p: any) => (
                          <button key={p.key} type="button"
                            className={'kwc-chip' + (p.key === 'custom' ? (d.cronMode === 'custom' ? ' on' : '') : (p.cron === c.cron ? ' on' : ''))}
                            data-key={p.key} onClick={ctx.pickCronPreset}>{p.label}</button>
                        ))}
                      </div>
                      {d.cronMode === 'custom' && (
                        <div className="kwc-inline">
                          <span className="kwc-label">自定义时间</span>
                          <input className="kwc-input kwc-time" type="time" value={d.cronCustomTime} onChange={ctx.cronCustomTimeChange} />
                        </div>
                      )}
                      <div className="kwc-help">当前生效：{d.cronText}。兜底默认值在本地配置，页面设置优先。</div>
                    </div>
                  </div>

                  <div className="kwc-btn-row">
                    <button className="kwc-btn is-main" onClick={() => ctx.saveCfg(false)}>
                      {d.cfgDirty ? '保存配置（有未保存修改）' : '保存配置'}
                    </button>
                    <button className="kwc-btn" onClick={ctx.runScheduled}>按定时规则跑一遍</button>
                    <button className="kwc-link" onClick={ctx.openAdd}>新增订阅</button>
                  </div>
                </div>
              )}
            </div>

            {/* ④ 订阅者列表 */}
            <div className="kwc-card">
              <div className="kwc-card-head">
                <span className="kwc-card-title">订阅者（{d.total}）</span>
                <button className="kwc-btn is-main kwc-add-btn" onClick={ctx.openAdd}>＋ 添加</button>
              </div>

              <div className="kwc-field">
                <label className="kwc-label">筛选查看</label>
                <select className="kwc-select" value={d.filterIndex} onChange={ctx.onFilterChange}>
                  {(d.groupNames || []).map((n: string, i: number) => <option key={i} value={i}>{n}</option>)}
                </select>
              </div>
              {d.groupError && <div className="kwc-help is-warn"><Ico icon="alert" size={13} />{d.groupError}</div>}
              <div className="kwc-help">这里只用来筛选列表：全部订阅 / 频道订阅 / 私聊订阅 / 某个群。选「某个群」只显示该群的订阅；频道订阅与私聊订阅不归属任何群，请切到各自档位查看。要指定「一条订阅推到哪里」，请点「＋ 添加」在弹层里选目标，两者互不影响。</div>

              {(d.subs || []).length === 0 && (
                <div className="kwc-empty">
                  <div className="kwc-empty-icon"><Ico icon="file" size={24} /></div>
                  <div>{d.filterIndex === 1 ? '暂无频道订阅。点「＋ 添加」→ 推送方式选「推到频道」即可。'
                    : (d.filterIndex === 2 ? '暂无私聊订阅。点「＋ 添加」→ 推送方式选「私聊成员」即可。'
                      : (d.filterIndex >= 3 ? '该群暂无订阅。群成员在群里发「订阅 关键词」即可自助订阅，或点「＋ 添加」代加。'
                        : '暂无订阅。群成员在 QQ 群发「订阅 关键词」即可自助订阅，或点「＋ 添加」代加。'))}</div>
                </div>
              )}

              {(d.subs || []).map((s: any) => (
                <div className="kwc-sub-item" key={s.id}>
                  <div className="kwc-sub-top">
                    <div className="kwc-sub-who">
                      <div className="kwc-sub-name-row">
                        <span className="kwc-sub-name">{s.whoText}</span>
                        {s.isChannel && <span className="kwc-tag-ch"><Ico icon="channel" size={12} />频道</span>}
                      </div>
                      <div className="kwc-sub-meta">
                        {s.pushToText}{s.targetText ? ' · ' + s.targetText : ''} · {s.srcText} · {s.styleText}
                      </div>
                      <div className={s.timeIsGlobal ? 'kwc-sub-time is-global' : 'kwc-sub-time'}><Ico icon="calendar" size={12} />{s.timeText}</div>
                    </div>
                    <label className="kwc-switch">
                      <input type="checkbox" checked={s.enabled !== false} data-id={s.id} onChange={ctx.toggleSub} />
                      <span className="kwc-switch-track" />
                    </label>
                  </div>
                  <div className="kwc-sub-kw">{s.kwText}</div>
                  <div className="kwc-sub-ops">
                    <button className="kwc-op" data-id={s.id} onClick={ctx.editSub}>编辑</button>
                    <button className="kwc-op kwc-op-test" data-id={s.id} onClick={ctx.testPush} disabled={d.testingId === s.id}>
                      {d.testingId === s.id ? '推送中…' : '测试'}
                    </button>
                    <button className="kwc-op kwc-op-danger" data-id={s.id} onClick={ctx.removeSub}>删除</button>
                  </div>
                </div>
              ))}
            </div>

            {/* ⑤ 一键推送 */}
            <div className="kwc-card">
              <div className="kwc-card-title"><Ico icon="send" size={16} />一键推送</div>
              <div className="kwc-help">对关键词订阅立即抓取并按各自目标推送。下方三开关用于筛选「要推哪几类订阅」；「立即推送」按筛选当场逐条发送，「定时推送」则写入全局定时（由既有调度器到点推送）。立即推送不受上方「筛选查看」影响。</div>
              <div className="kwc-seg">
                <button className={'kwc-seg-item' + (isNow ? ' on' : '')} data-mode="now" onClick={ctx.onKwPushMode}><Ico icon="bolt" size={13} />立即推送一次</button>
                <button className={'kwc-seg-item' + (!isNow ? ' on' : '')} data-mode="schedule" onClick={ctx.onKwPushMode}><Ico icon="calendar" size={13} />定时推送</button>
              </div>

              {isNow ? (
                <div>
                  <label className="kwc-switch kwc-switch-row">
                    <input type="checkbox" checked={!!d.kwGroupOn} data-kind="group" onChange={ctx.onKwSwitch} />
                    <span className="kwc-switch-track" />
                    <span className="kwc-switch-text"><Ico icon="group" size={13} />目标群（群广播 / 群@）</span>
                  </label>
                  <label className="kwc-switch kwc-switch-row">
                    <input type="checkbox" checked={!!d.kwChannelOn} data-kind="channel" onChange={ctx.onKwSwitch} />
                    <span className="kwc-switch-track" />
                    <span className="kwc-switch-text"><Ico icon="channel" size={13} />目标频道</span>
                  </label>
                  <label className="kwc-switch kwc-switch-row">
                    <input type="checkbox" checked={!!d.kwC2COn} data-kind="c2c" onChange={ctx.onKwSwitch} />
                    <span className="kwc-switch-track" />
                    <span className="kwc-switch-text"><Ico icon="chat" size={13} />私聊用户</span>
                  </label>
                  <div className="kwc-help">将推送全部订阅中选中类别的 {d.kwFilteredCount} 条（不受「筛选查看」影响）。</div>
                  <button className="kwc-btn is-main kwc-push-go" onClick={ctx.kwPushNow} disabled={!!d.kwPushing}>
                    {d.kwPushing ? '推送中…' : <React.Fragment><Ico icon="rocket" size={13} />立即推送（{d.kwFilteredCount} 条）</React.Fragment>}
                  </button>
                </div>
              ) : (
                <div>
                  <div className="kwc-grid">
                    <div className="kwc-field">
                      <label className="kwc-label">发送时间</label>
                      <input className="kwc-input kwc-time" type="time" value={d.kwPushTime} onChange={ctx.onKwTime} />
                    </div>
                    <div className="kwc-field">
                      <label className="kwc-label">重复</label>
                      <select className="kwc-select" value={d.kwRepeatIdx} onChange={ctx.onKwRepeat}>
                        {KW_REPEAT_OPTS.map((n: string, i: number) => <option key={n} value={i}>{n}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="kwc-help">定时推送会写入「全局配置 → 推送时间」（当前生效：{cronLabel(c.cron)}），由既有调度器到点抓取并推送全部启用的订阅。整点口径：分钟固定为 00。</div>
                  <button className="kwc-btn is-main kwc-push-go" onClick={ctx.kwSetSchedule}><Ico icon="calendar" size={13} />设置定时推送</button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ⑥ 新增 / 编辑弹层：fixed 居中 + 自身滚动 */}
        {d.showAdd && (
          <div className="kwc-mask" onClick={ctx.hideAdd}>
            <div className="kwc-modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="kwc-modal-t">{f.editingId ? '编辑订阅' : (addIsChannel ? '添加频道订阅' : (addIsC2c ? '添加私聊订阅' : '添加群订阅'))}</div>
              <div className="kwc-modal-d">按「① 推送到哪里 → ② 推什么 → ③ 备注」填写。每条订阅可各自设定推送时间，到点由调度器抓取并推送。</div>

              <div className="kwc-modal-sec">① 推送到哪里</div>
              <label className="kwc-label">推送方式</label>
              <select className="kwc-select" value={f.addPushToIdx} onChange={ctx.addPushToChange}>
                {KW_PUSH_TOS.map((t: any, i: number) => <option key={t.val} value={i}>{t.label}</option>)}
              </select>

              {addIsChannel && (
                <div>
                  <label className="kwc-label">目标频道（Guild）<span className="kwc-req">*</span></label>
                  <select className="kwc-select" value={f.addGuildIndex} onChange={ctx.addGuildChange}>
                    {(d.addGuildNames || []).map((n: string, i: number) => <option key={i} value={i}>{n}</option>)}
                  </select>
                  <label className="kwc-label kwc-label-sub">目标子频道（Channel）<span className="kwc-req">*</span></label>
                  <select className="kwc-select"
                    value={addChans.length ? (f.addSubIndex < 0 ? -1 : f.addSubIndex) : -1}
                    onChange={ctx.addSubChange} disabled={!addChans.length}>
                    <option value={-1}>选择子频道</option>
                    {addChans.map((x: any, i: number) => <option key={x.id} value={i}>{x.name}</option>)}
                  </select>
                  <div className="kwc-help">直接发到所选 QQ 频道子频道：不 @ 成员、不占用群消息额度。</div>
                </div>
              )}

              {addIsC2c && (
                <div>
                  <label className="kwc-label">私聊对象 <span className="kwc-req">*</span></label>
                  <select className="kwc-select" value={f.c2cIndex} onChange={ctx.addC2cChange}>
                    {c2cNames.map((n: string, i: number) => <option key={i} value={i}>{n}</option>)}
                  </select>
                  <div className="kwc-help">从「最近私聊过机器人的用户」里选；「全部用户」一条订阅覆盖所有人；「手动输入」可填具体 OpenID。</div>
                  {f.addC2cIsManual && (
                    <div>
                      <label className="kwc-label">私聊对象 OpenID <span className="kwc-req">*</span></label>
                      <input className="kwc-input" data-field="addC2cManualOpenid" value={f.addC2cManualOpenid}
                        onChange={ctx.formField} placeholder="QQ 用户 openid（手动输入必填）" />
                      <div className="kwc-help">私聊＝发给单个 QQ 用户，必须知道对方 OpenID，否则无法投递。</div>
                    </div>
                  )}
                  {f.addC2cIsAll && <div className="kwc-help"><Ico icon="infoCircle" size={13} />已选「全部用户」：每次推送时展开为当前所有私聊过机器人的用户（非快照），新增用户自动覆盖。</div>}
                </div>
              )}

              {addIsGroup && (
                <div>
                  <label className="kwc-label">目标群 <span className="kwc-req">*</span></label>
                  <select className="kwc-select" data-field="addGroupId" value={f.addGroupId} onChange={ctx.formField}>
                    <option value="">请选择目标群</option>
                    <option value={ALL_TARGET_KEY}>{ALL_GROUP_LABEL}（推送时展开为当前全部群）</option>
                    {(d.groups || []).map((g: any) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <div className="kwc-help">这是这一条订阅要推到的群；「{ALL_GROUP_LABEL}」在每次推送时展开为当前全部群（新增群自动覆盖，非快照）。与列表上方的「筛选查看」无关。</div>
                  <label className="kwc-label">成员 OpenID（选填）</label>
                  <input className="kwc-input" data-field="addUserOpenid" value={f.addUserOpenid}
                    onChange={ctx.formField} placeholder="留空 = 群广播；填了则 @该成员" />
                  <div className="kwc-help">留空直接把快讯发到群（不 @ 任何人）；填入成员 OpenID 则额外 @ 该成员。</div>
                </div>
              )}

              <label className="kwc-label">推送时间</label>
              <div className="kwc-chips">
                <button type="button" className={'kwc-chip' + (f.addCronMode === 'global' ? ' on' : '')}
                  data-mode="global" onClick={ctx.addCronModeTap}>跟随全局</button>
                <button type="button" className={'kwc-chip' + (f.addCronMode === 'custom' ? ' on' : '')}
                  data-mode="custom" onClick={ctx.addCronModeTap}>自定义时间</button>
              </div>
              {f.addCronMode === 'custom' && (
                <div>
                  <div className="kwc-inline">
                    <span className="kwc-label">每天</span>
                    <input className="kwc-input kwc-time" type="time" value={f.addCronTime} onChange={ctx.addCronTimeChange} />
                  </div>
                  <label className="kwc-label">重复</label>
                  <div className="kwc-chips">
                    {['每天', '工作日', '周末', '自定义'].map((n: string, i: number) => (
                      <button key={n} type="button" className={'kwc-chip' + (Number(f.addCronRepeat) === i ? ' on' : '')}
                        data-rep={i} onClick={ctx.addCronRepeatTap}>{n}</button>
                    ))}
                  </div>
                  {Number(f.addCronRepeat) === 3 && (
                    <div className="kwc-weekdays">
                      {KW_WEEKDAY_LABELS.map((n: string, i: number) => (
                        <button key={n} type="button" className={'kwc-wd' + (f.addCronDays && f.addCronDays[i] ? ' on' : '')}
                          data-di={i} onClick={ctx.addCronDayTap}>{n}</button>
                      ))}
                    </div>
                  )}
                  <div className="kwc-help">当前生效：{f.addCronPreview || '请选择时间'}（{cronLabel(c.cron)} 为全局默认）</div>
                </div>
              )}
              <div className="kwc-help">跟随全局＝与「全局配置 → 推送时间」同一时刻；自定义＝这条订阅单独定时（可设工作日 / 周末 / 指定星期几）。每条订阅各推各的，群广播 / 私聊 / 频道互不影响。</div>

              <div className="kwc-modal-sec">② 推什么</div>
              <label className="kwc-label">关键词 <span className="kwc-req">*</span></label>
              <input className="kwc-input" data-field="addKeywords" value={f.addKeywords}
                onChange={ctx.formField} placeholder={'空格或逗号分隔，最多 ' + (((d.meta || {}) as any).maxKeywords || KW_MAX_KEYWORDS) + ' 个'} />
              <label className="kwc-label">抓取来源</label>
              <div className="kwc-chips">
                {srcRows.map((s: any) => (
                  <button key={s.key} type="button" className={'kwc-chip' + ((f.addSources || []).indexOf(s.key) >= 0 ? ' on' : '')}
                    data-key={s.key} onClick={ctx.addSourceTap}>{s.label}</button>
                ))}
              </div>
              <label className="kwc-label">推送样式</label>
              <select className="kwc-select" value={f.addStyle === 'card' ? 1 : 0} onChange={ctx.addStyleChange}>
                {KW_STYLES.map((s: any, i: number) => <option key={s.val} value={i}>{s.label}</option>)}
              </select>
              <div className="kwc-help">文字列表：标题可点击跳网页、清爽条数多；图片卡片：封面图 + 可点击标题 + 来源/时间。两种样式都不出现裸链接。</div>
              <div className="kwc-probe-row">
                <button className="kwc-btn" onClick={ctx.probeFetch} disabled={!!d.probing}>
                  {d.probing ? '探测中…' : '抓取探测（只抓不发）'}
                </button>
                <span className="kwc-help">来源可用性以真实探测为准，逐源给出结果，不返回假条目。</span>
              </div>
              {pr && (
                <div className="kwc-probe">
                  <div className="kwc-help">关键词「{pr.probeWord}」· 命中 {pr.count} 条 · 出数源：{(pr.used || []).join('、') || '无'}</div>
                  {(pr.perSource || []).map((x: any) => (
                    <div className="kwc-help" key={x.src}>
                      {x.label}：{x.count > 0 ? ('共 ' + x.count + ' 条') : (x.count === 0 ? '无结果' : '请求异常')}
                      {(x.diag || []).length ? ('（' + x.diag[0].msg + '）') : ''}
                    </div>
                  ))}
                </div>
              )}

              <div className="kwc-modal-sec">③ 备注</div>
              <label className="kwc-label">备注名（选填）</label>
              <input className="kwc-input" data-field="addUserName" value={f.addUserName}
                onChange={ctx.formField} placeholder={addIsChannel ? '如：我的频道' : '如：小明'} />

              <div className="kwc-modal-ops">
                <button className="kwc-modal-op" onClick={ctx.hideAdd}>取消</button>
                <button className="kwc-modal-op is-main" onClick={ctx.submitAdd} disabled={!!d.saving}>
                  {d.saving ? '保存中…' : <React.Fragment><Ico icon={f.editingId ? 'cloud' : 'checkCircle'} size={13} />{f.editingId ? '保存修改' : '添加订阅'}</React.Fragment>}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ⑦ 底部常驻结果条 */}
        {ps && (
          <div className={'kwc-push-bar is-' + ps.type}>
            <div className="kwc-push-icon"><Ico icon={ps.type === 'success' ? 'checkCircle' : (ps.type === 'fail' ? 'errorCircle' : 'alert')} size={16} /></div>
            <div className="kwc-push-body">
              <div className="kwc-push-title">{ps.title}</div>
              <div className="kwc-push-detail">{ps.detail}</div>
            </div>
            <button className="kwc-push-close" onClick={ctx.dismissPushStatus}><Ico icon="close" size={12} /></button>
          </div>
        )}
        </SubNav>
      </div>
    )
  }
})
