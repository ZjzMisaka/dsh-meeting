/** Silero VAD segmentation + SenseVoice recognition, shared by the live engine and offline tests. */
import { loadPackage } from './deps.js'

const SAMPLE_RATE = 16000
const FRAME = 512

/** @param {{models: string, threads?: number, language?: string, maxSegmentSeconds?: number}} options */
export function createRecognizer({ models, threads = 4, language = 'auto' }) {
  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: `${models}/sensevoice/model.int8.onnx`, language, useInverseTextNormalization: 1 },
      tokens: `${models}/sensevoice/tokens.txt`,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  }
  const recognizer = new (loadPackage('sherpa-onnx-node').OfflineRecognizer)(config)
  return {
    /** @param {Float32Array} samples @param {string} [lang] */
    transcribe(samples, lang = language) {
      if (lang !== config.modelConfig.senseVoice.language) {
        config.modelConfig.senseVoice.language = lang
        recognizer.setConfig(config)
      }
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
      recognizer.decode(stream)
      const result = recognizer.getResult(stream)
      return { text: (result.text ?? '').trim(), lang: result.lang ?? null, raw: result }
    },
  }
}

/** Reported once if the installed sherpa build does not expose the segment origin. */
let warnedMissingOrigin = false

/**
 * Timestamp a segment from its own position in the stream.
 *
 * A closed segment carries the absolute sample index its audio begins at, and
 * its samples begin exactly there. Deriving the time from how much audio has
 * been fed instead is wrong in two different ways at once, because the detector
 * emits a segment later than the audio it holds: a segment closed by silence is
 * only released once `minSilenceDuration` more audio has passed, while one
 * closed by the duration cap is released immediately. Measured on this build,
 * those two cases drift by different amounts (0.45 s and 0.10 s), so no fixed
 * correction covers both — anchoring on the segment's own origin does, whatever
 * the detector's thresholds are set to.
 *
 * The origin is trusted only when it is a position the stream can actually have
 * reached. A binding that reports a placeholder would otherwise stamp every
 * caption at the same instant, which is worse than the drift being replaced.
 *
 * The origin only has to be a position inside the stream, not one with room for
 * the whole segment: the flush pads the last frame with zeros, so a segment that
 * closes mid-speech is handed samples past the end of the recording. Those are
 * dropped rather than allowed to stamp a window that holds no audio.
 *
 * @param {{start?: number, samples: Float32Array}} segment
 * @param {number} fed samples accepted so far
 * @param {number} previousEnd end of the last segment handed out
 * @returns {{samples: Float32Array, t0: number, t1: number}}
 */
function stampSegment(segment, fed, previousEnd) {
  const samples = segment.samples
  const origin = Number(segment.start)
  const plausible = Number.isFinite(origin) && origin >= previousEnd && origin <= fed
  let from
  let kept = samples
  if (plausible) {
    from = origin
    const real = Math.max(0, Math.min(samples.length, fed - origin))
    if (real < samples.length) kept = samples.subarray(0, real)
  } else {
    // Without a usable origin the only anchor left is the end of the stream,
    // which leaves every silence-closed caption late by that wait. Stay usable,
    // but make the degradation visible instead of silently drifting the timeline.
    if (!warnedMissingOrigin) {
      warnedMissingOrigin = true
      console.warn(
        '[asr] speech segment origin is missing or implausible; caption times will drift late by the VAD silence tail',
      )
    }
    from = Math.max(0, fed - samples.length)
  }
  const t0 = from / SAMPLE_RATE
  return { samples: kept, t0, t1: (from + kept.length) / SAMPLE_RATE }
}

/**
 * Feed arbitrary PCM chunks; emit closed speech segments.
 * @param {{models: string, maxSegmentSeconds?: number, minSilenceSeconds?: number, threshold?: number,
 *          drafts?: boolean}} options
 */
