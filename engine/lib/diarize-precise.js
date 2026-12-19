/**
 * Accuracy-first speaker diarization.
 *
 * This is the pyannote/speaker-diarization-community-1 pipeline in JavaScript
 * (diarization-js): sliding-window powerset segmentation, WeSpeaker ResNet34
 * embeddings with overlap exclusion, then PLDA + AHC + VBx clustering. The
 * result is a frame-level "who spoke when" timeline over the whole recording,
 * not one embedding per ASR caption. Captions are aligned to that timeline
 * afterwards.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DiarizationPipeline } from './diarization-pipeline.js'
import { PRECISE_DIARIZATION_FILES } from './diarize-model.js'
import { loadOrt } from './ort-runtime.js'
import { readWav } from './wav.js'

/** Settings chosen for accuracy rather than the fastest diarization-js run. */
export const PRECISE_DEFAULTS = Object.freeze({
  /** pyannote's default: five overlapping 10 s windows per second. */
  segmentationStep: 0.1,
  /** Do not train speaker embeddings on frames where two voices overlap. */
  embeddingExcludeOverlap: true,
  /** Keep speaker turns down to 0.5 s instead of dropping everything under 1 s. */
  minFbankFrames: 50,
  /** Smaller batches than the library defaults: same models, lower peak RSS. */
  segmentationBatchSize: 8,
  embeddingBatchSize: 8,
})

/** A caption needs a strict majority of its covered speech to get a label. */
export const MIN_SPEAKER_SHARE = 0.5
/** Below this winning share × speech coverage a line is left for manual assignment. */
export const MIN_LABEL_CONFIDENCE = 0.25
/** Below this speech coverage an automatic pass is not trustworthy. */
export const MIN_ACCEPTED_COVERAGE = 0.25

const round = (value, digits) => Number(value.toFixed(digits))
const intervalOverlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))

/**
 * Attach frame-level turns to captions without splitting or rewriting text.
 *
 * A caption belongs to the speaker covering a strict majority of its covered
 * speech. A 50/50 split, a three-way split, or a line the diarizer found no
 * speech in is left unlabelled rather than guessed. Confidence is the winning
 * speaker's share times the fraction of the caption covered by diarized speech,
 * so a line spanning a handover or only partly covered is visibly less certain.
 *
 * Pure and exported for model-free tests.
 *
 * @param {Array<{id: string, t0: number, t1: number}>} captions
 * @param {Array<{start: number, end: number, speaker: string|number}>} segments
 * @returns {{assignments: Array<{id: string, speaker: number|null, confidence: number}>,
 *            groups: Array<{speaker: number, captions: number, seconds: number}>,
 *            quality: object}}
 */
export function alignCaptionsToDiarization(captions, segments) {
  const turns = (segments ?? [])
    .map(segment => ({
      start: Math.max(0, Number(segment.start) || 0),
      end: Math.max(0, Number(segment.end) || 0),
      speaker: segment.speaker,
    }))
    .filter(segment => segment.speaker != null && segment.end > segment.start)

  let coveredDuration = 0
  let totalDuration = 0
  let ambiguous = 0
  let mixed = 0
  const raw = captions.map(caption => {
    const t0 = Math.max(0, Number(caption.t0) || 0)
    const t1 = Math.max(t0, Number(caption.t1) || 0)
    const duration = t1 - t0
    totalDuration += duration

    const covered = new Map()
    for (const turn of turns) {
      const overlap = intervalOverlap(t0, t1, turn.start, turn.end)
      if (overlap <= 0) continue
      covered.set(turn.speaker, (covered.get(turn.speaker) ?? 0) + overlap)
    }
    if (covered.size === 0) return { id: caption.id, rawSpeaker: null, confidence: 0, duration }
    if (covered.size > 1) mixed += 1

    let coveredTotal = 0
    let bestSpeaker = null
    let best = -1
    for (const [speaker, amount] of covered) {
      coveredTotal += amount
      if (amount > best) {
        best = amount
        bestSpeaker = speaker
      }
    }
    coveredDuration += Math.min(duration, coveredTotal)
    const share = coveredTotal > 0 ? best / coveredTotal : 0
    const coverage = duration > 0 ? Math.min(1, coveredTotal / duration) : 0
    const confidence = round(share * coverage, 3)
    // Exactly half (or a plurality without a majority) is not a safe answer.
    if (share <= MIN_SPEAKER_SHARE + 1e-9 || confidence < MIN_LABEL_CONFIDENCE) {
      ambiguous += 1
      return { id: caption.id, rawSpeaker: null, confidence: 0, duration }
    }
    return { id: caption.id, rawSpeaker: bestSpeaker, confidence, duration }
  })

  // Number speakers by first appearance in caption order, keeping source-local
  // numbers stable across UI reloads and matching the manual renumber helper.
  const speakerNumbers = new Map()
  for (const item of raw) {
    if (item.rawSpeaker == null || speakerNumbers.has(item.rawSpeaker)) continue
    speakerNumbers.set(item.rawSpeaker, speakerNumbers.size + 1)
  }

  const assignments = raw.map(item => ({
    id: item.id,
    speaker: item.rawSpeaker == null ? null : (speakerNumbers.get(item.rawSpeaker) ?? null),
    confidence: item.confidence,
  }))

  const buckets = new Map()
  let assignedCaptions = 0
  for (const item of raw) {
    if (item.rawSpeaker == null) continue
    assignedCaptions += 1
    const speaker = speakerNumbers.get(item.rawSpeaker)
    const bucket = buckets.get(speaker) ?? { speaker, captions: 0, seconds: 0 }
    bucket.captions += 1
    bucket.seconds += item.duration
    buckets.set(speaker, bucket)
  }
  const groups = [...buckets.values()]
    .sort((a, b) => a.speaker - b.speaker)
    .map(group => ({ ...group, seconds: round(group.seconds, 1) }))
  const coverage = totalDuration > 0 ? coveredDuration / totalDuration : 0
  let largest = 0
  for (const group of groups) largest = Math.max(largest, group.seconds)
  const quality = {
    // Kept for the shared report schema; the VBx confidence is not a silhouette.
    silhouette: null,
    maxShare: groups.length > 0 ? round(largest / groups.reduce((sum, group) => sum + group.seconds, 0), 3) : 0,
    lowConfidence: assignedCaptions === 0 || coverage < MIN_ACCEPTED_COVERAGE,
    speakers: groups.length,
    units: captions.length,
    assigned: assignedCaptions,
    ambiguous,
    mixed,
    coverage: round(coverage, 3),
  }
  return { assignments, groups, quality }
}

