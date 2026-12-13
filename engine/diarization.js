/**
 * Speakers: the diarization worker, the saved speaker report, and the manual
 * edits (rename, merge, assign) that have to keep that report in step.
 *
 * The report schema, the revision counter and the broadcast live together here
 * so an automatic pass and a manual merge cannot drift apart.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { hostModulesDir } from './lib/deps.js'
import { diarizationAvailable, DIARIZE_DEFAULTS } from './lib/diarize.js'
import { MEETING_FILES, meetingAudioFile, readMeetingCaptions, writeFinalTranscript } from './meeting-files.js'

/** Names the user gave to diarized speakers, keyed by speaker number. */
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

export function applySpeakerNames(dir, captions) {
  const names = loadSpeakerNames(dir)
  for (const caption of captions) {
    const name = names[String(caption.speaker)]
    if (name) caption.speakerName = name
  }
}

/** Speech seconds per speaker, for the speaker panel and the saved report. */
export function speakerGroups(captions) {
  const totals = new Map()
  for (const caption of captions) {
    if (caption.speaker == null) continue
    const bucket = totals.get(caption.speaker) ?? { speaker: caption.speaker, captions: 0, seconds: 0 }
    bucket.captions += 1
    bucket.seconds += Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))
    totals.set(caption.speaker, bucket)
  }
  return [...totals.values()]
    .sort((a, b) => a.speaker - b.speaker)
    .map(item => ({ ...item, seconds: Number(item.seconds.toFixed(1)) }))
}

/**
 * Build the speaker service for one runtime.
 *
 * @param {object} runtime
 */
export function createDiarization(runtime) {
  const service = {}

  /** The live meeting's captions come from memory; a saved one is re-read. */
  service.captionsFor = dir => (dir === runtime.state.dir ? runtime.state.captions : readMeetingCaptions(dir))

  /**
   * Write one meeting's speaker report and tell the page about it.
   *
   * @param {string} dir
   * @param {{quality?: object|null, groups: Array<object>, manual?: boolean}} report
   * @returns {{count: number, groups: Array<object>}}
   */
  service.saveReport = (dir, { quality = null, groups, manual = false }) => {
    const { state } = runtime
    const count = groups.length
    const document = { version: 2, count, quality, groups, generatedAt: new Date().toISOString() }
    if (manual) document.manual = true
    writeFileSync(join(dir, MEETING_FILES.speakers), JSON.stringify(document, null, 2))
    if (dir === state.dir) {
      state.speakerCount = count
      state.speakerQuality = quality
    }
    state.diarizationRev = (state.diarizationRev ?? 0) + 1
    runtime.broadcast({ type: 'speakers', dir, count, quality, rev: state.diarizationRev })
    return { count, groups }
  }

  /** Persist the labels of a finished diarization pass and refresh the saved transcript. */
  service.saveResult = (dir, captions, quality, groups) => {
    writeFinalTranscript(dir, captions)
    applySpeakerNames(dir, captions)
    service.saveReport(dir, { quality, groups })
  }

  /** Run the embedding + clustering pass on a worker so /state keeps answering. */
  service.runWorker = (dir, captions) => {
    const { state, settings } = runtime
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./lib/diarize-worker.js', import.meta.url), {
        workerData: {
          models: runtime.models,
          wavPath: meetingAudioFile(dir),
          captions: captions.map(caption => ({ id: caption.id, t0: caption.t0, t1: caption.t1 })),
          maxSpeakers: DIARIZE_DEFAULTS.maxSpeakers,
          forceSpeakers: Number(settings.expectedSpeakers ?? 0),
          minShare: DIARIZE_DEFAULTS.minShare,
          hostModules: hostModulesDir(),
        },
      })
      const cleanup = () => worker.terminate()
      worker.on('message', message => {
        if (message.type === 'progress') {
          state.diarizeProgress = { done: message.done, total: message.total }
          runtime.broadcast({
            type: 'status',
            status: state.status,
            dir,
            diarizing: true,
            progress: state.diarizeProgress,
          })
          return
        }
        if (message.type === 'done') {
          cleanup()
          resolve(message)
          return
        }
        if (message.type === 'error') {
          cleanup()
          reject(new Error(message.message))
        }
      })
      worker.on('error', error => {
        cleanup()
        reject(error)
      })
    })
  }

  /**
   * Manual speaker separation: embed every caption, cluster them, and either store
   * the labels or refuse to store a result the quality report calls unreliable.
   */
  service.start = async dir => {
    const { state, settings } = runtime
    if (state.diarizing) return { error: 'busy' }
    if (!diarizationAvailable(runtime.models)) return { error: 'models-missing' }
    const captions = service.captionsFor(dir)
    if (!captions.length) return { error: 'no-captions' }
    if (!existsSync(meetingAudioFile(dir))) return { error: 'no-audio' }
    const started = Date.now()
    state.diarizing = true
    // Which meeting the result belongs to: the page scopes its notice with it.
    state.diarizeDir = dir
    // Every attempt gets its own revision, rejected ones included.
    state.diarizeRev = (state.diarizeRev ?? 0) + 1
    state.speakerQuality = null
    state.diarizeProgress = { done: 0, total: captions.length }
    runtime.broadcast({ type: 'status', status: state.status, dir, diarizing: true, progress: state.diarizeProgress })
    try {
      const result = await service.runWorker(dir, captions)
      const forced = Number(settings.expectedSpeakers ?? 0) > 1
      if (result.quality.lowConfidence && !forced) {
        // Better to show nothing than to show a confident-looking wrong split.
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
          // 0 means "we could not tell"; the page shows a faint “unknown” chip for it.
          caption.speakerConfidence = 0
        } else {
          caption.speaker = assignment.speaker
          caption.speakerConfidence = Number(assignment.confidence.toFixed(2))
        }
      }
      service.saveResult(dir, captions, result.quality, result.groups)
      console.log(
        `[engine] diarized ${result.quality.units} captions / ${result.quality.speakers} speakers` +
          ` (silhouette ${result.quality.silhouette}, max share ${result.quality.maxShare})` +
          ` in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      )
      return { ok: true, quality: result.quality, groups: result.groups }
    } catch (error) {
      console.error('[engine] diarization failed:', error.message)
      state.speakerQuality = { failed: true }
      runtime.broadcast({ type: 'diarization', dir, failed: true })
      return { error: 'failed' }
    } finally {
      state.diarizing = false
      state.diarizeProgress = null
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
    }
    state.diarizationRev = (state.diarizationRev ?? 0) + 1
    runtime.broadcast({ type: 'speakers', dir, count: 0, quality: null, rev: state.diarizationRev })
  }

  /** Renumber 1..N in speaking order and carry the saved names along. */
  service.renumber = (dir, captions) => {
    const order = []
    for (const caption of captions) {
      if (caption.speaker == null) continue
      if (!order.includes(caption.speaker)) order.push(caption.speaker)
    }
    const mapping = new Map(order.map((speaker, index) => [speaker, index + 1]))
    for (const caption of captions) {
      if (caption.speaker == null) continue
      caption.speaker = mapping.get(caption.speaker)
    }
    const names = loadSpeakerNames(dir)
    const next = {}
    for (const [speaker, name] of Object.entries(names)) {
      const mapped = mapping.get(Number(speaker))
      if (mapped) next[String(mapped)] = name
    }
    saveSpeakerNames(dir, next)
    for (const caption of captions) {
      const name = next[String(caption.speaker)]
      if (name) caption.speakerName = name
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
