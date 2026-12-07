/** Verify that numClusters forces the cluster count. */
import { join } from 'node:path'
import { createDiarizer } from '../engine/lib/diarize.js'
import { readWav } from '../engine/lib/wav.js'

const dir = 'F:/_programming/deepseek/dsh-meeting/meetings/20261207-085835'
const models = 'F:/_programming/deepseek/dsh-meeting/models'
const { samples } = readWav(join(dir, 'audio.wav'))
for (const numClusters of [2, 4]) {
  const diarizer = createDiarizer({ models, threshold: 0.5, numClusters })
  const turns = diarizer.process(samples)
  const speakers = new Set(turns.map((turn) => turn.speaker))
  console.log(`numClusters ${numClusters}: ${turns.length} turns, ${speakers.size} clusters`)
}
