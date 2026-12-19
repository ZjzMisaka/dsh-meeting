/**
 * Speakers: the diarization worker, the saved speaker report, and the manual
 * edits (rename, merge, assign) that have to keep that report in step.
 *
 * A tracked meeting runs separation once per source track. Speaker numbers are
 * local to their source (`mic:1`, `remote:1`), and the report keeps each track's
 * quality and groups; a weak result on one side never invalidates the other.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { hostModulesDir } from './lib/deps.js'
import { diarizationAvailable } from './lib/diarize-model.js'
import { normalizeSource, parseSpeakerKey, speakerKey, TRACK_IDS } from './lib/tracks.js'
import {
  MEETING_FILES,
  meetingAudioFile,
  meetingTrackIds,
  readMeetingCaptions,
  withLiveCaptions,
  writeFinalTranscript,
} from './meeting-files.js'

/** Names the user gave to diarized speakers, keyed by canonical speaker key. */
export function loadSpeakerNames(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, MEETING_FILES.speakerNames), 'utf8'))
  } catch {
    return {}
  }
}

export function saveSpeakerNames(dir, names) {
  writeFileSync(join(dir, MEETING_FILES.speakerNames), JSON.stringify(names, null, 2))
}

/** The canonical key of a caption's speaker, or null when it has none. */
export function captionSpeakerKey(caption) {
  if (caption.speaker == null) return null
  return speakerKey(normalizeSource(caption.source), caption.speaker)
}

/** Apply saved names to both tracked and legacy captions. */
export function applySpeakerNames(dir, captions) {
  const names = loadSpeakerNames(dir)
  for (const caption of captions) {
    const key = captionSpeakerKey(caption)
    const name = key == null ? null : names[key]
    if (name) caption.speakerName = name
    else delete caption.speakerName
  }
}

/**
 * Carry saved names across a fresh clustering pass only where the old and new
 * label partitions are still in one-to-one correspondence over the same
 * captions. Copying by number alone attaches "whoever is speaker 1 now" to a
 * name that belonged to a different cluster before the rerun.
 *
 * @param {string} dir
 * @param {Map<string, string|null>} previousKeys caption id -> key before the rerun
 * @param {Array<object>} captions captions carrying their new labels
 */
function carrySpeakerNamesAcrossRerun(dir, previousKeys, captions) {
  const names = loadSpeakerNames(dir)
  const oldToNew = new Map()
  const newToOld = new Map()
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(value)
  }
  for (const caption of captions) {
    const oldKey = previousKeys.get(String(caption.id))
    const newKey = captionSpeakerKey(caption)
    if (!oldKey || !newKey) continue
    add(oldToNew, oldKey, newKey)
    add(newToOld, newKey, oldKey)
  }
  const next = {}
  for (const [newKey, oldKeys] of newToOld) {
    if (oldKeys.size !== 1) continue
    const oldKey = oldKeys.values().next().value
    if (oldToNew.get(oldKey)?.size !== 1) continue
    if (names[oldKey]) next[newKey] = names[oldKey]
  }
  saveSpeakerNames(dir, next)
}

/** Speech seconds per speaker, grouped by source as well as local number. */
export function speakerGroups(captions) {
  const totals = new Map()
  for (const caption of captions) {
    if (caption.speaker == null) continue
    const source = normalizeSource(caption.source)
    const key = speakerKey(source, caption.speaker)
    const bucket = totals.get(key) ?? {
      speaker: caption.speaker,
      ...(source ? { source } : {}),
      captions: 0,
      seconds: 0,
    }
    bucket.captions += 1
    bucket.seconds += Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))
    totals.set(key, bucket)
  }
  const rank = source => (source === 'mic' ? 0 : source === 'remote' ? 1 : 2)
  return [...totals.values()]
    .sort((a, b) => rank(a.source) - rank(b.source) || a.speaker - b.speaker)
    .map(item => ({ ...item, seconds: Number(item.seconds.toFixed(1)) }))
}

function expectedFor(settings, source) {
  const raw = source === 'mic' ? settings.micExpectedSpeakers : settings.remoteExpectedSpeakers
  return Math.max(0, Math.min(20, Math.trunc(Number(raw) || 0)))
}

/**
 * Build the speaker service for one runtime.
 *
 * @param {object} runtime
 */
