import type { PlanSegment } from './types'

export function isJsonArtifact(name: string) {
  return name.toLowerCase().endsWith('.json')
}

export function parseLastTraceEvent(traceText: string): { label: string; raw?: any } {
  const lines = traceText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  if (!lines.length) return { label: 'no events yet' }

  const last = lines[lines.length - 1]
  try {
    const obj = JSON.parse(last)
    const evt = obj?.event  -  'event'
    const chunk = obj?.chunk ? ` (${obj.chunk})` : ''
    return { label: `${evt}${chunk}`, raw: obj }
  } catch {
    return { label: 'unparseable trace line' }
  }
}

export function extractLastSegmentIdFromStreamText(text: string): string | null {
  const re = /"id"\s*:\s*"(seg_\d{4})"/g
  let m: RegExpExecArray | null
  let last: string | null = null
  while ((m = re.exec(text)) !== null) last = m[1]
  return last
}

export function findMatchingBrace(text: string, startIndex: number): number | null {
  let depth = 0
  let inStr = false
  let esc = false

  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i]

    if (inStr) {
      if (esc) {
        esc = false
        continue
      }
      if (ch === '\\') {
        esc = true
        continue
      }
      if (ch === '"') {
        inStr = false
        continue
      }
      continue
    }

    if (ch === '"') {
      inStr = true
      continue
    }
    if (ch === '{') {
      depth += 1
      continue
    }
    if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
      continue
    }
  }
  return null
}

export type StreamParseState = { arrayStart: number | null; pos: number }

export function tryExtractSegmentObjectsFromStream(
  fullText: string,
  state: StreamParseState,
): { extracted: PlanSegment[]; nextState: StreamParseState } {
  let arrayStart = state.arrayStart
  let pos = state.pos

  if (arrayStart == null) {
    const k = fullText.indexOf('"segments"')
    if (k < 0) return { extracted: [], nextState: state }
    const br = fullText.indexOf('[', k)
    if (br < 0) return { extracted: [], nextState: state }
    arrayStart = br + 1
    pos = arrayStart
  }

  const extracted: PlanSegment[] = []
  let i = Math.max(pos, arrayStart)

  while (i < fullText.length) {
    while (i < fullText.length) {
      const c = fullText[i]
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === ',') {
        i++
        continue
      }
      break
    }
    if (i >= fullText.length) break

    if (fullText[i] === ']') {
      i++
      break
    }

    if (fullText[i] !== '{') break

    const end = findMatchingBrace(fullText, i)
    if (end == null) break

    const objStr = fullText.slice(i, end + 1)
    try {
      const obj = JSON.parse(objStr)
      if (obj && typeof obj === 'object' && typeof obj.id === 'string') extracted.push(obj as PlanSegment)
    } catch {
      break
    }

    i = end + 1
  }

  return { extracted, nextState: { arrayStart, pos: i } }
}

export function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n))
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
  }

  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
