/**
 * The agent-facing verified writer: it must resolve the requested meeting,
 * validate and independently verify the supplied draft, write both files into
 * that meeting and never certify an unavailable verifier.
 *
 *   node tools/test-minutes-write.js
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMinutes } from '../host/minutes.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-minutes-write-'))
const meetingId = '20260101-030000'
const recutId = `${meetingId}/recut`
const dir = join(root, 'meetings', meetingId)
const recutDir = join(dir, 'recut')
mkdirSync(recutDir, { recursive: true })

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
    t0: 61,
    t1: 66,
    text: 'Bob will send the notes tomorrow.',
    lang: 'en',
    source: 'remote',
    speaker: 1,
    speakerName: 'Bob',
  },
]
const state = { dir, status: 'idle' }
const generatingCalls = []
const settings = { minutesLanguage: 'auto', minutesModel: 'auto', minutesEffort: 'auto' }
const client = {
  status: async () => state,
  getJson: async path => {
    if (path === '/settings') return settings
    const id = decodeURIComponent(path.slice('/meetings/'.length))
    if (id === meetingId || id === recutId) return { captions, minutes: '' }
    throw new Error(`no such meeting: ${id}`)
  },
  api: async (path, body) => {
    if (path === '/minutes/generating') generatingCalls.push(body?.generating === true)
    return { ok: true }
  },
}
let behaviour = 'supported'
let verifyCalls = 0
const llm = {
  askJson: async (prompt, _model, options) => {
    if (options.label !== 'minutes-verify') throw new Error('writeDraft must not ask the generator again')
    verifyCalls += 1
    if (behaviour === 'throw') throw new Error('provider unavailable')
    if (behaviour === 'empty') return { verdicts: [] }
    if (behaviour === 'partial') {
      return {
        verdicts: [
          {
            claimId: 'c001',
            status: 'supported',
            reason: 'Stated directly.',
            supporting: [{ id: 's0001', quote: 'We decided to launch on Friday.' }],
          },
          {
            claimId: 'c002',
            status: 'partial',
            reason: 'The transcript names no date.',
            supporting: [{ id: 's0002', quote: 'Bob will send the notes tomorrow.' }],
          },
        ],
      }
    }
    return {
      verdicts: [
        {
          claimId: 'c001',
          status: 'supported',
          reason: 'Stated directly.',
          supporting: [{ id: 's0001', quote: 'We decided to launch on Friday.' }],
        },
        {
          claimId: 'c002',
          status: 'supported',
          reason: 'Stated directly.',
          supporting: [{ id: 's0002', quote: 'Bob will send the notes tomorrow.' }],
        },
      ],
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
})

const draft = {
  title: 'Launch sync',
  brief: { paragraph: [], topics: [] },
  summary: [
    {
      text: 'The team decided to launch on Friday.',
      evidence: [{ id: 's0001', quote: 'We decided to launch on Friday.' }],
    },
  ],
  decisions: [],
  actions: [
    {
      task: 'Send the notes.',
      owner: 'Bob',
      due: 'tomorrow',
      evidence: [{ id: 's0002', quote: 'Bob will send the notes tomorrow.' }],
    },
  ],
  openQuestions: [],
}

try {
  // Omitting the id writes to the current meeting from /state.
  const verified = await service.writeDraft({ draft })
  assert.equal(verified.id, meetingId)
  assert.equal(verified.status, 'verified')
  assert.deepEqual(verified.counts, { total: 2, verified: 2, pending: 0, repaired: 0 })
  assert.equal(verifyCalls, 1)
  assert.match(readFileSync(join(dir, 'minutes.md'), 'utf8'), /\[00:01 · Alice\]\(#s0001\)/)
  assert.match(readFileSync(join(dir, 'minutes.md'), 'utf8'), /\[01:01 · Bob\]\(#s0002\)/)
  const audit = JSON.parse(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'))
  assert.equal(audit.writer, 'agent')
  assert.equal(audit.meetingId, meetingId)
  assert.equal(audit.status, 'verified')

  // A saved re-cut is addressed as its own meeting and gets its own files.
  const recut = await service.writeDraft({ id: recutId, draft })
  assert.equal(recut.id, recutId)
  assert.equal(recut.audit.meetingId, recutId)
  assert.ok(existsSync(join(recutDir, 'minutes.md')))
  assert.ok(existsSync(join(recutDir, 'minutes.audit.json')))
  assert.notEqual(
    JSON.parse(readFileSync(join(recutDir, 'minutes.audit.json'), 'utf8')).meetingId,
    JSON.parse(readFileSync(join(dir, 'minutes.audit.json'), 'utf8')).meetingId,
  )

  // Partial verdicts stay in their original sections with an inline annotation.
  // The pending action still links to the caption for listening back.
  behaviour = 'partial'
  const partial = await service.writeDraft({ id: meetingId, draft })
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.counts, { total: 2, verified: 1, pending: 1, repaired: 0 })
  const partialMd = readFileSync(join(dir, 'minutes.md'), 'utf8')
  assert.ok(!partialMd.includes('## Needs review'), 'the separate pending section is gone')
  assert.match(partialMd, /## Summary\n\n- The team decided to launch on Friday\. \[00:01 · Alice\]\(#s0001\)/)
  assert.match(
    partialMd,
    /## Action items\n\n\| Task \| Owner \| Due \| Evidence \|\n\| --- \| --- \| --- \| --- \|\n\| Send the notes\. \| Bob \| tomorrow \| \[01:01 · Bob\]\(#s0002\) 〔Needs review: The transcript names no date\.〕 \|/,
    'the pending action remains in its table with an audio link and annotation',
  )
  assert.equal((partialMd.match(/Send the notes\./g) ?? []).length, 1, 'the pending action is not duplicated')

  // A verifier outage is a downgrade, never a green check.
  behaviour = 'throw'
  const mdBeforeOutage = readFileSync(join(dir, 'minutes.md'), 'utf8')
  const auditBeforeOutage = readFileSync(join(dir, 'minutes.audit.json'), 'utf8')
  await assert.rejects(
    service.writeDraft({ id: meetingId, draft }),
    /verification model was unavailable/,
    'an unavailable verifier must not write an all-pending draft over verified minutes',
  )
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), mdBeforeOutage)
  assert.equal(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'), auditBeforeOutage)

  // A parseable reply with no usable verdicts is also an outage, not a reason
  // to replace verified minutes with an all-pending document.
  behaviour = 'empty'
  await assert.rejects(service.writeDraft({ id: meetingId, draft }), /no usable verdicts/)
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), mdBeforeOutage)
  assert.equal(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'), auditBeforeOutage)

  // The tool write publishes the same generating flag as the page button for the
  // whole verification wait, and clears it on success and on failure.
  const supportedCalls = generatingCalls.filter(value => value).length
  assert.ok(supportedCalls >= 2, 'verified tool writes mark and clear minutesGenerating')
  assert.equal(generatingCalls.at(-1), false, 'a failed verifier still clears minutesGenerating')
  assert.equal(generatingCalls.filter(value => value).length, generatingCalls.length / 2)

  // A bad target or an empty draft writes nothing.
  const before = readFileSync(join(dir, 'minutes.md'), 'utf8')
  await assert.rejects(service.writeDraft({ id: '../outside', draft }), /bad meeting id/)
  await assert.rejects(service.writeDraft({ id: '20260101-999999', draft }), /no such meeting|not found|failed/i)
  await assert.rejects(service.writeDraft({ id: meetingId, draft: { title: 'empty' } }), /no claims/)
  assert.equal(readFileSync(join(dir, 'minutes.md'), 'utf8'), before)

  // A write is single-flight with the automatic tick; a concurrent tool call
  // cannot interleave two drafts.
  let release
  const waiting = new Promise(resolve => {
    release = resolve
  })
  behaviour = 'supported'
  const slowLlm = {
    askJson: async () => {
      await waiting
      return {
        verdicts: [
          {
            claimId: 'c001',
            status: 'supported',
            reason: 'Stated directly.',
            supporting: [{ id: 's0001', quote: 'We decided to launch on Friday.' }],
          },
          {
            claimId: 'c002',
            status: 'supported',
            reason: 'Stated directly.',
            supporting: [{ id: 's0002', quote: 'Bob will send the notes tomorrow.' }],
          },
        ],
      }
    },
  }
  const slow = createMinutes({
    client,
    llm: slowLlm,
    lifecycle: { disposed: false },
    log: () => {},
    logThrottled: () => {},
    paths: { meetings: join(root, 'meetings') },
  })
  const first = slow.writeDraft({ id: meetingId, draft })
  await assert.rejects(slow.writeDraft({ id: meetingId, draft }), /already being generated/)
  release()
  assert.equal((await first).status, 'verified')

  console.log('minutes write: all assertions passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
