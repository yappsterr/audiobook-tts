import { useEffect, useMemo, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, Book, Chapter, CharacterBible, VoiceRegistry } from '../api'
import { CharacterBiblePanel } from '../components/CharacterBiblePanel'

type FilterMode = 'all' | 'needs_raw' | 'needs_pipeline' | 'done'

type VolumeGroup = {
  key: string
  label: string
  volume_number: number | null
  chapters: Chapter[]
}

function hasPipeline(ch: Chapter): boolean {
  return Boolean(ch.pipeline && (ch.pipeline as any).last_run_at)
}

function makeVolumeGroups(chapters: Chapter[]): VolumeGroup[] {
  const map = new Map<string, VolumeGroup>()

  for (const ch of chapters) {
    const vol = ch.volume_number  -  null
    const key = vol == null ? 'unsorted' : `v${vol}`
    const label = vol == null ? 'Unsorted' : `Volume ${vol}`

    if (!map.has(key)) {
      map.set(key, { key, label, volume_number: vol, chapters: [] })
    }
    map.get(key)!.chapters.push(ch)
  }

  const groups = Array.from(map.values())
  groups.sort((a, b) => {
    if (a.volume_number == null && b.volume_number == null) return 0
    if (a.volume_number == null) return 1
    if (b.volume_number == null) return -1
    return a.volume_number - b.volume_number
  })
  return groups
}

