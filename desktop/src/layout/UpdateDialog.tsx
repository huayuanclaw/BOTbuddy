import React, { useCallback, useEffect, useState } from 'react'

/**
 * 应用内更新弹窗（无业务服务器版）
 * ------------------------------------------------------------------
 * 信源：主进程从软件平台静态清单拉取的版本信息，通过 window.botApi.updateCheck() 返回。
 * 组件不自己判断版本（版本比较在主进程纯函数 decideUpdate，fail-closed）。
 *
 * 交互铁律：
 *   ① 三种关闭：✕ / 点遮罩 / Esc；正在安装时不可关闭（busy 防重，避免中途打断）。
 *   ② 用户动作：立即更新 / 稍后24h / 跳过此版本 / 前往下载页，全部走主进程通道。
 *   ③ 失败如实提示：reason + stage 直接显示，不编造"成功"；安装失败主进程已自动回退。
 *   ④ 安装触发后主进程拉起安装器并退出应用，组件只展示"正在启动安装"状态。
 */

type UpdateInfo = {
  ok: boolean
  prompt?: boolean
  reason?: string
  currentVersion?: string
  latestVersion?: string
  releaseNotes?: string
  downloadPageUrl?: string
  publishedAt?: string
  strategy?: 'full' | 'delta'
  size?: number
  hasInstaller?: boolean
}

type InstallResult = { ok: boolean; reason?: string; stage?: string; version?: string; backupPath?: string }

function prettySize(n?: number): string {
  if (!n || !(Number(n) > 0)) return ''
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'
}

