/**
 * Timeline correctness for the VAD segmenter — model-free, meeting-free.
 *
 * The segmenter reports t0/t1 for audio it just saw. The only honest test is
 * that the reported window actually contains the audio it reports:
 *
 *     audio[round(t0 * 16000) + i] === segment.samples[i]   for every i
 *
 * If the encoder stamps a segment with the wrong position, this fails exactly
 * where the timeline drifted, with no reference transcript, no ASR model and no
 * particular recording involved. Also checks that segments are ordered,
 * non-overlapping, and that t1 - t0 equals the segment length.
 *
 * Usage: node tools/test-timeline.js [wav] [models] [chunkSizes]
 *   chunkSizes is a comma-separated list, fed in rotation, so the internal
 *   frame carry is exercised with sizes that do not divide the 512-sample frame.
 */
import { readWav } from '../engine/lib/wav.js'
import { createSegmenter, SAMPLE_RATE } from '../engine/lib/asr.js'

const [, , wavArg = 'samples/test-two-speakers.wav', models = 'models', chunksArg = '777,3200,16000,201'] = process.argv
const { samples } = readWav(wavArg)
const chunkSizes = chunksArg
  .split(',')
  .map(Number)
  .filter(n => Number.isFinite(n) && n > 0)
console.log(`${wavArg}: ${(samples.length / SAMPLE_RATE).toFixed(2)}s @ ${SAMPLE_RATE} Hz`)
console.log(`feeding in rotating chunk sizes: ${chunkSizes.join(', ')}`)

const segmenter = createSegmenter({ models })
const segments = []
let cursor = 0
let turn = 0
while (cursor < samples.length) {
  const size = chunkSizes[turn++ % chunkSizes.length]
  const end = Math.min(samples.length, cursor + size)
  for (const segment of segmenter.feed(samples.subarray(cursor, end))) segments.push(segment)
  cursor = end
}
for (const segment of segmenter.flush()) segments.push(segment)
console.log(`emitted ${segments.length} segments\n`)

let failures = 0
let checked = 0
let previousT1 = -1
for (const [index, segment] of segments.entries()) {
  const expected = Math.round(segment.t0 * SAMPLE_RATE)
  const lengthError = Math.round((segment.t1 - segment.t0) * SAMPLE_RATE) - segment.samples.length
  let sampleMismatch = -1
  for (let i = 0; i < segment.samples.length; i++) {
    const at = expected + i
    if (at < 0 || at >= samples.length || samples[at] !== segment.samples[i]) {
      sampleMismatch = i
      break
    }
  }
  const ordered = segment.t0 >= previousT1 - 1e-6
  previousT1 = segment.t1
  checked++
  const ok = sampleMismatch < 0 && lengthError === 0 && ordered
  if (!ok) {
    failures++
    const at = sampleMismatch >= 0 ? expected + sampleMismatch : null
    console.log(`FAIL #${index + 1} t0=${segment.t0.toFixed(3)} len=${segment.samples.length}`)
    if (sampleMismatch >= 0) {
      console.log(`  first sample mismatch at segment offset ${sampleMismatch} (audio sample ${at})`)
      console.log(
        `  reported window starts at ${segment.t0.toFixed(3)}s, actual audio at ${(at / SAMPLE_RATE).toFixed(3)}s`,
      )
    }
    if (lengthError !== 0) console.log(`  t1-t0 is ${lengthError} samples off from the segment length`)
    if (!ordered) console.log(`  out of order: t0 ${segment.t0.toFixed(3)} < previous t1 ${previousT1.toFixed(3)}`)
  }
}

console.log(`\n${checked - failures}/${checked} segments aligned`)
if (failures === 0) {
  console.log('PASS: every reported window contains exactly the audio it reported')
  process.exit(0)
}
console.log(`FAIL: ${failures} segment(s) reported a window that does not contain their audio`)
process.exit(1)
