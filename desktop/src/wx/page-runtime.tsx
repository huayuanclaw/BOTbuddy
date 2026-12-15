import React, { useState, useEffect, useRef } from 'react'
import { getRouter } from './bridge'

// 初始 data 深拷贝：spec.data 是所有页面实例共享的模块级对象，
// 旧版只做浅拷贝 ⇒ 页面里 `this.data.form.name = x` 会污染 spec.data，
// 切页重建实例后读到上一次留下的脏值（多用户/多机器人隔离也会被串）。
function cloneInitial(v: any): any {
  if (Array.isArray(v)) return v.map(cloneInitial)
  if (v && typeof v === 'object') {
    if (v instanceof Date) return new Date(v.getTime())
    const o: any = {}
    for (const k in v) o[k] = cloneInitial(v[k])
    return o
  }
  return v
}

// 支持 'a.b.c': value 形式的路径 setData（小程序原生能力）。
// 🚨 必须沿途克隆容器：旧版直接改 next.a.b，而 next 是 {...prev} 的浅拷贝，
//    next.a 与 prev.a / spec.data.a 是同一个对象 ⇒ 一次路径赋值污染共享数据。
function setPath(obj: any, path: string, value: any) {
  const keys = path.split('.')
  let cur = obj
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]
    const base = cur[k]
    cur[k] = Array.isArray(base) ? base.slice()
      : (base && typeof base === 'object') ? { ...base } : {}
    cur = cur[k]
  }
  cur[keys[keys.length - 1]] = value
}

function applyPatch(prev: any, patch: any) {
  if (typeof patch === 'function') return patch(prev) || prev
  const next: any = { ...prev }
  for (const k in patch) {
    if (k.indexOf('.') >= 0) setPath(next, k, patch[k])
    else next[k] = patch[k]
  }
  return next
}

/**
 * Page(spec) —— 小程序 Page() 的桌面等价实现。
 * 保留现有 .js 控制器逻辑（data / onLoad / onShow / 事件方法）几乎不动，
 * 仅要求把原 WXML 视图写成 spec.render(ctx) 返回的 JSX。
 * 这样 200+ 页面的移植 = 翻译视图层，逻辑复用，最不易出错。
 */
export function Page(spec: any) {
  const PageView = (props: any) => {
    const [data, setDataState] = useState<any>(() => cloneInitial(spec.data || {}))
    const instRef = useRef<any>(null)

    if (!instRef.current) {
      const inst: any = {
        data,                     // 与 React state 同一个起点对象
        props,
        options: props.query || {},
        route: props.route || (getRouter()?.currentRoute?.() || ''),
        // 🚨 小程序 setData 是「同步可见」的：调用返回后 this.data 必须已是新值。
        //    旧版写成 setDataState(prev => {...})，React 18 自动批处理会把 updater
        //    推迟到事件处理结束后才执行，期间 this.data 仍是旧对象。
        //    于是「setData 打开弹窗 → 立刻 _loadXxx() 读 this.data → 再 setData」
        //    会用旧对象把刚打开的弹窗覆盖回 visible:false（症状：点击没有反应）。
        //    仪表盘今日消息 / 今日命令 / 活跃用户 / 活跃群四张卡全中招。
        //    现在 inst.data 是唯一真源：先同步算好并赋值，React flush 时取同一对象，
        //    同一 tick 内多次 setData 天然累加，不会互相覆盖。
        setData(patch: any, cb?: () => void) {
          const next = applyPatch(inst.data || {}, patch)
          inst.data = next
          setDataState(() => inst.data)
          if (cb) setTimeout(cb, 0)
        },
        navTo(e: any) {
          const url = e?.currentTarget?.dataset?.path
          if (url) getRouter()?.navigate({ url })
        }
      }
      // 绑定 spec 上的方法（this 指向实例）
      for (const k in spec) {
        if (k === 'data' || k === 'render' || k === 'name') continue
        if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
      }
      instRef.current = inst
    }

    const inst = instRef.current
    inst.props = props
    // 🚨 不要在每次渲染写 inst.data = data：父组件插队渲染时 data 可能落后于
    //    同步 setData 的结果，会把刚写入的新值回滚。inst.data 由 setData 单一维护。

    // 🚨 onShow 必须只在「挂载 = 页面显示」时跑一次。
    //    原实现是 `useEffect(() => { inst.onShow?.() })`（没有依赖数组）⇒ 每次重渲染都跑一遍：
    //    页面里任何 setData 都会触发 onShow → 重新拉全量接口 → 用服务端值覆盖本地编辑。
    //    症状：Intents 勾选框点了立刻弹回、输入框刚打字就被清空，接口还会被无限重刷。
    //    桌面端切页 = 组件卸载后重建（见 router.tsx 的 Guard），所以「显示」等价于「挂载」，
    //    卸载时补 onHide + onUnload，与小程序生命周期一致。
    useEffect(() => {
      inst.onLoad?.(props.query || {})
      inst.onShow?.()
      return () => { inst.onHide?.(); inst.onUnload?.() }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return typeof spec.render === 'function' ? spec.render(inst) : null
  }
  PageView.displayName = spec.name || 'PageView'
  return PageView
}
