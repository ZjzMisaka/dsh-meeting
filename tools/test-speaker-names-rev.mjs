/** A live rename bumps the revision that invalidates the page's full transcript. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { loadSpeakerNames, saveSpeakerNames } from '../engine/diarization.js'
import { speakerRoutes } from '../engine/routes/speakers.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-name-rev-'))
try {
  const dir = join(root, 'current')
  const other = join(root, 'other')
  mkdirSync(dir)
  mkdirSync(other)
  writeFileSync(join(dir, 'speaker-names.json'), '{}')
  writeFileSync(join(other, 'speaker-names.json'), '{}')
  const state = {
    dir,
    captions: [
      { id: 's0001', speaker: 1, source: 'mic', speakerName: '麦克风发言人1' },
      { id: 's0002', speaker: 1, source: 'mic', speakerName: '麦克风发言人1' },
      { id: 's0003', speaker: 1, source: 'remote' },
    ],
    speakerNamesRev: 0,
  }
  const messages = []
  const ctx = {
    state,
    store: {
      meetingDir(id) {
        return id === 'other' ? other : id === 'current' ? dir : null
      },
    },
    diarization: { loadNames: loadSpeakerNames, saveNames: saveSpeakerNames },
    names: { remember() {} },
    meetingWork: { isBusy: () => false },
    broadcast: message => messages.push(message),
  }
  const route = speakerRoutes.find(item => item.method === 'POST' && item.pattern === '/speakers/rename')
  assert.ok(route)
  const rename = payload =>
    new Promise((resolve, reject) => {
      const req = Readable.from([JSON.stringify(payload)])
      req.headers = {}
      const res = {
        code: 0,
        writeHead(code) {
          this.code = code
        },
        end(text) {
          try {
            resolve({ code: this.code, body: JSON.parse(text) })
          } catch (error) {
            reject(error)
          }
        },
      }
      route.handler(ctx, req, res)
    })

  const renamed = await rename({ speaker: 1, source: 'mic', name: '簗瀬さん' })
  assert.equal(renamed.code, 200)
  assert.equal(state.speakerNamesRev, 1, 'a live rename bumps the full-caption cache revision')
  assert.deepEqual(
    state.captions.map(caption => caption.speakerName),
    ['簗瀬さん', '簗瀬さん', undefined],
    'all live captions for that source-local speaker get the new name',
  )
  assert.equal(JSON.parse(readFileSync(join(dir, 'speaker-names.json'), 'utf8'))['mic:1'], '簗瀬さん')
  assert.equal(messages.at(-1).type, 'speakers')
  assert.equal(messages.at(-1).names['mic:1'], '簗瀬さん')

  await rename({ speaker: 1, source: 'mic', name: '簗瀬さん' })
  assert.equal(state.speakerNamesRev, 1, 'an unchanged name does not invalidate the cache again')

  const otherRename = await rename({ id: 'other', speaker: 1, source: 'mic', name: 'Other' })
  assert.equal(otherRename.code, 200)
  assert.equal(state.speakerNamesRev, 1, 'renaming another saved meeting leaves the live cache revision alone')
  assert.equal(JSON.parse(readFileSync(join(other, 'speaker-names.json'), 'utf8'))['mic:1'], 'Other')

  await rename({ speaker: 1, source: 'mic', name: '' })
  assert.equal(state.speakerNamesRev, 2, 'clearing a live name also invalidates the full-caption cache')
  assert.equal(state.captions[0].speakerName, undefined)
  console.log('speaker names revision: live rename invalidates the full-caption cache once')
} finally {
  rmSync(root, { recursive: true, force: true })
}
