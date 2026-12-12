/**
 * How the re-cut joins speech regions into segments.
 *
 * Two rules pull against each other: a pause shorter than the merge gap should
 * not split a sentence, and a chain of such pauses must not build one segment
 * that recognition cannot handle in a single pass. On a real meeting the second
 * rule was missing, and four regions joined across three 0.5-0.6 s gaps became a
 * 35 s segment; decoding that one window dropped about a third of its words
 * compared with decoding the same audio in pieces.
 *
 *   node tools/test-recut-segments.js
 *
 * Pure: regions and change points are plain numbers, no model, no audio.
 */
import assert from 'node:assert/strict'
import { buildSegments, transcribeSegments, RECUT_DEFAULTS } from '../engine/lib/recut.js'

// A synchronous transcriber blocks the engine's only thread for the whole second
// half of a re-cut; measured, /state stopped answering for 20 s at the phase
// boundary and the page looked frozen. Keeping this async is what lets it yield.
assert.equal(
  transcribeSegments.constructor.name,
  'AsyncFunction',
  'transcribeSegments must stay async so it can yield between segments',
)

const region = (t0, t1) => ({ t0, t1 })
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 0.001, `${message}: ${actual} != ${expected}`)

// A short pause does not end a turn: two regions become one segment and the
// silence between them is absorbed.
{
  const segments = buildSegments([region(0, 3), region(3.4, 6)], [])
  assert.equal(segments.length, 1, 'a 0.4 s pause is joined')
  near(segments[0].t0, 0, 'joined segment starts at the first region')
  near(segments[0].t1, 6, 'joined segment ends at the last region')
}

// The chain that caused the problem: four regions, three short gaps, 35 s.
{
  const regions = [
    region(767.69, 781.6),
    region(782.12, 782.53),
    region(783.17, 795.87),
    region(796.45, 802.97),
  ]
  const segments = buildSegments(regions, [])
  assert.ok(segments.length > 1, `the chain must be broken up, got ${segments.length} segment(s)`)
  for (const segment of segments) {
    assert.ok(
      segment.t1 - segment.t0 <= RECUT_DEFAULTS.maxMergedSeconds + 0.001,
      `a segment of ${(segment.t1 - segment.t0).toFixed(2)} s exceeds the ceiling`,
    )
  }
  // Nothing is lost: the pieces still cover the chain end to end.
  near(segments[0].t0, 767.69, 'the chain still starts where it did')
  near(segments[segments.length - 1].t1, 802.97, 'the chain still ends where it did')

  // Negative control: without a ceiling the same input is the single segment
  // that caused the lost words, so the ceiling is what breaks it up.
  const uncapped = buildSegments(regions, [], { maxMergedSeconds: Infinity })
  assert.equal(uncapped.length, 1, 'without a ceiling the chain collapses into one segment')
  near(uncapped[0].t1 - uncapped[0].t0, 35.28, 'and that one segment is as long as reported')
}

// The ceiling must sit above the longest region the VAD can produce, or a single
// region would be cut in the middle of speech.
{
  const longRegion = region(10, 10 + 14.4)
  const segments = buildSegments([longRegion], [])
  assert.equal(segments.length, 1, 'one long region stays one segment')
  near(segments[0].t1 - segments[0].t0, 14.4, 'and keeps its full length')
  assert.ok(RECUT_DEFAULTS.maxMergedSeconds > 14.45, 'the ceiling must clear the VAD maximum')
}

// A change point inside the gap still wins over the merge gap.
{
  const segments = buildSegments([region(0, 3), region(3.4, 6)], [3.2])
  assert.equal(segments.length, 2, 'a turn inside the pause keeps the two apart')
}

// A region is cut at a change point inside it, and never into a sliver.
{
  const segments = buildSegments([region(0, 10)], [4])
  assert.equal(segments.length, 2, 'a change point splits the region')
  near(segments[0].t1, 4, 'the cut lands on the change point')
  const sliver = buildSegments([region(0, 10)], [0.2])
  assert.equal(sliver.length, 1, 'a change point too close to the edge is ignored')
}

console.log('re-cut segmentation ok')
