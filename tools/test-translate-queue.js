/**
 * Exercises the engine-side translation pipeline:
 *
 *   - the gate: a restored (or finished) meeting is never handed to the host;
 *   - what is eligible per language (the epoch rule);
 *   - the manual retranslation job: queue, results, failures, persistence.
 *
 *   node tools/test-translate-queue.js
 *
 * Runs a throwaway engine in a temp directory; the real models and meetings are
 * never touched.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { autoMissing, autoMode, epochsFor } from '../engine/lib/translate-gate.js'
import { aiSettingsSignature } from '../engine/lib/ai-correction.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const STAMP = '20261210-120000'
const OLDER = '20261210-110000'
const TEST_TOKEN = 'translate-queue-capability'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

async function api(port, path, body) {
  const headers = { authorization: `Bearer ${TEST_TOKEN}` }
  const response = await fetch(
    `http://127.0.0.1:${port}${path}`,
    body === undefined
      ? { headers }
      : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) },
  )
  return { status: response.status, value: await response.json() }
}

async function waitForHealth(port, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`engine exited early (${child.exitCode})`)
    try {
      const value = (await api(port, '/health')).value
      if (value.ok) return
    } catch {}
    await sleep(100)
  }
  throw new Error('engine did not become healthy')
}

// —— The gate, as pure functions: the rules that keep a settings change from
// turning a finished meeting into work. ——
{
  const t0 = 1_000_000
  let epochs = epochsFor([], ['zh', 'en'], new Map(), t0)
  assert.deepEqual([...epochs.keys()], ['zh', 'en'])
  assert.equal(epochs.get('zh'), t0)

  const t1 = t0 + 60_000
  epochs = epochsFor(['zh', 'en'], ['zh', 'en', 'ja'], epochs, t1)
  assert.equal(epochs.get('zh'), t0, 'an existing target keeps its epoch')
  assert.equal(epochs.get('ja'), t1, 'a newly added target starts now')

  const spokenBefore = { id: 's0001', lang: 'en', text: 'hello', at: t0 + 1, translations: {} }
  const spokenAfter = { id: 's0002', lang: 'en', text: 'later', at: t1 + 1, translations: {} }
  assert.deepEqual(
    autoMissing(spokenBefore, ['zh', 'en', 'ja'], epochs),
    ['zh'],
    'an old line does not gain a new language',
  )
  assert.deepEqual(autoMissing(spokenAfter, ['zh', 'en', 'ja'], epochs), ['zh', 'ja'], 'a later line does')
  assert.deepEqual(autoMissing(spokenBefore, ['zh', 'ja'], epochs), ['zh'], 'only the epoch of the language matters')
  assert.deepEqual(
    autoMissing({ ...spokenBefore, translations: { zh: '你好' } }, ['zh'], epochs),
    [],
    'an existing translation is not redone',
  )
  assert.deepEqual(
    autoMissing({ id: 's0003', lang: 'zh', text: '你好', at: t1 }, ['zh'], epochs),
    [],
    'a line is never translated into its own language',
  )

  epochs = epochsFor(['zh', 'en', 'ja'], ['zh', 'en'], epochs, t0 + 2)
  assert.equal(epochs.has('ja'), false, 'a removed target is forgotten')
  epochs = epochsFor(['zh', 'en'], ['zh', 'en', 'ja'], epochs, t0 + 3)
  assert.equal(epochs.get('ja'), t0 + 3, 're-adding a target counts as a new target, not a backfill')

  assert.equal(autoMode({ status: 'recording', backfillUntil: null, now: t0 }), 'live')
  assert.equal(autoMode({ status: 'idle', backfillUntil: t0 + 1000, now: t0 }), 'backfill')
  assert.equal(autoMode({ status: 'idle', backfillUntil: t0 - 1, now: t0 }), 'off')
  assert.equal(autoMode({ status: 'idle', backfillUntil: null, now: t0 }), 'off', 'a restored meeting has no window')
}

const captions = [
  { seq: 1, id: 's0001', t0: 0.5, t1: 3, text: '第一句', lang: 'zh' },
  { seq: 2, id: 's0002', t0: 4, t1: 6, text: 'Second line', lang: 'en' },
  { seq: 3, id: 's0003', t0: 7, t1: 9, text: '第三句', lang: 'zh' },
  { seq: 4, id: 's0004', t0: 10, t1: 12, text: 'Fourth line', lang: 'en' },
  { seq: 5, id: 's0005', t0: 13, t1: 15, text: '第五句', lang: 'zh' },
  { seq: 6, id: 's0006', t0: 16, t1: 17, text: '', lang: 'zh' },
  { seq: 7, id: 's0007', t0: 18, t1: 20, text: 'Seventh line', lang: 'en' },
  // Neither target language: both are owed, so a half-answered reply cannot
  // finish it, which is what makes the partial-result case testable.
  { seq: 8, id: 's0008', t0: 21, t1: 23, text: 'Bonjour', lang: 'fr' },
]

const olderCaptions = [
  { seq: 1, id: 'o0001', t0: 0.5, t1: 3, text: '旧一', lang: 'zh' },
  { seq: 2, id: 'o0002', t0: 4, t1: 6, text: 'old two', lang: 'en' },
]

const work = mkdtempSync(join(tmpdir(), 'dsh-meeting-queue-'))
const models = join(work, 'models')
const meetings = join(work, 'meetings')
const meeting = join(meetings, STAMP)
const older = join(meetings, OLDER)
mkdirSync(models, { recursive: true })
mkdirSync(meeting, { recursive: true })
mkdirSync(older, { recursive: true })
writeFileSync(
  join(work, 'settings.json'),
  JSON.stringify(
    {
      translateTo: ['zh', 'en'],
      translateContext: 2,
      autoMinutes: false,
    },
    null,
    2,
  ),
)
writeFileSync(join(meeting, 'transcript.jsonl'), captions.map(item => JSON.stringify(item)).join('\n') + '\n')
writeFileSync(
  join(meeting, 'translations.json'),
  JSON.stringify(
    {
      s0003: { en: 'third' },
      s0004: { zh: '第四句' },
    },
    null,
    2,
  ),
)
writeFileSync(join(older, 'transcript.jsonl'), olderCaptions.map(item => JSON.stringify(item)).join('\n') + '\n')
writeFileSync(
  join(older, 'translations.json'),
  JSON.stringify(
    {
      o0001: { en: 'old one', ja: '旧一のja' },
    },
    null,
    2,
  ),
)

const port = await freePort()
const engine = spawn(
  process.execPath,
  [
    join(ROOT, 'engine', 'server.js'),
    '--models',
    models,
    '--root',
    meetings,
    '--port',
    String(port),
    '--token',
    TEST_TOKEN,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
)

let output = ''
engine.stdout.on('data', data => {
  output += data.toString()
})
engine.stderr.on('data', data => {
  output += data.toString()
})

const cleanup = () => {
  try {
    engine.kill()
  } catch {}
  try {
    rmSync(work, { recursive: true, force: true })
  } catch {}
}

try {
  await waitForHealth(port, engine)

  // —— A restored meeting is shown but never translated on its own. ——
  const state = (await api(port, '/state')).value
  assert.equal(state.dir, meeting, 'restored the newest meeting')
  assert.equal(state.captions.length, 8, 'all captions are in state')
  assert.deepEqual(state.translation.targets, ['zh', 'en'])
  assert.equal(state.translation.mode, 'off', 'a restored meeting has no backfill window')
  assert.equal(state.translation.missing, 5, `missing counts every gap (${JSON.stringify(state.translation)})`)
  assert.equal(state.translation.pending, 0, 'nothing is pending after a restart')
  assert.equal(state.translation.waiting, 0)
  assert.equal(state.translation.failed, 0)

  const queue = (await api(port, '/translate/queue?limit=2&newest=2')).value
  assert.equal(queue.mode, 'off')
  assert.deepEqual(queue.captions, [], 'the host is given no work')
  assert.equal(queue.counts.pending, 0)

  // —— A language added now only covers lines spoken from now on. ——
  const patched = (await api(port, '/settings', { translateTo: ['zh', 'en', 'ja'] })).value
  assert.deepEqual(patched.translateTo, ['zh', 'en', 'ja'])
  const afterSettings = (await api(port, '/state')).value
  assert.equal(afterSettings.translation.mode, 'off', 'adding a language does not open a window')
  assert.equal(afterSettings.translation.pending, 0, 'and does not make the meeting pending')
  assert.equal(afterSettings.translation.missing, 7, 'it does show up as missing, for the manual pass')

  // —— Manual retranslation of the meeting on screen. ——
  const started = await api(port, '/translate/retranslate/start', { langs: ['zh', 'en'] })
  assert.equal(started.status, 202, 'the job starts')
  assert.equal(started.value.active, true)
  assert.equal(started.value.total, 7, 'every caption with text owes the other language')
  assert.equal(started.value.model, 'auto')
  assert.deepEqual(started.value.langs, ['zh', 'en'])
  const jobId = started.value.jobId
  assert.ok(jobId, 'the job carries an opaque id')

  const rq = (await api(port, '/translate/retranslate/queue?limit=3')).value
  assert.equal(rq.active, true)
  assert.deepEqual(
    rq.items.map(item => item.id),
    ['s0001', 's0002', 's0003'],
    'oldest first',
  )
  assert.deepEqual(rq.items[0].langs, ['en'], 'only what the line still owes')
  assert.deepEqual(rq.items[1].langs, ['zh'])

  const all = (await api(port, '/translate/retranslate/queue?limit=100')).value
  const byId = new Map(all.items.map(item => [item.id, item]))
  assert.deepEqual(
    byId.get('s0007').context,
    ['Fourth line', '第五句'],
    'context keeps the recorded order and skips empty text',
  )
  assert.equal(byId.has('s0006'), false, 'a caption without text is not offered')

  const stored = (
    await api(port, '/translate/retranslate/results', {
      jobId,
      items: [
        { id: 's0001', lang: 'en', text: 'First line (v2)' },
        { id: 's0002', lang: 'zh', text: '第二句（v2）' },
      ],
    })
  ).value
  assert.equal(stored.applied, 2)
  assert.equal(stored.done, 2, 'two captions are complete')
  const saved = JSON.parse(readFileSync(join(meeting, 'translations.json'), 'utf8'))
  assert.equal(saved.s0001.en, 'First line (v2)', 'the retranslation is written to the meeting')
  assert.equal(saved.s0003.en, 'third', 'other captions keep their translations')
  // A second entry for a finished line is ignored, so a duplicated batch cannot
  // clobber a translation the user already accepted.
  const duplicate = (
    await api(port, '/translate/retranslate/results', {
      jobId,
      items: [{ id: 's0001', lang: 'en', text: 'First line (v3)' }],
    })
  ).value
  assert.equal(duplicate.applied, 0, 'a completed line is not rewritten')
  assert.equal(JSON.parse(readFileSync(join(meeting, 'translations.json'), 'utf8')).s0001.en, 'First line (v2)')

  await api(port, '/translate/retranslate/results', {
    jobId,
    items: [{ id: 's0005', lang: 'en', text: 'fifth (v2)' }],
  })

  // A partial answer leaves the line open; only the missing language is asked for again.
  await api(port, '/translate/retranslate/results', {
    jobId,
    items: [{ id: 's0008', lang: 'zh', text: '你好（v2）' }],
  })
  const partially = (await api(port, '/translate/retranslate/queue?limit=100')).value
  const partial = partially.items.find(item => item.id === 's0008')
  assert.ok(partial, 'a half-answered line stays in the queue')
  assert.deepEqual(partial.langs, ['en'], 'and only its missing language is asked for')

  const reported = (
    await api(port, '/translate/retranslate/progress', {
      jobId,
      failed: [{ id: 's0007', reason: 'model returned prose' }],
    })
  ).value
  assert.equal(reported.failed, 1, 'a give-up is counted')
  const afterFailed = (await api(port, '/translate/retranslate/queue?limit=100')).value
  assert.equal(
    afterFailed.items.some(item => item.id === 's0007'),
    false,
    'a failed line leaves the queue',
  )

  const finished = (await api(port, '/translate/retranslate/finish', { jobId })).value
  assert.equal(finished.active, false)
  const doneState = (await api(port, '/state')).value
  assert.equal(doneState.retranslate.active, false)
  assert.equal(doneState.retranslate.done, 3, 'the finished job keeps its result')
  assert.equal(doneState.retranslate.failed, 1)

  // —— A finished meeting that is not the current one: same job, own files. ——
  const olderStart = await api(port, '/translate/retranslate/start', { id: OLDER, langs: ['zh', 'en'] })
  assert.equal(olderStart.status, 202)
  assert.equal(olderStart.value.total, 2, 'both older captions need the other language')
  const olderJobId = olderStart.value.jobId
  const olderQueue = (await api(port, '/translate/retranslate/queue?limit=10')).value
  assert.deepEqual(
    olderQueue.items.map(item => item.id),
    ['o0001', 'o0002'],
  )
  assert.deepEqual(olderQueue.items[0].langs, ['en'])
  await api(port, '/translate/retranslate/results', {
    jobId: olderJobId,
    items: [{ id: 'o0001', lang: 'en', text: 'old one (v2)' }],
  })
  const olderSaved = JSON.parse(readFileSync(join(older, 'translations.json'), 'utf8'))
  assert.equal(olderSaved.o0001.en, 'old one (v2)')
  assert.equal(olderSaved.o0001.ja, '旧一のja', 'a language that was not requested survives')
  // The meeting on screen did not move, and its file was not written by this job.
  const stillCurrent = (await api(port, '/state')).value
  assert.equal(stillCurrent.dir, meeting)
  assert.equal(stillCurrent.retranslate.dir, older)

  const canceled = (await api(port, '/translate/retranslate/cancel', { jobId: olderJobId })).value
  assert.equal(canceled.active, false)
  assert.equal(canceled.canceled, true)
  const replacement = await api(port, '/translate/retranslate/start', { id: OLDER, langs: ['zh', 'en'] })
  assert.equal(replacement.status, 202)
  assert.notEqual(replacement.value.jobId, olderJobId, 'every manual job gets a new opaque identity')
  const lateOldJob = await api(port, '/translate/retranslate/results', {
    jobId: olderJobId,
    items: [{ id: 'o0002', lang: 'zh', text: 'stale job result' }],
  })
  assert.equal(lateOldJob.value.applied, 0)
  assert.equal(lateOldJob.value.stale, true, 'a canceled job cannot write into its replacement')
  const replacementQueue = (await api(port, '/translate/retranslate/queue?limit=10')).value
  assert.ok(replacementQueue.items.some(item => item.id === 'o0002' && item.langs.includes('zh')))
  assert.equal(JSON.parse(readFileSync(join(older, 'translations.json'), 'utf8')).o0002?.zh, undefined)
  await api(port, '/translate/retranslate/cancel', { jobId: replacement.value.jobId })

  const refused = await api(port, '/translate/retranslate/start', { id: '20240101-000000', langs: ['zh'] })
  assert.equal(refused.status, 404, 'an unknown meeting is refused')

  // —— AI correction result route: raw stays, combined translation stores, stale rejected. ——
  const aiSettings = (
    await api(port, '/settings', {
      aiCorrect: true,
      aiCorrectModel: 'correction-model',
      aiCorrectEffort: 'off',
      aiCorrectPrompt: '统一写成“第一句修订”',
    })
  ).value
  assert.equal(aiSettings.aiCorrect, true)
  const aiSignature = aiSettingsSignature(aiSettings)
  const aiResult = await api(port, '/ai/corrections', {
    dir: meeting,
    signature: aiSignature,
    model: 'correction-model',
    items: [
      {
        id: 's0001',
        baseText: '第一句',
        baseAiRevision: 0,
        text: '第一句修订',
        translations: { en: 'First revised line' },
      },
    ],
  })
  assert.deepEqual(aiResult.value, { applied: 1, ids: ['s0001'], translations: 1, stale: false })
  const aiCaption = (await api(port, '/state')).value.captions.find(item => item.id === 's0001')
  assert.equal(aiCaption.text, '第一句', 'the original ASR text is untouched')
  assert.equal(aiCaption.ai.text, '第一句修订')
  assert.equal(aiCaption.translations.en, 'First revised line')
  assert.equal(
    JSON.parse(readFileSync(join(meeting, 'ai-corrections.json'), 'utf8')).corrections.s0001.text,
    '第一句修订',
  )
  const aiPoll = (await api(port, '/captions?since=1&rev=0')).value.updated.find(item => item.id === 's0001')
  assert.equal(aiPoll.ai.text, '第一句修订', 'the overlay poll carries the revised text and diff')
  assert.ok(aiPoll.ai.diff.some(span => span.op === 'ins'))
  const aiDuplicate = await api(port, '/ai/corrections', {
    dir: meeting,
    signature: aiSignature,
    items: [{ id: 's0001', baseText: '第一句', baseAiRevision: 0, text: '迟到结果' }],
  })
  assert.equal(aiDuplicate.value.applied, 0, 'an old caption revision is rejected')
  const aiDisabled = (await api(port, '/settings', { aiCorrect: false })).value
  assert.equal(aiDisabled.aiCorrect, false)
  const aiLate = await api(port, '/ai/corrections', {
    dir: meeting,
    signature: aiSignature,
    items: [{ id: 's0001', baseText: '第一句', baseAiRevision: 1, text: '迟到结果' }],
  })
  assert.equal(aiLate.value.stale, true, 'turning the switch off invalidates in-flight work')

  // —— Automatic translation results are bound to the meeting and text version. ——
  const wrongMeeting = await api(port, '/translations', {
    dir: `${meeting}-other`,
    items: [{ id: 's0007', lang: 'zh', text: '迟到译文', baseText: 'Seventh line', aiRevision: 0 }],
  })
  assert.equal(wrongMeeting.value.applied, 0)
  assert.equal(wrongMeeting.value.stale, true, 'an answer for another meeting is refused')
  const wrongText = await api(port, '/translations', {
    dir: meeting,
    items: [{ id: 's0007', lang: 'zh', text: '旧文本译文', baseText: 'old wording', aiRevision: 0 }],
  })
  assert.equal(wrongText.value.applied, 0)
  assert.equal(wrongText.value.stale, true, 'an answer based on an older caption text is refused')
  const appliedTranslation = await api(port, '/translations', {
    dir: meeting,
    items: [{ id: 's0007', lang: 'zh', text: '第七行', baseText: 'Seventh line', aiRevision: 0 }],
  })
  assert.equal(appliedTranslation.value.applied, 1)
  assert.equal(appliedTranslation.value.stale, false)
  const duplicateAutomatic = await api(port, '/translations', {
    dir: meeting,
    items: [{ id: 's0007', lang: 'zh', text: '迟到覆盖', baseText: 'Seventh line', aiRevision: 0 }],
  })
  assert.equal(duplicateAutomatic.value.applied, 0)
  assert.equal(duplicateAutomatic.value.stale, true, 'an automatic answer never replaces an existing translation')
  assert.equal(
    JSON.parse(readFileSync(join(meeting, 'translations.json'), 'utf8')).s0007.zh,
    '第七行',
    'the accepted translation is the one that survives the duplicate',
  )

  console.log('engine translation queue: all assertions passed')
} catch (error) {
  console.error('engine translation queue: FAILED')
  console.error(error.message)
  if (output.trim()) console.error(output.trim().split('\n').slice(-20).join('\n'))
  cleanup()
  process.exit(1)
}
cleanup()
