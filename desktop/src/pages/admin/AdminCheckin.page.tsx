import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import { AdminNav, loadGroups, fmtTime, todayStr, MsgBar, Empty } from './shared'

// 签到 / 任务（对齐小程序 pages/admin/checkin 与云端 group_services.checkin*）。
//
// 🚨 两处必须写进界面的口径：
//   ① 日期一律按**北京时间**（服务端 +8h 取 UTC 字段）。这里展示也走同一套，
//      不要用宿主机的 toLocaleDateString —— 打包到 UTC 机器上会整体错一天。
//   ② 所有奖励数值都由服务端夹取区间，前端填 99999 不会生效；页面上直接说明，
//      免得用户「改了没反应」以为保存失败。
const WEEK = ['日', '一', '二', '三', '四', '五', '六']

export const AdminCheckinPage = Page({
  name: 'admin-checkin',
  data: {
    loading: true,
    groups: [] as any[],
    groupId: '',
    tab: 'config',
    cfg: null as any,
    limits: null as any,
    templates: [] as any[],
    userId: '',
    nickname: '',
    makeupDate: '',
    stat: null as any,
    achv: null as any,
    achvList: [] as any[],
    taskList: [] as any[],
    taskDate: '',
    summary: null as any,
    rankType: 'total',
    rankList: [] as any[],
    groupTasks: [] as any[],
    gtForm: { title: '', desc: '', reward: '10', deadline: '' },
    pointCosts: null as any,
    pointDefaults: null as any,
    msg: '',
    msgType: 'info',
  },

  onLoad() { this.loadGroups(); this.loadPoints() },

  // ── 统一积分消耗/奖励配置（pointsHub，跨群一份；2026-11-19）──
  async loadPoints() {
    const r: any = await call('points/configGet', {})
    if (r && r.ok) this.setData({ pointCosts: r.data.costs || {}, pointDefaults: r.data.defaults || {} })
  },
  onPointCost(e: any) {
    const k = e.target.dataset.field
    const cur = this.data.pointCosts || {}
    this.setData({ pointCosts: Object.assign({}, cur, { [k]: e.target.value }) })
  },
  async savePoints() {
    const costs: any = {}
    const cur = this.data.pointCosts || {}
    for (const k of Object.keys(cur)) {
      const v = Number(cur[k])
      if (!isFinite(v)) { this.say('「' + k + '」必须是数字', 'error'); return }
      costs[k] = Math.floor(v)
    }
    const r: any = await callAuto('points/configSet', { costs: costs }, '保存中...')
    if (r && r.ok) {
      this.setData({ pointCosts: (r.data && r.data.costs) || cur })
      this.say('积分配置已保存（即时生效：QQ 端各模块按新价扣费）', 'success')
    } else this.say('保存失败：' + ((r && r.message) || '未知错误'), 'error')
  },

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
  onTab(e: any) { this.setData({ tab: e.currentTarget.dataset.key }) },
  onUser(e: any) { this.setData({ userId: e.target.value }) },
  onNick(e: any) { this.setData({ nickname: e.target.value }) },

  async reload() {
    if (!this.data.groupId) { this.setData({ loading: false }); return }
    this.setData({ loading: true })
    const r: any = await call('checkin/config', { groupId: this.data.groupId })
    if (!r.ok) {
      this.setData({ loading: false })
      this.say('读取配置失败：' + (r.message || ''), 'error')
      return
    }
    const d = r.data || {}
    const cfg: any = {}
    for (const k of Object.keys(d)) {
      if (k !== 'limits' && k !== 'achievementsMeta' && k !== 'taskTemplates' && k !== 'groupId' && k !== '_id') cfg[k] = d[k]
    }
    this.setData({
      loading: false, cfg: cfg, limits: d.limits || null,
      templates: d.taskTemplates || [],
    })
    this.loadGroupTasks()
    this.loadSummary()
  },

  // ── 配置 ──
  toggle(e: any) {
    const k = e.target.dataset.field
    this.setData({ cfg: Object.assign({}, this.data.cfg, { [k]: !!e.target.checked }) })
  },
  onCfg(e: any) {
    const k = e.target.dataset.field
    this.setData({ cfg: Object.assign({}, this.data.cfg, { [k]: e.target.value }) })
  },
  onTaskCell(e: any) {
    const i = Number(e.currentTarget.dataset.i)
    const k = e.currentTarget.dataset.k
    const tasks = (this.data.cfg.tasks || []).slice()
    if (!tasks[i]) return
    tasks[i] = Object.assign({}, tasks[i], { [k]: e.target.value })
    this.setData({ cfg: Object.assign({}, this.data.cfg, { tasks: tasks }) })
  },
  addTask(e: any) {
    const key = e.currentTarget.dataset.key
    const tpl = (this.data.templates || []).filter(function (t: any) { return t.key === key })[0]
    const tasks = (this.data.cfg.tasks || []).slice()
    if (tpl && tasks.some(function (t: any) { return t.key === tpl.key })) { this.say('该任务已在列表里', 'error'); return }
    if (!tpl) { this.say('模板不存在', 'error'); return }
    tasks.push({ key: tpl.key, name: tpl.name, icon: tpl.icon, target: tpl.target, points: tpl.points })
    this.setData({ cfg: Object.assign({}, this.data.cfg, { tasks: tasks }) })
  },
  delTask(e: any) {
    const i = Number(e.currentTarget.dataset.i)
    const tasks = (this.data.cfg.tasks || []).slice()
    tasks.splice(i, 1)
    this.setData({ cfg: Object.assign({}, this.data.cfg, { tasks: tasks }) })
  },

  async saveCfg() {
    const c = this.data.cfg || {}
    const payload: any = {}
    for (const k of ['baseReward', 'streakBonus', 'maxStreakBonus', 'chestCycle', 'chestReward', 'makeupCost', 'makeupMaxBack']) {
      if (c[k] !== undefined) payload[k] = Number(c[k]) || 0
    }
    for (const k of ['enabled', 'makeupEnabled', 'remindEnabled']) payload[k] = !!c[k]
    if (c.remindTime) payload.remindTime = String(c.remindTime)
    payload.tasks = (c.tasks || []).map(function (t: any) {
      return { key: t.key, name: t.name, icon: t.icon, target: Number(t.target) || 1, points: Number(t.points) || 0 }
    })
    const r: any = await callAuto('checkin/updateConfig', { groupId: this.data.groupId, config: payload })
    if (!r.ok) { this.say('保存失败：' + (r.message || ''), 'error'); return }
    this.say('配置已保存（越界数值已由服务端夹回）', 'ok')
    this.reload()
  },

  // ── 群概览 ──
  async loadSummary() {
    if (!this.data.groupId) return
    const r: any = await call('checkin/summary', { groupId: this.data.groupId, days: 30 })
    if (r.ok) this.setData({ summary: r.data })
  },

  // ── 成员详情 ──
  async loadMember() {
    const uid = String(this.data.userId).trim()
    if (!uid) { this.say('请填成员 ID（openid / userId）', 'error'); return }
    const gid = this.data.groupId
    const [s, a, t] = await Promise.all([
      call('checkin/stats', { groupId: gid, userId: uid }),
      call('checkin/achievements', { groupId: gid, userId: uid }),
      call('checkin/tasks', { groupId: gid, userId: uid }),
    ])
    const patch: any = {}
    if (s.ok) patch.stat = s.data
    else this.say('读取签到统计失败：' + (s.message || ''), 'error')
    if (a.ok) { patch.achv = a.data; patch.achvList = (a.data && a.data.list) || [] }
    if (t.ok) { patch.taskList = (t.data && t.data.tasks) || []; patch.taskDate = (t.data && t.data.date) || '' }
    this.setData(patch)
  },

  async doCheckin() {
    const uid = String(this.data.userId).trim()
    if (!uid) { this.say('请先填成员 ID', 'error'); return }
    const r: any = await callAuto('checkin/do', {
      groupId: this.data.groupId, userId: uid, nickname: String(this.data.nickname || uid),
    })
    if (!r.ok) { this.say('签到失败：' + (r.message || ''), 'error'); return }
    this.say('已签到：+' + r.data.reward + ' 积分（连续 ' + r.data.streak + ' 天）', 'ok')
    this.loadMember()
    this.loadSummary()
  },

  async doMakeup() {
    const uid = String(this.data.userId).trim()
    if (!uid) { this.say('请先填成员 ID', 'error'); return }
    const date = String(this.data.makeupDate || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { this.say('补签日期格式应为 YYYY-MM-DD', 'error'); return }
    const r: any = await callAuto('checkin/makeup', {
      groupId: this.data.groupId, userId: uid, date: date, nickname: String(this.data.nickname || uid),
    })
    if (!r.ok) { this.say('补签失败：' + (r.message || ''), 'error'); return }
    this.say('补签成功，扣 ' + r.data.cost + ' 积分，余额 ' + r.data.points, 'ok')
    this.loadMember()
  },
  onMakeupDate(e: any) { this.setData({ makeupDate: e.target.value }) },

  async claim(e: any) {
    const key = e.currentTarget.dataset.key
    const uid = String(this.data.userId).trim()
    const r: any = await callAuto('checkin/claimTask', {
      groupId: this.data.groupId, userId: uid, taskKey: key, nickname: String(this.data.nickname || uid),
    })
    if (!r.ok) { this.say('领取失败：' + (r.message || ''), 'error'); return }
    this.say(r.data.message || '领取成功', 'ok')
    this.loadMember()
  },

  async addProgress(e: any) {
    const key = e.currentTarget.dataset.key
    const uid = String(this.data.userId).trim()
    if (!uid) { this.say('请先填成员 ID', 'error'); return }
    const r: any = await callAuto('checkin/progress', { groupId: this.data.groupId, userId: uid, taskKey: key, inc: 1 })
    if (!r.ok) { this.say('上报失败：' + (r.message || ''), 'error'); return }
    this.say('进度 +1', 'ok')
    this.loadMember()
  },

  // ── 排行 ──
  onRankType(e: any) { this.setData({ rankType: e.currentTarget.dataset.type }, () => this.loadRank()) },
  async loadRank() {
    if (!this.data.groupId) return
    const r: any = await call('checkin/rank', { groupId: this.data.groupId, type: this.data.rankType, limit: 20 })
    if (r.ok) this.setData({ rankList: r.data || [] })
  },

  // ── 群任务 ──
  async loadGroupTasks() {
    if (!this.data.groupId) return
    const r: any = await call('checkin/getTasks', { groupId: this.data.groupId, status: 'all' })
    if (r.ok) this.setData({ groupTasks: r.data || [] })
  },
  onGtForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ gtForm: Object.assign({}, this.data.gtForm, { [k]: e.target.value }) })
  },
  async createGt() {
    const f = this.data.gtForm
    if (!String(f.title).trim()) { this.say('任务标题不能为空', 'error'); return }
    let deadline = 0
    if (String(f.deadline).trim()) {
      const m = String(f.deadline).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/)
      if (!m) { this.say('截止时间格式应为 YYYY-MM-DD HH:mm', 'error'); return }
      deadline = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - 8 * 3600 * 1000
    }
    const r: any = await callAuto('checkin/createTask', {
      groupId: this.data.groupId, title: f.title, desc: f.desc,
      reward: Number(f.reward) || 0, deadline: deadline || null,
      creatorId: String(this.data.userId || 'admin'),
    })
    if (!r.ok) { this.say('创建失败：' + (r.message || ''), 'error'); return }
    this.setData({ gtForm: { title: '', desc: '', reward: '10', deadline: '' } })
    this.say('任务已创建（奖励 ' + r.data.reward + ' 积分）', 'ok')
    this.loadGroupTasks()
  },
  async closeGt(e: any) {
    const id = e.currentTarget.dataset.id
    const status = e.currentTarget.dataset.status
    const r: any = await callAuto('checkin/closeTask', { taskId: id, status: status })
    if (!r.ok) { this.say('操作失败：' + (r.message || ''), 'error'); return }
    this.say(status === 'closed' ? '任务已关闭' : '任务已重新开启', 'ok')
    this.loadGroupTasks()
  },
  async completeGt(e: any) {
    const id = e.currentTarget.dataset.id
    const uid = String(this.data.userId).trim()
    if (!uid) { this.say('请先在「成员详情」填成员 ID，再标记完成', 'error'); return }
    const r: any = await callAuto('checkin/completeTask', { taskId: id, userId: uid, nickname: String(this.data.nickname || uid) })
    if (!r.ok) { this.say('标记失败：' + (r.message || ''), 'error'); return }
    this.say(r.data.message || '任务完成', 'ok')
    this.loadGroupTasks()
    this.loadMember()
  },

  async checkReminders() {
    const r: any = await callAuto('checkin/checkReminders', {})
    if (!r.ok) { this.say('检查失败：' + (r.message || ''), 'error'); return }
    this.say(r.data.count
      ? ('当前北京时间 ' + r.data.at + '，有 ' + r.data.count + ' 个群到点该提醒了')
      : ('当前北京时间 ' + r.data.at + '，没有到点的签到提醒（提醒只在设定分钟生效）'), 'ok')
  },

  render(ctx: any) {
    const d = ctx.data
    const c = d.cfg || {}
    const st = d.stat
    const sm = d.summary
    const today = todayStr()
    return (
      <div className="page-admin">
        <h2>签到任务</h2>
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
            <div className={'tab' + (d.tab === 'config' ? ' active' : '')} data-key="config" onClick={ctx.onTab}>签到设置</div>
            <div className={'tab' + (d.tab === 'summary' ? ' active' : '')} data-key="summary" onClick={ctx.onTab}>群概览</div>
            <div className={'tab' + (d.tab === 'member' ? ' active' : '')} data-key="member" onClick={ctx.onTab}>成员详情</div>
            <div className={'tab' + (d.tab === 'rank' ? ' active' : '')} data-key="rank" onClick={ctx.onTab}>排行榜</div>
            <div className={'tab' + (d.tab === 'tasks' ? ' active' : '')} data-key="tasks" onClick={ctx.onTab}>群任务</div>
          </div>
          <div className="hint">
            日期一律按<b>北京时间</b>计算（服务端 +8h 取 UTC 字段，不依赖服务器时区）。
            奖励类数值都受区间限制，前端填再大也会被夹回；改了没变化就是被夹取了。
          </div>
        </div>

        {/* 统一积分系统配置（跨群一份钱包；签到赚 / 点歌宠物订阅花 / 广告接口保留） */}
        <div className="card">
          <div className="card-title">统一积分 · 消耗与奖励</div>
          <BriefNote tone="info">
            一个账号一份积分（跨群通用）。签到得积分；点歌 / 宠物投喂 / 自助订阅要消耗积分，余额不足会如实拒绝。
            「官方广告奖励」是保留的官方广告上报接口额度。填 0 表示该功能免积分；范围 0~100000。
          </BriefNote>
          {!!d.pointCosts && (
            <div>
              {[
                ['song_pick', '点歌入队（首）'],
                ['pet_feed', '宠物投喂'],
                ['pet_soothe', '宠物安抚'],
                ['pet_play', '宠物玩耍'],
                ['pet_species', '宠物换种类'],
                ['pet_rename', '宠物改名'],
                ['subscribe_add', '自助订阅（条）'],
                ['ad_reward', '官方广告奖励（次）'],
              ].map(function (p: any) {
                const k = p[0]
                return (
                  <div key={k} className="field">
                    <span>{p[1]}<span className="meta">（{k}，默认 {String((d.pointDefaults || {})[k] ?? '')}）</span></span>
                    <input className="input" data-field={k} value={String(d.pointCosts[k] ?? '')} onChange={ctx.onPointCost} style={{ width: 96 }} />
                  </div>
                )
              })}
              <div className="btn-row wrap">
                <button className="btn" onClick={ctx.savePoints}>保存积分配置</button>
                <button className="btn ghost" onClick={ctx.loadPoints}>重新读取</button>
              </div>
            </div>
          )}
        </div>

        {d.tab === 'config' && (
          <div className="card">
            <div className="card-title">签到设置</div>
            {d.loading && <div className="meta">加载中…</div>}
            {!d.loading && !d.cfg && <Empty text="还没选中群，或该群还没有签到配置（保存一次即创建）。" />}
            {!!d.cfg && (
              <div>
                <label className="check"><input type="checkbox" data-field="enabled" checked={!!c.enabled} onChange={ctx.toggle} />启用签到（关掉后「签到」命令会返回已关闭）</label>
                <div className="field"><span>基础奖励</span><input className="input" data-field="baseReward" value={String(c.baseReward ?? '')} onChange={ctx.onCfg} /></div>
                <div className="field"><span>连签加成</span><input className="input" data-field="streakBonus" value={String(c.streakBonus ?? '')} onChange={ctx.onCfg} /></div>
                <div className="field"><span>加成封顶</span><input className="input" data-field="maxStreakBonus" value={String(c.maxStreakBonus ?? '')} onChange={ctx.onCfg} /></div>
                <div className="field"><span>宝箱周期</span><input className="input" data-field="chestCycle" value={String(c.chestCycle ?? '')} onChange={ctx.onCfg} /></div>
                <div className="field"><span>宝箱奖励</span><input className="input" data-field="chestReward" value={String(c.chestReward ?? '')} onChange={ctx.onCfg} /></div>

                <div className="card-title" style={{ marginTop: 12 }}>补签</div>
                <label className="check"><input type="checkbox" data-field="makeupEnabled" checked={!!c.makeupEnabled} onChange={ctx.toggle} />允许补签</label>
                <div className="field"><span>补签消耗</span><input className="input" data-field="makeupCost" value={String(c.makeupCost ?? '')} onChange={ctx.onCfg} /></div>
                <div className="field"><span>可补天数</span><input className="input" data-field="makeupMaxBack" value={String(c.makeupMaxBack ?? '')} onChange={ctx.onCfg} /></div>

                <div className="card-title" style={{ marginTop: 12 }}>签到提醒</div>
                <label className="check"><input type="checkbox" data-field="remindEnabled" checked={!!c.remindEnabled} onChange={ctx.toggle} />到点提醒未签到的人</label>
                <div className="field"><span>提醒时间</span><input className="input" data-field="remindTime" value={String(c.remindTime || '')} onChange={ctx.onCfg} placeholder="HH:mm，如 20:00" /></div>
                <div className="btn-row wrap">
                  <button className="btn ghost" onClick={ctx.checkReminders}>现在就检查到点提醒</button>
                </div>

                <div className="card-title" style={{ marginTop: 12 }}>每日任务（{(c.tasks || []).length}）</div>
                <div className="hint">
                  任务 key 是程序里认的标识（如 checkin / chat_10），改名不影响进度累计；删掉后当日已领取记录仍保留。
                </div>
                {(c.tasks || []).length === 0 && <Empty text="没有配置任务：签到只会给基础积分，不会产生每日任务进度。用下面「加模板」补一条。" />}
                {(c.tasks || []).length > 0 && (
                  <table className="grid">
                    <thead><tr><th>图标</th><th>名称</th><th>key</th><th>目标</th><th>奖励</th><th></th></tr></thead>
                    <tbody>
                      {(c.tasks || []).map(function (t: any, i: number) {
                        return (
                          <tr key={t.key || i}>
                            <td><input className="input" data-i={i} data-k="icon" value={t.icon || ''} onChange={ctx.onTaskCell} style={{ width: 56 }} /></td>
                            <td><input className="input" data-i={i} data-k="name" value={t.name || ''} onChange={ctx.onTaskCell} /></td>
                            <td><input className="input" data-i={i} data-k="key" value={t.key || ''} onChange={ctx.onTaskCell} /></td>
                            <td><input className="input" data-i={i} data-k="target" value={String(t.target ?? '')} onChange={ctx.onTaskCell} style={{ width: 64 }} /></td>
                            <td><input className="input" data-i={i} data-k="points" value={String(t.points ?? '')} onChange={ctx.onTaskCell} style={{ width: 64 }} /></td>
                            <td><button className="btn ghost" data-i={i} onClick={ctx.delTask}>删除</button></td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
                <div className="btn-row wrap">
                  {(d.templates || []).map(function (t: any) {
                    return <button key={t.key} className="btn ghost" data-key={t.key} onClick={ctx.addTask}>＋ {t.icon} {t.name}</button>
                  })}
                </div>
                <div className="btn-row wrap">
                  <button className="btn" onClick={ctx.saveCfg}>保存设置</button>
                  <button className="btn ghost" onClick={ctx.reload}>重新读取</button>
                </div>
              </div>
            )}
          </div>
        )}

        {d.tab === 'summary' && (
          <div className="card">
            <div className="card-title">近 30 天群概览</div>
            {!sm && <Empty text="还没有数据：本群还没有人签到过。" />}
            {!!sm && (
              <div>
                <div className="cards">
                  <div className="stat"><span className="meta">今日签到</span><div className="card-big">{sm.todayCount}</div></div>
                  <div className="stat"><span className="meta">近 30 天总人次</span><div className="card-big">{sm.totalCheckins}</div></div>
                  <div className="stat"><span className="meta">活跃成员</span><div className="card-big">{sm.activeUsers}</div></div>
                  <div className="stat"><span className="meta">日均</span><div className="card-big">{sm.avgPerDay}</div></div>
                </div>
                <div className="card-title">每日签到人数（最高 {sm.maxCount}）</div>
                <div className="spark">
                  {(sm.daily || []).map(function (x: any) {
                    return <i key={x.date} style={{ height: Math.max(2, x.percent) + '%' }} title={x.date + '：' + x.count + ' 人'}></i>
                  })}
                </div>
                <div className="meta">左侧最早 → 右侧今天（{(sm.daily || [])[0]?.date || ''} ~ {(sm.daily || [])[(sm.daily || []).length - 1]?.date || ''}）</div>
              </div>
            )}
          </div>
        )}

        {d.tab === 'member' && (
          <div className="card">
            <div className="card-title">成员签到详情</div>
            <div className="field">
              <span>成员 ID</span>
              <input className="input" value={d.userId} onChange={ctx.onUser} placeholder="openid / userId" />
            </div>
            <div className="field">
              <span>昵称</span>
              <input className="input" value={d.nickname} onChange={ctx.onNick} placeholder="仅用于记录展示，可留空" />
            </div>
            <div className="btn-row wrap">
              <button className="btn" disabled={!d.groupId} onClick={ctx.loadMember}>加载</button>
              <button className="btn ghost" disabled={!d.groupId} onClick={ctx.doCheckin}>代签到</button>
              <input className="input" style={{ width: 150 }} value={d.makeupDate || ''} onChange={ctx.onMakeupDate} placeholder="补签日期 YYYY-MM-DD" />
              <button className="btn ghost" disabled={!d.groupId} onClick={ctx.doMakeup}>补签</button>
            </div>
            <div className="hint">「代签到 / 补签」是管理员用的调试与补偿入口，效果与用户自己签到完全一致（会写流水、发积分、解锁成就）。</div>

            {!st && <Empty text="填成员 ID 后点「加载」，这里会显示签到日历、成就与今日任务。" />}
            {!!st && (
              <div>
                <div className="cards">
                  <div className="stat"><span className="meta">今日</span><div className="card-big">{st.todayChecked ? '已签到' : '未签到'}</div></div>
                  <div className="stat"><span className="meta">连续</span><div className="card-big">{st.streak} 天</div></div>
                  <div className="stat"><span className="meta">累计</span><div className="card-big">{st.totalDays} 天</div></div>
                  <div className="stat"><span className="meta">积分</span><div className="card-big">{st.points}</div></div>
                </div>

                <div className="card-title">{st.monthLabel}（签到 {st.monthChecked} 天 · 出勤率 {st.monthRate}%）</div>
                <div className="cards" style={{ gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
                  {WEEK.map(function (w) { return <div key={w} className="meta" style={{ textAlign: 'center' }}>{w}</div> })}
                  {(st.calendar || []).map(function (cell: any, i: number) {
                    if (cell.empty) return <div key={'e' + i}></div>
                    const bg = cell.checked ? (cell.isMakeup ? 'rgba(230,162,60,.28)' : 'rgba(7,193,96,.28)') : (cell.isFuture ? 'transparent' : 'rgba(136,136,136,.12)')
                    return (
                      <div key={cell.date} style={{ background: bg, borderRadius: 8, padding: '8px 0', textAlign: 'center', border: cell.isToday ? '1px solid #e6a23c' : '1px solid transparent' }}>
                        <div style={{ fontSize: 13 }}>{cell.day}</div>
                        <div className="meta" style={{ fontSize: 10 }}>{cell.checked ? (cell.isMakeup ? '补' : '✓') : ''}</div>
                      </div>
                    )
                  })}
                </div>
                <div className="meta">绿=正常签到，橙=补签，橙框=今天。</div>

                <div className="card-title" style={{ marginTop: 14 }}>成就（{d.achv ? d.achv.unlockedCount : 0}/{d.achv ? d.achv.total : 0}）</div>
                {d.achvList.length === 0 && <Empty text="没有成就数据。" />}
                {d.achvList.map(function (a: any) {
                  return (
                    <div key={a.key} className="list-item">
                      <div>{a.icon} {a.name} {a.unlocked ? <span className="badge ok">已解锁</span> : <span className="badge">{a.current}/{a.target}</span>}</div>
                      <div className="sub-meta">{a.desc}</div>
                      {!a.unlocked && <div className="bar"><i style={{ width: a.percent + '%' }}></i></div>}
                    </div>
                  )
                })}

                <div className="card-title" style={{ marginTop: 14 }}>今日任务（{d.taskDate}）</div>
                {d.taskList.length === 0 && <Empty text="该群没有配置每日任务。" />}
                {d.taskList.map(function (t: any) {
                  return (
                    <div key={t.key} className="sub-card">
                      <div>
                        <div className="sub-name">{t.icon} {t.name}
                          <span className={'badge ' + (t.claimed ? 'ok' : (t.completed ? 'warn' : ''))}>{t.statusText}</span>
                        </div>
                        <div className="sub-meta">进度 {t.progress}/{t.target} · 奖励 {t.points} 积分</div>
                        <div className="bar"><i style={{ width: t.percent + '%' }}></i></div>
                      </div>
                      <div className="sub-actions">
                        <button className="btn ghost" data-key={t.key} onClick={ctx.addProgress}>+1 进度</button>
                        <button className="btn" data-key={t.key} disabled={!t.claimable} onClick={ctx.claim}>领取</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {d.tab === 'rank' && (
          <div className="card">
            <div className="card-title">排行榜</div>
            <div className="btn-row wrap">
              <button className={'btn' + (d.rankType === 'total' ? '' : ' ghost')} data-type="total" onClick={ctx.onRankType}>累计签到榜</button>
              <button className={'btn' + (d.rankType === 'streak' ? '' : ' ghost')} data-type="streak" onClick={ctx.onRankType}>连续签到榜</button>
              <button className="btn ghost" onClick={ctx.loadRank}>刷新</button>
            </div>
            {d.rankList.length === 0 && <Empty text="还没有人签到，榜单是空的（不是加载失败）。" />}
            {d.rankList.length > 0 && (
              <table className="grid">
                <thead><tr><th>#</th><th>成员</th><th>累计</th><th>连续</th><th>最长</th><th>宝箱</th></tr></thead>
                <tbody>
                  {d.rankList.map(function (r: any, i: number) {
                    return (
                      <tr key={r.userId}>
                        <td>{i + 1}</td>
                        <td>{r.nickname}<div className="sub-meta">{r.userId}</div></td>
                        <td>{r.totalDays}</td>
                        <td>{r.curStreak}</td>
                        <td>{r.maxStreak}</td>
                        <td>{r.chests}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {d.tab === 'tasks' && (
          <div className="card">
            <div className="card-title">群任务（{d.groupTasks.length}）</div>
            <div className="field"><span>标题</span><input className="input" data-field="title" value={d.gtForm.title} onChange={ctx.onGtForm} placeholder="如：晒出你的花园截图" /></div>
            <div className="field"><span>说明</span><input className="input" data-field="desc" value={d.gtForm.desc} onChange={ctx.onGtForm} placeholder="选填" /></div>
            <div className="field"><span>奖励</span><input className="input" data-field="reward" value={d.gtForm.reward} onChange={ctx.onGtForm} placeholder="积分，上限 500" /></div>
            <div className="field"><span>截止</span><input className="input" data-field="deadline" value={d.gtForm.deadline} onChange={ctx.onGtForm} placeholder="留空=不过期；如 2026-11-10 23:59" /></div>
            <div className="btn-row wrap">
              <button className="btn" disabled={!d.groupId} onClick={ctx.createGt}>创建任务</button>
              <button className="btn ghost" onClick={ctx.loadGroupTasks}>刷新列表</button>
            </div>
            <div className="hint">「标记完成」用的是「成员详情」里填的成员 ID；同一成员同一任务只能完成一次（服务端以唯一键去重）。</div>

            {d.groupTasks.length === 0 && <Empty text="本群还没有群任务。" />}
            {d.groupTasks.map(function (t: any) {
              return (
                <div key={t._id} className="sub-card">
                  <div>
                    <div className="sub-name">
                      {t.title}
                      <span className={'badge ' + (t.status === 'active' ? (t.expired ? 'warn' : 'ok') : '')}>
                        {t.status === 'active' ? (t.expired ? '已过期' : '进行中') : '已关闭'}
                      </span>
                    </div>
                    <div className="sub-meta">
                      奖励 {t.reward} 积分 · 已完成 {t.doneCount} 人
                      {t.deadlineText ? (' · 截止 ' + t.deadlineText) : ' · 不过期'}
                    </div>
                    {t.desc && <div className="meta">{t.desc}</div>}
                  </div>
                  <div className="sub-actions">
                    <button className="btn ghost" data-id={t._id} onClick={ctx.completeGt}>标记完成</button>
                    {t.status === 'active'
                      ? <button className="btn ghost" data-id={t._id} data-status="closed" onClick={ctx.closeGt}>关闭</button>
                      : <button className="btn ghost" data-id={t._id} data-status="active" onClick={ctx.closeGt}>重开</button>}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  },
})
