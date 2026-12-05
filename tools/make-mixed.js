/** Build a mixed-language test recording: ja, zh, ja, zh with 0.6 s gaps. */
import { readWav, WavWriter } from '../engine/lib/wav.js'

const [, , out, ...inputs] = process.argv
const parts = inputs.map(path => readWav(path).samples)
const gap = new Float32Array(Math.round(0.6 * 16000))
const total = parts.reduce((sum, part) => sum + part.length, 0) + gap.length * parts.length
const mixed = new Float32Array(total)
let cursor = 0
for (const part of parts) {
  mixed.set(part, cursor)
  cursor += part.length
  mixed.set(gap, cursor)
  cursor += gap.length
}
const writer = new WavWriter(out)
writer.write(mixed)
writer.close()
console.log(`wrote ${out} ${(total / 16000).toFixed(1)}s from ${inputs.length} files`)
