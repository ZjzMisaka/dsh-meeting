/**
 * Cut a few captions out of a meeting as standalone WAVs, so they can be judged
 * by ear without any UI.
 *
 * Usage: node tools/export-caption-clips.js <meeting-dir> <out-dir> <pad> <id...>
 * The stored times of a recording made before the timeline fix sit ~0.5 s late;
 * pass the pad that makes the clip comfortable rather than compensating by hand.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readWavClip } from '../engine/lib/wav.js'
import { meetingAudioFile } from '../engine/meeting-files.js'

const [, , meetingDir, outDir, padArg = '2', ...ids] = process.argv
if (!meetingDir || !outDir || ids.length === 0) {
  console.error('usage: export-caption-clips.js <meeting-dir> <out-dir> <pad> <id...>')
  process.exit(2)
}
const pad = Number(padArg)
const captions = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map(JSON.parse)
const byId = new Map(captions.map(caption => [caption.id, caption]))
mkdirSync(outDir, { recursive: true })

for (const [index, id] of ids.entries()) {
  const caption = byId.get(id)
  if (!caption) {
    console.error(`no caption ${id}`)
    continue
  }
  const start = Math.max(0, caption.t0 - pad)
  const end = caption.t1 + pad
  // A tracked caption is cut from its own source; legacy captions use audio.wav.
  const audioFile = meetingAudioFile(meetingDir, caption.source ?? null)
  if (!audioFile) {
    console.error(`no recording for caption ${id} (${caption.source ?? 'legacy'})`)
    continue
  }
  const clip = readWavClip(audioFile, start, end)
  const name = `L${index + 1}-${id}.wav`
  const path = join(outDir, name)
  writeFileSync(path, clip.buffer)
  console.log(
    `${name}  ${start.toFixed(2)}-${end.toFixed(2)}s (${clip.seconds.toFixed(1)}s)  ${JSON.stringify(caption.text.slice(0, 60))}`,
  )
}
