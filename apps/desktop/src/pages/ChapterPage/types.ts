export const DOC_RAW = '__raw__'
export const DOC_LIVE_TRACE = '__live_trace__'

export type TextSegment = {
  id: string
  kind: string
  text: string
}

export type PlanEmotion = {
  label?: string
  intensity?: number
  confidence?: number
  notes?: string[]
}

export type PlanDelivery = {
  pace?: string
  pitch?: string
  energy?: string
  volume?: string
  style?: string | null
}

export type PlanSegment = {
  id: string
  kind?: string
  speaker?: string
  speaker_confidence?: number
  emotion?: PlanEmotion
  delivery?: PlanDelivery
  voice_hint?: string | null
  notes?: string[]
}

export type PerformancePlan = {
  version?: string
  characters_found?: string[]
  new_characters?: string[]
  segments: PlanSegment[]
}

export type ImportMode = 'raw' | 'relibrary_html'

export type DocOption = { key: string; label: string }

export type MinimapInfo = {
  total: number
  activePct: number
  cursorPct: number | null
}
