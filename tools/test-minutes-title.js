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
import { readMinutesTitle } from '../engine/meeting-files.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-minutes-title-'))

const minutesDir = (name, text) => {
  const dir = join(root, name)
  mkdirSync(dir)
  if (text !== null) writeFileSync(join(dir, 'minutes.md'), text)
  return dir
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
  console.log('minutes title: all assertions passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
