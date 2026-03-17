import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocOption } from '../types'
import { DOC_LIVE_TRACE, DOC_RAW } from '../types'
import { isJsonArtifact } from '../utils'


export function LeftPane(props: {
  width: number
  analyzeBusy: boolean
  llmProgress: string
  llmTraceErr: string | null
  llmLiveOutput: string
  llmLiveStatus: string
  llmTraceLines: string[]
  analyzeStartedAt: number | null
  pipelineBusy: boolean
  canAnalyze: boolean
  raw: string
  llmPaused: boolean
  autoFollow: boolean
  canJumpToCursor: boolean
  onRunPipeline: () => void
  onAnalyze: () => void
  onTogglePauseLlm: () => void
  onStopLlm: () => void
  onResetAnalysis: () => void
  resetAnalysisBusy: boolean
  onToggleAutoFollow: () => void
  onJumpToCursor: () => void

  docOptions: DocOption[]
  selectedDoc: string
  onSelectDoc: (v: string) => void
  onRefresh: () => void

  onRawChange: (v: string) => void
  rawDirty: boolean
  onSaveRaw: () => void
  saveBusy: boolean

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
    llmLiveStatus,
    llmTraceLines,
    analyzeStartedAt,
    pipelineBusy,
    canAnalyze,
    raw,
    llmPaused,
    autoFollow,
    canJumpToCursor,
    onRunPipeline,
    onAnalyze,
    onTogglePauseLlm,
    onStopLlm,
    onResetAnalysis,
    resetAnalysisBusy,
    onToggleAutoFollow,
    onJumpToCursor,
    docOptions,
    selectedDoc,
    onSelectDoc,
    onRefresh,
    onRawChange,
    rawDirty,
    onSaveRaw,
    saveBusy,
    llmTraceLinesCount,
    prettyTrace,
    onFetchTrace,
    artifactBusy,
    prettyArtifact,
  } = props

  const liveOutBoxRef = useRef<HTMLDivElement | null>(null)
  const [liveOutAutoScroll, setLiveOutAutoScroll] = useState(true)
  const [tick, setTick] = useState(0)
  const [artifactsOpen, setArtifactsOpen] = useState(false)

  useEffect(() => {
    if (!analyzeBusy && !pipelineBusy) return
    const id = window.setInterval(() => setTick((v) => v + 1), 1000)
    return () => window.clearInterval(id)
  }, [analyzeBusy, pipelineBusy])

  const elapsedLabel = useMemo(() => {
    if (!analyzeStartedAt) return ''
    const elapsedMs = Math.max(0, Date.now() - analyzeStartedAt + tick * 0)
    const totalSec = Math.floor(elapsedMs / 1000)
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0')
    const ss = String(totalSec % 60).padStart(2, '0')
    return `${mm}:${ss}`
  }, [analyzeStartedAt, tick])

  const activityLines = useMemo(() => {
    const out: string[] = []
    for (let i = llmTraceLines.length - 1; i >= 0 && out.length < 10; i -= 1) {
      const line = llmTraceLines[i]
      if (!line) continue
      try {
        const obj = JSON.parse(line)
        const evt = obj?.event  -  'event'
        if (evt === 'llm_delta') continue
        const chunk = obj?.chunk ? ` ${obj.chunk}` : ''
        const err = obj?.error ? ` | ${String(obj.error).slice(0, 120)}` : ''
        out.push(`${evt}${chunk}${err}`)
      } catch {
        out.push(line)
      }
    }
    return out.reverse().join('\n')
  }, [llmTraceLines])

  const pipelineFlex = artifactsOpen ? '0 0 46%' : '0 0 64%'
  const artifactsFlex = artifactsOpen ? '1 1 54%' : '0 0 auto'
  const splitActive = llmProgress.startsWith('split_')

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
        minWidth: 360,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minHeight: 0,
        paddingRight: 6,
      }}
    >
      <div className="card" style={{ flex: pipelineFlex, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>Pipeline</h3>
            <div className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {pipelineBusy ? <span className="badge">pipeline</span> : null}
              {splitActive ? <span className="badge">splitting</span> : null}
              {analyzeBusy ? <span className="badge">analyzing</span> : <span className="badge">idle</span>}
              {llmPaused ? <span className="badge">paused</span> : null}
              <span className="badge">{llmProgress || 'idle'}</span>
            </div>
          </div>

          {analyzeBusy && elapsedLabel ? (
            <div className="small muted" style={{ marginTop: 6 }}>
              Running for {elapsedLabel}
            </div>
          ) : null}

          {llmTraceErr ? (
            <div className="small muted" style={{ marginTop: 6 }}>
              <code>{llmTraceErr}</code>
            </div>
          ) : null}
        </div>

        <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <button className="secondary sm" onClick={onRunPipeline} disabled={pipelineBusy || !raw.trim()} title="Run pipeline">
              {pipelineBusy ? 'Pipeline...' : 'Run pipeline'}
            </button>
            <button className="secondary sm" onClick={onAnalyze} disabled={analyzeBusy || !canAnalyze} title="Run LLM analysis">
              {analyzeBusy ? 'Analyzing...' : 'Analyze'}
            </button>
          </div>

          <div className="row" style={{ marginBottom: 8 }}>
            <button
              className="secondary sm"
              onClick={onTogglePauseLlm}
              disabled={!analyzeBusy}
              title={llmPaused ? 'Resume LLM analysis' : 'Pause LLM analysis (between chunks)'}
            >
              {llmPaused ? 'Resume LLM' : 'Pause LLM'}
            </button>
            <button className="secondary sm" onClick={onStopLlm} disabled={!analyzeBusy} title="Stop LLM analysis">
              Stop LLM
            </button>
            <button
              className="secondary sm"
              onClick={onResetAnalysis}
              disabled={analyzeBusy || resetAnalysisBusy}
              title="Delete analysis artifacts (splits, traces, output, plan)"
              style={{ borderColor: 'rgba(255,176,0,0.5)', color: '#ffd38a' }}
            >
              {resetAnalysisBusy ? 'Resetting...' : 'Reset analysis'}
            </button>
          </div>

          <div className="row">
            <button className="secondary sm" onClick={onToggleAutoFollow} title="Auto-follow LLM progress while analyzing">
              Follow: {autoFollow ? 'ON' : 'OFF'}
            </button>
            <button
              className="secondary sm"
              onClick={onJumpToCursor}
              disabled={!canJumpToCursor}
              title="Snap selection to last finished LLM segment"
            >
              Jump to cursor
            </button>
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
            display: 'grid',
            gap: 10,
          }}
        >
          <div>
            <div className="small muted" style={{ marginBottom: 6 }}>
              Live output
            </div>
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              {llmLiveOutput || llmLiveStatus || (analyzeBusy ? 'Waiting for output...' : 'No live output yet.')}
            </pre>
          </div>

          <div>
            <div className="small muted" style={{ marginBottom: 6 }}>
              Recent events
            </div>
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {activityLines || (analyzeBusy ? 'Waiting for events...' : 'No events yet.')}
            </pre>
          </div>
        </div>
      </div>

      <details
        className="simple"
        open={artifactsOpen}
        onToggle={(e) => setArtifactsOpen((e.target as HTMLDetailsElement).open)}
        style={{ flex: artifactsFlex, minHeight: 0, overflow: 'hidden' }}
      >
        <summary>Artifacts</summary>
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <label className="small muted">Open</label>
            <button className="secondary sm" onClick={onRefresh}>
              Refresh
            </button>
          </div>

          <select value={selectedDoc} onChange={(e) => onSelectDoc(e.target.value)} style={{ width: '100%' }}>
            {docOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>

          <div className="small muted">
            Tip: open <code>performance_plan.json</code> for final plan; use <code>llm_trace (live)</code> for streaming trace.
          </div>

          <div style={{ minHeight: 0, overflow: 'auto' }}>
            {selectedDoc === DOC_RAW ? (
              <>
                <div className="small muted" style={{ marginBottom: 8 }}>
                  Editing raw text {rawDirty ? <span className="badge">unsaved</span> : null}
                </div>
                <textarea
                  value={raw}
                  onChange={(e) => onRawChange(e.target.value)}
                  rows={10}
                  placeholder="Paste raw chapter text..."
                  style={{ width: '100%', minHeight: 220 }}
                />
                <div className="row" style={{ marginTop: 8 }}>
                  <button onClick={onSaveRaw} disabled={saveBusy || !raw.trim()}>
                    {saveBusy ? 'Saving...' : 'Save raw'}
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
                  {prettyTrace || (analyzeBusy ? 'Waiting for trace...' : 'No live trace yet.')}
                </pre>
                {llmTraceErr ? (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    <code>{llmTraceErr}</code>
                  </div>
                ) : null}
              </>
            ) : artifactBusy ? (
              <p className="muted">Loading...</p>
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
      </details>
    </div>
  )
}
