import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { Link } from 'react-router-dom'
import type { Chapter } from '../../../api'

export function TopRightControls(props: {
  bookId: string
  err: string | null

  importBusy: boolean
  analyzeBusy: boolean

  resetBusy: boolean

  reviewNeeded?: boolean

  onOpenImport: () => void
  onOpenCharacterBible: () => void
  onResetChapter: () => void
  onPrevChapter: () => void
  onNextChapter: () => void
  hasPrevChapter: boolean
  hasNextChapter: boolean
  prevChapterTitle?: string | null
  nextChapterTitle?: string | null
  chapters: Chapter[]
  currentChapterId: string
  onSelectChapter: (chapterId: string) => void
}) {
  const {
    bookId,
    err,
    importBusy,
    analyzeBusy,
    resetBusy,
    reviewNeeded,
    onOpenImport,
    onOpenCharacterBible,
    onResetChapter,
    onPrevChapter,
    onNextChapter,
    hasPrevChapter,
    hasNextChapter,
    prevChapterTitle,
    nextChapterTitle,
    chapters,
    currentChapterId,
    onSelectChapter,
  } = props

  const [menuOpen, setMenuOpen] = useState(false)
  const [chaptersOpen, setChaptersOpen] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const chaptersRef = useRef<HTMLDivElement | null>(null)
  const actionsRef = useRef<HTMLDivElement | null>(null)

  const volumes = useMemo(() => {
    const out: Array<{ key: string; label: string; volume: number | null; chapters: Chapter[] }> = []
    const seen = new Map<string, { key: string; label: string; volume: number | null; chapters: Chapter[] }>()

    for (const ch of chapters) {
      const vol = ch.volume_number  -  null
      const key = vol == null ? 'unknown' : String(vol)
      let group = seen.get(key)
      if (!group) {
        const label = vol == null ? 'Other' : `Volume ${vol}`
        group = { key, label, volume: vol, chapters: [] }
        seen.set(key, group)
        out.push(group)
      }
      group.chapters.push(ch)
    }
    return out
  }, [chapters])

  const currentChapter = useMemo(() => chapters.find((c) => c.id === currentChapterId) || null, [chapters, currentChapterId])
  const currentVolume = currentChapter?.volume_number  -  null

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as any
      if (menuRef.current && t && !menuRef.current.contains(t)) setMenuOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  useEffect(() => {
    if (!chaptersOpen) return
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as any
      if (chaptersRef.current && t && !chaptersRef.current.contains(t)) setChaptersOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [chaptersOpen])

  useEffect(() => {
    if (!actionsOpen) return
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as any
      if (actionsRef.current && t && !actionsRef.current.contains(t)) setActionsOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [actionsOpen])

  function openChapterInNewTabIfRequested(e: ReactMouseEvent, chapterId: string) {
    const wantsNewTab = e.button === 1 || e.metaKey || e.ctrlKey
    if (!wantsNewTab) return false
    e.preventDefault()
    e.stopPropagation()
    const href = `/books/${bookId}/chapters/${chapterId}`
    const url = new URL(href, window.location.origin).toString()
    const win = window.open(url, '_blank', 'noopener')
    if (win) win.opener = null
    return true
  }

  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button className="secondary sm" onClick={onOpenImport} disabled={importBusy || analyzeBusy} title="Import chapter content">
        Import ch
      </button>

      <button
        className="secondary sm"
        onClick={onPrevChapter}
        disabled={!hasPrevChapter}
        title={prevChapterTitle ? `Previous chapter: ${prevChapterTitle}` : 'Previous chapter'}
      >
        Prev ch
      </button>

      <div ref={chaptersRef} style={{ position: 'relative' }}>
        <button className="secondary sm" onClick={() => setChaptersOpen((v) => !v)} disabled={!chapters.length} title="Jump to chapter">
          Chapters
        </button>

        {chaptersOpen ? (
          <div
            className="card"
            style={{
              position: 'absolute',
              right: 0,
              top: 'calc(100% + 8px)',
              zIndex: 6000,
              padding: 10,
              minWidth: 260,
            }}
          >
            <div className="small muted" style={{ marginBottom: 8 }}>
              Chapters
            </div>

            <div className="scroll-hide" style={{ maxHeight: '80vh', overflowY: 'auto', display: 'grid', gap: 8 }}>
              {volumes.map((vol) => (
                <details key={`${vol.key}-${currentChapterId}`} defaultOpen={vol.volume === currentVolume}>
                  <summary className="small muted" style={{ cursor: 'pointer' }}>
                    {vol.label} <span className="badge">{vol.chapters.length}</span>
                  </summary>
                  <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
                    {vol.chapters.map((ch) => {
                      const isActive = ch.id === currentChapterId
                      return (
                        <button
                          key={ch.id}
                          className="secondary sm"
                          onClick={(e) => {
                            if (openChapterInNewTabIfRequested(e, ch.id)) return
                            onSelectChapter(ch.id)
                            setChaptersOpen(false)
                          }}
                          onAuxClick={(e) => {
                            openChapterInNewTabIfRequested(e, ch.id)
                          }}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            borderColor: isActive ? '#4b8dff' : undefined,
                            background: isActive ? 'rgba(75,141,255,0.12)' : undefined,
                          }}
                        >
                          {ch.title}
                        </button>
                      )
                    })}
                  </div>
                </details>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <button
        className="secondary sm"
        onClick={onNextChapter}
        disabled={!hasNextChapter}
        title={nextChapterTitle ? `Next chapter: ${nextChapterTitle}` : 'Next chapter'}
      >
        Next ch
      </button>

      <div ref={actionsRef} style={{ position: 'relative' }}>
        <button className="secondary sm" onClick={() => setActionsOpen((v) => !v)} title="Chapter actions">
          Actions
        </button>

        {actionsOpen ? (
          <div
            className="card"
            style={{
              position: 'absolute',
              right: 0,
              top: 'calc(100% + 8px)',
              zIndex: 6000,
              padding: 10,
              minWidth: 240,
            }}
          >
            <div className="small muted" style={{ marginBottom: 8 }}>
              Chapter actions
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                className="secondary sm"
                onClick={onOpenCharacterBible}
                title="Open character bible"
                style={reviewNeeded ? { borderColor: 'rgba(255,176,0,0.6)', color: '#ffd38a' } : undefined}
              >
                Character bible
              </button>

              <hr style={{ margin: '6px 0', opacity: 0.25 }} />

              <button
                className="secondary sm"
                onClick={onResetChapter}
                disabled={resetBusy}
                title="Delete all chapter data except chapter.json"
                style={{ borderColor: 'rgba(255,120,120,0.4)', color: '#ffb2b2' }}
              >
                {resetBusy ? 'Resetting...' : 'Reset chapter data'}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div ref={menuRef} style={{ position: 'relative' }}>
        <button className="secondary sm" onClick={() => setMenuOpen((v) => !v)} title="Menu">
          Menu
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

              <Link to="/monitor" onClick={() => setMenuOpen(false)}>
                <button className="secondary sm" style={{ width: '100%', textAlign: 'left' }}>
                  Analysis monitor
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
