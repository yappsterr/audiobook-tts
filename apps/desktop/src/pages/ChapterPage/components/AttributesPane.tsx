import type { PlanSegment, TextSegment } from '../types'

type PlanSource = 'stream' | 'live' | 'final' | null

export function AttributesPane(props: {
  width: number
  activeSegId: string
  activeTextSeg: TextSegment | null
  activePlanSource: PlanSource
  activePlanSeg: PlanSegment | null
  activePlanSegJson: string | null
  copyMsg: string
  onCopyActiveJson: () => void
}) {
  const { width, activeSegId, activeTextSeg, activePlanSource, activePlanSeg, activePlanSegJson, copyMsg, onCopyActiveJson } = props

  return (
    <div
      className="card"
      style={{
        width,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        paddingLeft: 6,
      }}
    >
      <div style={{ padding: 10, borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Attributes</h3>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className="secondary sm"
              onClick={onCopyActiveJson}
              disabled={!activePlanSegJson}
              title="Copy JSON for selected segment"
            >
              Copy JSON
            </button>
          </div>
        </div>

        <div className="small muted" style={{ marginTop: 8 }}>
          Segment: {activeSegId ? <code>{activeSegId}</code> : '—'}{' '}
          {activePlanSource ? <span className="badge">{activePlanSource}</span> : null}
        </div>

        {activePlanSource === 'live' ? (
          <div className="small muted" style={{ marginTop: 6 }}>
            <span className="badge">live</span> This segment is currently being generated — fields/JSON may be incomplete until it finishes.
          </div>
        ) : null}

        {copyMsg ? (
          <div className="small muted" style={{ marginTop: 6 }}>
            <span className="badge">{copyMsg}</span>
          </div>
        ) : null}
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12 }}>
        {!activeTextSeg ? (
          <p className="muted">No segment selected.</p>
        ) : (
          <>
            <details className="simple" open>
              <summary>LLM-assigned attributes</summary>

              {!activePlanSeg ? (
                <p className="small muted" style={{ marginTop: 8 }}>
                  No attributes yet. (Run analysis, or wait for the stream to reach this segment.)
                </p>
              ) : (
                <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
                  <div>
                    <div className="small muted">Speaker</div>
                    <div>
                      <code>{activePlanSeg.speaker ?? '—'}</code>{' '}
                      {activePlanSeg.speaker_confidence != null ? (
                        <span className="badge">conf {String(activePlanSeg.speaker_confidence)}</span>
                      ) : null}
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Emotion</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <span className="badge">{activePlanSeg.emotion?.label ?? '—'}</span>
                      {activePlanSeg.emotion?.intensity != null ? (
                        <span className="badge">int {String(activePlanSeg.emotion.intensity)}</span>
                      ) : null}
                      {activePlanSeg.emotion?.confidence != null ? (
                        <span className="badge">conf {String(activePlanSeg.emotion.confidence)}</span>
                      ) : null}
                    </div>
                    {activePlanSeg.emotion?.notes?.length ? (
                      <ul style={{ marginTop: 6 }}>
                        {activePlanSeg.emotion.notes.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>

                  <div>
                    <div className="small muted">Delivery</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <span className="badge">pace: {activePlanSeg.delivery?.pace ?? '—'}</span>
                      <span className="badge">pitch: {activePlanSeg.delivery?.pitch ?? '—'}</span>
                      <span className="badge">energy: {activePlanSeg.delivery?.energy ?? '—'}</span>
                      <span className="badge">volume: {activePlanSeg.delivery?.volume ?? '—'}</span>
                      {activePlanSeg.delivery?.style ? <span className="badge">style: {activePlanSeg.delivery.style}</span> : null}
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Voice hint</div>
                    <div>
                      <code>{activePlanSeg.voice_hint ?? '—'}</code>
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Notes</div>
                    {activePlanSeg.notes?.length ? (
                      <ul style={{ marginTop: 6 }}>
                        {activePlanSeg.notes.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="muted">—</div>
                    )}
                  </div>
                </div>
              )}
            </details>

            <details className="simple" style={{ marginTop: 10 }} open={activePlanSource === 'live'}>
              <summary>Raw JSON (this segment)</summary>
              <pre style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>
                {activePlanSegJson || 'No JSON yet.'}
              </pre>
            </details>
          </>
        )}
      </div>
    </div>
  )
}
