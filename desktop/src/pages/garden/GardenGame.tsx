import React, { useEffect, useRef, useState } from 'react'
import { call } from '@/lib/api'
import {
  GardenView, GardenTab, GROWTH_PHASES, gardenTabsForMode,
  growthPhaseOf, phaseIndexOf, healthTone, canCare, canHarvest,
  timeHint, levelPercent, taskDone, plotLabel
} from './gardenUI'
import { GrowthArt, GrowthTrack } from './GrowthArt'
import { FLOWER_CATALOG, findFlower, flowerImage, stageReadable } from './flowerCatalog'
import './garden.css'

/**
 * 花友游戏共享组件：软件内页 /garden 与桌面常驻小窗 ?win=garden 都用这一个组件。
 * 数据全部来自后端 gardenGame/*（复用 QQ 花园同一套 localRuntime 真源），
 * 前端只负责展示与发操作，不自己算钱包 / 阶段推进（阶段文字由后端给，画面由 phase 映射）。
 * mode='mini' 时紧凑渲染（桌面小窗），去掉一级 Tab 里的次要项，避免小窗过宽。
 */
/** 头像 URL 白名单：只放行 https（http 升级），与后端 safeAvatar 同口径；加载失败回退 emoji。 */
function safeAvatarUrl(v: any): string {
  const s = typeof v === 'string' ? v.trim() : ''
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}

/** 当前花园账号头像：已绑定 QQ 用其官方头像，未绑定/失败回退 🌱 占位。 */
function Avatar({ src, alt, className, fallback }: { src?: string; alt: string; className: string; fallback: string }) {
  const url = safeAvatarUrl(src)
  const [broken, setBroken] = useState(false)
  useEffect(() => { setBroken(false) }, [url])
  return url && !broken
    ? <img className={className} src={url} alt={alt} onError={() => setBroken(true)} />
    : <span className={className} aria-label={alt}>{fallback}</span>
}

const EMPTY_VIEW: GardenView = {
  plots: [], wallet: { droplet: 0, gold: 0, points: 0 },
  profile: { level: 1, exp: 0, need: 100, signStreak: 0, signDays: 0, lastSignDate: '', todaySigned: false },
  inventory: {}, shop: [], collection: [], records: { water: [], fertilize: [], pest: [], clean: [] },
  stats: { bloomed: 0, growing: 0, dead: 0, empty: 6 }, city: '', updatedAt: 0
}

