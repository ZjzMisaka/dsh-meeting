/**
 * The history list shows a meeting's minutes title, so the engine has to read it
 * from the file without trusting the model to keep it plain.
 *
 *   node tools/test-minutes-title.js
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { meetingSummary, readMinutesTitle } from '../engine/meeting-files.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-minutes-title-'))
const meetingRoot = mkdtempSync(join(tmpdir(), 'dsh-minutes-summary-'))

const minutesDir = (name, text) => {
  const dir = join(root, name)
  mkdirSync(dir)
  if (text !== null) writeFileSync(join(dir, 'minutes.md'), text)
  return dir
}

/** A top-level meeting with its re-cut, and whichever minutes files were asked for. */
const summary = (id, originalMinutes, recutMinutes, recutTranscript = true) => {
  const dir = join(meetingRoot, id)
  mkdirSync(join(dir, 'recut'), { recursive: true })
  writeFileSync(join(dir, 'transcript.jsonl'), '')
  if (recutTranscript) writeFileSync(join(dir, 'recut', 'transcript.jsonl'), '')
  if (originalMinutes !== undefined) writeFileSync(join(dir, 'minutes.md'), originalMinutes)
  if (recutMinutes !== undefined) writeFileSync(join(dir, 'recut', 'minutes.md'), recutMinutes)
  return meetingSummary(meetingRoot, id)
}

try {
  assert.equal(readMinutesTitle(minutesDir('plain', '# Weekly sync\n\n## Summary\n- one item\n')), 'Weekly sync')
  assert.equal(
    readMinutesTitle(minutesDir('decorated', '# **本周** [进度](https://example.test) 会\n')),
    '本周 进度 会',
  )
  assert.equal(readMinutesTitle(minutesDir('any-level', '## Sub heading\n# Later\n')), 'Sub heading')
  assert.equal(readMinutesTitle(minutesDir('fenced', '```\n# not a title\n```\n# Real title\n')), 'Real title')
  assert.equal(readMinutesTitle(minutesDir('closing', '### 标题 ###\n')), '标题')
  assert.equal(readMinutesTitle(minutesDir('none', 'no heading here\n')), null)
  assert.equal(readMinutesTitle(minutesDir('empty', '')), null)
  assert.equal(readMinutesTitle(minutesDir('missing', null)), null)

  assert.equal(summary('20260101-000001', '# Original title\n').title, 'Original title')
  assert.equal(summary('20260101-000002', undefined, '# Recut only\n').title, 'Recut only')
  assert.equal(summary('20260101-000003', '# Original title\n', '# Recut title\n').title, 'Original title')
  assert.equal(summary('20260101-000004', 'no heading here\n', '# Recut fallback\n').title, 'Recut fallback')
  assert.equal(summary('20260101-000005', undefined, undefined).title, null)
  // A stray minutes.md in an unusable child is not a meeting the list can open.
  assert.equal(summary('20260101-000006', undefined, '# Orphan recut\n', false).title, null)

  const originalOnly = summary('20260101-000011', '# Original title\n')
  assert.equal(originalOnly.minutes, true)
  assert.equal(originalOnly.recutMinutes, false)
  const recutOnly = summary('20260101-000012', undefined, '# Recut only\n')
  assert.equal(recutOnly.minutes, false)
  assert.equal(recutOnly.recutMinutes, true)
  const bothMinutes = summary('20260101-000013', '# Original title\n', '# Recut title\n')
  assert.equal(bothMinutes.minutes, true)
  assert.equal(bothMinutes.recutMinutes, true)
  const noMinutes = summary('20260101-000014', undefined, undefined)
  assert.equal(noMinutes.minutes, false)
  assert.equal(noMinutes.recutMinutes, false)

  console.log('minutes title: all assertions passed')
} finally {
  rmSync(root, { recursive: true, force: true })
  rmSync(meetingRoot, { recursive: true, force: true })
}
