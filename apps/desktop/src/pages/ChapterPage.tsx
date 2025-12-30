import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, Chapter } from '../api'

function isJsonArtifact(name: string) {
  return name.toLowerCase().endsWith('.json')
}

export default function ChapterPage() {
  const { bookId, chapterId } = useParams()

  const [chapter, setChapter] = useState<Chapter | null>(null)
  const [artifacts, setArtifacts] = useState<string[]>([])

  const [raw, setRaw] = useState<string>('')
  const [rawDirty, setRawDirty] = useState(false)

  const [selectedArtifact, setSelectedArtifact] = useState<string>('')
  const [artifactContent, setArtifactContent] = useState<any>(null)

  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pipelineBusy, setPipelineBusy] = useState(false)
  const [analyzeBusy, setAnalyzeBusy] = useState(false)
  const [artifactBusy, setArtifactBusy] = useState(false)

  async function loadArtifact(name: string) {
    if (!bookId || !chapterId || !name) return
    setArtifactBusy(true)
    setErr(null)
    try {
      const data = await api.getArtifact(bookId, chapterId, name)
      setArtifactContent(data)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setArtifactBusy(false)
    }
  }

  async function refresh() {
    if (!bookId || !chapterId) return
    setErr(null)
    try {
      const ch = await api.getChapter(bookId, chapterId)
      setChapter(ch)

      const a = await api.listArtifacts(bookId, chapterId)
      setArtifacts(a.artifacts)

      // Load raw.txt if present (but don't clobber unsaved edits)
      if (a.artifacts.includes('raw.txt') && !rawDirty) {
        const txt = await api.getArtifact(bookId, chapterId, 'raw.txt')
        setRaw(txt)
      }

      // Keep current selection if possible; else choose a good default
      const preferred = ['performance_plan.json', 'tts_script.txt', 'annotations.json', 'segments.json', 'normalized.txt', 'raw.txt']
      let next = selectedArtifact && a.artifacts.includes(selectedArtifact) ? selectedArtifact : ''
      if (!next) {
        for (const p of preferred) {
          if (a.artifacts.includes(p)) {
            next = p
            break
          }
        }
      }
      if (!next && a.artifacts.length) next = a.artifacts[0]!

      setSelectedArtifact(next)
      if (next) {
        await loadArtifact(next)
      } else {
        setArtifactContent(null)
      }
    } catch (e: any) {
      setErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, chapterId])

  // When user changes dropdown, fetch that artifact
  useEffect(() => {
    if (!selectedArtifact) return
    loadArtifact(selectedArtifact)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedArtifact])

  async function saveRaw() {
    if (!bookId || !chapterId) return
    setBusy(true)
    setErr(null)
    try {
      await api.updateRaw(bookId, chapterId, raw)
      setRawDirty(false)
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  async function runPipeline() {
    if (!bookId || !chapterId) return
    setPipelineBusy(true)
    setErr(null)
    try {
      await api.runPipeline(bookId, chapterId)
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setPipelineBusy(false)
    }
  }

  async function analyzeChapter() {
    if (!bookId || !chapterId) return
    setAnalyzeBusy(true)
    setErr(null)
    try {
      await api.analyzeChapter(bookId, chapterId)
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setAnalyzeBusy(false)
    }
  }

  const prettyArtifact = useMemo(() => {
    if (artifactContent == null) return null
    if (typeof artifactContent === 'string') return artifactContent
    try {
      return JSON.stringify(artifactContent, null, 2)
    } catch {
      return String(artifactContent)
    }
  }, [artifactContent])

  if (!bookId || !chapterId) return <div className="card">Missing params</div>

  return (
    <div className="row">
      <div className="card" style={{ flex: '1 1 520px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>{chapter?.title || 'Loading…'}</h2>
            <div className="small muted">
              id: <code>{chapterId}</code>
              {chapter?.volume_number != null ? <span className="badge">vol {chapter.volume_number}</span> : null}
              {chapter?.chapter_number != null ? <span className="badge">ch {chapter.chapter_number}</span> : null}
              {chapter?.part != null ? <span className="badge">part {chapter.part}</span> : null}
              {chapter?.unlock_on ? <span className="badge">unlock {chapter.unlock_on}</span> : null}
              {chapter?.pipeline?.llm?.last_run_at ? <span className="badge">llm</span> : null}
            </div>
          </div>
          <div>
            <Link to={`/books/${bookId}`}>
              <button>Back</button>
            </Link>
          </div>
        </div>

        {err && (
          <div className="card" style={{ borderColor: '#7a1f1f', marginTop: 12 }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        )}

        <hr />

        <h3>Raw text</h3>
        <p className="small muted">
          Paste the chapter content here. Then <strong>Save raw</strong> → <strong>Run pipeline</strong> → <strong>Analyze (LLM)</strong>.
        </p>

        <textarea
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value)
            setRawDirty(true)
          }}
          rows={14}
          placeholder="Paste raw chapter text…"
        />

        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={saveRaw} disabled={busy || !raw.trim()}>
            {busy ? 'Saving…' : 'Save raw'}
          </button>
          <button onClick={runPipeline} disabled={pipelineBusy || !raw.trim()}>
            {pipelineBusy ? 'Running…' : 'Run pipeline'}
          </button>
          <button onClick={analyzeChapter} disabled={analyzeBusy}>
            {analyzeBusy ? 'Analyzing…' : 'Analyze (LLM)'}
          </button>
          <a href={api.exportChapterUrl(bookId, chapterId)} style={{ display: 'inline-block' }}>
            <button>Download export zip</button>
          </a>
        </div>

        <hr />

        <h3>Artifacts</h3>
        {artifacts.length === 0 ? (
          <p className="muted">No artifacts yet.</p>
        ) : (
          <>
            <label>Open artifact</label>
            <select
              value={selectedArtifact}
              onChange={(e) => setSelectedArtifact(e.target.value)}
              style={{ width: '100%', marginTop: 6 }}
            >
              {artifacts.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>

            <div className="small muted" style={{ marginTop: 8 }}>
              Tip: after LLM analysis, open <code>performance_plan.json</code>.
            </div>
          </>
        )}
      </div>

      <div className="card" style={{ flex: '1 1 520px' }}>
        <h2>Artifact viewer</h2>

        {artifactBusy ? (
          <p className="muted">Loading…</p>
        ) : !selectedArtifact ? (
          <p className="muted">No artifact selected yet.</p>
        ) : (
          <>
            <div className="small muted" style={{ marginBottom: 8 }}>
              Viewing: <code>{selectedArtifact}</code>
            </div>

            {prettyArtifact == null ? (
              <p className="muted">No content.</p>
            ) : (
              <pre style={{ whiteSpace: 'pre-wrap' }}>{prettyArtifact}</pre>
            )}

            {selectedArtifact && isJsonArtifact(selectedArtifact) ? (
              <div className="small muted">JSON is pretty-printed.</div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
