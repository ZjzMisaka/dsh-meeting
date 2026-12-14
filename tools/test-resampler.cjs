/**
 * Browser-free check for the band-limited resampler in client.js.
 *
 * The block between its `── resampler ──` markers is evaluated exactly as it ships,
 * then fed tones at the rates an audio graph actually reports (48 kHz, 44.1 kHz).
 * What it asserts is what the old nearest-neighbour decimation could not do: keep a
 * passband tone at its amplitude while rejecting everything above the 8 kHz Nyquist
 * that would otherwise fold back into the speech band.
 *
 *   node tools/test-resampler.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const match = source.match(/\/\/ ── resampler ──[^\n]*\n([\s\S]*?)\/\/ ── \/resampler ──/)
if (!match) throw new Error('resampler block not found in client.js')
const dsp = new Function(`${match[1]}\nreturn { createResampler, RESAMPLE_TAPS }`)()

/**
 * Run `seconds` of one tone (or a DC level when `tone` is 0) through a fresh
 * resampler, in blocks of `block` samples.
 *
 * @returns {Float32Array}
 */
function run({ rate, tone, seconds, block, amplitude = 0.5 }) {
  const resampler = dsp.createResampler(rate)
  const total = Math.round(rate * seconds)
  const out = []
  for (let at = 0; at < total; at += block) {
    const size = Math.min(block, total - at)
    const chunk = new Float32Array(size)
    for (let i = 0; i < size; i++)
      chunk[i] = tone === 0 ? amplitude : amplitude * Math.sin((2 * Math.PI * tone * (at + i)) / rate)
    for (const value of resampler.push(chunk)) out.push(value)
  }
  return Float32Array.from(out)
}

/** Amplitude of a sine from its RMS over a whole number of cycles. */
function amplitudeOf(values, start, count, rate, tone) {
  const cycles = Math.max(1, Math.round((count * tone) / rate))
  const length = Math.round((cycles * rate) / tone)
  let sum = 0
  for (let i = 0; i < length; i++) sum += values[start + i] * values[start + i]
  return Math.sqrt(sum / length) * Math.SQRT2
}

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok })
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}  ${detail}`)
}

// 1. 48 kHz: a 1 kHz tone keeps its amplitude, and the length matches the ratio
//    minus the half-kernel of lookahead the first output needs.
const tone48 = run({ rate: 48000, tone: 1000, seconds: 2, block: 480 })
const expected48 = Math.floor((48000 * 2 - 1 - dsp.RESAMPLE_TAPS / 2) / 3) + 1
check('48k length', Math.abs(tone48.length - expected48) <= 1, `${tone48.length} samples, want ${expected48}`)
const pass48 = amplitudeOf(tone48, 2000, 20000, 16000, 1000)
check('48k passband', Math.abs(pass48 - 0.5) < 0.005, `amplitude ${pass48.toFixed(4)}, want 0.5`)

// 2. 48 kHz: 9 kHz is above the output Nyquist and must not fold into 7 kHz.
const alias48 = run({ rate: 48000, tone: 9000, seconds: 2, block: 480 })
const aliasLevel48 = amplitudeOf(alias48, 2000, 20000, 16000, 7000)
check('48k alias rejection', aliasLevel48 < 0.0158, `amplitude ${aliasLevel48.toFixed(5)}, want below 0.0158 (-30 dB)`)

// 3. 44.1 kHz, the other rate Windows mixes at: same passband, same rejection.
const tone44 = run({ rate: 44100, tone: 1000, seconds: 2, block: 441 })
const pass44 = amplitudeOf(tone44, 2000, 20000, 16000, 1000)
check('44.1k passband', Math.abs(pass44 - 0.5) < 0.005, `amplitude ${pass44.toFixed(4)}, want 0.5`)
const alias44 = run({ rate: 44100, tone: 10000, seconds: 2, block: 441 })
const aliasLevel44 = amplitudeOf(alias44, 2000, 20000, 16000, 6000)
check(
  '44.1k alias rejection',
  aliasLevel44 < 0.0158,
  `amplitude ${aliasLevel44.toFixed(5)}, want below 0.0158 (-30 dB)`,
)

// 4. DC passes at unity, which is what the per-phase normalisation is for.
const dc = run({ rate: 48000, tone: 0, seconds: 1, block: 480, amplitude: 0.25 })
const dcLevel = dc[dc.length - 1]
check('48k DC gain', Math.abs(dcLevel - 0.25) < 0.001, `${dcLevel.toFixed(5)}, want 0.25`)

// 5. Block size must not change the result: the graph hands over 128 samples, the
//    postMessage path hands over whatever the worklet produced.
const odd = run({ rate: 48000, tone: 1000, seconds: 0.5, block: 37 })
const even = run({ rate: 48000, tone: 1000, seconds: 0.5, block: 480 })
let drift = 0
for (let i = 0; i < Math.min(odd.length, even.length); i++) drift = Math.max(drift, Math.abs(odd[i] - even[i]))
check(
  'block size independence',
  Math.abs(odd.length - even.length) <= 1 && drift < 1e-5,
  `${odd.length} vs ${even.length} samples, max difference ${drift.toExponential(1)}`,
)

// 6. Nothing may be NaN: a single one would poison the WAV and the VAD.
const finite = [...tone48, ...alias44].every(Number.isFinite)
check('finite output', finite, `${tone48.length + alias44.length} samples`)

// 7. The remote sidecar always emits 16 kHz. When the browser graph ignores the
//    16 kHz request, the same filter must expand that stream before the worklet
//    consumes one sample per graph frame.
{
  const up = dsp.createResampler(16000, 48000)
  const out = []
  for (let at = 0; at < 16000; at += 160) {
    const block = new Float32Array(160)
    for (let i = 0; i < 160; i++) block[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * (at + i)) / 16000)
    for (const value of up.push(block)) out.push(value)
  }
  let error = 0
  for (let i = 10000; i < 20000; i++) {
    const expected = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000)
    error = Math.max(error, Math.abs(out[i] - expected))
  }
  check(
    '16k→48k remote upsample',
    out.length > 47000 && error < 0.005,
    `${out.length} samples, max error ${error.toFixed(5)}`,
  )
}

if (checks.some(item => !item.ok)) process.exit(1)
console.log(`resampler: all ${checks.length} checks passed (${dsp.RESAMPLE_TAPS} taps)`)
