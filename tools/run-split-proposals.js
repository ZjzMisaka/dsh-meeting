/**
 * Run the split proposal pass on one meeting and print what it would propose.
 *
 * Read-only: it never changes the transcript. Use it to check that the cut lands
 * where the text actually changes speaker, and that both halves read cleanly.
 *
 * Usage: node tools/run-split-proposals.js <meeting-dir> <models> [offset] [minSeconds]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { proposeSplits, segmentationAvailable, SPLIT_DEFAULTS } from '../engine/lib/split-proposal.js'
import { cutCaption } from '../engine/lib/resegment.js'

const [, , meetingDir, models = 'models', offsetArg = '0', minArg = String(SPLIT_DEFAULTS.minCaptionSeconds), handoverArg = String(SPLIT_DEFAULTS.minHandoverSeconds)] = process.argv
if (!meetingDir) {
  console.error('usage: run-split-proposals.js <meeting-dir> <models> [offset] [minSeconds] [minHandoverSeconds]')
  process.exit(2)
}
if (!segmentationAvailable(models)) {
  console.error(`segmentation model missing under ${models}/segmentation`)
  process.exit(2)
}

const captions = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse)
const withTokens = captions.filter(caption => caption.tokens && caption.timestamps).length
console.log(`${meetingDir}: ${captions.length} captions, ${withTokens} carry token times`)

const started = Date.now()
const proposals = await proposeSplits({
  models,
  wavPath: join(meetingDir, 'audio.wav'),
  captions,
  offset: Number(offsetArg),
  minCaptionSeconds: Number(minArg),
  minHandoverSeconds: Number(handoverArg),
  onCandidate: ({ id, seconds, found }) => {
    const detail = found
      ? `hop ${found.handoverSeconds.toFixed(2)}s ${found.clean ? 'clean' : 'loose'} cut@${found.cutAt.toFixed(2)} token ${found.tokenIndex}`
      : 'no handover'
    console.log(`  ${id} ${seconds.toFixed(1)}s  ${detail}`)
  },
  onProgress: (done, total) => { if (done % 10 === 0 || done === total) process.stderr.write(`  ${done}/${total}\n`) },
})
const elapsed = ((Date.now() - started) / 1000).toFixed(1)
const clean = proposals.filter(item => item.clean)
const flags = proposals.filter(item => !item.clean)
console.log(`\n${clean.length} clean cut(s) and ${flags.length} flag-only caption(s) in ${elapsed}s\n`)

const byId = new Map(captions.map(caption => [caption.id, caption]))

const describe = item => {
  const caption = byId.get(item.id)
  const duration = (caption.t1 - caption.t0).toFixed(1)
  console.log(`${item.id}  ${duration}s  handover ${item.handoverSeconds.toFixed(1)}s  cut@${item.cutAt.toFixed(2)}s`)
  const pair = cutCaption(caption, item.tokenIndex)
  if (!pair) {
    console.log('  !! the cut does not preserve the text — would be refused')
    return
  }
  console.log(`  before: ${pair[0].text}`)
  console.log(`  after : ${pair[1].text}`)
  console.log(`  text preserved: ${pair[0].text + pair[1].text === caption.text}`)
}

console.log('=== clean cuts: one click would apply these')
for (const item of clean) describe(item)

if (flags.length) {
  console.log('\n=== flag only: a change is likely but no clean boundary was found')
  console.log('    these are told to the user without a proposed position, so a wrong cut cannot be applied')
  for (const item of flags) console.log(`  ${item.id}  handover ${item.handoverSeconds.toFixed(1)}s (loose)`)
}
