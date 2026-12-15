/**
 * Re-cut a whole recording after the fact, then transcribe it again.
 *
 * The live pass cuts on silence alone, so a sentence with a short pause inside
 * it becomes two lines, and two people meeting inside a short pause become one.
 * Neither can be fixed line by line without guessing. This redoes the
 * segmentation over the whole file instead:
 *
 *   speech regions  — the VAD, which is reliable about where speech is
 *   change points   — pyannote's per-frame voices, wherever one voice gives way
 *                     to another for long enough to be a turn rather than a wobble
 *   segments        — regions cut at change points, then joined across gaps too
 *                     short to be a turn boundary
 *
 * The result is written into the original meeting's `recut/` child. Its text
 * comes from a fresh recognition, so it may differ from the original line by
 * line — that is why the original is kept and this one is a separate artefact
 * rather than an edit.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createSegmenter, createRecognizer } from './asr.js'
import { captionId, normalizeLang } from './caption.js'
import { loadOrt } from './ort-runtime.js'

/** The segmentation model is the only extra file a re-cut needs. */
export function segmentationAvailable(models) {
  return existsSync(join(models, 'segmentation', 'model.onnx'))
}

const RATE = 16000
const WINDOW_SECONDS = 10
/** 589 frames cover the window; calibrated against a synthetic boundary. */
const FRAME_SECONDS = WINDOW_SECONDS / 589

export const RECUT_DEFAULTS = {
  /** A pause shorter than this does not end a turn, so the two sides are joined. */
  mergeGapSeconds: 0.7,
  /**
   * Ceiling on a joined segment. Pauses chain: four regions joined across three
   * short gaps became one 35 s stretch, and a single decode of that long a
   * window drops a third of the words. Must stay above the VAD's own maximum
   * region (about 14.45 s, not the configured 12): a lower ceiling would have to
   * cut inside one region, which is worse than not cutting at all.
   */
  maxMergedSeconds: 15,
  /** A voice change has to hold this long on both sides to be a real turn. */
  minVoiceRunSeconds: 0.7,
  /** Two change points closer than this describe the same turn. */
  dedupeSeconds: 0.6,
  /** Never emit a segment shorter than this. */
  minSegmentSeconds: 0.5,
  /** Window hop for scanning change points across the file. */
  scanHopSeconds: 2.5,
}

/**
 * Speech regions for the whole file, from the production VAD.
 *
 * `onProgress` is called after every one-second feed with the processed fraction,
 * so the worker can report progress without making this synchronous scanner
 * itself asynchronous.
 */
export function speechRegions(models, samples, onProgress = () => {}) {
  const segmenter = createSegmenter({ models })
  const regions = []
  const take = segments => {
    for (const segment of segments) regions.push({ t0: segment.t0, t1: segment.t1 })
  }
  const total = Math.max(1, Math.ceil(samples.length / RATE))
  let done = 0
  for (let at = 0; at < samples.length; at += RATE) {
    take(segmenter.feed(samples.subarray(at, Math.min(samples.length, at + RATE))))
    done += 1
    onProgress(Math.min(1, done / total))
  }
  take(segmenter.flush())
  onProgress(1)
  return regions
}

/**
 * Times where one voice gives way to another, from the segmentation model.
 *
 * Only the *position* of a handover is used. The model numbers voices locally
 * per window, so those numbers are not comparable across windows and are
 * deliberately discarded.
 *
 * @param {{models: string, cacheRoot: string, samples: Float32Array,
 *          onProgress?: (fraction: number) => void}} options
 */
