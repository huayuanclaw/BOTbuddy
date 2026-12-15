import React, { useState, useCallback, useEffect } from 'react'
import { setUI, UIBridge } from './bridge'

// 桌面端 UI 反馈层：等价小程序的 showToast/showModal/showLoading/showActionSheet/chooseImage/previewImage。
// 通过 setUI 注册到 bridge，供 wx.* 调用。
export function UIProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<{ title: string; icon: string } | null>(null)
  const [modal, setModal] = useState<{ title: string; content: string; showCancel: boolean; confirmText: string; cancelText: string; resolve: (r: any) => void } | null>(null)
  const [loading, setLoading] = useState<{ show: boolean; title?: string }>({ show: false })
  const [sheet, setSheet] = useState<{ itemList: string[]; resolve: (r: any) => void } | null>(null)
  const [preview, setPreview] = useState<{ urls: string[]; current: string } | null>(null)

  const bridge: UIBridge = {
    toast: ({ title, icon, duration }) => {
      setToast({ title, icon: icon || 'none' })
      setTimeout(() => setToast(null), duration || 2000)
    },
    modal: (opts) => new Promise((resolve) => {
      setModal({
        title: opts.title || '提示', content: opts.content, showCancel: opts.showCancel !== false,
        confirmText: opts.confirmText || '确定', cancelText: opts.cancelText || '取消', resolve
      })
    }),
    loading: (show, title) => setLoading({ show, title }),
    actionSheet: (opts) => new Promise((resolve) => setSheet({ itemList: opts.itemList, resolve })),
    chooseImage: async (opts) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.multiple = (opts.count || 1) > 1
      return new Promise((resolve) => {
        input.onchange = async () => {
          const files = Array.from(input.files || [])
          const tempFiles = await Promise.all(files.map(async (f) => ({
            path: URL.createObjectURL(f),
            base64: await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.readAsDataURL(f) })
          })))
          resolve({ tempFiles })
        }
        input.click()
      })
    },
    previewImage: (opts) => setPreview({ urls: opts.urls, current: opts.current || opts.urls[0] })
  }

  useEffect(() => { setUI(bridge); (window as any).__botUI = bridge }, [])

  return (
    <>
      {children}

      {toast && (
        <div style={s.toast}>
          {toast.icon === 'success' && '✓ '}{toast.icon === 'loading' && '… '}{toast.title}
        </div>
      )}

      {loading.show && (
        // 深色半透明胶囊（样式见 global.css）：旧的白底方块在深色主题下浅字看不见，
        // 且发一条消息就盖满全屏，非常打断；聊天发送已改为不弹遮罩（callAuto opts.mask=false）。
        <div className="wx-mask-loading">
          <div className="wx-loading-pill">
            <i className="wx-spinner" />
            <span>{loading.title || '加载中…'}</span>
          </div>
        </div>
      )}

      {modal && (
        <div style={s.mask} onClick={() => { if (!modal.showCancel) modal.resolve({ confirm: false }) }}>
          <div style={s.modalBox} onClick={e => e.stopPropagation()}>
            <div style={s.modalTitle}>{modal.title}</div>
            <div style={s.modalContent}>{modal.content}</div>
            <div style={s.modalBtns}>
              {modal.showCancel && <button style={s.btnGhost} onClick={() => { modal.resolve({ confirm: false }); setModal(null) }}>{modal.cancelText}</button>}
              <button style={s.btnPrimary} onClick={() => { modal.resolve({ confirm: true }); setModal(null) }}>{modal.confirmText}</button>
            </div>
          </div>
        </div>
      )}

      {sheet && (
        <div style={s.mask} onClick={() => { sheet.resolve({ tapIndex: -1 }); setSheet(null) }}>
          <div style={s.sheetBox} onClick={e => e.stopPropagation()}>
            {sheet.itemList.map((it, i) => (
              <div key={i} style={s.sheetItem} onClick={() => { sheet.resolve({ tapIndex: i }); setSheet(null) }}>{it}</div>
            ))}
            <div style={{ ...s.sheetItem, color: '#999' }} onClick={() => { sheet.resolve({ tapIndex: -1 }); setSheet(null) }}>取消</div>
          </div>
        </div>
      )}

      {preview && (
        <div style={s.mask} onClick={() => setPreview(null)}>
          <img src={preview.current} style={{ maxWidth: '90%', maxHeight: '90%' }} alt="" />
        </div>
      )}
    </>
  )
}

const s: any = {
  toast: { position: 'fixed', top: '20%', left: '50%', transform: 'translateX(-50%)', background: 'rgba(0,0,0,.8)', color: '#fff', padding: '10px 18px', borderRadius: 8, zIndex: 9999, fontSize: 14 },
  mask: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9998 },
  modalBox: { background: '#fff', color: '#222', padding: 20, borderRadius: 12, width: 320, maxWidth: '86%' },
  modalTitle: { fontWeight: 700, fontSize: 16, marginBottom: 10 },
  modalContent: { fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  modalBtns: { display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' },
  btnPrimary: { background: '#07c160', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer' },
  btnGhost: { background: '#eee', color: '#333', border: 'none', padding: '8px 16px', borderRadius: 6, cursor: 'pointer' },
  sheetBox: { background: '#fff', borderRadius: 12, overflow: 'hidden', width: 320, maxWidth: '86%' },
  sheetItem: { padding: '14px', textAlign: 'center', borderBottom: '1px solid #f0f0f0', cursor: 'pointer', color: '#222' }
}
