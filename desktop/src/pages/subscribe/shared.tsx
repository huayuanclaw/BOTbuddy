import React from 'react'
import { call } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { iconNode } from '@/components/Icon'
import { ALL_TARGET_KEY, allTargetLabel } from './subscribeConfig'
import './subnav.css'

// 订阅中心子页共用：子导航 + 目标（群/频道/私聊）候选加载 + 目标记忆。
// 🚨 目标记忆只存**本地选择**，绝不影响服务端判权：所有 action 仍按 botAppId 查库。

export const SUB_NAV = [
  { path: '/subscribe', label: '订阅列表', icon: 'list' },
  { path: '/subscribe/wechat', label: '公众号', icon: 'news' },
  { path: '/subscribe/keyword', label: '关键词', icon: 'search' },
  { path: '/subscribe/push', label: '定时推送', icon: 'calendar' },
  { path: '/subscribe/daily', label: '每日早报', icon: 'subscribe' }
]

// 公众号账号搜索 / 手动添加：先隐藏入口，等能力具备再放开（2026-11-07）
// 原因：微信没有公开接口能「按公众号名字反查账号并抓到文章」，搜索依赖自建
//       文章服务 searchbiz，手动添加需要用户自己备好 fakeid 或 RSS 聚合源，
//       现在放出来只会让用户点了拿不到内容。
// 🚨 这里只关「入口」，代码 / 路由 / 方法 / 后端 action 全部保留不删：
//    恢复时把下面这一个常量改回 true，公众号主页两个按钮与两个子页即原样回来。
export const MP_ADD_ENABLED = false
export const MP_ADD_NOTICE = '公众号账号搜索与手动添加入口暂未开放：微信没有公开接口能由名称反查并抓取文章。要发单篇微信文章，请用「搜文章 · 解析 · 发送」。'

export function go(path: string) { getRouter()?.navigate({ url: path }) }

/**
 * 子页布局：左侧固定导航 + 右侧内容（对齐群管理页的分区导航形态，2026-11-19）。
 * 用法：<SubNav active="/subscribe">…本页内容…</SubNav> —— children 渲进右栏。
 * 五个子页本就是独立路由，这里只换导航形态，不改任何路由与数据流。
 */
export function SubNav({ active, children }: { active: string; children?: any }) {
  return (
    <div className="subl-body">
      <aside className="subl-side">
        <nav className="subl-nav">
          {SUB_NAV.map(t => (
            <button key={t.path} className={'subl-nav-item' + (active === t.path ? ' active' : '')} onClick={() => go(t.path)}>
              {iconNode(t.icon, 15)}<span>{t.label}</span>
            </button>
          ))}
        </nav>
      </aside>
      <main className="subl-main">{children}</main>
    </div>
  )
}

// ── 目标记忆（跨子页保持一致，避免每页都要重选一次）──
export interface TargetSel { pushTargetType: 'group' | 'channel' | 'c2c'; pushTargetId: string; label: string }

const TKEY = 'sub_target_sel'
export function getLastTarget(): TargetSel {
  try {
    const raw = localStorage.getItem(TKEY)
    if (raw) {
      const o = JSON.parse(raw)
      if (o && (o.pushTargetType === 'group' || o.pushTargetType === 'channel' || o.pushTargetType === 'c2c') && o.pushTargetId) return o
    }
  } catch { /* 损坏就退回空选择，不炸页面 */ }
  return { pushTargetType: 'group', pushTargetId: '', label: '' }
}
export function setLastTarget(t: TargetSel) {
  try { localStorage.setItem(TKEY, JSON.stringify(t)) } catch { /* 忽略配额异常 */ }
}

// ── 候选加载：群 / 子频道 / 私聊用户（同一份供所有子页使用）──
export async function loadTargetOptions() {
  const [g, c, p] = await Promise.all([
    call('group/list', {}), call('channel/list', {}), call('task/c2c_targets', {}).catch(() => null)
  ])
  const groups = ((g && g.ok && g.data) || []).filter((x: any) => x.alive !== false && x.groupId)
    .map((x: any) => ({ id: x.groupId, name: x.name || '未命名群', memberCount: x.memberCount || 0 }))
  const chRaw = (c && c.ok && c.data && c.data.list) || []
  // 只允许「子频道」作为推送目标：Guild 本身发不了消息
  const channels = chRaw.filter((x: any) => x.id && x.type !== 'guild')
    .map((x: any) => ({ id: x.id, name: x.name || x.id, guildName: x.guildName || '' }))
  // 私聊候选来自 c2c_history（只有真给机器人发过消息的用户才会出现，不编造 openid）
  const c2cUsers = ((p && p.ok && p.data) || []).filter((x: any) => x && x.id)
    .map((x: any) => ({ id: x.id, name: x.name || ('QQ用户·' + String(x.id).slice(-4)) }))
  // 🚨 这里只返回真实候选，不内置「全部」项：Daily/WechatAdd 等配置页按 groupId 查单群配置，
  //    哨兵混进去会被当成群 id。需要「全部」的订阅页请自行用 withAllOption() 包装。
  return { groups: groups, channels: channels, c2cUsers: c2cUsers }
}

export function targetLabelOf(t: { pushTargetType: string; pushTargetId: string }, opt?: { groups: any[]; channels: any[]; c2cUsers?: any[] }) {
  if (!t.pushTargetId) return '未选择'
  // 「全部」哨兵：用统一文案，不查候选池（名单在推送时动态展开）
  if (String(t.pushTargetId) === ALL_TARGET_KEY) {
    const l = allTargetLabel(t.pushTargetType)
    if (l) return l
  }
  const pool = t.pushTargetType === 'channel' ? (opt && opt.channels) || []
    : (t.pushTargetType === 'c2c' ? (opt && opt.c2cUsers) || [] : (opt && opt.groups) || [])
  const hit = pool.filter((x: any) => x.id === t.pushTargetId)[0]
  const prefix = t.pushTargetType === 'channel' ? '频道 ' : (t.pushTargetType === 'c2c' ? '私聊 ' : '群 ')
  return prefix + (hit ? hit.name : t.pushTargetId)
}

// ── 时间格式（本地时区，桌面端即北京时间）──
export function fmtTime(iso: string | number) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export function agoText(iso: string | number) {
  if (!iso) return '从未'
  const t = new Date(iso).getTime()
  if (!t || isNaN(t)) return '从未'
  const s = Math.floor((Date.now() - t) / 1000)
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return Math.floor(s / 86400) + ' 天前'
}

// 统一把 query 里的目标读出来（子页从列表跳转时带上 pushTargetType/pushTargetId）
export function targetFromQuery(query: any): TargetSel {
  const t = String((query && query.pushTargetType) || '')
  const id = String((query && query.pushTargetId) || '')
  if ((t === 'group' || t === 'channel' || t === 'c2c') && id) return { pushTargetType: t as any, pushTargetId: id, label: String((query && query.label) || '') }
  return getLastTarget()
}
