/**
 * Unit tests for cutting a caption in two without re-recognising it.
 *
 * Text preservation is the invariant the whole approach rests on, so it is
 * checked here on a real caption captured from SenseVoice — no models needed.
 *
 * Usage: node tools/test-resegment.js
 */
import { splitCandidates, cutCaption, worthSplitting, RESEGMENT_DEFAULTS } from '../engine/lib/resegment.js'
import { splitCaption } from '../engine/lib/split-apply.js'

let failures = 0
const check = (label, condition, detail = '') => {
  if (condition) {
    console.log(`ok   ${label}`)
  } else {
    failures += 1
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}
const equal = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(label, ok, ok ? '' : `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`)
}

// ---------------------------------------------------------------------------
// One real caption, captured from SenseVoice: 14.3 s, two sentences, two voices.
// Token times below are absolute; the caption span starts at 30.63 s.
// ---------------------------------------------------------------------------
const ABSOLUTE = [30.93, 31.23, 31.59, 31.77, 33.03, 33.21, 33.81, 34.11, 34.47, 34.77, 35.31, 35.61,
  35.91, 36.15, 36.69, 36.93, 37.53, 37.71, 38.19, 38.37, 38.73, 39.45, 39.81, 40.35, 40.53, 40.95, 41.37,
  41.67, 41.91, 42.27, 42.51, 43.05, 43.35, 43.95, 44.13, 44.49, 44.67, 44.85]
const TEXT = '测试这边目前还有3个高优先级缺陷没有关闭。李娜负责在本周五之前给出回归结果。'
const TOKENS = [...TEXT]
const caption = {
  id: 's0007',
  t0: 30.63,
  t1: 44.89,
  text: TEXT,
  lang: 'zh',
  tokens: TOKENS,
  timestamps: ABSOLUTE.map(value => Number((value - 30.63).toFixed(2))),
}
const FIRST_SENTENCE = '测试这边目前还有3个高优先级缺陷没有关闭。'
const SECOND_SENTENCE = '李娜负责在本周五之前给出回归结果。'
const TURN_CHANGE_INDEX = 21

check('the caption really tokenises one character at a time', TOKENS.length === ABSOLUTE.length)
check('tokens reproduce the caption text exactly', TOKENS.join('') === TEXT)
check('a long caption is worth splitting', worthSplitting(caption))
check('a caption without token times is not', !worthSplitting({ id: 'x', t0: 0, t1: 20, text: 'a', tokens: ['a'] }))
check('a short caption is not', !worthSplitting({ ...caption, t1: caption.t0 + 1 }))
check('a caption whose tokens disagree with its text is not',
  !worthSplitting({ ...caption, text: TEXT + '尾巴' }))

const candidates = splitCandidates(caption)
check('candidates are found', candidates.length > 0, `got ${candidates.length}`)
check('every candidate keeps both pieces long enough',
  candidates.every(item => item.leftSeconds >= RESEGMENT_DEFAULTS.minPieceSeconds && item.rightSeconds >= RESEGMENT_DEFAULTS.minPieceSeconds))
check('the real turn change is among the candidates',
  candidates.some(item => item.tokenIndex === TURN_CHANGE_INDEX),
  `indices ${candidates.map(item => item.tokenIndex).join(',')}`)
check('the first candidate is NOT the real one (selection matters)',
  candidates[0] && candidates[0].tokenIndex !== TURN_CHANGE_INDEX,
  `first is ${candidates[0] && candidates[0].tokenIndex}`)

const pair = cutCaption(caption, TURN_CHANGE_INDEX)
check('the cut yields two lines', Array.isArray(pair) && pair.length === 2)
if (pair) {
  const [head, tail] = pair
  check('text is preserved exactly', head.text + tail.text === TEXT, `${head.text} | ${tail.text}`)
  equal('the head is the first sentence', head.text, FIRST_SENTENCE)
  equal('the tail is the second sentence', tail.text, SECOND_SENTENCE)
  check('the spans meet without a gap or overlap', Math.abs(head.t1 - tail.t0) < 1e-9, `${head.t1} vs ${tail.t0}`)
  check('the head keeps the caption start', Math.abs(head.t0 - caption.t0) < 1e-9)
  check('the tail keeps the caption end', Math.abs(tail.t1 - caption.t1) < 1e-9)
  check('ids are derived from the parent', head.id === 's0007a' && tail.id === 's0007b')
  check('the tail token times are rebased to its own start', tail.timestamps[0] === 0)
  check('both halves remember their source', head.source === 's0007' && tail.source === 's0007')
  check('both halves remember the language', head.lang === 'zh' && tail.lang === 'zh')
}

check('a cut at the very start is refused', cutCaption(caption, 0) === null)
check('a cut past the end is refused', cutCaption(caption, TOKENS.length) === null)
check('a cut that would change the text is refused',
  cutCaption({ ...caption, text: '另一段文本' }, TURN_CHANGE_INDEX) === null)

// A caption that is too short to hide a turn must not be cut even if a gap exists.
{
  const short = {
    id: 's0009', t0: 50, t1: 50.6, text: '好的',
    tokens: ['好', '的'], timestamps: [0, 0.4],
  }
  check('a 0.6 s caption yields no candidates', splitCandidates(short).length === 0)
}

// ---------------------------------------------------------------------------
// Applying a cut to a caption list.
// ---------------------------------------------------------------------------
{
  const before = {
    ...caption,
    seq: 7,
    speaker: 2,
    speakerConfidence: 0.8,
    speakerName: '张伟',
    refined: 'refined text',
    translations: { zh: '译' },
  }
  const list = [{ id: 's0006', t0: 0, t1: 1, text: 'x' }, before, { id: 's0008', t0: 40, t1: 41, text: 'y' }]
  const applied = splitCaption(list, 's0007', TURN_CHANGE_INDEX)
  check('the cut is applied', applied.ok === true)
  if (applied.ok) {
    check('the list grows by one', applied.captions.length === 4)
    check('ids are derived from the parent', applied.ids.join(',') === 's0007a,s0007b')
    check('seq is renumbered from one', applied.captions.map(c => c.seq).join(',') === '1,2,3,4')
    const text = applied.captions.map(c => c.text).join('')
    check('the transcript text is unchanged', text === 'x' + TEXT + 'y')
    const halves = applied.captions.slice(1, 3)
    check('the speaker label is dropped, not copied',
      halves.every(c => c.speaker === undefined && c.speakerName === undefined && c.speakerConfidence === undefined))
    check('stale translations and refinement are dropped',
      halves.every(c => c.translations === undefined && c.refined === undefined))
    check('both halves remember where they came from', halves.every(c => c.source === 's0007'))
    check('a half cannot be cut again', splitCaption(applied.captions, 's0007a', 1).ok === false)
  }
  check('an unknown id is refused', splitCaption(list, 's0404', 3).ok === false)
  check('an impossible index is refused', splitCaption(list, 's0007', 0).ok === false)
}

console.log('')
if (failures === 0) {
  console.log('all resegment cases passed')
  process.exit(0)
}
console.log(`${failures} resegment case(s) failed`)
process.exit(1)
