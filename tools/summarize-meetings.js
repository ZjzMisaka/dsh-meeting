/**
 * Inventory every meeting in the store.
 *
 * Reports what each recording is (length, captions, language, level), how its
 * captions are shaped (the long ones are where a turn change can hide), and
 * whether the derived artefacts exist. Cheap: reads headers, not audio, except
 * for a sampled RMS.
 *
 * Usage: node tools/summarize-meetings.js [meetings-root]
 */
import { readdirSync, existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2] ?? 'meetings'
const dirs = readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort()

const rows = []
for (const name of dirs) {
  const dir = join(root, name)
  const transcript = join(dir, 'transcript.jsonl')
  let captions = []
  if (existsSync(transcript)) {
    captions = readFileSync(transcript, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => { try { return JSON.parse(line) } catch { return null } })
      .filter(Boolean)
  }
  const wav = join(dir, 'audio.wav')
  let seconds = 0
  let rms = null
  if (existsSync(wav)) {
    const size = statSync(wav).size
    seconds = Math.max(0, (size - 44) / 32000)
    // Sample several seconds across the file and take the median: a single spot
    // can land in silence and make a normal recording look dead quiet.
    const fd = openSync(wav, 'r')
    try {
      const readings = []
      for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const at = Math.floor(((size - 44) * fraction) / 2) * 2 + 44
        const buffer = Buffer.alloc(32000)
        const read = readSync(fd, buffer, 0, 32000, at)
        let sum = 0
        const frames = Math.floor(read / 2)
        for (let i = 0; i < frames; i++) {
          const value = buffer.readInt16LE(i * 2) / 32768
          sum += value * value
        }
        if (frames > 0) readings.push(Math.sqrt(sum / frames))
      }
      readings.sort((a, b) => a - b)
      if (readings.length) rms = readings[Math.floor(readings.length / 2)]
    } finally { closeSync(fd) }
  }

  const durations = captions.map(caption => Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))).sort((a, b) => a - b)
  const pick = p => durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * p))] : 0
  const langs = {}
  for (const caption of captions) langs[caption.lang ?? '?'] = (langs[caption.lang ?? '?'] ?? 0) + 1

  let speakers = null
  const speakersPath = join(dir, 'speakers.json')
  if (existsSync(speakersPath)) {
    try {
      const report = JSON.parse(readFileSync(speakersPath, 'utf8'))
      speakers = { count: report.count ?? report.quality?.speakers ?? 0, silhouette: report.quality?.silhouette ?? null, uncertain: report.quality?.uncertain ?? null }
    } catch { speakers = { count: 0, silhouette: null, uncertain: null } }
  }

  rows.push({
    name,
    seconds,
    captions: captions.length,
    p50: pick(0.5),
    p90: pick(0.9),
    max: durations.length ? durations[durations.length - 1] : 0,
    long: durations.filter(value => value >= 12).length,
    langs,
    rms,
    speakers,
    minutes: existsSync(join(dir, 'minutes.md')),
    translations: existsSync(join(dir, 'translations.json')),
  })
}

const fmt = value => Number(value).toFixed(2)
const totalSeconds = rows.reduce((sum, row) => sum + row.seconds, 0)
const totalCaptions = rows.reduce((sum, row) => sum + row.captions, 0)
const totalLong = rows.reduce((sum, row) => sum + row.long, 0)

console.log(`meetings ${rows.length}  ·  audio ${(totalSeconds / 3600).toFixed(2)} h  ·  captions ${totalCaptions}  ·  captions >= 12 s ${totalLong}\n`)
console.log('meeting              audio   caps  p50   p90   max   >=12s  langs        rms    speakers')
for (const row of rows) {
  const langText = Object.entries(row.langs).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${k}:${v}`).join(' ')
  const speakerText = row.speakers ? `${row.speakers.count} (sil ${row.speakers.silhouette ?? '?'}${row.speakers.uncertain != null ? `, unc ${row.speakers.uncertain}` : ''})` : '-'
  console.log(`${row.name.padEnd(18)} ${String(Math.round(row.seconds)).padStart(5)}s ${String(row.captions).padStart(5)}  ${fmt(row.p50).padStart(4)}  ${fmt(row.p90).padStart(4)}  ${fmt(row.max).padStart(5)}  ${String(row.long).padStart(5)}  ${langText.padEnd(12)} ${row.rms == null ? '  -  ' : fmt(row.rms)}  ${speakerText}`)
}

const withCaptions = rows.filter(row => row.captions > 0)
const silent = rows.filter(row => row.captions === 0)
const short = rows.filter(row => row.seconds < 30)
console.log(`\nempty meetings (no captions): ${silent.length}${silent.length ? ' — ' + silent.map(row => row.name).join(', ') : ''}`)
console.log(`very short recordings (<30 s): ${short.length}`)
console.log(`meetings with speaker results: ${rows.filter(row => row.speakers).length}/${rows.length}`)
if (withCaptions.length) {
  const avg = withCaptions.reduce((sum, row) => sum + row.captions, 0) / withCaptions.length
  console.log(`captions per meeting (non-empty): ${avg.toFixed(1)}`)
  const longShare = totalLong / Math.max(1, totalCaptions)
  console.log(`share of captions at or above 12 s: ${(longShare * 100).toFixed(1)}%`)
}
