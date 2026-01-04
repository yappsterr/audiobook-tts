import { useEffect, useRef, useState } from 'react'
import type { DocOption } from '../types'
import { DOC_LIVE_TRACE, DOC_RAW } from '../types'
import { isJsonArtifact } from '../utils'


export function LeftPane(props: {
  width: number
  analyzeBusy: boolean
  llmProgress: string
  llmTraceErr: string | null
  llmLiveOutput: string

  docOptions: DocOption[]
  selectedDoc: string
  onSelectDoc: (v: string) => void
  onRefresh: () => void

  raw: string
  onRawChange: (v: string) => void
  rawDirty: boolean
  onSaveRaw: () => void
  saveBusy: boolean
  onRunPipeline: () => void
  pipelineBusy: boolean

  llmTraceLinesCount: number
  prettyTrace: string
  onFetchTrace: () => void

  artifactBusy: boolean
  prettyArtifact: string | null
}) {
  const {
    width,
    analyzeBusy,
    llmProgress,
    llmTraceErr,
    llmLiveOutput,
    docOptions,
    selectedDoc,
    onSelectDoc,
    onRefresh,
    raw,
    onRawChange,
    rawDirty,
    onSaveRaw,
    saveBusy,
    onRunPipeline,
    pipelineBusy,
    llmTraceLinesCount,
    prettyTrace,
    onFetchTrace,
    artifactBusy,
    prettyArtifact,
  } = props

  // Live output scrolling (auto-follow unless user scrolls up)
  const liveOutBoxRef = useRef<HTMLDivElement | null>(null)
  const [liveOutAutoScroll, setLiveOutAutoScroll] = useState(true)

  useEffect(() => {
    if (!liveOutAutoScroll) return
    const el = liveOutBoxRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [llmLiveOutput, liveOutAutoScroll])

  return (
    <div
      style={{
        width,
        minWidth: 320,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minHeight: 0,
        paddingRight: 6,
      }}
    >
      <div className="card" style={{ flex: '0 0 38%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>LLM live output</h3>
            <div className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {analyzeBusy ? <span className="badge">streaming</span> : <span className="badge">idle</span>}
              <span className="badge">{llmProgress || '—'}</span>
            </div>
          </div>

          {llmTraceErr ? (
            <div className="small muted" style={{ marginTop: 6 }}>
              <code>{llmTraceErr}</code>
            </div>
          ) : null}

          <div className="small muted" style={{ marginTop: 6 }}>
            Streamed JSON for the <em>current chunk</em> (resets per chunk).
          </div>
        </div>

        <div
          ref={liveOutBoxRef}
          onScroll={() => {
            const el = liveOutBoxRef.current
            if (!el) return
            const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 24
            setLiveOutAutoScroll(nearBottom)
          }}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            padding: 10,
          }}
        >
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {llmLiveOutput || (analyzeBusy ? 'Waiting for first tokens…' : 'No live output yet.')}
          </pre>
        </div>
      </div>

      <div className="card" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>Artifacts</h3>
            <button className="secondary sm" onClick={onRefresh}>
              Refresh
            </button>
          </div>

          <label className="small muted" style={{ display: 'block', marginTop: 8 }}>
            Open
          </label>
          <select value={selectedDoc} onChange={(e) => onSelectDoc(e.target.value)} style={{ width: '100%', marginTop: 6 }}>
            {docOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>

          <div className="small muted" style={{ marginTop: 8 }}>
            Tip: open <code>performance_plan.json</code> for final plan; use <code>llm_trace (live)</code> for streaming trace.
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 10 }}>
          {selectedDoc === DOC_RAW ? (
            <>
              <div className="small muted" style={{ marginBottom: 8 }}>
                Editing raw text {rawDirty ? <span className="badge">unsaved</span> : null}
              </div>
              <textarea
                value={raw}
                onChange={(e) => onRawChange(e.target.value)}
                rows={10}
                placeholder="Paste raw chapter text…"
                style={{ width: '100%', minHeight: 220 }}
              />
              <div className="row" style={{ marginTop: 8 }}>
                <button onClick={onSaveRaw} disabled={saveBusy || !raw.trim()}>
                  {saveBusy ? 'Saving…' : 'Save raw'}
                </button>
                <button className="secondary" onClick={onRunPipeline} disabled={pipelineBusy || !raw.trim()}>
                  {pipelineBusy ? 'Running…' : 'Run pipeline'}
                </button>
              </div>
            </>
          ) : selectedDoc === DOC_LIVE_TRACE ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <div className="small muted">
                  Live trace lines: <span className="badge">{llmTraceLinesCount}</span>
                </div>
                <button className="secondary sm" onClick={onFetchTrace}>
                  Refresh from file
                </button>
              </div>
              <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                {prettyTrace || (analyzeBusy ? 'Waiting for trace…' : 'No live trace yet.')}
              </pre>
              {llmTraceErr ? (
                <div className="small muted" style={{ marginTop: 8 }}>
                  <code>{llmTraceErr}</code>
                </div>
              ) : null}
            </>
          ) : artifactBusy ? (
            <p className="muted">Loading…</p>
          ) : prettyArtifact == null ? (
            <p className="muted">No content.</p>
          ) : (
            <>
              <div className="small muted" style={{ marginBottom: 8 }}>
                Viewing: <code>{selectedDoc}</code>
              </div>
              <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{prettyArtifact}</pre>
              {selectedDoc && isJsonArtifact(selectedDoc) ? (
                <div className="small muted" style={{ marginTop: 8 }}>
                  JSON is pretty-printed.
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
