import React, { useState, useCallback, useEffect, useRef, createContext, useContext } from 'react'
import { setRouter, RouterBridge } from './bridge'

// 桌面端路由：等价小程序的页面栈 + app.js 的三道守卫（登录态 / 机器人配置 / 插片）。
// 用 react-router 承载，但对外暴露 navigate/redirect/reLaunch/back 以兼容 wx.* 调用。
import { Routes, Route, useNavigate, useLocation, Navigate } from 'react-router-dom'
import { navRequiresBot } from '../lib/slices'
import { readBotGate, subscribeBotGate } from '../lib/botGate'

// 路由表：由 pages 注册（脚手架阶段先放 login/dashboard，后续逐页补充）
export const routeTable: Record<string, React.ComponentType<any>> = {}
export function registerRoute(path: string, Comp: React.ComponentType<any>) {
  routeTable[path] = Comp
}

// 受守卫保护的路由渲染
function Guard({ spec, Comp }: { spec: any; Comp: React.ComponentType<any> }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [allowed, setAllowed] = useState<null | boolean>(null)
  // 门控改为订阅式：check 完成 / 设置页增删切换机器人后都会广播，横幅立即纠正，
  // 不再依赖「启动时读一次 localStorage」的过期快照。
  const [gate, setGate] = useState(readBotGate)

  useEffect(() => {
    // 登录态守卫
    const token = localStorage.getItem('session_token')
    const needsLogin = !(spec && spec.public) && location.pathname !== '/login'
    if (needsLogin && !token) {
      navigate('/login?redirect=' + encodeURIComponent(location.pathname))
      setAllowed(false)
      return
    }
    setAllowed(true)
  }, [location.pathname])

  useEffect(() => subscribeBotGate(setGate), [])

  if (allowed === false) return null
  if (allowed === null) return null
  // needsBot 在 render 期由当前路由直接算，路由一变立即重算；gate 变化走订阅 state。
  const needsBot = !!((spec && spec.requiresBot) || navRequiresBot(location.pathname))
  const botGated = needsBot && gate.checked && !gate.hasBot
  return (
    <>
      {botGated && (
        <div className="card" style={{ borderLeft: '3px solid #e6a23c', marginBottom: 12 }}>
          <b>尚未绑定激活机器人</b>
          <div className="meta">该模块的数据按机器人隔离，未绑定时列表会为空。请到「设置 → 我的机器人」添加 AppID 与 AppSecret。</div>
        </div>
      )}
      <Comp route={location.pathname.replace(/^\//, '')} query={Object.fromEntries(new URLSearchParams(location.search))} />
    </>
  )
}

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const stackRef = useRef<string[]>([])

  const bridge: RouterBridge = {
    navigate: ({ url }) => navigate(normalize(url)),
    redirect: ({ url }) => navigate(normalize(url), { replace: true }),
    reLaunch: ({ url }) => { stackRef.current = []; navigate(normalize(url), { replace: true }) },
    back: ({ delta } = {}) => window.history.go(-(delta || 1)),
    currentRoute: () => location.pathname.replace(/^\//, ''),
    pushLoginFrom: (url) => navigate('/login?redirect=' + encodeURIComponent(url)),
    onSessionExpired: () => navigate('/login')
  }

  useEffect(() => { setRouter(bridge) }, [location.pathname])

  return <>{children}</>
}

function normalize(url: string) {
  // 小程序路径形如 /pages/login/login → 桌面路由 /login
  // 🚨 query 必须保留：群工具详情、公众号详情等页面靠 ?id=xxx 定位，
  //    旧写法 url.split('?')[0] 直接把参数吃掉，点磁贴会进空白详情页。
  const q = url.indexOf('?')
  const pathPart = q >= 0 ? url.slice(0, q) : url
  const query = q >= 0 ? url.slice(q) : ''
  let p = pathPart.replace(/\/pages\//, '/').replace(/\/$/, '')
  // 空路径 = 软件启动落点。用户要求「打开就进消息页」（QQ 行为），不再落仪表盘；
  // 仪表盘仍在图标栏第一屏可点，路由与权限口径不变。
  if (p === '') p = '/c2c'
  return (p || '/c2c') + query
}

export function AppRoutes() {
  return (
    <Routes>
      {Object.entries(routeTable).map(([path, Comp]) => (
        <Route key={path} path={path} element={<Guard Comp={Comp as any} spec={(Comp as any).__pageSpec} />} />
      ))}
      <Route path="*" element={<Navigate to="/c2c" replace />} />
    </Routes>
  )
}
