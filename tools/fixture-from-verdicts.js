/**
 * Turn a filled-in judging sheet's candidates back into a benchmark fixture.
 *
 * Usage: node tools/fixture-from-verdicts.js <candidates.json> <out.json> <verdicts>
 * where verdicts is like "1:1,2:0,3:0" — index:mixed, 1 for mixed, 0 for single.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const [, , candidatesPath, outPath, verdictsArg] = process.argv
if (!candidatesPath || !outPath || !verdictsArg) {
  console.error('usage: fixture-from-verdicts.js <candidates.json> <out.json> <verdicts>')
  process.exit(2)
}
const source = JSON.parse(readFileSync(candidatesPath, 'utf8'))
const verdicts = new Map(verdictsArg.split(',').map(item => {
  const [index, mixed] = item.split(':')
  return [Number(index), mixed === '1']
}))

const captions = source.captions.map(row => ({
  id: row.id,
  t0: row.t0,
  t1: row.t1,
  seconds: row.seconds,
  text: row.text,
  mixed: verdicts.get(row.index) ?? null,
  note: '',
}))

const unknown = captions.filter(caption => caption.mixed === null)
if (unknown.length) {
  console.error(`${unknown.length} captions have no verdict: ${unknown.map(c => c.id).join(', ')}`)
  process.exit(1)
}

const fixture = {
  meeting: source.meeting,
  offset: source.offset ?? 0,
  sampling: source.sampling ?? 'all captions at or above a minimum duration',
  strata: source.strata ?? null,
  judgedBy: 'human, listening to exported clips',
  caveat: (source.offset ?? 0) > 0
    ? 'Recorded before the timeline fix: stored t0/t1 sit late relative to audio.wav.'
    : 'Recorded after the timeline fix: stored t0/t1 align with audio.wav.',
  scope: source.strata
    ? 'Stratified sample across caption durations.'
    : `Every caption at or above ${source.minSeconds} s.`,
  counts: { judged: captions.length, mixed: captions.filter(c => c.mixed).length },
  captions,
}
writeFileSync(outPath, JSON.stringify(fixture, null, 2) + '\n')
console.log(`${outPath}: ${fixture.counts.judged} captions, ${fixture.counts.mixed} mixed`)
for (const caption of captions) if (caption.mixed) console.log(`  positive ${caption.id} ${caption.seconds}s`)
