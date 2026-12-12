/** Offline check: feed a WAV through the same VAD + SenseVoice path as the live engine. */
import { readWav } from './lib/wav.js'
import { createSegmenter, createRecognizer } from './lib/asr.js'

const [, , wavPath, models, language = 'auto'] = process.argv
if (!wavPath || !models) {
  console.error('usage: node test-wav.js <wav> <models-dir> [language]')
  process.exit(2)
}
const { samples, sampleRate } = readWav(wavPath)
if (sampleRate !== 16000) throw new Error(`expected 16 kHz wav, got ${sampleRate}`)

const segmenter = createSegmenter({ models })
const recognizer = createRecognizer({ models, language })
const started = performance.now()
const captions = []

const chunk = 1600 // 100 ms
for (let i = 0; i < samples.length; i += chunk) {
  for (const segment of segmenter.feed(samples.subarray(i, i + chunk))) emit(segment)
}
for (const segment of segmenter.flush()) emit(segment)

function emit(segment) {
  const t = performance.now()
  const result = recognizer.transcribe(segment.samples, language)
  captions.push({ t0: segment.t0, t1: segment.t1, ...result })
  console.log(`[${fmt(segment.t0)} - ${fmt(segment.t1)}] (${Math.round(performance.now() - t)}ms) ${result.text}`)
}

function fmt(s) {
  const m = Math.floor(s / 60),
    sec = (s % 60).toFixed(1)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(4, '0')}`
}
console.log(
  `\n${captions.length} segments, ${(samples.length / 16000).toFixed(1)}s audio, ${((performance.now() - started) / 1000).toFixed(1)}s wall`,
)
console.log('RTF', ((performance.now() - started) / 1000 / (samples.length / 16000)).toFixed(3))
