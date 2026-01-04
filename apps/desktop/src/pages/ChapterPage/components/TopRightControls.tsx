import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

export function TopRightControls(props: {
  bookId: string
  err: string | null

  importBusy: boolean
  analyzeBusy: boolean
  pipelineBusy: boolean

  canAnalyze: boolean
  raw: string

  autoFollow: boolean
  canJumpToCursor: boolean

  onOpenImport: () => void
  onRunPipeline: () => void
  onAnalyze: () => void
  onToggleAutoFollow: () => void
  onJumpToCursor: () => void
}) {
  const {
    bookId,
    err,
    importBusy,
    analyzeBusy,
    pipelineBusy,
    canAnalyze,
    raw,
    autoFollow,
    canJumpToCursor,
    onOpenImport,
    onRunPipeline,
    onAnalyze,
    onToggleAutoFollow,
    onJumpToCursor,
  } = props

  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as any
      if (menuRef.current && t && !menuRef.current.contains(t)) setMenuOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button className="secondary sm" onClick={onOpenImport} disabled={importBusy || analyzeBusy} title="Import chapter content">
        Import ch
      </button>

      <button className="secondary sm" onClick={onRunPipeline} disabled={pipelineBusy || !raw.trim()} title="Run pipeline">
        {pipelineBusy ? 'Pipeline…' : 'Pipeline'}
      </button>

      <button className="secondary sm" onClick={onAnalyze} disabled={analyzeBusy || !canAnalyze} title="Run LLM analysis">
        {analyzeBusy ? 'Analyzing…' : 'Analyze'}
      </button>

      <button className="secondary sm" onClick={onToggleAutoFollow} title="Auto-follow LLM progress while analyzing">
        Follow: {autoFollow ? 'ON' : 'OFF'}
      </button>

      {!autoFollow ? (
        <button className="secondary sm" onClick={onJumpToCursor} disabled={!canJumpToCursor} title="Snap selection to last finished LLM segment">
          Jump
        </button>
      ) : null}

      <div ref={menuRef} style={{ position: 'relative' }}>
        <button className="secondary sm" onClick={() => setMenuOpen((v) => !v)} title="Menu">
          ☰
        </button>

        {menuOpen ? (
          <div
            className="card"
            style={{
              position: 'absolute',
              right: 0,
              top: 'calc(100% + 8px)',
              zIndex: 6000,
              padding: 10,
              minWidth: 220,
            }}
          >
            <div className="small muted" style={{ marginBottom: 8 }}>
              Menu
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Link to="/books" onClick={() => setMenuOpen(false)}>
                <button className="secondary sm" style={{ width: '100%', textAlign: 'left' }}>
                  Library
                </button>
              </Link>

              <Link to="/books?import=1" onClick={() => setMenuOpen(false)}>
                <button className="secondary sm" style={{ width: '100%', textAlign: 'left' }}>
                  Import book
                </button>
              </Link>

              <Link to={`/books/${bookId}`} onClick={() => setMenuOpen(false)}>
                <button className="secondary sm" style={{ width: '100%', textAlign: 'left' }}>
                  This book
                </button>
              </Link>
            </div>

            {err ? (
              <>
                <hr style={{ margin: '10px 0', opacity: 0.25 }} />
                <div className="small" style={{ color: '#ffb2b2' }}>
                  {err}
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
