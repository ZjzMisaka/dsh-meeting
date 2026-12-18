/** A bounded live window must never truncate complete persisted meeting files. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMeetingCaptions, withLiveCaptions, writeFinalTranscript } from '../engine/meeting-files.js'
import { saveTranslations } from '../engine/translate.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-persist-'))
try {
  const raw = [1, 2, 3].map(seq => ({
    id: `s000${seq}`,
    seq,
    t0: seq - 1,
    t1: seq,
    text: `line ${seq}`,
    lang: 'en',
  }))
  writeFileSync(join(root, 'transcript.jsonl'), raw.map(item => JSON.stringify(item)).join('\n') + '\n')
  writeFinalTranscript(
    root,
    raw.slice(-1).map(item => ({ ...item, speaker: 2 })),
  )
  const final = readMeetingCaptions(root)
  assert.deepEqual(
    final.map(item => item.id),
    ['s0001', 's0002', 's0003'],
  )
  assert.equal(final[2].speaker, 2, 'the stale-tail final cannot hide the earlier raw captions')

  const live = { ...raw[2], speaker: 1 }
  const merged = withLiveCaptions(root, [live])
  assert.equal(merged.length, 3)
  assert.equal(merged[2], live, 'the live object stays authoritative for the retained tail')
  assert.equal(merged[0].text, 'line 1')

  writeFileSync(
    join(root, 'translations.json'),
    JSON.stringify({ s0001: { zh: '一' }, s0002: { zh: '二' }, s0003: { zh: '三' } }),
  )
  saveTranslations(root, [{ id: 's0003', translations: { zh: '三（修订）' } }])
  const translations = JSON.parse(readFileSync(join(root, 'translations.json'), 'utf8'))
  assert.deepEqual(translations, { s0001: { zh: '一' }, s0002: { zh: '二' }, s0003: { zh: '三（修订）' } })
  assert.deepEqual(
    readdirSync(root).filter(name => name.endsWith('.tmp')),
    [],
    'atomic replacements leave no temp file',
  )
  console.log('persistence merge: full raw captions and older translations survive tail-only writes')
} finally {
  rmSync(root, { recursive: true, force: true })
}
