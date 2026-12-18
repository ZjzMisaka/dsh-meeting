/**
 * Where the host writes minutes: a manual request for a re-cut must land in
 * `<original>/recut/minutes.md`, never in the original's own minutes file. A
 * manual request without a target must write nothing rather than fall back to
 * the current meeting.
 *
 *   node tools/test-minutes-target.js
 *
 * The engine and the model are faked; the timer and the file writes are real.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMinutes } from '../host/minutes.js'

const originalId = '20260101-000000'
const recutId = `${originalId}/recut`
const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-minutes-'))
const originalDir = join(root, 'meetings', originalId)
const recutDir = join(originalDir, 'recut')
mkdirSync(recutDir, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (predicate, timeoutMs) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await sleep(100)
  }
  return false
}

const state = {
  status: 'idle',
  dir: originalDir,
  captions: [],
  minutesRequest: 1,
  minutesRequestDir: recutDir,
  minutesGenerating: false,
  diarizing: false,
  refining: false,
}
const prompts = []
const generated = []
const detailIds = []
let correcting = true

const client = {
  status: async () => state,
  getJson: async path => {
    if (path === '/settings') return { autoMinutes: false, minutesLanguage: 'auto' }
    if (path === '/minutes') return { minutes: '' }
    if (path.startsWith('/meetings/')) {
      const id = decodeURIComponent(path.slice('/meetings/'.length))
      detailIds.push(id)
      return {
        captions: [
          { id: 's0001', seq: 1, t0: 0, t1: 1, text: 'RECUT ONE', lang: 'en' },
          {
            id: 's0002',
            seq: 2,
            t0: 1,
            t1: 2,
            text: 'RECUT TWO',
            lang: 'en',
            ai: { text: 'RECUT TWO FIXED', changed: true },
          },
        ],
      }
    }
    throw new Error(`unexpected GET ${path}`)
  },
  api: async (path, body) => {
    if (path === '/minutes/generating') state.minutesGenerating = body?.generating === true
    if (path === '/minutes/generated') {
      generated.push(body ?? {})
      state.minutesRequestDir = null
      state.minutesGenerating = false
    }
    return { ok: true }
  },
}
const llm = {
  askJson: async (prompt, _model, options) => {
    prompts.push(prompt)
    if (options.label === 'minutes-verify') {
      return {
        verdicts: [
          {
            claimId: 'c001',
            status: 'supported',
            reason: 'The first caption says this.',
            supporting: [{ id: 's0001', quote: 'RECUT ONE' }],
          },
          {
            claimId: 'c002',
            status: 'supported',
            reason: 'The second caption says this.',
            correction: 'reasonable',
            correctionReason: 'The corrected wording fits the context.',
            supporting: [{ id: 's0002', quote: 'RECUT TWO', correctedQuote: 'RECUT TWO FIXED' }],
          },
        ],
      }
    }
    return {
      title: 'Recut minutes',
      brief: { paragraph: [], topics: [] },
      summary: [
        { text: 'RECUT ONE', evidence: [{ id: 's0001', quote: 'RECUT ONE' }] },
        {
          text: 'RECUT TWO FIXED',
          evidence: [{ id: 's0002', quote: 'RECUT TWO', correctedQuote: 'RECUT TWO FIXED' }],
        },
      ],
      decisions: [],
      actions: [],
      openQuestions: [],
    }
  },
}
const service = createMinutes({
  client,
  llm,
  lifecycle: { disposed: false },
  log: () => {},
  logThrottled: () => {},
  paths: { meetings: join(root, 'meetings') },
  isCorrecting: () => correcting,
})

let failure = null
try {
  service.start()
  await sleep(4500)
  assert.equal(
    existsSync(join(recutDir, 'minutes.md')),
    false,
    'minutes wait for an in-flight live AI revision before freezing their evidence snapshot',
  )
  assert.equal(state.minutesGenerating, false, 'a waiting manual request is not consumed')
  correcting = false
  assert.ok(await waitFor(() => existsSync(join(recutDir, 'minutes.md')), 10000), 'the re-cut minutes file is written')
  const written = readFileSync(join(recutDir, 'minutes.md'), 'utf8')
  assert.match(written, /# Recut minutes/)
  assert.match(written, /- RECUT ONE \[00:00\]\(#s0001\)/)
  assert.match(written, /- RECUT TWO FIXED \[00:01\]\(#s0002\)/)
  assert.ok(existsSync(join(recutDir, 'minutes.audit.json')), 'the audit is written beside the minutes')
  const audit = JSON.parse(readFileSync(join(recutDir, 'minutes.audit.json'), 'utf8'))
  assert.equal(audit.status, 'verified')
  assert.equal(audit.writer, 'automatic')
  assert.equal(audit.meetingId, recutId)
  assert.deepEqual(audit.counts, { total: 2, verified: 2, pending: 0, repaired: 0 })
  assert.ok(!existsSync(join(originalDir, 'minutes.md')), 'the original minutes file is untouched')
  assert.ok(detailIds.includes(recutId), `the host read the re-cut transcript (${detailIds.join(', ')})`)
  assert.ok(
    prompts.some(prompt => prompt.includes('RECUT ONE')),
    'the prompt uses the re-cut transcript',
  )
  assert.ok(
    prompts.some(prompt => prompt.includes('RAW: RECUT TWO') && prompt.includes('AI-CORRECTED: RECUT TWO FIXED')),
    'the minutes generator receives both raw and corrected text together',
  )
  assert.ok(
    prompts.some(prompt => prompt.includes('independent fact checker') && prompt.includes('RECUT TWO')),
    'a separate verifier call reads the same re-cut transcript',
  )
  assert.ok(
    prompts.some(prompt => prompt.includes('Do not assume RAW is semantically correct')),
    'the verifier is told neither raw nor corrected text is automatically true',
  )
  assert.equal(audit.claims[1].evidence[0].quote, 'RECUT TWO')
  assert.equal(audit.claims[1].evidence[0].correctedQuote, 'RECUT TWO FIXED')
  assert.equal(audit.claims[1].verdict.correction, 'reasonable')
  assert.equal(audit.correctionsDigest !== undefined, true)

  // The engine can restart without the host: its request counter starts over at
  // 1 (the value the host already consumed). The target directory must still
  // decide that this is a manual request.
  rmSync(join(recutDir, 'minutes.md'), { force: true })
  state.minutesRequest = 1
  state.minutesRequestDir = recutDir
  assert.ok(
    await waitFor(() => existsSync(join(recutDir, 'minutes.md')), 10000),
    'a manual request after an engine restart is still manual',
  )
  assert.ok(!existsSync(join(originalDir, 'minutes.md')), 'the restart case does not touch the original')

  // A manual request with no target must not fall back to the current meeting.
  rmSync(join(recutDir, 'minutes.md'), { force: true })
  state.minutesRequest += 1
  state.minutesRequestDir = null
  await sleep(4600)
  assert.ok(!existsSync(join(originalDir, 'minutes.md')), 'a targetless request writes nothing')
  assert.ok(
    generated.some(body => body.error === 'no-target'),
    'the targetless request is answered as an error',
  )

  console.log('minutes target: all assertions passed')
} catch (error) {
  failure = error
} finally {
  service.stop()
  rmSync(root, { recursive: true, force: true })
}
if (failure) {
  console.error('minutes target: FAILED')
  console.error(failure.message)
  process.exit(1)
}
process.exit(0)
