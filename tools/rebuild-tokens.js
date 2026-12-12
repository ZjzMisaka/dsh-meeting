/**
 * One-off: rebuild a meeting's captions with token times, for a meeting recorded
 * before they were persisted. Writes a sibling directory with transcript.jsonl
 * plus a hard link to audio.wav, so the proposal pass can run on it.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, linkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { createSegmenter, createRecognizer } from '../engine/lib/asr.js'

const [, , meetingDir, outDir, models = 'models'] = process.argv
if (!meetingDir || !outDir) {
  console.error('usage: rebuild-tokens.js <meeting-dir> <out-dir> <models>')
  process.exit(2)
}
const stored = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse)
const { samples } = readWav(join(meetingDir, 'audio.wav'))

const segmenter = createSegmenter({ models })
const recognizer = createRecognizer({ models })
const captions = []
const take = segments => {
  for (const segment of segments) {
    const result = recognizer.transcribe(segment.samples)
    if (!result.text) continue
    const tokens = result.raw?.tokens
    const stamps = result.raw?.timestamps
    if (!Array.isArray(tokens) || !Array.isArray(stamps) || tokens.length !== stamps.length) continue
    if (tokens.join('') !== result.text) continue
    captions.push({
      seq: captions.length + 1,
      id: `s${String(captions.length + 1).padStart(4, '0')}`,
      t0: Number(segment.t0.toFixed(2)),
      t1: Number(segment.t1.toFixed(2)),
      text: result.text,
      lang: result.lang,
      tokens,
      timestamps: stamps.map(value => Number(Number(value).toFixed(3))),
    })
  }
}
for (let at = 0; at < samples.length; at += 16000) {
  take(segmenter.feed(samples.subarray(at, Math.min(samples.length, at + 16000))))
}
take(segmenter.flush())

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c)).join('\n') + '\n')
const target = join(outDir, 'audio.wav')
if (!existsSync(target)) {
  try { linkSync(join(meetingDir, 'audio.wav'), target) } catch { /* different volume: copy instead */ }
  if (!existsSync(target)) {
    const { copyFileSync } = await import('node:fs')
    copyFileSync(join(meetingDir, 'audio.wav'), target)
  }
}
console.log(`${outDir}: ${captions.length} captions (stored ${stored.length}), all with token times`)
let same = 0
for (let i = 0; i < Math.min(captions.length, stored.length); i++) if (captions[i].text === stored[i].text) same += 1
console.log(`text identical to the stored transcript for ${same}/${Math.min(captions.length, stored.length)} captions by index`)
