/** Silero VAD segmentation + SenseVoice recognition, shared by the live engine and offline tests. */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const sherpa = require('sherpa-onnx-node')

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
  const recognizer = new sherpa.OfflineRecognizer(config)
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

/**
 * Feed arbitrary PCM chunks; emit closed speech segments.
 * @param {{models: string, maxSegmentSeconds?: number, minSilenceSeconds?: number, threshold?: number}} options
 */
export function createSegmenter({ models, maxSegmentSeconds = 12, minSilenceSeconds = 0.45, threshold = 0.5 }) {
  const vad = new sherpa.Vad({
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
  }, maxSegmentSeconds + minSilenceSeconds + 2)

  let fed = 0
  let pending = new Float32Array(0)

  /** @param {Float32Array} chunk @returns {{samples: Float32Array, t0: number, t1: number}[]} */
  function feed(chunk) {
    const merged = new Float32Array(pending.length + chunk.length)
    merged.set(pending)
    merged.set(chunk, pending.length)
    const out = []
    let offset = 0
    for (; offset + FRAME <= merged.length; offset += FRAME) {
      vad.acceptWaveform(merged.subarray(offset, offset + FRAME))
      fed += FRAME
      while (!vad.isEmpty()) {
        const segment = vad.front(false)
        const samples = segment.samples
        const t1 = fed / SAMPLE_RATE
        const t0 = Math.max(0, t1 - samples.length / SAMPLE_RATE)
        out.push({ samples, t0, t1 })
        vad.pop()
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
      fed += FRAME
    }
    vad.flush()
    const out = []
    while (!vad.isEmpty()) {
      const segment = vad.front(false)
      const t1 = fed / SAMPLE_RATE
      const t0 = Math.max(0, t1 - segment.samples.length / SAMPLE_RATE)
      out.push({ samples: segment.samples, t0, t1 })
      vad.pop()
    }
    return out
  }

  return { feed, flush, get seconds() { return fed / SAMPLE_RATE } }
}

export { SAMPLE_RATE, sherpa }
