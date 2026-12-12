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
  console.error('usage: make-split-benchmark.js <meeting-dir> <out-dir> [minSeconds | strata] [pad] [offset]')
  console.error('  strata example: 1-3:4,3-6:4,6-9:3,9-12:3  — n samples per duration band')
  process.exit(2)
}
const strata = minArg.includes(':')
  ? minArg.split(',').map(spec => {
    const [range, count] = spec.split(':')
    const [lo, hi] = range.split('-').map(Number)
    return { lo, hi, count: Number(count) }
  })
  : null
const minSeconds = strata ? 0 : Number(minArg)
const pad = Number(padArg)
const offset = Number(offsetArg)

const captions = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse)

/** Evenly spaced picks inside a band, so one meeting is sampled, not one stretch. */
const pickEvenly = (list, count) => {
  if (list.length <= count) return list
  const out = []
  for (let i = 0; i < count; i++) out.push(list[Math.round((i * (list.length - 1)) / (count - 1))])
  return out
}

let picked
if (strata) {
  const bands = strata.map(band => {
    const list = captions.filter(caption => {
      const seconds = caption.t1 - caption.t0
      return seconds >= band.lo && seconds < band.hi
    })
    return { band, total: list.length, items: pickEvenly(list, band.count) }
  })
  picked = bands.flatMap(entry => entry.items)
  console.log('duration band   available   sampled')
  for (const entry of bands) console.log(`  ${entry.band.lo}-${entry.band.hi}s`.padEnd(16) + `${String(entry.total).padStart(6)}${String(entry.items.length).padStart(10)}`)
  console.log('')
} else {
  picked = captions.filter(caption => caption.t1 - caption.t0 >= minSeconds)
}
if (picked.length === 0) {
  console.error(`nothing selected from ${meetingDir}`)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const bandOf = seconds => {
  if (!strata) return null
  const band = strata.find(entry => seconds >= entry.lo && seconds < entry.hi)
  return band ? `${band.lo}-${band.hi}s` : null
}

const rows = []
for (const [index, caption] of picked.entries()) {
  const t0 = Math.max(0, caption.t0 - offset)
  const t1 = Math.max(t0 + 0.5, caption.t1 - offset)
  const clip = readWavClip(join(meetingDir, 'audio.wav'), Math.max(0, t0 - pad), t1 + pad)
  const name = `N${String(index + 1).padStart(2, '0')}-${caption.id}.wav`
  writeFileSync(join(outDir, name), clip.buffer)
  const seconds = t1 - t0
  rows.push({
    index: index + 1,
    file: name,
    id: caption.id,
    t0: Number(t0.toFixed(2)),
    t1: Number(t1.toFixed(2)),
    seconds: Number(seconds.toFixed(2)),
    band: bandOf(seconds),
    text: caption.text,
    lang: caption.lang,
  })
  console.log(`${name}  ${t0.toFixed(2)}-${t1.toFixed(2)}s (${seconds.toFixed(1)}s)  ${JSON.stringify(caption.text.slice(0, 56))}`)
}

const lines = []
lines.push(`# 换人切分判定表 — ${basename(meetingDir)}`)
lines.push('')
if (strata) {
  lines.push('这一段是按 **caption 时长分层随机取样** 的，不是挑出来的可疑样本。每个时长档取几条，')
  lines.push('用来回答“混人是否只发生在长句里”。请不要跳过看起来短得不可能混人的那些。')
  lines.push('')
}
if (pad === 0) {
  lines.push('每段音频就是该 caption 本身的完整时间区间，**两端没有留白**。')
  lines.push('所以：听到换人 = 这条 caption 内部确实混了两个人；听不到 = 没有。不存在“换人在边缘”的歧义。')
} else {
  lines.push(`每段音频是该 caption 前后各留 ${pad} 秒。注意两端的留白里可能包含相邻 caption 的话，`
    + '若换人只发生在留白里，请判为「不切」并在判定栏注明「边界」。')
}
lines.push('')
lines.push('- `切`  —— 里面确实有第二个人说话，并尽量给出切点（大概时刻或引一句词即可）')
lines.push('- `不切` —— 只有一个人在说')
lines.push('- `不确定` —— 拿不准，单列出来不算对错')
lines.push('')
lines.push('判定标准是“这段话里是否出现了另一个说话人”，不要求两个人同时说话。')
lines.push('')
lines.push('| # | 文件 | caption | 时长 | 档位 | 原文 | 判定 |')
lines.push('|---|---|---|---|---|---|---|')
for (const row of rows) {
  lines.push(`| ${row.index} | ${row.file} | ${row.id} | ${row.seconds}s | ${row.band ?? '-'} | ${row.text.replace(/\|/g, '\\|')} | |`)
}
lines.push('')
writeFileSync(join(outDir, 'judging-sheet.md'), lines.join('\n'))

writeFileSync(join(outDir, 'candidates.json'), JSON.stringify({
  meeting: basename(meetingDir),
  minSeconds,
  strata: strata ?? null,
  sampling: strata ? 'stratified random by caption duration, evenly spaced picks' : 'every caption at or above minSeconds',
  pad,
  offset,
  generatedAt: new Date().toISOString(),
  captions: rows,
}, null, 2) + '\n')

console.log(`\n${rows.length} clips in ${outDir}`)
console.log('sheet: judging-sheet.md, machine list: candidates.json')
