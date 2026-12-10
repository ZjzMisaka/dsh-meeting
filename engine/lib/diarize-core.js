/**
 * Diarization core: embed one vector per caption, cluster them, and hand every
 * caption its own label, confidence and (for the shortest lines) an inherited
 * neighbour label. Runs on a worker thread via diarize-worker.js.
 */
import { join } from 'node:path'
import { readWav } from './wav.js'
import { loadPackage } from './deps.js'
import { clusterEmbeddings, DIARIZE_DEFAULTS } from './diarize.js'

/**
 * @param {{models: string, wavPath: string, captions: Array<{id:string,t0:number,t1:number}>,
 *          maxSpeakers?: number, minShare?: number, onProgress?: (done: number, total: number) => void}} options
 */
export function runDiarization({ models, wavPath, captions, maxSpeakers, forceSpeakers, minShare, onProgress = () => {} }) {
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
    let vector = null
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
        silhouette: 0, maxShare: 0, lowConfidence: true, speakers: 0,
        units: units.length, embedded: 0, error: failures[0] ?? null,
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

  // Captions too short to embed borrow the closest labelled neighbour, as a human would.
  const labelled = [...labels.values()]
    .filter(item => item.speaker != null)
    .sort((a, b) => a.t0 - b.t0)

  /** Nearest labelled unit by time; `labelled` is sorted so a binary search is enough. */
  const nearest = (t0, t1) => {
    let low = 0
    let high = labelled.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      if (labelled[middle].t1 < t0) low = middle + 1
      else high = middle - 1
    }
    let best = null
    let bestGap = Infinity
    for (const index of [low - 1, low]) {
      const item = labelled[index]
      if (!item) continue
      const gap = Math.min(Math.abs(item.t0 - t1), Math.abs(t0 - item.t1))
      if (gap < bestGap) { bestGap = gap; best = item }
    }
    return { item: best, gap: bestGap }
  }

  const assignments = captions.map(caption => {
    const direct = labels.get(caption.id)
    if (direct) return { id: caption.id, speaker: direct.speaker, confidence: direct.confidence }
    const found = nearest(caption.t0, caption.t1)
    if (found.item && found.gap <= DIARIZE_DEFAULTS.inheritSeconds) {
      return { id: caption.id, speaker: found.item.speaker, confidence: 0.2 }
    }
    return { id: caption.id, speaker: null, confidence: 0 }
  })

  const durationsById = new Map(captions.map(caption => [caption.id, Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))]))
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

  return { assignments, quality: result.quality, groups }
}
