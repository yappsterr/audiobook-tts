import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'

type ManualIndex = {
  id: string
  provider?: string | null
  mode?: string | null
  captured_at?: string | null
  book_title?: string | null
}

export default function ImportPage() {
  const [indexes, setIndexes] = useState<ManualIndex[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [uploadBusy, setUploadBusy] = useState(false)
  const navigate = useNavigate()

  async function refresh() {
    setErr(null)
    try {
      setIndexes(await api.listManualIndexes())
    } catch (e: any) {
      setErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function importFile(id: string) {
    setBusyId(id)
    setErr(null)
    try {
      const res = await api.importManualIndexFile(id)
      navigate(`/books/${res.book_id}`)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setBusyId(null)
    }
  }

  async function onUploadFile(file: File | null) {
    if (!file) return
    setUploadBusy(true)
    setErr(null)
    try {
      const text = await file.text()
      const obj = JSON.parse(text)
      const res = await api.importManualIndexBody(obj)
      navigate(`/books/${res.book_id}`)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setUploadBusy(false)
    }
  }

  return (
    <div className="row">
      <div className="card" style={{ flex: '1 1 520px' }}>
        <h2>Import (manual MVP)</h2>
        <p className="small muted">
          Because Re:Library blocks non-browser HTTP clients (403), this MVP only supports importing <strong>manual index JSON</strong>.
        </p>

        {err && (
          <div className="card" style={{ borderColor: '#7a1f1f' }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        )}

        <h3 style={{ marginTop: 16 }}>Local index files</h3>
        {indexes.length === 0 ? (
          <p className="muted">
            No index files found. Put your own JSON files in <code>imports/relibrary</code>.
          </p>
        ) : (
          <div className="row" style={{ flexDirection: 'column' }}>
            {indexes.map((idx) => (
              <div key={idx.id} className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{idx.book_title || idx.id}</div>
                    <div className="small muted">
                      file: <code>{idx.id}</code>
                      {idx.captured_at ? <span className="badge">captured {idx.captured_at}</span> : null}
                    </div>
                  </div>
                  <div>
                    <button onClick={() => importFile(idx.id)} disabled={busyId === idx.id}>
                      {busyId === idx.id ? 'Importing…' : 'Import'}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <hr />

        <h3>Upload an index JSON</h3>
        <p className="small muted">
          You can generate these JSON files yourself and import them directly without committing them to the repo.
        </p>

        <input
          type="file"
          accept=".json,application/json"
          disabled={uploadBusy}
          onChange={(e) => onUploadFile(e.target.files?.[0] || null)}
        />
      </div>

      <div className="card" style={{ flex: '1 1 360px' }}>
        <h2>Re:Library importer</h2>
        <p className="muted">
          <strong>Under construction.</strong>
        </p>
        <p className="small muted">
          This project intentionally does <em>not</em> attempt to bypass Re:Library bot protection. If Re:Library adds an API (or
          whitelists your IP / user-agent), we can re-enable URL importing.
        </p>

        <hr />

        <h3>Where to put index files?</h3>
        <p className="small muted">
          Put manual index JSON files in:
        </p>
        <pre>imports/relibrary</pre>

        <p className="small muted">
          This repo does not ship example book data. Add your own local index files there when you want to import them.
        </p>

        <p className="small muted">
          After importing, go to <Link to="/">Library</Link> to open the book.
        </p>
      </div>
    </div>
  )
}