export function createSegmenter({
  models,
  maxSegmentSeconds = 12,
  minSilenceSeconds = 0.45,
  threshold = 0.5,
  drafts = true,
}) {
  const vad = new (loadPackage('sherpa-onnx-node').Vad)(
    {
      sileroVad: {
        model: `${models}/vad/silero_vad.onnx`,
        threshold,
        minSilenceDuration: minSilenceSeconds,
        minSpeechDuration: 0.25,
        maxSpeechDuration: maxSegmentSeconds,
        windowSize: FRAME,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    maxSegmentSeconds + minSilenceSeconds + 2,
  )

  let fed = 0
  let emitted = 0
  let pending = new Float32Array(0)
  // The draft view below keeps the audio of the utterance the VAD has not
  // released yet. It is a small ring rather than an ever-growing array: the
  // detector can hold at most one max-length segment, and a forced cut resets
  // the draft to the cut point.
  const capacity = Math.ceil((maxSegmentSeconds + 1) * SAMPLE_RATE)
  let history = drafts === true ? new Float32Array(capacity) : null
  const preroll = Math.round(SAMPLE_RATE * 0.3)
  let received = 0
  let stored = 0
  let speaking = false
  let draftStart = 0

  /** Append input audio to the bounded history. `received` is an absolute index. */
  function remember(samples) {
    if (samples.length >= capacity) {
      history.set(samples.subarray(samples.length - capacity))
      received += samples.length
      stored = capacity
      return
    }
    const at = received % capacity
    const head = Math.min(samples.length, capacity - at)
    history.set(samples.subarray(0, head), at)
    if (head < samples.length) history.set(samples.subarray(head), 0)
    received += samples.length
    stored = Math.min(capacity, stored + samples.length)
  }

  /** Copy `[from, to)` out of the ring; callers clamp both ends beforehand. */
  function recall(from, to) {
    const length = Math.max(0, to - from)
    const out = new Float32Array(length)
    if (length === 0) return out
    const at = from % capacity
    const head = Math.min(length, capacity - at)
    out.set(history.subarray(at, at + head))
    if (head < length) out.set(history.subarray(0, length - head), head)
    return out
  }

  /** Hand out the front segment, remembering where it ended. */
  function take() {
    const segment = stampSegment(vad.front(false), fed, emitted)
    emitted = Math.round(segment.t1 * SAMPLE_RATE)
    vad.pop()
    return segment
  }

  /** @param {Float32Array} chunk @returns {{samples: Float32Array, t0: number, t1: number}[]} */
  function feed(chunk) {
    if (history) remember(chunk)
    else received += chunk.length
    const merged = new Float32Array(pending.length + chunk.length)
    merged.set(pending)
    merged.set(chunk, pending.length)
    const out = []
    let offset = 0
    for (; offset + FRAME <= merged.length; offset += FRAME) {
      vad.acceptWaveform(merged.subarray(offset, offset + FRAME))
      fed += FRAME
      while (!vad.isEmpty()) out.push(take())
      if (history) {
        // The detector only exposes a segment once it closes (or hits the
        // duration cap). While it is still speaking, remember where this draft
        // began, including a short pre-roll for the onset the detector needed a
        // few frames to confirm. A forced cut advances the start to the cut so
        // the next draft never repeats the finalized audio.
        if (vad.isDetected()) {
          if (!speaking) {
            speaking = true
            draftStart = Math.max(emitted, fed - FRAME - preroll)
          }
          if (emitted > draftStart) draftStart = emitted
        } else {
          speaking = false
        }
      }
    }
    pending = merged.slice(offset)
    return out
  }

  /** Flush the tail at end of stream. */
  function flush() {
    if (pending.length) {
      const chunk = pending
      pending = new Float32Array(0)
      const padded = new Float32Array(FRAME)
      padded.set(chunk)
      vad.acceptWaveform(padded)
      // The detector needs whole frames, but the zeros added to fill this one are
      // not audio: they must not advance the stream clock, or every timestamp
      // derived from `seconds` overruns the recording by up to one frame.
      fed += chunk.length
    }
    vad.flush()
    const out = []
    while (!vad.isEmpty()) out.push(take())
    speaking = false
    return out
  }

  /**
   * Audio of the speech that is still in progress, or null between utterances.
   *
   * SenseVoice is an offline model, so this is not a stateful streaming
   * recognizer: callers re-decode this growing window at a throttled cadence
   * and keep the last non-empty transcript as the provisional line. The
   * returned samples cover the same audio the final segment will cover; the
   * final VAD segment remains the source of truth for the saved caption.
   *
   * @returns {{samples: Float32Array, t0: number, t1: number}|null}
   */
  function draft() {
    if (!history || !speaking) return null
    const from = Math.max(emitted, draftStart, received - stored)
    if (from >= received) return null
    return { samples: recall(from, received), t0: from / SAMPLE_RATE, t1: received / SAMPLE_RATE }
  }

  return {
    feed,
    flush,
    draft,
    /**
     * Turn draft retention on/off without recreating the VAD. Disabling frees
     * the ring immediately; enabling starts from the next chunk, so a toggle
     * mid-utterance previews the remainder rather than the whole segment.
     */
    setDraftEnabled(enabled) {
      const next = enabled === true
      if (next === Boolean(history)) return
      if (!next) {
        history = null
        stored = 0
        speaking = false
        draftStart = 0
        return
      }
      history = new Float32Array(capacity)
      stored = 0
      speaking = false
      draftStart = received
    },
    get seconds() {
      return fed / SAMPLE_RATE
    },
  }
}

export { SAMPLE_RATE }
