/**
 * Local voiceprint profiles: normalized 256-d WeSpeaker vectors grouped by a
 * stable profile id. A profile keeps a centroid per capture source because a
 * close microphone and compressed remote audio are different acoustic domains.
 */
import { randomUUID } from 'node:crypto'

export const VOICEPRINTS_FILE = 'voiceprints.json'
export const VOICEPRINTS_VERSION = 1
export const VOICEPRINT_MODEL = 'wespeaker-resnet34'
export const VOICEPRINT_DIM = 256

/** Conservative defaults; only a clear winner is auto-applied. */
export const MATCH_THRESHOLD = 0.55
export const MATCH_MARGIN = 0.08

/** Enough clean speech to make a useful enrollment or rematch centroid. */
export const MIN_ENROLL_SECONDS = 3
export const MIN_CLIP_SECONDS = 0.8
export const MAX_CLIPS = 8
export const MAX_CLIP_SECONDS = 10

export function emptyVoiceprints() {
  return { version: VOICEPRINTS_VERSION, model: VOICEPRINT_MODEL, profiles: [] }
}

export function normalizeVector(vector) {
  const out = Float32Array.from(vector)
  let norm = 0
  for (let i = 0; i < out.length; i++) norm += out[i] * out[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < out.length; i++) out[i] /= norm
  return out
}

export function cosineSimilarity(left, right) {
  if (left.length !== right.length) return -1
  let dot = 0
  let ln = 0
  let rn = 0
  for (let i = 0; i < left.length; i++) {
    dot += left[i] * right[i]
    ln += left[i] * left[i]
    rn += right[i] * right[i]
  }
  return dot / ((Math.sqrt(ln) || 1) * (Math.sqrt(rn) || 1))
}

/** Normalized duration-weighted centroid of extracted clip embeddings. */
export function centroid(entries) {
  const sum = new Float64Array(VOICEPRINT_DIM)
  let total = 0
  for (const entry of entries) {
    const weight = Math.max(0.01, Number(entry.seconds) || 0)
    const vector = normalizeVector(entry.vector)
    for (let i = 0; i < sum.length; i++) sum[i] += vector[i] * weight
    total += weight
  }
  if (total === 0) return []
  for (let i = 0; i < sum.length; i++) sum[i] /= total
  return Array.from(normalizeVector(sum), value => Number(value.toFixed(7)))
}

/** Merge two same-source centroids by their accumulated speech duration. */
function mergeVectors(previous, next, previousSeconds, nextSeconds) {
  const oldWeight = Math.min(60, Math.max(0.01, Number(previousSeconds) || 0))
  const newWeight = Math.min(60, Math.max(0.01, Number(nextSeconds) || 0))
  const total = oldWeight + newWeight
  const out = new Array(VOICEPRINT_DIM)
  for (let i = 0; i < VOICEPRINT_DIM; i++) {
    out[i] = Number(((previous[i] * oldWeight + next[i] * newWeight) / total).toFixed(7))
  }
  return { vector: Array.from(normalizeVector(out), value => Number(value.toFixed(7))), seconds: Math.min(60, total) }
}

export function normalizeProfileName(value) {
  return String(value ?? '')
    .trim()
    .slice(0, 80)
}

/**
 * Add one meeting-source centroid to a profile, creating the profile on first
 * enrollment. Names are matched case-insensitively so a rename of an existing
 * profile updates it instead of creating an accidental second person.
 */
export function enrollProfile(document, { name, source, vector, seconds, meetingId = null, at = Date.now() }) {
  const cleanName = normalizeProfileName(name)
  if (!cleanName) throw new Error('empty-name')
  const cleanSource = source === 'mic' || source === 'remote' ? source : 'legacy'
  const cleanVector = Array.from(normalizeVector(vector), value => Number(value.toFixed(7)))
  if (cleanVector.length !== VOICEPRINT_DIM) throw new Error('bad-vector')
  document.profiles ??= []
  let profile = document.profiles.find(item => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())
  if (!profile) {
    profile = { id: randomUUID(), name: cleanName, createdAt: at, updatedAt: at, templates: [] }
    document.profiles.push(profile)
  }
  const template = profile.templates.find(item => item.source === cleanSource)
  if (template) {
    const merged = mergeVectors(template.vector, cleanVector, template.seconds, seconds)
    template.vector = merged.vector
    template.seconds = Number(merged.seconds.toFixed(1))
    template.updatedAt = at
    if (meetingId) template.meetingId = meetingId
  } else {
    profile.templates.push({
      source: cleanSource,
      vector: cleanVector,
      seconds: Number(Math.max(0.1, Number(seconds) || 0).toFixed(1)),
      updatedAt: at,
      ...(meetingId ? { meetingId } : {}),
    })
  }
  profile.name = cleanName
  profile.updatedAt = at
  return profile
}

export function removeProfileByName(document, name) {
  const target = normalizeProfileName(name).toLocaleLowerCase()
  const before = document.profiles?.length ?? 0
  document.profiles = (document.profiles ?? []).filter(profile => profile.name.toLocaleLowerCase() !== target)
  return before - document.profiles.length
}

export function matchVoiceprint(vector, profiles, source) {
  const cleanSource = source === 'mic' || source === 'remote' ? source : 'legacy'
  const probe = normalizeVector(vector)
  const ranked = []
  for (const profile of profiles ?? []) {
    let best = -1
    for (const template of profile.templates ?? []) {
      if (template.source !== cleanSource || template.vector?.length !== VOICEPRINT_DIM) continue
      best = Math.max(best, cosineSimilarity(probe, template.vector))
    }
    if (best >= 0) ranked.push({ profileId: profile.id, name: profile.name, score: best })
  }
  ranked.sort((a, b) => b.score - a.score)
  if (ranked.length === 0) return null
  const top = ranked[0]
  const margin = ranked.length > 1 ? top.score - ranked[1].score : 1
  if (top.score < MATCH_THRESHOLD || margin < MATCH_MARGIN) return null
  return {
    profileId: top.profileId,
    name: top.name,
    score: Number(top.score.toFixed(3)),
    margin: Number(margin.toFixed(3)),
  }
}

export function publicProfiles(document) {
  return (document.profiles ?? []).map(profile => ({
    id: profile.id,
    name: profile.name,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    templates: (profile.templates ?? []).map(template => ({
      source: template.source,
      seconds: template.seconds,
      updatedAt: template.updatedAt,
    })),
  }))
}
