/**
 * Score the proposal pass against a human-labelled fixture.
 *
 * The fixture's ids refer to the stored transcript, which may predate token
 * persistence; the proposals run on a rebuilt transcript instead. The two are
 * matched by time overlap, so the comparison is about audio, not ids.
 *
 * Usage: node tools/eval-split-proposals.js <fixture.json> <rebuilt-meeting-dir> <models> <offset>
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { proposeSplits, segmentationAvailable } from '../engine/lib/split-proposal.js'

const [, , fixturePath, meetingDir, models = 'models', offsetArg = '0'] = process.argv
if (!fixturePath || !meetingDir) {
  console.error('usage: eval-split-proposals.js <fixture.json> <rebuilt-meeting-dir> <models> <offset>')
  process.exit(2)
}
if (!segmentationAvailable(models)) {
  console.error(`segmentation model missing under ${models}/segmentation`)
  process.exit(2)
}
const offset = Number(offsetArg)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
const captions = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse)

const proposals = await proposeSplits({
  models,
  wavPath: join(meetingDir, 'audio.wav'),
  captions,
  offset: 0,
})
const proposalIds = new Set(proposals.map(item => item.id))

/** Rebuilt captions whose span overlaps a fixture caption the most. */
const overlapShare = (a0, a1, b0, b1) => {
  const overlap = Math.min(a1, b1) - Math.max(a0, b0)
  return overlap <= 0 ? 0 : overlap / Math.max(0.001, Math.min(a1 - a0, b1 - b0))
}

let tp = 0
let fp = 0
let fn = 0
let tn = 0
const rows = []
for (const caption of fixture.captions) {
  const t0 = Math.max(0, caption.t0 - offset)
  const t1 = Math.max(t0 + 0.5, caption.t1 - offset)
  const hit = captions
    .map(candidate => ({ candidate, share: overlapShare(t0, t1, candidate.t0, candidate.t1) }))
    .sort((a, b) => b.share - a.share)[0]
  const fired = hit && hit.share > 0.5 && proposalIds.has(hit.candidate.id)
  if (caption.mixed && fired) tp += 1
  else if (caption.mixed) fn += 1
  else if (fired) fp += 1
  else tn += 1
  rows.push({ id: caption.id, truth: caption.mixed, fired: Boolean(fired), share: hit ? hit.share : 0 })
}

console.log(`${fixture.meeting}: ${fixture.captions.length} labelled, ${fixture.counts.mixed} mixed`)
for (const row of rows) {
  const mark = row.truth === row.fired ? '  ' : 'X '
  console.log(`${mark}${row.id}  truth=${row.truth ? 'mixed ' : 'single'}  proposed=${row.fired ? 'yes' : 'no '}  overlap ${(row.share * 100).toFixed(0)}%`)
}
const precision = tp / Math.max(1, tp + fp)
const recall = tp / Math.max(1, tp + fn)
console.log(`\nTP ${tp}  FP ${fp}  FN ${fn}  TN ${tn}   precision ${(precision * 100).toFixed(0)}%  recall ${(recall * 100).toFixed(0)}%`)
console.log(`${proposals.length} proposal(s) in total, ${proposals.filter(p => p.clean).length} of them clean`)
