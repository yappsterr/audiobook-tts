import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, BookOverview } from '../api'

function safeJsonParse(s: string): { ok: true; value: any } | { ok: false; err: string } {
  try {
    return { ok: true, value: JSON.parse(s) }
  } catch (e: any) {
    return { ok: false, err: e?.message || String(e) }
  }
}

export default function LibraryPage() {
  const nav = useNavigate()
  const [sp, setSp] = useSearchParams()

  const [books, setBooks] = useState<BookOverview[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  // Create book modal
  const [createOpen, setCreateOpen] = useState(false)
  const [createTitle, setCreateTitle] = useState('')
  const [createBusy, setCreateBusy] = useState(false)
  const [createErr, setCreateErr] = useState<string | null>(null)

  // Import book modal
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)

  async function refresh() {
    setBusy(true)
    setErr(null)
    try {
      const data = await api.listBooksOverview()
      setBooks(data)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-open import modal if /books?import=1
  useEffect(() => {
    const want = sp.get('import')
    if (want === '1') {
      setImportErr(null)
      setImportOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp])

  function closeImportModal() {
    setImportOpen(false)
    setImportText('')
    setImportErr(null)

    // remove ?import=1 so it doesn't reopen on refresh
    const next = new URLSearchParams(sp)
    next.delete('import')
    setSp(next, { replace: true })
  }

  async function createBook() {
    const title = createTitle.trim()
    if (!title) return

    setCreateBusy(true)
    setCreateErr(null)
    try {
      const b = await api.createBook(title)
      setCreateOpen(false)
      setCreateTitle('')
      await refresh()
      nav(`/books/${b.id}`)
    } catch (e: any) {
      setCreateErr(e?.message || String(e))
    } finally {
      setCreateBusy(false)
    }
  }

  async function importBook() {
    const txt = importText.trim()
    if (!txt) return

    setImportBusy(true)
    setImportErr(null)

    const parsed = safeJsonParse(txt)
    if (!parsed.ok) {
      setImportErr(`Invalid JSON: ${parsed.err}`)
      setImportBusy(false)
      return
    }

    try {
      const res = await api.importManualIndexBody(parsed.value)
      closeImportModal()
      await refresh()
      nav(`/books/${res.book_id}`)
    } catch (e: any) {
      setImportErr(e?.message || String(e))
    } finally {
      setImportBusy(false)
    }
  }

  const sortedBooks = useMemo(() => {
    const out = [...books]
    out.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    return out
  }, [books])

  return (
    <div
      style={{
        width: '100vw',
        marginLeft: 'calc(50% - 50vw)',
        padding: 14,
        boxSizing: 'border-box',
        minHeight: '100vh',
      }}
    >
      <div style={{ maxWidth: 1100, margin: '0 auto' }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div>
            <h1 style={{ margin: 0 }}>Library</h1>
            <div className="small muted" style={{ marginTop: 6 }}>
              Books: <span className="badge">{books.length}</span>
              {busy ? <span className="badge">loading…</span> : null}
            </div>
          </div>

          <div className="row" style={{ gap: 10 }}>
            <Link to="/">
              <button className="secondary">Home</button>
            </Link>

            <button className="secondary" onClick={() => setCreateOpen(true)}>
              New book
            </button>

            <button onClick={() => setImportOpen(true)}>Import book</button>
          </div>
        </div>

        {err ? (
          <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 12 }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        ) : null}

        <div style={{ marginTop: 14 }}>
          {sortedBooks.length === 0 ? (
            <div className="card">
              <p className="muted" style={{ margin: 0 }}>
                No books yet. Click <strong>New book</strong> or <strong>Import book</strong>.
              </p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 12 }}>
              {sortedBooks.map((b) => (
                <div key={b.id} className="card">
                  <div style={{ padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                      <div style={{ minWidth: 0 }}>
                        <h3 style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {b.title}
                        </h3>
                        <div className="small muted" style={{ marginTop: 6 }}>
                          <code>{b.id}</code>
                        </div>

                        <div className="small muted" style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {b.stats?.chapters != null ? <span className="badge">{b.stats.chapters} chapters</span> : null}
                          {b.stats?.raw != null ? <span className="badge">{b.stats.raw} raw</span> : null}
                          {b.stats?.pipeline != null ? <span className="badge">{b.stats.pipeline} piped</span> : null}
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <Link to={`/books/${b.id}`}>
                          <button style={{ width: 120 }}>Open</button>
                        </Link>
                      </div>
                    </div>

                    <div className="small muted" style={{ marginTop: 10 }}>
                      Updated: <code>{b.updated_at}</code>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
          <button className="secondary" onClick={refresh} disabled={busy}>
            Refresh
          </button>
        </div>
      </div>

      {/* CREATE BOOK MODAL */}
      {createOpen ? (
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
            if (!createBusy) setCreateOpen(false)
          }}
        >
          <div className="card" style={{ width: 'min(720px, 96vw)', padding: 12 }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>New book</h3>
              <button className="secondary sm" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                Close
              </button>
            </div>

            {createErr ? (
              <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 10 }}>
                <strong>Error</strong>
                <div className="small">{createErr}</div>
              </div>
            ) : null}

            <div style={{ marginTop: 12 }}>
              <label className="small muted">Title</label>
              <input
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="Book title…"
                style={{ width: '100%', marginTop: 6 }}
                disabled={createBusy}
              />
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12, gap: 10 }}>
              <button className="secondary" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                Cancel
              </button>
              <button onClick={createBook} disabled={createBusy || !createTitle.trim()}>
                {createBusy ? 'Creating…' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* IMPORT BOOK MODAL */}
      {importOpen ? (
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
            if (!importBusy) closeImportModal()
          }}
        >
          <div
            className="card"
            style={{ width: 'min(980px, 96vw)', maxHeight: '88vh', overflow: 'auto', padding: 12 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>Import book</h3>
              <button className="secondary sm" onClick={closeImportModal} disabled={importBusy}>
                Close
              </button>
            </div>

            <p className="small muted" style={{ marginTop: 8 }}>
              Paste the <strong>manual index JSON</strong> to create a book + chapters.
            </p>

            {importErr ? (
              <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 10 }}>
                <strong>Error</strong>
                <div className="small">{importErr}</div>
              </div>
            ) : null}

            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={12}
              placeholder='Paste manual index JSON here (the generator output)…'
              style={{ width: '100%', marginTop: 10, minHeight: 260 }}
              disabled={importBusy}
            />

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12, gap: 10 }}>
              <button className="secondary" onClick={closeImportModal} disabled={importBusy}>
                Cancel
              </button>
              <button onClick={importBook} disabled={importBusy || !importText.trim()}>
                {importBusy ? 'Importing…' : 'Import'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
