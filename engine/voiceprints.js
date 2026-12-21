/**
 * Voiceprint service: local profiles, explicit multi-template enrollment,
 * management, offline rematching and the best-effort live matcher. The model is
 * the same WeSpeaker ResNet34 already used by community-1 diarization; no extra
 * model download is required.
 *
 * Each template keeps a short audition sample copied into the voiceprint data
 * directory, so auditioning does not depend on the meeting recording surviving.
 * A persistent worker is started lazily. Live captions are copied into a small
 * newest-first queue and only looked up after they are saved and broadcast, so
 * matching never delays recognition or persistence. Unknown or weak samples are
 * left untouched rather than guessed.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  VOICEPRINTS_FILE,
  emptyVoiceprints,
  publicProfiles,
  centroid,
  matchVoiceprint,
  MIN_ENROLL_SECONDS,
  MIN_CLIP_SECONDS,
  MAX_CLIPS,
  MAX_CLIP_SECONDS,
  normalizeProfileName,
  migrateVoiceprints,
  voiceprintsNeedRewrite,
  enrollTemplate,
  renameProfile,
  removeTemplate,
  removeProfile,
  mergeProfiles,
  removeTemplatesForMeetings,
} from './lib/voiceprints.js'
import { readWavClip } from './lib/wav.js'
import { normalizeSource } from './lib/tracks.js'
import { meetingAudioFile, readMeetingCaptions } from './meeting-files.js'
import { diarizationAvailable } from './lib/diarize-model.js'

const MAX_LIVE_QUEUE = 8
const MAX_ENROLL_SECONDS = 30

export function createVoiceprints(runtime) {
  const service = {}
  const dataRoot = runtime.dataRoot ?? runtime.models ?? '.'
  const storePath = join(dataRoot, VOICEPRINTS_FILE)
  const samplesDir = join(dataRoot, 'voiceprints-samples')
  let worker = null
  let nextId = 0
  const pending = new Map()
  let manualActive = false

  let liveQueue = []
  let liveRunning = false
  let liveEpoch = 0

  function readDocument() {
    let raw
    try {
      raw = JSON.parse(readFileSync(storePath, 'utf8'))
    } catch {
      return emptyVoiceprints()
    }
    const document = migrateVoiceprints(raw)
    if (!document) return emptyVoiceprints()
    if (voiceprintsNeedRewrite(raw)) {
      try {
        writeDocument(document)
      } catch (error) {
        console.error('[voiceprints] could not write the migrated store:', error.message)
      }
    }
    return document
  }

  function writeDocument(document) {
    mkdirSync(join(storePath, '..'), { recursive: true })
    const temp = `${storePath}.tmp`
    writeFileSync(temp, JSON.stringify(document, null, 2), { mode: 0o600 })
    renameSync(temp, storePath)
  }

  function samplePath(file) {
    return join(samplesDir, basename(String(file)))
  }

  function removeSample(file) {
    if (typeof file !== 'string' || !file || basename(file) !== file) return
    try {
      unlinkSync(samplePath(file))
    } catch {}
  }

  /** Delete files nobody references any more (old samples after updates, merges, removals). */
  function sweepSamples(document) {
    let names
    try {
      names = readdirSync(samplesDir)
    } catch {
      return
    }
    const referenced = new Set()
    for (const profile of document.profiles ?? []) {
      for (const template of profile.templates ?? []) {
        if (template.sample?.file) referenced.add(template.sample.file)
      }
    }
    for (const name of names) {
      if (referenced.has(name)) continue
      try {
        unlinkSync(join(samplesDir, name))
      } catch {}
    }
  }

  function sampleFiles(document) {
    const files = new Map()
    for (const profile of document.profiles ?? []) {
      for (const template of profile.templates ?? []) {
        if (template.sample?.file) files.set(template.id, template.sample.file)
      }
    }
    return files
  }

  function ensureWorker() {
    if (worker) return worker
    worker = new Worker(new URL('./lib/voiceprint-worker.js', import.meta.url), {
      workerData: { models: runtime.models, cacheRoot: runtime.cacheRoot ?? runtime.dataRoot },
    })
    worker.unref()
    worker.on('message', message => {
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.ok) waiter.resolve(message.result)
      else waiter.reject(new Error(message.message || 'voiceprint worker failed'))
    })
    const fail = error => {
      worker = null
      for (const waiter of pending.values()) waiter.reject(error)
      pending.clear()
    }
    worker.on('error', fail)
    worker.on('exit', code => {
      if (worker && code !== 0) fail(new Error(`voiceprint worker exited (${code})`))
      else worker = null
    })
    return worker
  }

  /** Extract one 256-d embedding per clip; null marks an unusable clip. */
  function embedClips(clips) {
    if (clips.length === 0) return Promise.resolve([])
    return new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject })
      ensureWorker().postMessage({ id, clips })
    })
  }

  function usableClips(captions, dir, source, speaker) {
    const audioPath = meetingAudioFile(dir, source)
    if (!audioPath || !existsSync(audioPath)) return []
    const candidates = []
    for (const caption of captions) {
      if (caption.speaker !== speaker) continue
      if ((normalizeSource(caption.source) ?? null) !== source) continue
      const t0 = Math.max(0, Number(caption.t0) || 0)
      const t1 = Math.max(t0, Number(caption.t1) || 0)
      const duration = t1 - t0
      if (duration < MIN_CLIP_SECONDS) continue
      if (caption.speakerConfidence != null && Number(caption.speakerConfidence) < 0.5) continue
      candidates.push({ t0, t1: Math.min(t1, t0 + MAX_CLIP_SECONDS), duration: Math.min(duration, MAX_CLIP_SECONDS) })
    }
    candidates.sort((a, b) => b.duration - a.duration)
    const clips = []
    let total = 0
    for (const candidate of candidates) {
      if (clips.length >= MAX_CLIPS || total >= MAX_ENROLL_SECONDS) break
      clips.push({ ...candidate, path: audioPath })
      total += candidate.duration
    }
    return clips
  }

  function publicList() {
    const document = readDocument()
    const files = sampleFiles(document)
    return publicProfiles(document).map(profile => ({
      ...profile,
      templates: profile.templates.map(template => {
        const file = files.get(template.id)
        return {
          ...template,
          hasSample: Boolean(file) && existsSync(samplePath(file)),
        }
      }),
    }))
  }

  /** Public list for the settings page; vectors never cross the HTTP boundary. */
  service.list = () => publicList()

  service.rename = (id, name) => {
    const document = readDocument()
    const result = renameProfile(document, { id: String(id ?? ''), name })
    if (!result.ok) throw new Error(result.error)
    writeDocument(document)
    return result.profile
  }

  service.remove = id => {
    const document = readDocument()
    const removed = removeProfile(document, id) > 0
    if (removed) {
      writeDocument(document)
      sweepSamples(document)
    }
    return removed
  }

  service.removeTemplate = (profileId, templateId) => {
    const document = readDocument()
    const result = removeTemplate(document, {
      profileId: String(profileId ?? ''),
      templateId: String(templateId ?? ''),
    })
    if (!result.ok) throw new Error(result.error)
    writeDocument(document)
    sweepSamples(document)
    return result
  }

  service.mergeProfiles = ({ fromId, intoId, name = null }) => {
    const document = readDocument()
    const result = mergeProfiles(document, {
      fromId: String(fromId ?? ''),
      intoId: String(intoId ?? ''),
      name,
    })
    if (!result.ok) throw new Error(result.error)
    writeDocument(document)
    sweepSamples(document)
    return { profileId: result.profile.id, mergedTemplates: result.mergedTemplates }
  }

  service.clear = () => {
    const empty = emptyVoiceprints()
    writeDocument(empty)
    sweepSamples(empty)
  }

  service.removeForMeetings = meetingIds => {
    const document = readDocument()
    const removed = removeTemplatesForMeetings(document, meetingIds)
    if (removed > 0) {
      writeDocument(document)
      sweepSamples(document)
    }
    return removed
  }

  /** Absolute path of one template's audition sample, or null. */
  service.sampleFile = templateId => {
    const document = readDocument()
    for (const profile of document.profiles ?? []) {
      for (const template of profile.templates ?? []) {
        if (template.id !== templateId || !template.sample?.file) continue
        if (basename(template.sample.file) !== template.sample.file) return null
        const file = samplePath(template.sample.file)
        return existsSync(file) ? file : null
      }
    }
    return null
  }

  function canLearn() {
    return diarizationAvailable(runtime.models)
  }

  function canLiveMatch() {
    return runtime.settings.voiceprintMatching === true && canLearn()
  }

  /**
   * Add one speaker's current-meeting centroid to an explicit target profile.
   * Similar same-source templates are updated in place; an unlike sample adds a
   * template until the per-source limit, where the caller must name a template
   * to replace. A short representative clip is copied to the voiceprint data
   * directory for audition, so it outlives the source meeting.
   */
  service.learnFromSpeaker = async ({
    dir,
    source,
    speaker,
    name,
    profileId = null,
    newProfile = false,
    replaceTemplateId = null,
  }) => {
    if (!canLearn()) throw new Error('voiceprints-unavailable')
    if (manualActive) throw new Error('voiceprints-busy')
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) {
      throw new Error('voiceprints-busy')
    }
    const cleanName = normalizeProfileName(name)
    if (!profileId && !cleanName) throw new Error('name-missing')
    const track = source == null ? null : normalizeSource(source)
    if (source != null && track == null) throw new Error('bad-source')
    const number = Number(speaker)
    if (!Number.isInteger(number) || number <= 0) throw new Error('bad-speaker')
    const lease = runtime.meetingWork.acquire(dir, 'voiceprints')
    if (!lease) throw new Error('voiceprints-busy')
    manualActive = true
    let createdSample = null
    let committed = false
    try {
      const captions = readMeetingCaptions(dir)
      const clips = usableClips(captions, dir, track, number)
      if (clips.length === 0) throw new Error('not-enough-speech')
      const vectors = await embedClips(clips)
      const entries = []
      for (let index = 0; index < clips.length; index++) {
        const vector = vectors[index]
        if (vector && vector.length === 256)
          entries.push({ vector, seconds: clips[index].duration, clip: clips[index] })
      }
      const seconds = entries.reduce((sum, entry) => sum + entry.seconds, 0)
      if (seconds < MIN_ENROLL_SECONDS) throw new Error('not-enough-speech')
      const vector = centroid(entries)
      const now = Date.now()
      const meetingId = dir.split(/[\\/]/).filter(Boolean).slice(-2).join('/')

      // One clean excerpt, cut exactly at the caption bounds (no playback pad).
      let sample = null
      const representative = [...entries].sort((left, right) => right.seconds - left.seconds)[0]?.clip
      if (representative) {
        try {
          const wav = readWavClip(representative.path, representative.t0, representative.t1)
          const file = `${randomUUID()}.wav`
          mkdirSync(samplesDir, { recursive: true })
          writeFileSync(join(samplesDir, file), wav.buffer, { mode: 0o600 })
          createdSample = file
          sample = {
            file,
            meetingId,
            source: track ?? 'legacy',
            t0: representative.t0,
            t1: representative.t1,
            seconds: Number(wav.seconds.toFixed(1)),
            at: now,
          }
        } catch (error) {
          console.error('[voiceprints] could not store the audition sample:', error.message)
        }
      }

      const document = readDocument()
      const result = enrollTemplate(document, {
        profileId: profileId ? String(profileId) : null,
        name: cleanName,
        newProfile: newProfile === true,
        source: track,
        vector,
        seconds,
        meetingId,
        at: now,
        replaceTemplateId: replaceTemplateId ? String(replaceTemplateId) : null,
        sample,
      })
      if (!result.ok) {
        if (result.error === 'template-limit' || result.error === 'ambiguous-profile') {
          const error = new Error(result.error)
          error.details =
            result.error === 'template-limit'
              ? { profileId: result.profileId, source: result.source }
              : { candidates: result.profiles }
          throw error
        }
        throw new Error(result.error)
      }
      writeDocument(document)
      committed = true
      sweepSamples(document)
      runtime.broadcast({ type: 'voiceprints', kind: 'enrolled', name: result.profile.name })
      return {
        ok: true,
        action: result.action,
        change: result.action === 'merged' ? 'updated' : result.action,
        profile: { id: result.profile.id, name: result.profile.name },
        templateId: result.template.id,
        seconds: Number(seconds.toFixed(1)),
        templateCount: result.profile.templates.length,
      }
    } finally {
      if (createdSample && !committed) removeSample(createdSample)
      manualActive = false
      runtime.meetingWork.release(lease)
    }
  }

  /** Match every diarized speaker of a meeting against the saved profiles. */
  service.matchMeeting = async ({ dir }) => {
    if (!canLearn()) throw new Error('voiceprints-unavailable')
    if (manualActive) throw new Error('voiceprints-busy')
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) {
      throw new Error('voiceprints-busy')
    }
    const captions = readMeetingCaptions(dir)
    const keys = new Map()
    for (const caption of captions) {
      if (caption.speaker == null) continue
      const source = normalizeSource(caption.source)
      const key = `${source ? `${source}:` : ''}${caption.speaker}`
      if (!keys.has(key)) keys.set(key, { key, source, speaker: Number(caption.speaker) })
    }
    if (keys.size === 0) throw new Error('no-speakers')
    const document = readDocument()
    if (document.profiles.length === 0) return { ok: true, total: keys.size, matched: 0, matches: [], profiles: 0 }
    const lease = runtime.meetingWork.acquire(dir, 'voiceprints')
    if (!lease) throw new Error('voiceprints-busy')
    manualActive = true
    try {
      const groups = [...keys.values()].map(group => ({
        ...group,
        clips: usableClips(captions, dir, group.source, group.speaker),
      }))
      const flat = groups.flatMap(group => group.clips)
      const vectors = await embedClips(flat)
      let offset = 0
      const ranked = []
      for (const group of groups) {
        const own = vectors.slice(offset, offset + group.clips.length)
        offset += group.clips.length
        const entries = group.clips
          .map((clip, index) => ({ vector: own[index], seconds: clip.duration }))
          .filter(entry => entry.vector && entry.vector.length === 256)
        const seconds = entries.reduce((sum, entry) => sum + entry.seconds, 0)
        if (seconds < MIN_CLIP_SECONDS) continue
        const match = matchVoiceprint(centroid(entries), document.profiles, group.source)
        if (match) ranked.push({ ...group, match, seconds })
      }
      ranked.sort((left, right) => right.match.score - left.match.score)
      const used = new Set()
      const chosen = []
      for (const item of ranked) {
        const namespace = `${item.source ?? ''}:${item.match.profileId}`
        if (used.has(namespace)) continue
        used.add(namespace)
        chosen.push(item)
      }
      const names = runtime.diarization.loadNames(dir)
      for (const item of chosen) names[item.key] = item.match.name
      runtime.diarization.saveNames(dir, names)
      runtime.diarization.applyNames(dir, captions)
      if (runtime.state.dir === dir) runtime.diarization.applyNames(dir, runtime.state.captions)
      runtime.broadcast({ type: 'speakers', names, dir })
      runtime.broadcast({ type: 'voiceprints', kind: 'rematched', dir })
      return {
        ok: true,
        profiles: document.profiles.length,
        total: keys.size,
        matched: chosen.length,
        matches: chosen.map(item => ({
          key: item.key,
          name: item.match.name,
          score: item.match.score,
          seconds: Number(item.seconds.toFixed(1)),
        })),
      }
    } finally {
      manualActive = false
      runtime.meetingWork.release(lease)
    }
  }

  /** Queue one freshly saved live caption; newest always runs first. */
  service.offerLive = (caption, samples) => {
    if (!canLiveMatch()) return
    const state = runtime.state
    if (state.status !== 'recording' || !state.dir) return
    if (!samples || samples.length < 8000) return
    if (!readDocument().profiles.length) return
    const job = {
      dir: state.dir,
      epoch: liveEpoch,
      captionId: caption.id,
      source: normalizeSource(caption.source),
      // The VAD hands the caption a view of its own buffer; keep an owned copy
      // so a queued low-priority match cannot observe reused audio.
      samples: new Float32Array(samples),
    }
    liveQueue = liveQueue.filter(item => item.captionId !== caption.id && item.dir === state.dir)
    liveQueue.push(job)
    if (liveQueue.length > MAX_LIVE_QUEUE) liveQueue.splice(0, liveQueue.length - MAX_LIVE_QUEUE)
    if (!liveRunning) void drainLive()
  }

  async function drainLive() {
    if (liveRunning) return
    liveRunning = true
    try {
      while (liveQueue.length > 0) {
        const job = liveQueue.pop() // newest pending caption first
        const state = runtime.state
        if (
          job.epoch !== liveEpoch ||
          state.status !== 'recording' ||
          state.dir !== job.dir ||
          runtime.settings.voiceprintMatching !== true
        ) {
          continue
        }
        try {
          const document = readDocument()
          if (!document.profiles.length) continue
          const [vector] = await embedClips([{ samples: job.samples }])
          if (
            job.epoch !== liveEpoch ||
            state.status !== 'recording' ||
            state.dir !== job.dir ||
            runtime.settings.voiceprintMatching !== true
          ) {
            continue
          }
          const caption = state.captions.find(item => item.id === job.captionId)
          if (!caption || !vector) continue
          const match = matchVoiceprint(vector, document.profiles, job.source)
          if (!match) continue
          caption.voiceMatch = match
          runtime.broadcast({
            type: 'voiceprints',
            kind: 'match',
            dir: job.dir,
            captionId: job.captionId,
            match,
          })
        } catch (error) {
          console.error('[voiceprints] live match failed:', error.message)
        }
      }
    } finally {
      liveRunning = false
      if (liveQueue.length > 0) void drainLive()
    }
  }

  service.resetLive = () => {
    liveEpoch += 1
    liveQueue = []
  }

  service.close = () => {
    service.resetLive()
    const current = worker
    worker = null
    if (current) void current.terminate()
    for (const waiter of pending.values()) waiter.reject(new Error('voiceprint worker closed'))
    pending.clear()
  }

  return service
}