export function createDiarization(runtime) {
  const service = {}
  let active = false
  let activeDir = null
  let runRevision = 0
  let progress = null
  let cancelActiveWorker = null

  /** An idle worker is treated as failed; live progress resets this timer. */
  const workerIdleTimeout = () => {
    const override = Number(process.env.DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS)
    return Number.isFinite(override) && override > 0 ? override : 5 * 60 * 1000
  }

  /** Whether a separation pass is currently running. */
  service.isActive = () => active
  /** Immutable view of this service's job activity and progress. */
  service.view = () => ({ active, dir: activeDir, revision: runRevision, progress })
  /**
   * Clear job flags before a new meeting starts. The last active directory and
   * revision are retained because the page scopes old notices by them.
   */
  service.resetJob = () => {
    active = false
    progress = null
  }

  /** Stop the active worker pass, if one is running. */
  service.cancel = () => {
    if (!cancelActiveWorker) return false
    cancelActiveWorker()
    return true
  }

  /** The complete caption stream, keeping live objects authoritative for the retained tail. */
  service.captionsFor = dir =>
    dir === runtime.state.dir ? withLiveCaptions(dir, runtime.state.captions) : readMeetingCaptions(dir)

  /**
   * Write one meeting's speaker report and tell the page about it.
   *
   * Legacy meetings have a single top-level quality. Tracked meetings carry a
   * `tracks` map; their top-level quality is null.
   *
   * @param {string} dir
   * @param {{quality?: object|null, groups: Array<object>, tracks?: object|null, manual?: boolean}} report
   */
  service.saveReport = (dir, { quality = null, groups, tracks = null, manual = false }) => {
    const { state } = runtime
    const count = groups.length
    const document = {
      version: tracks ? 3 : 2,
      count,
      quality: tracks ? null : quality,
      groups,
      ...(tracks ? { tracks } : {}),
      generatedAt: new Date().toISOString(),
    }
    if (manual) document.manual = true
    writeFileSync(join(dir, MEETING_FILES.speakers), JSON.stringify(document, null, 2))
    if (dir === state.dir) {
      state.speakerCount = count
      state.speakerQuality = tracks ? null : quality
      state.speakerTracks = tracks ?? null
    }
    state.diarizationRev = (state.diarizationRev ?? 0) + 1
    runtime.broadcast({
      type: 'speakers',
      dir,
      count,
      quality: tracks ? null : quality,
      ...(tracks ? { tracks } : {}),
      rev: state.diarizationRev,
    })
    return { count, groups }
  }

  /** Persist the labels of a finished legacy single-track pass. */
  service.saveResult = (dir, captions, quality, groups) => {
    writeFinalTranscript(dir, captions)
    applySpeakerNames(dir, captions)
    service.saveReport(dir, { quality, groups })
  }

  /**
   * Save after a manual rename/assign/merge. Tracked reports keep every track's
   * quality and rebuild only the groups from the captions that remain.
   */
  service.saveEdited = (dir, captions) => {
    const saved = runtime.store.readSpeakerReport(dir)
    const groups = speakerGroups(captions)
    const tracked =
      saved?.tracks || Object.keys(saved?.tracks ?? {}).length > 0 || captions.some(c => normalizeSource(c.source))
    if (!tracked) return service.saveReport(dir, { groups, quality: saved?.quality ?? null, manual: true })
    const tracks = {}
    for (const source of TRACK_IDS) {
      const own = groups.filter(group => group.source === source)
      const previous = saved?.tracks?.[source]
      if (!previous && own.length === 0) continue
      tracks[source] = {
        count: own.length,
        quality: previous?.quality ?? null,
        ...(previous?.skipped ? { skipped: previous.skipped } : {}),
        groups: own,
      }
    }
    return service.saveReport(dir, { groups, tracks, manual: true })
  }

  /** Run community-1 frame-level diarization for one track on a worker. */
  service.runWorker = (dir, captions, options, onProgress = () => {}) => {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./lib/diarize-worker.js', import.meta.url), {
        workerData: {
          models: runtime.models,
          cacheRoot: runtime.cacheRoot ?? runtime.dataRoot ?? runtime.root,
          wavPath: options.wavPath,
          captions: captions.map(caption => ({ id: caption.id, t0: caption.t0, t1: caption.t1 })),
          requestedSpeakers: options.requestedSpeakers ?? 0,
          hostModules: hostModulesDir(),
        },
      })
      let settled = false
      let timer = null
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        timer = null
        if (cancelActiveWorker === cancel) cancelActiveWorker = null
        void worker.terminate()
      }
      const finish = (error, value) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve(value)
      }
      const arm = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => finish(new Error('diarization-timeout')), workerIdleTimeout())
      }
      const cancel = () => finish(new Error('diarization-cancelled'))
      cancelActiveWorker = cancel
      arm()
      worker.on('message', message => {
        if (settled) return
        if (message.type === 'progress') {
          arm()
          onProgress(message.done, message.total, message.stage)
          return
        }
        if (message.type === 'done') {
          finish(null, message)
          return
        }
        if (message.type === 'error') {
          finish(new Error(message.message))
        }
      })
      worker.on('error', error => {
        finish(error)
      })
      worker.on('exit', code => {
        if (!settled) finish(new Error(`diarization-worker-exited:${code}`))
      })
    })
  }

  /**
   * A tracked meeting: segment each source independently, with its own expected
   * count, embedding space and quality verdict.
   */
  service.startTracked = async (dir, captions, sources) => {
    const { state, settings } = runtime
    const started = Date.now()
    const previousKeys = new Map(captions.map(caption => [String(caption.id), captionSpeakerKey(caption)]))
    const tracks = {}
    const assignments = new Map()
    const totalCaptions = Math.max(1, captions.length)
    let completedCaptions = 0

    for (const source of sources) {
      const own = captions.filter(caption => normalizeSource(caption.source) === source)
      const wavPath = meetingAudioFile(dir, source)
      if (own.length === 0) {
        tracks[source] = {
          count: 0,
          quality: null,
          groups: [],
          skipped: 'no-speech',
        }
        completedCaptions += own.length
        continue
      }
      // Throw before any label is mutated. The outer handler then leaves the
      // previous report and transcript untouched instead of silently erasing
      // a source's labels because its recording disappeared.
      if (!wavPath) throw new Error(`missing source recording: ${source}`)
      const expected = expectedFor(settings, source)
      if (expected === 1) {
        // One active speaker is a choice, not a clustering question. Every line
        // on this source belongs to its single group.
        for (const caption of own) assignments.set(caption.id, { speaker: 1, confidence: 1 })
        const groups = speakerGroups(own.map(caption => ({ ...caption, speaker: 1 })))
        tracks[source] = {
          count: groups.length,
          quality: {
            silhouette: 0,
            maxShare: 1,
            lowConfidence: false,
            speakers: 1,
            units: own.length,
            forced: true,
          },
          groups,
        }
        completedCaptions += own.length
        progress = { done: Math.min(totalCaptions, completedCaptions), total: totalCaptions, source, stage: 'done' }
        runtime.broadcast({
          type: 'status',
          status: state.status,
          dir,
          diarizing: true,
          progress,
        })
        continue
      }

      const result = await service.runWorker(
        dir,
        own,
        { wavPath, requestedSpeakers: expected > 1 ? expected : 0 },
        (done, total, stage) => {
          const fraction = total > 0 ? Math.min(1, done / total) : 0
          progress = {
            done: Math.min(totalCaptions, completedCaptions + Math.round(fraction * own.length)),
            total: totalCaptions,
            source,
            stage,
          }
          runtime.broadcast({
            type: 'status',
            status: state.status,
            dir,
            diarizing: true,
            progress,
          })
        },
      )
      completedCaptions += own.length
      // A requested count above 1 is only a hint passed to the worker. The
      // accuracy-first model estimates its own count, so a low-confidence
      // automatic result is still rejected rather than accepted as "forced".
      if (result.quality.lowConfidence) {
        tracks[source] = {
          count: 0,
          quality: { ...result.quality, rejected: true },
          groups: [],
        }
        console.log(`[engine] ${source} diarization rejected: ${JSON.stringify(result.quality)}`)
        continue
      }
      for (const item of result.assignments) {
        if (item.speaker == null) assignments.set(item.id, null)
        else assignments.set(item.id, { speaker: item.speaker, confidence: item.confidence })
      }
      const preview = own.map(caption => {
        const chosen = assignments.get(caption.id)
        return chosen ? { ...caption, speaker: chosen.speaker } : { ...caption, speaker: null }
      })
      const groups = speakerGroups(preview)
      tracks[source] = {
        count: groups.length,
        quality: result.quality,
        groups,
      }
    }

    // Nothing was mutated before every track had answered. A rejected track
    // loses old labels too, so a stale accepted result cannot masquerade as new.
    for (const caption of captions) {
      if (!sources.includes(normalizeSource(caption.source))) continue
      delete caption.speaker
      delete caption.speakerConfidence
      delete caption.speakerName
      const chosen = assignments.get(caption.id)
      if (!chosen) {
        if (normalizeSource(caption.source) && assignments.has(caption.id)) caption.speakerConfidence = 0
        continue
      }
      caption.speaker = chosen.speaker
      caption.speakerConfidence = Number(chosen.confidence.toFixed(2))
    }
    carrySpeakerNamesAcrossRerun(dir, previousKeys, captions)
    applySpeakerNames(dir, captions)
    const groups = speakerGroups(captions)
    // Recompute groups after applying assignments; preview groups above were
    // only for per-track counts and have already been saved in each row.
    for (const source of sources) {
      if (tracks[source]) tracks[source].groups = groups.filter(group => group.source === source)
    }
    writeFinalTranscript(dir, captions)
    service.saveReport(dir, { groups, tracks })
    // A saved meeting's notice is still scoped by diarizeDir in the page. The
    // report above only updates live state when the target is the live one.
    const rejected = sources.filter(source => tracks[source]?.quality?.rejected)
    console.log(
      `[engine] diarized ${sources.join('+')}: ${groups.length} speakers across ${captions.length} captions` +
        (rejected.length ? ` (rejected: ${rejected.join(', ')})` : '') +
        ` in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    )
    return { ok: true, groups, tracks, ...(rejected.length ? { rejected } : {}) }
  }

  /**
   * Manual speaker separation: embed every caption, cluster them per source,
   * and either store the labels or refuse a track the quality report calls weak.
   */
  service.start = async dir => {
    const { state } = runtime
    if (active) return { error: 'busy' }
    if (!diarizationAvailable(runtime.models)) return { error: 'models-missing' }
    const captions = service.captionsFor(dir)
    if (!captions.length) return { error: 'no-captions' }
    const previousKeys = new Map(captions.map(caption => [String(caption.id), captionSpeakerKey(caption)]))
    const sources = meetingTrackIds(dir)
    if (sources.length > 0) {
      const missing = sources.filter(source => !meetingAudioFile(dir, source))
      if (missing.length > 0) return { error: 'missing-track', sources: missing }
    } else if (!existsSync(meetingAudioFile(dir))) {
      return { error: 'no-audio' }
    }
    const lease = runtime.meetingWork.acquire(dir, 'diarize')
    if (!lease) return { error: 'meeting-busy' }
    const started = Date.now()
    active = true
    activeDir = dir
    runRevision += 1
    if (dir === state.dir) {
      state.speakerQuality = null
      state.speakerTracks = null
    }
    progress = { done: 0, total: captions.length, stage: 'segmentation' }
    runtime.broadcast({ type: 'status', status: state.status, dir, diarizing: true, progress })
    try {
      if (sources.length > 0) return await service.startTracked(dir, captions, sources)

      // Legacy meetings have one mixed stream. Their count comes from the old
      // field when explicitly set, otherwise from the visible microphone count;
      // new tracked meetings never fall back across sources. Only 1 is an
      // exact answer; larger values are hints to the automatic model.
      const legacyExpected =
        Number(runtime.settings.micExpectedSpeakers ?? 0) || Number(runtime.settings.expectedSpeakers ?? 0)
      if (legacyExpected === 1) {
        // `1` is a direct answer, not a clustering hint. The old worker path
        // treated only >1 as forced and silently auto-split this case.
        for (const caption of captions) {
          caption.speaker = 1
          caption.speakerConfidence = 1
        }
        carrySpeakerNamesAcrossRerun(dir, previousKeys, captions)
        const groups = speakerGroups(captions)
        const quality = {
          silhouette: 0,
          maxShare: 1,
          lowConfidence: false,
          speakers: groups.length,
          units: captions.length,
          forced: true,
        }
        service.saveResult(dir, captions, quality, groups)
        return { ok: true, quality, groups }
      }
      const result = await service.runWorker(
        dir,
        captions,
        {
          wavPath: meetingAudioFile(dir),
          requestedSpeakers: legacyExpected,
        },
        (done, total, stage) => {
          const fraction = total > 0 ? Math.min(1, done / total) : 0
          progress = {
            done: Math.min(captions.length, Math.round(fraction * captions.length)),
            total: captions.length,
            stage,
          }
          runtime.broadcast({ type: 'status', status: state.status, dir, diarizing: true, progress })
        },
      )
      if (result.quality.lowConfidence) {
        state.speakerQuality = { ...result.quality, rejected: true }
        console.log(`[engine] diarization rejected: ${JSON.stringify(result.quality)}`)
        runtime.broadcast({ type: 'diarization', dir, rejected: true, quality: state.speakerQuality })
        return { ok: false, rejected: true, quality: state.speakerQuality }
      }
      const byId = new Map(result.assignments.map(item => [item.id, item]))
      for (const caption of captions) {
        const assignment = byId.get(caption.id)
        if (!assignment) continue
        if (assignment.speaker == null) {
          delete caption.speaker
          caption.speakerConfidence = 0
        } else {
          caption.speaker = assignment.speaker
          caption.speakerConfidence = Number(assignment.confidence.toFixed(2))
        }
      }
      carrySpeakerNamesAcrossRerun(dir, previousKeys, captions)
      service.saveResult(dir, captions, result.quality, result.groups)
      console.log(
        `[engine] diarized ${result.quality.units} captions / ${result.quality.speakers} speakers` +
          ` (silhouette ${result.quality.silhouette}, max share ${result.quality.maxShare})` +
          ` in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      )
      return { ok: true, quality: result.quality, groups: result.groups }
    } catch (error) {
      if (error?.message === 'diarization-cancelled') {
        console.log('[engine] diarization cancelled')
        runtime.broadcast({ type: 'diarization', dir, cancelled: true })
        return { error: 'cancelled' }
      }
      if (error?.message === 'diarization-timeout') {
        console.error('[engine] diarization stopped: no worker progress before the idle timeout')
        state.speakerQuality = { failed: true, timedOut: true }
        runtime.broadcast({ type: 'diarization', dir, failed: true, timedOut: true })
        return { error: 'timeout' }
      }
      console.error('[engine] diarization failed:', error.message)
      state.speakerQuality = { failed: true }
      runtime.broadcast({ type: 'diarization', dir, failed: true })
      return { error: 'failed' }
    } finally {
      active = false
      progress = null
      runtime.meetingWork.release(lease)
      runtime.broadcast({ type: 'status', status: state.status, dir, diarizing: false })
    }
  }

  /** Drop the speaker labels of a meeting (files and in-memory captions). */
  service.clear = dir => {
    const { state } = runtime
    const captions = service.captionsFor(dir)
    for (const caption of captions) {
      delete caption.speaker
      delete caption.speakerConfidence
      delete caption.speakerName
    }
    rmSync(join(dir, MEETING_FILES.speakers), { force: true })
    rmSync(join(dir, MEETING_FILES.speakerNames), { force: true })
    writeFinalTranscript(dir, captions)
    if (dir === state.dir) {
      state.speakerCount = 0
      state.speakerQuality = null
      state.speakerTracks = null
    }
    state.diarizationRev = (state.diarizationRev ?? 0) + 1
    runtime.broadcast({ type: 'speakers', dir, count: 0, quality: null, rev: state.diarizationRev })
  }

  /** Renumber 1..N per source in speaking order and carry saved names along. */
  service.renumber = (dir, captions) => {
    const order = new Map()
    for (const caption of captions) {
      if (caption.speaker == null) continue
      const source = normalizeSource(caption.source)
      const list = order.get(source) ?? []
      if (!list.includes(caption.speaker)) list.push(caption.speaker)
      order.set(source, list)
    }
    const mapping = new Map()
    for (const [source, list] of order) {
      list.forEach((speaker, index) => mapping.set(speakerKey(source, speaker), index + 1))
    }
    for (const caption of captions) {
      if (caption.speaker == null) continue
      const source = normalizeSource(caption.source)
      caption.speaker = mapping.get(speakerKey(source, caption.speaker))
    }
    const names = loadSpeakerNames(dir)
    const next = {}
    for (const [oldKey, name] of Object.entries(names)) {
      const { source, speaker } = parseSpeakerKey(oldKey)
      const mapped = mapping.get(speakerKey(source, speaker))
      if (mapped) next[speakerKey(source, mapped)] = name
    }
    saveSpeakerNames(dir, next)
    for (const caption of captions) {
      const key = captionSpeakerKey(caption)
      if (key != null && next[key]) caption.speakerName = next[key]
      else delete caption.speakerName
    }
    return mapping
  }

  service.loadNames = loadSpeakerNames
  service.saveNames = saveSpeakerNames
  service.applyNames = applySpeakerNames
  service.groups = speakerGroups

  return service
}
