/**
 * Real-model voiceprint flow: enroll two voices from one recording, swap the
 * meeting's numeric ids, rematch to the right names, then match one live clip.
 */
import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createVoiceprints } from '../engine/voiceprints.js'
import { ortInstalled } from '../engine/lib/ort-runtime.js'
import { normalizeSource, speakerKey } from '../engine/lib/tracks.js'
import { readWav } from '../engine/lib/wav.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const models = resolve(process.cwd(), process.argv[2] ?? join(ROOT, 'models'))
const cacheRoot = ROOT
if (!ortInstalled(cacheRoot)) {
  console.log('voiceprints model: skipped (no ONNX Runtime in this checkout)')
  process.exit(0)
}
const work = mkdtempSync(join(tmpdir(), 'dsh-voiceprints-model-'))
const dir = join(work, 'meetings', '20261219-051500')
const dataRoot = join(work, 'data')
mkdirSync(dir, { recursive: true })
mkdirSync(dataRoot, { recursive: true })
copyFileSync(join(ROOT, 'samples', 'test-two-speakers.wav'), join(dir, 'mic.wav'))

const caption = (id, speaker, t0, t1) => ({
  id,
  seq: Number(id.slice(1)),
  speaker,
  speakerConfidence: 0.95,
  source: 'mic',
  t0,
  t1,
  text: `caption ${id}`,
  lang: 'en',
})
let captions = [
  caption('s0001', 1, 0, 3.38),
  caption('s0002', 2, 4.19, 4.82),
  caption('s0003', 2, 5.52, 8.52),
  caption('s0004', 1, 9.27, 14.38),
  caption('s0005', 2, 15.18, 18.51),
  caption('s0006', 1, 19.95, 24.23),
  caption('s0007', 2, 25.06, 28.39),
]
const writeCaptions = list => {
  captions = list
  writeFileSync(join(dir, 'transcript.final.jsonl'), list.map(item => JSON.stringify(item)).join('\n') + '\n')
}
writeCaptions(captions)

let names = {}
const broadcasts = []
const state = { status: 'recording', dir, captions: [] }
const runtime = {
  dataRoot,
  models,
  cacheRoot,
  settings: { voiceprintMatching: true },
  state,
  refinement: { isActive: () => false },
  recut: { isActive: () => false },
  meetingWork: { acquire: () => ({}), release: () => {} },
  diarization: {
    isActive: () => false,
    loadNames: () => names,
    saveNames: (_dir, next) => {
      names = next
    },
    applyNames: (_dir, list) => {
      for (const item of list) {
        const key = speakerKey(normalizeSource(item.source), item.speaker)
        if (names[key]) item.speakerName = names[key]
        else delete item.speakerName
      }
    },
  },
  broadcast: message => broadcasts.push(message),
}
const service = createVoiceprints(runtime)
try {
  const alice = await service.learnFromSpeaker({ dir, source: 'mic', speaker: 1, name: 'Alice' })
  const bob = await service.learnFromSpeaker({ dir, source: 'mic', speaker: 2, name: 'Bob' })
  assert.equal(alice.ok, true)
  assert.equal(bob.ok, true)
  assert.equal(service.list().length, 2)
  const aliceAgain = await service.learnFromSpeaker({ dir, source: 'mic', speaker: 1, name: 'Alice' })
  assert.equal(aliceAgain.ok, true)
  assert.equal(aliceAgain.change, 'updated', 'a near-identical enrollment updates the existing template')
  assert.equal(service.list().find(profile => profile.name === 'Alice').templates.length, 1)
  assert.equal(
    service.list().every(profile => profile.templates.every(template => template.hasSample)),
    true,
  )
  assert.equal(readdirSync(join(dataRoot, 'voiceprints-samples')).length, 2, 'only the current audition samples remain')
  const stored = JSON.parse(readFileSync(join(dataRoot, 'voiceprints.json'), 'utf8'))
  assert.equal(
    stored.profiles.every(profile => profile.templates[0].vector.length === 256),
    true,
  )

  // Swap the numeric ids: rematching must follow the voices, not old numbers.
  writeCaptions(captions.map(item => ({ ...item, speaker: item.speaker === 1 ? 2 : 1 })))
  const rematched = await service.matchMeeting({ dir })
  assert.equal(rematched.ok, true)
  assert.equal(rematched.matched, 2, JSON.stringify(rematched))
  assert.equal(names['mic:2'], 'Alice')
  assert.equal(names['mic:1'], 'Bob')

  // A new live caption from the first speaker's turn matches the stored template.
  state.captions = [{ id: 's9999', t0: 9.3, t1: 12.3, text: 'live', lang: 'en', source: 'mic' }]
  const samples = readWav(join(dir, 'mic.wav')).samples.subarray(Math.round(9.3 * 16000), Math.round(12.3 * 16000))
  service.offerLive(state.captions[0], samples)
  for (let i = 0; i < 200 && !state.captions[0].voiceMatch; i++)
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  assert.equal(state.captions[0].voiceMatch?.name, 'Alice')
  assert.ok(state.captions[0].voiceMatch.score > 0.55)
  assert.ok(broadcasts.some(message => message.type === 'voiceprints' && message.kind === 'match'))
  assert.equal(existsSync(join(dataRoot, 'voiceprints.json')), true)
  console.log('voiceprints model: enroll, swapped-id rematch and low-priority live match passed')
} finally {
  service.close()
  rmSync(work, { recursive: true, force: true })
}
