/** Rehearse language-pinned refinement on a recorded meeting. */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { transcribeByLanguage } from '../engine/lib/whisper-refine.js'

const [, , dir, models] = process.argv
if (!dir || !models) {
  console.error('usage: node test-refine.js <meeting-dir> <models-dir>')
  process.exit(2)
}
const { samples } = readWav(join(dir, 'audio.wav'))
const captions = readFileSync(join(dir, 'transcript.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line))
console.log(`captions=${captions.length} audio=${(samples.length / 16000).toFixed(1)}s`)
console.log(
  'languages:',
  JSON.stringify(
    captions.reduce((acc, caption) => {
      acc[caption.lang] = (acc[caption.lang] ?? 0) + 1
      return acc
    }, {}),
  ),
)

const started = Date.now()
const segments = await transcribeByLanguage({ models, samples, captions, dir, threads: 14 })
console.log(`\nwhisper segments=${segments.length} in ${((Date.now() - started) / 1000).toFixed(1)}s\n`)
for (const segment of segments) {
  console.log(`[${segment.lang}] ${segment.t0.toFixed(1)}-${segment.t1.toFixed(1)}  ${segment.text}`)
}
console.log(
  '\nleftover temp files:',
  readdirSync(dir).filter(name => name.startsWith('whisper-')),
)
