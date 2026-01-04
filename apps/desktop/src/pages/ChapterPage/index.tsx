import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useParams } from 'react-router-dom'
import { api, Chapter } from '../../api'

import {
  DOC_LIVE_TRACE,
  DOC_RAW,
  type DocOption,
  type ImportMode,
  type PerformancePlan,
  type PlanSegment,
  type TextSegment,
} from './types'

import {
  copyTextToClipboard,
  extractLiveSegmentObjectSnippet,
  inferPartialPlanFromSnippet,
  parseLastTraceEvent,
  tryExtractSegmentObjectsFromStream,
  type StreamParseState,
} from './utils'

import { useResizableColumns, HANDLE_W } from './useResizableColumns'
import { FloatingHeader, TopRightControls, LeftPane, ReaderPane, AttributesPane, ImportChapterModal } from './components'

export default function ChapterPage() {
  const { bookId, chapterId } = useParams()

  const [chapter, setChapter] = useState<Chapter | null>(null)
  const [artifacts, setArtifacts] = useState<string[]>([])

  const [raw, setRaw] = useState<string>('')
  const [rawDirty, setRawDirty] = useState(false)

  const [selectedDoc, setSelectedDoc] = useState<string>(DOC_RAW)
  const [artifactContent, setArtifactContent] = useState<any>(null)

  const [segments, setSegments] = useState<TextSegment[]>([])
  const [plan, setPlan] = useState<PerformancePlan | null>(null)

  const [activeSegId, setActiveSegId] = useState<string>('')

  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pipelineBusy, setPipelineBusy] = useState(false)
  const [analyzeBusy, setAnalyzeBusy] = useState(false)
  const [artifactBusy, setArtifactBusy] = useState(false)

  // Import chapter modal
  const [importOpen, setImportOpen] = useState(false)
  const [importMode, setImportMode] = useState<ImportMode>('raw')
  const [importText, setImportText] = useState<string>('')
  const [importAfterPipeline, setImportAfterPipeline] = useState(true)
  const [importAfterAnalyze, setImportAfterAnalyze] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)

  // Live LLM trace (SSE)
  const [llmTraceLines, setLlmTraceLines] = useState<string[]>([])
  const [llmProgress, setLlmProgress] = useState<string>('idle')
  const [llmTraceErr, setLlmTraceErr] = useState<string | null>(null)

  // Live streamed output (current chunk)
  const [llmLiveOutput, setLlmLiveOutput] = useState<string>('')

  // Auto-follow toggle
  const [autoFollow, setAutoFollow] = useState(true)
  const autoFollowRef = useRef(autoFollow)
  useEffect(() => {
    autoFollowRef.current = autoFollow
  }, [autoFollow])

  // Cursor = segment currently being written by the LLM
  const [llmCursorSegId, setLlmCursorSegId] = useState<string | null>(null)

  // Live snippet + best-effort partial parse for the CURRENT segment being written
  const [llmLiveSegId, setLlmLiveSegId] = useState<string | null>(null)
  const [llmLiveSegJson, setLlmLiveSegJson] = useState<string>('') // may be incomplete JSON
  const [llmLiveSegPartial, setLlmLiveSegPartial] = useState<PlanSegment | null>(null)

  // Parsed COMPLETE segment objects coming from the stream
  const [streamPlanById, setStreamPlanById] = useState<Record<string, PlanSegment>>({})

  // Copy feedback
  const [copyMsg, setCopyMsg] = useState<string>('')
  const copyTimerRef = useRef<number | null>(null)

  const esRef = useRef<EventSource | null>(null)

  // Buffer for streamed JSON (current chunk)
  const llmLiveBufRef = useRef<string>('')

  // Parse state for extracting objects from `"segments":[...]`
  const streamParseStateRef = useRef<StreamParseState>({ arrayStart: null, pos: 0 })
  const extractedIdsRef = useRef<Set<string>>(new Set())

  // Reader scroll only
  const readerScrollRef = useRef<HTMLDivElement | null>(null)
  const lastSelectCauseRef = useRef<'user' | 'llm'>('user')

  const { splitRef, leftW, rightW, startDrag } = useResizableColumns()

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  function selectSegment(id: string, cause: 'user' | 'llm') {
    lastSelectCauseRef.current = cause
    setActiveSegId(id)
  }

  function scrollReaderToSegment(segId: string, behavior: ScrollBehavior) {
    const container = readerScrollRef.current
    if (!container) return
    const el = document.getElementById(`seg-block-${segId}`)
    if (!el) return

    const cRect = container.getBoundingClientRect()
    const eRect = el.getBoundingClientRect()

    const targetTop = eRect.top - cRect.top + container.scrollTop
    const offset = Math.max(20, cRect.height * 0.25)
    const nextTop = Math.max(0, targetTop - offset)

    container.scrollTo({ top: nextTop, behavior })
  }

  useEffect(() => {
    if (!activeSegId) return
    const behavior: ScrollBehavior = lastSelectCauseRef.current === 'user' ? 'smooth' : 'auto'
    requestAnimationFrame(() => scrollReaderToSegment(activeSegId, behavior))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSegId])

  const planById = useMemo(() => {
    const out: Record<string, PlanSegment> = {}
    for (const s of plan?.segments || []) out[s.id] = s
    return out
  }, [plan])

  const activeIndex = useMemo(() => {
    if (!activeSegId) return -1
    return segments.findIndex((s) => s.id === activeSegId)
  }, [segments, activeSegId])

  const cursorIndex = useMemo(() => {
    if (!llmCursorSegId) return -1
    return segments.findIndex((s) => s.id === llmCursorSegId)
  }, [segments, llmCursorSegId])

  const activeTextSeg = useMemo(() => {
    return segments.find((s) => s.id === activeSegId) || null
  }, [segments, activeSegId])

  // ✅ Prefer: complete stream object → live partial (if current) → final persisted plan
  const activePlanSource = useMemo(() => {
    if (!activeSegId) return null
    if (streamPlanById[activeSegId]) return 'stream'
    if (analyzeBusy && llmLiveSegId === activeSegId) return 'live'
    if (planById[activeSegId]) return 'final'
    return null
  }, [activeSegId, streamPlanById, planById, analyzeBusy, llmLiveSegId])

  const activePlanSeg = useMemo(() => {
    if (!activeSegId) return null
    return (
      streamPlanById[activeSegId] ||
      (analyzeBusy && llmLiveSegId === activeSegId ? llmLiveSegPartial : null) ||
      planById[activeSegId] ||
      null
    )
  }, [activeSegId, streamPlanById, planById, analyzeBusy, llmLiveSegId, llmLiveSegPartial])

  // ✅ Raw JSON panel should show the live (possibly incomplete) snippet while the LLM is writing this segment
  const activePlanSegJson = useMemo(() => {
    if (!activeSegId) return null

    if (analyzeBusy && llmLiveSegId === activeSegId && llmLiveSegJson) {
      return llmLiveSegJson
    }

    if (!activePlanSeg) return null
    try {
      return JSON.stringify(activePlanSeg, null, 2)
    } catch {
      return String(activePlanSeg)
    }
  }, [activeSegId, analyzeBusy, llmLiveSegId, llmLiveSegJson, activePlanSeg])

  const prettyTrace = useMemo(() => llmTraceLines.join('\n'), [llmTraceLines])

  const canJumpToCursor = useMemo(() => {
    if (autoFollow) return false
    if (!llmCursorSegId) return false
    return segments.some((s) => s.id === llmCursorSegId)
  }, [autoFollow, llmCursorSegId, segments])

  const minimap = useMemo(() => {
    const total = segments.length
    if (!total) return null
    const denom = Math.max(1, total - 1)
    const activePct = activeIndex >= 0 ? (activeIndex / denom) * 100 : 0
    const cursorPct = cursorIndex >= 0 ? (cursorIndex / denom) * 100 : null
    return { total, activePct, cursorPct }
  }, [segments.length, activeIndex, cursorIndex])

  const docOptions = useMemo((): DocOption[] => {
    const opts: DocOption[] = [
      { key: DOC_RAW, label: 'raw.txt (editor)' },
      { key: DOC_LIVE_TRACE, label: 'llm_trace (live)' },
    ]

    const real = [...artifacts].filter((a) => a && a !== 'chapter.json')
    const filtered = real.filter((a) => a !== 'raw.txt')
    filtered.sort((a, b) => a.localeCompare(b))

    for (const a of filtered) opts.push({ key: a, label: a })
    return opts
  }, [artifacts])

  async function loadArtifact(name: string) {
    if (!bookId || !chapterId || !name) return
    setArtifactBusy(true)
    setErr(null)
    try {
      const data = await api.getArtifact(bookId, chapterId, name)
      setArtifactContent(data)
    } catch (e: any) {
      setErr(e?.message || String(e))
      setArtifactContent(null)
    } finally {
      setArtifactBusy(false)
    }
  }

  async function fetchLlmTraceOnce() {
    if (!bookId || !chapterId) return
    try {
      const txt = await api.getArtifact(bookId, chapterId, 'llm_trace.jsonl')
      if (typeof txt === 'string') {
        const lines = txt.split('\n').map((l) => l.trim()).filter(Boolean)
        setLlmTraceLines(lines.slice(-800))
        const parsed = parseLastTraceEvent(txt)
        setLlmProgress(parsed.label)
        setLlmTraceErr(null)
      }
    } catch (e: any) {
      setLlmTraceErr(e?.message || String(e))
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

      if (a.artifacts.includes('raw.txt') && !rawDirty) {
        const txt = await api.getArtifact(bookId, chapterId, 'raw.txt')
        setRaw(txt)
      }

      if (a.artifacts.includes('segments.json')) {
        try {
          const segs = await api.getArtifact(bookId, chapterId, 'segments.json')
          if (Array.isArray(segs)) setSegments(segs as TextSegment[])
          else setSegments([])
        } catch {
          setSegments([])
        }
      } else {
        setSegments([])
      }

      if (a.artifacts.includes('performance_plan.json')) {
        try {
          const p = await api.getArtifact(bookId, chapterId, 'performance_plan.json')
          if (p && typeof p === 'object' && Array.isArray((p as any).segments)) setPlan(p as PerformancePlan)
          else setPlan(null)
        } catch {
          setPlan(null)
        }
      } else {
        setPlan(null)
      }

      if (selectedDoc !== DOC_RAW && selectedDoc !== DOC_LIVE_TRACE) {
        if (a.artifacts.includes(selectedDoc)) {
          await loadArtifact(selectedDoc)
        } else {
          setSelectedDoc(DOC_RAW)
          setArtifactContent(null)
        }
      }
    } catch (e: any) {
      setErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, chapterId])

  useEffect(() => {
    if (!bookId || !chapterId) return
    if (selectedDoc === DOC_RAW || selectedDoc === DOC_LIVE_TRACE) {
      setArtifactContent(null)
      return
    }
    loadArtifact(selectedDoc)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDoc])

  useEffect(() => {
    if (!segments.length) return
    if (activeSegId && segments.some((s) => s.id === activeSegId)) return
    selectSegment(segments[0]!.id, 'user')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments])

  // SSE while analyzing
  useEffect(() => {
    if (!bookId || !chapterId) return

    if (!analyzeBusy) {
      if (esRef.current) {
        esRef.current.close()
        esRef.current = null
      }
      return
    }

    setLlmTraceErr(null)
    setLlmTraceLines([])
    setLlmLiveOutput('')
    setLlmProgress('starting…')

    setLlmCursorSegId(null)
    setLlmLiveSegId(null)
    setLlmLiveSegJson('')
    setLlmLiveSegPartial(null)

    setStreamPlanById({})
    extractedIdsRef.current = new Set()
    llmLiveBufRef.current = ''
    streamParseStateRef.current = { arrayStart: null, pos: 0 }

    const url = api.analyzeStreamUrl(bookId, chapterId)
    const es = new EventSource(url)
    esRef.current = es

    es.onmessage = (ev) => {
      const line = (ev.data || '').toString().trim()
      if (!line) return

      setLlmTraceLines((prev) => {
        const next = [...prev, line]
        if (next.length > 900) next.splice(0, next.length - 900)
        return next
      })

      try {
        const obj = JSON.parse(line)
        const evt = obj?.event ?? 'event'
        const chunk = obj?.chunk ? ` (${obj.chunk})` : ''
        setLlmProgress(`${evt}${chunk}`)

        if (evt === 'chunk_start' || evt === 'chunk_request') {
          llmLiveBufRef.current = ''
          streamParseStateRef.current = { arrayStart: null, pos: 0 }
          setLlmLiveOutput('')

          setLlmCursorSegId(null)
          setLlmLiveSegId(null)
          setLlmLiveSegJson('')
          setLlmLiveSegPartial(null)
          return
        }

        if (evt === 'llm_delta') {
          const delta = String(obj?.delta ?? '')
          if (!delta) return

          llmLiveBufRef.current = (llmLiveBufRef.current + delta).slice(-70000)

          setLlmLiveOutput((prev) => {
            const next = prev + delta
            return next.length > 25000 ? next.slice(-25000) : next
          })

          // ✅ Identify the segment object currently being written + capture its live snippet
          const live = extractLiveSegmentObjectSnippet(llmLiveBufRef.current)
          if (live.segId) {
            setLlmCursorSegId(live.segId)
            setLlmLiveSegId(live.segId)
            setLlmLiveSegJson(live.snippet)
            setLlmLiveSegPartial(inferPartialPlanFromSnippet(live.snippet))

            // ✅ Auto-follow NOW follows the currently-being-written segment
            if (autoFollowRef.current) selectSegment(live.segId, 'llm')
          }

          // Still extract COMPLETE segment objects to populate streamPlanById (stable display for already-finished ones)
          const parsed = tryExtractSegmentObjectsFromStream(llmLiveBufRef.current, streamParseStateRef.current)
          streamParseStateRef.current = parsed.nextState

          if (parsed.extracted.length) {
            const fresh: Record<string, PlanSegment> = {}
            for (const s of parsed.extracted) {
              if (!s?.id) continue
              if (extractedIdsRef.current.has(s.id)) continue
              extractedIdsRef.current.add(s.id)
              fresh[s.id] = s
            }
            if (Object.keys(fresh).length) setStreamPlanById((prev) => ({ ...prev, ...fresh }))
          }
        }
      } catch {
        // ignore
      }
    }

    es.onerror = () => {
      setLlmTraceErr('SSE stream error (will retry automatically)')
    }

    return () => {
      es.close()
      esRef.current = null
    }
  }, [analyzeBusy, bookId, chapterId])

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
      await refresh()
    } finally {
      setAnalyzeBusy(false)
      await fetchLlmTraceOnce()
    }
  }

  function goPrev() {
    if (activeIndex <= 0) return
    selectSegment(segments[activeIndex - 1]!.id, 'user')
  }

  function goNext() {
    if (activeIndex < 0) return
    if (activeIndex >= segments.length - 1) return
    selectSegment(segments[activeIndex + 1]!.id, 'user')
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

  async function copyActiveJson() {
    if (!activePlanSegJson) return
    const ok = await copyTextToClipboard(activePlanSegJson)
    setCopyMsg(ok ? 'Copied JSON ✓' : 'Copy failed')
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopyMsg(''), 1400)
  }

  function jumpToCursor() {
    if (!llmCursorSegId) return
    selectSegment(llmCursorSegId, 'user')
    requestAnimationFrame(() => scrollReaderToSegment(llmCursorSegId, 'smooth'))
  }

  function openImportModal(mode: ImportMode = 'raw') {
    setImportErr(null)
    setImportMode(mode)
    setImportText('')
    setImportAfterPipeline(true)
    setImportAfterAnalyze(false)
    setImportOpen(true)
  }

  async function submitImport() {
    if (!bookId || !chapterId) return
    const txt = importText.trim()
    if (!txt) return

    setImportBusy(true)
    setImportErr(null)
    setErr(null)

    try {
      if (importMode === 'relibrary_html') {
        const res = await api.ingestRelibraryHtml(bookId, chapterId, txt)
        if (res?.raw_text != null) {
          setRaw(res.raw_text)
          setRawDirty(false)
        } else {
          setRawDirty(false)
        }
      } else {
        await api.updateRaw(bookId, chapterId, txt)
        setRaw(txt)
        setRawDirty(false)
      }

      await refresh()

      const needPipeline = importAfterPipeline || importAfterAnalyze
      if (needPipeline) {
        await api.runPipeline(bookId, chapterId)
        await refresh()
      }

      setImportOpen(false)
      setImportText('')

      if (importAfterAnalyze) {
        await analyzeChapter()
      }
    } catch (e: any) {
      const msg = e?.message || String(e)
      setImportErr(msg)
      setErr(msg)
    } finally {
      setImportBusy(false)
    }
  }

  const canAnalyze = useMemo(() => {
    return Boolean(raw.trim()) || segments.length > 0
  }, [raw, segments.length])

  const topbarTitle = useMemo(() => {
    return chapter?.title || 'Loading…'
  }, [chapter?.title])

  const fullBleedStyle: CSSProperties = {
    width: '100vw',
    marginLeft: 'calc(50% - 50vw)',
    padding: 12,
    paddingTop: 72,
    boxSizing: 'border-box',
    height: '100vh',
    overflow: 'hidden',
  }

  const splitterStyle: CSSProperties = {
    width: HANDLE_W,
    cursor: 'col-resize',
    userSelect: 'none',
    touchAction: 'none',
    background: 'rgba(255,255,255,0.06)',
    borderRadius: 10,
  }

  if (!bookId || !chapterId) return <div className="card">Missing params</div>

  return (
    <div style={fullBleedStyle}>
      <FloatingHeader
        topbarTitle={topbarTitle}
        activeSegId={activeSegId}
        activeIndex={activeIndex}
        segmentsLength={segments.length}
        minimap={minimap}
        rightSlot={
          <TopRightControls
            bookId={bookId}
            err={err}
            importBusy={importBusy}
            analyzeBusy={analyzeBusy}
            pipelineBusy={pipelineBusy}
            canAnalyze={canAnalyze}
            raw={raw}
            autoFollow={autoFollow}
            canJumpToCursor={canJumpToCursor}
            onOpenImport={() => openImportModal('raw')}
            onRunPipeline={runPipeline}
            onAnalyze={analyzeChapter}
            onToggleAutoFollow={() => setAutoFollow((v) => !v)}
            onJumpToCursor={jumpToCursor}
          />
        }
      />

      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div
          ref={splitRef}
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            gap: 0,
            overflow: 'hidden',
          }}
        >
          <LeftPane
            width={leftW}
            analyzeBusy={analyzeBusy}
            llmProgress={llmProgress}
            llmTraceErr={llmTraceErr}
            llmLiveOutput={llmLiveOutput}
            docOptions={docOptions}
            selectedDoc={selectedDoc}
            onSelectDoc={setSelectedDoc}
            onRefresh={refresh}
            raw={raw}
            rawDirty={rawDirty}
            onRawChange={(v) => {
              setRaw(v)
              setRawDirty(true)
            }}
            onSaveRaw={saveRaw}
            saveBusy={busy}
            onRunPipeline={runPipeline}
            pipelineBusy={pipelineBusy}
            llmTraceLinesCount={llmTraceLines.length}
            prettyTrace={prettyTrace}
            onFetchTrace={fetchLlmTraceOnce}
            artifactBusy={artifactBusy}
            prettyArtifact={prettyArtifact}
          />

          <div
            style={splitterStyle}
            onPointerDown={(e) => {
              e.preventDefault()
              startDrag('left', e.clientX)
            }}
            title="Drag to resize"
          />

          <ReaderPane
            chapterTitle={chapter?.title || 'Reader'}
            segments={segments}
            activeSegId={activeSegId}
            activeIndex={activeIndex}
            activeTextSeg={activeTextSeg}
            llmCursorSegId={llmCursorSegId}
            streamPlanById={streamPlanById}
            planById={planById}
            onSelectSegment={(id) => selectSegment(id, 'user')}
            onPrev={goPrev}
            onNext={goNext}
            readerScrollRef={readerScrollRef}
          />

          <div
            style={splitterStyle}
            onPointerDown={(e) => {
              e.preventDefault()
              startDrag('right', e.clientX)
            }}
            title="Drag to resize"
          />

          <AttributesPane
            width={rightW}
            activeSegId={activeSegId}
            activeTextSeg={activeTextSeg}
            activePlanSource={activePlanSource}
            activePlanSeg={activePlanSeg}
            activePlanSegJson={activePlanSegJson}
            copyMsg={copyMsg}
            onCopyActiveJson={copyActiveJson}
          />
        </div>
      </div>

      <ImportChapterModal
        open={importOpen}
        busy={importBusy}
        error={importErr}
        mode={importMode}
        text={importText}
        afterPipeline={importAfterPipeline}
        afterAnalyze={importAfterAnalyze}
        onClose={() => {
          if (!importBusy) setImportOpen(false)
        }}
        onSubmit={submitImport}
        onMode={setImportMode}
        onText={setImportText}
        onAfterPipeline={(v) => setImportAfterPipeline(v)}
        onAfterAnalyze={(v) => {
          setImportAfterAnalyze(v)
          if (v) setImportAfterPipeline(true)
        }}
      />
    </div>
  )
}
