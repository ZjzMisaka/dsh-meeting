/** How many clusters does this audio produce at different thresholds? */
import { join } from 'node:path'
import { createDiarizer } from '../engine/lib/diarize.js'
import { readWav } from '../engine/lib/wav.js'

const dir = process.argv[2]
const models = 'F:/_programming/deepseek/dsh-meeting/models'
const { samples } = readWav(join(dir, 'audio.wav'))
console.log('seconds', (samples.length / 16000).toFixed(0))
for (const threshold of [0.6, 0.7, 0.8]) {
  const diarizer = createDiarizer({ models, threshold })
  const turns = diarizer.process(samples)
  const speakers = new Set(turns.map((turn) => turn.speaker))
  console.log(`threshold ${threshold}: ${turns.length} turns, ${speakers.size} clusters`)
}
