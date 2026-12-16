import React, { useState } from 'react'
import { GrowthPhase, GROWTH_PHASES, healthTone } from './gardenUI'
import { findFlower, flowerImage, flowerImageFallback } from './flowerCatalog'

/**
 * 花卉成长画面：优先展示 flower/ 目录的 5 阶段水彩真图（stage_0..4），
 * 图片加载失败时回退到内联 SVG（离线兜底，芒果树/玉兰 stage_4 是 png 再兜一层）。
 * 阶段映射：种子→stage_0、发芽→stage_1、生长→stage_2、含苞→stage_3、绽放→stage_4，
 * 每帧由后端 stage+progress 推导（不随机动画），与小程序 garden.js 的 5 阶段一致。
 */
export function GrowthArt({ phase, icon, dead, health, seed }: {
  phase: GrowthPhase | '空闲' | '枯萎'; icon: string; dead: boolean; health: number; seed?: string
}) {
  const [src, setSrc] = useState(() => {
    const idx = GROWTH_PHASES.indexOf(phase as any)
    return idx >= 0 ? flowerImage(seed, idx) : ''
  })

  // 空闲 / 枯萎：空闲用 SVG 土堆；枯萎用真图灰度 + SVG 兜底角标
  if (phase === '空闲') return <SvgArt phase={phase} icon={icon} dead={dead} health={health} />

  const idx = GROWTH_PHASES.indexOf(phase as any)
  if (idx >= 0 && src) {
    return (
      <img className="gth-photo" src={src} alt={phase + (seed ? ' · ' + seed : '')}
        onError={() => {
          const fb = flowerImageFallback(src)
          if (fb !== src) setSrc(fb)
          else setSrc('') // 真图缺失→走 SVG 兜底
        }} />
    )
  }
  if (dead || phase === '枯萎') {
    // 真图不可用时保留 SVG 枯萎画面（🥀），灰度在 CSS 里由 .dead 处理
    return <SvgArt phase="枯萎" icon={icon} dead={dead} health={health} />
  }
  return <SvgArt phase={phase} icon={icon} dead={dead} health={health} />
}