export function UpdateDialog() {
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<InstallResult | null>(null)
  const [checking, setChecking] = useState(false)

  const api: any = typeof window !== 'undefined' ? (window as any).botApi : null

  const close = useCallback(() => {
    if (busy) return // 安装中不可关
    setOpen(false)
    setResult(null)
  }, [busy])

  // 主进程推送（菜单「检查更新」/ 启动静默检查命中）→ 打开弹窗
  useEffect(() => {
    if (!api || !api.onUpdatePrompt) return
    let gotPush = false
    const off = api.onUpdatePrompt((payload: any) => {
      const p = payload || {}
      if (p.ok && p.prompt) {
        gotPush = true
        try { sessionStorage.setItem('bb-update-pushed', '1') } catch (e) {}
        setInfo(p); setResult(null); setOpen(true)
      }
    })
    // 启动兜底：主进程 6s 静默检查若早于本组件订阅就绪，IPC 推送会丢失。
    // 延时 7s 在「没收到推送且本会话未拉过」时主动检查一次，sessionStorage 防重复。
    const KEY = 'bb-update-boot-checked'
    let pulled = false
    let already = false
    try { already = sessionStorage.getItem(KEY) === '1' } catch (e) {}
    const timer = window.setTimeout(async () => {
      if (gotPush || pulled || already || !api.updateCheck) return
      pulled = true
      try { sessionStorage.setItem(KEY, '1') } catch (e) {}
      try {
        const r = await api.updateCheck()
        if (r && r.ok && r.prompt) { setInfo(r); setResult(null); setOpen(true) }
      } catch (e) { /* fail-closed：拉不到就不提示 */ }
    }, 7000)
    return () => { if (off) off(); window.clearTimeout(timer) }
  }, [api])

  // Esc 关闭（安装中除外）
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])

  // 手动检查（设置页/关于里可触发；这里暴露一个全局方法便于其它组件调用）
  useEffect(() => {
    if (!api) return
    ;(window as any).__bbCheckUpdate = async () => {
      if (!api.updateCheck || checking) return
      setChecking(true)
      try {
        const r = await api.updateCheck()
        if (r && r.ok && r.prompt) { setInfo(r); setResult(null); setOpen(true) }
        else (window as any).__bbToast && (window as any).__bbToast((r && r.reason) || '当前已是最新版本')
      } catch (e) {
        (window as any).__bbToast && (window as any).__bbToast('检查更新失败，请稍后重试')
      } finally { setChecking(false) }
    }
    return () => { delete (window as any).__bbCheckUpdate }
  }, [api, checking])

  const doInstall = async () => {
    if (!api || !api.updateInstall || busy) return
    setBusy(true)
    setResult(null)
    try {
      const r = await api.updateInstall()
      setResult(r || { ok: false, reason: '安装未返回结果' })
      if (r && r.ok) {
        // 安装器已拉起，稍后应用会被覆盖退出
      }
    } catch (e) {
      setResult({ ok: false, reason: '安装调用异常', stage: 'exception' })
    } finally { setBusy(false) }
  }

  const doSnooze = async () => {
    if (!api || !api.updateSnooze) return
    try { await api.updateSnooze(24) } catch (e) {}
    close()
  }

  const doSkip = async () => {
    if (!api || !api.updateSkip || !info) return
    try { await api.updateSkip(info.latestVersion) } catch (e) {}
    close()
  }

  const doOpenDownload = async () => {
    if (!api || !api.updateOpenDownload || !info || !info.downloadPageUrl) return
    try { await api.updateOpenDownload(info.downloadPageUrl) } catch (e) {}
    close()
  }

  if (!open || !info) return null

  const installing = busy || (!!result && result.ok)
  const stageText: Record<string, string> = {
    config: '尚未配置更新地址', manifest: '校验版本清单失败', download: '安装包下载或校验失败',
    backup: '数据备份失败（已中止安装）', install: '安装器启动失败', exception: '安装异常'
  }

  return (
    <div className="qq-update-layer" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="qq-update-dialog" role="dialog" aria-modal="true" aria-label="发现新版本">
        <div className="qq-update-head">
          <div className="qq-update-title">
            <span className="qq-update-badge">新版本</span>
            <span>发现 BOTbuddy 新版本</span>
          </div>
          <button type="button" className="qq-update-x" onClick={close} disabled={busy} aria-label="关闭">✕</button>
        </div>

        <div className="qq-update-body">
          <div className="qq-update-ver">
            <span className="qq-update-old">v{info.currentVersion || '—'}</span>
            <span className="qq-update-arrow">→</span>
            <span className="qq-update-new">v{info.latestVersion || '—'}</span>
            {info.strategy === 'delta' && <span className="qq-update-tag">增量</span>}
            {info.strategy === 'full' && <span className="qq-update-tag alt">全量</span>}
          </div>
          {info.publishedAt && <div className="qq-update-date">发布时间：{String(info.publishedAt).slice(0, 10)}</div>}
          {!!info.size && <div className="qq-update-date">安装包大小：{prettySize(info.size)}</div>}
          <div className="qq-update-notes">
            <div className="qq-update-notes-h">更新说明</div>
            <pre>{info.releaseNotes || '本次更新详见软件平台下载页。'}</pre>
          </div>

          {result && !result.ok && (
            <div className="qq-update-err" role="alert">
              更新失败{result.stage ? '（' + (stageText[result.stage] || result.stage) + '）' : ''}：{result.reason || '未知原因'}
              {result.stage === 'backup' && <div className="qq-update-hint">你的数据未被改动，可稍后重试。</div>}
              {result.stage === 'install' && <div className="qq-update-hint">已自动回退到更新前的数据，旧版本可继续使用。</div>}
              <div className="qq-update-hint">可前往软件平台下载页手动安装。</div>
            </div>
          )}
          {installing && (
            <div className="qq-update-progress" role="status">
              <div className="qq-update-spin" />
              <span>{result && result.ok ? '安装程序已启动，应用即将重启…' : '正在下载并校验安装包，请勿关闭…'}</span>
            </div>
          )}
        </div>

        <div className="qq-update-actions">
          <button type="button" className="qq-update-btn primary" onClick={doInstall} disabled={installing}>
            {installing ? '更新中…' : '立即更新'}
          </button>
          <button type="button" className="qq-update-btn" onClick={doSnooze} disabled={installing}>稍后 24 小时</button>
          <button type="button" className="qq-update-btn" onClick={doSkip} disabled={installing}>跳过此版本</button>
          {info.downloadPageUrl && (
            <button type="button" className="qq-update-btn link" onClick={doOpenDownload} disabled={installing}>前往下载页</button>
          )}
        </div>
        <div className="qq-update-foot">关闭方式：✕ / 点击空白处 / Esc　·　更新不会删除你的本地数据</div>
      </div>
    </div>
  )
}

export default UpdateDialog
