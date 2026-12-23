/**
 * Local voiceprint profiles: normalized 256-d WeSpeaker vectors grouped by a
 * stable profile id. A profile keeps multiple templates per capture source,
 * because one voice can vary across sessions, devices and rooms. The matching
 * rule stays conservative: a query takes the best template of each profile and
 * still has to clear the absolute threshold and the margin over the runner-up.
 */
import { randomUUID } from 'node:crypto'

export const VOICEPRINTS_FILE = 'voiceprints.json'
export const VOICEPRINTS_VERSION = 2
export const VOICEPRINT_MODEL = 'wespeaker-resnet34'
export const VOICEPRINT_DIM = 256

/** Conservative defaults; only a clear winner is auto-applied. */
export const MATCH_THRESHOLD = 0.55
export const MATCH_MARGIN = 0.08

/**
 * A new explicit enrollment this close to an existing same-source template is
 * folded into that template instead of taking another slot. It is deliberately
 * high: only an almost identical sample counts as the same condition. This is
 * not the matching threshold and should be re-measured with real recordings.
 */
export const TEMPLATE_MERGE_THRESHOLD = 0.8
export const MAX_TEMPLATES_PER_SOURCE = 5

/** Enough clean speech to make a useful enrollment or rematch centroid. */
export const MIN_ENROLL_SECONDS = 3
export const MIN_CLIP_SECONDS = 0.8
export const MAX_CLIPS = 8
export const MAX_CLIP_SECONDS = 10
/** A preview holds one speaker's extracted clip vectors; confirmation must arrive before this. */
export const PREVIEW_TTL_MS = 10 * 60 * 1000

export function emptyVoiceprints() {
  return { version: VOICEPRINTS_VERSION, model: VOICEPRINT_MODEL, profiles: [] }
}