export function extractLiveSegmentObjectSnippet(
  fullText: string,
  maxLen: number = 40000,
): { segId: string | null; snippet: string } {
  if (!fullText) return { segId: null, snippet: '' }
  const re = /\{\s*"id"\s*:\s*"(seg_\d{4})"/g
  let m: RegExpExecArray | null = null
  let lastId: string | null = null
  let lastIdx = -1

  while ((m = re.exec(fullText)) !== null) {
    lastId = m[1]
    lastIdx = m.index
  }

  if (!lastId || lastIdx < 0) return { segId: null, snippet: '' }
  let snippet = fullText.slice(lastIdx)
  if (snippet.length > maxLen) snippet = snippet.slice(0, maxLen)
  return { segId: lastId, snippet }
}
export function inferPartialPlanFromSnippet(snippet: string): PlanSegment | null {
  if (!snippet) return null

  const matchString = (key: string): string | undefined => {
    const r = new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`)
    const m = snippet.match(r)
    return m ? m[1] : undefined
  }

  const matchNumber = (key: string): number | undefined => {
    const r = new RegExp(`"${key}"\\s*:\\s*([-+]?(?:\\d+\\.\\d+|\\d+))`)
    const m = snippet.match(r)
    if (!m) return undefined
    const v = Number(m[1])
    return Number.isFinite(v) ? v : undefined
  }

  const matchMaybeNullString = (key: string): string | null | undefined => {
    const rn = new RegExp(`"${key}"\\s*:\\s*null`)
    if (rn.test(snippet)) return null
    return matchString(key)
  }

  const id = matchString('id')
  if (!id) return null

  const out: PlanSegment = { id }

  const kind = matchString('kind')
  if (kind != null) out.kind = kind

  const speaker = matchString('speaker')
  if (speaker != null) out.speaker = speaker

  const speakerEntityId = matchMaybeNullString('speaker_entity_id')
  if (speakerEntityId !== undefined) out.speaker_entity_id = speakerEntityId

  const speakerPersonaId = matchMaybeNullString('speaker_persona_id')
  if (speakerPersonaId !== undefined) out.speaker_persona_id = speakerPersonaId

  const sc = matchNumber('speaker_confidence')
  if (sc != null) out.speaker_confidence = sc
  const emoLabel = (() => {
    const m = snippet.match(/"emotion"\s*:\s*\{[\s\S]*?"label"\s*:\s*"([^"]*)"/)
    return m ? m[1] : undefined
  })()
  const emoIntensity = (() => {
    const m = snippet.match(/"emotion"\s*:\s*\{[\s\S]*?"intensity"\s*:\s*([-+]?(?:\d+\.\d+|\d+))/)
    return m ? Number(m[1]) : undefined
  })()
  const emoConf = (() => {
    const m = snippet.match(/"emotion"\s*:\s*\{[\s\S]*?"confidence"\s*:\s*([-+]?(?:\d+\.\d+|\d+))/)
    return m ? Number(m[1]) : undefined
  })()

  if (emoLabel != null || Number.isFinite(emoIntensity) || Number.isFinite(emoConf)) {
    out.emotion = out.emotion || {}
    if (emoLabel != null) out.emotion.label = emoLabel
    if (Number.isFinite(emoIntensity)) out.emotion.intensity = emoIntensity
    if (Number.isFinite(emoConf)) out.emotion.confidence = emoConf
  }
  const delPace = (() => {
    const m = snippet.match(/"delivery"\s*:\s*\{[\s\S]*?"pace"\s*:\s*"([^"]*)"/)
    return m ? m[1] : undefined
  })()
  const delPitch = (() => {
    const m = snippet.match(/"delivery"\s*:\s*\{[\s\S]*?"pitch"\s*:\s*"([^"]*)"/)
    return m ? m[1] : undefined
  })()
  const delEnergy = (() => {
    const m = snippet.match(/"delivery"\s*:\s*\{[\s\S]*?"energy"\s*:\s*"([^"]*)"/)
    return m ? m[1] : undefined
  })()
  const delVolume = (() => {
    const m = snippet.match(/"delivery"\s*:\s*\{[\s\S]*?"volume"\s*:\s*"([^"]*)"/)
    return m ? m[1] : undefined
  })()
  const delStyle = (() => {
    const m = snippet.match(/"delivery"\s*:\s*\{[\s\S]*?"style"\s*:\s*(null|"([^"]*)")/)
    if (!m) return undefined
    if (m[1] === 'null') return null
    return m[2]
  })()

  if (delPace != null || delPitch != null || delEnergy != null || delVolume != null || delStyle !== undefined) {
    out.delivery = out.delivery || {}
    if (delPace != null) out.delivery.pace = delPace
    if (delPitch != null) out.delivery.pitch = delPitch
    if (delEnergy != null) out.delivery.energy = delEnergy
    if (delVolume != null) out.delivery.volume = delVolume
    if (delStyle !== undefined) out.delivery.style = delStyle
  }

  const voiceHint = matchMaybeNullString('voice_hint')
  if (voiceHint !== undefined) out.voice_hint = voiceHint

  return out
}
