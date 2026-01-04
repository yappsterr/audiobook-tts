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

  analyzeChapter: (bookId: string, chapterId: string) =>
    http<any>(`/library/books/${bookId}/chapters/${chapterId}/analyze`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  analyzeStreamUrl: (bookId: string, chapterId: string) =>
    `${API_BASE}/library/books/${bookId}/chapters/${chapterId}/analyze/stream`,

  runPipeline: (bookId: string, chapterId: string) =>
    http<any>(`/library/books/${bookId}/chapters/${chapterId}/pipeline`, {
      method: 'POST',
      body: JSON.stringify({}),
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
