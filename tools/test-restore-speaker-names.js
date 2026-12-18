/**
 * Regression: restarting the engine restores the newest meeting from its raw
 * transcript plus final speaker fields. Saved per-track speaker names must be
 * applied after those fields are merged, not while every speaker is still null.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapture } from '../engine/capture.js'
import { applySpeakerNames } from '../engine/diarization.js'
import { createRuntimeState } from '../engine/runtime-state.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-restore-names-'))
try {
  const id = '20261219-045000'
  const dir = join(root, id)
  mkdirSync(dir)
  const raw = [
    { id: 's0001', seq: 1, t0: 0, t1: 1, text: 'locally spoken', lang: 'en', source: 'mic' },
    { id: 's0002', seq: 2, t0: 2, t1: 3, text: 'remote spoken', lang: 'en', source: 'remote' },
  ]
  const finals = [
    { ...raw[0], speaker: 1, speakerConfidence: 1 },
    { ...raw[1], speaker: 1, speakerConfidence: 1 },
  ]
  writeFileSync(join(dir, 'transcript.jsonl'), raw.map(item => JSON.stringify(item)).join('\n') + '\n')
  writeFileSync(join(dir, 'transcript.final.jsonl'), finals.map(item => JSON.stringify(item)).join('\n') + '\n')
  writeFileSync(join(dir, 'speaker-names.json'), JSON.stringify({ 'mic:1': 'Local Alice', 'remote:1': 'Remote Bob' }))

  const state = createRuntimeState()
  const runtime = {
    root,
    state,
    store: {
      listDirNames: () => [id],
      recutOf: () => null,
      readSpeakerReport: () => null,
    },
    diarization: { applyNames: applySpeakerNames },
    translate: { applyTo: () => {} },
  }
  createCapture(runtime).loadLatestMeeting()

  assert.equal(state.dir, dir, 'the newest meeting was restored')
  assert.deepEqual(
    state.captions.map(caption => [caption.source, caption.speaker, caption.speakerName]),
    [
      ['mic', 1, 'Local Alice'],
      ['remote', 1, 'Remote Bob'],
    ],
    'track-local names are reapplied after final-track speakers are restored',
  )
  console.log('restore speaker names: engine restart keeps saved per-track names')
} finally {
  rmSync(root, { recursive: true, force: true })
}
