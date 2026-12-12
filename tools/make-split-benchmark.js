/**
 * Build a judging sheet for "does this caption hold two speakers?" from any meeting.
 *
 * Picks the captions long enough to have swallowed a turn change, cuts each one
 * out with some padding either side so a change near the edge is still audible,
 * and writes a markdown sheet to fill in by ear plus a machine-readable list of
 * the candidates.
 *
 * `offset` compensates recordings made before the timeline fix, whose stored
 * t0/t1 sit about 0.45-0.55 s late; run tools/probe-offset-fine.js to measure it.
 * Recordings made after the fix need 0.
 *
 * Usage: node tools/make-split-benchmark.js <meeting-dir> <out-dir> [minSeconds] [pad] [offset]
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { readWavClip } from '../engine/lib/wav.js'

const [, , meetingDir, outDir, minArg = '12', padArg = '2', offsetArg = '0'] = process.argv
if (!meetingDir || !outDir) {
  console.error('usage: make-split-benchmark.js <meeting-dir> <out-dir> [minSeconds] [pad] [offset]')
  process.exit(2)
}
const minSeconds = Number(minArg)
const pad = Number(padArg)
const offset = Number(offsetArg)

const captions = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse)
const picked = captions.filter(caption => caption.t1 - caption.t0 >= minSeconds)
if (picked.length === 0) {
  console.error(`no captions at or above ${minSeconds}s in ${meetingDir}`)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const rows = []
for (const [index, caption] of picked.entries()) {
  const t0 = Math.max(0, caption.t0 - offset)
  const t1 = Math.max(t0 + 0.5, caption.t1 - offset)
  const clip = readWavClip(join(meetingDir, 'audio.wav'), Math.max(0, t0 - pad), t1 + pad)
  const name = `N${String(index + 1).padStart(2, '0')}-${caption.id}.wav`
  writeFileSync(join(outDir, name), clip.buffer)
  rows.push({
    index: index + 1,
    file: name,
    id: caption.id,
    t0: Number(t0.toFixed(2)),
    t1: Number(t1.toFixed(2)),
    seconds: Number((t1 - t0).toFixed(2)),
    text: caption.text,
    lang: caption.lang,
  })
  console.log(`${name}  ${t0.toFixed(2)}-${t1.toFixed(2)}s (${(t1 - t0).toFixed(1)}s)  ${JSON.stringify(caption.text.slice(0, 56))}`)
}

const lines = []
lines.push(`# 换人切分判定表 — ${basename(meetingDir)}`)
lines.push('')
lines.push(`每段音频是该 caption 前后各留 ${pad} 秒。请对每一段回答：`)
lines.push('')
lines.push('- `切`  —— 里面确实有第二个人说话，并尽量给出切点（大概时刻或引一句词即可）')
lines.push('- `不切` —— 只有一个人在说')
lines.push('- `不确定` —— 拿不准，单列出来不算对错')
lines.push('')
lines.push('判定标准是“这段话里是否出现了另一个说话人”，不要求两个人同时说话。')
lines.push('')
lines.push('| # | 文件 | caption | 时长 | 原文 | 判定 |')
lines.push('|---|---|---|---|---|---|')
for (const row of rows) {
  lines.push(`| ${row.index} | ${row.file} | ${row.id} | ${row.seconds}s | ${row.text.replace(/\|/g, '\\|')} | |`)
}
lines.push('')
writeFileSync(join(outDir, 'judging-sheet.md'), lines.join('\n'))

writeFileSync(join(outDir, 'candidates.json'), JSON.stringify({
  meeting: basename(meetingDir),
  minSeconds,
  pad,
  offset,
  generatedAt: new Date().toISOString(),
  captions: rows,
}, null, 2) + '\n')

console.log(`\n${rows.length} clips in ${outDir}`)
console.log('sheet: judging-sheet.md, machine list: candidates.json')
