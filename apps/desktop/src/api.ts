export type Book = {
  id: string
  title: string
  created_at: string
  updated_at: string
  metadata: Record<string, any>
  source: Record<string, any>
}

export type BookStats = {
  chapters: number
  raw: number
  pipeline: number
}

export type BookOverview = Book & {
  stats?: BookStats
}

export type Chapter = {
  id: string
  book_id: string
  title: string
  volume_number?: number | null
  order?: number | null
  chapter_number?: number | null
  part?: number | null
  unlock_on?: string | null
  created_at: string
  updated_at: string
  has_raw: boolean
  pipeline: Record<string, any>
}

export type CharacterEntry = {
  id?: string
  entity_id?: string
  name?: string
  display_name?: string
  aliases?: string[]
  voice_id?: string
  rank?: number
  notes?: string
  [key: string]: any
}

export type CharacterEntity = {
  id?: string
  name?: string
  display_name?: string
  aliases?: string[]
  rank?: number
  primary_persona_id?: string
  notes?: string
  [key: string]: any
}

export type VoiceProfile = {
  id?: string
  label?: string
  gender?: string
  age?: string
  tone?: string
  notes?: string
  [key: string]: any
}

export type VoiceRegistry = {
  version?: string
  voices: VoiceProfile[]
}

export type JobRecord = {
  id: string
  type: string
  status: 'queued' | 'running' | 'done' | 'error'
  created_at: string
  updated_at: string
  payload: Record<string, any>
  error?: string | null
  started_at?: string | null
  finished_at?: string | null
  duration_ms?: number | null
}

export type LlmRuntime = {
  device_preference: 'auto' | 'cpu' | 'gpu'
  model_override?: string | null
  ollama_num_ctx?: number | null
  max_concurrency?: number | null
  updated_at?: string
}

export type LlmUsageModel = {
  name: string
  id?: string
  size?: string
  processor?: string
  context?: string
  until?: string
}

export type LlmUsage = {
  models: LlmUsageModel[]
  checked_at?: string
  error?: string
  note?: string
}

export type LlmStatus = {
  provider: string
  model: string
  device_preference: 'auto' | 'cpu' | 'gpu'
  model_override?: string | null
  runtime_updated_at?: string
  ollama_num_ctx?: number
  max_concurrency?: number
  runtime_ollama_num_ctx?: number | null
  runtime_max_concurrency?: number | null
  usage: LlmUsage
}

export type LlmUtilizationGpu = {
  index: number
  name?: string
  utilization?: number | null
  memory_utilization?: number | null
  memory_used?: number | null
  memory_total?: number | null
  memory_percent?: number | null
  temperature?: number | null
}

export type LlmUtilization = {
  checked_at?: string
  cpu?: {
    percent?: number | null
    error?: string
  }
  gpus?: LlmUtilizationGpu[]
  gpu_error?: string
}

export type LlmModelEntry = {
  name: string
  id?: string
  size?: string
  modified?: string
}

export type LlmModels = {
  models: LlmModelEntry[]
  checked_at?: string
  error?: string
  note?: string
}

export type LlmReload = {
  ok: boolean
  model: string
  error?: string
  note?: string
}

export type LlmPull = {
  ok: boolean
  model: string
  error?: string
  note?: string
}

export type CharacterBible = {
  version?: string
  narrator_voice_id?: string | null
  entities?: CharacterEntity[]
  personas?: CharacterEntry[]
  characters?: CharacterEntry[]
  voice_profiles?: VoiceProfile[]
}

const API_BASE = '/api'

async function http<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: 'no-store',
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`${res.status} ${res.statusText}: ${text}`)
  }
  return (await res.json()) as T
}

