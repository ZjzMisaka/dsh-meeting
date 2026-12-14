/**
 * Structured minutes evidence: deterministic citation checks, verifier
 * rechecks, conservative repair/downgrade and generated Markdown.
 *
 *   node tools/test-minutes-verify.js
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMinutesAudit } from '../engine/meeting-files.js'
import {
  MINUTES_AUDIT_VERSION,
  applyVerification,
  buildMinutes,
  formatMinuteTime,
  inspectDraft,
  minuteSpeakerKey,
  minuteSpeakerLabel,
  textDigest,
  transcriptDigest,
} from '../lib/minutes-verify.js'

const captions = [
  {
    id: 's0001',
    t0: 2.4,
    t1: 5,
    text: 'We decided to ship on Friday.',
    lang: 'en',
    source: 'mic',
    speaker: 1,
    speakerName: 'Alice',
  },
  {
    id: 's0002',
    t0: 65.9,
    t1: 70,
    text: 'I will prepare the release notes by Monday.',
    lang: 'en',
    source: 'remote',
    speaker: 1,
    speakerName: 'Bob',
  },
  {
    id: 's0003',
    t0: 120.1,
    t1: 123,
    text: 'Maybe we should delay the launch.',
    lang: 'en',
    source: 'remote',
    speaker: 2,
  },
  {
    id: 's0004',
    t0: 180.5,
    t1: 184,
    text: 'The budget is 120 dollars.',
    lang: 'en',
    source: 'mic',
    speaker: 2,
    speakerName: 'Carol',
  },
]

const supported = (ids, reason = 'Supported by the quoted transcript.') => ({
  verdicts: ids.map(([claimId, id, quote]) => ({
    claimId,
    status: 'supported',
    reason,
    supporting: [{ id, quote }],
  })),
})

assert.equal(formatMinuteTime(0), '00:00')
assert.equal(formatMinuteTime(65.9), '01:05')
assert.equal(formatMinuteTime(3725.2), '62:05')
assert.equal(minuteSpeakerKey(captions[0]), 'mic:1')
assert.equal(minuteSpeakerLabel(captions[0]), 'Alice')
assert.equal(minuteSpeakerLabel(captions[2]), '远程端发言人2')
assert.equal(minuteSpeakerLabel({ source: 'mic', speaker: 2 }), '麦克风发言人2')
assert.equal(
  [...minuteSpeakerLabel({ source: 'mic', speaker: 2 })].length,
  [...minuteSpeakerLabel({ source: 'remote', speaker: 2 })].length,
  'microphone and remote speaker labels have the same character count',
)

const digest = transcriptDigest(captions)
assert.equal(transcriptDigest(captions.map(caption => ({ ...caption, translations: { zh: 'ignored' } }))), digest)
assert.notEqual(
  transcriptDigest(captions.map((caption, i) => (i === 0 ? { ...caption, text: 'Changed' } : caption))),
  digest,
)
assert.notEqual(
  transcriptDigest(captions.map((caption, i) => (i === 0 ? { ...caption, speakerName: 'Alicia' } : caption))),
  digest,
)
assert.notEqual(
  transcriptDigest(
    captions.map((caption, i) => (i === 0 ? { ...caption, refined: 'We agreed to ship on Friday.' } : caption)),
  ),
  digest,
  'a Whisper refinement changes the evidence revision',
)

const draft = {
  title: 'Weekly sync',
  brief: {
    paragraph: [
      {
        text: 'The team reviewed the Friday launch.',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
    ],
    topics: [],
  },
  summary: [
    {
      text: 'The team decided to ship on Friday.',
      speaker: 'mic:1',
      evidence: [{ id: '#s0001', quote: 'We decided to ship on Friday.' }],
    },
  ],
  decisions: [
    {
      text: 'The release date is Friday.',
      evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
    },
  ],
  actions: [
    {
      task: 'Prepare the release notes.',
      owner: 'Bob',
      due: 'Monday',
      speaker: 'remote:1',
      evidence: [{ id: 's0002', quote: 'I will prepare the release notes by Monday.' }],
    },
  ],
  openQuestions: [
    {
      text: 'The launch may be delayed.',
      evidence: [{ id: '[00:02](#s0003)', quote: 'Maybe we should delay the launch.' }],
    },
  ],
}

const prepared = inspectDraft(draft, captions)
assert.deepEqual(
  prepared.claims.map(claim => claim.id),
  ['c001', 'c002', 'c003', 'c004', 'c005'],
)
assert.deepEqual(
  prepared.claims.flatMap(claim => claim.issues),
  [],
  'valid draft has no structural issues',
)
assert.equal(prepared.claims[1].speakerKey, 'mic:1')
assert.equal(prepared.claims[2].evidence[0].time, '00:02')
assert.equal(prepared.claims[3].evidence[0].time, '01:05')
assert.equal(prepared.claims[3].evidence[0].speakerLabel, 'Bob')
assert.equal(prepared.claims[4].evidence[0].id, 's0003', 'an old-style Markdown citation is normalised')

const verdicts = supported([
  ['c001', 's0001', 'We decided to ship on Friday.'],
  ['c002', 's0001', 'We decided to ship on Friday.'],
  ['c003', 's0001', 'We decided to ship on Friday.'],
  ['c004', 's0002', 'I will prepare the release notes by Monday.'],
  ['c005', 's0003', 'Maybe we should delay the launch.'],
])
const verified = applyVerification(prepared, verdicts, captions)
assert.equal(verified.status, 'verified')
assert.deepEqual(verified.counts, { total: 5, verified: 5, pending: 0, repaired: 0 })
assert.ok(verified.claims.every(claim => claim.status === 'verified' && claim.evidence.length === 1))

const built = buildMinutes(
  { ...verified, title: prepared.title, language: 'en' },
  { meetingId: '20260101-000001', writer: 'automatic', captions, generatedAt: '2026-01-01T00:00:00.000Z' },
)
assert.equal(built.audit.schema, MINUTES_AUDIT_VERSION)
assert.equal(built.audit.minutesDigest, textDigest(built.markdown))
assert.equal(built.audit.transcriptDigest, digest)
assert.equal(built.audit.counts.verified, 5)
assert.match(built.markdown, /^# Weekly sync\n/)
assert.match(built.markdown, /## Brief\n\nThe team reviewed the Friday launch\. \[00:02 · Alice\]\(#s0001\)/)
assert.match(built.markdown, /## Summary\n\n- The team decided to ship on Friday\. \[00:02 · Alice\]\(#s0001\)/)
assert.match(
  built.markdown,
  /\| Decision \| Evidence \|\n\| --- \| --- \|\n\| The release date is Friday\. \| \[00:02 · Alice\]\(#s0001\) \|/,
)
assert.match(
  built.markdown,
  /\| Task \| Owner \| Due \| Evidence \|\n\| --- \| --- \| --- \| --- \|\n\| Prepare the release notes\. \| Bob \| Monday \| \[01:05 · Bob\]\(#s0002\) \|/,
)
assert.match(built.markdown, /## Open questions\n\n- The launch may be delayed\. \[02:00 · 远程端发言人2\]\(#s0003\)/)
assert.ok(!built.markdown.includes('Needs review'))

// A wrong id and a wrong quote are repaired only when the verifier supplies a
// real id and an exact excerpt that passes the same deterministic checks.
const broken = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        speaker: 'mic:1',
        evidence: [
          { id: 's9999', quote: 'invented' },
          { id: 's0001', quote: 'We decided to shop on Friday.' },
        ],
      },
    ],
  },
  captions,
)
assert.deepEqual(
  broken.claims[0].issues.map(issue => issue.code),
  ['citation-missing', 'quote-mismatch'],
)
const repaired = applyVerification(broken, supported([['c001', 's0001', 'We decided to ship on Friday.']]), captions)
assert.equal(repaired.status, 'verified')
assert.equal(repaired.counts.repaired, 1)
assert.deepEqual(repaired.claims[0].repairs, ['citation-repair', 'evidence-changed'])
assert.equal(repaired.claims[0].evidence[0].time, '00:02')

// A nonexistent id or a stale Markdown link label is rebuilt deterministically
// only when the exact quote identifies one caption unambiguously. The verifier
// still has to establish that the rebuilt citation supports the claim.
const rebuilt = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        evidence: [{ id: '[99:99](#s9999)', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  captions,
)
assert.equal(rebuilt.claims[0].evidence[0].id, 's0001')
assert.equal(rebuilt.claims[0].evidence[0].time, '00:02')
assert.ok(rebuilt.claims[0].issues.some(issue => issue.code === 'citation-rebuilt'))
const rebuiltOutcome = applyVerification(
  rebuilt,
  supported([['c001', 's0001', 'We decided to ship on Friday.']]),
  captions,
)
assert.equal(rebuiltOutcome.status, 'verified')
assert.equal(rebuiltOutcome.counts.repaired, 1)
const repeatedQuote = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        evidence: [{ id: 's9999', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  [...captions, { ...captions[0], id: 's0005' }],
)
assert.equal(repeatedQuote.claims[0].evidence.length, 0, 'a quote found in two captions is never guessed')
assert.ok(!repeatedQuote.claims[0].issues.some(issue => issue.code === 'citation-rebuilt'))

// A verifier cannot certify a missing id or a quote it paraphrased.
const badSupport = inspectDraft(
  {
    summary: [
      { text: 'The team decided to ship on Friday.', evidence: [{ id: 's0001', quote: 'We decided to ship.' }] },
    ],
  },
  captions,
)
for (const [id, quote] of [
  ['s9999', 'We decided to ship on Friday.'],
  ['s0001', 'The team decided to ship on Friday.'],
]) {
  const outcome = applyVerification(badSupport, supported([['c001', id, quote]]), captions)
  assert.equal(outcome.status, 'review')
  assert.equal(outcome.claims[0].status, 'pending')
  assert.ok(
    outcome.claims[0].issues.some(issue => ['support-citation-invalid', 'support-quote-invalid'].includes(issue.code)),
  )
}

// Partial/unsupported/unclear verdicts are downgraded as a whole. The text is
// visible in a separate review section without a generated link.
const mixed = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
      { text: 'The budget is approved.', evidence: [{ id: 's0004', quote: 'The budget is 120 dollars.' }] },
    ],
  },
  captions,
)
const partial = applyVerification(
  mixed,
  {
    verdicts: [
      {
        claimId: 'c001',
        status: 'supported',
        reason: 'Directly stated.',
        supporting: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
      {
        claimId: 'c002',
        status: 'partial',
        reason: 'A budget is mentioned, but not approved.',
        supporting: [{ id: 's0004', quote: 'The budget is 120 dollars.' }],
      },
    ],
  },
  captions,
)
assert.equal(partial.status, 'partial')
assert.equal(partial.counts.pending, 1)
assert.ok(partial.claims[1].issues.some(issue => issue.code === 'partially-supported'))
assert.ok(!partial.claims[1].repairs.length)
const partialMd = buildMinutes(
  { ...partial, title: 'Mixed', language: 'en' },
  { meetingId: '20260101-000002', writer: 'automatic', captions },
).markdown
const reviewAt = partialMd.indexOf('## Needs review')
assert.ok(reviewAt > 0)
assert.ok(!partialMd.slice(0, reviewAt).includes('The budget is approved.'))
assert.ok(partialMd.slice(reviewAt).includes('The budget is approved.'))
assert.ok(!partialMd.slice(reviewAt).includes('](#s0004)'), 'pending claims never get generated links')

// Speaker equality is checked against canonical keys, including when valid
// evidence is replaced. A changed attribution may be repaired; an unresolvable
// or finally mismatching attribution may not.
const wrongSpeaker = inspectDraft(
  {
    summary: [
      {
        text: 'Alice decided to delay.',
        speaker: 'mic:1',
        evidence: [{ id: 's0003', quote: 'Maybe we should delay the launch.' }],
      },
    ],
  },
  captions,
)
assert.ok(wrongSpeaker.claims[0].issues.some(issue => issue.code === 'speaker-mismatch'))
assert.equal(
  applyVerification(wrongSpeaker, supported([['c001', 's0003', 'Maybe we should delay the launch.']]), captions).status,
  'review',
)
assert.equal(
  applyVerification(wrongSpeaker, supported([['c001', 's0001', 'We decided to ship on Friday.']]), captions).status,
  'verified',
  'a replacement passage from the declared speaker resolves the old citation mismatch',
)
const unknownSpeaker = inspectDraft(
  {
    summary: [
      {
        text: 'Someone decided to ship.',
        speaker: 'Ghost',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  captions,
)
assert.ok(unknownSpeaker.claims[0].issues.some(issue => issue.code === 'speaker-unresolved'))
assert.equal(
  applyVerification(unknownSpeaker, supported([['c001', 's0001', 'We decided to ship on Friday.']]), captions).status,
  'review',
)
const aliasSpeaker = inspectDraft(
  {
    summary: [claim('The team decided to ship on Friday.', 'Bob', 's0001', 'We decided to ship on Friday.')],
  },
  captions,
)
assert.ok(aliasSpeaker.claims[0].issues.some(issue => issue.code === 'speaker-mismatch'))

// Three different speakers with the same display name keep the alias in
// conflict. Previously the third key replaced the null conflict marker, so a
// draft could name that speaker and be credited to the third key by number.
const sameNameCaptions = [
  { id: 's0101', t0: 0, t1: 1, text: 'First line.', source: 'mic', speaker: 1, speakerName: 'Alex' },
  { id: 's0102', t0: 2, t1: 3, text: 'Second line.', source: 'mic', speaker: 2, speakerName: 'Alex' },
  { id: 's0103', t0: 4, t1: 5, text: 'Third line.', source: 'remote', speaker: 1, speakerName: 'Alex' },
]
const aliasConflict = inspectDraft(
  {
    summary: [
      {
        text: 'Third line.',
        speaker: 'Alex',
        evidence: [{ id: 's0103', quote: 'Third line.' }],
      },
    ],
  },
  sameNameCaptions,
)
assert.ok(
  aliasConflict.claims[0].issues.some(issue => issue.code === 'speaker-unresolved'),
  'an alias shared by three speakers resolves to none of them',
)
assert.equal(
  applyVerification(aliasConflict, supported([['c001', 's0103', 'Third line.']]), sameNameCaptions).status,
  'review',
)

function claim(
  text = 'The team decided to ship on Friday.',
  speaker = 'Bob',
  id = 's0001',
  quote = 'We decided to ship on Friday.',
) {
  return { text, speaker, evidence: [{ id, quote }] }
}

// A duplicated caption id is ambiguous and can never be used as evidence.
const duplicates = [...captions, { ...captions[0], text: 'Another identical id.' }]
const ambiguous = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  duplicates,
)
assert.ok(ambiguous.claims[0].issues.some(issue => issue.code === 'citation-ambiguous'))
assert.equal(
  applyVerification(ambiguous, supported([['c001', 's0001', 'We decided to ship on Friday.']]), duplicates).status,
  'review',
)

// A failed or malformed verifier call never promotes anything.
assert.equal(applyVerification(prepared, null, captions, { unavailable: true }).status, 'review')
assert.ok(
  applyVerification(prepared, null, captions, { unavailable: true }).claims.every(claim => claim.status === 'pending'),
)
assert.equal(applyVerification(mixed, { verdicts: [] }, captions).status, 'review')

// Model text cannot create links, HTML, emphasis or extra table columns.
const unsafe = inspectDraft(
  {
    title: 'Title [x](#s0001)',
    summary: [
      {
        text: 'Report [00:02](#s0001) <b>bold</b> | pipe',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  captions,
)
const unsafeResult = applyVerification(
  unsafe,
  supported([['c001', 's0001', 'We decided to ship on Friday.']]),
  captions,
)
const unsafeMd = buildMinutes(
  { ...unsafeResult, title: unsafe.title, language: 'en' },
  { meetingId: '20260101-000003', writer: 'agent', captions },
).markdown
assert.ok(!unsafeMd.includes('<b>bold</b>'))
assert.ok(!unsafeMd.includes('[00:02](#s0001) <b>'))
assert.ok(unsafeMd.includes('Report ［00:02］（#s0001） ‹b›bold‹/b› ｜ pipe'))
assert.equal((unsafeMd.match(/\]\(#s0001\)/g) ?? []).length, 1, 'only the generated citation is a link')

// Localized fixed headings and an all-pending review document.
const zh = buildMinutes(
  { ...verified, title: prepared.title, language: 'zh' },
  { meetingId: '20260101-000004', writer: 'automatic', captions },
).markdown
assert.match(zh, /## 概要/)
assert.match(zh, /## 摘要/)
assert.match(zh, /## 决定/)
assert.match(zh, /## 行动项/)
assert.match(zh, /## 待确认/)
const ja = buildMinutes(
  { ...verified, title: prepared.title, language: 'ja' },
  { meetingId: '20260101-000005', writer: 'automatic', captions },
).markdown
assert.match(ja, /## 要約/)
const allPending = applyVerification(broken, null, captions, { unavailable: true })
const reviewMd = buildMinutes(
  { ...allPending, title: 'No support', language: 'en' },
  { meetingId: '20260101-000006', writer: 'automatic', captions },
).markdown
assert.match(reviewMd, /No item passed verification\./)
assert.ok(!reviewMd.includes('](#'), 'a review-only document contains no links')

// The engine accepts the audit only for the exact Markdown and evidence it
// describes. This is the guard against torn/two-file writes and renames.
const dir = mkdtempSync(join(tmpdir(), 'dsh-minutes-audit-'))
try {
  writeFileSync(join(dir, 'minutes.md'), built.markdown)
  writeFileSync(join(dir, 'minutes.audit.json'), JSON.stringify(built.audit))
  const current = readMinutesAudit(dir, { minutes: built.markdown, captions })
  assert.equal(current.status, 'verified')
  assert.equal(current.stale, false)
  assert.deepEqual(current.staleReasons, [])
  assert.equal(readMinutesAudit(dir, { minutes: null, captions }), null, 'an orphan audit is not a verified document')
  assert.equal(readMinutesAudit(dir, { minutes: `${built.markdown}\nedited`, captions }).stale, true)
  assert.equal(
    readMinutesAudit(dir, {
      minutes: built.markdown,
      captions: captions.map((caption, i) => (i === 0 ? { ...caption, speakerName: 'Renamed' } : caption)),
    }).stale,
    true,
  )
  assert.equal(
    readMinutesAudit(dir, { minutes: built.markdown, captions: [{ ...captions[0], translations: {} }] }).stale,
    true,
  )
  writeFileSync(join(dir, 'minutes.audit.json'), '{broken')
  assert.equal(readMinutesAudit(dir, { minutes: built.markdown, captions }), null)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('minutes verify: all assertions passed')
