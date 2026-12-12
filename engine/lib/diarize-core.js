/**
 * Diarization core: embed one vector per caption, cluster them, and hand every
 * caption its own label, confidence and (for the shortest lines) a borrowed
 * neighbour label, but only where the neighbours agree. Runs on a worker thread
 * via diarize-worker.js.
 */
import { join } from 'node:path'
import { readWav } from './wav.js'
import { loadPackage } from './deps.js'
import { clusterEmbeddings, DIARIZE_DEFAULTS } from './diarize.js'

/**
 * Label the captions that were too short to embed, using the turns around them.
 *
 * A short line borrows a neighbour, as a human would — but only when the
 * neighbours agree. Between two different speakers it is as likely to be the
 * other person's interjection as a fragment of the previous sentence, and taking
 * the nearer one is exactly how a two-word "是的" gets credited to whoever spoke
 * before it. Those lines are left unlabelled so a human can place them.
 *
 * Pure and exported so the rule is testable without a model.
 *
 * @param {Array<{id: string, t0: number, t1: number}>} captions
 * @param {Map<string, {speaker: number|null, confidence: number}>} labels
 * @param {number} [reachSeconds] how far a short line may look for a neighbour
 * @returns {{assignments: Array<{id: string, speaker: number|null, confidence: number}>, uncertain: number}}
 */
export function assignShortCaptions(captions, labels, reachSeconds = DIARIZE_DEFAULTS.inheritSeconds) {
  const byId = new Map(captions.map(caption => [caption.id, caption]))
  const labelled = [...labels.entries()]
    .filter(([, item]) => item.speaker != null)
    .map(([id, item]) => {
      const caption = byId.get(id)
      return caption ? { speaker: item.speaker, t0: caption.t0, t1: caption.t1 } : null
    })
    .filter(Boolean)
    .sort((a, b) => a.t0 - b.t0)

  /** Label on each side of a span, with the gap to it. */
  const neighboursOf = (t0, t1) => {
    let before = null
    let after = null
    for (const item of labelled) {
      if (item.t1 < t0) {
        before = item
        continue
      }
      if (item.t0 > t1) {
        after = item
        break
      }
      // Overlapping: this span sits inside a turn that already has a label.
      return { before: item, after: item, gapBefore: 0, gapAfter: 0, overlapping: true }
    }
    return {
      before,
      after,
      gapBefore: before ? t0 - before.t1 : Infinity,
      gapAfter: after ? after.t0 - t1 : Infinity,
      overlapping: false,
    }
  }

  let uncertain = 0
  const assignments = captions.map(caption => {
    const direct = labels.get(caption.id)
    if (direct) return { id: caption.id, speaker: direct.speaker, confidence: direct.confidence }
    const { before, after, gapBefore, gapAfter, overlapping } = neighboursOf(caption.t0, caption.t1)
    if (overlapping) return { id: caption.id, speaker: before.speaker, confidence: 0.2 }
    const within = gap => gap <= reachSeconds
    const fromBefore = before && within(gapBefore) ? before : null
    const fromAfter = after && within(gapAfter) ? after : null
    if (fromBefore && fromAfter) {
      if (fromBefore.speaker === fromAfter.speaker) {
        return { id: caption.id, speaker: fromBefore.speaker, confidence: 0.2 }
      }
      uncertain += 1
      return { id: caption.id, speaker: null, confidence: 0 }
    }
    const only = fromBefore ?? fromAfter
    if (only) return { id: caption.id, speaker: only.speaker, confidence: 0.2 }
    return { id: caption.id, speaker: null, confidence: 0 }
  })

  return { assignments, uncertain }
}

/**
 * @param {{models: string, wavPath: string, captions: Array<{id:string,t0:number,t1:number}>,
 *          maxSpeakers?: number, minShare?: number, onProgress?: (done: number, total: number) => void}} options
 */
export function runDiarization({
  models,
  wavPath,
  captions,
  maxSpeakers,
  forceSpeakers,
  minShare,
  onProgress = () => {},
}) {
  const { samples, sampleRate } = readWav(wavPath)
  const sherpa = loadPackage('sherpa-onnx-node')
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: join(models, 'diarization', '3dspeaker_campplus.onnx'),
    numThreads: 2,
    debug: 0,
    provider: 'cpu',
  })

  const duration = samples.length / sampleRate
  const units = []
  for (const caption of captions) {
    const start = Math.max(0, Number(caption.t0) || 0)
    const end = Math.min(duration, Number(caption.t1) || 0)
    if (end - start < DIARIZE_DEFAULTS.minUnitSeconds) continue
    units.push({ id: caption.id, t0: start, t1: end })
  }
  onProgress(0, units.length)

  const vectors = []
  const durations = []
  const embedded = []
  const failures = []
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    const a = Math.round(unit.t0 * sampleRate)
    const b = Math.round(unit.t1 * sampleRate)
    let vector
    try {
      const stream = extractor.createStream()
      stream.acceptWaveform({ sampleRate, samples: samples.subarray(a, b) })
      // A copied buffer: Electron's worker threads refuse the addon's external one.
      vector = extractor.compute(stream, false)
    } catch (error) {
      vector = null
      if (failures.length < 3) failures.push(String(error && error.message ? error.message : error))
    }
    if (vector && vector.length > 0) {
      vectors.push(vector)
      durations.push(unit.t1 - unit.t0)
      embedded.push(unit)
    }
    if ((i + 1) % 10 === 0) onProgress(i + 1, units.length)
  }
  onProgress(units.length, units.length)

  if (vectors.length === 0) {
    return {
      assignments: [],
      quality: {
        silhouette: 0,
        maxShare: 0,
        lowConfidence: true,
        speakers: 0,
        units: units.length,
        embedded: 0,
        error: failures[0] ?? null,
      },
      groups: [],
    }
  }

  const result = clusterEmbeddings({ vectors, durations, maxSpeakers, forceSpeakers, minShare })
  const labels = new Map()
  for (let i = 0; i < embedded.length; i++) {
    const confidence = result.confidence[i]
    labels.set(embedded[i].id, {
      speaker: confidence === 0 ? null : result.labels[i],
      confidence,
      t0: embedded[i].t0,
      t1: embedded[i].t1,
    })
  }

  const { assignments, uncertain } = assignShortCaptions(captions, labels)

  const durationsById = new Map(
    captions.map(caption => [caption.id, Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))]),
  )
  const totals = new Map()
  for (const item of assignments) {
    if (item.speaker == null) continue
    const bucket = totals.get(item.speaker) ?? { speaker: item.speaker, captions: 0, seconds: 0 }
    bucket.captions += 1
    bucket.seconds += durationsById.get(item.id) ?? 0
    totals.set(item.speaker, bucket)
  }
  const groups = [...totals.values()]
    .sort((a, b) => a.speaker - b.speaker)
    .map(item => ({ ...item, seconds: Number(item.seconds.toFixed(1)) }))

  return {
    assignments,
    // `uncertain` counts the short lines left unlabelled because the two turns
    // around them disagree; the panel can offer those for a one-click decision.
    quality: { ...result.quality, uncertain },
    groups,
  }
}
