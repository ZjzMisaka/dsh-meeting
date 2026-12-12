/**
 * Propose a cut point for captions that hold more than one speaker.
 *
 * The VAD cuts on silence, so two turns merge whenever the gap between them is
 * shorter than the detector's silence threshold — whatever the caption's length.
 * Measured on labelled recordings, every caption of 9 s or more in the ja/zh
 * meetings held a second voice, and about a third of the 3-9 s ones did too.
 *
 * A caption is only ever *proposed* here: the caller decides whether to apply
 * it, and applying it goes through resegment's lossless cut, which cannot change
 * the text. Short captions are deliberately left alone — the same detector is
 * 14-67% precise below 6 s, so nominating them would be noise.
 *
 * The model is pyannote's segmentation network read directly: for each 10 s
 * window it says which of up to three local voices is active per frame, and a
 * real turn change is a sustained handover between two of them rather than the
 * rapid alternation that over-segmentation produces.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readWav } from './wav.js'
import { loadPackage } from './deps.js'

/** 589 frames cover a 10 s window; verified with a synthetic silence/speech boundary. */
const FRAMES_PER_WINDOW_SECONDS = 10 / 589
const WINDOW_SECONDS = 10
const RATE = 16000
/** A clean boundary shorter than this is noise; fall back to the loose one. */
const MIN_CLEAN_FRAMES = Math.round(0.5 / FRAMES_PER_WINDOW_SECONDS)

export const SPLIT_DEFAULTS = {
  /** Below this a caption is not worth proposing, and the detector is not reliable. */
  minCaptionSeconds: 9,
  /** A handover shorter than this is alternation, not a turn change. */
  minHandoverSeconds: 1,
  /** Each side of the cut must be this long to carry its own text. */
  minPieceSeconds: 0.8,
}

export function segmentationAvailable(models) {
  return existsSync(join(models, 'segmentation', 'model.onnx'))
}

/** Active local voices per frame, from the powerset argmax. */
const ACTIVE = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]

/**
 * Propose cuts for one meeting.
 *
 * @param {{models: string, wavPath: string, captions: Array<object>, offset?: number,
 *          minCaptionSeconds?: number, minHandoverSeconds?: number,
 *          onProgress?: (done: number, total: number) => void}} options
 * @returns {Promise<Array<{id: string, cutAt: number, tokenIndex: number, handoverSeconds: number, confidence: number}>>}
 */
