import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  api,
  type Book,
  type Chapter,
  type JobRecord,
  type LlmModelEntry,
  type LlmStatus,
  type LlmUtilization,
} from '../api'
import { parseLastTraceEvent } from './ChapterPage/utils'

type JobProgress = {
  label: string
  updated_at?: string
}

type ProcessorSplit = {
  cpuOnly: number
  gpuOnly: number
  mixed: number
  unknown: number
  total: number
  cpuOffloadPct: number
  gpuOffloadPct: number
  offloadKnown: boolean
}

const STATUS_COLORS: Record<string, string> = {
  running: '#60a5fa',
  queued: '#f59e0b',
  done: '#34d399',
  error: '#f87171',
  other: '#94a3b8',
}

const CONTAINER_MAX_WIDTH = 1100
const SIDEBAR_WIDTH = 220
const SIDEBAR_GAP = 16
const SIDEBAR_MIN_WIDTH = CONTAINER_MAX_WIDTH + 2 * (SIDEBAR_WIDTH + SIDEBAR_GAP)
const REFRESH_MIN_SEC = 2
const REFRESH_MAX_SEC = 120
const DEFAULT_REFRESH_SEC = 10
const NUM_CTX_MIN = 512
const NUM_CTX_MAX = 32768
const NUM_CTX_STEP = 512
const CONCURRENCY_MIN = 1
const CONCURRENCY_MAX = 16
const SUGGESTED_MODELS = [
  'qwen2.5:14b-instruct',
  'qwen2.5:7b-instruct',
  'qwen2.5:3b-instruct',
  'qwen2.5:1.5b-instruct',
  'llama3.1:8b',
  'llama3.2:3b',
  'mistral:7b-instruct',
  'gemma2:9b',
  'phi3.5:mini',
  'phi3:mini',
]

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function formatPercent(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-'
  return `${Math.round(value)}%`
}

function formatGiB(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-'
  return `${(value / 1024).toFixed(1)} GB`
}

function parseProcessorSplit(status: LlmStatus | null): ProcessorSplit {
  const models = status?.usage?.models || []
  let cpuOnly = 0
  let gpuOnly = 0
  let mixed = 0
  let unknown = 0
  let cpuOffloadTotal = 0
  let gpuOffloadTotal = 0
  let offloadCount = 0
  for (const model of models) {
    const raw = String(model.processor || '')
    const lower = raw.toLowerCase()
    const hasCpu = lower.includes('cpu')
    const hasGpu = lower.includes('gpu')

    if (hasCpu && hasGpu) mixed += 1
    else if (hasCpu) cpuOnly += 1
    else if (hasGpu) gpuOnly += 1
    else unknown += 1

    let cpuPct: number | null = null
    let gpuPct: number | null = null
    const pair = lower.match(/(\d+)\s*%\s*\/\s*(\d+)\s*%/)
    if (pair) {
      const cpuVal = Number(pair[1])
      const gpuVal = Number(pair[2])
      if (Number.isFinite(cpuVal) && Number.isFinite(gpuVal)) {
        cpuPct = cpuVal
        gpuPct = gpuVal
      }
    } else {
      const single = lower.match(/(\d+)\s*%/)
      if (single && (hasCpu || hasGpu)) {
        const pct = Number(single[1])
        if (Number.isFinite(pct)) {
          if (hasGpu && !hasCpu) {
            gpuPct = pct
            cpuPct = Math.max(0, 100 - pct)
          } else if (hasCpu && !hasGpu) {
            cpuPct = pct
            gpuPct = Math.max(0, 100 - pct)
          } else {
            cpuPct = pct
            gpuPct = Math.max(0, 100 - pct)
          }
        }
      }
    }

    if (cpuPct === null || gpuPct === null) {
      if (hasCpu && !hasGpu) {
        cpuPct = 100
        gpuPct = 0
      } else if (hasGpu && !hasCpu) {
        cpuPct = 0
        gpuPct = 100
      }
    }

    if (cpuPct !== null && gpuPct !== null) {
      cpuOffloadTotal += cpuPct
      gpuOffloadTotal += gpuPct
      offloadCount += 1
    }
  }
  const cpuOffloadPct = offloadCount ? clampPercent(cpuOffloadTotal / offloadCount) : 0
  const gpuOffloadPct = offloadCount ? clampPercent(gpuOffloadTotal / offloadCount) : 0
  return {
    cpuOnly,
    gpuOnly,
    mixed,
    unknown,
    total: models.length,
    cpuOffloadPct,
    gpuOffloadPct,
    offloadKnown: offloadCount > 0,
  }
}

function formatAge(iso?: string | null): string {
  if (!iso) return '-'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '-'
  const diffMs = Date.now() - t
  const sec = Math.max(0, Math.floor(diffMs / 1000))
  const min = Math.floor(sec / 60)
  const hr = Math.floor(min / 60)
  if (hr > 0) return `${hr}h ${min % 60}m`
  if (min > 0) return `${min}m ${sec % 60}s`
  return `${sec}s`
}

function parseIsoMs(iso?: string | null): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

function formatDurationMs(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-'
  const ms = Math.max(0, value)
  const sec = Math.floor(ms / 1000)
  const min = Math.floor(sec / 60)
  const hr = Math.floor(min / 60)
  if (hr > 0) return `${hr}h ${min % 60}m`
  if (min > 0) return `${min}m ${sec % 60}s`
  return `${sec}s`
}

