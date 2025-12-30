import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, BookOverview } from '../api'

function fmtIso(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString()
}

export default function LibraryPage() {
  const [books, setBooks] = useState<BookOverview[]>([])
  const [title, setTitle] = useState('')
  const [query, setQuery] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function refresh() {
    setErr(null)
    try {
      setBooks(await api.listBooksOverview())
    } catch (e: any) {
      setErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function onCreate() {
    if (!title.trim()) return
    setBusy(true)
    setErr(null)
    try {
      await api.createBook(title.trim())
      setTitle('')
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return books
    return books.filter((b) => {
      const provider = b.source?.provider ? String(b.source.provider) : ''
      const hay = `${b.title} ${provider}`.toLowerCase()
      return hay.includes(q)
    })
  }, [books, query])

  return (
    <div className="row">
      <div className="card" style={{ flex: '1 1 640px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Your library</h2>
            <p className="small muted" style={{ marginTop: 6 }}>
              Stored locally in <code>data/</code>. Sorted by recent activity.
            </p>
          </div>
          <div>
            <Link to="/import">
              <button className="secondary">Import…</button>
            </Link>
          </div>
        </div>

        {err && (
          <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 12 }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        )}

        <div className="row" style={{ marginTop: 12 }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <label>Search</label>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title / provider…"
            />
          </div>
          <div style={{ flex: 2, minWidth: 260 }}>
            <label>New book title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Pupil of the Wiseman"
            />
          </div>
          <div style={{ paddingTop: 18 }}>
            <button onClick={onCreate} disabled={busy || !title.trim()}>
              {busy ? 'Creating…' : 'Create'}
            </button>
          </div>
        </div>

        <hr />

        {filtered.length === 0 ? (
          <p className="muted">No books match your search.</p>
        ) : (
          <div className="grid">
            {filtered.map((b) => {
              const total = b.stats?.chapters ?? 0
              const raw = b.stats?.raw ?? 0
              const piped = b.stats?.pipeline ?? 0

              return (
                <div key={b.id} className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, marginBottom: 6 }}>{b.title}</div>

                      <div className="small muted">
                        source:{' '}
                        {b.source?.provider ? (
                          <code>{String(b.source.provider)}</code>
                        ) : (
                          <span className="muted">manual</span>
                        )}
                      </div>

                      <div className="small muted" style={{ marginTop: 6 }}>
                        {total ? (
                          <>
                            <span className="badge">{total} chapters</span>
                            <span className="badge">{raw} raw</span>
                            <span className="badge">{piped} pipeline</span>
                          </>
                        ) : (
                          <span className="badge">no chapters</span>
                        )}
                      </div>

                      <div className="small muted" style={{ marginTop: 8 }}>
                        updated: <span>{fmtIso(b.updated_at)}</span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <Link to={`/books/${b.id}`}>
                        <button>Open</button>
                      </Link>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="card" style={{ flex: '1 1 320px' }}>
        <h2>Quick tips</h2>
        <ul>
          <li>
            Use <Link to="/import">Import</Link> to load a manual index JSON.
          </li>
          <li>In a book, use the volume dropdowns + “Jump to volume” to avoid scrolling.</li>
          <li>
            In chapter rows: <span className="badge">stub</span> means no raw text yet.
          </li>
        </ul>
      </div>
    </div>
  )
}
