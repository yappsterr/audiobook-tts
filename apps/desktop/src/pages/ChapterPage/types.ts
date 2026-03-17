export const DOC_RAW = '__raw__'
export const DOC_LIVE_TRACE = '__live_trace__'

export type TableCell = {
  text: string
  colspan?: number
  rowspan?: number
}

export type ImageRef = {
  src: string
  alt?: string
  title?: string
  caption?: string
}

export type TextSegment = {
  id: string
  kind: string
  text?: string
  src?: string
  alt?: string
  title?: string
  caption?: string
  images?: ImageRef[]
  headers?: Array<string | TableCell>
  rows?: Array<Array<string | TableCell>>
  table?: {
    headers?: Array<string | TableCell>
    rows?: Array<Array<string | TableCell>>
    caption?: string
  }
  html?: string

  split_parent_id?: string
  split_index?: number
  split_count?: number
  speaker_hint?: string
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
  speaker_entity_id?: string | null
  speaker_persona_id?: string | null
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
