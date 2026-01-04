import type { RefObject } from 'react'
import type { PlanSegment, TextSegment } from '../types'

export function ReaderPane(props: {
  chapterTitle: string
  segments: TextSegment[]
  activeSegId: string
  activeIndex: number
  activeTextSeg: TextSegment | null
  llmCursorSegId: string | null
  streamPlanById: Record<string, PlanSegment>
  planById: Record<string, PlanSegment>
  onSelectSegment: (id: string) => void
  onPrev: () => void
  onNext: () => void
  readerScrollRef: RefObject<HTMLDivElement>
}) {
  const {
    chapterTitle,
    segments,
    activeSegId,
    activeIndex,
    activeTextSeg,
    llmCursorSegId,
    streamPlanById,
    planById,
    onSelectSegment,
    onPrev,
    onNext,
    readerScrollRef,
  } = props

  return (
    <div
      className="card"
      style={{
        flex: '1 1 auto',
        minWidth: 520,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        marginLeft: 6,
        marginRight: 6,
      }}
    >
      <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {chapterTitle || 'Reader'}
            </h3>
            <div className="small muted" style={{ marginTop: 6 }}>
              {segments.length ? (
                <>
                  Segments: <span className="badge">{segments.length}</span>{' '}
                  {activeSegId ? (
                    <>
                      Active: <code>{activeSegId}</code>{' '}
                      {activeIndex >= 0 ? <span className="badge">{activeIndex + 1}</span> : null}
                      {activeTextSeg?.kind ? <span className="badge">{activeTextSeg.kind}</span> : null}
                    </>
                  ) : null}
                </>
              ) : (
                <>No segments yet — run pipeline.</>
              )}
            </div>
          </div>

          <div className="row">
            <button onClick={onPrev} disabled={!segments.length || activeIndex <= 0}>
              Prev
            </button>
            <button onClick={onNext} disabled={!segments.length || activeIndex < 0 || activeIndex >= segments.length - 1}>
              Next
            </button>
          </div>
        </div>

        {segments.length ? (
          <div style={{ marginTop: 10 }}>
            <label className="small muted">Jump to segment</label>
            <select value={activeSegId} onChange={(e) => onSelectSegment(e.target.value)} style={{ width: '100%', marginTop: 6 }}>
              {segments.map((s) => {
                const snippet = (s.text || '').replace(/\s+/g, ' ').trim().slice(0, 80)
                return (
                  <option key={s.id} value={s.id}>
                    {s.id} · {s.kind} · {snippet}
                  </option>
                )
              })}
            </select>
          </div>
        ) : null}
      </div>

      <div
        ref={readerScrollRef}
        style={{
          padding: 12,
          overflow: 'auto',
          flex: 1,
          minHeight: 0,
        }}
      >
        {!segments.length ? (
          <p className="muted">No segments yet. Import → Run pipeline.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {segments.map((s, idx) => {
              const isActive = s.id === activeSegId
              const cursor = llmCursorSegId === s.id

              const p = streamPlanById[s.id] || planById[s.id]
              const speaker = p?.speaker ? String(p.speaker) : ''
              const emo = p?.emotion?.label ? String(p.emotion.label) : ''

              return (
                <div
                  key={s.id}
                  id={`seg-block-${s.id}`}
                  onClick={() => onSelectSegment(s.id)}
                  style={{
                    borderRadius: 12,
                    padding: 12,
                    cursor: 'pointer',
                    border: isActive ? '2px solid #2b4b7c' : '1px solid rgba(255,255,255,0.10)',
                    background: isActive ? 'rgba(60,120,255,0.10)' : 'rgba(0,0,0,0.10)',
                  }}
                >
                  <div className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="badge">{idx + 1}</span>
                    <code>{s.id}</code>
                    <span className="badge">{s.kind}</span>
                    {cursor ? <span className="badge">llm</span> : null}
                    {speaker ? <span className="badge">speaker: {speaker}</span> : null}
                    {emo ? <span className="badge">emotion: {emo}</span> : null}
                  </div>

                  <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>{s.text}</div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
