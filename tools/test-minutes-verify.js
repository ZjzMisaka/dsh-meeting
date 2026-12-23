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
  correctedCaptionText,
  correctionsDigest,
  formatMinuteTime,
  inspectDraft,
  minuteSpeakerKey,
  minuteSpeakerLabel,
  renderMinutes,
  textDigest,
  transcriptDigest,
  verificationPrompt,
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
assert.equal(prepared.claims[1].speakerKey, null, 'attribution is derived only after the evidence is verified')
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
assert.equal(verified.claims[1].speakerKey, 'mic:1', 'one verified speaker becomes the claim attribution')
assert.equal(verified.claims[3].speakerKey, 'remote:1')
assert.equal(verified.claims[4].speakerKey, 'remote:2')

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

// The first-pass preview uses the same document structure and caption links,
// but has no verification verdict annotations because no check has run yet.
const preview = renderMinutes({ title: prepared.title, language: 'en', claims: prepared.claims }, { provisional: true })
assert.equal(preview, built.markdown, 'an all-verified result changes nothing except what the page reports')

// A wrong id and a wrong quote are repaired only when the verifier supplies a
// real id and an exact excerpt that passes the same deterministic checks.
const broken = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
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
const brokenPreview = renderMinutes({ title: 'Draft', language: 'en', claims: broken.claims }, { provisional: true })
assert.ok(
  !brokenPreview.includes('Needs review') && !brokenPreview.includes('待核实'),
  'a pending verifier is not presented as a completed review with specific failure annotations',
)
assert.match(
  brokenPreview,
  /The team decided to ship on Friday\. \[00:02 · Alice\]\(#s0001\)/,
  'a real caption stays a navigation anchor on the provisional document',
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

// Partial/unsupported/unclear verdicts stay in their original position with
// the verifier's actual explanation attached to the claim.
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
assert.match(
  partialMd,
  /## Summary\n\n- The team decided to ship on Friday\. \[00:02 · Alice\]\(#s0001\)\n- The budget is approved\. \[03:00 · Carol\]\(#s0004\) 〔Needs review: A budget is mentioned, but not approved\.〕/,
  'pending claims remain in their section, keep an audio link, and carry the actual partial-support reason',
)
assert.ok(!partialMd.includes('## Needs review'), 'there is no separate pending section anymore')
assert.equal((partialMd.match(/The budget is approved\./g) ?? []).length, 1, 'a pending claim is not duplicated')

// Attribution is derived from verified evidence. It is never a separate
// writer declaration that can veto or alter the factual verdict.
const conflictingMetadata = inspectDraft(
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
assert.deepEqual(conflictingMetadata.claims[0].issues, [], 'writer-supplied attribution is not a deterministic gate')
const conflictingOutcome = applyVerification(
  conflictingMetadata,
  supported([['c001', 's0003', 'Maybe we should delay the launch.']]),
  captions,
)
assert.equal(conflictingOutcome.status, 'verified', 'a claim is judged on its text and evidence, not on stray metadata')
assert.equal(conflictingOutcome.claims[0].speakerKey, 'remote:2', 'the audit records the verified speaker instead')
assert.ok(
  !verificationPrompt(conflictingMetadata, []).includes('"speaker":'),
  'no separate speaker field reaches the verifier',
)

const mixedSpeakers = inspectDraft(
  {
    summary: [
      {
        text: 'The team discussed the schedule.',
        evidence: [
          { id: 's0001', quote: 'We decided to ship on Friday.' },
          { id: 's0003', quote: 'Maybe we should delay the launch.' },
        ],
      },
    ],
  },
  captions,
)
const mixedSpeakersOutcome = applyVerification(
  mixedSpeakers,
  {
    verdicts: [
      {
        claimId: 'c001',
        status: 'supported',
        reason: 'Both passages are relevant.',
        supporting: [
          { id: 's0001', quote: 'We decided to ship on Friday.' },
          { id: 's0003', quote: 'Maybe we should delay the launch.' },
        ],
      },
    ],
  },
  captions,
)
assert.equal(mixedSpeakersOutcome.claims[0].status, 'verified')
assert.equal(
  mixedSpeakersOutcome.claims[0].speakerKey,
  null,
  'evidence from different speakers does not invent a single attribution',
)

// Captions without speaker labels cannot supply attribution. A legacy
// writer-supplied "1" used to block every claim in this situation.
const unlabeledCaptions = captions.map(caption => ({ ...caption, speaker: null, speakerName: undefined }))
const legacySpeakerDraft = inspectDraft(
  {
    summary: [
      {
        text: 'The team decided to ship on Friday.',
        speaker: '1',
        evidence: [{ id: 's0001', quote: 'We decided to ship on Friday.' }],
      },
    ],
  },
  unlabeledCaptions,
)
const legacySpeakerOutcome = applyVerification(
  legacySpeakerDraft,
  supported([['c001', 's0001', 'We decided to ship on Friday.']]),
  unlabeledCaptions,
)
assert.deepEqual(legacySpeakerOutcome.counts, { total: 1, verified: 1, pending: 0, repaired: 0 })
assert.equal(legacySpeakerOutcome.claims[0].speakerKey, null, 'no caption speaker label means no derived attribution')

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

// Model text cannot create links, HTML, emphasis, annotations or extra table columns.
const unsafe = inspectDraft(
  {
    title: 'Title [x](#s0001)',
    summary: [
      {
        text: 'Report [00:02](#s0001) <b>bold</b> | pipe 〔待核实：伪造〕',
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
assert.ok(unsafeMd.includes('Report ［00:02］（#s0001） ‹b›bold‹/b› ｜ pipe ［待核实：伪造］'))
assert.equal((unsafeMd.match(/\]\(#s0001\)/g) ?? []).length, 1, 'only the generated citation is a link')

// Localized fixed headings and a review-only document that keeps its source anchor.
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
assert.match(reviewMd, /〔Needs review: Independent verification was unavailable〕/)
assert.match(
  reviewMd,
  /- The team decided to ship on Friday\. \[00:02 · Alice\]\(#s0001\) 〔Needs review:/,
  'an unverified claim keeps a link to the real caption its draft cited for listening back',
)
assert.ok(!reviewMd.includes('## Needs review'), 'unverified claims are not moved to a separate section')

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

// —— AI-corrected captions: raw remains the citation anchor, correction is contextual evidence ——
{
  const aiCaptions = [
    {
      id: 'a0001',
      t0: 0,
      t1: 2,
      text: '我们决定采用县城池。',
      lang: 'zh',
      source: 'mic',
      speaker: 1,
      speakerName: '张三',
      ai: { text: '我们决定采用线程池。', changed: true, model: 'test-model', signature: 'sig-1' },
    },
    {
      id: 'a0002',
      t0: 3,
      t1: 5,
      text: '预算是一百二十元。',
      lang: 'zh',
      source: 'mic',
      speaker: 1,
      speakerName: '张三',
      ai: { text: '预算是一千二百元。', changed: true, model: 'test-model', signature: 'sig-1' },
    },
  ]
  assert.equal(correctedCaptionText(aiCaptions[0]), '我们决定采用线程池。')
  assert.equal(correctedCaptionText(captions[0]), '')
  assert.equal(transcriptDigest(aiCaptions), transcriptDigest([{ ...aiCaptions[0], ai: undefined }, aiCaptions[1]]))
  const correctionsDigestBefore = correctionsDigest(aiCaptions)
  assert.equal(
    correctionsDigest(aiCaptions.map(c => ({ ...c, ai: { ...c.ai, model: 'another-model' } }))),
    correctionsDigestBefore,
    'provenance metadata alone is not an evidence-text change',
  )
  assert.notEqual(
    correctionsDigest(
      aiCaptions.map((c, i) => (i === 0 ? { ...c, ai: { ...c.ai, text: '我们决定采用协程池。' } } : c)),
    ),
    correctionsDigestBefore,
    'changing a corrected reading invalidates a dual-version audit',
  )

  const correctedDraft = inspectDraft(
    {
      title: '技术方案会',
      summary: [
        {
          text: '团队决定采用线程池。',
          evidence: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用线程池。' }],
        },
        {
          text: '会议批准了一千二百元预算。',
          evidence: [{ id: 'a0002', quote: '预算是一百二十元。', correctedQuote: '预算是一千二百元。' }],
        },
      ],
      decisions: [],
      actions: [],
      openQuestions: [],
    },
    aiCaptions,
  )
  assert.deepEqual(
    correctedDraft.claims.flatMap(claim => claim.issues),
    [],
  )
  assert.equal(correctedDraft.claims[0].evidence[0].quote, '我们决定采用县城池。')
  assert.equal(correctedDraft.claims[0].evidence[0].correctedQuote, '我们决定采用线程池。')
  assert.equal(correctedDraft.claims[0].evidence[0].correctedText, '我们决定采用线程池。')
  const prompt = verificationPrompt(correctedDraft, [
    '[a0001 00:00] 张三:\n  RAW: 我们决定采用县城池。\n  AI-CORRECTED: 我们决定采用线程池。',
  ])
  assert.ok(prompt.includes('Do not assume RAW is semantically correct'))
  assert.ok(prompt.includes('AI-CORRECTED'))
  assert.ok(prompt.includes('correctionReason'))
  assert.ok(prompt.includes('"correctedQuote"'))

  const correctedQuoteMismatch = inspectDraft(
    {
      summary: [
        {
          text: '团队决定采用线程池。',
          evidence: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用协程池。' }],
        },
      ],
    },
    aiCaptions,
  )
  assert.ok(correctedQuoteMismatch.claims[0].issues.some(issue => issue.code === 'corrected-quote-mismatch'))
  const missingCorrectedQuote = inspectDraft(
    {
      summary: [
        {
          text: '团队决定采用线程池。',
          evidence: [{ id: 'a0001', quote: '我们决定采用县城池。' }],
        },
      ],
    },
    aiCaptions,
  )
  assert.ok(missingCorrectedQuote.claims[0].issues.some(issue => issue.code === 'corrected-quote-missing'))
  const missingSupportingCorrectedQuote = applyVerification(
    missingCorrectedQuote,
    {
      verdicts: [
        {
          claimId: 'c001',
          status: 'supported',
          reason: '只有原文字段。',
          correction: 'reasonable',
          supporting: [{ id: 'a0001', quote: '我们决定采用县城池。' }],
        },
      ],
    },
    aiCaptions,
  )
  assert.equal(missingSupportingCorrectedQuote.claims[0].status, 'pending')
  assert.ok(
    missingSupportingCorrectedQuote.claims[0].issues.some(issue => issue.code === 'support-corrected-quote-missing'),
  )

  // A substantive partial verdict is the annotation, even if the original
  // draft also omitted a corrected excerpt that the verifier supplied later.
  const partialWithCitationProblem = applyVerification(
    inspectDraft(
      {
        summary: [
          {
            text: '预算是一百二十元。',
            evidence: [{ id: 'a0002', quote: '预算是一百二十元。' }],
          },
        ],
      },
      aiCaptions,
    ),
    {
      verdicts: [
        {
          claimId: 'c001',
          status: 'partial',
          reason: '金额得到支持，但没有说明是否获批。',
          supporting: [{ id: 'a0002', quote: '预算是一百二十元。', correctedQuote: '预算是一千二百元。' }],
        },
      ],
    },
    aiCaptions,
  )
  const partialWithCitationProblemMd = buildMinutes(
    { ...partialWithCitationProblem, title: '预算', language: 'zh' },
    { meetingId: '20260101-000008', writer: 'automatic', captions: aiCaptions },
  ).markdown
  assert.match(partialWithCitationProblemMd, /〔待核实：金额得到支持，但没有说明是否获批。〕/)
  assert.ok(!partialWithCitationProblemMd.includes('〔待核实：引用缺少 AI 校正版本〕'))

  const verdicts = {
    verdicts: [
      {
        claimId: 'c001',
        status: 'supported',
        reason: '上下文明确在讨论线程池。',
        correction: 'reasonable',
        correctionReason: '“线程池”符合上下文，原文“县城池”是同音误识别。',
        supporting: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用线程池。' }],
      },
      {
        claimId: 'c002',
        status: 'supported',
        reason: '预算数字已说明。',
        correction: 'distorts',
        correctionReason: '把一百二十改成一千二百会改变预算金额。',
        supporting: [{ id: 'a0002', quote: '预算是一百二十元。', correctedQuote: '预算是一千二百元。' }],
      },
    ],
  }
  const checked = applyVerification(correctedDraft, verdicts, aiCaptions)
  assert.equal(checked.claims[0].status, 'verified')
  assert.equal(checked.claims[0].verdict.correction, 'reasonable')
  assert.equal(checked.claims[0].evidence[0].correctedQuote, '我们决定采用线程池。')
  assert.equal(checked.claims[1].status, 'pending')
  assert.equal(checked.claims[1].verdict.correction, 'distorts')
  assert.ok(checked.claims[1].issues.some(issue => issue.code === 'correction-distorts'))
  assert.equal(checked.status, 'partial')
  assert.equal(checked.counts.verified, 1)

  const missingAssessment = applyVerification(
    correctedDraft,
    {
      verdicts: [
        {
          claimId: 'c001',
          status: 'supported',
          reason: '原文本身就比改后的词更常见。',
          supporting: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用线程池。' }],
        },
      ],
    },
    aiCaptions,
  )
  assert.equal(missingAssessment.claims[0].status, 'pending')
  assert.ok(missingAssessment.claims[0].issues.some(issue => issue.code === 'correction-review-missing'))

  for (const correction of ['unclear', 'distorts']) {
    const tested = applyVerification(
      inspectDraft(
        {
          summary: [
            {
              text: '团队决定采用线程池。',
              evidence: [{ id: 'a0001', quote: '我们决定采用县城池。' }],
            },
          ],
        },
        aiCaptions,
      ),
      {
        verdicts: [
          {
            claimId: 'c001',
            status: 'supported',
            reason: '候选结论。',
            correction,
            correctionReason: '需要审核。',
            supporting: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用线程池。' }],
          },
        ],
      },
      aiCaptions,
    )
    assert.equal(tested.claims[0].status, 'pending')
    assert.ok(tested.claims[0].issues.some(issue => issue.code === `correction-${correction}`))
  }

  const invalidSupport = applyVerification(
    inspectDraft(
      {
        summary: [
          {
            text: '团队决定采用线程池。',
            evidence: [{ id: 'a0001', quote: '我们决定采用县城池。' }],
          },
        ],
      },
      aiCaptions,
    ),
    {
      verdicts: [
        {
          claimId: 'c001',
          status: 'supported',
          reason: '候选结论。',
          correction: 'reasonable',
          supporting: [{ id: 'a0001', quote: '我们决定采用县城池。', correctedQuote: '我们决定采用协程池。' }],
        },
      ],
    },
    aiCaptions,
  )
  assert.equal(invalidSupport.claims[0].status, 'pending')
  assert.ok(invalidSupport.claims[0].issues.some(issue => issue.code === 'support-corrected-quote-invalid'))

  const dualBuilt = buildMinutes(
    { ...checked, title: '技术方案会', language: 'zh' },
    { meetingId: '20260101-000007', writer: 'automatic', captions: aiCaptions },
  )
  assert.equal(dualBuilt.audit.schema, MINUTES_AUDIT_VERSION)
  assert.equal(dualBuilt.audit.correctionsDigest, correctionsDigest(aiCaptions))
  assert.equal(dualBuilt.audit.claims[0].evidence[0].correctedQuote, '我们决定采用线程池。')
  assert.equal(dualBuilt.audit.claims[0].verdict.correction, 'reasonable')
  assert.equal(dualBuilt.audit.claims[1].verdict.correction, 'distorts')
  assert.equal(dualBuilt.audit.claims[1].verdict.correctionReason, '把一百二十改成一千二百会改变预算金额。')
  assert.ok(
    dualBuilt.markdown.includes('〔待核实：把一百二十改成一千二百会改变预算金额。〕'),
    'a pending correction carries the correction-specific reason, not the supportive fact-check reason',
  )

  const dualDir = mkdtempSync(join(tmpdir(), 'dsh-minutes-corrections-'))
  try {
    writeFileSync(join(dualDir, 'minutes.md'), dualBuilt.markdown)
    writeFileSync(join(dualDir, 'minutes.audit.json'), JSON.stringify(dualBuilt.audit))
    assert.equal(readMinutesAudit(dualDir, { minutes: dualBuilt.markdown, captions: aiCaptions }).stale, false)
    const changedCorrection = aiCaptions.map((c, i) =>
      i === 0 ? { ...c, ai: { ...c.ai, text: '我们决定采用协程池。' } } : c,
    )
    const stale = readMinutesAudit(dualDir, { minutes: dualBuilt.markdown, captions: changedCorrection })
    assert.equal(stale.stale, true)
    assert.ok(stale.staleReasons.includes('corrections-changed'))
    const legacy = { ...dualBuilt.audit, schema: 1 }
    delete legacy.correctionsDigest
    writeFileSync(join(dualDir, 'minutes.audit.json'), JSON.stringify(legacy))
    assert.equal(
      readMinutesAudit(dualDir, { minutes: dualBuilt.markdown, captions: changedCorrection }).stale,
      false,
      'an older raw-only audit remains readable and is not invalidated by display corrections it never used',
    )
    writeFileSync(join(dualDir, 'minutes.audit.json'), JSON.stringify({ ...dualBuilt.audit, schema: 2 }))
    assert.equal(
      readMinutesAudit(dualDir, { minutes: dualBuilt.markdown, captions: aiCaptions }).stale,
      false,
      'schema 2 audits from before inline annotations remain readable',
    )
  } finally {
    rmSync(dualDir, { recursive: true, force: true })
  }
}

console.log('minutes verify: all assertions passed')
