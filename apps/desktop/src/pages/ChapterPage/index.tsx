import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, Chapter, CharacterBible, type JobRecord } from '../../api'
import { CharacterBiblePanel, type ReviewSummary } from '../../components/CharacterBiblePanel'
import { useNotifications } from '../../components/Notifications'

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

type ParsedSegment = {
  kind?: string
  text?: string
  rows?: Array<Array<string>>
  caption?: string
  src?: string
  alt?: string
  title?: string
  segments?: ParsedSegment[]
}

type SegmentSplitPart = {
  id?: string
  text?: string
  kind_hint?: string | null
  speaker_hint?: string | null
}

type SegmentSplitEntry = {
  id?: string
  parts?: SegmentSplitPart[]
}

type SegmentSplitDoc = {
  version?: string
  segments?: SegmentSplitEntry[]
}

function normalizeSegmentText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/\*\*|__|\*|~~/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isTextMatch(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const minLen = Math.min(a.length, b.length)
  if (minLen < 24) return false
  return a.includes(b) || b.includes(a)
}

function splitParagraphs(text: string): string[] {
  return (text || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
}

function tableSegmentText(seg: ParsedSegment): string {
  const rows = Array.isArray(seg.rows) ? seg.rows : []
  const lines: string[] = []
  if (seg.caption) lines.push(`Table: ${seg.caption}`)
  rows.forEach((row, i) => {
    const cells = Array.isArray(row) ? row.map((c) => String(c || '').trim()).filter(Boolean) : []
    if (!cells.length) return
    if (cells.length === 1) {
      lines.push(cells[0])
    } else {
      lines.push(`Row ${i + 1}: ${cells.join(' ; ')}`)
    }
  })
  return lines.join('\n')
}

type ParsedUnit =
  | { type: 'text'; text: string }
  | { type: 'intermission'; seg: ParsedSegment }

function buildParsedUnits(parsedSegs: ParsedSegment[]): ParsedUnit[] {
  const units: ParsedUnit[] = []
  for (const seg of parsedSegs) {
    const kind = String(seg?.kind || '').toLowerCase()
    if (kind === 'text') {
      const paras = splitParagraphs(seg.text || '')
      for (const p of paras) units.push({ type: 'text', text: p })
      continue
    }
    if (kind === 'table') {
      const t = tableSegmentText(seg)
      if (t.trim()) units.push({ type: 'text', text: t })
      continue
    }
    if (kind === 'intermission' || kind === 'image' || kind === 'img') {
      units.push({ type: 'intermission', seg })
      continue
    }
  }
  return units
}

function findMatchIndex(baseNorms: string[], startIdx: number, needle: string): number {
  if (!needle) return -1
  for (let i = startIdx; i < baseNorms.length; i += 1) {
    if (isTextMatch(baseNorms[i], needle)) return i
  }
  return -1
}

function makeIntermissionSegment(seg: ParsedSegment, idx: number): TextSegment {
  return {
    id: `intermission_${String(idx).padStart(4, '0')}`,
    kind: 'intermission',
    src: seg.src,
    alt: seg.alt,
    title: seg.title,
    caption: seg.caption,
  }
}

function mergeIntermissionSegments(base: TextSegment[], parsed: any): TextSegment[] {
  const parsedSegs = Array.isArray(parsed?.segments) ? (parsed.segments as ParsedSegment[]) : []
  if (!parsedSegs.length) return base

  const units = buildParsedUnits(parsedSegs)
  const intermissions = units.filter((u) => u.type === 'intermission') as Array<{ type: 'intermission'; seg: ParsedSegment }>
  if (!intermissions.length) return base

  const baseNorms = base.map((b) => normalizeSegmentText(b.text || ''))
  const out: TextSegment[] = []
  let intermissionCount = 0
  let baseIdx = 0

  const unitTexts = units.map((u) => (u.type === 'text' ? normalizeSegmentText(u.text) : ''))

  for (let uIdx = 0; uIdx < units.length; uIdx += 1) {
    const unit = units[uIdx]
    if (unit.type !== 'intermission') continue

    let beforeText = ''
    for (let i = uIdx - 1; i >= 0; i -= 1) {
      if (units[i].type === 'text') {
        beforeText = unitTexts[i]
        break
      }
    }

    let afterText = ''
    for (let i = uIdx + 1; i < units.length; i += 1) {
      if (units[i].type === 'text') {
        afterText = unitTexts[i]
        break
      }
    }

    let matchIdx = beforeText ? findMatchIndex(baseNorms, baseIdx, beforeText) : -1
    let insertBefore = false

    if (matchIdx < 0 && afterText) {
      const afterIdx = findMatchIndex(baseNorms, baseIdx, afterText)
      if (afterIdx >= 0) {
        matchIdx = afterIdx
        insertBefore = true
      }
    }

    if (matchIdx < 0) {
      matchIdx = base.length
      insertBefore = true
    }

    if (insertBefore) {
      out.push(...base.slice(baseIdx, matchIdx))
      intermissionCount += 1
      out.push(makeIntermissionSegment(unit.seg, intermissionCount))
      baseIdx = matchIdx
    } else {
      out.push(...base.slice(baseIdx, matchIdx + 1))
      intermissionCount += 1
      out.push(makeIntermissionSegment(unit.seg, intermissionCount))
      baseIdx = matchIdx + 1
    }
  }

  out.push(...base.slice(baseIdx))
  return out
}

function applySegmentSplits(base: TextSegment[], splitDoc: SegmentSplitDoc | null): TextSegment[] {
  const splitEntries = Array.isArray(splitDoc?.segments) ? splitDoc?.segments : []
  if (!splitEntries.length) return base

  const splitMap = new Map<string, SegmentSplitEntry>()
  for (const entry of splitEntries) {
    if (entry && typeof entry.id === 'string' && entry.id) {
      splitMap.set(entry.id, entry)
    }
  }

  const out: TextSegment[] = []
  for (const seg of base) {
    const entry = splitMap.get(seg.id)
    const parts = Array.isArray(entry?.parts) ? entry?.parts : []
    if (!parts.length) {
      out.push(seg)
      continue
    }

    const count = parts.length
    parts.forEach((part, idx) => {
      if (!part || typeof part.text !== 'string' || !part.text) return
      const next: TextSegment = { ...seg }
      next.id = typeof part.id === 'string' && part.id ? part.id : `${seg.id}#${idx + 1}`
      next.text = part.text
      if (typeof part.kind_hint === 'string' && part.kind_hint.trim()) {
        next.kind = part.kind_hint.trim()
      }
      if (typeof part.speaker_hint === 'string' && part.speaker_hint.trim()) {
        next.speaker_hint = part.speaker_hint.trim()
      }
      next.split_parent_id = seg.id
      next.split_index = idx
      next.split_count = count
      out.push(next)
    })
  }
  return out
}

function normalizeSpeakerName(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function bibleNameSet(bible: CharacterBible | null): Set<string> {
  const set = new Set<string>()
  const personas = bible?.personas || bible?.characters || []
  const entities = bible?.entities || []
  for (const ch of personas) {
    if (!ch) continue
    const names: string[] = []
    if (ch.name) names.push(String(ch.name))
    if (ch.display_name) names.push(String(ch.display_name))
    if (ch.id) names.push(String(ch.id))
    if (Array.isArray(ch.aliases)) names.push(...ch.aliases.map((a) => String(a)))
    for (const name of names) {
      const norm = normalizeSpeakerName(name)
      if (norm) set.add(norm)
    }
  }
  for (const ent of entities) {
    if (!ent) continue
    const names: string[] = []
    if (ent.name) names.push(String(ent.name))
    if (ent.display_name) names.push(String(ent.display_name))
    if (ent.id) names.push(String(ent.id))
    if (Array.isArray(ent.aliases)) names.push(...ent.aliases.map((a) => String(a)))
    for (const name of names) {
      const norm = normalizeSpeakerName(name)
      if (norm) set.add(norm)
    }
  }
  return set
}

function buildReviewSummary(
  plan: PerformancePlan | null,
  bible: CharacterBible | null,
  threshold: number,
): ReviewSummary | null {
  if (!plan || !Array.isArray(plan.segments)) return null
  const known = bibleNameSet(bible)
  const unmapped = new Set<string>()
  const lowConfMap = new Map<string, { speaker: string; minConfidence: number; count: number }>()

  let unknownCount = 0
  let lowConfCount = 0

  for (const seg of plan.segments) {
    const speaker = (seg.speaker || '').trim()
    const speakerKey = normalizeSpeakerName(speaker)
    const speakerLower = speaker.toLowerCase()
    const conf = typeof seg.speaker_confidence === 'number' ? seg.speaker_confidence : null

    if (!speaker || speakerLower === 'unknown') {
      unknownCount += 1
    } else if (speakerLower !== 'narrator' && speakerKey && !known.has(speakerKey)) {
      unmapped.add(speaker)
    }

    if (conf != null && conf < threshold) {
      lowConfCount += 1
      const key = speakerKey || `unknown-${seg.id}`
      const existing = lowConfMap.get(key)
      if (existing) {
        existing.count += 1
        existing.minConfidence = Math.min(existing.minConfidence, conf)
      } else {
        lowConfMap.set(key, { speaker: speaker || 'unknown', minConfidence: conf, count: 1 })
      }
    }
  }

  const lowConfidenceSpeakers = Array.from(lowConfMap.values()).sort((a, b) => a.minConfidence - b.minConfidence)
  const unmappedSpeakers = Array.from(unmapped.values()).sort((a, b) => a.localeCompare(b))
  const rawNew = Array.isArray(plan.new_characters) ? plan.new_characters : []
  const newCharacters = Array.from(
    new Set(
      rawNew
        .map((c) => (typeof c === 'string' ? c.trim() : ''))
        .filter((c) => c),
    ),
  )

  return {
    threshold,
    unknownCount,
    unmappedSpeakers,
    newCharacters,
    lowConfidenceCount: lowConfCount,
    lowConfidenceSpeakers,
  }
}

export default function ChapterPage() {
  const { bookId, chapterId } = useParams()
  const navigate = useNavigate()
  const chapterKey = `${bookId || ''}:${chapterId || ''}`
  const chapterKeyRef = useRef(chapterKey)

  const [chapter, setChapter] = useState<Chapter | null>(null)
  const [artifacts, setArtifacts] = useState<string[]>([])
  const [characterBible, setCharacterBible] = useState<CharacterBible | null>(null)
  const [bibleErr, setBibleErr] = useState<string | null>(null)
  const [bibleOpen, setBibleOpen] = useState(false)

  const [raw, setRaw] = useState<string>('')
  const [rawDirty, setRawDirty] = useState(false)

  const [selectedDoc, setSelectedDoc] = useState<string>(DOC_RAW)
  const [artifactContent, setArtifactContent] = useState<any>(null)

  const [segments, setSegments] = useState<TextSegment[]>([])
  const [plan, setPlan] = useState<PerformancePlan | null>(null)
  const [prevChapter, setPrevChapter] = useState<Chapter | null>(null)
  const [nextChapter, setNextChapter] = useState<Chapter | null>(null)
  const [chapters, setChapters] = useState<Chapter[]>([])

  const [activeSegId, setActiveSegId] = useState<string>('')
  const [selectedSegIds, setSelectedSegIds] = useState<string[]>([])
  const [selectionMode, setSelectionMode] = useState(false)

  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pipelineBusy, setPipelineBusy] = useState(false)
  const [analyzeBusy, setAnalyzeBusy] = useState(false)
  const [artifactBusy, setArtifactBusy] = useState(false)
  const [llmPaused, setLlmPaused] = useState(false)
  const [resetBusy, setResetBusy] = useState(false)
  const [resetAnalysisBusy, setResetAnalysisBusy] = useState(false)
  const [analyzeStartedAt, setAnalyzeStartedAt] = useState<number | null>(null)
  const [reviewThreshold, setReviewThreshold] = useState(0.6)
  const [reviewBannerOpen, setReviewBannerOpen] = useState(false)
  const [reviewDismissedSig, setReviewDismissedSig] = useState<string>('')
  const [importOpen, setImportOpen] = useState(false)
  const [importMode, setImportMode] = useState<ImportMode>('raw')
  const [importText, setImportText] = useState<string>('')
  const [importAfterPipeline, setImportAfterPipeline] = useState(true)
  const [importAfterAnalyze, setImportAfterAnalyze] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)
  const [llmTraceLines, setLlmTraceLines] = useState<string[]>([])
  const [llmProgress, setLlmProgress] = useState<string>('idle')
  const [llmTraceErr, setLlmTraceErr] = useState<string | null>(null)
  const [llmLiveOutput, setLlmLiveOutput] = useState<string>('')
  const [llmLiveStatus, setLlmLiveStatus] = useState<string>('')
  const [autoFollow, setAutoFollow] = useState(true)
  const autoFollowRef = useRef(autoFollow)
  useEffect(() => {
    autoFollowRef.current = autoFollow
  }, [autoFollow])
  const [llmCursorSegId, setLlmCursorSegId] = useState<string | null>(null)
  const [llmLiveSegId, setLlmLiveSegId] = useState<string | null>(null)
  const [llmLiveSegJson, setLlmLiveSegJson] = useState<string>('') // may be incomplete JSON
  const [llmLiveSegPartial, setLlmLiveSegPartial] = useState<PlanSegment | null>(null)
  const [streamPlanById, setStreamPlanById] = useState<Record<string, PlanSegment>>({})
  const [copyMsg, setCopyMsg] = useState<string>('')
  const copyTimerRef = useRef<number | null>(null)
  const { notify } = useNotifications()
  const notifyOnceRef = useRef<Record<string, boolean>>({})

  const esRef = useRef<EventSource | null>(null)
  const resumeTraceTailRef = useRef<string | null>(null)
  const resumeSkipRef = useRef(false)
  const llmLiveBufRef = useRef<string>('')
  const streamParseStateRef = useRef<StreamParseState>({ arrayStart: null, pos: 0 })
  const extractedIdsRef = useRef<Set<string>>(new Set())
  const readerScrollRef = useRef<HTMLDivElement | null>(null)
  const lastSelectCauseRef = useRef<'user' | 'llm'>('user')

  const { splitRef, leftW, rightW, startDrag } = useResizableColumns()

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  function selectSegment(
    id: string,
    cause: 'user' | 'llm',
    event?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean },
  ) {
    lastSelectCauseRef.current = cause
    const anchorId = activeSegId || id
    setActiveSegId(id)

    if (cause === 'llm') {
      setSelectedSegIds((prev) => (prev.length ? prev : [id]))
      return
    }

    const allowMulti = selectionMode
    const hasShift = allowMulti && Boolean(event?.shiftKey)
    const hasToggle = allowMulti && Boolean(event?.metaKey || event?.ctrlKey)

    if (hasShift && anchorId) {
      const anchorIndex = segments.findIndex((s) => s.id === anchorId)
      const targetIndex = segments.findIndex((s) => s.id === id)
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex)
        const end = Math.max(anchorIndex, targetIndex)
        const rangeIds = segments.slice(start, end + 1).map((s) => s.id)
        if (hasToggle) {
          setSelectedSegIds((prev) => {
            const set = new Set(prev)
            rangeIds.forEach((rid) => set.add(rid))
            return Array.from(set)
          })
        } else {
          setSelectedSegIds(rangeIds)
        }
        return
      }
    }

    if (hasToggle) {
      setSelectedSegIds((prev) => {
        const set = new Set(prev)
        if (set.has(id)) set.delete(id)
        else set.add(id)
        if (!set.size) set.add(id)
        return Array.from(set)
      })
      return
    }

    setSelectedSegIds([id])
  }

  function toggleSelectionMode(next: boolean) {
    setSelectionMode(next)
    setSelectedSegIds((prev) => {
      if (next) {
        if (prev.length) return prev
        return activeSegId ? [activeSegId] : prev
      }
      if (prev.length <= 1) return prev
      return activeSegId ? [activeSegId] : prev.slice(0, 1)
    })
  }

  function selectAllSegments() {
    if (!segments.length) return
    setSelectedSegIds(segments.map((s) => s.id))
  }

  function clearSelection() {
    setSelectedSegIds([])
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
  }, [activeSegId])

  const planById = useMemo(() => {
    const out: Record<string, PlanSegment> = {}
    for (const s of plan?.segments || []) out[s.id] = s
    return out
  }, [plan])

  const reviewSummary = useMemo(
    () => buildReviewSummary(plan, characterBible, reviewThreshold),
    [plan, characterBible, reviewThreshold],
  )

  const reviewNeeded = useMemo(() => {
    if (!reviewSummary) return false
    return (
      reviewSummary.unknownCount > 0 ||
      reviewSummary.lowConfidenceCount > 0 ||
      reviewSummary.unmappedSpeakers.length > 0 ||
      reviewSummary.newCharacters.length > 0
    )
  }, [reviewSummary])

  const reviewSig = useMemo(() => {
    if (!reviewSummary) return ''
    return [
      reviewSummary.threshold,
      reviewSummary.unknownCount,
      reviewSummary.lowConfidenceCount,
      reviewSummary.unmappedSpeakers.join(','),
      reviewSummary.newCharacters.join(','),
    ].join('|')
  }, [reviewSummary])

  useEffect(() => {
    if (!reviewNeeded) {
      setReviewBannerOpen(false)
      return
    }
    if (analyzeBusy) return
    if (reviewSig && reviewSig === reviewDismissedSig) return
    setReviewBannerOpen(true)
  }, [reviewNeeded, analyzeBusy, reviewSig, reviewDismissedSig])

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

  const selectedSegments = useMemo(() => {
    if (!selectedSegIds.length) return []
    const set = new Set(selectedSegIds)
    return segments.filter((s) => set.has(s.id))
  }, [segments, selectedSegIds])

  const selectedCount = selectedSegments.length
  const activePlanSource = useMemo(() => {
    if (!activeSegId) return null
    if (analyzeBusy && llmLiveSegId === activeSegId) return 'live'
    if (streamPlanById[activeSegId]) return 'stream'
    if (planById[activeSegId]) return 'final'
    return null
  }, [activeSegId, streamPlanById, planById, analyzeBusy, llmLiveSegId])

  const activePlanSeg = useMemo(() => {
    if (!activeSegId) return null
    return (
      (analyzeBusy && llmLiveSegId === activeSegId ? llmLiveSegPartial : null) ||
      streamPlanById[activeSegId] ||
      planById[activeSegId] ||
      null
    )
  }, [activeSegId, streamPlanById, planById, analyzeBusy, llmLiveSegId, llmLiveSegPartial])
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

  useEffect(() => {
    if (!segments.length) {
      if (selectedSegIds.length) setSelectedSegIds([])
      return
    }
    setSelectedSegIds((prev) => {
      if (!prev.length) return prev
      const ids = new Set(segments.map((s) => s.id))
      const next = prev.filter((id) => ids.has(id))
      if (next.length === prev.length) return prev
      return next
    })
  }, [segments, activeSegId, selectedSegIds])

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

  async function loadCharacterBible() {
    if (!bookId) return
    try {
      const data = await api.getCharacterBible(bookId)
      setCharacterBible(data)
      setBibleErr(null)
    } catch (e: any) {
      setBibleErr(e?.message || String(e))
    }
  }

  type TraceSnapshot = {
    lines: string[]
    lastLine: string | null
    running: boolean
    liveOutput: string
    statusText: string
    progressLabel: string
  }

  function formatSplitStatus(obj: any): string {
    if (!obj || typeof obj !== 'object') return 'Split pass running...'
    const lines: string[] = []
    const evt = String(obj?.event || '')
    if (evt === 'split_start') lines.push('Split pass started')
    else if (evt === 'split_paused') lines.push('Split pass paused')
    else if (evt === 'split_resumed') lines.push('Split pass resumed')
    else if (evt === 'split_done') lines.push('Split pass complete')
    else if (evt === 'split_stopped') lines.push('Split pass stopped')
    else if (evt === 'split_chunk_start') lines.push('Split chunk started')
    else if (evt === 'split_chunk_ok') lines.push('Split chunk complete')
    else if (evt === 'split_chunk_invalid') lines.push('Split chunk invalid')
    else if (evt === 'split_chunk_error') lines.push('Split chunk error')
    else lines.push('Split pass running...')

    if (obj?.chunk) lines.push(`Chunk: ${obj.chunk}`)
    if (typeof obj?.chunk_count === 'number') lines.push(`Total chunks: ${obj.chunk_count}`)
    if (typeof obj?.segment_count === 'number') lines.push(`Segments: ${obj.segment_count}`)
    if (typeof obj?.target_count === 'number') lines.push(`Chunk segments: ${obj.target_count}`)
    if (typeof obj?.target_chars === 'number') lines.push(`Chunk chars: ${obj.target_chars}`)
    if (Array.isArray(obj?.target_ids_preview) && obj.target_ids_preview.length) {
      const preview = obj.target_ids_preview.slice(0, 6).join(', ')
      lines.push(`IDs: ${preview}`)
    }
    if (Array.isArray(obj?.missing) && obj.missing.length) {
      const preview = obj.missing.slice(0, 6).join(', ')
      lines.push(`Missing: ${preview}`)
    }
    return lines.join('\n')
  }

  function formatAnalyzeStatus(obj: any): string {
    if (!obj || typeof obj !== 'object') return 'Analyzing chunk...'
    const lines: string[] = ['Analyzing chunk']
    if (obj?.chunk) lines.push(`Chunk: ${obj.chunk}`)
    if (typeof obj?.target_count === 'number') lines.push(`Segments: ${obj.target_count}`)
    if (typeof obj?.target_chars === 'number') lines.push(`Chunk chars: ${obj.target_chars}`)
    if (Array.isArray(obj?.target_ids_preview) && obj.target_ids_preview.length) {
      const preview = obj.target_ids_preview.slice(0, 6).join(', ')
      lines.push(`IDs: ${preview}`)
    }
    lines.push('Waiting for first tokens...')
    return lines.join('\n')
  }

  function parseTraceSnapshot(traceText: string): TraceSnapshot {
    const lines = traceText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)

    const objs: any[] = []
    let lastValidLine: string | null = null
    for (const line of lines) {
      try {
        objs.push(JSON.parse(line))
        lastValidLine = line
      } catch {
      }
    }

    let lastStart = -1
    let lastDone = -1
    let lastStopped = -1
    let lastChunkStart = -1
    let lastSplitStart = -1
    let lastSplitDone = -1
    let lastSplitEvent: any | null = null
    let lastChunkEvent: any | null = null

    for (let i = 0; i < objs.length; i += 1) {
      const evt = objs[i]?.event
      if (evt === 'analyze_start') lastStart = i
      else if (evt === 'analyze_done') lastDone = i
      else if (evt === 'analyze_stopped') lastStopped = i
      else if (evt === 'chunk_start' || evt === 'chunk_request') {
        lastChunkStart = i
        lastChunkEvent = objs[i]
      }
      else if (evt === 'split_start') lastSplitStart = i
      else if (evt === 'split_done' || evt === 'split_stopped') lastSplitDone = i
      if (typeof evt === 'string' && evt.startsWith('split_')) lastSplitEvent = objs[i]
    }

    const analyzeRunning = lastStart >= 0 && lastStart > Math.max(lastDone, lastStopped)
    const splitRunning = lastSplitStart >= 0 && lastSplitStart > lastSplitDone
    const running = analyzeRunning || splitRunning

    let liveOutput = ''
    if (lastChunkStart >= 0) {
      for (let i = lastChunkStart + 1; i < objs.length; i += 1) {
        if (objs[i]?.event !== 'llm_delta') continue
        const delta = objs[i]?.delta
        if (typeof delta === 'string') liveOutput += delta
      }
    }
    if (liveOutput.length > 25000) liveOutput = liveOutput.slice(-25000)
    let statusText = ''
    if (!liveOutput) {
      if (splitRunning) statusText = formatSplitStatus(lastSplitEvent)
      else if (analyzeRunning) statusText = formatAnalyzeStatus(lastChunkEvent)
    }

    return {
      lines,
      lastLine: lastValidLine  -  (lines.length ? lines[lines.length - 1]! : null),
      running,
      liveOutput,
      statusText,
      progressLabel: parseLastTraceEvent(traceText).label,
    }
  }

  async function fetchLlmTraceOnce() {
    if (!bookId || !chapterId) return
    try {
      const txt = await api.getArtifact(bookId, chapterId, 'llm_trace.jsonl')
      if (typeof txt === 'string') {
        const snapshot = parseTraceSnapshot(txt)
        setLlmTraceLines(snapshot.lines.slice(-800))
        setLlmProgress(snapshot.progressLabel)
        setLlmTraceErr(null)
        setLlmLiveOutput(snapshot.liveOutput)
        setLlmLiveStatus(snapshot.statusText)
        llmLiveBufRef.current = snapshot.liveOutput.slice(-70000)

        if (snapshot.liveOutput) {
          const live = extractLiveSegmentObjectSnippet(snapshot.liveOutput)
          setLlmCursorSegId(live.segId)
          setLlmLiveSegId(live.segId)
          setLlmLiveSegJson(live.snippet)
          setLlmLiveSegPartial(live.segId ? inferPartialPlanFromSnippet(live.snippet) : null)
        } else {
          setLlmCursorSegId(null)
          setLlmLiveSegId(null)
          setLlmLiveSegJson('')
          setLlmLiveSegPartial(null)
        }

        if (snapshot.running && !analyzeBusy) {
          resumeTraceTailRef.current = snapshot.lastLine
          resumeSkipRef.current = Boolean(snapshot.lastLine)
          setAnalyzeBusy(true)
          try {
            const control = await api.getAnalyzeControl(bookId, chapterId)
            setLlmPaused(Boolean(control?.paused))
          } catch {
          }
        }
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

      let segs: TextSegment[] = []
      if (a.artifacts.includes('segments.json')) {
        try {
          const loaded = await api.getArtifact(bookId, chapterId, 'segments.json')
          if (Array.isArray(loaded)) segs = loaded as TextSegment[]
        } catch {
          segs = []
        }
      }

      if (a.artifacts.includes('source.relibrary.parsed.json')) {
        try {
          const parsed = await api.getArtifact(bookId, chapterId, 'source.relibrary.parsed.json')
          segs = mergeIntermissionSegments(segs, parsed)
        } catch {
        }
      }

      if (a.artifacts.includes('segment_splits.json')) {
        try {
          const splitDoc = (await api.getArtifact(bookId, chapterId, 'segment_splits.json')) as SegmentSplitDoc
          segs = applySegmentSplits(segs, splitDoc)
        } catch {
        }
      }

      setSegments(segs)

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

      try {
        const ctl = await api.getAnalyzeControl(bookId, chapterId)
        setLlmPaused(Boolean(ctl?.paused))
      } catch {
        setLlmPaused(false)
      }

      if (a.artifacts.includes('llm_trace.jsonl')) {
        await fetchLlmTraceOnce()
      } else {
        setLlmTraceLines([])
        setLlmLiveOutput('')
        setLlmLiveStatus('')
        setLlmProgress('idle')
        setLlmCursorSegId(null)
        setLlmLiveSegId(null)
        setLlmLiveSegJson('')
        setLlmLiveSegPartial(null)
      }
    } catch (e: any) {
      setErr(e?.message || String(e))
    }
  }

  useEffect(() => {
    chapterKeyRef.current = chapterKey
  }, [chapterKey])

  useEffect(() => {
    setPipelineBusy(false)
    setAnalyzeBusy(false)
    setImportBusy(false)
    setLlmPaused(false)
    setSelectionMode(false)
    notifyOnceRef.current = {}
  }, [bookId, chapterId])

  useEffect(() => {
    refresh()
  }, [bookId, chapterId])

  useEffect(() => {
    loadCharacterBible()
  }, [bookId])

  useEffect(() => {
    if (!bookId || !chapterId) return
    let alive = true
    const extractTitleNumber = (title: string): number | null => {
      const low = (title || '').toLowerCase()
      const chap = low.match(/chapter\s*(\d+)/)
      if (chap?.[1]) return Number(chap[1])
      const anyNum = low.match(/\b(\d+)\b/)
      if (anyNum?.[1]) return Number(anyNum[1])
      return null
    }

    const sortKey = (c: Chapter): Array<number | string> => {
      const title = c.title || ''
      const low = title.toLowerCase()
      const isPrologue = low.includes('prologue')
      const isEpilogue = low.includes('epilogue')
      const titleNum = extractTitleNumber(title)
      let order = c.order  -  c.chapter_number  -  titleNum
      if (order == null) {
        if (isPrologue) order = -1
        else if (isEpilogue) order = 1_000_000
        else order = 1_000_000
      }
      const volume = c.volume_number  -  0
      const special = isPrologue ? -1 : isEpilogue ? 1 : 0
      return [volume, special, order, low, c.id]
    }

    api
      .listChapters(bookId)
      .then((chs) => {
        if (!alive) return
        const ordered = [...chs].sort((a, b) => {
          const ka = sortKey(a)
          const kb = sortKey(b)
          const len = Math.max(ka.length, kb.length)
          for (let i = 0; i < len; i += 1) {
            const av = ka[i]
            const bv = kb[i]
            if (av === bv) continue
            if (typeof av === 'number' && typeof bv === 'number') return av - bv
            return String(av).localeCompare(String(bv))
          }
          return 0
        })
        const idx = ordered.findIndex((c) => c.id === chapterId)
        if (idx >= 0) {
          setPrevChapter(idx > 0 ? ordered[idx - 1]! : null)
          setNextChapter(idx < ordered.length - 1 ? ordered[idx + 1]! : null)
        } else {
          setPrevChapter(null)
          setNextChapter(null)
        }
        setChapters(ordered)
      })
      .catch(() => {
        if (alive) {
          setPrevChapter(null)
          setNextChapter(null)
          setChapters([])
        }
      })
    return () => {
      alive = false
    }
  }, [bookId, chapterId])

  useEffect(() => {
    if (!bookId || !chapterId) return
    if (selectedDoc === DOC_RAW || selectedDoc === DOC_LIVE_TRACE) {
      setArtifactContent(null)
      return
    }
    loadArtifact(selectedDoc)
  }, [selectedDoc])

  useEffect(() => {
    if (!segments.length) return
    if (activeSegId && segments.some((s) => s.id === activeSegId)) return
    selectSegment(segments[0]!.id, 'user')
  }, [segments])

  useEffect(() => {
    if (analyzeBusy) {
      setAnalyzeStartedAt((prev) => prev  -  Date.now())
    } else {
      setAnalyzeStartedAt(null)
    }
  }, [analyzeBusy])
  useEffect(() => {
    if (!bookId || !chapterId) return

    if (!analyzeBusy) {
      if (esRef.current) {
        esRef.current.close()
        esRef.current = null
      }
      resumeSkipRef.current = false
      resumeTraceTailRef.current = null
      return
    }

    const resumeFromTrace = resumeSkipRef.current
    setLlmTraceErr(null)
    if (!resumeFromTrace) {
      setLlmTraceLines([])
      setLlmLiveOutput('')
      setLlmLiveStatus('')
      setLlmProgress('starting...')

      setLlmCursorSegId(null)
      setLlmLiveSegId(null)
      setLlmLiveSegJson('')
      setLlmLiveSegPartial(null)

      setStreamPlanById({})
      extractedIdsRef.current = new Set()
      llmLiveBufRef.current = ''
      streamParseStateRef.current = { arrayStart: null, pos: 0 }
    } else if (llmProgress === 'idle') {
      setLlmProgress('resuming...')
    }

    const url = api.analyzeStreamUrl(bookId, chapterId)
    const es = new EventSource(url)
    esRef.current = es

    es.onmessage = (ev) => {
      const line = (ev.data || '').toString().trim()
      if (!line) return

      if (resumeSkipRef.current) {
        if (resumeTraceTailRef.current && line === resumeTraceTailRef.current) {
          resumeSkipRef.current = false
          resumeTraceTailRef.current = null
        }
        return
      }

      setLlmTraceLines((prev) => {
        const next = [...prev, line]
        if (next.length > 900) next.splice(0, next.length - 900)
        return next
      })

      try {
        const obj = JSON.parse(line)
        const evt = obj?.event  -  'event'
        const chunk = obj?.chunk ? ` (${obj.chunk})` : ''
        setLlmProgress(`${evt}${chunk}`)

        if (typeof evt === 'string' && evt.startsWith('split_')) {
          setLlmLiveStatus(formatSplitStatus(obj))
        }

        if (evt === 'split_start') {
          if (!notifyOnceRef.current.split_start) {
            notifyOnceRef.current.split_start = true
            const count = typeof obj?.chunk_count === 'number' ? obj.chunk_count : null
            notify({
              title: 'Splitting segments',
              message: count ? `Starting split pass (${count} chunks).` : 'Starting split pass.',
              tone: 'info',
            })
          }
        } else if (evt === 'split_done') {
          if (!notifyOnceRef.current.split_done) {
            notifyOnceRef.current.split_done = true
            const count = typeof obj?.split_count === 'number' ? obj.split_count : null
            notify({
              title: 'Split pass complete',
              message: count ? `Applied ${count} split overrides.` : 'Split pass completed.',
              tone: 'success',
            })
          }
        } else if (evt === 'split_chunk_error' || evt === 'split_chunk_invalid') {
          if (!notifyOnceRef.current.split_warn) {
            notifyOnceRef.current.split_warn = true
            notify({
              title: 'Split pass warning',
              message: 'Some split chunks failed. Defaults will be used for those segments.',
              tone: 'warning',
            })
          }
        }

        if (evt === 'analyze_done' || evt === 'analyze_stopped') {
          setLlmLiveStatus('')
          setAnalyzeBusy(false)
        }

        if (evt === 'analyze_done' && !notifyOnceRef.current.analyze_done) {
          notifyOnceRef.current.analyze_done = true
          void refresh()
          notify({
            title: 'Analysis complete',
            message: 'LLM analysis finished successfully.',
            tone: 'success',
          })
        } else if (evt === 'analyze_stopped' && !notifyOnceRef.current.analyze_stopped) {
          notifyOnceRef.current.analyze_stopped = true
          notify({
            title: 'Analysis stopped',
            message: 'LLM analysis was stopped.',
            tone: 'warning',
          })
        } else if ((evt === 'chunk_error' || evt === 'chunk_fallback') && !notifyOnceRef.current.chunk_error) {
          notifyOnceRef.current.chunk_error = true
          notify({
            title: 'LLM warning',
            message: 'Some chunks failed; fallback results were used.',
            tone: 'warning',
          })
        }

        if (evt === 'chunk_start' || evt === 'chunk_request') {
          llmLiveBufRef.current = ''
          streamParseStateRef.current = { arrayStart: null, pos: 0 }
          setLlmLiveOutput('')
          setLlmLiveStatus(formatAnalyzeStatus(obj))

          setLlmCursorSegId(null)
          setLlmLiveSegId(null)
          setLlmLiveSegJson('')
          setLlmLiveSegPartial(null)
          return
        }

        if (evt === 'llm_delta') {
          const delta = String(obj?.delta  -  '')
          if (!delta) return

          llmLiveBufRef.current = (llmLiveBufRef.current + delta).slice(-70000)

          setLlmLiveStatus('')
          setLlmLiveOutput(() => {
            const next = llmLiveBufRef.current
            return next.length > 25000 ? next.slice(-25000) : next
          })
          const live = extractLiveSegmentObjectSnippet(llmLiveBufRef.current)
          if (live.segId) {
            setLlmCursorSegId(live.segId)
            setLlmLiveSegId(live.segId)
            setLlmLiveSegJson(live.snippet)
            setLlmLiveSegPartial(inferPartialPlanFromSnippet(live.snippet))
            if (autoFollowRef.current) selectSegment(live.segId, 'llm')
          }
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

  async function waitForJob(jobId: string, intervalMs = 800, timeoutMs = 0): Promise<JobRecord> {
    const startedAt = Date.now()
    while (true) {
      const job = await api.getJob(jobId)
      if (job.status === 'done' || job.status === 'error') return job
      if (timeoutMs > 0 && Date.now() - startedAt >= timeoutMs) return job
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  function watchAnalyzeJob(jobId: string, jobKey: string) {
    void (async () => {
      try {
        const job = await waitForJob(jobId, 1000)
        if (chapterKeyRef.current !== jobKey) return
        if (job.status === 'error') {
          setAnalyzeBusy(false)
          setErr(job.error || 'Analysis failed.')
          notify({
            title: 'Analysis failed',
            message: job.error || 'Analysis failed.',
            tone: 'error',
          })
        }
      } catch (e: any) {
        if (chapterKeyRef.current !== jobKey) return
        setAnalyzeBusy(false)
        setErr(e?.message || String(e))
        notify({ title: 'Analysis failed', message: e?.message || 'Analysis failed.', tone: 'error' })
      }
    })()
  }

  async function runPipeline() {
    if (!bookId || !chapterId) return
    const jobKey = chapterKey
    setPipelineBusy(true)
    setErr(null)
    notify({ title: 'Pipeline', message: 'Running pipeline...', tone: 'info' })
    try {
      const res = await api.runPipeline(bookId, chapterId, true)
      const jobId = res?.job_id as string | undefined
      if (jobId) {
        const job = await waitForJob(jobId)
        if (chapterKeyRef.current !== jobKey) return
        if (job.status === 'error') {
          throw new Error(job.error || 'Pipeline failed.')
        }
      }
      await refresh()
      notify({ title: 'Pipeline', message: 'Pipeline finished successfully.', tone: 'success' })
    } catch (e: any) {
      setErr(e?.message || String(e))
      notify({ title: 'Pipeline failed', message: e?.message || 'Pipeline failed.', tone: 'error' })
    } finally {
      if (chapterKeyRef.current === jobKey) {
        setPipelineBusy(false)
      }
    }
  }

  async function analyzeChapter() {
    if (!bookId || !chapterId) return
    const jobKey = chapterKey
    setAnalyzeBusy(true)
    setErr(null)
    setLlmPaused(false)
    notifyOnceRef.current = {}
    notify({
      title: 'Analysis',
      message: 'Starting analysis (split pass runs first).',
      tone: 'info',
    })
    let started = false
    try {
      const res = await api.analyzeChapter(bookId, chapterId, true)
      const jobId = res?.job_id as string | undefined
      if (jobId) {
        started = true
        watchAnalyzeJob(jobId, jobKey)
      } else {
        await refresh()
        started = true
      }
    } catch (e: any) {
      setErr(e?.message || String(e))
      notify({ title: 'Analysis failed', message: e?.message || 'Analysis failed.', tone: 'error' })
      await refresh()
    } finally {
      if (!started && chapterKeyRef.current === jobKey) {
        setAnalyzeBusy(false)
      }
      await fetchLlmTraceOnce()
    }
  }

  async function togglePauseLlm() {
    if (!bookId || !chapterId) return
    const next = !llmPaused
    try {
      await api.setAnalyzeControl(bookId, chapterId, next ? 'pause' : 'resume')
      setLlmPaused(next)
      notify({
        title: 'Analysis',
        message: next ? 'Paused.' : 'Resumed.',
        tone: 'info',
      })
    } catch (e: any) {
      setErr(e?.message || String(e))
      notify({ title: 'Pause failed', message: e?.message || 'Unable to pause/resume.', tone: 'error' })
    }
  }

  async function stopLlm() {
    if (!bookId || !chapterId) return
    try {
      await api.setAnalyzeControl(bookId, chapterId, 'stop')
      notify({ title: 'Analysis', message: 'Stop requested.', tone: 'warning' })
    } catch (e: any) {
      setErr(e?.message || String(e))
      notify({ title: 'Stop failed', message: e?.message || 'Unable to stop analysis.', tone: 'error' })
    }
  }

  async function resetChapterData() {
    if (!bookId || !chapterId) return
    const ok = window.confirm(
      'Reset all data for this chapter?\n\nThis will delete all files in the chapter folder except chapter.json.',
    )
    if (!ok) return
    setResetBusy(true)
    setErr(null)
    try {
      await api.resetChapterData(bookId, chapterId)
      setRaw('')
      setRawDirty(false)
      setArtifacts([])
      setSegments([])
      setPlan(null)
      setActiveSegId('')
      setStreamPlanById({})
      setLlmTraceLines([])
      setLlmProgress('idle')
      setLlmCursorSegId(null)
      setLlmLiveSegId(null)
      setLlmLiveSegJson('')
      setLlmLiveSegPartial(null)
      setArtifactContent(null)
      await refresh()
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setResetBusy(false)
    }
  }

  async function resetAnalysisData() {
    if (!bookId || !chapterId) return
    const ok = window.confirm(
      'Reset analysis data for this chapter?\n\nThis will delete LLM analysis artifacts (splits, traces, outputs, and performance_plan.json).',
    )
    if (!ok) return
    setResetAnalysisBusy(true)
    setErr(null)
    try {
      await api.resetChapterAnalysis(bookId, chapterId)
      setPlan(null)
      setStreamPlanById({})
      setLlmTraceLines([])
      setLlmProgress('idle')
      setLlmCursorSegId(null)
      setLlmLiveSegId(null)
      setLlmLiveSegJson('')
      setLlmLiveSegPartial(null)
      setLlmLiveOutput('')
      setLlmLiveStatus('')
      llmLiveBufRef.current = ''
      streamParseStateRef.current = { arrayStart: null, pos: 0 }
      extractedIdsRef.current = new Set()
      setArtifactContent(null)
      await refresh()
      notify({ title: 'Analysis reset', message: 'Analysis artifacts removed.', tone: 'info' })
    } catch (e: any) {
      setErr(e?.message || String(e))
      notify({ title: 'Reset failed', message: e?.message || 'Unable to reset analysis.', tone: 'error' })
    } finally {
      setResetAnalysisBusy(false)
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

  function goNextChapter() {
    if (!bookId || !nextChapter) return
    navigate(`/books/${bookId}/chapters/${nextChapter.id}`)
  }

  function goPrevChapter() {
    if (!bookId || !prevChapter) return
    navigate(`/books/${bookId}/chapters/${prevChapter.id}`)
  }

  function goChapter(targetId: string) {
    if (!bookId || !targetId) return
    if (targetId === chapterId) return
    navigate(`/books/${bookId}/chapters/${targetId}`)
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

  function planForSegment(id: string) {
    if (id === activeSegId && activePlanSeg) return activePlanSeg
    return streamPlanById[id] || planById[id] || null
  }

  const selectedText = useMemo(() => {
    if (!selectedSegments.length) return ''
    return selectedSegments
      .map((s) => {
        const header = `[${s.id}] ${s.kind || 'text'}`.trim()
        const body = (s.text || '').toString()
        return body ? `${header}\n${body}` : header
      })
      .join('\n\n')
  }, [selectedSegments])

  const selectedJson = useMemo(() => {
    if (!selectedSegments.length) return ''
    const payload = selectedSegments.map((s) => ({
      id: s.id,
      kind: s.kind  -  null,
      text: s.text  -  '',
      split_parent_id: s.split_parent_id  -  null,
      split_index: typeof s.split_index === 'number' ? s.split_index : null,
      split_count: typeof s.split_count === 'number' ? s.split_count : null,
      plan: planForSegment(s.id),
    }))
    return JSON.stringify(payload, null, 2)
  }, [selectedSegments, activeSegId, activePlanSeg, streamPlanById, planById])

  async function copyActiveJson() {
    if (!activePlanSegJson) return
    const ok = await copyTextToClipboard(activePlanSegJson)
    setCopyMsg(ok ? 'Copied JSON' : 'Copy failed')
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopyMsg(''), 1400)
  }

  async function copyActiveText() {
    const txt = (activeTextSeg?.text || '').toString()
    if (!txt.trim()) return
    const ok = await copyTextToClipboard(txt)
    setCopyMsg(ok ? 'Copied text' : 'Copy failed')
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopyMsg(''), 1400)
  }

  async function copySelectedText() {
    if (!selectedText.trim()) return
    const ok = await copyTextToClipboard(selectedText)
    setCopyMsg(ok ? 'Copied selection text' : 'Copy failed')
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopyMsg(''), 1400)
  }

  async function copySelectedJson() {
    if (!selectedJson.trim()) return
    const ok = await copyTextToClipboard(selectedJson)
    setCopyMsg(ok ? 'Copied selection JSON' : 'Copy failed')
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
        await runPipeline()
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
    return chapter?.title || 'Loading...'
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
            reviewNeeded={reviewNeeded}
            onOpenImport={() => openImportModal('raw')}
            onOpenCharacterBible={() => setBibleOpen(true)}
            resetBusy={resetBusy}
            onResetChapter={resetChapterData}
            onPrevChapter={goPrevChapter}
            onNextChapter={goNextChapter}
            hasPrevChapter={Boolean(prevChapter)}
            hasNextChapter={Boolean(nextChapter)}
            prevChapterTitle={prevChapter?.title}
            nextChapterTitle={nextChapter?.title}
            chapters={chapters}
            currentChapterId={chapterId}
            onSelectChapter={goChapter}
          />
        }
      />

      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {bibleErr ? (
          <div className="card" style={{ marginBottom: 10, borderColor: '#7a1f1f' }}>
            <strong>Character bible error</strong>
            <div className="small">{bibleErr}</div>
          </div>
        ) : null}

        {reviewBannerOpen && reviewSummary ? (
          <div className="card" style={{ marginBottom: 10, borderColor: 'rgba(255,176,0,0.4)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <strong>Review needed</strong>
                <div className="small muted" style={{ marginTop: 6 }}>
                  {reviewSummary.unknownCount > 0 ? <span>Unknown speakers: {reviewSummary.unknownCount}. </span> : null}
                  {reviewSummary.lowConfidenceCount > 0 ? (
                    <span>Low-confidence segments: {reviewSummary.lowConfidenceCount}. </span>
                  ) : null}
                  {reviewSummary.lowConfidenceSpeakers.length ? (
                    <span>
                      Low-confidence speakers:{' '}
                      {reviewSummary.lowConfidenceSpeakers
                        .slice(0, 4)
                        .map((s) => `${s.speaker} (${s.minConfidence.toFixed(2)})`)
                        .join(', ')}
                      {reviewSummary.lowConfidenceSpeakers.length > 4 ? ' ... ' : ' '}
                    </span>
                  ) : null}
                  {reviewSummary.unmappedSpeakers.length ? (
                    <span>Unmapped: {reviewSummary.unmappedSpeakers.join(', ')}. </span>
                  ) : null}
                  {reviewSummary.newCharacters.length ? (
                    <span>New characters: {reviewSummary.newCharacters.join(', ')}.</span>
                  ) : null}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ width: 140 }}>
                  <label className="small">Review threshold</label>
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={reviewThreshold}
                    onChange={(e) => {
                      const next = Number(e.target.value)
                      if (Number.isNaN(next)) return
                      setReviewThreshold(Math.max(0, Math.min(1, next)))
                    }}
                  />
                </div>
                <button className="secondary sm" onClick={() => setBibleOpen(true)}>
                  Open bible
                </button>
                <button
                  className="secondary sm"
                  onClick={() => {
                    setReviewBannerOpen(false)
                    setReviewDismissedSig(reviewSig)
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        ) : null}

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
            llmLiveStatus={llmLiveStatus}
            llmTraceLines={llmTraceLines}
            analyzeStartedAt={analyzeStartedAt}
            pipelineBusy={pipelineBusy}
            canAnalyze={canAnalyze}
            raw={raw}
            llmPaused={llmPaused}
            autoFollow={autoFollow}
            canJumpToCursor={canJumpToCursor}
            onRunPipeline={runPipeline}
            onAnalyze={analyzeChapter}
            onTogglePauseLlm={togglePauseLlm}
            onStopLlm={stopLlm}
            onResetAnalysis={resetAnalysisData}
            resetAnalysisBusy={resetAnalysisBusy}
            onToggleAutoFollow={() => setAutoFollow((v) => !v)}
            onJumpToCursor={jumpToCursor}
            docOptions={docOptions}
            selectedDoc={selectedDoc}
            onSelectDoc={setSelectedDoc}
            onRefresh={refresh}
            rawDirty={rawDirty}
            onRawChange={(v) => {
              setRaw(v)
              setRawDirty(true)
            }}
            onSaveRaw={saveRaw}
            saveBusy={busy}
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
            chapterId={chapterId}
            segments={segments}
            activeSegId={activeSegId}
            selectedSegIds={selectedSegIds}
            selectionMode={selectionMode}
            activeIndex={activeIndex}
            activeTextSeg={activeTextSeg}
            llmCursorSegId={llmCursorSegId}
            streamPlanById={streamPlanById}
            planById={planById}
            onSelectSegment={(id, event) => selectSegment(id, 'user', event)}
            onToggleSelectionMode={toggleSelectionMode}
            onSelectAllSegments={selectAllSegments}
            onClearSelection={clearSelection}
            onCopySelectedText={copySelectedText}
            onCopySelectedJson={copySelectedJson}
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
            selectedCount={selectedCount}
            activeTextSeg={activeTextSeg}
            activePlanSource={activePlanSource}
            activePlanSeg={activePlanSeg}
            activePlanSegJson={activePlanSegJson}
            selectedText={selectedText}
            selectedJson={selectedJson}
            copyMsg={copyMsg}
            onCopyActiveJson={copyActiveJson}
            onCopyActiveText={copyActiveText}
            onCopySelectedJson={copySelectedJson}
            onCopySelectedText={copySelectedText}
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

      <CharacterBiblePanel
        open={bibleOpen}
        bookId={bookId}
        review={reviewSummary}
        onClose={() => setBibleOpen(false)}
        onLoaded={(next) => {
          setCharacterBible(next)
          setBibleErr(null)
        }}
        onSaved={(next) => {
          setCharacterBible(next)
          setBibleErr(null)
        }}
      />
    </div>
  )
}