/**
 * Run community-1 on one complete track and return the assignment shape the
 * speaker service already consumes.
 *
 * `requestedSpeakers` is intentionally only reported as a request. This model
 * estimates the count from frame-level evidence; forcing a number on fewer
 * captions was exactly what collapsed earlier versions. Setting a track to 1
 * remains an exact shortcut in the service and never reaches this function.
 *
 * @param {{models: string, cacheRoot: string, wavPath: string,
 *          captions: Array<{id:string,t0:number,t1:number}>,
 *          requestedSpeakers?: number, onProgress?: (done: number, total: number, stage?: string) => void}} options
 */
export async function runPreciseDiarization({
  models,
  cacheRoot,
  wavPath,
  captions,
  requestedSpeakers = 0,
  onProgress = () => {},
}) {
  const { samples, sampleRate } = readWav(wavPath)
  const ort = loadOrt(cacheRoot)
  const pldaParamsJson = JSON.parse(readFileSync(join(models, PRECISE_DIARIZATION_FILES.plda), 'utf8'))
  const pipeline = await DiarizationPipeline.create({
    ort,
    segmentationModel: join(models, PRECISE_DIARIZATION_FILES.segmentation),
    embeddingModel: join(models, PRECISE_DIARIZATION_FILES.embedding),
    pldaParamsJson,
    executionProviders: ['cpu'],
    ...PRECISE_DEFAULTS,
  })

  // Report one monotone 0..1000 scale instead of the library's per-step
  // fractions. The service stretches that fraction over this track's captions.
  const ranges = {
    segmentation: [0, 0.14],
    features: [0.14, 0.18],
    embedding: [0.18, 0.94],
    clustering: [0.94, 0.97],
    reconstruction: [0.97, 0.995],
  }
  let lastProgress = -1
  const report = progress => {
    const range = ranges[progress.step] ?? [0, 1]
    const fraction = Math.max(0, Math.min(1, Number(progress.fraction) || 0))
    const value = Math.min(999, Math.max(0, Math.round((range[0] + (range[1] - range[0]) * fraction) * 1000)))
    if (value > lastProgress) lastProgress = value
    // Repeated values are still heartbeats: a long preprocessing or clustering
    // step can make no visible percentage movement while doing useful work.
    onProgress(lastProgress, 1000, progress.step)
  }
  onProgress(0, 1000, 'segmentation')
  const { result, metrics } = await pipeline.run(samples, sampleRate, { onProgress: report })
  const aligned = alignCaptionsToDiarization(captions, result.segments)
  if (requestedSpeakers > 1) {
    aligned.quality.requestedSpeakers = requestedSpeakers
    aligned.quality.speakerCountMatches = aligned.quality.speakers === requestedSpeakers
  }
  onProgress(1000, 1000, 'done')

  return {
    ...aligned,
    engine: 'pyannote-community-1',
    metrics: {
      numSpeakers: result.numSpeakers,
      turns: result.segments.length,
      audioDurationSec: round(metrics.audioDurationSec, 3),
      processingMs: round(metrics.totalProcessingMs, 1),
      rtf: round(metrics.rtf, 3),
      numEmbeddings: metrics.numEmbeddings,
      numVbxClusters: metrics.numVbxClusters,
    },
  }
}
