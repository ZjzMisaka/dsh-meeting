/** The voiceprint service file lifecycle: migration, samples, rename, removal and meeting cleanup. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVoiceprints } from '../engine/voiceprints.js'
import { VOICEPRINT_DIM } from '../engine/lib/voiceprints.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-voiceprints-service-'))
const runtime = {
  dataRoot: root,
  models: root,
  settings: {},
  state: {},
  refinement: { isActive: () => false },
  diarization: { isActive: () => false },
  recut: { isActive: () => false },
  meetingWork: { acquire: () => ({}), release: () => {} },
  broadcast: () => {},
}
const basis = index => {
  const vector = new Array(VOICEPRINT_DIM).fill(0)
  vector[index] = 1
  return vector
}
const storePath = join(root, 'voiceprints.json')
const samplesDir = join(root, 'voiceprints-samples')
const readStore = () => JSON.parse(readFileSync(storePath, 'utf8'))

const service = createVoiceprints(runtime)
try {
  // A version-1 file is migrated on first read and written back with stable ids.
  writeFileSync(
    storePath,
    JSON.stringify({
      version: 1,
      model: 'wespeaker-resnet34',
      profiles: [
        {
          id: 'legacy-profile',
          name: 'Alice',
          createdAt: 10,
          updatedAt: 20,
          templates: [
            { source: 'mic', vector: basis(0), seconds: 10, updatedAt: 20, meetingId: 'meeting-a' },
            { source: 'remote', vector: basis(1), seconds: 8, updatedAt: 15, meetingId: 'meeting-b' },
          ],
        },
      ],
    }),
  )
  const migrated = service.list()
  assert.equal(migrated.length, 1)
  assert.equal(migrated[0].id, 'legacy-profile')
  const micId = migrated[0].templates.find(template => template.source === 'mic').id
  const remoteId = migrated[0].templates.find(template => template.source === 'remote').id
  assert.equal(typeof micId, 'string')
  assert.equal(readStore().version, 2, 'the migrated document is written back')
  assert.equal(
    service.list()[0].templates.find(template => template.source === 'mic').id,
    micId,
    'migrated ids stay stable',
  )
  assert.equal(migrated[0].templates[0].hasSample, false)

  // Attach a stored sample to one template and make sure the service reports
  // and resolves it, while the public JSON never exposes the local file name.
  mkdirSync(samplesDir, { recursive: true })
  const sampleFile = join(samplesDir, 'sample.wav')
  writeFileSync(sampleFile, Buffer.from('RIFF-fake-wav'))
  const document = readStore()
  document.profiles[0].templates.find(template => template.id === micId).sample = {
    file: 'sample.wav',
    meetingId: 'meeting-a',
    source: 'mic',
    t0: 0,
    t1: 6,
    seconds: 6,
    at: 30,
  }
  writeFileSync(storePath, JSON.stringify(document))
  const listed = service.list()
  assert.equal(listed[0].templates.find(template => template.id === micId).hasSample, true)
  assert.equal('file' in listed[0].templates.find(template => template.id === micId).sample, false)
  assert.equal(service.sampleFile(micId), sampleFile)
  assert.equal(service.sampleFile(remoteId), null)
  assert.equal(service.sampleFile('missing'), null)

  assert.equal(service.rename('legacy-profile', 'Alice Smith').name, 'Alice Smith')
  assert.throws(() => service.rename('missing', 'Nobody'), /no-such-profile/)
  assert.throws(() => service.rename('legacy-profile', '   '), /name-missing/)
  const beforeRemove = service.list()[0].templates.length
  service.removeTemplate('legacy-profile', micId)
  assert.equal(service.list()[0].templates.length, beforeRemove - 1)
  assert.equal(existsSync(sampleFile), false, 'deleting a template deletes its sample')
  assert.throws(() => service.removeTemplate('legacy-profile', micId), /no-such-template/)

  // Removing meeting-related templates deletes every template from that meeting
  // and its re-cut; unrelated origins survive. With the last template gone the
  // empty profile disappears too.
  const after = readStore()
  after.profiles[0].templates.push({
    id: 'second-template',
    source: 'mic',
    vector: basis(2),
    seconds: 5,
    createdAt: 40,
    updatedAt: 40,
    origins: [{ meetingId: 'meeting-c', at: 40, seconds: 5 }],
  })
  writeFileSync(storePath, JSON.stringify(after))
  assert.equal(service.removeForMeetings(['meeting-b']), 1)
  assert.equal(service.list()[0].templates.length, 1, 'the template from another meeting survives')
  assert.equal(service.removeForMeetings(['meeting-c']), 1)
  assert.equal(service.list().length, 0, 'removing the last template also removes the empty profile')
  assert.equal(service.removeForMeetings(['meeting-b']), 0)

  // Clear removes every profile and any orphaned sample file on disk.
  writeFileSync(
    storePath,
    JSON.stringify({
      version: 2,
      model: 'wespeaker-resnet34',
      profiles: [
        {
          id: 'p1',
          name: 'Bob',
          createdAt: 1,
          updatedAt: 1,
          templates: [
            {
              id: 't1',
              source: 'mic',
              vector: basis(0),
              seconds: 5,
              createdAt: 1,
              updatedAt: 1,
              origins: [],
              sample: { file: 'orphan-check.wav', meetingId: null, source: 'mic', t0: 0, t1: 5, seconds: 5, at: 1 },
            },
          ],
        },
      ],
    }),
  )
  mkdirSync(samplesDir, { recursive: true })
  writeFileSync(join(samplesDir, 'orphan-check.wav'), Buffer.from('x'))
  writeFileSync(join(samplesDir, 'unreferenced.wav'), Buffer.from('x'))
  assert.equal(service.list()[0].templates[0].hasSample, true)
  service.clear()
  assert.deepEqual(service.list(), [])
  assert.equal(existsSync(join(samplesDir, 'orphan-check.wav')), false)
  assert.equal(existsSync(join(samplesDir, 'unreferenced.wav')), false)
  assert.equal(readStore().version, 2)
  assert.deepEqual(readStore().profiles, [])

  // An unreadable file is treated as an empty library, not a crash.
  writeFileSync(storePath, '{broken')
  assert.deepEqual(service.list(), [])
} finally {
  service.close()
  rmSync(root, { recursive: true, force: true })
}

console.log('voiceprints service: migration, sample lifecycle, rename, meeting cleanup and clear pass')
