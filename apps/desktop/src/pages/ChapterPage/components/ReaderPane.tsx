import { useState, type RefObject } from 'react'
import type { ImageRef, PlanSegment, TableCell, TextSegment } from '../types'

type Cell = string | TableCell
type TableData = { headers: Cell[]; rows: Cell[][]; caption?: string }

function isImageSegment(s: TextSegment): boolean {
  const k = (s.kind || '').toLowerCase()
  if (k === 'intermission') return false
  return k === 'image' || k === 'img' || k === 'figure' || Boolean(s.src) || Boolean(s.images && s.images.length)
}

function isIntermissionSegment(s: TextSegment): boolean {
  return (s.kind || '').toLowerCase() === 'intermission'
}

function getImages(s: TextSegment): ImageRef[] {
  if (Array.isArray(s.images) && s.images.length) return s.images
  if (s.src) return [{ src: s.src, alt: s.alt, title: s.title, caption: s.caption }]
  return []
}

function isTableSegment(s: TextSegment): boolean {
  const k = (s.kind || '').toLowerCase()
  if (k === 'table') return true
  if (s.table && (Array.isArray(s.table.rows) || Array.isArray(s.table.headers))) return true
  if (Array.isArray(s.rows) || Array.isArray(s.headers)) return true
  if (typeof s.html === 'string' && s.html.toLowerCase().includes('<table')) return true
  return false
}

function normalizeCell(c: any): Cell {
  if (c == null) return ''
  if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean') return String(c)
  if (typeof c === 'object') {
    if ('text' in c) {
      return {
        text: String((c as any).text  -  ''),
        colspan: (c as any).colspan,
        rowspan: (c as any).rowspan,
      }
    }
  }
  return String(c)
}

function normalizeRow(row: any): Cell[] {
  if (!Array.isArray(row)) return [normalizeCell(row)]
  return row.map(normalizeCell)
}

function parseFirstTableHtml(html: string): TableData | null {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const table = doc.querySelector('table')
    if (!table) return null

    const captionEl = table.querySelector('caption')
    const caption = captionEl?.textContent?.trim() || undefined

    const theadRows = Array.from(table.querySelectorAll('thead tr'))
    const headers: Cell[] = []
    if (theadRows.length) {
      const ths = theadRows[theadRows.length - 1]!.querySelectorAll('th,td')
      ths.forEach((cell) => {
        headers.push({
          text: cell.textContent?.trim() || '',
          colspan: cell.getAttribute('colspan') ? Number(cell.getAttribute('colspan')) : undefined,
          rowspan: cell.getAttribute('rowspan') ? Number(cell.getAttribute('rowspan')) : undefined,
        })
      })
    }

    const bodyRows = Array.from(table.querySelectorAll('tbody tr'))
    const trs = bodyRows.length ? bodyRows : Array.from(table.querySelectorAll('tr'))
    const rows: Cell[][] = trs.map((tr) => {
      const cells = Array.from(tr.querySelectorAll('th,td'))
      return cells.map((cell) => ({
        text: cell.textContent?.trim() || '',
        colspan: cell.getAttribute('colspan') ? Number(cell.getAttribute('colspan')) : undefined,
        rowspan: cell.getAttribute('rowspan') ? Number(cell.getAttribute('rowspan')) : undefined,
      }))
    })

    return { headers, rows, caption }
  } catch {
    return null
  }
}

function getTableData(s: TextSegment): TableData | null {
  const cap = s.caption  -  s.table?.caption
  const headersRaw = s.headers  -  s.table?.headers
  const rowsRaw = s.rows  -  s.table?.rows

  const headers: Cell[] = Array.isArray(headersRaw) ? headersRaw.map(normalizeCell) : []
  const rows: Cell[][] = Array.isArray(rowsRaw) ? rowsRaw.map(normalizeRow) : []

  if (headers.length || rows.length) return { headers, rows, caption: cap }

  if (typeof s.html === 'string' && s.html) {
    return parseFirstTableHtml(s.html)
  }

  return null
}

