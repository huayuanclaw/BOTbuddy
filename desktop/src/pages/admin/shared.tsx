import React from 'react'
import { call } from '@/lib/api'
import { getRouter } from '@/wx/bridge'
import { iconNode } from '@/components/Icon'

// admin 六个子模块的公共件：子导航 + 目标（群/频道）加载 + 常用格式化。
// 单一真源：子页清单只在这里写一次，导航条与路由表都从这里取（避免「加了页面但导航里没有」）。

export const ADMIN_SUBS = [
  { path: '/admin', label: '系统状态', icon: 'stats' },
  { path: '/admin/calendar', label: '群日历', icon: 'calendar' },
  { path: '/admin/tags', label: '成员标签', icon: 'tag' },
  { path: '/admin/announcement', label: '群公告', icon: 'announce' },
  { path: '/admin/linkparser', label: '链接解析', icon: 'link' },
  { path: '/admin/checkin', label: '签到任务', icon: 'checkCircle' },
  { path: '/admin/material', label: '素材库', icon: 'image' },
  // 平台级数据管理：全工作平台用户 / 机器人（管理员权限服务端判定）
  { path: '/admin/users', label: '平台用户', icon: 'group' },
  { path: '/admin/bots', label: '平台机器人', icon: 'bot' },
]

export function currentAdminPath(): string {
  try {
    const r: any = getRouter()
    return (r && r.currentRoute && r.currentRoute()) || ''
  } catch (e) { return '' }
}

export function go(path: string) {
  const r: any = getRouter()
  if (r) r.navigate({ url: path })
}

export function AdminNav({ active }: { active?: string }) {
  const cur = active || currentAdminPath()
  return (
    <div className="tabs">
      {ADMIN_SUBS.map(function (s) {
        return (
          <div key={s.path} className={'tab' + (cur === s.path ? ' active' : '')} onClick={function () { go(s.path) }}>
            {iconNode(s.icon, 15)} {s.label}
          </div>
        )
      })}
    </div>
  )
}

// 群列表（group/list 返回的是数组，不是 { list }）
export async function loadGroups(): Promise<any[]> {
  const r: any = await call('group/list', {})
  if (!r || !r.ok) return []
  const d = r.data
  return Array.isArray(d) ? d : ((d && d.list) || [])
}

// 子频道（channel/list 返回 { list }）
export async function loadChannels(): Promise<any[]> {
  const r: any = await call('channel/list', {})
  if (!r || !r.ok) return []
  const d = r.data
  return (d && d.list) || []
}

// 北京时间展示
export function fmtTime(ms: number | string): string {
  const t = Number(ms) || 0
  if (!t) return ''
  const d = new Date(t + 8 * 3600 * 1000)
  const p = function (n: number) { return String(n).padStart(2, '0') }
  return (d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}
export function fmtDay(ms: number | string): string {
  const t = Number(ms) || 0
  if (!t) return ''
  const d = new Date(t + 8 * 3600 * 1000)
  const p = function (n: number) { return String(n).padStart(2, '0') }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
}
// 今天（北京）YYYY-MM-DD
export function todayStr(): string { return fmtDay(Date.now()) }

// 只渲染一次的错误/成功条
export function MsgBar({ msg, type }: { msg: string; type?: string }) {
  if (!msg) return null
  return <div className={'card ' + (type === 'error' ? 'err' : (type === 'ok' ? 'ok' : 'meta'))}>{msg}</div>
}

// 统一空态文案：明确说「为什么空」，不写「暂无数据」了事
export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>
}
