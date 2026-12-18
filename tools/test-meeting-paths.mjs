/** Meeting-directory boundary tests: ids cannot escape the meetings root. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  listMeetingIds,
  meetingAudioFile,
  meetingIdOf,
  meetingSourceDir,
  readMeetingCaptions,
  readMeetingMeta,
  readSpeakerReport,
  resolveMeetingTarget,
  validatedMeetingDir,
  writeFinalTranscript,
} from '../engine/meeting-files.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-paths-'))
try {
  const id = '20260101-000000'
  const dir = join(root, id)
  const recut = join(dir, 'recut')
  mkdirSync(recut, { recursive: true })
  writeFileSync(join(dir, 'audio.wav'), 'mix')
  writeFileSync(join(dir, 'mic.wav'), 'mic')
  writeFileSync(join(dir, 'tracks.json'), '{"tracks":[]}')
  writeFileSync(join(recut, 'transcript.jsonl'), '{"id":"s0001"}\n')
  writeFileSync(join(recut, 'notes.txt'), 'not a meeting file')
  writeFileSync(join(root, 'outside'), 'not a directory')

  assert.equal(validatedMeetingDir(root, id), dir)
  assert.equal(validatedMeetingDir(root, `${id}/recut`), recut)
  for (const bad of [
    '',
    '..',
    '../outside',
    `${id}/../${id}`,
    `${id}/other`,
    `${id}\\recut`,
    '20260101-0000000',
    'short',
    null,
    1,
  ]) {
    assert.equal(validatedMeetingDir(root, bad), null, `unsafe meeting id accepted: ${String(bad)}`)
  }
  assert.equal(validatedMeetingDir(root, '20260101-000001'), null, 'missing directory is not a valid target')

  assert.equal(meetingIdOf(root, dir), id)
  assert.equal(meetingIdOf(root, recut), `${id}/recut`)
  assert.equal(meetingIdOf(root, root), null)
  assert.equal(meetingIdOf(root, join(root, '..')), null)
  assert.equal(meetingIdOf(root, join(root, 'not-a-meeting')), null)

  assert.equal(meetingSourceDir(dir), dir)
  assert.equal(meetingSourceDir(recut), dir, 'a re-cut reads audio and tracks from its parent')
  assert.equal(meetingAudioFile(dir), join(dir, 'audio.wav'))
  assert.equal(meetingAudioFile(dir, 'mic'), join(dir, 'mic.wav'))
  assert.equal(meetingAudioFile(dir, 'remote'), null)
  assert.equal(meetingAudioFile(dir, 'bad'), null)
  assert.equal(meetingAudioFile(recut), join(dir, 'audio.wav'), 'a re-cut falls back to its parent recording')
  assert.equal(meetingAudioFile(recut, 'mic'), join(dir, 'mic.wav'))

  const origin = { root, stateDir: dir }
  assert.deepEqual(meetingAudioFile(dir, null), join(dir, 'audio.wav'))
  assert.equal(resolveMeetingTarget(origin, { id }), dir)
  assert.equal(resolveMeetingTarget(origin, { id: `${id}/recut` }), recut)
  assert.equal(
    resolveMeetingTarget(origin, { id: '../outside', dir: root }),
    null,
    'a supplied id is validated, not ignored',
  )
  assert.equal(resolveMeetingTarget(origin, { dir: join(root, 'outside') }), null, 'arbitrary dirs are refused')
  assert.equal(resolveMeetingTarget(origin, {}), dir)
  assert.equal(resolveMeetingTarget({ root, stateDir: null }, {}), null)
  assert.equal(resolveMeetingTarget(origin, { id: 'missing' }), null)

  writeFileSync(join(recut, 'transcript.jsonl'), '{"id":"s0001","text":"one"}\n\nnot-json\n')
  writeFileSync(join(dir, 'transcript.jsonl'), '{"id":"s0000","text":"fallback"}\n')
  assert.deepEqual(readMeetingCaptions(recut), [{ id: 's0001', text: 'one' }], 'drops a torn raw tail')
  assert.deepEqual(readMeetingCaptions(dir), [{ id: 's0000', text: 'fallback' }])
  writeFinalTranscript(dir, [
    { id: 's0001', seq: 1, t0: 0, t1: 1, text: '原文', lang: 'zh', source: 'mic', speaker: 2, extra: 'drop' },
  ])
  assert.deepEqual(readMeetingCaptions(dir), [
    { id: 's0000', text: 'fallback', speaker: null, speakerConfidence: null },
    {
      id: 's0001',
      seq: 1,
      t0: 0,
      t1: 1,
      text: '原文',
      lang: 'zh',
      source: 'mic',
      speaker: 2,
      speakerConfidence: null,
    },
  ])

  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ startedAt: '2026-01-01T00:00:00.000Z', captions: 2 }))
  assert.equal(readMeetingMeta(root, id).captions, 2)
  assert.deepEqual(readMeetingMeta(root, 'missing'), {})
  assert.equal(readSpeakerReport(dir), null)
  assert.deepEqual(listMeetingIds(root), [id], 'only timestamp-named directories are meetings')
  assert.notEqual(basename(dirname(dir)), '')

  console.log('meeting paths: traversal refusal, re-cut lookup and transcript normalization passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
