import React, { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { NAV_META, NAV_SECTIONS, BASE_NAV_PAGES } from '@/lib/slices'
import { logout } from '@/lib/session'

// QQ 式左侧图标栏（2026-12-09 按用户要求重做外壳）
// ------------------------------------------------------------------
// 布局对应 QQ 主面板：顶部头像 → 竖向功能图标（消息/联系人/订阅/频道/富媒体/AI/命令/仪表盘/控制面板）
// → 底部「个人中心 / 设置 / 汉堡菜单」。订阅中心、频道、富媒体等原先堆在 232px 侧栏里的 18 项，
// 现在收成图标 + 悬停标题；全量功能走「更多功能」宫格，个人中心与设置收进底部账户菜单。
//
// 🚨 三条不变量：
//   ① 路由与权限口径零改动：这里只换导航外观，点的还是 NAV_META 里的同一个 path；
//   ② 插片启用表（slice/list）照旧生效：navGroups 由 App 传入，隐藏的功能不会出现在图标栏与宫格里；
//   ③ 任何一项都不丢：不在图标栏的页面全部在「更多功能」里可点，避免导航改版把入口吞掉。

// 图标栏固定顺序（QQ 的「消息」在最上）。key 必须存在于 NAV_META。
const RAIL_KEYS = ['c2c', 'group', 'subscribe', 'channel', 'media', 'ai', 'commands', 'dashboard', 'control']

// 图标栏文案：/c2c 已是 QQ 式「消息」页（好友+群聊会话），/group 是联系人/群目录，
// 只覆盖图标栏与「更多功能」里的叫法，不改 NAV_META（路由、插片启用表、控制面板目录口径不动）。
const RAIL_LABEL: Record<string, string> = { c2c: '消息', group: '联系人' }
const railName = (m: any) => RAIL_LABEL[m.key] || m.name

interface Props {
  navGroups: { key: string; name: string; items: any[] }[]
  // 插片启用表原样（slice/list 的 enabled）。缺省=还没加载完，此时按「全开」渲染，
  // 宁可多给入口也不给空栏；加载完成后按 enabled[key] === false 关闭。
  slices?: Record<string, boolean> | null
  badges: Record<string, number>
}

export function AppRail({ navGroups, slices, badges }: Props) {
  const nav = useNavigate()
  const loc = useLocation()
  const [allOpen, setAllOpen] = useState(false)
  const [accOpen, setAccOpen] = useState(false)

  // 切页即收起弹层，避免面板盖住新页面
  useEffect(() => { setAllOpen(false); setAccOpen(false) }, [loc.pathname])

  // 可见性判据（与 slices.ts 的 isEnabled 同口径，只是这里不依赖 tier）：
  //   hidden 强制关闭 > locked 常开 > 启用表显式 false 关闭 > 其余默认开。
  // 🚨 不能用「primary 分组里是否存在」当判据：secondary 页（定时任务/日志/后台…）本来就不在
  //    primaryNavGroups 里，那样会被误判成未启用，从「更多功能」里整体消失（导航改版最易吞入口的坑）。
  const visible = (key: string) => {
    const meta: any = NAV_META[key]
    if (!meta) return false
    if (meta.hidden) return false
    if (meta.locked) return true
    if (slices && slices[key] === false) return false
    return true
  }
  const railItems = RAIL_KEYS.map(k => NAV_META[k]).filter(Boolean).filter(m => visible(m.key))

  const isActive = (path: string) => loc.pathname === path || loc.pathname.indexOf(path + '/') === 0
  const badgeOf = (key: string) => {
    const meta = NAV_META[key]
    const bk = meta && meta.badgeKey
    return (bk && badges[bk]) || 0
  }

  const closeAll = () => { setAllOpen(false); setAccOpen(false) }

  return (
    <aside className="qq-rail">
      {/* 🚨 顶部原本还有一个「品牌头像 → /profile」入口，与底部个人中心图标重复（用户要求只留一个）。
          保留底部那个（与设置/菜单同一组，符合 QQ 的账户区位置），顶部不再放任何账户入口。 */}
      <nav className="qq-rail-nav" aria-label="主导航">
        {railItems.map(m => (
          <button
            key={m.key}
            className={'qq-rail-item' + (isActive(m.path) ? ' active' : '')}
            data-path={m.path}
            title={railName(m)}
            aria-label={railName(m)}
            onClick={() => nav(m.path)}
          >
            <Icon name={m.icon} size={21} />
            {badgeOf(m.key) > 0 && <i className="qq-dot" />}
          </button>
        ))}
        <div className="qq-rail-sep" />
        <button
          className={'qq-rail-item' + (allOpen ? ' active' : '')}
          title="更多功能"
          aria-label="更多功能"
          onClick={() => { setAllOpen(v => !v); setAccOpen(false) }}
        >
          <Icon name="grid" size={20} />
        </button>
      </nav>

      <div className="qq-rail-foot">
        <button className={'qq-rail-item' + (isActive('/profile') ? ' active' : '')} title="个人中心" aria-label="个人中心" onClick={() => nav('/profile')}>
          <Icon name="profile" size={19} />
          {badgeOf('profile') > 0 && <i className="qq-dot" />}
        </button>
        <button className={'qq-rail-item' + (isActive('/settings') ? ' active' : '')} title="设置" aria-label="设置" onClick={() => nav('/settings')}>
          <Icon name="settings" size={19} />
        </button>
        <button
          className={'qq-rail-item' + (accOpen ? ' active' : '')}
          title="菜单"
          aria-label="菜单"
          onClick={() => { setAccOpen(v => !v); setAllOpen(false) }}
        >
          <Icon name="menu" size={19} />
        </button>
      </div>

      {(allOpen || accOpen) && <div className="qq-pop-mask" onClick={closeAll} />}

      {allOpen && (
        <div className="qq-pop all" role="menu">
          <div className="qq-pop-title">全部功能</div>
          {NAV_SECTIONS.map(sec => {
            const items = BASE_NAV_PAGES.filter(p => p.section === sec.key && visible(p.key))
            if (!items.length) return null
            return (
              <div key={sec.key}>
                <div className="qq-pop-title" style={{ paddingTop: 4 }}>{sec.name}</div>
                <div className="qq-pop-grid">
                  {items.map(p => (
                    <button key={p.key} className="qq-pop-cell" data-path={p.path} title={p.name} onClick={() => { nav(p.path); closeAll() }}>
                      <Icon name={p.icon} size={19} />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {accOpen && (
        <div className="qq-pop account" role="menu">
          <button className="qq-pop-item" onClick={() => { nav('/profile'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="profile" size={17} /></span>
            <span className="qq-pop-label">个人中心</span>
          </button>
          <button className="qq-pop-item" onClick={() => { nav('/settings'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="settings" size={17} /></span>
            <span className="qq-pop-label">设置</span>
          </button>
          <div className="qq-pop-sep" />
          <button className="qq-pop-item" onClick={() => { nav('/content'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="cards" size={17} /></span>
            <span className="qq-pop-label">内容维护</span>
          </button>
          <button className="qq-pop-item" onClick={() => { nav('/c2c/console'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="logs" size={17} /></span>
            <span className="qq-pop-label">聊天记录管理</span>
          </button>
          <div className="qq-pop-sep" />
          <button className="qq-pop-item" onClick={() => { nav('/envcheck'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="refresh" size={17} /></span>
            <span className="qq-pop-label">检查更新与环境</span>
          </button>
          <button className="qq-pop-item" onClick={() => { nav('/commands'); closeAll() }}>
            <span className="qq-pop-ico"><Icon name="infoCircle" size={17} /></span>
            <span className="qq-pop-label">帮助与命令库</span>
          </button>
          <div className="qq-pop-sep" />
          <button className="qq-pop-item danger" onClick={() => { closeAll(); logout() }}>
            <span className="qq-pop-ico"><Icon name="lock" size={17} /></span>
            <span className="qq-pop-label">退出登录</span>
          </button>
        </div>
      )}
    </aside>
  )
}
