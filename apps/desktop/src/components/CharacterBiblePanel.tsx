import { useEffect, useMemo, useState } from 'react'
import { useRef } from 'react'
import { api, type CharacterBible, type CharacterEntity, type CharacterEntry, type VoiceProfile } from '../api'

export type ReviewSummary = {
  threshold: number
  unknownCount: number
  unmappedSpeakers: string[]
  newCharacters: string[]
  lowConfidenceCount: number
  lowConfidenceSpeakers: Array<{ speaker: string; minConfidence: number; count: number }>
}

function coerceRank(value: any): number | undefined {
  if (value == null || value === '') return undefined
  const num = Number(value)
  if (!Number.isFinite(num)) return undefined
  return Math.trunc(num)
}

function normalizeBible(raw: CharacterBible | null): CharacterBible {
  const base = raw && typeof raw === 'object' ? raw : { personas: [], entities: [] }
  const personas = Array.isArray(base.personas)
    ? base.personas
    : Array.isArray(base.characters)
      ? base.characters
      : []
  const entities = Array.isArray(base.entities) ? base.entities : []

  const seen = new Set<string>()
  const normalizedEntities: CharacterEntity[] = []
  for (const ent of entities) {
    const id = typeof ent?.id === 'string' ? ent.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    normalizedEntities.push({
      ...ent,
      id,
      rank: coerceRank(ent?.rank),
      primary_persona_id:
        typeof ent?.primary_persona_id === 'string' ? ent.primary_persona_id.trim() : ent?.primary_persona_id,
    })
  }

  for (const persona of personas) {
    const entityId = typeof persona?.entity_id === 'string' ? persona.entity_id.trim() : ''
    if (!entityId || seen.has(entityId)) continue
    seen.add(entityId)
    normalizedEntities.push({ id: entityId, name: entityId })
  }

  return {
    version: base.version || 'character_bible.v2',
    narrator_voice_id: base.narrator_voice_id  -  null,
    entities: normalizedEntities,
    personas: personas.map((persona) => ({
      ...persona,
      rank: coerceRank((persona as any)?.rank),
    })),
    voice_profiles: [],
  }
}

function aliasesToText(aliases?: string[]): string {
  if (!Array.isArray(aliases)) return ''
  return aliases.join(', ')
}