export default function AnalysisMonitorPage() {
  const [jobs, setJobs] = useState<JobRecord[]>([])
  const [jobErr, setJobErr] = useState<string | null>(null)
  const [jobBusy, setJobBusy] = useState(false)
  const [includePipeline, setIncludePipeline] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [bookMap, setBookMap] = useState<Record<string, Book>>({})
  const [chapterMap, setChapterMap] = useState<Record<string, Chapter>>({})
  const [progressByKey, setProgressByKey] = useState<Record<string, JobProgress>>({})
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null)
  const [llmDevice, setLlmDevice] = useState<'auto' | 'cpu' | 'gpu'>('auto')
  const [llmDirty, setLlmDirty] = useState(false)
  const [llmBusy, setLlmBusy] = useState(false)
  const [llmErr, setLlmErr] = useState<string | null>(null)
  const [reloadBusy, setReloadBusy] = useState(false)
  const [reloadErr, setReloadErr] = useState<string | null>(null)
  const [reloadNote, setReloadNote] = useState<string | null>(null)
  const [llmModels, setLlmModels] = useState<LlmModelEntry[]>([])
  const [llmModelsBusy, setLlmModelsBusy] = useState(false)
  const [llmModelsErr, setLlmModelsErr] = useState<string | null>(null)
  const [llmModelsNote, setLlmModelsNote] = useState<string | null>(null)
  const [llmModelOverride, setLlmModelOverride] = useState<string | null>(null)
  const [llmModel, setLlmModel] = useState('')
  const [llmModelDirty, setLlmModelDirty] = useState(false)
  const [llmModelBusy, setLlmModelBusy] = useState(false)
  const [llmModelErr, setLlmModelErr] = useState<string | null>(null)
  const [llmModelNote, setLlmModelNote] = useState<string | null>(null)
  const [pullBusy, setPullBusy] = useState(false)
  const [pullErr, setPullErr] = useState<string | null>(null)
  const [pullNote, setPullNote] = useState<string | null>(null)
  const [llmNumCtx, setLlmNumCtx] = useState(4096)
  const [llmMaxConcurrency, setLlmMaxConcurrency] = useState(1)
  const [llmTuningDirty, setLlmTuningDirty] = useState(false)
  const [llmTuningBusy, setLlmTuningBusy] = useState(false)
  const [llmTuningErr, setLlmTuningErr] = useState<string | null>(null)
  const [llmTuningNote, setLlmTuningNote] = useState<string | null>(null)
  const [llmUtil, setLlmUtil] = useState<LlmUtilization | null>(null)
  const [llmUtilBusy, setLlmUtilBusy] = useState(false)
  const [llmUtilErr, setLlmUtilErr] = useState<string | null>(null)
  const [stopBusy, setStopBusy] = useState<Record<string, boolean>>({})
  const [stopErr, setStopErr] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'overview' | 'signals' | 'runtime' | 'jobs'>('overview')
  const [refreshIntervalSec, setRefreshIntervalSec] = useState(DEFAULT_REFRESH_SEC)
  const [sidebarDocked, setSidebarDocked] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= SIDEBAR_MIN_WIDTH : true,
  )
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => setSidebarDocked(window.innerWidth >= SIDEBAR_MIN_WIDTH)
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  function normalizeType(job: JobRecord): string {
    const raw = (job as any)?.type  -  (job as any)?.job_type  -  ''
    return String(raw || '').trim().toLowerCase()
  }

  function normalizeStatus(job: JobRecord): string {
    return String(job.status || '').trim().toLowerCase()
  }

  function countActiveJobs(list: JobRecord[]): number {
    return list.filter((job) => {
      const status = normalizeStatus(job)
      return status === 'running' || status === 'queued'
    }).length
  }

  function getBookId(job: JobRecord): string | null {
    const payload = job.payload || {}
    const bookId = (payload as any).book_id  -  (payload as any).bookId
    return typeof bookId === 'string' && bookId.trim() ? bookId.trim() : null
  }

  function getChapterId(job: JobRecord): string | null {
    const payload = job.payload || {}
    const chapterId = (payload as any).chapter_id  -  (payload as any).chapterId
    return typeof chapterId === 'string' && chapterId.trim() ? chapterId.trim() : null
  }

  function jobKind(job: JobRecord): 'analysis' | 'pipeline' | 'other' {
    const t = normalizeType(job)
    if (t === 'pipeline') return 'pipeline'
    if (t === 'analyze' || t === 'analysis' || t === 'llm' || t === 'llm_analysis' || t === 'llm-analyze') {
      return 'analysis'
    }
    const hasContext = Boolean(getBookId(job) && getChapterId(job))
    return hasContext ? 'analysis' : 'other'
  }

  async function refreshLlmStatus() {
    setLlmBusy(true)
    setLlmErr(null)
    try {
      const status = await api.getLlmStatus()
      if (!aliveRef.current) return
      setLlmStatus(status)
      const device = (status.device_preference || 'auto').toLowerCase() as 'auto' | 'cpu' | 'gpu'
      setLlmDevice(device)
      setLlmDirty(false)
      const override = status.model_override ? String(status.model_override) : null
      setLlmModelOverride(override)
      if (!llmModelDirty) {
        setLlmModel(override || status.model || '')
        setLlmModelDirty(false)
      }
      const runtimeNumCtx =
        typeof status.runtime_ollama_num_ctx === 'number' ? status.runtime_ollama_num_ctx : null
      const runtimeConcurrency =
        typeof status.runtime_max_concurrency === 'number' ? status.runtime_max_concurrency : null
      const effectiveNumCtx = typeof status.ollama_num_ctx === 'number' ? status.ollama_num_ctx : 4096
      const effectiveConcurrency = typeof status.max_concurrency === 'number' ? status.max_concurrency : 1
      if (!llmTuningDirty) {
        setLlmNumCtx(runtimeNumCtx  -  effectiveNumCtx)
        setLlmMaxConcurrency(runtimeConcurrency  -  effectiveConcurrency)
        setLlmTuningDirty(false)
      }
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmBusy(false)
    }
  }

  async function applyLlmDevice() {
    setLlmBusy(true)
    setLlmErr(null)
    setReloadErr(null)
    setReloadNote(null)
    try {
      await api.setLlmRuntime(llmDevice)
      if (!aliveRef.current) return
      setLlmDirty(false)
      const activeJobs = countActiveJobs(jobs)
      let didReload = false
      if (activeJobs === 0) {
        didReload = await reloadLlmModel(true)
      } else {
        setReloadNote(
          `Device saved. Reload model after ${activeJobs} running job${activeJobs === 1 ? '' : 's'} finish.`,
        )
      }
      if (!didReload) {
        await refreshLlmStatus()
      }
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmBusy(false)
    }
  }

  async function reloadLlmModel(skipConfirm = false): Promise<boolean> {
    const activeJobs = countActiveJobs(jobs)
    if (!skipConfirm && activeJobs > 0) {
      const ok = window.confirm(
        `Reloading will interrupt ${activeJobs} running job${activeJobs === 1 ? '' : 's'}. Continue?`,
      )
      if (!ok) return false
    }
    setReloadBusy(true)
    setReloadErr(null)
    setReloadNote(null)
    try {
      const result = await api.reloadLlmRuntime()
      if (!aliveRef.current) return false
      if (result?.error) {
        setReloadErr(result.error)
      } else if (result?.note) {
        setReloadNote(result.note)
      }
      await refreshLlmStatus()
      return Boolean(result?.ok)
    } catch (e: any) {
      if (!aliveRef.current) return false
      setReloadErr(e?.message || String(e))
      return false
    } finally {
      if (aliveRef.current) setReloadBusy(false)
    }
  }

  async function refreshLlmModels() {
    setLlmModelsBusy(true)
    setLlmModelsErr(null)
    setLlmModelsNote(null)
    try {
      const result = await api.listLlmModels()
      if (!aliveRef.current) return
      setLlmModels(result?.models || [])
      setLlmModelsErr(result?.error || null)
      setLlmModelsNote(result?.note || null)
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmModelsErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmModelsBusy(false)
    }
  }

  async function applyLlmModel() {
    const trimmed = llmModel.trim()
    setLlmModelBusy(true)
    setLlmModelErr(null)
    setLlmModelNote(null)
    try {
      await api.setLlmModel(trimmed)
      if (!aliveRef.current) return
      setLlmModelDirty(false)
      if (trimmed) {
        setLlmModelNote('Model override saved. New jobs will use this model.')
      } else {
        setLlmModelNote('Model override cleared. Using default model.')
      }
      await refreshLlmStatus()
      await refreshLlmModels()
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmModelErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmModelBusy(false)
    }
  }

  async function clearLlmModelOverride() {
    setLlmModelBusy(true)
    setLlmModelErr(null)
    setLlmModelNote(null)
    try {
      await api.setLlmModel('')
      if (!aliveRef.current) return
      setLlmModel('')
      setLlmModelDirty(false)
      setLlmModelNote('Model override cleared. Using default model.')
      await refreshLlmStatus()
      await refreshLlmModels()
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmModelErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmModelBusy(false)
    }
  }

  async function pullLlmModel() {
    const modelName = selectedModel
    if (!modelName) {
      setPullErr('Select a model to download.')
      return
    }
    setPullBusy(true)
    setPullErr(null)
    setPullNote(null)
    setReloadErr(null)
    setReloadNote(null)
    try {
      if (!installedModelSet.has(modelName)) {
        const result = await api.pullLlmModel(modelName)
        if (!aliveRef.current) return
        if (result?.error) {
          setPullErr(result.error)
          return
        }
        setPullNote(result?.note || 'Model download finished.')
      } else {
        setPullNote('Model already installed.')
      }

      await api.setLlmModel(modelName)
      if (!aliveRef.current) return
      setLlmModel(modelName)
      setLlmModelDirty(false)
      setLlmModelNote('Model override saved. New jobs will use this model.')
      await refreshLlmStatus()
      await refreshLlmModels()

      const activeJobs = countActiveJobs(jobs)
      if (activeJobs === 0) {
        await reloadLlmModel(true)
      } else {
        setReloadNote(
          `Model set. Reload after ${activeJobs} running job${activeJobs === 1 ? '' : 's'} finish.`,
        )
      }
    } catch (e: any) {
      if (!aliveRef.current) return
      setPullErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setPullBusy(false)
    }
  }

  async function refreshLlmUtil() {
    setLlmUtilBusy(true)
    setLlmUtilErr(null)
    try {
      const util = await api.getLlmUtilization()
      if (!aliveRef.current) return
      setLlmUtil(util)
      if (util?.gpu_error) {
        setLlmUtilErr(util.gpu_error)
      }
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmUtilErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmUtilBusy(false)
    }
  }

  async function applyLlmTuning() {
    setLlmTuningBusy(true)
    setLlmTuningErr(null)
    setLlmTuningNote(null)
    try {
      await api.setLlmTuning(Math.round(llmNumCtx), Math.round(llmMaxConcurrency))
      if (!aliveRef.current) return
      setLlmTuningDirty(false)
      setLlmTuningNote('Tuning saved. New requests will use these values.')
      await refreshLlmStatus()
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmTuningErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmTuningBusy(false)
    }
  }

  async function resetLlmTuning() {
    setLlmTuningBusy(true)
    setLlmTuningErr(null)
    setLlmTuningNote(null)
    try {
      await api.setLlmTuning(null, null)
      if (!aliveRef.current) return
      setLlmTuningDirty(false)
      setLlmTuningNote('Tuning reset to defaults.')
      await refreshLlmStatus()
    } catch (e: any) {
      if (!aliveRef.current) return
      setLlmTuningErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setLlmTuningBusy(false)
    }
  }

  async function refreshJobs() {
    setJobBusy(true)
    setJobErr(null)
    try {
      const [data, active] = await Promise.all([api.listJobs(200), api.listActiveJobs()])
      const merged: Record<string, JobRecord> = {}
      for (const job of [...active, ...data]) {
        if (!job?.id) continue
        merged[job.id] = job
      }
      const list = Object.values(merged)
      if (!aliveRef.current) return
      setJobs(list)
      await refreshProgress(list)
    } catch (e: any) {
      if (!aliveRef.current) return
      setJobErr(e?.message || String(e))
    } finally {
      if (aliveRef.current) setJobBusy(false)
    }
  }

  async function refreshMeta() {
    try {
      const books = await api.listBooks()
      if (!aliveRef.current) return
      const nextBookMap: Record<string, Book> = {}
      books.forEach((b) => {
        nextBookMap[b.id] = b
      })
      setBookMap(nextBookMap)

      const chaptersAll = await Promise.all(books.map((b) => api.listChapters(b.id)))
      if (!aliveRef.current) return
      const nextChapterMap: Record<string, Chapter> = {}
      chaptersAll.flat().forEach((c) => {
        nextChapterMap[c.id] = c
      })
      setChapterMap(nextChapterMap)
    } catch (e: any) {
      if (!aliveRef.current) return
      setJobErr(e?.message || String(e))
    }
  }

  async function refreshProgress(data: JobRecord[]) {
    const running = data.filter((j) => {
      const status = normalizeStatus(j)
      return jobKind(j) === 'analysis' && (status === 'running' || status === 'queued')
    })
    if (!running.length) return

    const updates: Record<string, JobProgress> = {}
    const limit = 12
    for (const job of running.slice(0, limit)) {
      const bookId = getBookId(job)
      const chapterId = getChapterId(job)
      if (!bookId || !chapterId) continue
      const key = `${bookId}:${chapterId}`
      try {
        const txt = await api.getArtifact(bookId, chapterId, 'llm_trace.jsonl')
        if (typeof txt === 'string' && txt.trim()) {
          const parsed = parseLastTraceEvent(txt)
          updates[key] = { label: parsed.label, updated_at: job.updated_at }
        }
      } catch {
      }
    }
    if (Object.keys(updates).length && aliveRef.current) {
      setProgressByKey((prev) => ({ ...prev, ...updates }))
    }
  }

  const refreshIntervalSecClamped = Math.max(
    REFRESH_MIN_SEC,
    Math.min(REFRESH_MAX_SEC, Math.round(refreshIntervalSec)),
  )
  const refreshIntervalMs = refreshIntervalSecClamped * 1000

  useEffect(() => {
    refreshMeta()
    refreshJobs()
    refreshLlmStatus()

    if (!autoRefresh) {
      return
    }

    const jobTimer = window.setInterval(() => refreshJobs(), refreshIntervalMs)
    const metaTimer = window.setInterval(() => refreshMeta(), Math.max(30000, refreshIntervalMs * 3))
    const llmTimer = window.setInterval(() => refreshLlmStatus(), Math.max(10000, refreshIntervalMs))
    return () => {
      window.clearInterval(jobTimer)
      window.clearInterval(metaTimer)
      window.clearInterval(llmTimer)
    }
  }, [autoRefresh, refreshIntervalMs])

  useEffect(() => {
    if (activeTab !== 'runtime') return
    refreshLlmModels()
  }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'runtime') return
    refreshLlmUtil()
    if (!autoRefresh) return
    const utilTimer = window.setInterval(
      () => refreshLlmUtil(),
      Math.max(5000, refreshIntervalMs),
    )
    return () => window.clearInterval(utilTimer)
  }, [activeTab, autoRefresh, refreshIntervalMs])

  const filteredJobs = useMemo(() => {
    if (includePipeline) return jobs.filter((j) => jobKind(j) !== 'other')
    return jobs.filter((j) => jobKind(j) === 'analysis')
  }, [jobs, includePipeline])

  const runningJobs = filteredJobs.filter((j) => {
    const s = normalizeStatus(j)
    return s === 'running' || s === 'queued'
  })
  const doneJobs = filteredJobs.filter((j) => normalizeStatus(j) === 'done')
  const errorJobs = filteredJobs.filter((j) => normalizeStatus(j) === 'error')
  const queuedJobs = filteredJobs.filter((j) => normalizeStatus(j) === 'queued')
  const totalJobs = filteredJobs.length

  const jobMix = { analysis: 0, pipeline: 0, other: 0 }
  let latestUpdate = 0
  for (const job of filteredJobs) {
    jobMix[jobKind(job)] += 1
    const updated = Date.parse(job.updated_at || '')
    if (Number.isFinite(updated) && updated > latestUpdate) {
      latestUpdate = updated
    }
  }

  const mixTotal = jobMix.analysis + jobMix.pipeline + jobMix.other
  const mixAnalysisPct = mixTotal ? clampPercent((jobMix.analysis / mixTotal) * 100) : 0
  const mixPipelinePct = mixTotal ? clampPercent((jobMix.pipeline / mixTotal) * 100) : 0
  const mixOtherPct = mixTotal ? clampPercent(100 - mixAnalysisPct - mixPipelinePct) : 0
  const mixStop = mixAnalysisPct + mixPipelinePct

  const errorRate = totalJobs ? clampPercent((errorJobs.length / totalJobs) * 100) : 0
  const runningRate = totalJobs ? clampPercent((runningJobs.length / totalJobs) * 100) : 0
  const queuedRate = totalJobs ? clampPercent((queuedJobs.length / totalJobs) * 100) : 0
  const activeStop = Math.min(100, runningRate + queuedRate)

  const runningShare = totalJobs ? runningJobs.length / totalJobs : 0
  const queuedShare = totalJobs ? queuedJobs.length / totalJobs : 0
  const doneShare = totalJobs ? doneJobs.length / totalJobs : 0
  const statusStop1 = runningShare * 100
  const statusStop2 = (runningShare + queuedShare) * 100
  const statusStop3 = (runningShare + queuedShare + doneShare) * 100
  const statusPie = totalJobs
    ? `conic-gradient(#60a5fa 0 ${statusStop1}%, #f59e0b ${statusStop1}% ${statusStop2}%, #34d399 ${statusStop2}% ${statusStop3}%, #f87171 ${statusStop3}% 100%)`
    : 'rgba(148,163,184,0.2)'

  const lastJobUpdate = latestUpdate ? new Date(latestUpdate).toISOString() : null

  const nowMs = Date.now()
  const recentWindowMs = 1000 * 60 * 60
  const recentBars = [...filteredJobs]
    .sort((a, b) => {
      const ta = Date.parse(a.updated_at || '') || 0
      const tb = Date.parse(b.updated_at || '') || 0
      return tb - ta
    })
    .slice(0, 24)
    .map((job) => {
      const status = normalizeStatus(job) || 'other'
      const t = Date.parse(job.updated_at || '') || 0
      const age = t ? Math.max(0, nowMs - t) : recentWindowMs
      const ratio = t ? Math.max(0, Math.min(1, 1 - age / recentWindowMs)) : 0
      const height = 8 + Math.round(ratio * 24)
      return {
        id: job.id,
        status,
        height,
      }
    })

  const activityBuckets = new Array(12).fill(0)
  const activityWindowMs = 1000 * 60 * 120
  const bucketMs = activityWindowMs / activityBuckets.length
  for (const job of filteredJobs) {
    const t = Date.parse(job.updated_at || '')
    if (!Number.isFinite(t)) continue
    const age = nowMs - t
    if (age < 0 || age > activityWindowMs) continue
    const bucket = Math.min(
      activityBuckets.length - 1,
      Math.max(0, Math.floor((activityWindowMs - age) / bucketMs))
    )
    activityBuckets[bucket] += 1
  }
  const activityMax = Math.max(1, ...activityBuckets)

  const processorSplit = parseProcessorSplit(llmStatus)
  const processorTotal = processorSplit.total
  const processorCpuOnlyPct = processorTotal ? clampPercent((processorSplit.cpuOnly / processorTotal) * 100) : 0
  const processorGpuOnlyPct = processorTotal ? clampPercent((processorSplit.gpuOnly / processorTotal) * 100) : 0
  const processorMixedPct = processorTotal ? clampPercent((processorSplit.mixed / processorTotal) * 100) : 0
  const processorUnknownPct = processorTotal
    ? clampPercent(100 - processorCpuOnlyPct - processorGpuOnlyPct - processorMixedPct)
    : 0
  const processorStop1 = processorCpuOnlyPct
  const processorStop2 = processorCpuOnlyPct + processorGpuOnlyPct
  const processorStop3 = processorStop2 + processorMixedPct

  const mixGradient = mixTotal
    ? `linear-gradient(90deg, #60a5fa 0 ${mixAnalysisPct}%, #f59e0b ${mixAnalysisPct}% ${mixStop}%, #94a3b8 ${mixStop}% 100%)`
    : 'rgba(148,163,184,0.2)'
  const activeGradient = totalJobs
    ? `linear-gradient(90deg, #60a5fa 0 ${runningRate}%, #f59e0b ${runningRate}% ${activeStop}%, rgba(148,163,184,0.2) ${activeStop}% 100%)`
    : 'rgba(148,163,184,0.2)'
  const processorGradient = processorTotal
    ? `linear-gradient(90deg, #38bdf8 0 ${processorStop1}%, #22c55e ${processorStop1}% ${processorStop2}%, #fbbf24 ${processorStop2}% ${processorStop3}%, #94a3b8 ${processorStop3}% 100%)`
    : 'rgba(148,163,184,0.2)'
  const offloadGradient = processorSplit.offloadKnown
    ? `linear-gradient(90deg, #38bdf8 0 ${processorSplit.cpuOffloadPct}%, #22c55e ${processorSplit.cpuOffloadPct}% 100%)`
    : 'rgba(148,163,184,0.2)'
  const installedModelNames = useMemo(
    () => llmModels.map((model) => model.name).filter((name): name is string => Boolean(name)),
    [llmModels],
  )
  const installedModelSet = useMemo(() => new Set(installedModelNames), [installedModelNames])
  const downloadCatalog = useMemo(
    () => SUGGESTED_MODELS.filter((name) => !installedModelSet.has(name)),
    [installedModelSet],
  )
  const selectedModel = llmModel.trim()
  const selectedInstalled = Boolean(selectedModel && installedModelSet.has(selectedModel))
  const catalogValue =
    selectedModel && (installedModelSet.has(selectedModel) || SUGGESTED_MODELS.includes(selectedModel))
      ? selectedModel
      : ''
  const datalistModels = useMemo(() => {
    const set = new Set<string>()
    installedModelNames.forEach((name) => set.add(name))
    SUGGESTED_MODELS.forEach((name) => set.add(name))
    return Array.from(set)
  }, [installedModelNames])
  const gpuList = llmUtil?.gpus || []
  const primaryGpu = useMemo(() => {
    if (!gpuList.length) return null
    return [...gpuList].sort((a, b) => (b.memory_used || 0) - (a.memory_used || 0))[0]
  }, [gpuList])
  const effectiveNumCtx = typeof llmStatus?.ollama_num_ctx === 'number' ? llmStatus.ollama_num_ctx : llmNumCtx
  const effectiveConcurrency =
    typeof llmStatus?.max_concurrency === 'number' ? llmStatus.max_concurrency : llmMaxConcurrency
  const runtimeNumCtx =
    typeof llmStatus?.runtime_ollama_num_ctx === 'number' ? llmStatus.runtime_ollama_num_ctx : null
  const runtimeConcurrency =
    typeof llmStatus?.runtime_max_concurrency === 'number' ? llmStatus.runtime_max_concurrency : null
  const tuningOverrideMismatch =
    (runtimeNumCtx !== null && runtimeNumCtx !== effectiveNumCtx) ||
    (runtimeConcurrency !== null && runtimeConcurrency !== effectiveConcurrency)
  const canReload = (llmStatus?.provider || 'ollama') === 'ollama'
  const prefersGpu = (llmStatus?.device_preference || llmDevice) === 'gpu'
  const showGpuLimitNote =
    prefersGpu && processorTotal > 0 && processorSplit.offloadKnown && processorSplit.cpuOffloadPct > 0

  function chapterLabel(job: JobRecord): string {
    const bookId = getBookId(job)
    const chapterId = getChapterId(job)
    if (chapterId && chapterMap[chapterId]?.title) return chapterMap[chapterId]!.title
    return chapterId || 'Unknown chapter'
  }

  function bookLabel(job: JobRecord): string {
    const bookId = getBookId(job)
    if (bookId && bookMap[bookId]?.title) return bookMap[bookId]!.title
    return bookId || 'Unknown book'
  }

  function progressLabel(job: JobRecord): string {
    const bookId = getBookId(job)
    const chapterId = getChapterId(job)
    if (!bookId || !chapterId) return job.status
    const key = `${bookId}:${chapterId}`
    return progressByKey[key]?.label || job.status
  }

  function jobDurationMs(job: JobRecord): number | null {
    if (typeof job.duration_ms === 'number' && Number.isFinite(job.duration_ms)) {
      return Math.max(0, job.duration_ms)
    }
    const started = parseIsoMs(job.started_at)  -  parseIsoMs(job.created_at)
    const finished = parseIsoMs(job.finished_at)  -  parseIsoMs(job.updated_at)
    if (started === null || finished === null) return null
    return Math.max(0, finished - started)
  }

  function jobElapsedMs(job: JobRecord): number | null {
    const started = parseIsoMs(job.started_at)  -  parseIsoMs(job.created_at)
    if (started === null) return null
    return Math.max(0, Date.now() - started)
  }

  function jobTimingLabel(job: JobRecord): string | null {
    const status = normalizeStatus(job)
    if (status === 'done' || status === 'error') {
      const duration = jobDurationMs(job)
      return duration === null ? null : `took ${formatDurationMs(duration)}`
    }
    if (status === 'running' || status === 'queued') {
      const elapsed = jobElapsedMs(job)
      if (elapsed === null) return null
      const prefix = status === 'queued' ? 'queued' : 'elapsed'
      return `${prefix} ${formatDurationMs(elapsed)}`
    }
    return null
  }

  function canStopJob(job: JobRecord): boolean {
    const status = normalizeStatus(job)
    if (status !== 'running' && status !== 'queued') return false
    return Boolean(getBookId(job) && getChapterId(job))
  }

  async function stopJob(job: JobRecord) {
    const jobId = job?.id
    const bookId = getBookId(job)
    const chapterId = getChapterId(job)
    if (!jobId || !bookId || !chapterId) {
      setStopErr('Unable to stop this job.')
      return
    }
    if (!canStopJob(job)) return
    setStopErr(null)
    setStopBusy((prev) => ({ ...prev, [jobId]: true }))
    try {
      await api.setAnalyzeControl(bookId, chapterId, 'stop')
      if (!aliveRef.current) return
      await refreshJobs()
    } catch (e: any) {
      if (!aliveRef.current) return
      setStopErr(e?.message || 'Unable to stop analysis.')
    } finally {
      if (aliveRef.current) {
        setStopBusy((prev) => {
          const next = { ...prev }
          delete next[jobId]
          return next
        })
      }
    }
  }

  const sidebarContent = (
    <>
      <div>
        <h3 style={{ margin: 0 }}>Operations console</h3>
        <div className="small muted" style={{ marginTop: 6 }}>
          Main overview with focused tabs for signals, runtime, and jobs.
        </div>
      </div>
      <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
        <button
          type="button"
          className={activeTab === 'overview' ? 'sm' : 'secondary sm'}
          onClick={() => setActiveTab('overview')}
          aria-pressed={activeTab === 'overview'}
          style={{ textAlign: 'left', width: '100%' }}
        >
          Overview
        </button>
        <button
          type="button"
          className={activeTab === 'signals' ? 'sm' : 'secondary sm'}
          onClick={() => setActiveTab('signals')}
          aria-pressed={activeTab === 'signals'}
          style={{ textAlign: 'left', width: '100%' }}
        >
          Signals
        </button>
        <button
          type="button"
          className={activeTab === 'runtime' ? 'sm' : 'secondary sm'}
          onClick={() => setActiveTab('runtime')}
          aria-pressed={activeTab === 'runtime'}
          style={{ textAlign: 'left', width: '100%' }}
        >
          Runtime
        </button>
        <button
          type="button"
          className={activeTab === 'jobs' ? 'sm' : 'secondary sm'}
          onClick={() => setActiveTab('jobs')}
          aria-pressed={activeTab === 'jobs'}
          style={{ textAlign: 'left', width: '100%' }}
        >
          Jobs
        </button>
      </div>
    </>
  )

  return (
    <div style={{ position: 'relative' }}>
      {sidebarDocked ? (
        <aside
          className="card"
          style={{
            position: 'fixed',
            left: SIDEBAR_GAP,
            top: 84,
            width: SIDEBAR_WIDTH,
            maxHeight: 'calc(100vh - 120px)',
            overflow: 'auto',
            zIndex: 20,
          }}
        >
          {sidebarContent}
        </aside>
      ) : null}
      <div className="container">
        <div className="card" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0 }}>Analysis Monitor</h2>
              <div className="small muted" style={{ marginTop: 6 }}>
                Live progress for running LLM analyses across all books.
              </div>
            </div>
            <div className="row" style={{ alignItems: 'center' }}>
              <Link to="/books" className="btn secondary sm">
                Library
              </Link>
            </div>
          </div>
        </div>

        {!sidebarDocked ? (
          <div className="card" style={{ marginBottom: 12 }}>
            {sidebarContent}
          </div>
        ) : null}

        <div style={{ minWidth: 320 }}>
          {activeTab === 'overview' ? (
            <div className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>Operations overview</h3>
            <div className="small muted" style={{ marginTop: 6 }}>
              Live posture for analysis signals and runtime health.
            </div>
          </div>
            <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="badge">total {totalJobs}</span>
              <span className="badge">running {runningJobs.length}</span>
              <span className="badge">queued {queuedJobs.length}</span>
              <span className="badge">done {doneJobs.length}</span>
              <span className="badge">error {errorJobs.length}</span>
            </div>
          </div>

        <div className="row" style={{ marginTop: 8, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="small muted">last update {lastJobUpdate ? formatAge(lastJobUpdate) : '-'}</span>
        </div>

        <div
          style={{
            marginTop: 12,
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          }}
        >
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Active streams</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 6 }}>{runningJobs.length}</div>
            <div className="small muted">{queuedJobs.length} queued</div>
            <div
              style={{ marginTop: 8, height: 8, borderRadius: 999, background: activeGradient }}
              title={`running ${runningRate}% | queued ${queuedRate}%`}
            />
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Threat posture</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  fontWeight: 600,
                  background: `conic-gradient(#f87171 0 ${errorRate}%, rgba(148,163,184,0.2) ${errorRate}% 100%)`,
                }}
              >
                {errorRate}%
              </div>
              <div>
                <div style={{ fontWeight: 600 }}>{errorJobs.length} alerts</div>
                <div className="small muted">{totalJobs} signals</div>
              </div>
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Signal mix</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              <span className="badge">analysis {jobMix.analysis}</span>
              <span className="badge">pipeline {jobMix.pipeline}</span>
              <span className="badge">other {jobMix.other}</span>
            </div>
            <div
              style={{ marginTop: 8, height: 8, borderRadius: 999, background: mixGradient }}
              title={`analysis ${mixAnalysisPct}% | pipeline ${mixPipelinePct}% | other ${mixOtherPct}%`}
            />
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">LLM processor split</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              <span className="badge">cpu-only {processorSplit.cpuOnly}</span>
              <span className="badge">gpu-only {processorSplit.gpuOnly}</span>
              <span className="badge">mixed {processorSplit.mixed}</span>
              <span className="badge">unknown {processorSplit.unknown}</span>
            </div>
            <div className="small muted" style={{ marginTop: 6 }}>
              {processorTotal ? `${processorTotal} active model${processorTotal === 1 ? '' : 's'}` : 'No running models'}
            </div>
            <div
              style={{ marginTop: 8, height: 8, borderRadius: 999, background: processorGradient }}
              title={`cpu-only ${processorCpuOnlyPct}% | gpu-only ${processorGpuOnlyPct}% | mixed ${processorMixedPct}% | unknown ${processorUnknownPct}%`}
            />
          </div>
        </div>

        <div
          style={{
            marginTop: 12,
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          }}
        >
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Status distribution</div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
              <div
                style={{
                  width: 96,
                  height: 96,
                  borderRadius: '50%',
                  background: statusPie,
                  flexShrink: 0,
                }}
              />
              <div style={{ display: 'grid', gap: 6 }}>
                <div className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: '#60a5fa' }} />
                  running {runningJobs.length}
                </div>
                <div className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: '#f59e0b' }} />
                  queued {queuedJobs.length}
                </div>
                <div className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: '#34d399' }} />
                  done {doneJobs.length}
                </div>
                <div className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: '#f87171' }} />
                  error {errorJobs.length}
                </div>
              </div>
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div className="small muted">Recent outcomes</div>
              <div className="small muted">last {recentBars.length}</div>
            </div>
            {recentBars.length === 0 ? (
              <p className="muted" style={{ marginTop: 10 }}>
                No recent signals.
              </p>
            ) : (
              <div
                style={{
                  marginTop: 10,
                  display: 'grid',
                  gridTemplateColumns: `repeat(${recentBars.length}, minmax(0, 1fr))`,
                  gap: 4,
                  alignItems: 'end',
                  height: 40,
                }}
              >
                {recentBars.map((bar) => (
                  <div
                    key={`overview-${bar.id}`}
                    title={bar.status}
                    style={{
                      height: Math.max(6, Math.round(bar.height * 0.8)),
                      background: STATUS_COLORS[bar.status] || STATUS_COLORS.other,
                      borderRadius: 3,
                      opacity: bar.status === 'queued' ? 0.8 : 1,
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div className="small muted">Throughput window</div>
              <div className="small muted">last 2h</div>
            </div>
            <div
              style={{
                marginTop: 10,
                display: 'grid',
                gridTemplateColumns: `repeat(${activityBuckets.length}, minmax(0, 1fr))`,
                gap: 6,
                alignItems: 'end',
                height: 40,
              }}
            >
              {activityBuckets.map((count, idx) => {
                const height = Math.max(6, Math.round((count / activityMax) * 36))
                return (
                  <div
                    key={`overview-bucket-${idx}`}
                    title={`${count} events`}
                    style={{
                      height,
                      background: count ? '#38bdf8' : 'rgba(148,163,184,0.2)',
                      borderRadius: 3,
                    }}
                  />
                )
              })}
            </div>
          </div>
        </div>

        </div>
      ) : null}

      {activeTab === 'signals' ? (
        <div className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>Signal intelligence</h3>
            <div className="small muted" style={{ marginTop: 6 }}>
              Outcome history and throughput from recent activity.
            </div>
          </div>
        </div>

        <div className="row" style={{ marginTop: 8, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="badge">analysis {jobMix.analysis}</span>
          <span className="badge">pipeline {jobMix.pipeline}</span>
          <span className="badge">other {jobMix.other}</span>
          <span className="small muted">last update {lastJobUpdate ? formatAge(lastJobUpdate) : '-'}</span>
        </div>

        <div
          style={{
            marginTop: 12,
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          }}
        >
          <div className="card" style={{ padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div className="small muted">Recent outcomes</div>
              <div className="small muted">last {recentBars.length}</div>
            </div>
            {recentBars.length === 0 ? (
              <p className="muted" style={{ marginTop: 10 }}>
                No recent signals.
              </p>
            ) : (
              <div
                style={{
                  marginTop: 10,
                  display: 'grid',
                  gridTemplateColumns: `repeat(${recentBars.length}, minmax(0, 1fr))`,
                  gap: 4,
                  alignItems: 'end',
                  height: 54,
                }}
              >
                {recentBars.map((bar) => (
                  <div
                    key={bar.id}
                    title={bar.status}
                    style={{
                      height: bar.height,
                      background: STATUS_COLORS[bar.status] || STATUS_COLORS.other,
                      borderRadius: 3,
                      opacity: bar.status === 'queued' ? 0.8 : 1,
                    }}
                  />
                ))}
              </div>
            )}
            <div className="small muted" style={{ marginTop: 6 }}>
              running, queued, done, error
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div className="small muted">Throughput window</div>
              <div className="small muted">last 2h</div>
            </div>
            <div
              style={{
                marginTop: 10,
                display: 'grid',
                gridTemplateColumns: `repeat(${activityBuckets.length}, minmax(0, 1fr))`,
                gap: 6,
                alignItems: 'end',
                height: 54,
              }}
            >
              {activityBuckets.map((count, idx) => {
                const height = Math.max(6, Math.round((count / activityMax) * 48))
                return (
                  <div
                    key={`bucket-${idx}`}
                    title={`${count} events`}
                    style={{
                      height,
                      background: count ? '#38bdf8' : 'rgba(148,163,184,0.2)',
                      borderRadius: 3,
                    }}
                  />
                )
              })}
            </div>
            <div className="small muted" style={{ marginTop: 6 }}>
              10 minute buckets
            </div>
          </div>
        </div>
        </div>
      ) : null}

      {activeTab === 'runtime' ? (
        <div className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>LLM Runtime</h3>
            <div className="small muted" style={{ marginTop: 6 }}>
              Provider {llmStatus?.provider || '-'} | Model {llmStatus?.model || '-'}
            </div>
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            <button className="secondary sm" onClick={refreshLlmStatus} disabled={llmBusy}>
              {llmBusy ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              className="secondary sm"
              onClick={() => reloadLlmModel()}
              disabled={reloadBusy || !canReload}
              title={canReload ? 'Reload the active model to apply device changes.' : 'Reload only supports Ollama.'}
            >
              {reloadBusy ? 'Reloading...' : 'Reload model'}
            </button>
            <button className="sm" onClick={applyLlmDevice} disabled={llmBusy || !llmDirty}>
              Apply
            </button>
          </div>
        </div>

        <div
          style={{
            marginTop: 12,
            display: 'grid',
            gap: 10,
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          }}
        >
          <div className="card" style={{ padding: 10 }}>
            <div className="small muted">Active models</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{processorTotal}</div>
            <div className="small muted">
              {llmStatus?.usage?.checked_at ? `checked ${formatAge(llmStatus.usage.checked_at)}` : 'no usage data'}
            </div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div className="small muted">CPU-only models</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{processorSplit.cpuOnly}</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div className="small muted">GPU-only models</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{processorSplit.gpuOnly}</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div className="small muted">Mixed models</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{processorSplit.mixed}</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div className="small muted">Preference</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{llmStatus?.device_preference || llmDevice}</div>
            <div className="small muted">
              {llmStatus?.runtime_updated_at ? `saved ${formatAge(llmStatus.runtime_updated_at)}` : 'not saved'}
            </div>
          </div>
        </div>

        <div className="row" style={{ marginTop: 10, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            Device
            <select
              value={llmDevice}
              onChange={(e) => {
                setLlmDevice(e.target.value as 'auto' | 'cpu' | 'gpu')
                setLlmDirty(true)
              }}
            >
              <option value="auto">Auto</option>
              <option value="gpu">GPU</option>
              <option value="cpu">CPU</option>
            </select>
          </label>
          {llmStatus?.runtime_updated_at ? (
            <span className="small muted">saved {formatAge(llmStatus.runtime_updated_at)}</span>
          ) : null}
          {llmErr ? <span className="small" style={{ color: '#ffb2b2' }}>{llmErr}</span> : null}
          {reloadErr ? <span className="small" style={{ color: '#ffb2b2' }}>{reloadErr}</span> : null}
          {reloadNote ? <span className="small muted">{reloadNote}</span> : null}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          CPU forces Ollama to run on the CPU. GPU offloads to the GPU when available and applies on the next model load.
          Reload the model to apply device changes immediately.
        </div>
        {showGpuLimitNote ? (
          <div className="small muted" style={{ marginTop: 6 }}>
            GPU preference is set, but models are partially on CPU. This usually means the model does not fit in VRAM.
          </div>
        ) : null}

        <div className="card" style={{ marginTop: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Utilization</div>
              <div className="small muted" style={{ marginTop: 6 }}>
                Live CPU/GPU usage while analyses are running.
              </div>
            </div>
            <div className="row" style={{ alignItems: 'center', gap: 8 }}>
              <button className="secondary sm" onClick={refreshLlmUtil} disabled={llmUtilBusy}>
                {llmUtilBusy ? 'Refreshing...' : 'Refresh'}
              </button>
              {llmUtil?.checked_at ? (
                <span className="small muted">checked {formatAge(llmUtil.checked_at)}</span>
              ) : null}
            </div>
          </div>
          <div
            style={{
              marginTop: 12,
              display: 'grid',
              gap: 10,
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            }}
          >
            <div className="card" style={{ padding: 10 }}>
              <div className="small muted">CPU utilization</div>
              <div style={{ fontSize: 20, fontWeight: 600 }}>{formatPercent(llmUtil?.cpu?.percent)}</div>
              {llmUtil?.cpu?.error ? <div className="small muted">{llmUtil.cpu.error}</div> : null}
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="small muted">GPU utilization</div>
              <div style={{ fontSize: 20, fontWeight: 600 }}>
                {primaryGpu ? formatPercent(primaryGpu.utilization  -  null) : '-'}
              </div>
              <div className="small muted">
                {primaryGpu
                  ? `${formatGiB(primaryGpu.memory_used  -  null)} / ${formatGiB(primaryGpu.memory_total  -  null)} VRAM`
                  : 'No GPU data'}
              </div>
              {primaryGpu?.temperature !== null && primaryGpu?.temperature !== undefined ? (
                <div className="small muted">{primaryGpu.temperature}°C</div>
              ) : null}
            </div>
          </div>
          {llmUtilErr ? <div className="small" style={{ color: '#ffb2b2', marginTop: 8 }}>{llmUtilErr}</div> : null}
          {gpuList.length > 1 ? (
            <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
              {gpuList.map((gpu) => (
                <div key={`gpu-${gpu.index}`} className="row" style={{ justifyContent: 'space-between' }}>
                  <div className="small">{gpu.name || `GPU ${gpu.index}`}</div>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="badge">{formatPercent(gpu.utilization  -  null)}</span>
                    <span className="badge">
                      {formatGiB(gpu.memory_used  -  null)} / {formatGiB(gpu.memory_total  -  null)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="card" style={{ marginTop: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Model control</div>
              <div className="small muted" style={{ marginTop: 6 }}>
                Active model {llmStatus?.model || '-'}
              </div>
            </div>
            <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button className="secondary sm" onClick={refreshLlmModels} disabled={llmModelsBusy || !canReload}>
                {llmModelsBusy ? 'Refreshing...' : 'Refresh models'}
              </button>
              <button
                className="secondary sm"
                onClick={clearLlmModelOverride}
                disabled={llmModelBusy || !llmModelOverride || !canReload}
              >
                Use default
              </button>
              <button className="sm" onClick={applyLlmModel} disabled={llmModelBusy || !llmModelDirty || !canReload}>
                Apply model
              </button>
            </div>
          </div>
          <div
            style={{
              marginTop: 12,
              display: 'grid',
              gap: 12,
              gridTemplateColumns: 'minmax(240px, 1.1fr) minmax(220px, 0.9fr)',
              alignItems: 'start',
            }}
          >
            <div>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Model catalog
              </div>
              <select
                size={8}
                value={catalogValue}
                onChange={(e) => {
                  setLlmModel(e.target.value)
                  setLlmModelDirty(true)
                }}
                disabled={!canReload}
                style={{ width: '100%', minWidth: 240 }}
              >
                <option value="">Select a model...</option>
                <optgroup label={`Installed (${installedModelNames.length})`}>
                  {installedModelNames.length ? (
                    installedModelNames.map((name, idx) => (
                      <option key={`installed-${name}-${idx}`} value={name}>
                        {name}
                      </option>
                    ))
                  ) : (
                    <option value="" disabled>
                      No installed models
                    </option>
                  )}
                </optgroup>
                <optgroup label="Suggested downloads">
                  {downloadCatalog.length ? (
                    downloadCatalog.map((name, idx) => (
                      <option key={`suggested-${name}-${idx}`} value={name}>
                        {name}
                      </option>
                    ))
                  ) : (
                    <option value="" disabled>
                      All suggested models installed
                    </option>
                  )}
                </optgroup>
              </select>
              <div className="small muted" style={{ marginTop: 6 }}>
                {llmModels.length ? `${llmModels.length} installed` : 'no local models'}
              </div>
            </div>
            <div style={{ display: 'grid', gap: 10 }}>
              <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                Selected model
                <input
                  list="llm-models"
                  value={llmModel}
                  onChange={(e) => {
                    setLlmModel(e.target.value)
                    setLlmModelDirty(true)
                  }}
                  placeholder="e.g. llama3.1:8b"
                  disabled={!canReload}
                  style={{ minWidth: 220 }}
                />
              </label>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  className="secondary sm"
                  onClick={pullLlmModel}
                  disabled={pullBusy || !canReload || !selectedModel}
                >
                  {pullBusy ? 'Downloading...' : selectedInstalled ? 'Activate' : 'Download & activate'}
                </button>
                <span className="small muted">{selectedInstalled ? 'installed' : 'not installed'}</span>
              </div>
              <div className="small muted">
                Downloading also sets the active model. Reload to apply immediately if jobs are idle.
              </div>
            </div>
          </div>
          <div className="row" style={{ marginTop: 10, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            {llmModelsNote ? <span className="small muted">{llmModelsNote}</span> : null}
            {llmModelsErr ? <span className="small" style={{ color: '#ffb2b2' }}>{llmModelsErr}</span> : null}
            {llmModelErr ? <span className="small" style={{ color: '#ffb2b2' }}>{llmModelErr}</span> : null}
            {llmModelNote ? <span className="small muted">{llmModelNote}</span> : null}
            {pullErr ? <span className="small" style={{ color: '#ffb2b2' }}>{pullErr}</span> : null}
            {pullNote ? <span className="small muted">{pullNote}</span> : null}
          </div>
          {!canReload ? (
            <div className="small muted" style={{ marginTop: 6 }}>
              Model management is only available for Ollama.
            </div>
          ) : null}
          <datalist id="llm-models">
            {datalistModels.map((name, idx) => (
              <option key={`${name}-${idx}`} value={name} />
            ))}
          </datalist>
          <div className="small muted" style={{ marginTop: 6 }}>
            Override {llmModelOverride || 'none'}
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            Smaller or more quantized models are more likely to fit fully on GPU.
          </div>
        </div>

        <div className="card" style={{ marginTop: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Performance tuning</div>
              <div className="small muted" style={{ marginTop: 6 }}>
                Adjust context length and concurrency for new requests.
              </div>
            </div>
            <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button className="secondary sm" onClick={resetLlmTuning} disabled={llmTuningBusy || !canReload}>
                Reset
              </button>
              <button className="sm" onClick={applyLlmTuning} disabled={llmTuningBusy || !llmTuningDirty || !canReload}>
                Apply tuning
              </button>
            </div>
          </div>
          <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
            <div>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Context length (tokens)
              </div>
              <div className="row" style={{ gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="range"
                  min={NUM_CTX_MIN}
                  max={NUM_CTX_MAX}
                  step={NUM_CTX_STEP}
                  value={llmNumCtx}
                  onChange={(e) => {
                    setLlmNumCtx(Number(e.target.value))
                    setLlmTuningDirty(true)
                  }}
                  disabled={!canReload}
                  style={{ flex: 1, minWidth: 220 }}
                />
                <input
                  type="number"
                  min={NUM_CTX_MIN}
                  max={NUM_CTX_MAX}
                  step={NUM_CTX_STEP}
                  value={llmNumCtx}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    if (!Number.isFinite(next)) return
                    setLlmNumCtx(Math.max(NUM_CTX_MIN, Math.min(NUM_CTX_MAX, next)))
                    setLlmTuningDirty(true)
                  }}
                  disabled={!canReload}
                  style={{ width: 120 }}
                />
              </div>
            </div>
            <div>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Max concurrency
              </div>
              <div className="row" style={{ gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="range"
                  min={CONCURRENCY_MIN}
                  max={CONCURRENCY_MAX}
                  step={1}
                  value={llmMaxConcurrency}
                  onChange={(e) => {
                    setLlmMaxConcurrency(Number(e.target.value))
                    setLlmTuningDirty(true)
                  }}
                  disabled={!canReload}
                  style={{ flex: 1, minWidth: 220 }}
                />
                <input
                  type="number"
                  min={CONCURRENCY_MIN}
                  max={CONCURRENCY_MAX}
                  step={1}
                  value={llmMaxConcurrency}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    if (!Number.isFinite(next)) return
                    setLlmMaxConcurrency(Math.max(CONCURRENCY_MIN, Math.min(CONCURRENCY_MAX, next)))
                    setLlmTuningDirty(true)
                  }}
                  disabled={!canReload}
                  style={{ width: 120 }}
                />
              </div>
            </div>
          </div>
          <div className="row" style={{ marginTop: 10, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="small muted">effective ctx {effectiveNumCtx}</span>
            <span className="small muted">effective concurrency {effectiveConcurrency}</span>
            {llmTuningErr ? <span className="small" style={{ color: '#ffb2b2' }}>{llmTuningErr}</span> : null}
            {llmTuningNote ? <span className="small muted">{llmTuningNote}</span> : null}
          </div>
          {tuningOverrideMismatch ? (
            <div className="small muted" style={{ marginTop: 6 }}>
              Runtime overrides differ from effective values. An environment variable may be overriding these settings.
            </div>
          ) : null}
        </div>

        <div style={{ marginTop: 10 }}>
          <div className="small muted" style={{ marginBottom: 6 }}>
            Active models (Ollama)
            {llmStatus?.usage?.checked_at ? (
              <span style={{ marginLeft: 6 }}>| checked {formatAge(llmStatus.usage.checked_at)}</span>
            ) : null}
          </div>
          <div className="small muted" style={{ marginBottom: 6 }}>
            Processor shows model offload (CPU/GPU), not system utilization.
          </div>
          {llmStatus?.usage?.error ? (
            <div className="small" style={{ color: '#ffb2b2' }}>{llmStatus.usage.error}</div>
          ) : llmStatus?.usage?.note ? (
            <div className="small muted">{llmStatus.usage.note}</div>
          ) : (llmStatus?.usage?.models || []).length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>No running models.</p>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              {processorSplit.offloadKnown ? (
                <div>
                  <div className="small muted">Offload mix</div>
                  <div className="small" style={{ marginTop: 4 }}>
                    {processorSplit.cpuOffloadPct}% CPU / {processorSplit.gpuOffloadPct}% GPU
                  </div>
                  <div
                    style={{
                      marginTop: 6,
                      height: 6,
                      borderRadius: 999,
                      background: offloadGradient,
                    }}
                  />
                </div>
              ) : null}
              <div style={{ display: 'grid', gap: 6 }}>
                {(llmStatus?.usage?.models || []).map((m, idx) => (
                  <div key={`${m.id || m.name || idx}`} className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="small" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.name || 'unknown'}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {m.processor ? <span className="badge">{m.processor}</span> : <span className="badge">unknown</span>}
                      {m.context ? <span className="badge">{m.context}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        </div>
      ) : null}

      {activeTab === 'jobs' ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <h3 style={{ margin: 0 }}>Job control</h3>
                <div className="small muted" style={{ marginTop: 6 }}>
                  Refresh and filter active work.
                </div>
              </div>
              <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                <button className="secondary sm" onClick={refreshJobs} disabled={jobBusy || autoRefresh}>
                  {autoRefresh ? 'Auto refresh on' : jobBusy ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>
            </div>
            <div className="row" style={{ marginTop: 10, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
                auto refresh
              </label>
              <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                refresh every
                <input
                  type="number"
                  min={REFRESH_MIN_SEC}
                  max={REFRESH_MAX_SEC}
                  step={1}
                  inputMode="numeric"
                  value={refreshIntervalSec}
                  onChange={(e) => {
                    const next = Math.round(Number(e.target.value))
                    if (!Number.isFinite(next)) return
                    setRefreshIntervalSec(Math.max(REFRESH_MIN_SEC, Math.min(REFRESH_MAX_SEC, next)))
                  }}
                  disabled={!autoRefresh}
                  style={{ width: 80 }}
                />
                s
              </label>
              <label className="small muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={includePipeline}
                  onChange={(e) => setIncludePipeline(e.target.checked)}
                />
                include pipeline jobs
              </label>
              {jobErr ? <span className="small" style={{ color: '#ffb2b2' }}>{jobErr}</span> : null}
              {stopErr ? <span className="small" style={{ color: '#ffb2b2' }}>{stopErr}</span> : null}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gap: 12,
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              alignItems: 'start',
            }}
          >
            <div className="card" style={{ minWidth: 320 }}>
              <h3 style={{ marginTop: 0 }}>Active analyses</h3>
              {runningJobs.length === 0 ? (
                <p className="muted">No analyses running.</p>
              ) : (
                <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
                  {runningJobs.map((job) => {
                    const bookId = getBookId(job)
                    const chapterId = getChapterId(job)
                    const key = `${bookId || ''}:${chapterId || ''}`
                    const canStop = canStopJob(job)
                    const isStopping = Boolean(job.id && stopBusy[job.id])
                    const timingLabel = jobTimingLabel(job)
                    const updatedLabel = formatAge(job.updated_at)
                    return (
                      <div key={job.id} className="card" style={{ borderColor: 'rgba(59,130,246,0.35)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600 }}>{chapterLabel(job)}</div>
                            <div className="small muted">{bookLabel(job)}</div>
                            <div className="small muted" style={{ marginTop: 6 }}>
                              {progressLabel(job)}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div className="badge">{job.status}</div>
                            <div className="small muted" style={{ marginTop: 6 }}>
                              updated {updatedLabel}
                            </div>
                            {timingLabel ? (
                              <div className="small muted" style={{ marginTop: 4 }}>
                                {timingLabel}
                              </div>
                            ) : null}
                          </div>
                        </div>
                        {bookId && chapterId ? (
                          <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <Link to={`/books/${bookId}/chapters/${chapterId}`} className="btn secondary sm">
                              Open chapter
                            </Link>
                            {progressByKey[key]?.label ? <span className="badge">{progressByKey[key]!.label}</span> : null}
                            {canStop ? (
                              <button className="secondary sm" onClick={() => stopJob(job)} disabled={isStopping}>
                                {isStopping ? 'Stopping...' : 'Stop'}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="card" style={{ minWidth: 320 }}>
              <h3 style={{ marginTop: 0 }}>Recent jobs</h3>
              {filteredJobs.length === 0 ? (
                <p className="muted">No recent jobs.</p>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {filteredJobs.slice(0, 40).map((job) => {
                    const bookId = getBookId(job)
                    const chapterId = getChapterId(job)
                    const canStop = canStopJob(job)
                    const isStopping = Boolean(job.id && stopBusy[job.id])
                    const timingLabel = jobTimingLabel(job)
                    const updatedLabel = formatAge(job.updated_at)
                    return (
                      <div key={job.id} className="chapterRow">
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{chapterLabel(job)}</div>
                          <div className="small muted">{bookLabel(job)}</div>
                          <div className="small muted" style={{ marginTop: 4 }}>
                            {job.type} - {job.status}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div className="small muted">{timingLabel || `updated ${updatedLabel}`}</div>
                          {timingLabel ? (
                            <div className="small muted" style={{ marginTop: 2 }}>
                              updated {updatedLabel}
                            </div>
                          ) : null}
                          <div style={{ marginTop: 6, display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                            {bookId && chapterId ? (
                              <Link to={`/books/${bookId}/chapters/${chapterId}`} className="btn secondary sm">
                                Open
                              </Link>
                            ) : null}
                            {canStop ? (
                              <button className="secondary sm" onClick={() => stopJob(job)} disabled={isStopping}>
                                {isStopping ? 'Stopping...' : 'Stop'}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
        </div>
      </div>
    </div>
  )
}
