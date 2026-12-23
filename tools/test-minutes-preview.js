/**
 * The first model response is shown as a transient, clearly unverified preview
 * while the independent check runs; only the checked result writes minutes.md
 * and its audit. A failed verifier withdraws the preview and keeps the last
 * verified files byte-for-byte intact.
 *
 *   node tools/test-minutes-preview.js
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMinutesService } from '../engine/minutes-state.js'
import { createMinutes } from '../host/minutes.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-minutes-preview-'))
const meetings = join(root, 'meetings')
const meetingId = '20260101-040000'
const dir = join(meetings, meetingId)
mkdirSync(dir, { recursive: true })

const captions = [
  {
    id: 's0001',
    seq: 1,
    t0: 1,
    t1: 4,
    text: 'We decided to launch on Friday.',
    lang: 'en',
    source: 'mic',
    speaker: 1,
    speakerName: 'Alice',
  },
  {
    id: 's0002',
    seq: 2,
    t0: 65,
    t1: 68,
    text: 'Bob will send the notes tomorrow.',
    lang: 'en',
    source: 'remote',
    speaker: 1,
    speakerName: 'Bob',
  },
]
const settings = { minutesLanguage: 'auto', minutesModel: 'auto', minutesEffort: 'auto' }
const state = { status: 'idle', dir }
const engineMinutes = createMinutesService()
const previewCalls = []
const generatingCalls = []

const client = {
  status: async () => state,
  getJson: async path => {
    if (path === '/settings') return settings
    if (path === `/meetings/${encodeURIComponent(meetingId)}`) return { captions, minutes: '' }
    throw new Error(`unexpected GET ${path}`)
  },
  api: async (path, body) => {
    if (path === '/minutes/generating') {
      const generating = engineMinutes.setGenerating(body?.generating === true)
      generatingCalls.push(generating)
      return { generating }
    }
    if (path === '/minutes/preview') {
      previewCalls.push(body)
      if (!engineMinutes.isGenerating()) throw new Error('a preview arrived after generating ended')
      const preview = engineMinutes.setPreview(body)
      if (!preview) throw new Error('the preview payload was rejected')
      return { preview }
    }
    if (path === '/minutes/generated') {
      engineMinutes.recordGenerated({ dir: body?.dir ?? null, error: body?.error ?? null, currentDir: dir })
      return { ok: true }
    }
    throw new Error(`unexpected POST ${path}`)
  },
}

const makeDraft = label => ({
  title: `${label} title`,
  brief: { paragraph: [], topics: [] },
  summary: [
    {
      text: `${label} summary one.`,
      evidence: [{ id: 's0001', quote: 'We decided to launch on Friday.' }],
    },
    {
      text: `${label} summary two.`,
      evidence: [{ id: 's0002', quote: 'Bob will send the notes tomorrow.' }],
    },
  ],
  decisions: [],
  actions: [],
  openQuestions: [],
})

const verdictsFor = draft => ({
  verdicts: draft.summary.map((item, index) => ({
    claimId: `c${String(index + 1).padStart(3, '0')}`,
    status: 'supported',
    reason: 'Stated directly.',
    supporting: item.evidence.map(evidence => ({
      id: evidence.id,
      quote: evidence.quote,
      ...(evidence.correctedQuote ? { correctedQuote: evidence.correctedQuote } : {}),
    })),
  })),
})

let draftResponse = makeDraft('First')
let verification = 'supported'
let pause = null
const pauseVerification = () => {
  let enteredResolve
  let releaseResolve
  const entered = new Promise(resolve => {
    enteredResolve = resolve
  })
  const gate = new Promise(resolve => {
    releaseResolve = resolve
  })
  pause = { entered: enteredResolve, gate }
  return { entered, release: releaseResolve }
}

const llm = {
  askJson: async (_prompt, _model, options) => {
    if (options.label !== 'minutes-verify') return draftResponse
    const current = pause
    if (current) {
      pause = null
      current.entered()
      await current.gate
    }
    if (verification === 'throw') throw new Error('provider unavailable')
    if (verification === 'empty') return { verdicts: [] }
    return verdictsFor(draftResponse)
  },
}

const service = createMinutes({
  client,
  llm,
  lifecycle: { disposed: false },
  log: () => {},
  logThrottled: () => {},
  paths: { meetings },
})

let failure = null
try {
  // The first result is visible while verification is pending, but neither
  // final file exists yet.
  const firstGate = pauseVerification()
  const firstWrite = service.writeDraft({ draft: draftResponse })
  await firstGate.entered
  const firstPreview = engineMinutes.previewFor(dir)
  assert.ok(firstPreview, 'the first model result is published before the verifier answers')
  assert.match(firstPreview.text, /^# First title/)
  assert.match(firstPreview.text, /First summary one\. \[00:01 · Alice\]\(#s0001\)/)
  assert.match(firstPreview.text, /First summary two\. \[01:05 · Bob\]\(#s0002\)/)
  assert.ok(
    !firstPreview.text.includes('Needs review') && !firstPreview.text.includes('〔待核实'),
    'a pending verifier is not shown as a completed review with failure annotations',
  )
  assert.equal(firstPreview.writer, 'agent')
  assert.equal(engineMinutes.previewFor(meetingId), null, 'a preview is scoped by meeting directory')
  assert.equal(engineMinutes.isGenerating(), true)
  assert.equal(existsSync(join(dir, 'minutes.md')), false, 'the preview is not written as final minutes')
  assert.equal(existsSync(join(dir, 'minutes.audit.json')), false, 'the preview produces no audit')
  firstGate.release()
  const firstResult = await firstWrite
  assert.equal(firstResult.status, 'verified')
  const firstMinutes = readFileSync(join(dir, 'minutes.md'), 'utf8')
  const firstAudit = readFileSync(join(dir, 'minutes.audit.json'), 'utf8')
  assert.match(firstMinutes, /^# First title/)
  assert.equal(JSON.parse(firstAudit).status, 'verified')
  assert.equal(engineMinutes.previewFor(dir), null, 'the final write withdraws the preview')
  assert.equal(engineMinutes.isGenerating(), false)

  // Regenerating shows the new first result while the previously verified
  // document stays on disk unchanged until the new audit and minutes commit.
  draftResponse = makeDraft('Second')
  verification = 'supported'
  const secondGate = pauseVerification()
  const secondWrite = service.writeDraft({ id: meetingId, draft: draftResponse })
  await secondGate.entered
  const secondPreview = engineMinutes.previewFor(dir)
  assert.ok(secondPreview)
  assert.notEqual(secondPreview.id, firstPreview.id)
  assert.match(secondPreview.text, /^# Second title/)
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), firstMinutes, 'the old verified text is still intact')
  assert.equal(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'), firstAudit)
  secondGate.release()
  await secondWrite
  const secondMinutes = readFileSync(join(dir, 'minutes.md'), 'utf8')
  const secondAudit = readFileSync(join(dir, 'minutes.audit.json'), 'utf8')
  assert.match(secondMinutes, /^# Second title/)
  assert.notEqual(secondMinutes, firstMinutes)
  assert.equal(JSON.parse(secondAudit).status, 'verified')

  // A verifier outage withdraws the preview and keeps the last verified files.
  draftResponse = makeDraft('Failed')
  verification = 'throw'
  const failedGate = pauseVerification()
  const failedWrite = service.writeDraft({ id: meetingId, draft: draftResponse })
  await failedGate.entered
  assert.match(engineMinutes.previewFor(dir).text, /^# Failed title/)
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), secondMinutes)
  assert.equal(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'), secondAudit)
  failedGate.release()
  await assert.rejects(failedWrite, /verification model was unavailable/)
  assert.equal(engineMinutes.previewFor(dir), null, 'failure withdraws the unverified preview')
  assert.equal(engineMinutes.isGenerating(), false, 'failure still releases the generating state')
  assert.equal(
    readFileSync(join(dir, 'minutes.md'), 'utf8'),
    secondMinutes,
    'failed check never overwrites verified text',
  )
  assert.equal(
    readFileSync(join(dir, 'minutes.audit.json'), 'utf8'),
    secondAudit,
    'failed check never overwrites the verified audit',
  )

  // The automatic path publishes the first call's preview through the same
  // lifecycle before its independent check.
  draftResponse = makeDraft('Automatic')
  verification = 'supported'
  await client.api('/minutes/generating', { generating: true })
  const automaticGate = pauseVerification()
  const automaticWrite = service.generateMinutes(dir, captions, settings)
  await automaticGate.entered
  const automaticPreview = engineMinutes.previewFor(dir)
  assert.ok(automaticPreview)
  assert.equal(automaticPreview.writer, 'automatic')
  assert.match(automaticPreview.text, /^# Automatic title/)
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), secondMinutes)
  automaticGate.release()
  assert.equal(await automaticWrite, true)
  const automaticAudit = JSON.parse(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'))
  assert.equal(automaticAudit.writer, 'automatic')
  assert.match(readFileSync(join(dir, 'minutes.md'), 'utf8'), /^# Automatic title/)
  await client.api('/minutes/generated', { dir })
  await client.api('/minutes/generating', { generating: false })
  assert.equal(engineMinutes.previewFor(dir), null)
  assert.equal(engineMinutes.isGenerating(), false)

  assert.equal(generatingCalls.filter(Boolean).length, generatingCalls.length / 2)
  assert.ok(previewCalls.length >= 3)
  assert.ok(
    previewCalls.every(call => typeof call.text === 'string' && call.text.startsWith('# ')),
    'every published preview is rendered markdown, not raw model JSON',
  )

  console.log('minutes preview: transient draft, replacement, failure and automatic lifecycle passed')
} catch (error) {
  failure = error
} finally {
  service.stop()
  rmSync(root, { recursive: true, force: true })
}
if (failure) {
  console.error('minutes preview: FAILED')
  console.error(failure.stack || failure.message)
  process.exit(1)
}
