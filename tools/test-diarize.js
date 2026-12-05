/** Offline check: diarize a WAV and print speaker turns. */
import { readWav } from '../engine/lib/wav.js'
import { createDiarizer, diarizationAvailable, speakerAt } from '../engine/lib/diarize.js'

const [, , wavPath, models] = process.argv
if (!wavPath || !models) {
  console.error('usage: node test-diarize.js <wav> <models-dir>')
  process.exit(2)
}
if (!diarizationAvailable(models)) {
  console.error('diarization models missing under', models)
  process.exit(2)
}
const { samples } = readWav(wavPath)
console.log(`audio ${(samples.length / 16000).toFixed(1)}s`)
const started = performance.now()
const diarizer = createDiarizer({ models })
const turns = diarizer.process(samples)
const elapsed = (performance.now() - started) / 1000
const speakers = [...new Set(turns.map(t => t.speaker))].sort((a, b) => a - b)
console.log(`${turns.length} turns, speakers=${JSON.stringify(speakers)}, ${elapsed.toFixed(1)}s (${(elapsed / (samples.length / 16000)).toFixed(2)}x realtime)`)
for (const turn of turns.slice(0, 40)) {
  console.log(`  ${turn.start.toFixed(2)} → ${turn.end.toFixed(2)}  spk${turn.speaker}`)
}
console.log('speakerAt(1.0, 3.0) =', speakerAt(turns, 1, 3))
