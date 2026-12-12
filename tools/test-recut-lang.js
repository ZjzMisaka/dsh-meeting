/**
 * The language a caption carries, and the lock both passes honour.
 *
 * A re-cut used to store SenseVoice's raw `<|ja|>` and to ignore the
 * meeting-language setting. Both are user-visible: a wrapped tag never equals a
 * translation target, so a Japanese line was queued for translation into
 * Japanese, and a locked meeting was recognised as `auto` after a re-cut while
 * the same recording was recognised correctly live.
 *
 *   node tools/test-recut-lang.js
 *
 * No model and no recording: the recogniser is faked, the writes are real.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeLang } from '../engine/lib/caption.js'
import { lockedMeetingLanguage } from '../engine/settings-store.js'
import { recutLanguage } from '../engine/recut-job.js'
import { createCapture } from '../engine/capture.js'
import { missingTargets } from '../engine/translate.js'
import { autoMissing } from '../engine/lib/translate-gate.js'

// The recogniser's tag becomes the bare code a caption stores.
assert.equal(normalizeLang('<|ja|>'), 'ja')
assert.equal(normalizeLang('<|zh|>'), 'zh')
assert.equal(normalizeLang('<|en|>'), 'en')
// Already bare, so the live pass may call it on a tag it has already handled.
assert.equal(normalizeLang('ja'), 'ja')
// Nothing usable keeps returning nothing, so callers can `?? fallback`.
assert.equal(normalizeLang(''), null)
assert.equal(normalizeLang('   '), null)
assert.equal(normalizeLang(null), null)
assert.equal(normalizeLang(undefined), null)

// The setting is a lock only when it names one language.
assert.equal(lockedMeetingLanguage({ meetingLanguage: 'ja' }), 'ja')
assert.equal(lockedMeetingLanguage({ meetingLanguage: 'zh' }), 'zh')
assert.equal(lockedMeetingLanguage({ meetingLanguage: 'auto' }), null)
assert.equal(lockedMeetingLanguage({ meetingLanguage: '' }), null)
assert.equal(lockedMeetingLanguage({}), null)
assert.equal(lockedMeetingLanguage(undefined), null)

// A locked meeting pins the hint; `auto` leaves the engine's own hint in charge.
assert.deepEqual(recutLanguage({ settings: { meetingLanguage: 'ja' }, runtimeLanguage: 'auto' }), {
  language: 'ja',
  pinLanguage: true,
})
assert.deepEqual(recutLanguage({ settings: { meetingLanguage: 'auto' }, runtimeLanguage: 'ja' }), {
  language: 'ja',
  pinLanguage: false,
})
assert.deepEqual(recutLanguage({ settings: {} }), { language: 'auto', pinLanguage: false })

// The consequence that was broken: a Japanese line is its own language, so it
// needs neither automatic nor manual translation into Japanese.
const japanese = { id: 's0001', seq: 1, text: 'はい。', lang: normalizeLang('<|ja|>') }
assert.deepEqual(missingTargets(japanese, ['ja', 'zh']), ['zh'])
const epochs = new Map([
  ['ja', 0],
  ['zh', 0],
])
assert.deepEqual(autoMissing({ ...japanese, at: 1 }, ['ja', 'zh'], epochs), ['zh'])
// The un-normalised tag is what used to slip through, which is why this is pinned.
assert.deepEqual(missingTargets({ ...japanese, lang: '<|ja|>' }, ['ja']), ['ja'])

// The live pass stores the same shape, and honours the same lock.
const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-lang-'))
const liveLanguage = (settings, detected) => {
  const runtime = {
    root: dir,
    language: 'auto',
    settings: { minRms: 0, ...settings },
    state: { dir, seq: 0, captions: [] },
    caps: { maxCaptions: 10 },
    recognizer: { transcribe: () => ({ text: 'はい。', lang: detected }) },
    broadcast: () => {},
  }
  createCapture(runtime).emit({
    samples: Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 8) * 0.1),
    t0: 0,
    t1: 1,
  })
  return runtime.state.captions[0].lang
}
try {
  // emit logs every caption it keeps; that narration is not this test's output.
  const log = console.log
  console.log = () => {}
  try {
    assert.equal(liveLanguage({ meetingLanguage: 'auto' }, '<|ja|>'), 'ja')
    // A lock wins over what the recogniser reported, exactly as before the refactor.
    assert.equal(liveLanguage({ meetingLanguage: 'zh' }, '<|ja|>'), 'zh')
    // An unusable tag falls back to the engine hint instead of storing an empty string.
    assert.equal(liveLanguage({ meetingLanguage: 'auto' }, ''), 'auto')
  } finally {
    console.log = log
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('re-cut language: all assertions passed')
