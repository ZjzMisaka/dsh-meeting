/**
 * Voiceprint service: local profiles, enrollment, offline rematching and the
 * best-effort live matcher. The model is the same WeSpeaker ResNet34 already
 * used by community-1 diarization; no extra model download is required.
 *
 * A persistent worker is started lazily. Live captions are copied into a small
 * newest-first queue and only looked up after they are saved and broadcast, so
 * matching never delays recognition or persistence. Unknown or weak samples are
 * left untouched rather than guessed.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  VOICEPRINTS_FILE,
  VOICEPRINTS_VERSION,
  VOICEPRINT_MODEL,
  emptyVoiceprints,
  enrollProfile,
  publicProfiles,
  removeProfileByName,
  centroid,
  matchVoiceprint,
  MIN_ENROLL_SECONDS,
  MIN_CLIP_SECONDS,
  MAX_CLIPS,
  MAX_CLIP_SECONDS,
  normalizeProfileName,
} from './lib/voiceprints.js'
import { normalizeSource } from './lib/tracks.js'
import { meetingAudioFile, readMeetingCaptions } from './meeting-files.js'
import { diarizationAvailable } from './lib/diarize-model.js'

const MAX_LIVE_QUEUE = 8
const MAX_ENROLL_SECONDS = 30

function cleanDocument(value) {
  if (!value || value.version !== VOICEPRINTS_VERSION || value.model !== VOICEPRINT_MODEL) return emptyVoiceprints()
  if (!Array.isArray(value.profiles)) return emptyVoiceprints()
  return value
}

export function createVoiceprints(runtime) {
  const service = {}
  const storePath = join(runtime.dataRoot ?? runtime.models ?? '.', VOICEPRINTS_FILE)
  let worker = null
  let nextId = 0
  const pending = new Map()
  let manualActive = false

  let liveQueue = []
  let liveRunning = false
  let liveEpoch = 0

  function readDocument() {
    try {
      return cleanDocument(JSON.parse(readFileSync(storePath, 'utf8')))
    } catch {
      return emptyVoiceprints()
    }
  }

  function writeDocument(document) {
    mkdirSync(join(storePath, '..'), { recursive: true })
    const temp = `${storePath}.tmp`
    writeFileSync(temp, JSON.stringify(document, null, 2), { mode: 0o600 })
    renameSync(temp, storePath)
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

  /** Public list for the settings page; vectors never cross the HTTP boundary. */
  service.list = () => publicProfiles(readDocument())

  service.removeByName = name => {
    const document = readDocument()
    if (removeProfileByName(document, name) > 0) writeDocument(document)
  }

  service.remove = id => {
    const document = readDocument()
    const before = document.profiles.length
    document.profiles = document.profiles.filter(profile => profile.id !== id)
    if (document.profiles.length !== before) writeDocument(document)
    return document.profiles.length !== before
  }

  service.clear = () => {
    writeDocument(emptyVoiceprints())
  }

  function canLearn() {
    return diarizationAvailable(runtime.models)
  }

  function canLiveMatch() {
    return runtime.settings.voiceprintMatching === true && canLearn()
  }

  /**
   * Add one speaker's current-meeting centroid under its accepted display name.
   * Used by the explicit "remember this voice" action and after an automatic
   * rename when the voiceprint setting is on.
   */
  service.learnFromSpeaker = async ({ dir, source, speaker, name }) => {
    if (!canLearn()) throw new Error('voiceprints-unavailable')
    if (manualActive) throw new Error('voiceprints-busy')
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) {
      throw new Error('voiceprints-busy')
    }
    const cleanName = normalizeProfileName(name)
    if (!cleanName) throw new Error('name-missing')
    const track = source == null ? null : normalizeSource(source)
    if (source != null && track == null) throw new Error('bad-source')
    const number = Number(speaker)
    if (!Number.isInteger(number) || number <= 0) throw new Error('bad-speaker')
    const lease = runtime.meetingWork.acquire(dir, 'voiceprints')
    if (!lease) throw new Error('voiceprints-busy')
    manualActive = true
    try {
      const captions = readMeetingCaptions(dir)
      const clips = usableClips(captions, dir, track, number)
      if (clips.length === 0) throw new Error('not-enough-speech')
      const vectors = await embedClips(clips)
      const entries = clips
        .map((clip, index) => ({ vector: vectors[index], seconds: clip.duration }))
        .filter(entry => entry.vector && entry.vector.length === 256)
      const seconds = entries.reduce((sum, entry) => sum + entry.seconds, 0)
      if (seconds < MIN_ENROLL_SECONDS) throw new Error('not-enough-speech')
      const vector = centroid(entries)
      const document = readDocument()
      const profile = enrollProfile(document, {
        name: cleanName,
        source: track,
        vector,
        seconds,
        meetingId: dir.split(/[\\/]/).filter(Boolean).slice(-2).join('/'),
      })
      writeDocument(document)
      runtime.broadcast({ type: 'voiceprints', kind: 'enrolled', name: profile.name })
      return { ok: true, profile: { id: profile.id, name: profile.name }, seconds: Number(seconds.toFixed(1)) }
    } finally {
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
