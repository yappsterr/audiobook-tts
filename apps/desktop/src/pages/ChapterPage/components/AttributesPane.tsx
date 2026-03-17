import { useMemo } from 'react'
import type { PlanSegment, TextSegment } from '../types'

type PlanSource = 'stream' | 'live' | 'final' | null

function trimRightWhitespace(value: string): string {
  let i = value.length
  while (i > 0) {
    const ch = value[i - 1]
    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') i -= 1
    else break
  }
  return i === value.length ? value : value.slice(0, i)
}

function prettyPrintLooseJson(input: string): string {
  if (!input) return ''
  const indentUnit = '  '
  let indent = 0
  let out = ''
  let inStr = false
  let esc = false

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] || ''

    if (inStr) {
      out += ch
      if (esc) {
        esc = false
        continue
      }
      if (ch === '\\') {
        esc = true
        continue
      }
      if (ch === '"') inStr = false
      continue
    }

    if (ch === '"') {
      inStr = true
      out += ch
      continue
    }

    if (ch === '{' || ch === '[') {
      out += ch
      indent += 1
      out += '\n' + indentUnit.repeat(indent)
      continue
    }

    if (ch === '}' || ch === ']') {
      indent = Math.max(0, indent - 1)
      out = trimRightWhitespace(out)
      if (out && !out.endsWith('\n')) out += '\n'
      out += indentUnit.repeat(indent) + ch
      continue
    }

    if (ch === ',') {
      out += ch
      out += '\n' + indentUnit.repeat(indent)
      continue
    }

    if (ch === ':') {
      out += ': '
      continue
    }

    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') {
      continue
    }

    out += ch
  }

  return out
}

export function AttributesPane(props: {
  width: number
  activeSegId: string
  selectedCount: number
  activeTextSeg: TextSegment | null
  activePlanSource: PlanSource
  activePlanSeg: PlanSegment | null
  activePlanSegJson: string | null
  selectedText: string
  selectedJson: string
  copyMsg: string
  onCopyActiveJson: () => void
  onCopyActiveText: () => void
  onCopySelectedJson: () => void
  onCopySelectedText: () => void
}) {
  const {
    width,
    activeSegId,
    selectedCount,
    activeTextSeg,
    activePlanSource,
    activePlanSeg,
    activePlanSegJson,
    selectedText,
    selectedJson,
    copyMsg,
    onCopyActiveJson,
    onCopyActiveText,
    onCopySelectedJson,
    onCopySelectedText,
  } = props
  const prettyPlanJson = useMemo(() => {
    if (!activePlanSegJson) return ''
    try {
      return JSON.stringify(JSON.parse(activePlanSegJson), null, 2)
    } catch {
      return prettyPrintLooseJson(activePlanSegJson)
    }
  }, [activePlanSegJson])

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
              onClick={selectedCount > 1 ? onCopySelectedText : onCopyActiveText}
              disabled={selectedCount > 1 ? !selectedText.trim() : !activeTextSeg?.text}
              title={selectedCount > 1 ? 'Copy raw text for selected segments' : 'Copy raw text for selected segment'}
            >
              {selectedCount > 1 ? `Copy text (${selectedCount})` : 'Copy text'}
            </button>
            <button
              className="secondary sm"
              onClick={selectedCount > 1 ? onCopySelectedJson : onCopyActiveJson}
              disabled={selectedCount > 1 ? !selectedJson.trim() : !activePlanSegJson}
              title={selectedCount > 1 ? 'Copy JSON for selected segments' : 'Copy JSON for selected segment'}
            >
              {selectedCount > 1 ? `Copy JSON (${selectedCount})` : 'Copy JSON'}
            </button>
          </div>
        </div>

        <div className="small muted" style={{ marginTop: 8 }}>
          Segment: {activeSegId ? <code>{activeSegId}</code> : '-'}{' '}
          <span className="badge">selected {selectedCount || 0}</span>{' '}
          {activePlanSource ? <span className="badge">{activePlanSource}</span> : null}
        </div>

        {activePlanSource === 'live' ? (
          <div className="small muted" style={{ marginTop: 6 }}>
            <span className="badge">live</span> This segment is currently being generated - fields/JSON may be incomplete until it finishes.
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
                      <code>{activePlanSeg.speaker  -  '-'}</code>{' '}
                      {activePlanSeg.speaker_confidence != null ? (
                        <span className="badge">conf {String(activePlanSeg.speaker_confidence)}</span>
                      ) : null}
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Identity</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <span className="badge">entity: {activePlanSeg.speaker_entity_id  -  '-'}</span>
                      <span className="badge">persona: {activePlanSeg.speaker_persona_id  -  '-'}</span>
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Emotion</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <span className="badge">{activePlanSeg.emotion?.label  -  '-'}</span>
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
                      <span className="badge">pace: {activePlanSeg.delivery?.pace  -  '-'}</span>
                      <span className="badge">pitch: {activePlanSeg.delivery?.pitch  -  '-'}</span>
                      <span className="badge">energy: {activePlanSeg.delivery?.energy  -  '-'}</span>
                      <span className="badge">volume: {activePlanSeg.delivery?.volume  -  '-'}</span>
                      {activePlanSeg.delivery?.style ? <span className="badge">style: {activePlanSeg.delivery.style}</span> : null}
                    </div>
                  </div>

                  <div>
                    <div className="small muted">Voice hint</div>
                    <div>
                      <code>{activePlanSeg.voice_hint  -  '-'}</code>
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
                      <div className="muted">-</div>
                    )}
                  </div>
                </div>
              )}
            </details>

            <details className="simple" style={{ marginTop: 10 }} open={activePlanSource === 'live'}>
              <summary>Raw JSON (this segment)</summary>
              <pre style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>
                {prettyPlanJson || 'No JSON yet.'}
              </pre>
            </details>
          </>
        )}
      </div>
    </div>
  )
}
