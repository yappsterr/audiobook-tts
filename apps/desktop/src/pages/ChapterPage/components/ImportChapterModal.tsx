import { useEffect } from 'react'
import type { ImportMode } from '../types'

export function ImportChapterModal(props: {
  open: boolean
  busy: boolean
  error: string | null
  mode: ImportMode
  text: string
  afterPipeline: boolean
  afterAnalyze: boolean
  onClose: () => void
  onSubmit: () => void
  onMode: (m: ImportMode) => void
  onText: (t: string) => void
  onAfterPipeline: (v: boolean) => void
  onAfterAnalyze: (v: boolean) => void
}) {
  const {
    open,
    busy,
    error,
    mode,
    text,
    afterPipeline,
    afterAnalyze,
    onClose,
    onSubmit,
    onMode,
    onText,
    onAfterPipeline,
    onAfterAnalyze,
  } = props

  useEffect(() => {
    if (!open) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 7000,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onMouseDown={() => {
        if (!busy) onClose()
      }}
    >
      <div
        className="card"
        style={{
          width: 'min(980px, 96vw)',
          maxHeight: '88vh',
          overflow: 'auto',
          padding: 12,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Import chapter</h3>
          <button className="secondary sm" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>

        <div className="small muted" style={{ marginTop: 8 }}>
          Paste content to overwrite this chapter’s source. Choose how it should be processed.
        </div>

        {error ? (
          <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 10 }}>
            <strong>Error</strong>
            <div className="small">{error}</div>
          </div>
        ) : null}

        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 12 }}>
          <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="radio" name="importMode" checked={mode === 'raw'} onChange={() => onMode('raw')} disabled={busy} />
            Raw text
          </label>

          <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="radio" name="importMode" checked={mode === 'relibrary_html'} onChange={() => onMode('relibrary_html')} disabled={busy} />
            Re:Library HTML (entry-content)
          </label>
        </div>

        <textarea
          value={text}
          onChange={(e) => onText(e.target.value)}
          rows={12}
          placeholder={
            mode === 'relibrary_html'
              ? 'Paste Re:Library HTML here (the <div class="entry-content">…</div> blob is ideal).'
              : 'Paste raw chapter text here…'
          }
          style={{ width: '100%', marginTop: 12, minHeight: 240 }}
          disabled={busy}
        />

        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 12 }}>
          <label className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={afterPipeline} onChange={(e) => onAfterPipeline(e.target.checked)} disabled={busy} />
            Run pipeline after import (recommended)
          </label>

          <label className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={afterAnalyze} onChange={(e) => onAfterAnalyze(e.target.checked)} disabled={busy} />
            Analyze with LLM after pipeline
          </label>
        </div>

        <div className="small muted" style={{ marginTop: 10 }}>
          {mode === 'relibrary_html' ? (
            <>
              HTML import will save <code>source.relibrary.html</code> + extract story text into <code>raw.txt</code>.
            </>
          ) : (
            <>
              Raw import will overwrite <code>raw.txt</code>.
            </>
          )}
        </div>

        <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button onClick={onSubmit} disabled={busy || !text.trim()}>
            {busy ? 'Importing…' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  )
}