export const api = {
  listBooks: () => http<Book[]>('/library/books'),
  listBooksOverview: () => http<BookOverview[]>('/library/books/overview'),

  createBook: (title: string) => http<Book>('/library/books', { method: 'POST', body: JSON.stringify({ title }) }),
  getBook: (bookId: string) => http<Book>(`/library/books/${bookId}`),

  listChapters: (bookId: string) => http<Chapter[]>(`/library/books/${bookId}/chapters`),
  createChapter: (bookId: string, payload: any) =>
    http<Chapter>(`/library/books/${bookId}/chapters`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getChapter: (bookId: string, chapterId: string) => http<Chapter>(`/library/books/${bookId}/chapters/${chapterId}`),

  getCharacterBible: (bookId: string) => http<CharacterBible>(`/library/books/${bookId}/character-bible`),
  updateCharacterBible: (bookId: string, payload: CharacterBible) =>
    http<CharacterBible>(`/library/books/${bookId}/character-bible`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getVoiceRegistry: () => http<VoiceRegistry>('/library/voices'),
  updateVoiceRegistry: (payload: VoiceRegistry) =>
    http<VoiceRegistry>('/library/voices', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateRaw: (bookId: string, chapterId: string, raw_text: string) =>
    http<Chapter>(`/library/books/${bookId}/chapters/${chapterId}/raw`, {
      method: 'PUT',
      body: JSON.stringify({ raw_text }),
    }),

  ingestRelibraryHtml: (bookId: string, chapterId: string, html: string) =>
    http<{ structured: any; raw_text: string; artifacts: string[] }>(
      `/library/books/${bookId}/chapters/${chapterId}/ingest/relibrary-html`,
      {
        method: 'POST',
        body: JSON.stringify({ html }),
      },
    ),

  analyzeChapter: (bookId: string, chapterId: string, background = false) => {
    const q = background ? '?background=1' : ''
    return http<any>(`/library/books/${bookId}/chapters/${chapterId}/analyze${q}`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },

  getAnalyzeControl: (bookId: string, chapterId: string) =>
    http<{ paused: boolean; stop: boolean; updated_at?: string }>(`/library/books/${bookId}/chapters/${chapterId}/analyze/control`),

  setAnalyzeControl: (bookId: string, chapterId: string, action: 'pause' | 'resume' | 'stop') =>
    http<{ paused: boolean; stop: boolean; updated_at?: string }>(`/library/books/${bookId}/chapters/${chapterId}/analyze/control`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  resetChapterData: (bookId: string, chapterId: string) =>
    http<{ removed: string[]; removed_count: number }>(`/library/books/${bookId}/chapters/${chapterId}/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  resetChapterAnalysis: (bookId: string, chapterId: string) =>
    http<{ removed: string[]; removed_count: number }>(`/library/books/${bookId}/chapters/${chapterId}/analyze/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  analyzeStreamUrl: (bookId: string, chapterId: string) =>
    `${API_BASE}/library/books/${bookId}/chapters/${chapterId}/analyze/stream`,

  runPipeline: (bookId: string, chapterId: string, background = false) => {
    const q = background ? '?background=1' : ''
    return http<any>(`/library/books/${bookId}/chapters/${chapterId}/pipeline${q}`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },

  getJob: (jobId: string) => http<JobRecord>(`/jobs/${jobId}`),
  listJobs: async (limit: number = 100): Promise<JobRecord[]> => {
    const data = await http<any>(`/jobs?limit=${limit}`)
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.jobs)
        ? data.jobs
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.data)
            ? data.data
            : []
    return list.map((item: any) => ({
      ...(item || {}),
      id: item?.id  -  item?.job_id,
    })) as JobRecord[]
  },
  listActiveJobs: async (): Promise<JobRecord[]> => {
    const data = await http<any>('/jobs/active')
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.jobs)
        ? data.jobs
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.data)
            ? data.data
            : []
    return list.map((item: any) => ({
      ...(item || {}),
      id: item?.id  -  item?.job_id,
    })) as JobRecord[]
  },

  getLlmRuntime: () => http<LlmRuntime>('/llm/runtime'),
  setLlmRuntime: (device_preference: LlmRuntime['device_preference']) =>
    http<LlmRuntime>('/llm/runtime', {
      method: 'PUT',
      body: JSON.stringify({ device_preference }),
    }),
  setLlmTuning: (ollama_num_ctx: number | null, max_concurrency: number | null) =>
    http<LlmRuntime>('/llm/runtime/tuning', {
      method: 'PUT',
      body: JSON.stringify({ ollama_num_ctx, max_concurrency }),
    }),
  setLlmModel: (model: string) =>
    http<LlmRuntime>('/llm/runtime/model', {
      method: 'PUT',
      body: JSON.stringify({ model }),
    }),
  getLlmStatus: () => http<LlmStatus>('/llm/status'),
  getLlmUtilization: () => http<LlmUtilization>('/llm/utilization'),
  listLlmModels: () => http<LlmModels>('/llm/models'),
  pullLlmModel: (model: string) =>
    http<LlmPull>('/llm/models/pull', {
      method: 'POST',
      body: JSON.stringify({ model }),
    }),
  reloadLlmRuntime: (model?: string) =>
    http<LlmReload>('/llm/runtime/reload', {
      method: 'POST',
      body: JSON.stringify(model ? { model } : {}),
    }),

  listArtifacts: (bookId: string, chapterId: string) =>
    http<{ artifacts: string[] }>(`/library/books/${bookId}/chapters/${chapterId}/artifacts`),

  listManualIndexes: () => http<any[]>('/imports/manual-indexes'),
  importManualIndexFile: (indexId: string) =>
    http<{ book_id: string; created_chapters: number }>(`/imports/manual-indexes/${encodeURIComponent(indexId)}/import`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  importManualIndexBody: (indexObj: any) =>
    http<{ book_id: string; created_chapters: number }>(`/imports/manual-index`, {
      method: 'POST',
      body: JSON.stringify(indexObj),
    }),

  getArtifact: async (bookId: string, chapterId: string, name: string): Promise<any> => {
    const res = await fetch(`${API_BASE}/library/books/${bookId}/chapters/${chapterId}/artifact/${encodeURIComponent(name)}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`${res.status} ${res.statusText}: ${text}`)
    }
    if (name.endsWith('.json')) {
      return await res.json()
    }
    return await res.text()
  },

  exportChapterUrl: (bookId: string, chapterId: string) => `${API_BASE}/library/books/${bookId}/chapters/${chapterId}/export`,

  artifactUrl: (bookId: string, chapterId: string, name: string) =>
    `${API_BASE}/library/books/${bookId}/chapters/${chapterId}/artifact/${encodeURIComponent(name)}`,
}