export async function proposeSplits({
  models,
  wavPath,
  captions,
  offset = 0,
  minCaptionSeconds = SPLIT_DEFAULTS.minCaptionSeconds,
  minHandoverSeconds = SPLIT_DEFAULTS.minHandoverSeconds,
  onProgress = () => {},
  onCandidate = () => {},
}) {
  const modelPath = join(models, 'segmentation', 'model.onnx')
  if (!existsSync(modelPath)) return []

  const ort = loadPackage('onnxruntime-node')
  const { samples } = readWav(wavPath)
  const session = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: 4 })
  const inputName = session.inputNames[0]
  const outputName = session.outputNames[0]

  const eligible = captions.filter(caption => {
    const seconds = (caption.t1 - caption.t0)
    if (seconds < minCaptionSeconds) return false
    if (!caption.tokens || !caption.timestamps) return false
    if (caption.tokens.length !== caption.timestamps.length) return false
    return caption.tokens.join('') === caption.text
  })

  /** Voices per frame for a window starting at `start` seconds. */
  const runWindow = async start => {
    const buffer = new Float32Array(WINDOW_SECONDS * RATE)
    const from = Math.max(0, Math.round(start * RATE))
    const available = Math.max(0, Math.min(buffer.length, samples.length - from))
    if (available > 0) buffer.set(samples.subarray(from, from + available))
    const result = await session.run({ [inputName]: new ort.Tensor('float32', buffer, [1, 1, buffer.length]) })
    const out = result[outputName]
    const frames = out.dims[out.dims.length - 2]
    const classes = out.dims[out.dims.length - 1]
    const voices = new Int8Array(frames)
    for (let f = 0; f < frames; f++) {
      let best = 0
      let bestScore = -Infinity
      for (let c = 0; c < classes; c++) {
        const value = out.data[f * classes + c]
        if (value > bestScore) { bestScore = value; best = c }
      }
      const active = ACTIVE[best] ?? []
      voices[f] = active.length === 1 ? active[0] : active.length === 0 ? -1 : 3
    }
    return voices
  }

  /**
   * Best handover inside the caption, under two rules that answer different
   * questions.
   *
   * `clean` requires the two voices to be adjacent with no silence between them;
   * it is where the text actually changes hands, so the cut reads well.
   * `loose` drops silence before comparing, which is what the scoring that
   * validated recall did — it finds turn changes separated by a short pause, but
   * can place the boundary mid-phrase.
   *
   * A clean boundary is preferred whenever it is at least half a second long;
   * otherwise the loose one is used and flagged, so the caller knows the cut is
   * a best guess rather than a clean handover.
   */
  const findHandover = (voices, fromFrame, toFrame) => {
    const full = []
    const speech = []
    for (let f = 0; f < voices.length; f++) {
      const voice = voices[f]
      const lastFull = full[full.length - 1]
      if (lastFull && lastFull.voice === voice) lastFull.length += 1
      else full.push({ voice, length: 1, start: f })
      if (voice < 0) continue
      const lastSpeech = speech[speech.length - 1]
      if (lastSpeech && lastSpeech.voice === voice) lastSpeech.length += 1
      else speech.push({ voice, length: 1, start: f })
    }

    const best = runs => {
      let found = { length: 0, boundary: -1 }
      for (let i = 1; i < runs.length; i++) {
        const before = runs[i - 1]
        const after = runs[i]
        if (before.voice < 0 || after.voice < 0) continue
        if (before.voice === 3 || after.voice === 3) continue
        if (before.voice === after.voice) continue
        if (after.start < fromFrame || after.start > toFrame) continue
        const length = Math.min(before.length, after.length)
        if (length > found.length) found = { length, boundary: after.start }
      }
      return found
    }

    const clean = best(full)
    const loose = best(speech)
    if (clean.length > 0 && clean.length >= MIN_CLEAN_FRAMES) return { ...clean, clean: true }
    if (loose.length > 0) return { ...loose, clean: false }
    return { length: 0, boundary: -1, clean: false }
  }

  const out = []
  for (const [index, caption] of eligible.entries()) {
    const t0 = Math.max(0, caption.t0 - offset)
    const t1 = Math.max(t0 + 0.5, caption.t1 - offset)
    const ten = WINDOW_SECONDS
    const limit = Math.max(0, samples.length / RATE - ten)
    const clamp = value => Math.max(0, Math.min(limit, value))
    const starts = [t0 - 4, t0 - 2, t0, (t0 + t1) / 2 - ten / 2, t1 - ten].map(value => Number(clamp(value).toFixed(2)))

    let bestCut = null
    for (const start of [...new Set(starts)]) {
      const voices = await runWindow(start)
      // Only frames that fall inside the caption can be a cut for it.
      const fromFrame = Math.max(0, Math.ceil((t0 - start) / FRAMES_PER_WINDOW_SECONDS))
      const toFrame = Math.min(voices.length - 1, Math.floor((t1 - start) / FRAMES_PER_WINDOW_SECONDS))
      if (toFrame - fromFrame < 10) continue
      const handover = findHandover(voices, fromFrame, toFrame)
      const handoverSeconds = handover.length * FRAMES_PER_WINDOW_SECONDS
      // A clean boundary is trustworthy from half a second; a loose one has to
      // clear the full bar, because it may be measuring a pause rather than a
      // change of voice.
      const required = handover.clean ? MIN_CLEAN_FRAMES * FRAMES_PER_WINDOW_SECONDS : minHandoverSeconds
      if (handover.boundary < 0 || handoverSeconds < required) continue

      const cutAt = start + handover.boundary * FRAMES_PER_WINDOW_SECONDS
      const relative = cutAt - t0
      if (relative < SPLIT_DEFAULTS.minPieceSeconds) continue
      if (t1 - cutAt < SPLIT_DEFAULTS.minPieceSeconds) continue

      // Snap to the nearest token boundary: the text is cut between tokens, never inside one.
      let tokenIndex = 0
      let bestDistance = Infinity
      for (let i = 1; i < caption.timestamps.length; i++) {
        const distance = Math.abs(caption.timestamps[i] - relative)
        if (distance < bestDistance) { bestDistance = distance; tokenIndex = i }
      }
      if (tokenIndex <= 0) continue
      // A clean handover beats a longer loose one; among equals, longer wins.
      const better = !bestCut
        || (handover.clean && !bestCut.clean)
        || (handover.clean === bestCut.clean && handoverSeconds > bestCut.handoverSeconds)
      if (better) {
        bestCut = { id: caption.id, cutAt, tokenIndex, handoverSeconds, clean: handover.clean, confidence: handoverSeconds }
      }
    }

    if (bestCut) out.push({ ...bestCut, cutAt: Number(bestCut.cutAt.toFixed(3)) })
    onCandidate({ id: caption.id, seconds: caption.t1 - caption.t0, found: bestCut })
    onProgress(index + 1, eligible.length)
  }

  return out
}
