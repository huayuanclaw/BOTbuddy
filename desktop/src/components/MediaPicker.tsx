import React, { useState } from 'react'
import { Icon } from '@/components/Icon'
import { call } from '@/lib/api'
import { isDirectVideo, fileNameOf, pageLinkOf, itemActionOf, urlSendable } from '@/lib/mediaPicker'

/**
 * 会话内「网络素材」面板：网上搜索（图片/视频/音频）+ 公网直链。
 *
 * 为什么要有它：独立的「富媒体」页（/media）已从导航下线（NAV_META.media.hidden），
 * 但网上搜索与直链发送是真实能力，不能跟着一起消失 —— 直接做进会话里，
 * 点完即发到当前会话，不再需要先选场景再选目标。
 *
 * 各场景的官方能力边界（不是实现偷懒，是接口硬限制）：
 *   · 单聊 / 群聊：图片 / 视频 / 语音 / 文件（本地上传另在输入条，走 file_data）
 *   · 子频道：官方消息体只认 image（图片 URL），视频/文件没有字段
 *   · 频道私信：官方只开放 content / markdown / embed / ark / image 里我们已实现文本，
 *     附件一律不发（如实提示，绝不假装成功）
 */
export type MediaKind = 'friend' | 'group' | 'dm' | 'channel'

export interface PickedMedia {
  url?: string
  fileData?: string
  /** 取回字节的 MIME（data:base64 前缀要用；缺省由 fileType 兜底） */
  mime?: string
  fileType: number      // 1 图片 / 2 视频 / 3 语音 / 4 文件
  name: string
  /** true = 走 Markdown 卡片发送（封面 + 标题 + 链接按钮），而不是富媒体消息 */
  card?: boolean
  /** 卡片用：image / video / audio / file */
  kind?: string
  /** 卡片用：搜索关键词（做卡片头行「网络素材 · 视频「xxx」」） */
  keyword?: string
  title?: string
  /** 卡片按钮指向的网页（观看页 / 原图页 / 播放页） */
  pageUrl?: string
  thumb?: string
  source?: string
  artist?: string
}

const KIND_LABEL: Record<MediaKind, string> = {
  friend: '单聊', group: '群聊', dm: '频道私信', channel: '子频道'
}

const SEARCH_TYPES = [
  { v: 'image', l: '图片' },
  { v: 'video', l: '视频' },
  { v: 'audio', l: '音频' }
]
const URL_TYPES = [
  { v: 'image', l: '图片', ft: 1 },
  { v: 'video', l: '视频', ft: 2 },
  { v: 'audio', l: '语音', ft: 3 },
  { v: 'file', l: '文件', ft: 4 }
]

