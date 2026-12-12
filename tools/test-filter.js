/** Unit cases for the caption noise filter. */
import { isMeaningfulText, segmentRms } from '../engine/lib/text-filter.js'

const cases = [
  ['.', false],
  ['。', false],
  ['I.', false],
  ['a', false],
  ['', false],
  ['<|Laughter|>', false],
  ['<|Speech|>.', false],
  ['OK.', true],
  ['好。', true],
  ['好的，我们开始。', true],
  ['はい。', true],
  ['Let us start.', true],
  ['3 个问题', true],
]

let failed = 0
for (const [text, expected] of cases) {
  const actual = isMeaningfulText(text)
  if (actual !== expected) {
    failed++
    console.log(`FAIL ${JSON.stringify(text)} expected ${expected} got ${actual}`)
  }
}

const silent = new Float32Array(16000)
const quiet = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 8) * 0.0005)
const speech = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 8) * 0.1)
console.log(
  'rms silence',
  segmentRms(silent).toFixed(6),
  'quiet',
  segmentRms(quiet).toFixed(6),
  'speech',
  segmentRms(speech).toFixed(6),
)
if (segmentRms(silent) !== 0 || segmentRms(quiet) >= 0.002 || segmentRms(speech) <= 0.002) {
  failed++
  console.log('FAIL rms thresholds')
}

console.log(failed === 0 ? 'text filter ok' : `${failed} failures`)
process.exit(failed === 0 ? 0 : 1)