function basename(url: string): string {
  try {
    const u = new URL(url)
    const p = u.pathname.split('/').filter(Boolean)
    return p.length ? p[p.length - 1]! : url
  } catch {
    const parts = url.split('/').filter(Boolean)
    return parts.length ? parts[parts.length - 1]! : url
  }
}

function makeSegmentSnippet(s: TextSegment): string {
  if (isIntermissionSegment(s)) {
    const img = getImages(s)[0]
    if (!img) return 'Intermission'
    const label = (img.alt || img.title || img.caption || '').trim()
    return label ? `Intermission: ${label}` : 'Intermission'
  }

  if (isImageSegment(s)) {
    const img = getImages(s)[0]
    if (!img) return 'Image'
    const label = (img.alt || img.title || img.caption || '').trim()
    return label ? `Image: ${label}` : `Image: ${basename(img.src)}`
  }

  if (isTableSegment(s)) {
    const t = getTableData(s)
    const rows = t?.rows?.length  -  0
    const cols = t?.rows?.[0]?.length  -  t?.headers?.length  -  0
    const cap = (t?.caption || s.caption || '').trim()
    const dim = rows || cols ? ` (${rows}x${cols})` : ''
    return cap ? `Table: ${cap}${dim}` : `Table${dim}`
  }

  return (s.text || '').replace(/\s+/g, ' ').trim().slice(0, 80)
}

function renderCell(cell: Cell, key: string, isHeader: boolean) {
  const Tag: any = isHeader ? 'th' : 'td'

  if (typeof cell === 'string') {
    return (
      <Tag
        key={key}
        style={{
          border: '1px solid rgba(255,255,255,0.10)',
          padding: '6px 8px',
          verticalAlign: 'top',
          fontSize: 13,
          fontWeight: isHeader ? 600 : 400,
        }}
      >
        {cell}
      </Tag>
    )
  }

  const cs = typeof cell.colspan === 'number' && Number.isFinite(cell.colspan) ? cell.colspan : undefined
  const rs = typeof cell.rowspan === 'number' && Number.isFinite(cell.rowspan) ? cell.rowspan : undefined

  return (
    <Tag
      key={key}
      colSpan={cs}
      rowSpan={rs}
      style={{
        border: '1px solid rgba(255,255,255,0.10)',
        padding: '6px 8px',
        verticalAlign: 'top',
        fontSize: 13,
        fontWeight: isHeader ? 600 : 400,
      }}
    >
      {cell.text}
    </Tag>
  )
}