export default function BookPage() {
  const { bookId } = useParams()
  const [book, setBook] = useState<Book | null>(null)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [bible, setBible] = useState<CharacterBible | null>(null)
  const [bibleErr, setBibleErr] = useState<string | null>(null)
  const [bibleOpen, setBibleOpen] = useState(false)
  const [voiceRegistry, setVoiceRegistry] = useState<VoiceRegistry | null>(null)
  const [voiceErr, setVoiceErr] = useState<string | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const [newVol, setNewVol] = useState<string>('')
  const [newChapterNumber, setNewChapterNumber] = useState<string>('')
  const [newPart, setNewPart] = useState<string>('')
  const [newRaw, setNewRaw] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [jumpTo, setJumpTo] = useState<string>('')

  const [openVolumes, setOpenVolumes] = useState<Record<string, boolean>>({})

  function openInNewTabIfRequested(e: ReactMouseEvent, href: string) {
    const wantsNewTab = e.button === 1 || e.metaKey || e.ctrlKey
    if (!wantsNewTab) return
    e.preventDefault()
    e.stopPropagation()
    const url = new URL(href, window.location.origin).toString()
    const win = window.open(url, '_blank', 'noopener')
    if (win) win.opener = null
  }

  async function refresh() {
    if (!bookId) return
    setErr(null)
    try {
      setBook(await api.getBook(bookId))
      setChapters(await api.listChapters(bookId))
    } catch (e: any) {
      setErr(e?.message || String(e))
    }

    try {
      setBible(await api.getCharacterBible(bookId))
      setBibleErr(null)
    } catch (e: any) {
      setBibleErr(e?.message || String(e))
    }

    try {
      setVoiceRegistry(await api.getVoiceRegistry())
      setVoiceErr(null)
    } catch (e: any) {
      setVoiceErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    refresh()
  }, [bookId])

  const stats = useMemo(() => {
    const total = chapters.length
    let raw = 0
    let piped = 0
    for (const ch of chapters) {
      if (ch.has_raw) raw++
      if (hasPipeline(ch)) piped++
    }
    const needsRaw = total - raw
    const needsPipeline = raw - piped
    return { total, raw, piped, needsRaw, needsPipeline }
  }, [chapters])

  const filteredChapters = useMemo(() => {
    const q = query.trim().toLowerCase()

    return chapters.filter((ch) => {
      if (filterMode === 'needs_raw' && ch.has_raw) return false
      if (filterMode === 'needs_pipeline' && (!ch.has_raw || hasPipeline(ch))) return false
      if (filterMode === 'done' && !(ch.has_raw && hasPipeline(ch))) return false

      if (q) {
        const hay = `${ch.title} ${ch.volume_number  -  ''} ${ch.chapter_number  -  ''} ${ch.part  -  ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [chapters, query, filterMode])

  const groups = useMemo(() => makeVolumeGroups(filteredChapters), [filteredChapters])
  const groupSig = useMemo(() => groups.map((g) => g.key).join('|'), [groups])
  useEffect(() => {
    const autoOpenAll = query.trim() !== '' || filterMode !== 'all'
    setOpenVolumes((prev) => {
      const next: Record<string, boolean> = {}
      groups.forEach((g, idx) => {
        if (autoOpenAll) next[g.key] = true
        else next[g.key] = prev[g.key]  -  idx === 0
      })
      return next
    })
  }, [groupSig, query, filterMode])

  function setAllVolumes(open: boolean) {
    const next: Record<string, boolean> = {}
    groups.forEach((g) => (next[g.key] = open))
    setOpenVolumes(next)
  }

  function scrollToVolume(key: string) {
    setOpenVolumes((prev) => ({ ...prev, [key]: true }))
    const el = document.getElementById(`vol-${key}`)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function onAddChapter() {
    if (!bookId) return
    if (!newTitle.trim()) return
    setBusy(true)
    setErr(null)
    try {
      await api.createChapter(bookId, {
        title: newTitle.trim(),
        volume_number: newVol.trim() ? Number(newVol) : null,
        chapter_number: newChapterNumber.trim() ? Number(newChapterNumber) : null,
        part: newPart.trim() ? Number(newPart) : null,
        raw_text: newRaw.trim() ? newRaw : null,
      })
      setNewTitle('')
      setNewVol('')
      setNewChapterNumber('')
      setNewPart('')
      setNewRaw('')
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  if (!bookId) return <div className="card">Missing book id</div>

  return (
    <div className="row">
      <div className="card" style={{ flex: '1 1 420px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>{book?.title || 'Loading...'}</h2>
            <div className="small muted">
              id: <code>{bookId}</code>
              {book?.source?.provider ? <span className="badge">{String(book.source.provider)}</span> : null}
            </div>

            <div className="small muted" style={{ marginTop: 10 }}>
              <span className="badge">{stats.total} chapters</span>
              <span className="badge">{stats.raw} raw</span>
              <span className="badge">{stats.piped} pipeline</span>
              {stats.needsRaw ? <span className="badge">{stats.needsRaw} need raw</span> : null}
              {stats.needsPipeline ? <span className="badge">{stats.needsPipeline} need pipeline</span> : null}
            </div>
          </div>

          <div>
            <Link to="/" className="btn secondary">
              Back
            </Link>
          </div>
        </div>

        {err && (
          <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 12 }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        )}

        <div style={{ marginTop: 12 }} />

        <details className="simple">
          <summary>Book details</summary>

          {book?.metadata?.categories?.length ? (
            <div style={{ marginTop: 12 }}>
              <strong>Categories:</strong>{' '}
              {(book.metadata.categories as string[]).map((c) => (
                <span key={c} className="badge">
                  {c}
                </span>
              ))}
            </div>
          ) : (
            <p className="small muted" style={{ marginTop: 10 }}>
              No categories.
            </p>
          )}

          {book?.metadata?.synopsis ? (
            <div style={{ marginTop: 12 }}>
              <strong>Synopsis</strong>
              <pre style={{ whiteSpace: 'pre-wrap' }}>{book.metadata.synopsis}</pre>
            </div>
          ) : null}
        </details>

        <div style={{ marginTop: 12 }} />

        <details className="simple">
          <summary>Character bible</summary>

          {bibleErr || voiceErr ? (
            <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 10 }}>
              <strong>Error</strong>
              <div className="small">{bibleErr || voiceErr}</div>
            </div>
          ) : null}

          <div className="small muted" style={{ marginTop: 10 }}>
            {bible?.personas?.length || bible?.characters?.length ? (
              <>
                {(bible.personas?.length || bible.characters?.length || 0)} personas, {bible.entities?.length || 0}{' '}
                entities, {voiceRegistry?.voices?.length || 0} voice profiles
              </>
            ) : (
              <>No personas configured yet.</>
            )}
          </div>

          {bible?.personas?.length || bible?.characters?.length ? (
            <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
              {(bible.personas || bible.characters || []).map((ch, idx) => (
                <div key={`${idx}-${ch?.name || ch?.id || 'persona'}`} className="small">
                  <strong>{ch?.display_name || ch?.name || ch?.id || 'Unnamed'}</strong>
                  {ch?.entity_id ? <span className="badge">{ch.entity_id}</span> : <span className="badge">no entity</span>}
                  {ch?.voice_id ? <span className="badge">{ch.voice_id}</span> : <span className="badge">no voice</span>}
                </div>
              ))}
            </div>
          ) : null}

          <div style={{ marginTop: 12 }}>
            <button className="secondary sm" onClick={() => setBibleOpen(true)}>
              Manage character bible
            </button>
          </div>
        </details>

        <div style={{ marginTop: 12 }} />

        <details className="simple">
          <summary>Add a chapter</summary>

          <p className="small muted" style={{ marginTop: 10 }}>
            Import creates stubs. Paste a chapter's text here (or on the chapter page) when you have it.
          </p>

          <div className="row">
            <div style={{ flex: 1, minWidth: 240 }}>
              <label>Title</label>
              <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Chapter 1: ..." />
            </div>
            <div style={{ width: 120 }}>
              <label>Volume</label>
              <input value={newVol} onChange={(e) => setNewVol(e.target.value)} placeholder="1" />
            </div>
            <div style={{ width: 140 }}>
              <label>Chapter #</label>
              <input
                value={newChapterNumber}
                onChange={(e) => setNewChapterNumber(e.target.value)}
                placeholder="1"
              />
            </div>
            <div style={{ width: 120 }}>
              <label>Part</label>
              <input value={newPart} onChange={(e) => setNewPart(e.target.value)} placeholder="2" />
            </div>
          </div>

          <div style={{ marginTop: 8 }}>
            <label>Raw text (optional)</label>
            <textarea
              value={newRaw}
              onChange={(e) => setNewRaw(e.target.value)}
              rows={6}
              placeholder="Paste chapter text here..."
            />
          </div>

          <div style={{ marginTop: 8 }}>
            <button onClick={onAddChapter} disabled={busy || !newTitle.trim()}>
              {busy ? 'Adding...' : 'Add chapter'}
            </button>
          </div>
        </details>
      </div>

      <CharacterBiblePanel
        open={bibleOpen}
        bookId={bookId}
        onClose={() => setBibleOpen(false)}
        onLoaded={(next) => {
          setBible(next)
          setBibleErr(null)
        }}
        onSaved={(next) => {
          setBible(next)
          setBibleErr(null)
          refresh()
        }}
      />

      <div className="card" style={{ flex: '1 1 600px' }}>
        <div className="toolbar">
          <div className="row" style={{ alignItems: 'center' }}>
            <div style={{ flex: '1 1 260px', minWidth: 220 }}>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chapters..." />
              <div className="small muted" style={{ marginTop: 6 }}>
                showing {filteredChapters.length} / {chapters.length}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className={filterMode === 'all' ? '' : 'secondary'} onClick={() => setFilterMode('all')}>
                All
              </button>
              <button
                className={filterMode === 'needs_raw' ? '' : 'secondary'}
                onClick={() => setFilterMode('needs_raw')}
              >
                Needs raw
              </button>
              <button
                className={filterMode === 'needs_pipeline' ? '' : 'secondary'}
                onClick={() => setFilterMode('needs_pipeline')}
              >
                Needs pipeline
              </button>
              <button className={filterMode === 'done' ? '' : 'secondary'} onClick={() => setFilterMode('done')}>
                Done
              </button>
            </div>

            <div style={{ width: 220, minWidth: 180 }}>
              <select
                value={jumpTo}
                onChange={(e) => {
                  const key = e.target.value
                  setJumpTo(key)
                  if (key) scrollToVolume(key)
                }}
              >
                <option value="">Jump to volume...</option>
                {groups.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.label}
                  </option>
                ))}
              </select>

              <div className="row" style={{ marginTop: 8, gap: 8 }}>
                <button className="secondary sm" onClick={() => setAllVolumes(true)} disabled={groups.length === 0}>
                  Expand all
                </button>
                <button className="secondary sm" onClick={() => setAllVolumes(false)} disabled={groups.length === 0}>
                  Collapse all
                </button>
              </div>
            </div>
          </div>
        </div>

        <h2 style={{ marginTop: 0 }}>Chapters</h2>

        {groups.length === 0 ? (
          <p className="muted">No chapters match your current filter.</p>
        ) : (
          groups.map((g) => {
            const rawCount = g.chapters.filter((c) => c.has_raw).length
            const pipedCount = g.chapters.filter((c) => hasPipeline(c)).length

            return (
              <details
                key={g.key}
                className="volume"
                open={Boolean(openVolumes[g.key])}
                onToggle={(e) => {
                  const el = e.currentTarget as HTMLDetailsElement
                  setOpenVolumes((prev) => ({ ...prev, [g.key]: el.open }))
                }}
              >
                <summary className="volumeSummary" id={`vol-${g.key}`}>
                  <span>{g.label}</span>
                  <span className="small muted">
                    {g.chapters.length} ch - {rawCount} raw - {pipedCount} pipeline
                  </span>
                </summary>

                <div>
                  {g.chapters.map((ch) => (
                    <div key={ch.id} className="chapterRow">
                      <div style={{ flex: 1 }}>
                        <div className="title">
                          <Link
                            to={`/books/${bookId}/chapters/${ch.id}`}
                            onClick={(e) => openInNewTabIfRequested(e, `/books/${bookId}/chapters/${ch.id}`)}
                            onAuxClick={(e) => openInNewTabIfRequested(e, `/books/${bookId}/chapters/${ch.id}`)}
                          >
                            {ch.title}
                          </Link>
                        </div>
                        <div className="small muted" style={{ marginTop: 6 }}>
                          {ch.has_raw ? <span className="badge">raw</span> : <span className="badge">stub</span>}
                          {ch.pipeline?.last_run_at ? <span className="badge">pipeline</span> : null}
                          {ch.pipeline?.llm?.last_run_at ? <span className="badge">llm</span> : null}
                          {ch.unlock_on ? <span className="badge">unlock {ch.unlock_on}</span> : null}
                        </div>
                      </div>

                      <div>
                        <Link
                          to={`/books/${bookId}/chapters/${ch.id}`}
                          className="btn secondary sm"
                          onClick={(e) => openInNewTabIfRequested(e, `/books/${bookId}/chapters/${ch.id}`)}
                          onAuxClick={(e) => openInNewTabIfRequested(e, `/books/${bookId}/chapters/${ch.id}`)}
                        >
                          Open
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )
          })
        )}
      </div>
    </div>
  )
}