export async function findChangePoints({ models, cacheRoot, samples, onProgress = () => {} }) {
  const ort = loadOrt(cacheRoot)
  const session = await ort.InferenceSession.create(`${models}/segmentation/model.onnx`, { intraOpNumThreads: 4 })
  const inputName = session.inputNames[0]
  const outputName = session.outputNames[0]
  const active = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]
  const frames = WINDOW_SECONDS * RATE
  const duration = samples.length / RATE
  const hop = RECUT_DEFAULTS.scanHopSeconds
  const starts = []
  for (let start = 0; start + WINDOW_SECONDS <= duration; start += hop) starts.push(start)
  if (starts.length === 0) starts.push(0)

  const points = []
  for (const [index, start] of starts.entries()) {
    const buffer = new Float32Array(frames)
    const from = Math.round(start * RATE)
    const available = Math.max(0, Math.min(frames, samples.length - from))
    buffer.set(samples.subarray(from, from + available))
    const result = await session.run({ [inputName]: new ort.Tensor('float32', buffer, [1, 1, frames]) })
    const out = result[outputName]
    const frameCount = out.dims[out.dims.length - 2]
    const classes = out.dims[out.dims.length - 1]
    const voices = new Int8Array(frameCount)
    for (let f = 0; f < frameCount; f++) {
      let best = 0
      let bestScore = -Infinity
      for (let c = 0; c < classes; c++) {
        const value = out.data[f * classes + c]
        if (value > bestScore) {
          bestScore = value
          best = c
        }
      }
      const set = active[best] ?? []
      voices[f] = set.length === 0 ? -1 : set.length === 1 ? set[0] : 3
    }
    // Runs of one voice, ignoring silence: a pause between two voices is exactly
    // the case that matters here, because the join step would otherwise glue the
    // two speakers back together on the strength of the short gap alone.
    const runs = []
    for (let f = 0; f < frameCount; f++) {
      const voice = voices[f]
      if (voice < 0) continue
      const last = runs[runs.length - 1]
      if (last && last.voice === voice) last.length += 1
      else runs.push({ voice, length: 1, start: f })
    }
    for (let i = 1; i < runs.length; i++) {
      const before = runs[i - 1]
      const after = runs[i]
      if (before.voice === 3 || after.voice === 3) continue
      if (before.voice === after.voice) continue
      const held = Math.min(before.length, after.length) * FRAME_SECONDS
      if (held < RECUT_DEFAULTS.minVoiceRunSeconds) continue
      points.push(start + after.start * FRAME_SECONDS)
    }
    onProgress((index + 1) / starts.length)
  }

  // The same turn is seen by several overlapping windows; keep one.
  points.sort((a, b) => a - b)
  const merged = []
  for (const point of points) {
    if (merged.length === 0 || point - merged[merged.length - 1] > RECUT_DEFAULTS.dedupeSeconds) merged.push(point)
  }
  return merged
}

/**
 * Cut speech regions at change points, then join the pieces that a short pause
 * had split without any turn in between.
 */
export function buildSegments(regions, changePoints, options = {}) {
  const mergeGap = options.mergeGapSeconds ?? RECUT_DEFAULTS.mergeGapSeconds
  const minSegment = options.minSegmentSeconds ?? RECUT_DEFAULTS.minSegmentSeconds
  const maxMerged = options.maxMergedSeconds ?? RECUT_DEFAULTS.maxMergedSeconds
  const cuts = [...changePoints].sort((a, b) => a - b)

  const pieces = []
  for (const region of regions) {
    let from = region.t0
    for (const cut of cuts) {
      if (cut >= region.t1 - minSegment) break
      if (cut <= from + minSegment) continue
      pieces.push({ t0: from, t1: cut })
      from = cut
    }
    pieces.push({ t0: from, t1: region.t1 })
  }

  const joined = []
  for (const piece of pieces) {
    const last = joined[joined.length - 1]
    if (!last) {
      joined.push({ ...piece })
      continue
    }
    const gap = piece.t0 - last.t1
    // Join only when no change point sits in the gap: a pause with a turn in it
    // is a boundary, not a hiccup. The length ceiling keeps a chain of short
    // pauses from building a segment that recognition cannot handle in one pass.
    const turnInGap = cuts.some(cut => cut > last.t1 - 0.05 && cut < piece.t0 + 0.05)
    if (gap <= mergeGap && !turnInGap && piece.t1 - last.t0 <= maxMerged) last.t1 = piece.t1
    else joined.push({ ...piece })
  }
  return joined.filter(segment => segment.t1 - segment.t0 >= minSegment)
}

/**
 * Transcribe every segment with the production recogniser.
 *
 * `language` is the hint every segment is decoded with. `pinLanguage` makes it a
 * lock the detected language may not override, which is how the live pass treats
 * the meeting-language setting; without it the detected tag wins, exactly as it
 * does live.
 *
 * @param {{models: string, samples: Float32Array,
 *          segments: Array<{t0: number, t1: number}>,
 *          language?: string, pinLanguage?: boolean, onProgress?: (fraction: number) => void}} options
 */
export async function transcribeSegments({
  models,
  samples,
  segments,
  language = 'auto',
  pinLanguage = false,
  onProgress = () => {},
}) {
  const recognizer = createRecognizer({ models, language })
  const captions = []
  for (const [index, segment] of segments.entries()) {
    const from = Math.max(0, Math.round(segment.t0 * RATE))
    const to = Math.min(samples.length, Math.round(segment.t1 * RATE))
    const result = recognizer.transcribe(samples.subarray(from, to), language)
    if (!result.text) {
      onProgress((index + 1) / segments.length)
      await new Promise(resolve => setImmediate(resolve))
      continue
    }
    captions.push({
      seq: captions.length + 1,
      id: captionId(captions.length + 1),
      t0: Number(segment.t0.toFixed(2)),
      t1: Number(segment.t1.toFixed(2)),
      text: result.text,
      lang: pinLanguage ? language : (normalizeLang(result.lang) ?? language),
    })
    onProgress((index + 1) / segments.length)
    // Recognition is a blocking native call, and a whole meeting of them ran on
    // the engine's only thread: /state could not answer for the entire second
    // half of a re-cut, so the page sat at the phase boundary looking frozen.
    await new Promise(resolve => setImmediate(resolve))
  }
  return captions
}