function parseAliases(text: string): string[] {
  return (text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function normalizeName(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function makeIdFromName(value: string): string {
  const slug = (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return slug || 'entity'
}

function characterLabel(ch: CharacterEntry): string {
  return String(ch?.display_name || ch?.name || ch?.id || 'Unnamed')
}

function characterSearchKey(ch: CharacterEntry): string {
  const parts = [
    ch?.name,
    ch?.display_name,
    ch?.id,
    ch?.entity_id,
    ch?.voice_id,
    ch?.notes,
    ...(Array.isArray(ch?.aliases) ? ch.aliases : []),
  ]
  return parts
    .filter(Boolean)
    .map((p) => String(p).toLowerCase())
    .join(' ')
}

function entityLabel(ent: CharacterEntity): string {
  return String(ent?.display_name || ent?.name || ent?.id || 'Unnamed')
}

function entitySearchKey(ent: CharacterEntity): string {
  const parts = [
    ent?.name,
    ent?.display_name,
    ent?.id,
    ent?.notes,
    ...(Array.isArray(ent?.aliases) ? ent.aliases : []),
  ]
  return parts
    .filter(Boolean)
    .map((p) => String(p).toLowerCase())
    .join(' ')
}

function voiceSearchKey(voice: VoiceProfile): string {
  const parts = [voice?.id, voice?.label, voice?.gender, voice?.age, voice?.tone, voice?.notes]
  return parts
    .filter(Boolean)
    .map((p) => String(p).toLowerCase())
    .join(' ')
}

export function CharacterBiblePanel(props: {
  open: boolean
  bookId: string
  review?: ReviewSummary | null
  onClose: () => void
  onLoaded?: (bible: CharacterBible) => void
  onSaved?: (bible: CharacterBible) => void
}) {
  const { open, bookId, review, onClose, onLoaded, onSaved } = props
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [draft, setDraft] = useState<CharacterBible>(normalizeBible(null))
  const [dirty, setDirty] = useState(false)
  const [voiceRegistry, setVoiceRegistry] = useState<VoiceProfile[]>([])
  const [voicesDirty, setVoicesDirty] = useState(false)
  const [activeTab, setActiveTab] = useState<'characters' | 'entities' | 'voices' | 'review'>('characters')
  const [filterText, setFilterText] = useState('')
  const [onlyMissingVoice, setOnlyMissingVoice] = useState(false)
  const [sortMode, setSortMode] = useState<'name' | 'voice' | 'missing' | 'rank'>('name')
  const [entitySortMode, setEntitySortMode] = useState<'name' | 'rank'>('name')
  const [voiceSortMode, setVoiceSortMode] = useState<'id' | 'label'>('id')
  const [quickName, setQuickName] = useState('')
  const [quickVoice, setQuickVoice] = useState('')
  const [quickEntity, setQuickEntity] = useState('')
  const onLoadedRef = useRef(onLoaded)
  const onSavedRef = useRef(onSaved)

  useEffect(() => {
    onLoadedRef.current = onLoaded
  }, [onLoaded])

  useEffect(() => {
    onSavedRef.current = onSaved
  }, [onSaved])

  useEffect(() => {
    if (!open) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, saving, onClose])

  useEffect(() => {
    if (!open || !bookId) return
    let alive = true
    setLoading(true)
    setErr(null)
    Promise.all([api.getCharacterBible(bookId), api.getVoiceRegistry()])
      .then(([data, voiceData]) => {
        if (!alive) return
        const next = normalizeBible(data)
        setDraft(next)
        setDirty(false)
        onLoadedRef.current?.(next)
        setVoiceRegistry(Array.isArray(voiceData?.voices) ? voiceData.voices : [])
        setVoicesDirty(false)
      })
      .catch((e: any) => {
        if (!alive) return
        setErr(e?.message || String(e))
        const fallback = normalizeBible(null)
        setDraft(fallback)
        setDirty(false)
        onLoadedRef.current?.(fallback)
        setVoiceRegistry([])
        setVoicesDirty(false)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })

    return () => {
      alive = false
    }
  }, [open, bookId])

  const voiceIdOptions = useMemo(() => {
    return (voiceRegistry || [])
      .map((v) => (v?.id ? String(v.id).trim() : ''))
      .filter((v) => v)
  }, [voiceRegistry])

  const entityIdOptions = useMemo(() => {
    return (draft.entities || [])
      .map((e) => (e?.id ? String(e.id).trim() : ''))
      .filter((e) => e)
  }, [draft.entities])

  const knownNames = useMemo(() => {
    const set = new Set<string>()
    for (const ch of draft.personas || []) {
      if (!ch) continue
      const names: string[] = []
      if (ch.name) names.push(String(ch.name))
      if (ch.display_name) names.push(String(ch.display_name))
      if (ch.id) names.push(String(ch.id))
      const aliases = Array.isArray(ch.aliases) ? ch.aliases : []
      for (const a of aliases) {
        if (a) names.push(String(a))
      }
      for (const n of names) {
        const key = normalizeName(n)
        if (key) set.add(key)
      }
    }
    return set
  }, [draft.personas])

  const suggestedNames = useMemo(() => {
    const names: string[] = []
    if (review?.newCharacters?.length) names.push(...review.newCharacters)
    if (review?.unmappedSpeakers?.length) names.push(...review.unmappedSpeakers)
    const uniq: string[] = []
    const seen = new Set<string>()
    for (const name of names) {
      const key = normalizeName(name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      uniq.push(name)
    }
    return uniq
  }, [review?.newCharacters, review?.unmappedSpeakers])

  function updateCharacter(index: number, patch: Partial<CharacterEntry>) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const chars = [...(next.personas || [])]
      chars[index] = { ...(chars[index] || {}), ...patch }
      return { ...next, personas: chars }
    })
    setDirty(true)
  }

  function removeCharacter(index: number) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const chars = [...(next.personas || [])]
      chars.splice(index, 1)
      return { ...next, personas: chars }
    })
    setDirty(true)
  }

  function addCharacter(initial?: Partial<CharacterEntry>) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const name = typeof initial?.name === 'string' ? initial?.name.trim() : ''
      const explicitEntity =
        typeof initial?.entity_id === 'string' && initial.entity_id.trim() ? initial.entity_id.trim() : ''
      const entityId = explicitEntity || (name ? makeIdFromName(name) : '')
      const entities = [...(next.entities || [])]
      if (entityId && !entities.some((e) => (e?.id || '').trim() === entityId)) {
        entities.push({ id: entityId, name: name || entityId, aliases: [] })
      }
      return {
        ...next,
        entities,
        personas: [
          ...(next.personas || []),
          { name: '', voice_id: '', aliases: [], entity_id: entityId, ...(initial || {}) },
        ],
      }
    })
    setDirty(true)
  }

  function updateEntity(index: number, patch: Partial<CharacterEntity>) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const entities = [...(next.entities || [])]
      entities[index] = { ...(entities[index] || {}), ...patch }
      return { ...next, entities }
    })
    setDirty(true)
  }

  function removeEntity(index: number) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const entities = [...(next.entities || [])]
      const removed = entities.splice(index, 1)
      const removedId = removed[0]?.id
      const personas = [...(next.personas || [])].map((p) => {
        if (removedId && p?.entity_id === removedId) {
          return { ...p, entity_id: '' }
        }
        return p
      })
      return { ...next, entities, personas }
    })
    setDirty(true)
  }

  function addEntity(initial?: Partial<CharacterEntity>) {
    setDraft((prev) => {
      const next = normalizeBible(prev)
      return {
        ...next,
        entities: [...(next.entities || []), { name: '', aliases: [], ...(initial || {}) }],
      }
    })
    setDirty(true)
  }

  function updateVoiceProfile(index: number, patch: Partial<VoiceProfile>) {
    setVoiceRegistry((prev) => {
      const voices = [...prev]
      voices[index] = { ...(voices[index] || {}), ...patch }
      return voices
    })
    setVoicesDirty(true)
  }

  function removeVoiceProfile(index: number) {
    setVoiceRegistry((prev) => {
      const voices = [...prev]
      voices.splice(index, 1)
      return voices
    })
    setVoicesDirty(true)
  }

  function addVoiceProfile() {
    setVoiceRegistry((prev) => [
      ...prev,
      { id: '', label: '', gender: '', age: '', tone: '', notes: '' },
    ])
    setVoicesDirty(true)
  }

  async function saveBible() {
    if (!bookId) return
    setSaving(true)
    setErr(null)
    try {
      let nextBible = draft
      if (dirty) {
        const saved = await api.updateCharacterBible(bookId, draft)
        nextBible = normalizeBible(saved)
        setDraft(nextBible)
        setDirty(false)
        onSavedRef.current?.(nextBible)
      }
      if (voicesDirty) {
        const savedVoices = await api.updateVoiceRegistry({ voices: voiceRegistry })
        setVoiceRegistry(Array.isArray(savedVoices?.voices) ? savedVoices.voices : [])
        setVoicesDirty(false)
      }
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  const hasReview = Boolean(
    review &&
      (review.unknownCount > 0 ||
        review.lowConfidenceCount > 0 ||
        review.unmappedSpeakers.length > 0 ||
        review.newCharacters.length > 0),
  )

  useEffect(() => {
    if (activeTab === 'review' && !hasReview) setActiveTab('characters')
  }, [activeTab, hasReview])

  const reviewBadge = useMemo(() => {
    if (!hasReview || !review) return 0
    return (
      review.unknownCount +
      review.lowConfidenceCount +
      review.unmappedSpeakers.length +
      review.newCharacters.length
    )
  }, [hasReview, review])

  const voiceUsage = useMemo(() => {
    const map = new Map<string, number>()
    for (const ch of draft.personas || []) {
      const id = ch?.voice_id ? String(ch.voice_id).trim() : ''
      if (!id) continue
      map.set(id, (map.get(id) || 0) + 1)
    }
    return map
  }, [draft.personas])

  const filterKey = filterText.trim().toLowerCase()

  const filteredCharacters = useMemo(() => {
    const items = (draft.personas || []).map((ch, index) => ({ ch, index }))
    let filtered = items
    if (filterKey) {
      filtered = filtered.filter((item) => characterSearchKey(item.ch).includes(filterKey))
    }
    if (onlyMissingVoice) {
      filtered = filtered.filter((item) => !(item.ch?.voice_id || '').trim())
    }

    const sorted = [...filtered]
    sorted.sort((a, b) => {
      const aMissing = !(a.ch?.voice_id || '').trim()
      const bMissing = !(b.ch?.voice_id || '').trim()
      const aRank = typeof a.ch?.rank === 'number' ? a.ch.rank : 9999
      const bRank = typeof b.ch?.rank === 'number' ? b.ch.rank : 9999

      if (sortMode === 'missing' && aMissing !== bMissing) return aMissing ? -1 : 1
      if (sortMode === 'rank' && aRank !== bRank) return aRank - bRank

      const aVoice = (a.ch?.voice_id || '').toLowerCase()
      const bVoice = (b.ch?.voice_id || '').toLowerCase()

      const aName = characterLabel(a.ch).toLowerCase()
      const bName = characterLabel(b.ch).toLowerCase()

      if (sortMode === 'voice') {
        const v = aVoice.localeCompare(bVoice)
        if (v) return v
      }

      return aName.localeCompare(bName)
    })
    return sorted
  }, [draft.personas, filterKey, onlyMissingVoice, sortMode])

  const filteredEntities = useMemo(() => {
    const items = (draft.entities || []).map((ent, index) => ({ ent, index }))
    let filtered = items
    if (filterKey) {
      filtered = filtered.filter((item) => entitySearchKey(item.ent).includes(filterKey))
    }
    const sorted = [...filtered]
    sorted.sort((a, b) => {
      const aRank = typeof a.ent?.rank === 'number' ? a.ent.rank : 9999
      const bRank = typeof b.ent?.rank === 'number' ? b.ent.rank : 9999
      if (entitySortMode === 'rank' && aRank !== bRank) return aRank - bRank
      return entityLabel(a.ent).toLowerCase().localeCompare(entityLabel(b.ent).toLowerCase())
    })
    return sorted
  }, [draft.entities, filterKey, entitySortMode])

  const filteredVoices = useMemo(() => {
    const items = (voiceRegistry || []).map((voice, index) => ({ voice, index }))
    let filtered = items
    if (filterKey) {
      filtered = filtered.filter((item) => voiceSearchKey(item.voice).includes(filterKey))
    }
    const sorted = [...filtered]
    sorted.sort((a, b) => {
      const aId = (a.voice?.id || '').toLowerCase()
      const bId = (b.voice?.id || '').toLowerCase()
      const aLabel = (a.voice?.label || '').toLowerCase()
      const bLabel = (b.voice?.label || '').toLowerCase()
      if (voiceSortMode === 'label') {
        const v = aLabel.localeCompare(bLabel)
        if (v) return v
      }
      return aId.localeCompare(bId)
    })
    return sorted
  }, [voiceRegistry, filterKey, voiceSortMode])

  function addSuggestedAll() {
    if (!suggestedNames.length) return
    const additions = suggestedNames.filter((name) => {
      const key = normalizeName(name)
      return key && !knownNames.has(key)
    })
    if (!additions.length) return
    setDraft((prev) => {
      const next = normalizeBible(prev)
      const entities = [...(next.entities || [])]
      const personas = [...(next.personas || [])]
      const entityIds = new Set(entities.map((e) => (e?.id || '').trim()).filter(Boolean))
      return {
        ...next,
        entities: [
          ...entities,
          ...additions
            .map((name) => {
              const entityId = makeIdFromName(name)
              if (!entityId || entityIds.has(entityId)) return null
              entityIds.add(entityId)
              return { id: entityId, name: String(name).trim(), aliases: [] }
            })
            .filter(Boolean),
        ],
        personas: [
          ...personas,
          ...additions.map((name) => {
            const label = String(name).trim()
            const entityId = makeIdFromName(label)
            return { name: label, voice_id: '', aliases: [], entity_id: entityId }
          }),
        ],
      }
    })
    setDirty(true)
  }

  function addQuickCharacter() {
    const name = quickName.trim()
    if (!name) return
    const entityId = quickEntity.trim() || makeIdFromName(name)
    addCharacter({ name, voice_id: quickVoice.trim(), entity_id: entityId })
    setQuickName('')
    setQuickVoice('')
    setQuickEntity('')
  }

  if (!open) return null
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 7000,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onMouseDown={() => {
        if (!saving) onClose()
      }}
    >
      <div
        className="card"
        style={{
          width: 'min(1100px, 96vw)',
          maxHeight: '88vh',
          overflow: 'hidden',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={{ position: 'sticky', top: 0, background: '#0f1320', zIndex: 2, paddingBottom: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
            <div>
              <h3 style={{ margin: 0 }}>Character bible</h3>
              <div className="small muted" style={{ marginTop: 4 }}>
                {draft.personas?.length || 0} personas, {draft.entities?.length || 0} entities, {voiceRegistry.length} voices
                {dirty || voicesDirty ? <span className="badge">unsaved</span> : <span className="badge">saved</span>}
                {saving ? <span className="badge">saving</span> : null}
                {loading ? <span className="badge">loading</span> : null}
              </div>
            </div>

            <button className="secondary sm" onClick={onClose} disabled={saving}>
              Close
            </button>
          </div>

          <div className="row" style={{ alignItems: 'center', marginTop: 10 }}>
            <button className={activeTab === 'characters' ? '' : 'secondary'} onClick={() => setActiveTab('characters')}>
              Personas
            </button>
            <button className={activeTab === 'entities' ? '' : 'secondary'} onClick={() => setActiveTab('entities')}>
              Entities
            </button>
            <button className={activeTab === 'voices' ? '' : 'secondary'} onClick={() => setActiveTab('voices')}>
              Voice registry
            </button>
            <button
              className={activeTab === 'review' ? '' : 'secondary'}
              onClick={() => setActiveTab('review')}
              disabled={!hasReview}
            >
              Review
              {hasReview && reviewBadge ? <span className="badge">{reviewBadge}</span> : null}
            </button>
          </div>
        </div>

        {err ? (
          <div className="card" style={{ borderColor: '#7a1f1f' }}>
            <strong>Error</strong>
            <div className="small">{err}</div>
          </div>
        ) : null}

        <div style={{ flex: 1, overflow: 'auto' }} className="scroll-hide">
          {activeTab === 'review' ? (
            <div style={{ display: 'grid', gap: 12 }}>
              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <strong>Review summary</strong>
                    <div className="small muted" style={{ marginTop: 6 }}>
                      Threshold: {review?.threshold  -  'n/a'}
                    </div>
                  </div>
                  <div className="row" style={{ alignItems: 'center' }}>
                    {review?.unknownCount ? <span className="badge">unknown: {review.unknownCount}</span> : null}
                    {review?.lowConfidenceCount ? (
                      <span className="badge">low confidence: {review.lowConfidenceCount}</span>
                    ) : null}
                    {review?.unmappedSpeakers?.length ? (
                      <span className="badge">unmapped: {review.unmappedSpeakers.length}</span>
                    ) : null}
                    {review?.newCharacters?.length ? (
                      <span className="badge">new: {review.newCharacters.length}</span>
                    ) : null}
                  </div>
                </div>
                {hasReview ? (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    Review any unknown or low confidence speakers and add missing personas to the bible.
                  </div>
                ) : (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    No review warnings for this chapter.
                  </div>
                )}
              </div>

              {hasReview ? (
                <div style={{ display: 'grid', gap: 10 }}>
                  <details className="simple" open>
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <span>Suggested additions</span>
                      <span className="badge">{suggestedNames.length || 0}</span>
                    </summary>

                    {suggestedNames.length ? (
                      <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            className="secondary sm"
                            onClick={addSuggestedAll}
                            disabled={
                              saving ||
                              loading ||
                              !suggestedNames.some((name) => {
                                const key = normalizeName(name)
                                return key && !knownNames.has(key)
                              })
                            }
                          >
                            Add all
                          </button>
                        </div>

                        {suggestedNames.map((name) => {
                          const key = normalizeName(name)
                          const exists = key && knownNames.has(key)
                          return (
                            <div
                              key={`suggest-${name}`}
                              style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}
                            >
                              <div className="small">
                                <strong>{name}</strong>
                              </div>
                              {exists ? (
                                <span className="badge">in bible</span>
                              ) : (
                                <button
                                  className="secondary sm"
                                  onClick={() => addCharacter({ name })}
                                  disabled={saving || loading}
                                >
                                  Add
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="small muted" style={{ marginTop: 8 }}>
                        No suggested additions.
                      </div>
                    )}
                  </details>

                  <details className="simple" open={Boolean(review?.unmappedSpeakers?.length)}>
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <span>Unmapped speakers</span>
                      <span className="badge">{review?.unmappedSpeakers?.length || 0}</span>
                    </summary>

                    {review?.unmappedSpeakers?.length ? (
                      <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                        {review.unmappedSpeakers.map((name) => {
                          const key = normalizeName(name)
                          const exists = key && knownNames.has(key)
                          return (
                            <div
                              key={`unmapped-${name}`}
                              style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}
                            >
                              <div className="small">
                                <strong>{name}</strong>
                              </div>
                              {exists ? (
                                <span className="badge">in bible</span>
                              ) : (
                                <button
                                  className="secondary sm"
                                  onClick={() => addCharacter({ name })}
                                  disabled={saving || loading}
                                >
                                  Add
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="small muted" style={{ marginTop: 8 }}>
                        No unmapped speakers.
                      </div>
                    )}
                  </details>

                  <details className="simple" open={Boolean(review?.newCharacters?.length)}>
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <span>New personas</span>
                      <span className="badge">{review?.newCharacters?.length || 0}</span>
                    </summary>

                    {review?.newCharacters?.length ? (
                      <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                        {review.newCharacters.map((name) => {
                          const key = normalizeName(name)
                          const exists = key && knownNames.has(key)
                          return (
                            <div
                              key={`new-${name}`}
                              style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}
                            >
                              <div className="small">
                                <strong>{name}</strong>
                              </div>
                              {exists ? (
                                <span className="badge">in bible</span>
                              ) : (
                                <button
                                  className="secondary sm"
                                  onClick={() => addCharacter({ name })}
                                  disabled={saving || loading}
                                >
                                  Add
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="small muted" style={{ marginTop: 8 }}>
                        No new personas.
                      </div>
                    )}
                  </details>

                  <details className="simple" open={Boolean(review?.lowConfidenceSpeakers?.length)}>
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <span>Low confidence speakers</span>
                      <span className="badge">{review?.lowConfidenceSpeakers?.length || 0}</span>
                    </summary>

                    {review?.lowConfidenceSpeakers?.length ? (
                      <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                        {review.lowConfidenceSpeakers.map((entry) => (
                          <div
                            key={`low-${entry.speaker}-${entry.minConfidence}`}
                            style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}
                          >
                            <div className="small">
                              <strong>{entry.speaker}</strong>
                            </div>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <span className="badge">min {entry.minConfidence.toFixed(2)}</span>
                              <span className="badge">{entry.count} segs</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="small muted" style={{ marginTop: 8 }}>
                        No low confidence speakers.
                      </div>
                    )}
                  </details>

                  <details className="simple">
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <span>Unknown speaker segments</span>
                      <span className="badge">{review?.unknownCount || 0}</span>
                    </summary>
                    <div className="small muted" style={{ marginTop: 8 }}>
                      {review?.unknownCount
                        ? `${review.unknownCount} segments are marked as unknown.`
                        : 'No unknown speakers.'}
                    </div>
                  </details>
                </div>
              ) : null}
            </div>
          ) : null}
          {activeTab === 'entities' ? (
            <div>
              <div className="toolbar" style={{ top: 0 }}>
                <div className="row" style={{ alignItems: 'center' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                    <input
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Filter entities"
                    />
                    <div className="small muted" style={{ marginTop: 6 }}>
                      showing {filteredEntities.length} / {draft.entities?.length || 0}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select value={entitySortMode} onChange={(e) => setEntitySortMode(e.target.value as any)}>
                      <option value="name">Sort: name</option>
                      <option value="rank">Sort: rank</option>
                    </select>

                    <button className="secondary sm" onClick={() => setFilterText('')}>
                      Clear
                    </button>
                    <button className="secondary sm" onClick={() => addEntity()} disabled={loading || saving}>
                      Add entity
                    </button>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 12 }}>
                {filteredEntities.length ? (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {filteredEntities.map(({ ent, index }) => (
                      <details key={`entity-${index}-${ent?.id || 'entry'}`} className="simple">
                        <summary
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                          }}
                        >
                          <span>{entityLabel(ent)}</span>
                          <span className="badge">{ent?.id || 'no id'}</span>
                          {typeof ent?.rank === 'number' ? <span className="badge">rank {ent.rank}</span> : null}
                        </summary>

                        <div style={{ marginTop: 10 }}>
                          <div className="row">
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Name</label>
                              <input
                                value={ent?.name || ''}
                                onChange={(e) => updateEntity(index, { name: e.target.value })}
                                placeholder="Entity name"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Display name</label>
                              <input
                                value={ent?.display_name || ''}
                                onChange={(e) => updateEntity(index, { display_name: e.target.value })}
                                placeholder="Display name"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 200 }}>
                              <label>ID</label>
                              <input
                                value={ent?.id || ''}
                                onChange={(e) => updateEntity(index, { id: e.target.value })}
                                placeholder="id"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 120 }}>
                              <label>Rank</label>
                              <input
                                type="number"
                                value={ent?.rank  -  ''}
                                onChange={(e) => updateEntity(index, { rank: coerceRank(e.target.value) })}
                                placeholder="rank"
                                disabled={loading || saving}
                              />
                            </div>
                          </div>

                          <div className="row" style={{ marginTop: 8 }}>
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Aliases (comma separated)</label>
                              <input
                                value={aliasesToText(ent?.aliases)}
                                onChange={(e) => updateEntity(index, { aliases: parseAliases(e.target.value) })}
                                placeholder="alias1, alias2"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 240 }}>
                              <label>Primary persona</label>
                              <select
                                value={ent?.primary_persona_id || ''}
                                onChange={(e) => updateEntity(index, { primary_persona_id: e.target.value })}
                                disabled={loading || saving}
                              >
                                <option value="">(none)</option>
                                {(draft.personas || [])
                                  .filter((p) => (p?.entity_id || '') === (ent?.id || ''))
                                  .filter((p) => (p?.id || '').trim())
                                  .map((p) => (
                                    <option key={`primary-${ent?.id}-${p?.id}`} value={p?.id || ''}>
                                      {characterLabel(p)}
                                    </option>
                                  ))}
                              </select>
                            </div>
                          </div>

                          <div style={{ marginTop: 8 }}>
                            <label>Notes</label>
                            <textarea
                              rows={2}
                              value={ent?.notes || ''}
                              onChange={(e) => updateEntity(index, { notes: e.target.value })}
                              placeholder="Notes"
                              disabled={loading || saving}
                            />
                          </div>

                          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                            <button className="secondary sm" onClick={() => removeEntity(index)} disabled={loading || saving}>
                              Remove
                            </button>
                          </div>
                        </div>
                      </details>
                    ))}
                  </div>
                ) : (
                  <p className="muted">No entities configured yet.</p>
                )}
              </div>
            </div>
          ) : null}
          {activeTab === 'characters' ? (
            <div>
              <div className="toolbar" style={{ top: 0 }}>
                <div className="row" style={{ alignItems: 'center' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                    <input
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Filter personas or voices"
                    />
                    <div className="small muted" style={{ marginTop: 6 }}>
                      showing {filteredCharacters.length} / {draft.personas?.length || 0}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={onlyMissingVoice}
                        onChange={(e) => setOnlyMissingVoice(e.target.checked)}
                      />
                      Missing voice
                    </label>

                    <select value={sortMode} onChange={(e) => setSortMode(e.target.value as any)}>
                      <option value="name">Sort: name</option>
                      <option value="rank">Sort: rank</option>
                      <option value="voice">Sort: voice</option>
                      <option value="missing">Sort: missing voice</option>
                    </select>

                    <button
                      className="secondary sm"
                      onClick={() => {
                        setFilterText('')
                        setOnlyMissingVoice(false)
                        setSortMode('name')
                      }}
                    >
                      Clear
                    </button>

                    <button className="secondary sm" onClick={() => addCharacter()} disabled={loading || saving}>
                      Add persona
                    </button>
                  </div>
                </div>
              </div>

              <div className="card" style={{ marginTop: 12 }}>
                <label>Narrator voice id</label>
                <input
                  list="voice-id-options"
                  value={draft.narrator_voice_id  -  ''}
                  onChange={(e) => {
                    const val = e.target.value
                    setDraft((prev) => {
                      const next = normalizeBible(prev)
                      return { ...next, narrator_voice_id: val.trim() ? val : null }
                    })
                    setDirty(true)
                  }}
                  placeholder="voice id"
                  disabled={loading || saving}
                />
                <div className="small muted" style={{ marginTop: 6 }}>
                  Used for narration segments.
                </div>
              </div>

              <div className="card" style={{ marginTop: 12 }}>
                <strong>Quick add</strong>
                <div className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
                  <div style={{ flex: 2, minWidth: 200 }}>
                    <label>Persona name</label>
                    <input
                      value={quickName}
                      onChange={(e) => setQuickName(e.target.value)}
                      placeholder="Persona name"
                      disabled={loading || saving}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <label>Entity id</label>
                    <input
                      list="entity-id-options"
                      value={quickEntity}
                      onChange={(e) => setQuickEntity(e.target.value)}
                      placeholder="entity id"
                      disabled={loading || saving}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <label>Voice id</label>
                    <input
                      list="voice-id-options"
                      value={quickVoice}
                      onChange={(e) => setQuickVoice(e.target.value)}
                      placeholder="voice id"
                      disabled={loading || saving}
                    />
                  </div>
                  <div>
                    <button onClick={addQuickCharacter} disabled={loading || saving || !quickName.trim()}>
                      Add
                    </button>
                  </div>
                </div>
              </div>

              {suggestedNames.length ? (
                <div className="card" style={{ marginTop: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
                    <div>
                      <strong>Suggested from analysis</strong>
                      <div className="small muted" style={{ marginTop: 6 }}>
                        Add unmapped or new speakers to the bible.
                      </div>
                    </div>
                    <button
                      className="secondary sm"
                      onClick={addSuggestedAll}
                      disabled={
                        loading ||
                        saving ||
                        !suggestedNames.some((name) => {
                          const key = normalizeName(name)
                          return key && !knownNames.has(key)
                        })
                      }
                    >
                      Add all
                    </button>
                  </div>

                  <div className="grid" style={{ marginTop: 10 }}>
                    {suggestedNames.map((name) => {
                      const key = normalizeName(name)
                      const exists = key && knownNames.has(key)
                      return (
                        <div key={`suggested-${name}`} className="card" style={{ padding: 8, background: '#0b0d12' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                            <div className="small">
                              <strong>{name}</strong>
                            </div>
                            {exists ? (
                              <span className="badge">in bible</span>
                            ) : (
                              <button
                                className="secondary sm"
                                onClick={() => addCharacter({ name })}
                                disabled={loading || saving}
                              >
                                Add
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              <div style={{ marginTop: 12 }}>
                {filteredCharacters.length ? (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {filteredCharacters.map(({ ch, index }) => (
                      <details key={`character-${index}-${ch?.id || ch?.name || 'entry'}`} className="simple">
                        <summary
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                          }}
                        >
                          <span>{characterLabel(ch)}</span>
                          <span className="badge">{ch?.entity_id ? ch.entity_id : 'no entity'}</span>
                          <span className="badge">{ch?.voice_id ? ch.voice_id : 'no voice'}</span>
                          {typeof ch?.rank === 'number' ? <span className="badge">rank {ch.rank}</span> : null}
                        </summary>

                        <div style={{ marginTop: 10 }}>
                          <div className="row">
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Name</label>
                              <input
                                value={ch?.name || ''}
                                onChange={(e) => updateCharacter(index, { name: e.target.value })}
                                placeholder="Name"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Display name</label>
                              <input
                                value={ch?.display_name || ''}
                                onChange={(e) => updateCharacter(index, { display_name: e.target.value })}
                                placeholder="Display name"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 200 }}>
                              <label>Entity id</label>
                              <input
                                list="entity-id-options"
                                value={ch?.entity_id || ''}
                                onChange={(e) => updateCharacter(index, { entity_id: e.target.value })}
                                placeholder="entity id"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 200 }}>
                              <label>Voice id</label>
                              <input
                                list="voice-id-options"
                                value={ch?.voice_id || ''}
                                onChange={(e) => updateCharacter(index, { voice_id: e.target.value })}
                                placeholder="voice id"
                                disabled={loading || saving}
                              />
                            </div>
                          </div>

                          <div className="row" style={{ marginTop: 8 }}>
                            <div style={{ width: 200 }}>
                              <label>ID (optional)</label>
                              <input
                                value={ch?.id || ''}
                                onChange={(e) => updateCharacter(index, { id: e.target.value })}
                                placeholder="id"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ width: 120 }}>
                              <label>Rank</label>
                              <input
                                type="number"
                                value={ch?.rank  -  ''}
                                onChange={(e) => updateCharacter(index, { rank: coerceRank(e.target.value) })}
                                placeholder="rank"
                                disabled={loading || saving}
                              />
                            </div>
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <label>Aliases (comma separated)</label>
                              <input
                                value={aliasesToText(ch?.aliases)}
                                onChange={(e) => updateCharacter(index, { aliases: parseAliases(e.target.value) })}
                                placeholder="alias1, alias2"
                                disabled={loading || saving}
                              />
                            </div>
                          </div>

                          <div style={{ marginTop: 8 }}>
                            <label>Notes</label>
                            <textarea
                              rows={2}
                              value={ch?.notes || ''}
                              onChange={(e) => updateCharacter(index, { notes: e.target.value })}
                              placeholder="Notes"
                              disabled={loading || saving}
                            />
                          </div>

                          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              className="secondary sm"
                              onClick={() => removeCharacter(index)}
                              disabled={loading || saving}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      </details>
                    ))}
                  </div>
                ) : (
                  <p className="muted">No personas match your current filter.</p>
                )}
              </div>
            </div>
          ) : null}
          {activeTab === 'voices' ? (
            <div>
              <div className="toolbar" style={{ top: 0 }}>
                <div className="row" style={{ alignItems: 'center' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                    <input
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Filter voices"
                    />
                    <div className="small muted" style={{ marginTop: 6 }}>
                      showing {filteredVoices.length} / {voiceRegistry.length} (global)
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select value={voiceSortMode} onChange={(e) => setVoiceSortMode(e.target.value as any)}>
                      <option value="id">Sort: id</option>
                      <option value="label">Sort: label</option>
                    </select>

                    <button className="secondary sm" onClick={() => setFilterText('')}>
                      Clear
                    </button>

                    <button className="secondary sm" onClick={addVoiceProfile} disabled={loading || saving}>
                      Add voice
                    </button>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 12 }}>
                <p className="small muted" style={{ marginBottom: 10 }}>
                  Voice profiles are shared across all books.
                </p>
                {filteredVoices.length ? (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {filteredVoices.map(({ voice, index }) => {
                      const usage = voice?.id ? voiceUsage.get(String(voice.id)) || 0 : 0
                      return (
                        <details key={`voice-${index}-${voice?.id || 'entry'}`} className="simple">
                          <summary
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 12,
                            }}
                          >
                            <span>{voice?.id || 'New voice'}</span>
                            <span className="badge">{voice?.label || 'no label'}</span>
                            {usage ? <span className="badge">{usage} use</span> : null}
                          </summary>

                          <div style={{ marginTop: 10 }}>
                            <div className="row">
                              <div style={{ flex: 1, minWidth: 160 }}>
                                <label>ID</label>
                                <input
                                  value={voice?.id || ''}
                                  onChange={(e) => updateVoiceProfile(index, { id: e.target.value })}
                                  placeholder="voice id"
                                  disabled={loading || saving}
                                />
                              </div>
                              <div style={{ flex: 1, minWidth: 180 }}>
                                <label>Label</label>
                                <input
                                  value={voice?.label || ''}
                                  onChange={(e) => updateVoiceProfile(index, { label: e.target.value })}
                                  placeholder="Label"
                                  disabled={loading || saving}
                                />
                              </div>
                              <div style={{ width: 140 }}>
                                <label>Gender</label>
                                <input
                                  value={voice?.gender || ''}
                                  onChange={(e) => updateVoiceProfile(index, { gender: e.target.value })}
                                  placeholder="Gender"
                                  disabled={loading || saving}
                                />
                              </div>
                              <div style={{ width: 140 }}>
                                <label>Age</label>
                                <input
                                  value={voice?.age || ''}
                                  onChange={(e) => updateVoiceProfile(index, { age: e.target.value })}
                                  placeholder="Age"
                                  disabled={loading || saving}
                                />
                              </div>
                              <div style={{ flex: 1, minWidth: 160 }}>
                                <label>Tone</label>
                                <input
                                  value={voice?.tone || ''}
                                  onChange={(e) => updateVoiceProfile(index, { tone: e.target.value })}
                                  placeholder="Tone"
                                  disabled={loading || saving}
                                />
                              </div>
                            </div>

                            <div style={{ marginTop: 8 }}>
                              <label>Notes</label>
                              <textarea
                                rows={2}
                                value={voice?.notes || ''}
                                onChange={(e) => updateVoiceProfile(index, { notes: e.target.value })}
                                placeholder="Notes"
                                disabled={loading || saving}
                              />
                            </div>

                            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                              <button
                                className="secondary sm"
                                onClick={() => removeVoiceProfile(index)}
                                disabled={loading || saving}
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        </details>
                      )
                    })}
                  </div>
                ) : (
                  <p className="muted">No voice profiles yet. Add one to map personas.</p>
                )}
              </div>
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <div className="small muted">{dirty || voicesDirty ? 'Unsaved changes.' : 'All changes saved.'}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button onClick={saveBible} disabled={saving || (!dirty && !voicesDirty)}>
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>

        <datalist id="voice-id-options">
          {voiceIdOptions.map((id) => (
            <option key={`voice-opt-${id}`} value={id} />
          ))}
        </datalist>
        <datalist id="entity-id-options">
          {entityIdOptions.map((id) => (
            <option key={`entity-opt-${id}`} value={id} />
          ))}
        </datalist>
      </div>
    </div>
  )
}
