import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { MinimapInfo } from '../types'
import { clamp } from '../utils'

export function FloatingHeader(props: {
  topbarTitle: string
  activeSegId: string
  activeIndex: number
  segmentsLength: number
  minimap: MinimapInfo | null
  rightSlot?: ReactNode
}) {
  const { topbarTitle, activeSegId, activeIndex, segmentsLength, minimap, rightSlot } = props

  const activePct = minimap ? minimap.activePct : 0
  const cursorPct = minimap ? minimap.cursorPct : null

  return (
    <div
      style={{
        position: 'fixed',
        top: 10,
        left: 10,
        right: 10,
        zIndex: 5000,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        pointerEvents: 'auto',
      }}
    >
      {/* Left: brand */}
      <div
        className="card"
        style={{
          padding: '8px 12px',
          borderRadius: 999,
          opacity: 0.92,
          flex: '0 0 auto',
        }}
        title={topbarTitle}
      >
        <Link to="/books" style={{ textDecoration: 'none' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <strong style={{ letterSpacing: 0.2 }}>audiobook-tts</strong>
            {activeSegId && segmentsLength ? (
              <span className="small muted" style={{ whiteSpace: 'nowrap' }}>
                {activeIndex + 1}/{segmentsLength}
              </span>
            ) : null}
          </div>
        </Link>
      </div>

      {/* Middle: progress bar (spans from brand to Import button area) */}
      <div style={{ flex: 1, minWidth: 160, display: 'flex', alignItems: 'center' }}>
        <div
          style={{
            position: 'relative',
            height: 10,
            width: '100%',
            borderRadius: 999,
            background: 'rgba(255,255,255,0.10)',
            overflow: 'hidden',
          }}
          title="Progress: blue = selected segment, amber = LLM cursor"
        >
          {/* filled area to active segment */}
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: `${clamp(activePct, 0, 100)}%`,
              background: 'rgba(60,120,255,0.28)',
            }}
          />

          {/* active marker */}
          <div
            style={{
              position: 'absolute',
              left: `${clamp(activePct, 0, 100)}%`,
              top: -3,
              width: 4,
              height: 16,
              transform: 'translateX(-50%)',
              borderRadius: 4,
              background: 'rgba(60,120,255,0.95)',
            }}
          />

          {/* llm cursor marker */}
          {cursorPct != null ? (
            <div
              style={{
                position: 'absolute',
                left: `${clamp(cursorPct, 0, 100)}%`,
                top: -3,
                width: 3,
                height: 16,
                transform: 'translateX(-50%)',
                borderRadius: 4,
                background: 'rgba(255,184,0,0.95)',
              }}
            />
          ) : null}
        </div>
      </div>

      {/* Right: controls */}
      <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8 }}>{rightSlot}</div>
    </div>
  )
}