export function voiceprintSource(source) {
  return source === 'mic' || source === 'remote' ? source : 'legacy'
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

function asTime(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback
}

function addOrigin(template, origin) {
  const meetingId = typeof origin?.meetingId === 'string' ? origin.meetingId : ''
  if (!meetingId) return
  template.origins ??= []
  const next = {
    meetingId,
    at: asTime(origin.at, template.updatedAt ?? Date.now()),
    seconds: Math.max(0.1, Number(origin.seconds) || 0.1),
  }
  const index = template.origins.findIndex(item => item.meetingId === meetingId)
  if (index >= 0) template.origins[index] = next
  else template.origins.push(next)
}

function normalizeSample(raw) {
  if (!raw || typeof raw.file !== 'string' || !raw.file) return null
  return {
    file: raw.file,
    meetingId: typeof raw.meetingId === 'string' ? raw.meetingId : null,
    source: voiceprintSource(raw.source),
    t0: Math.max(0, Number(raw.t0) || 0),
    t1: Math.max(0, Number(raw.t1) || 0),
    seconds: Math.max(0.1, Number(raw.seconds) || 0.1),
    at: asTime(raw.at, Date.now()),
  }
}

function normalizeOrigins(raw) {
  const list = Array.isArray(raw.origins)
    ? raw.origins
    : typeof raw.meetingId === 'string' && raw.meetingId
      ? [{ meetingId: raw.meetingId, at: raw.updatedAt, seconds: raw.seconds }]
      : []
  const origins = []
  for (const item of list) {
    if (!item || typeof item.meetingId !== 'string' || !item.meetingId) continue
    const next = {
      meetingId: item.meetingId,
      at: asTime(item.at, asTime(raw.updatedAt, Date.now())),
      seconds: Math.max(0.1, Number(item.seconds) || 0.1),
    }
    const index = origins.findIndex(origin => origin.meetingId === next.meetingId)
    if (index >= 0) origins[index] = next
    else origins.push(next)
  }
  return origins
}

/**
 * Read either the version-1 document (one template per source, no ids) or the
 * version-2 document. Returns null for unknown versions/models; an older file
 * is upgraded in memory and every template gets a stable id from then on.
 */
export function migrateVoiceprints(raw) {
  if (!raw || typeof raw !== 'object' || raw.model !== VOICEPRINT_MODEL) return null
  if (raw.version !== 1 && raw.version !== VOICEPRINTS_VERSION) return null
  if (!Array.isArray(raw.profiles)) return null
  const now = Date.now()
  const profiles = []
  for (const rawProfile of raw.profiles) {
    if (!rawProfile || typeof rawProfile !== 'object') continue
    const name = normalizeProfileName(rawProfile.name)
    if (!name) continue
    const createdAt = asTime(rawProfile.createdAt, now)
    const updatedAt = asTime(rawProfile.updatedAt, createdAt)
    const templates = []
    for (const rawTemplate of Array.isArray(rawProfile.templates) ? rawProfile.templates : []) {
      if (!rawTemplate || !Array.isArray(rawTemplate.vector) || rawTemplate.vector.length !== VOICEPRINT_DIM) continue
      const source = voiceprintSource(rawTemplate.source)
      const seconds = Math.max(0.1, Number(rawTemplate.seconds) || 0.1)
      const templateUpdatedAt = asTime(rawTemplate.updatedAt, updatedAt)
      const template = {
        id: typeof rawTemplate.id === 'string' && rawTemplate.id ? rawTemplate.id : randomUUID(),
        source,
        vector: Array.from(rawTemplate.vector, Number),
        seconds,
        createdAt: asTime(rawTemplate.createdAt, raw.version === 1 ? templateUpdatedAt : updatedAt),
        updatedAt: templateUpdatedAt,
        origins:
          raw.version === 1
            ? normalizeOrigins({ ...rawTemplate, updatedAt: templateUpdatedAt })
            : normalizeOrigins(rawTemplate),
      }
      const sample = raw.version === 1 ? null : normalizeSample(rawTemplate.sample)
      if (sample) template.sample = sample
      templates.push(template)
    }
    if (templates.length === 0) continue
    profiles.push({
      id: typeof rawProfile.id === 'string' && rawProfile.id ? rawProfile.id : randomUUID(),
      name,
      createdAt,
      updatedAt,
      templates,
    })
  }
  return { version: VOICEPRINTS_VERSION, model: VOICEPRINT_MODEL, profiles }
}

/** True when the stored JSON still needs to be written back as version 2. */
export function voiceprintsNeedRewrite(raw) {
  if (!raw || raw.version !== VOICEPRINTS_VERSION) return true
  return (raw.profiles ?? []).some(
    profile =>
      !profile ||
      typeof profile.id !== 'string' ||
      !profile.id ||
      (profile.templates ?? []).some(
        template => !template || typeof template.id !== 'string' || !template.id || !Array.isArray(template.origins),
      ),
  )
}

/**
 * Work out what one explicit enrollment would do, without changing the document.
 *
 * `profileId` names the target directly (the settings page asks when a name is
 * shared or unknown). Without it the legacy name lookup still works: exactly one
 * same-name profile is chosen, no match creates a profile, and several matches
 * are reported as `ambiguous-profile` instead of guessing.
 *
 * A very similar same-source template would absorb the sample as a weighted
 * update; an unlike sample would take a free slot, up to `maxPerSource`.
 * `newTemplate` opts out of the merge and only adds a slot. At the limit the
 * plan returns `template-limit` without changing anything; the caller shows the
 * candidates and plans again with `replaceTemplateId`.
 */
export function planEnrollment(
  document,
  {
    profileId = null,
    name = '',
    newProfile = false,
    source,
    vector,
    seconds,
    replaceTemplateId = null,
    mergeThreshold = TEMPLATE_MERGE_THRESHOLD,
    maxPerSource = MAX_TEMPLATES_PER_SOURCE,
    newTemplate = false,
  },
) {
  const cleanName = normalizeProfileName(name)
  const cleanSource = voiceprintSource(source)
  const cleanVector = Array.from(normalizeVector(vector), value => Number(value.toFixed(7)))
  if (cleanVector.length !== VOICEPRINT_DIM) return { ok: false, error: 'bad-vector' }
  const cleanSeconds = Math.max(0.1, Number(seconds) || 0)
  if (!Number.isFinite(cleanSeconds)) return { ok: false, error: 'not-enough-speech' }
  const profiles = Array.isArray(document?.profiles) ? document.profiles : []

  let profile = null
  let creating = false
  if (profileId) {
    profile = profiles.find(item => item.id === profileId)
    if (!profile) return { ok: false, error: 'no-such-profile' }
  } else {
    if (!cleanName) return { ok: false, error: 'name-missing' }
    const matches = profiles.filter(item => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())
    if (newProfile) creating = true
    else if (matches.length === 1) profile = matches[0]
    else if (matches.length === 0) creating = true
    else {
      return {
        ok: false,
        error: 'ambiguous-profile',
        profiles: matches.map(item => ({ id: item.id, name: item.name })),
      }
    }
  }
  const templates = creating ? [] : (profile.templates ?? [])
  let replaceIndex = -1
  if (replaceTemplateId) {
    if (creating) return { ok: false, error: 'no-such-template' }
    replaceIndex = templates.findIndex(item => item.id === replaceTemplateId)
    if (replaceIndex < 0) return { ok: false, error: 'no-such-template' }
    if (templates[replaceIndex].source !== cleanSource) return { ok: false, error: 'bad-template' }
  }

  let candidate = null
  let candidateScore = -1
  if (!newTemplate) {
    for (let index = 0; index < templates.length; index++) {
      if (index === replaceIndex) continue
      const template = templates[index]
      if (template.source !== cleanSource) continue
      const score = cosineSimilarity(cleanVector, template.vector)
      if (score > candidateScore) {
        candidate = template
        candidateScore = score
      }
    }
  }
  const useMerge = candidate !== null && candidateScore >= mergeThreshold
  const sameSourceCount = creating ? 0 : templates.filter(item => item.source === cleanSource).length

  let action
  if (useMerge) action = replaceIndex >= 0 ? 'replaced' : 'merged'
  else if (replaceIndex >= 0) action = 'replaced'
  else {
    if (sameSourceCount >= maxPerSource) {
      return { ok: false, error: 'template-limit', profileId: profile.id, source: cleanSource }
    }
    action = 'added'
  }

  const oldWeight = useMerge ? Math.min(60, Math.max(0.01, Number(candidate.seconds) || 0)) : 0
  const newWeight = Math.min(60, Math.max(0.01, cleanSeconds))
  const merge = useMerge
    ? {
        templateId: candidate.id,
        oldSeconds: Number(Math.max(0.01, Number(candidate.seconds) || 0).toFixed(1)),
        newSeconds: Number(cleanSeconds.toFixed(1)),
        oldWeight: Number(oldWeight.toFixed(1)),
        newWeight: Number(newWeight.toFixed(1)),
        resultSeconds: Number(Math.min(60, oldWeight + newWeight).toFixed(1)),
        newShare: Number((newWeight / (oldWeight + newWeight)).toFixed(4)),
      }
    : null
  return {
    ok: true,
    action,
    creating,
    cleanName,
    cleanSource,
    cleanVector,
    cleanSeconds,
    profile,
    target: { id: creating ? null : profile.id, name: creating ? cleanName : profile.name },
    candidate,
    similarity: candidate ? Number(candidateScore.toFixed(4)) : null,
    merge,
    replaceIndex,
    replacedTemplate: replaceIndex >= 0 ? templates[replaceIndex] : null,
    sameSourceCount,
    maxPerSource,
    canAddNew: creating || sameSourceCount < maxPerSource,
  }
}

/**
 * Add one explicit enrollment to a profile.
 *
 * A very similar same-source template absorbs the sample as a weighted update;
 * an unlike sample takes a free slot, up to `maxPerSource`. `newTemplate`
 * skips the merge and adds a slot without touching close templates. At the
 * limit the call returns `template-limit` without changing anything; the caller
 * shows the candidates and repeats the request with `replaceTemplateId`.
 */
export function enrollTemplate(document, options) {
  const {
    name = '',
    newProfile = false,
    source,
    vector,
    seconds,
    meetingId = null,
    at = Date.now(),
    replaceTemplateId = null,
    sample = null,
    mergeThreshold = TEMPLATE_MERGE_THRESHOLD,
    maxPerSource = MAX_TEMPLATES_PER_SOURCE,
    newTemplate = false,
  } = options
  const plan = planEnrollment(document, {
    profileId: options.profileId ?? null,
    name,
    newProfile,
    source,
    vector,
    seconds,
    replaceTemplateId,
    mergeThreshold,
    maxPerSource,
    newTemplate,
  })
  if (!plan.ok) return plan
  document.profiles ??= []
  let profile = plan.profile
  if (plan.creating) {
    profile = { id: randomUUID(), name: plan.cleanName, createdAt: at, updatedAt: at, templates: [] }
  }
  const cleanSource = plan.cleanSource
  const cleanVector = plan.cleanVector
  const cleanSeconds = plan.cleanSeconds
  let action
  let template
  let replacedTemplateId = plan.replacedTemplate?.id ?? null

  if (plan.merge) {
    const candidate = plan.candidate
    const merged = mergeVectors(candidate.vector, cleanVector, candidate.seconds, cleanSeconds)
    candidate.vector = merged.vector
    candidate.seconds = Number(merged.seconds.toFixed(1))
    candidate.updatedAt = at
    if (meetingId) addOrigin(candidate, { meetingId, at, seconds: cleanSeconds })
    if (sample) candidate.sample = { ...sample }
    template = candidate
    if (plan.replaceIndex >= 0) {
      profile.templates.splice(plan.replaceIndex, 1)
      action = 'replaced'
    } else {
      action = 'merged'
    }
  } else if (plan.replaceIndex >= 0) {
    const previous = profile.templates[plan.replaceIndex]
    template = {
      id: previous.id,
      source: cleanSource,
      vector: cleanVector,
      seconds: Number(cleanSeconds.toFixed(1)),
      createdAt: at,
      updatedAt: at,
      origins: [],
      ...(sample ? { sample: { ...sample } } : {}),
    }
    if (meetingId) addOrigin(template, { meetingId, at, seconds: cleanSeconds })
    profile.templates[plan.replaceIndex] = template
    action = 'replaced'
  } else {
    template = {
      id: randomUUID(),
      source: cleanSource,
      vector: cleanVector,
      seconds: Number(cleanSeconds.toFixed(1)),
      createdAt: at,
      updatedAt: at,
      origins: [],
      ...(sample ? { sample: { ...sample } } : {}),
    }
    if (meetingId) addOrigin(template, { meetingId, at, seconds: cleanSeconds })
    profile.templates.push(template)
    action = 'added'
  }

  profile.updatedAt = at
  if (plan.creating) document.profiles.push(profile)
  return {
    ok: true,
    action,
    profile,
    template,
    ...(replacedTemplateId ? { replacedTemplateId } : {}),
  }
}

export function renameProfile(document, { id, name, at = Date.now() }) {
  const profile = (document.profiles ?? []).find(item => item.id === id)
  if (!profile) return { ok: false, error: 'no-such-profile' }
  const cleanName = normalizeProfileName(name)
  if (!cleanName) return { ok: false, error: 'name-missing' }
  profile.name = cleanName
  profile.updatedAt = at
  return { ok: true, profile }
}

export function removeTemplate(document, { profileId, templateId }) {
  const profile = (document.profiles ?? []).find(item => item.id === profileId)
  if (!profile) return { ok: false, error: 'no-such-profile' }
  const index = (profile.templates ?? []).findIndex(item => item.id === templateId)
  if (index < 0) return { ok: false, error: 'no-such-template' }
  profile.templates.splice(index, 1)
  if (profile.templates.length === 0) {
    document.profiles = document.profiles.filter(item => item !== profile)
    return { ok: true, profileRemoved: true }
  }
  profile.updatedAt = Date.now()
  return { ok: true, profileRemoved: false }
}

export function removeProfile(document, id) {
  const before = document.profiles?.length ?? 0
  document.profiles = (document.profiles ?? []).filter(item => item.id !== id)
  return before - document.profiles.length
}

/**
 * Merge one profile into another. The target keeps its id and name unless a new
 * name is given. Same-source templates that are very close are folded together;
 * otherwise the templates are kept as they are. The cap is not enforced here:
 * a merge never silently drops a template. The next explicit enrollment at the
 * limit will ask the user which one to replace.
 */
export function mergeProfiles(document, { fromId, intoId, name = null, at = Date.now() }) {
  if (fromId === intoId) return { ok: false, error: 'same-profile' }
  const from = (document.profiles ?? []).find(item => item.id === fromId)
  const into = (document.profiles ?? []).find(item => item.id === intoId)
  if (!from || !into) return { ok: false, error: 'no-such-profile' }
  const cleanName = name == null ? '' : normalizeProfileName(name)
  if (name != null && !cleanName) return { ok: false, error: 'name-missing' }
  let merged = 0
  for (const template of from.templates ?? []) {
    let candidate = null
    let candidateScore = -1
    for (const target of into.templates ?? []) {
      if (target.source !== template.source) continue
      const score = cosineSimilarity(template.vector, target.vector)
      if (score > candidateScore) {
        candidate = target
        candidateScore = score
      }
    }
    if (candidate && candidateScore >= TEMPLATE_MERGE_THRESHOLD) {
      const combined = mergeVectors(candidate.vector, template.vector, candidate.seconds, template.seconds)
      candidate.vector = combined.vector
      candidate.seconds = Number(combined.seconds.toFixed(1))
      candidate.updatedAt = at
      for (const origin of template.origins ?? []) addOrigin(candidate, origin)
      if (!candidate.sample && template.sample) candidate.sample = { ...template.sample }
      merged += 1
    } else {
      into.templates ??= []
      into.templates.push(template)
    }
  }
  document.profiles = document.profiles.filter(item => item !== from)
  if (cleanName) into.name = cleanName
  into.updatedAt = at
  return { ok: true, profile: into, mergedTemplates: merged }
}

/**
 * Delete every template whose origins include one of the given meetings. A
 * re-cut lives below its original, so deleting the original also matches
 * `<id>/recut` origins. Returns how many templates were removed.
 */
export function removeTemplatesForMeetings(document, meetingIds) {
  const targets = (meetingIds ?? []).map(String).filter(Boolean)
  if (targets.length === 0) return 0
  const matches = id => targets.some(target => id === target || id.startsWith(`${target}/`))
  let removed = 0
  for (const profile of document.profiles ?? []) {
    const kept = []
    for (const template of profile.templates ?? []) {
      const hit = (template.origins ?? []).some(
        origin => typeof origin?.meetingId === 'string' && matches(origin.meetingId),
      )
      if (hit) removed += 1
      else kept.push(template)
    }
    profile.templates = kept
  }
  document.profiles = (document.profiles ?? []).filter(profile => (profile.templates ?? []).length > 0)
  return removed
}

/**
 * Best matching profile for a query vector in one capture source. Each profile
 * is scored by its best template, but it still has to clear both the absolute
 * threshold and the margin over the second-best profile.
 */
export function matchVoiceprint(vector, profiles, source) {
  const cleanSource = voiceprintSource(source)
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

/** The HTTP view: no vectors and no local file names cross the boundary. */
export function publicProfiles(document) {
  return (document.profiles ?? []).map(profile => ({
    id: profile.id,
    name: profile.name,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    templates: (profile.templates ?? []).map(template => ({
      id: template.id,
      source: template.source,
      seconds: template.seconds,
      createdAt: template.createdAt ?? null,
      updatedAt: template.updatedAt ?? null,
      origins: (template.origins ?? []).map(origin => ({
        meetingId: origin.meetingId,
        at: origin.at,
        seconds: origin.seconds,
      })),
      sample: template.sample
        ? {
            meetingId: template.sample.meetingId ?? null,
            source: template.sample.source,
            t0: template.sample.t0,
            t1: template.sample.t1,
            seconds: template.sample.seconds,
            at: template.sample.at,
          }
        : null,
      hasSample: Boolean(template.sample?.file),
    })),
  }))
}