function SegmentBody(props: { seg: TextSegment }) {
  const s = props.seg
  const [intermissionExpanded, setIntermissionExpanded] = useState(false)

  if (isIntermissionSegment(s)) {
    const images = getImages(s)

    return (
      <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
        {images.map((img, i) => {
          const caption = (img.caption || img.alt || img.title || '').trim()
          const expanded = intermissionExpanded

          return (
            <div key={i} style={{ display: 'grid', justifyItems: 'center' }}>
              <button
                type="button"
                onClick={() => setIntermissionExpanded((v) => !v)}
                style={{
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  cursor: 'zoom-in',
                  width: '100%',
                  maxWidth: expanded ? 680 : 420,
                }}
                aria-expanded={expanded}
                title={expanded ? 'Collapse intermission' : 'Expand intermission'}
              >
                <img
                  src={img.src}
                  alt={img.alt || ''}
                  loading="lazy"
                  style={{
                    width: '100%',
                    maxHeight: expanded ? 520 : 160,
                    objectFit: expanded ? 'contain' : 'cover',
                    objectPosition: expanded ? 'center' : 'top',
                    borderRadius: 10,
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(0,0,0,0.12)',
                    transition: 'max-height 180ms ease, max-width 180ms ease',
                  }}
                />
              </button>

              <div className="small muted" style={{ marginTop: 6, textAlign: 'center' }}>
                {caption ? caption : <code>{basename(img.src)}</code>}
              </div>

              <a href={img.src} target="_blank" rel="noreferrer noopener" className="small muted" style={{ marginTop: 4 }}>
                Open full image
              </a>
            </div>
          )
        })}
      </div>
    )
  }

  if (isImageSegment(s)) {
    const images = getImages(s)

    return (
      <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
        {s.text ? (
          <div className="small muted" style={{ whiteSpace: 'pre-wrap' }}>
            {s.text}
          </div>
        ) : null}

        {images.map((img, i) => {
          const caption = (img.caption || img.alt || img.title || '').trim()

          return (
            <div key={i}>
              <a href={img.src} target="_blank" rel="noreferrer noopener" title="Open image in new tab">
                <img
                  src={img.src}
                  alt={img.alt || ''}
                  loading="lazy"
                  style={{
                    width: '100%',
                    maxHeight: 520,
                    objectFit: 'contain',
                    borderRadius: 10,
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(0,0,0,0.12)',
                  }}
                />
              </a>

              <div className="small muted" style={{ marginTop: 6 }}>
                {caption ? caption : <code>{basename(img.src)}</code>}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  if (isTableSegment(s)) {
    const t = getTableData(s)

    if (!t) {
      return (
        <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>
          {s.text || ''}
        </div>
      )
    }

    return (
      <div style={{ marginTop: 10 }}>
        {s.text ? (
          <div className="small muted" style={{ whiteSpace: 'pre-wrap', marginBottom: 8 }}>
            {s.text}
          </div>
        ) : null}

        <div className="small muted" style={{ marginBottom: 8 }}>
          <span className="badge">table</span> {t.caption ? t.caption : null}
        </div>

        <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid rgba(255,255,255,0.10)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 420 }}>
            {t.headers.length ? (
              <thead style={{ background: 'rgba(255,255,255,0.04)' }}>
                <tr>{t.headers.map((h, i) => renderCell(h, `h-${i}`, true))}</tr>
              </thead>
            ) : null}

            <tbody>
              {t.rows.map((row, r) => (
                <tr key={r} style={r % 2 === 1 ? { background: 'rgba(255,255,255,0.02)' } : undefined}>
                  {row.map((cell, c) => renderCell(cell, `r${r}-c${c}`, false))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  return (
    <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>
      {s.text || ''}
    </div>
  )
}

export function ReaderPane(props: {
  chapterTitle: string
  chapterId: string
  segments: TextSegment[]
  activeSegId: string
  selectedSegIds: string[]
  selectionMode: boolean
  activeIndex: number
  activeTextSeg: TextSegment | null
  llmCursorSegId: string | null
  streamPlanById: Record<string, PlanSegment>
  planById: Record<string, PlanSegment>
  onSelectSegment: (id: string, event?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => void
  onToggleSelectionMode: (next: boolean) => void
  onSelectAllSegments: () => void
  onClearSelection: () => void
  onCopySelectedText?: () => void
  onCopySelectedJson?: () => void
  onPrev: () => void
  onNext: () => void
  readerScrollRef: RefObject<HTMLDivElement>
}) {
  const {
    chapterTitle,
    chapterId,
    segments,
    activeSegId,
    selectedSegIds,
    selectionMode,
    activeIndex,
    activeTextSeg,
    llmCursorSegId,
    streamPlanById,
    planById,
    onSelectSegment,
    onToggleSelectionMode,
    onSelectAllSegments,
    onClearSelection,
    onCopySelectedText,
    onCopySelectedJson,
    onPrev,
    onNext,
    readerScrollRef,
  } = props

  const selectedSet = new Set(selectedSegIds)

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
              <span>
                Chapter ID: <code>{chapterId}</code>
              </span>
            </div>
            <div className="small muted" style={{ marginTop: 6 }}>
              {segments.length ? (
                <>
                  Segments: <span className="badge">{segments.length}</span>{' '}
                  <span>
                    Selected: <span className="badge">{selectedSegIds.length}</span>
                  </span>{' '}
                  {activeSegId ? (
                    <>
                      Active: <code>{activeSegId}</code>{' '}
                      {activeIndex >= 0 ? <span className="badge">{activeIndex + 1}</span> : null}
                      {activeTextSeg?.kind ? <span className="badge">{activeTextSeg.kind}</span> : null}
                    </>
                  ) : null}
                </>
              ) : (
                <>No segments yet - run pipeline.</>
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
            <button
              className="secondary sm"
              onClick={() => onToggleSelectionMode(!selectionMode)}
              title="Toggle selection tools"
            >
              {selectionMode ? 'Selection: on' : 'Selection'}
            </button>
          </div>
        </div>

        {selectionMode ? (
          <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="badge">selection tools</span>
            <button className="secondary sm" onClick={onSelectAllSegments} disabled={!segments.length}>
              Select all
            </button>
            <button className="secondary sm" onClick={onClearSelection} disabled={!selectedSegIds.length}>
              Clear
            </button>
            <button className="secondary sm" onClick={onCopySelectedText} disabled={!selectedSegIds.length || !onCopySelectedText}>
              Copy text
            </button>
            <button className="secondary sm" onClick={onCopySelectedJson} disabled={!selectedSegIds.length || !onCopySelectedJson}>
              Copy JSON
            </button>
          </div>
        ) : null}

        {segments.length ? (
          <div style={{ marginTop: 10 }}>
            <label className="small muted">Jump to segment</label>
            <select value={activeSegId} onChange={(e) => onSelectSegment(e.target.value)} style={{ width: '100%', marginTop: 6 }}>
              {segments.map((s) => {
                const snippet = makeSegmentSnippet(s)
                const splitCount = typeof s.split_count === 'number' ? s.split_count : 0
                const splitIndex = typeof s.split_index === 'number' ? s.split_index : -1
                const partLabel =
                  s.split_parent_id && splitCount > 1 && splitIndex >= 0 ? ` (part ${splitIndex + 1}/${splitCount})` : ''
                return (
                  <option key={s.id} value={s.id}>
                    {s.id} - {s.kind}
                    {partLabel} - {snippet}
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
          userSelect: selectionMode ? 'none' : 'text',
        }}
      >
        {!segments.length ? (
          <p className="muted">{'No segments yet. Import -> Run pipeline.'}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {segments.map((s, idx) => {
              const isActive = s.id === activeSegId
              const isSelected = selectedSet.has(s.id)
              const cursor = llmCursorSegId === s.id

              const p = streamPlanById[s.id] || planById[s.id]
              const speaker = p?.speaker ? String(p.speaker) : ''
              const emo = p?.emotion?.label ? String(p.emotion.label) : ''

              return (
                  <div
                  key={s.id}
                  id={`seg-block-${s.id}`}
                  onClick={(e) => onSelectSegment(s.id, e)}
                  style={{
                    borderRadius: 12,
                    padding: 12,
                    cursor: 'pointer',
                    border: isActive
                      ? '2px solid #2b4b7c'
                      : isSelected
                        ? '2px solid rgba(75,141,255,0.45)'
                        : '1px solid rgba(255,255,255,0.10)',
                    background: isActive
                      ? 'rgba(60,120,255,0.10)'
                      : isSelected
                        ? 'rgba(60,120,255,0.06)'
                        : 'rgba(0,0,0,0.10)',
                    userSelect: selectionMode ? 'none' : 'text',
                  }}
                >
                  <div className="small muted" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="badge">{idx + 1}</span>
                    <code>{s.id}</code>
                    <span className="badge">{s.kind}</span>
                    {s.split_parent_id && typeof s.split_count === 'number' && typeof s.split_index === 'number' ? (
                      <span className="badge">part {s.split_index + 1}/{s.split_count}</span>
                    ) : null}
                    {cursor ? <span className="badge">llm</span> : null}
                    {speaker ? <span className="badge">speaker: {speaker}</span> : null}
                    {emo ? <span className="badge">emotion: {emo}</span> : null}
                  </div>

                  <SegmentBody seg={s} />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