/** 内联 SVG 兜底：真图缺失 / 加载失败时仍能看到 5 阶段成长，纯矢量离线可用 */
function SvgArt({ phase, icon, dead, health }: { phase: GrowthPhase | '空闲' | '枯萎'; icon: string; dead: boolean; health: number }) {
  const tone = healthTone(health, dead)
  if (phase === '空闲') {
    return (
      <svg viewBox="0 0 120 120" className="gth-art" aria-label="空闲土地">
        <defs><linearGradient id="soilE" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d9b98f" /><stop offset="1" stopColor="#b98f63" /></linearGradient></defs>
        <ellipse cx="60" cy="96" rx="46" ry="16" fill="url(#soilE)" />
        <path d="M22 92 Q60 80 98 92" stroke="#9c7248" strokeWidth="2" fill="none" opacity=".5" />
        <text x="60" y="56" textAnchor="middle" fontSize="30" opacity=".45">🌱</text>
      </svg>
    )
  }
  if (phase === '枯萎' || dead) {
    return (
      <svg viewBox="0 0 120 120" className="gth-art" aria-label="枯萎花卉">
        <ellipse cx="60" cy="98" rx="44" ry="14" fill="#b8a38a" />
        <path d="M60 92 Q58 70 50 58" stroke="#8a7b66" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M60 82 Q68 74 74 76" stroke="#8a7b66" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <path d="M50 58 Q44 52 46 46" stroke="#9a8b74" strokeWidth="2" fill="none" />
        <text x="60" y="40" textAnchor="middle" fontSize="20" opacity=".7">🥀</text>
      </svg>
    )
  }

  const stem = '#4a9a52'
  const stemDark = '#357a3c'
  const leaf = '#62b563'

  // 种子 / 发芽：小土堆 + 不同程度的新芽
  if (phase === '种子' || phase === '发芽') {
    const sprout = phase === '发芽'
    return (
      <svg viewBox="0 0 120 120" className="gth-art" aria-label={phase}>
        <ellipse cx="60" cy="98" rx="44" ry="15" fill="#c8a274" />
        <ellipse cx="60" cy="94" rx="30" ry="10" fill="#a98155" opacity=".7" />
        <ellipse cx="60" cy="88" rx="7" ry="5" fill="#8f6b43" />
        {sprout ? (
          <>
            <path d="M60 88 Q60 74 60 66" stroke={stem} strokeWidth="3" fill="none" strokeLinecap="round" />
            <ellipse cx="52" cy="74" rx="9" ry="5" fill={leaf} transform="rotate(-28 52 74)" />
            <ellipse cx="68" cy="70" rx="9" ry="5" fill={leaf} transform="rotate(26 68 70)" />
          </>
        ) : (
          <circle cx="60" cy="85" r="3.4" fill="#7a5a38" />
        )}
      </svg>
    )
  }

  // 生长 / 含苞：茎变高、叶片增多，含苞顶部加花苞
  if (phase === '生长' || phase === '含苞') {
    const bud = phase === '含苞'
    return (
      <svg viewBox="0 0 120 120" className="gth-art" aria-label={phase}>
        <ellipse cx="60" cy="100" rx="44" ry="14" fill="#c8a274" />
        <path d="M60 98 Q56 60 60 34" stroke={stemDark} strokeWidth="4.5" fill="none" strokeLinecap="round" />
        <path d="M59 84 Q40 76 34 62 Q50 60 59 72" fill={leaf} />
        <path d="M60 72 Q80 66 86 52 Q68 52 60 64" fill={leaf} />
        <path d="M59 56 Q44 48 42 38 Q56 40 60 50" fill={leaf} opacity=".9" />
        {bud ? (
          <>
            <ellipse cx="60" cy="30" rx="9" ry="13" fill="#e8798f" />
            <ellipse cx="60" cy="27" rx="5" ry="8" fill="#f6a2b3" />
            <path d="M51 34 Q60 40 69 34" stroke="#3f8a45" strokeWidth="3" fill="none" />
          </>
        ) : (
          <path d="M60 34 Q56 26 60 18" stroke={stem} strokeWidth="2.5" fill="none" strokeLinecap="round" />
        )}
      </svg>
    )
  }

  // 绽放：花瓣 + icon 花心，健康色调影响花瓣饱和度
  const petal = tone === 'bad' ? '#c98b93' : tone === 'mid' ? '#f0a9b6' : '#f4728f'
  const petal2 = tone === 'bad' ? '#b57a82' : '#fbbfcb'
  return (
    <svg viewBox="0 0 120 120" className="gth-art" aria-label="绽放">
      <ellipse cx="60" cy="102" rx="44" ry="13" fill="#c8a274" />
      <path d="M60 100 Q55 64 60 42" stroke={stemDark} strokeWidth="4.5" fill="none" strokeLinecap="round" />
      <path d="M59 82 Q40 74 34 60 Q50 58 59 70" fill={leaf} />
      <path d="M60 70 Q80 64 86 50 Q68 50 60 62" fill={leaf} />
      {[0, 72, 144, 216, 288].map(a => (
        <ellipse key={a} cx="60" cy="24" rx="10" ry="17" fill={a % 144 === 0 ? petal : petal2}
          transform={'rotate(' + a + ' 60 42)'} opacity=".96" />
      ))}
      <circle cx="60" cy="42" r="10" fill="#ffd86b" />
      <text x="60" y="47" textAnchor="middle" fontSize="13">{icon || '🌸'}</text>
    </svg>
  )
}

/** 成长进度轨道：5 帧高亮到当前 phase，开阔可见"成长过程" */
export function GrowthTrack({ phase }: { phase: GrowthPhase | '空闲' | '枯萎' }) {
  const cur = GROWTH_PHASES.indexOf(phase as any)
  return (
    <div className="gth-track" aria-label="成长阶段">
      {GROWTH_PHASES.map((p, i) => (
        <span key={p} className={'gth-step' + (i <= cur ? ' done' : '') + (i === cur ? ' now' : '')}>{p}</span>
      ))}
    </div>
  )
}
