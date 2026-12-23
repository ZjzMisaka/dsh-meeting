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
import { PREVIEW_TTL_MS } from '../engine/lib/voiceprints.js'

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

  // A preview exposes every clip that would enter the vector, with text and
  // playable audio, without writing a template. Its plan reports the merge
  // impact; the commit must repeat the exact previewed subset on the same token.
  const preview = await service.preview({ dir, source: 'mic', speaker: 1 })
  assert.equal(preview.ok, true)
  assert.equal(typeof preview.token, 'string')
  assert.equal(preview.clips.length, 3)
  assert.equal(
    preview.clips.every(clip => typeof clip.text === 'string' && clip.text.startsWith('caption ') && clip.t1 > clip.t0),
    true,
  )
  assert.equal(
    preview.clips.every(clip => clip.seconds > 0 && clip.seconds <= 10.01),
    true,
  )
  assert.equal(
    Number(preview.totalSeconds.toFixed(1)),
    Number(preview.clips.reduce((sum, clip) => sum + clip.seconds, 0).toFixed(1)),
  )
  assert.equal('vector' in preview, false, 'clip vectors stay on the engine side')
  const previewWav = service.previewClip(preview.token, 0)
  assert.equal(previewWav.buffer.subarray(0, 4).toString('ascii'), 'RIFF')
  assert.ok(previewWav.buffer.length > 44)
  const aliceBefore = service.list().find(profile => profile.name === 'Alice')
  const templateBefore = JSON.parse(JSON.stringify(aliceBefore.templates[0]))
  const partial = service.planPreview({
    token: preview.token,
    name: 'Alice',
    profileId: alice.profile.id,
    exclude: [0],
  })
  assert.equal(partial.action, 'merged')
  assert.equal(partial.profile.id, alice.profile.id)
  assert.deepEqual(partial.exclude, [0])
  assert.equal(partial.merge.templateId, templateBefore.id)
  assert.equal(partial.merge.oldSeconds, templateBefore.seconds)
  assert.equal(partial.merge.newShare > 0 && partial.merge.newShare < 1, true)
  assert.equal(
    Number(partial.seconds.toFixed(1)),
    Number(
      preview.clips
        .filter(clip => clip.index !== 0)
        .reduce((sum, clip) => sum + clip.seconds, 0)
        .toFixed(1),
    ),
  )
  assert.equal(
    service.list().find(profile => profile.name === 'Alice').templates[0].seconds,
    templateBefore.seconds,
    'planning writes nothing',
  )
  assert.throws(
    () => service.commitPreview({ token: preview.token, name: 'Alice', profileId: alice.profile.id, exclude: [] }),
    /preview-stale/,
    'the commit must use the exact previewed subset',
  )
  const committed = service.commitPreview({
    token: preview.token,
    name: 'Alice',
    profileId: alice.profile.id,
    exclude: [0],
  })
  assert.equal(committed.ok, true)
  assert.equal(committed.action, 'merged')
  assert.equal(committed.change, 'updated')
  assert.equal(committed.templateId, templateBefore.id)
  assert.equal(committed.seconds, partial.seconds)
  assert.throws(
    () => service.planPreview({ token: preview.token, name: 'Alice', profileId: alice.profile.id }),
    /preview-missing/,
    'a committed preview token is consumed',
  )

  // "Add a new template only" is an explicit plan and commit. It must not
  // rewrite the close existing template, even though the default plan merges.
  const addSnapshot = JSON.parse(readFileSync(join(dataRoot, 'voiceprints.json'), 'utf8')).profiles.find(
    profile => profile.id === alice.profile.id,
  ).templates[0]
  const addPreview = await service.preview({ dir, source: 'mic', speaker: 1 })
  const addPlan = service.planPreview({
    token: addPreview.token,
    name: 'Alice',
    profileId: alice.profile.id,
    newTemplate: true,
  })
  assert.equal(addPlan.action, 'added')
  assert.equal(addPlan.merge, null)
  assert.equal(addPlan.canAddNew, true)
  const added = service.commitPreview({
    token: addPreview.token,
    name: 'Alice',
    profileId: alice.profile.id,
    newTemplate: true,
  })
  assert.equal(added.ok, true)
  assert.equal(added.action, 'added')
  assert.equal(added.templateCount, 2)
  const afterAdd = JSON.parse(readFileSync(join(dataRoot, 'voiceprints.json'), 'utf8')).profiles.find(
    profile => profile.id === alice.profile.id,
  )
  assert.equal(
    JSON.stringify(afterAdd.templates.find(template => template.id === addSnapshot.id)),
    JSON.stringify(addSnapshot),
    'newTemplate leaves the existing template unchanged',
  )

  // A preview token is only valid for its short TTL.
  const expiring = await service.preview({ dir, source: 'mic', speaker: 2 })
  const realNow = Date.now
  try {
    Date.now = () => realNow() + PREVIEW_TTL_MS + 1
    assert.throws(
      () => service.planPreview({ token: expiring.token, name: 'Bob', profileId: bob.profile.id }),
      /preview-expired/,
    )
  } finally {
    Date.now = realNow
  }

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