export default function MediaPicker({ kind, onPick, onClose, inline }: {
  kind: MediaKind
  onPick: (m: PickedMedia) => void
  onClose: () => void
  /** 表单页（频道）里用文档流排布，不浮在输入条上方 */
  inline?: boolean
}) {
  const [tab, setTab] = useState<'search' | 'url'>('search')
  const [stype, setStype] = useState('image')
  const [kw, setKw] = useState('')
  const [list, setList] = useState<any[]>([])
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [order, setOrder] = useState('')
  const [url, setUrl] = useState('')
  const [utype, setUtype] = useState('image')
  // 直链页自己的提示（点搜索结果跳转过来时告诉用户「链接已经带过来了」）
  const [urlNote, setUrlNote] = useState('')
  // 已确认取不到的图：点一次就知道了，后面不必再让用户重复踩（键是原始 URL）
  const [dead, setDead] = useState<Record<string, boolean>>({})
  const [checking, setChecking] = useState('')

  // 子频道只有图片字段；私信完全没有附件通道
  const imageOnly = kind === 'channel'
  const blocked = kind === 'dm'

  async function doSearch() {
    const q = kw.trim()
    if (!q) { setErr('请输入关键词'); return }
    setBusy(true); setErr(''); setNote('')
    try {
      const r = await call('media/search', { type: imageOnly ? 'image' : stype, keyword: q, page: 1 })
      if (!r || !r.ok) { setList([]); setErr(String((r && r.message) || '搜索失败')); return }
      const d = (r && r.data) || {}
      const rows = Array.isArray(d.list) ? d.list : []
      setList(rows)
      setNote(String(d.note || '') + (d.mock ? '（外部源不可达，当前是演示数据，别当真图发出）' : ''))
      if (!rows.length) setErr('没有找到结果')
    } catch (e: any) {
      setErr('搜索异常：' + String((e && e.message) || e))
    } finally { setBusy(false) }
  }

  /**
   * 发图：先把图「取回本地」再发，而不是把 URL 丢给 QQ 服务器去下载。
   *
   * 为什么这么改：官方 url 模式是「QQ 服务器按 URL 现取现发」，图床对它挑剔一点
   * （404 / Content-Type 不是图片 / 防盗链）就只回一条 `40093007 富媒体文件下载失败`，
   * 界面完全看不出哪张坏了 —— 这正是「网上搜索图片发送失败」的根因。
   * 本地下载完全可控，转 base64 走 file_data，就绕开了这一整类失败。
   * 子频道没有 file_data 通道（只认 image URL），所以那边只做可用性校验。
   */
  /**
   * 把一条搜索结果做成「卡片」发出去 —— 图片 / 视频 / 音频共用这条路。
   *
   * 这是本次修复的核心：官方富媒体是「按 URL 现取现发」，视频源（B 站）直链强制
   * 校验 Referer、音频源常整体不可用、图床随时失效，真富媒体必然失败。
   * 定时推送能把图片/音频/视频推到群里，靠的是 Markdown 卡片（封面 + 标题 + 链接按钮），
   * 不是富媒体消息。所以这里发同样的卡片：链接发出去，用户在 QQ 里点开就能看/听。
   */
  function pickAsCard(it: any, kind: string) {
    const page = pageLinkOf(it)
    if (!page) { setErr('这条结果没有可发送的网页链接'); return }
    setErr('')
    onPick({
      card: true, kind, fileType: 0,
      keyword: kw.trim(),
      title: String((it && it.title) || kw.trim() || '网络素材').slice(0, 60),
      pageUrl: page,
      thumb: String((it && (it.thumb || it.cover)) || ''),
      source: String((it && it.source) || ''),
      artist: String((it && (it.artist || it.singer || it.up)) || ''),
      name: String((it && it.title) || '网络素材').slice(0, 40),
    })
  }

  async function pickImage(it: any) {
    const u = String((it && it.url) || '')
    if (!/^https?:\/\//.test(u)) { setErr('该结果没有可发送的图片直链'); return }
    if (dead[u]) { setErr('这张图已确认取不到，换一张吧'); return }
    setChecking(u); setErr('')
    try {
      if (imageOnly) {
        const r = await call('media/check_url', { url: u })
        if (!r || !r.ok) {
          setDead(prev => Object.assign({}, prev, { [u]: true }))
          setErr(String((r && r.message) || '这张图现在取不到，换一张'))
          return
        }
        const d0 = (r.data || {}) as any
        onPick({
          url: String(d0.url || u), fileType: 1, name: String((it && it.title) || '图片').slice(0, 40),
          kind: 'image', pageUrl: String(d0.url || u), thumb: u, keyword: kw.trim(),
          title: String((it && it.title) || '图片').slice(0, 60), source: String((it && it.source) || '')
        })
        return
      }
      const r = await call('media/fetch_image', { url: u })
      if (!r || !r.ok) {
        setDead(prev => Object.assign({}, prev, { [u]: true }))
        setErr(String((r && r.message) || '这张图现在取不到，换一张'))
        return
      }
      const d = (r.data || {}) as any
      const fileData = String(d.fileData || '')
      if (!fileData) { setErr('取回图片失败（返回为空），换一张'); return }
      onPick({
        fileData, url: '', fileType: 1, mime: String(d.mime || ''),
        // 带上原图地址：万一富媒体发送被拒，上层可以改发卡片（卡片里仍然有这张图）
        kind: 'image', pageUrl: String(d.url || u), thumb: String(d.url || u), keyword: kw.trim(),
        title: String((it && it.title) || '图片').slice(0, 60), source: String((it && it.source) || ''),
        name: (String((it && it.title) || '图片').slice(0, 30) || '图片') + '.' + String(d.type || 'jpg')
      })
    } catch (e: any) {
      setErr('取回图片失败：' + String((e && e.message) || e))
    } finally { setChecking('') }
  }

  function pickVideo(it: any) {
    const u = String((it && it.url) || '')
    // 真直链（mp4/mov）发富媒体，体验最好；观看页发卡片，保证「点了就能发出去」。
    if (!isDirectVideo(u)) return pickAsCard(it, 'video')
    setErr('')
    onPick({
      url: u, fileType: 2, name: String((it && it.title) || '视频').slice(0, 40),
      kind: 'video', pageUrl: u, thumb: String((it && (it.cover || it.thumb)) || ''),
      keyword: kw.trim(), title: String((it && it.title) || '视频').slice(0, 60),
      source: String((it && it.source) || '')
    })
  }

  /**
   * 点结果标题：打开原网页，并把网址自动带进「直链」框。
   *
   * 为什么不直接「解析直链再发送」：B 站视频直链在 *.bilivideo.com 上强制校验
   * Referer: https://www.bilibili.com/（同一 URL 实测 带 Referer=206 / 不带=403 / 无头=403），
   * 而 QQ 服务器按 URL 取流时不带这个头 ⇒ 解析出来也发不出去，做了就是「点了能过、一发就失败」。
   * 所以这里把链接交到用户手上：要发就换成能公网直取的直链，或打开网页另存后从输入条上传。
   */
  function openItem(it: any) {
    const page = pageLinkOf(it)
    if (!page) { setErr('这条结果没有可打开的网页链接'); return }
    setErr('')
    try { window.open(page, '_blank', 'noopener,noreferrer') } catch (_) { /* 被拦截就只回填，不影响发送 */ }
    setUrl(page)
    setTab('url')
    setUtype(imageOnly ? 'image' : (stype === 'audio' ? 'audio' : 'video'))
    setUrlNote('已打开原网页，网址已填进下面的输入框 —— 换成能公网直取的链接即可直接发送；B 站视频可下载后从输入条上传（≤30MB）')
  }

  /**
   * 音频：先尝试点歌（解析出可播放的流 → 发真语音，QQ 里能直接播）。
   * 解析不出来（实测音源经常整体不可用）**不报错**，直接改发卡片 ——
   * 卡片里带播放页链接，点开就能听，比「一条红色报错」有用得多。
   */
  async function pickAudio(it: any) {
    const key = String((it && (it.songId || it.url)) || '')
    if (!key) { pickAsCard(it, 'audio'); return }
    setOrder(key); setErr('')
    try {
      const g = await call('music/get_url', { songId: (it && it.songId) || '', source: (it && it.source) || '', name: (it && it.title) || '' })
      const d = (g && g.data) || {}
      if (!g || !g.ok || !d.fileData) {
        // 音源不可用是外部依赖问题，不是用户操作错 —— 静默降级成卡片，别让用户卡在这里。
        pickAsCard(it, 'audio')
        return
      }
      onPick({
        fileData: d.fileData, fileType: 3, mime: String(d.type || ''),
        name: String(d.songName || (it && it.title) || '点歌'),
        kind: 'audio', pageUrl: pageLinkOf(it), thumb: String((it && (it.cover || it.thumb)) || ''),
        keyword: kw.trim(), title: String((it && it.title) || '点歌').slice(0, 60),
        source: String((it && it.source) || ''), artist: String((it && (it.artist || it.singer)) || '')
      })
    } catch (e: any) {
      pickAsCard(it, 'audio')
    } finally { setOrder('') }
  }

  function sendUrl() {
    const u = url.trim()
    if (!/^https?:\/\//.test(u)) { setErr('直链必须以 http(s):// 开头'); return }
    const t = URL_TYPES.find(x => x.v === (imageOnly ? 'image' : utype)) || URL_TYPES[0]
    // 视频类型必须真的是 mp4/mov 直链：观看页（B 站等）官方按 URL 取流一律失败。
    // 点搜索结果回填的往往就是观看页 —— 与其发出去再报错，不如在这里拦下说清楚。
    if (!urlSendable(u, t.ft)) {
      setErr('这条不是视频直链（不是 .mp4/.mov）⇒ 官方按 URL 取流会失败。想看内容请打开网页；要发视频请换一条可直取的链接，或把类型切成「文件」。')
      return
    }
    setErr('')
    setUrlNote('')
    onPick({ url: u, fileType: t.ft, name: fileNameOf(u) })
  }

  return (
    <div className={'qq-mpop' + (inline ? ' qq-mpop-inline' : '')} role="dialog" aria-label="网络素材">
      <div className="qq-mpop-head">
        <b>网络素材</b>
        <span>发到{KIND_LABEL[kind]}</span>
        <button className="qq-mpop-x" title="关闭" onClick={onClose}><Icon name="close" size={13} /></button>
      </div>

      {blocked ? (
        <div className="qq-mpop-note">
          频道私信官方只开放文本 / Markdown / 卡片，没有附件通道 ⇒ 这里不发富媒体。
          需要发图片或文件，请在「群聊」或「单聊」里发。
        </div>
      ) : (
        <>
          <div className="qq-mpop-tabs">
            <button className={tab === 'search' ? 'on' : ''} onClick={() => { setTab('search'); setErr('') }}>网上搜索</button>
            <button className={tab === 'url' ? 'on' : ''} onClick={() => { setTab('url'); setErr('') }}>直链</button>
            <span className="qq-mpop-limit">
              {imageOnly ? '子频道只支持图片 URL' : '图片 20MB / 视频 30MB / 语音 20MB / 文件 200MB（平台硬限 200MB）'}
            </span>
          </div>

          {tab === 'search' ? (
            <>
              {!imageOnly && (
                <div className="qq-mpop-chips">
                  {SEARCH_TYPES.map(t => (
                    <button key={t.v} className={stype === t.v ? 'on' : ''}
                      onClick={() => { setStype(t.v); setList([]); setNote(''); setErr('') }}>{t.l}</button>
                  ))}
                </div>
              )}
              <div className="qq-mpop-row">
                <input value={kw} placeholder="输入关键词，回车搜索"
                  onChange={(e: any) => setKw(e.target.value)}
                  onKeyDown={(e: any) => { if (e.key === 'Enter') { e.preventDefault(); doSearch() } }} />
                <button className="qq-mpop-go" disabled={busy} onClick={doSearch}>{busy ? '搜索中' : '搜索'}</button>
              </div>

              {!!note && <div className="qq-mpop-note">{note}</div>}
              {!!err && <div className="qq-mpop-err">{err}</div>}

              <div className="qq-mpop-list">
                {list.map((it: any, i: number) => {
                  const t = imageOnly ? 'image' : stype
                  if (t === 'image') {
                    const u = String((it && it.url) || '')
                    const isDead = !!dead[u]
                    const isBusy = checking === u
                    return (
                      <button className={'qq-mpop-thumb' + (isDead ? ' dead' : '')} key={u || i}
                        title={isDead ? '这张图源已失效（取不到），换一张' : ((it && it.title) || '') + '（点击直接发送）'}
                        disabled={isDead || !!checking}
                        onClick={() => pickImage(it)}>
                        <img src={String((it && (it.thumb || it.url)) || '')} alt="" />
                        <span>{isDead ? '失效' : (isBusy ? '校验中' : '发送')}</span>
                      </button>
                    )
                  }
                  const itemKey = String((it && (it.songId || it.url)) || '')
                  const act = itemActionOf(it, t)
                  return (
                    <div className="qq-mpop-item" key={(it && (it.url || it.title)) || i}>
                      <button className="qq-mpop-item-t" title="打开原网页，并把网址带进直链框"
                        onClick={() => openItem(it)}>{(it && it.title) || '未命名'}</button>
                      <span className="qq-mpop-item-s">
                        {(it && (it.artist || it.source || '')) || ''}
                        {it && it.duration ? ' · ' + Math.round(Number(it.duration) / 1000) + 's' : ''}
                      </span>
                      <button className={'qq-mpop-go' + (act.act === 'open' ? ' ghost' : '')}
                        disabled={order === itemKey}
                        title={act.act === 'open' ? '这条没有网页链接，只能打开' : (act.act === 'card' ? '发图文卡片（封面 + 链接，QQ 里点开就能看）' : '直接发到当前会话')}
                        onClick={() => {
                          if (act.act === 'song') return pickAudio(it)
                          if (act.act === 'send') return pickVideo(it)
                          if (act.act === 'card') return pickAsCard(it, t)
                          return openItem(it)
                        }}>
                        {act.act === 'song' && order === itemKey ? '解析中' : act.label}
                      </button>
                    </div>
                  )
                })}
                {!list.length && !busy && !err && (
                  <div className="qq-mpop-empty">
                    <b>怎么发：</b>搜到内容后，点「发送」直接发到当前会话；点「发卡片」发图文卡片。
                    <em>卡片 = 封面 + 链接，在 QQ 里点开就能看 / 听 —— 视频与音频走这条最稳。</em>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {!imageOnly && (
                <div className="qq-mpop-chips">
                  {URL_TYPES.map(t => (
                    <button key={t.v} className={utype === t.v ? 'on' : ''}
                      onClick={() => { setUtype(t.v); setErr('') }}>{t.l}</button>
                  ))}
                </div>
              )}
              {!!urlNote && <div className="qq-mpop-note">{urlNote}</div>}
              <div className="qq-mpop-row">
                <input value={url} placeholder="https://…（图片/视频/音频/文件直链）"
                  onChange={(e: any) => { setUrl(e.target.value); setUrlNote('') }}
                  onKeyDown={(e: any) => { if (e.key === 'Enter') { e.preventDefault(); sendUrl() } }} />
                <button className="qq-mpop-go" onClick={sendUrl}>发送</button>
              </div>
              {!!err && <div className="qq-mpop-err">{err}</div>}
              <div className="qq-mpop-empty">
                <b>发送规则：</b>官方按 URL 现取现发 —— 直链必须公网可访问，且不超过对应类型上限。
                <em>搜索结果点标题会自动把网址带到这里。</em>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