export function GardenGame({ mode = 'full' }: { mode?: 'full' | 'mini' }) {
  const [view, setView] = useState<GardenView>(EMPTY_VIEW)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<GardenTab>('garden')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState('')
  const [needBot, setNeedBot] = useState(false)
  const [seedFor, setSeedFor] = useState<number | null>(null) // 播种弹窗选中的地块
  const [bindOpen, setBindOpen] = useState(false)             // QQ 账号绑定弹窗
  const [bindView, setBindView] = useState<{ bound: boolean; binding: any; candidates: any[] }>({ bound: false, binding: null, candidates: [] })
  const [bindBusy, setBindBusy] = useState('')
  const toastTimer = useRef<number | null>(null)

  const flash = (t: string) => {
    setToast(t)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2600)
  }

  /** 写操作成功后通知主进程广播，让另一窗口（软件内页 ↔ 桌面小窗）立即回读真源。 */
  const notifyChanged = () => {
    const a: any = (window as any).botApi || {}
    if (typeof a.gardenChanged === 'function') { try { a.gardenChanged() } catch (e) {} }
  }

  const load = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const r: any = await call('gardenGame/state')
      if (r && r.ok && r.data) {
        setView(r.data)
        setNeedBot(false)
      } else if (r && /未绑定激活机器人/.test(String(r.message || ''))) {
        setNeedBot(true)
      } else if (r && !r.ok) {
        flash(String(r.message || '读取花园失败'))
      }
    } catch (e: any) {
      flash('读取花园失败：' + String((e && e.message) || e))
    } finally {
      setLoading(false)
    }
  }

  // load 每次渲染重建；用 ref 固定最新引用，供广播订阅 / 定时轮询调用，避免反复解绑重绑。
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => { load() }, [])

  // 双窗口同源：软件内页 / 桌面小窗任一端写入后，主进程广播 garden/changed，本端静默回读后端真源。
  // 另加定时轮询兜底（对齐悬浮球自动刷新范式）：广播丢失或后端被 QQ 端改动时也能追平。
  useEffect(() => {
    const a: any = (window as any).botApi || {}
    let off: (() => void) | null = null
    if (typeof a.onGardenChanged === 'function') {
      off = a.onGardenChanged(() => { loadRef.current(true) })
    }
    const timer = window.setInterval(() => { loadRef.current(true) }, 8000)
    return () => {
      if (off) off()
      window.clearInterval(timer)
    }
  }, [])

  /** 回读 QQ 绑定真源：候选来自机器人真实私聊好友，绑定状态来自后端 garden_openid_bind。 */
  const loadBind = async () => {
    try {
      const r: any = await call('garden/openidBind')
      if (r && r.ok && r.data) {
        setBindView({ bound: !!r.data.bound, binding: r.data.binding || null, candidates: r.data.candidates || [] })
      } else if (r && !r.ok) {
        flash(String(r.message || '读取绑定状态失败'))
      }
    } catch (e: any) {
      flash('读取绑定状态失败：' + String((e && e.message) || e))
    }
  }

  const openBind = async () => {
    setBindOpen(true)
    await loadBind()
  }

  const doBind = async (openid: string) => {
    if (bindBusy) return
    setBindBusy(openid)
    try {
      const r: any = await call('garden/openidBindSet', { openid })
      if (r && r.ok) {
        flash(String(r.message || '绑定成功'))
        await loadBind()
        await load(true)
        notifyChanged()
      } else {
        flash(String((r && r.message) || '绑定失败'))
      }
    } catch (e: any) {
      flash('绑定失败：' + String((e && e.message) || e))
    } finally {
      setBindBusy('')
    }
  }

  const doUnbind = async () => {
    if (bindBusy) return
    setBindBusy('unbind')
    try {
      const r: any = await call('garden/openidUnbind', {})
      if (r && r.ok) {
        flash(String(r.message || '已解绑'))
        await loadBind()
        await load(true)
        notifyChanged()
      } else {
        flash(String((r && r.message) || '解绑失败'))
      }
    } catch (e: any) {
      flash('解绑失败：' + String((e && e.message) || e))
    } finally {
      setBindBusy('')
    }
  }

  const act = async (action: string, payload: any, key: string) => {
    if (busy) return
    setBusy(key)
    try {
      const r: any = await call('gardenGame/' + action, payload)
      if (r && r.ok) {
        flash(String(r.message || '操作成功'))
        await load(true)
        notifyChanged()
      } else {
        flash(String((r && r.message) || '操作失败'))
      }
    } catch (e: any) {
      flash('操作失败：' + String((e && e.message) || e))
    } finally {
      setBusy('')
    }
  }

  const tabs = gardenTabsForMode(mode)
  const lv = levelPercent(view.profile)

  return (
    <div className={'garden-root' + (mode === 'mini' ? ' garden-mini' : '')}>
      <div className="garden-top">
        <div className="garden-title"><span className="garden-title-ico">🌸</span><b>开心花园</b></div>
        <div className="garden-wallet">
          <span title="水滴">💧 {view.wallet.droplet}</span>
          <span title="金币">🪙 {view.wallet.gold}</span>
          <span title="积分">⭐ {view.wallet.points}</span>
          {mode === 'full' && typeof (window as any).botApi?.gardenShow === 'function' && (
            <button className="garden-show-desk" onClick={async () => {
              const a: any = (window as any).botApi
              if (a.gardenShow) await a.gardenShow(true)
            }} title="在电脑桌面打开常驻花园小窗">🖥️ 桌面小窗</button>
          )}
        </div>
      </div>

        <div className="garden-profile">
          <Avatar src={view.profile.avatar} alt={view.profile.ownerName || '花园主人头像'}
            className="garden-avatar" fallback="🧑‍🌾" />
          <div className="garden-profile-main">
          <div className="garden-profile-row">
            <b>我的花园</b>
            <span className="garden-lv">Lv.{view.profile.level}</span>
          </div>
          <div className="garden-exp-track"><i style={{ width: lv + '%' }} /></div>
          <div className="garden-profile-sub">经验 {view.profile.exp}/{view.profile.need} · 连续签到 {view.profile.signStreak} 天</div>
          <div className="garden-bind-row">
            <span className={'garden-bind-tag' + (bindView.bound ? ' on' : '')}>
              {bindView.bound ? '🔗 已与 QQ 花园同一账号' : '🔒 本机独立花园（未绑定 QQ）'}
            </span>
            <button className="garden-bind-btn" onClick={openBind}>{bindView.bound ? '管理绑定' : '绑定 QQ 账号'}</button>
          </div>
        </div>
        <button className={'garden-sign' + (view.profile.todaySigned ? ' signed' : '')}
          disabled={view.profile.todaySigned || !!busy} onClick={() => act('signin', {}, 'signin')}>
          {view.profile.todaySigned ? '已签到' : '📋 签到 +5'}
        </button>
      </div>

      <div className="garden-tabs">
        {tabs.map(t => (
          <button key={t.key} className={'garden-tab' + (tab === t.key ? ' active' : '')}
            onClick={() => setTab(t.key)}>{t.icon} {t.label}</button>
        ))}
      </div>

      <div className="garden-body">
        {needBot && (
          <div className="garden-empty-card">
            <b>🌱 花园还没准备好</b>
            <p>请先在「我的机器人」绑定并激活一个 QQ 机器人，花园数据按机器人隔离保存。</p>
          </div>
        )}

        {!needBot && tab === 'garden' && (
          <>
            <div className="garden-stats">
              <span>🌸 绽放 {view.stats.bloomed}</span>
              <span>🌱 生长 {view.stats.growing}</span>
              <span>🥀 枯萎 {view.stats.dead}</span>
              <span>🌾 空地 {view.stats.empty}</span>
            </div>
            <div className="garden-plots">
              {view.plots.map((p, i) => {
                const ph = growthPhaseOf(p)
                const tone = healthTone(p.health, p.dead)
                const idx = phaseIndexOf(p)
                return (
                  <div key={i} className={'garden-plot' + (p.bloomed ? ' bloomed' : '') + (p.dead ? ' dead' : '')}>
                    <div className="garden-plot-art">
                      <GrowthArt phase={ph} icon={p.icon} dead={p.dead} health={p.health} seed={p.seed} />
                      <span className={'garden-plot-badge ' + tone}>{plotLabel(p)}</span>
                    </div>
                    <div className="garden-plot-info">
                      <b>{p.seed ? (p.icon + ' ' + p.seed) : '空地 ' + (i + 1)}</b>
                      <div className="garden-plot-hint">{timeHint(p)}</div>
                      <GrowthTrack phase={ph} />
                      {p.seed && <div className="garden-plot-health">
                        💚 {p.health}% · {idx >= 0 ? GROWTH_PHASES[idx] : '—'}
                      </div>}
                    </div>
                    <div className="garden-plot-actions">
                      {!p.seed && <button className="garden-btn" disabled={!!busy} onClick={() => setSeedFor(i)}>🌱 播种</button>}
                      {canCare(p) && <>
                        <button className="garden-btn" disabled={!!busy} onClick={() => act('care', { kind: 'water', land: i + 1 }, 'w' + i)}>💧 浇水</button>
                        <button className="garden-btn" disabled={!!busy} onClick={() => act('care', { kind: 'fertilize', land: i + 1 }, 'f' + i)}>🌿 施肥</button>
                        <button className="garden-btn ghost" disabled={!!busy} onClick={() => act('care', { kind: 'pesticide', land: i + 1 }, 'p' + i)}>💊 打药</button>
                      </>}
                      {canHarvest(p) && <button className="garden-btn primary" disabled={!!busy} onClick={() => act('harvest', { land: i + 1 }, 'h' + i)}>🌾 收获</button>}
                      {p.dead && <button className="garden-btn ghost" disabled={!!busy} onClick={() => act('clear', { land: i + 1 }, 'c' + i)}>🧹 铲除</button>}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="garden-bulk">
              <button className="garden-btn" disabled={!!busy} onClick={() => act('care', { kind: 'water' }, 'wall')}>💧 全部浇水</button>
              <button className="garden-btn" disabled={!!busy} onClick={() => act('care', { kind: 'fertilize' }, 'fall')}>🌿 全部施肥</button>
              <button className="garden-btn primary" disabled={!!busy} onClick={() => act('harvest', {}, 'harvestAll')}>🌾 一键收获</button>
              <button className="garden-btn ghost" disabled={!!busy} onClick={() => act('clear', {}, 'clearDead')}>🧹 铲除枯萎</button>
            </div>
          </>
        )}

        {!needBot && tab === 'shop' && (
          <div className="garden-panel">
            <div className="garden-panel-head"><b>🛒 种子商城</b><span className="meta">点击种子 → 选择地块播种</span></div>
            <div className="garden-shop-grid">
              {view.shop.map((s, i) => (
                <button key={i} className="garden-shop-item" disabled={!!busy}
                  title={'需要 Lv.' + s.levelRequired + ' · ' + stageReadable(s.name) + ' · ' + (findFlower(s.name)?.meaning || '花卉种子')}
                  onClick={() => setSeedFor(-1 * (i + 1))}>
                  <span className="garden-shop-thumb"><img src={flowerImage(s.name, 4)} alt={s.name + '真图'} /></span>
                  <b>{s.icon} {s.name}</b>
                  <span className="meta">💧{s.price} · {s.owned > 0 ? ('持有 ' + s.owned) : '购买播种'}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!needBot && tab === 'collection' && (
          <div className="garden-panel">
            <div className="garden-panel-head"><b>📖 花卉图鉴</b><span className="meta">真图 · 花语 · 养成周期（数据来自 crops.json / 花卉百科）</span></div>
            <div className="garden-collection-grid">
              {FLOWER_CATALOG.map((f, i) => {
                const owned = view.collection.some(x => x && x.name === f.name)
                return (
                  <div key={i} className={'garden-collection-item' + (owned ? ' owned' : '')}>
                    <div className="garden-collection-art">
                      <img src={flowerImage(f.name, 4)} alt={f.name + '绽放真图'} />
                      {owned && <span className="garden-owned-tag">已登记</span>}
                    </div>
                    <b>{f.icon} {f.name}<small>{f.alias ? ' · ' + f.alias : ''}</small></b>
                    <span className="meta">{f.family || '花卉图鉴'}</span>
                    <span className="meta">花语：{f.meaning || '—'}</span>
                    <span className="meta">🕒 {stageReadable(f.name)}{f.source === 'crops' ? '' : ' · 本机目录'}</span>
                  </div>
                )
              })}
            </div>
            <div className="garden-empty-card small">图鉴含 {FLOWER_CATALOG.length} 种花卉真图（5 阶段）；登记来自「添加花卉 花名」，与钱包/成长无关。</div>
          </div>
        )}

        {!needBot && tab === 'tasks' && (
          <div className="garden-panel">
            <div className="garden-panel-head"><b>📋 每日任务</b><span className="meta">完成状态来自花园真实记录</span></div>
            {([
              ['signin', '每日签到', '签到领取水滴与金币', '💧+5 🪙+2'],
              ['water', '浇一次花', '给生长中的花卉浇水', '✨+1'],
              ['fertilize', '施一次肥', '给花卉补充养分', '✨+2'],
              ['harvest', '收获一株花', '绽放后收获花朵', '💧 按花种'],
              ['plant', '种下一颗种子', '在空地播下花种', '✨+2']
            ] as [string, string, string, string][]).map(([k, name, desc, reward]) => (
              <div key={k} className="garden-task">
                <span className={'garden-task-check' + (taskDone(k, view) ? ' done' : '')}>{taskDone(k, view) ? '✓' : ''}</span>
                <div className="garden-task-main"><b>{name}</b><span className="meta">{desc}</span></div>
                <span className="garden-task-reward">{reward}</span>
              </div>
            ))}
          </div>
        )}

        {!needBot && tab === 'rank' && (
          <div className="garden-panel">
            <div className="garden-panel-head"><b>🏆 花园等级榜</b><span className="meta">按本机花园等级</span></div>
            <div className="garden-rank-row me"><span>🥇</span><b>我的花园</b><span>Lv.{view.profile.level} · 经验 {view.profile.exp}</span></div>
            <div className="garden-empty-card small">排行榜数据来自本机花园；其他花友加入后可在此查看名次。</div>
          </div>
        )}

        {!needBot && tab === 'exchange' && (
          <div className="garden-panel">
            <div className="garden-panel-head"><b>💱 资产兑换</b><span className="meta">5 金币 = 1 水滴 · 10 积分 = 1 水滴</span></div>
            <div className="garden-bulk">
              <button className="garden-btn" disabled={!!busy} onClick={() => act('exchange', { mode: 'gold' }, 'ex-gold')}>🪙 金币兑水滴</button>
              <button className="garden-btn" disabled={!!busy} onClick={() => act('exchange', { mode: 'point' }, 'ex-point')}>⭐ 积分兑水滴</button>
              <button className="garden-btn primary" disabled={!!busy} onClick={() => act('exchange', { mode: 'all' }, 'ex-all')}>💧 全部兑换</button>
            </div>
            <div className="garden-empty-card small">当前资产：💧{view.wallet.droplet} · 🪙{view.wallet.gold} · ⭐{view.wallet.points}</div>
          </div>
        )}
      </div>

      {seedFor !== null && (
        <div className="garden-mask" onClick={() => setSeedFor(null)}>
          <div className="garden-modal" onClick={e => e.stopPropagation()}>
            <div className="garden-modal-head"><b>{seedFor < 0 ? '选择播种地块' : '第 ' + (seedFor + 1) + ' 块地 · 选择种子'}</b>
              <button className="garden-modal-x" onClick={() => setSeedFor(null)}>✕</button></div>
            <div className="garden-seed-list">
              {view.shop.map((s, i) => {
                // 购买门槛与后端 opPlant 真源一致：等级够 + 水滴够即可买种子并播种。
                // 背包库存（owned）只是「有则优先抵扣 1 粒」，为 0 也能花钱购买 —— 不能当成禁用条件。
                const locked = view.profile.level < s.levelRequired
                const noWater = view.wallet.droplet < s.price
                const dis = locked || noWater || !!busy
                const reason = locked ? ('需 Lv.' + s.levelRequired) : noWater ? '水滴不足' : ''
                return (
                  <button key={i} className="garden-seed-row" disabled={dis} title={reason}
                    onClick={() => {
                      const land = seedFor < 0 ? view.plots.findIndex(p => !p.seed) + 1 : seedFor + 1
                      if (land < 1 || land > 6) { flash('没有空闲地块，先收获或铲除'); setSeedFor(null); return }
                      setSeedFor(null)
                      act('plant', { land, seed: s.name }, 'seed')
                    }}>
                    <span className="garden-shop-ico">{s.icon}</span>
                    <b>{s.name}</b>
                    <span className="meta">{reason || ('💧' + s.price + (s.owned > 0 ? ' · 持有 ' + s.owned + '（优先抵扣）' : ' · 购买并播种'))}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {bindOpen && (
        <div className="garden-mask" onClick={() => setBindOpen(false)}>
          <div className="garden-modal garden-bind-modal" onClick={e => e.stopPropagation()}>
            <div className="garden-modal-head"><b>🔗 绑定 QQ 花园账号</b>
              <button className="garden-modal-x" onClick={() => setBindOpen(false)}>✕</button></div>
            <div className="garden-bind-body">
              <p className="garden-bind-tip">
                绑定后，桌面花园将使用你的真实 QQ 身份（botAppId + QQ openid），
                与 QQ 机器人里的花园读写<strong>同一份数据</strong>；不绑定则保持本机独立存档，两边互不干扰。
              </p>
              {bindView.bound && bindView.binding && (
                <div className="garden-bind-current">
                  <Avatar src={bindView.binding.avatar} alt={bindView.binding.nick || '当前绑定 QQ'}
                    className="garden-bind-avatar" fallback="🐧" />
                  <span>当前绑定：<b>{bindView.binding.nick || 'QQ 用户'}</b></span>
                  <code>{String(bindView.binding.openid).slice(0, 10)}…{String(bindView.binding.openid).slice(-4)}</code>
                  <button className="garden-btn ghost" disabled={!!bindBusy} onClick={doUnbind}>
                    {bindBusy === 'unbind' ? '解绑中…' : '解绑'}
                  </button>
                </div>
              )}
              <div className="garden-bind-sub">选择与本机器人私聊过的 QQ 好友（即你自己的 QQ）：</div>
              {bindView.candidates.length === 0
                ? <div className="garden-empty-card small">还没有候选好友。请先在 QQ 里私聊你的机器人发一条消息，再回来绑定。</div>
                : <div className="garden-bind-list">
                    {bindView.candidates.map((p: any, i: number) => (
                      <div key={i} className="garden-bind-candidate">
                        <Avatar src={p.avatar} alt={p.nick || 'QQ 用户'} className="garden-bind-avatar" fallback="🐧" />
                        <div className="garden-bind-cand-main">
                          <b>{p.nick || 'QQ 用户'}</b>
                          <span className="meta">{String(p.openid).slice(0, 10)}…{String(p.openid).slice(-4)}</span>
                        </div>
                        {p.taken
                          ? <span className="garden-bind-taken">已被其他账户绑定</span>
                          : <button className="garden-btn primary" disabled={!!bindBusy}
                              onClick={() => doBind(p.openid)}>
                              {bindBusy === p.openid ? '绑定中…' : (bindView.bound && bindView.binding && bindView.binding.openid === p.openid ? '已绑定' : '绑定')}
                            </button>}
                      </div>
                    ))}
                  </div>}
            </div>
          </div>
        </div>
      )}

      {loading && !view.plots.length && <div className="garden-loading">花园加载中…</div>}
      {toast && <div className="garden-toast">{toast}</div>}
    </div>
  )
}
