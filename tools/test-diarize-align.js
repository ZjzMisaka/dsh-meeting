/** Model-free checks for aligning frame-level turns to unmodified ASR captions. */
import assert from 'node:assert/strict'
import { alignCaptionsToDiarization, MIN_ACCEPTED_COVERAGE } from '../engine/lib/diarize-precise.js'

const captions = [
  { id: 's1', t0: 0, t1: 2 }, // inside A
  { id: 's2', t0: 3, t1: 5 }, // inside B
  { id: 's3', t0: 5, t1: 8 }, // 0.5 s B, 1 s A, rest uncovered
  { id: 's4', t0: 8, t1: 10 }, // split exactly between A and B
  { id: 's5', t0: 20, t1: 22 }, // no detected speech
]
const turns = [
  { start: 0, end: 2.5, speaker: 'SPEAKER_07' },
  { start: 2.5, end: 5.5, speaker: 'SPEAKER_03' },
  { start: 6, end: 7, speaker: 'SPEAKER_07' },
  { start: 8, end: 9, speaker: 'SPEAKER_07' },
  { start: 9, end: 10, speaker: 'SPEAKER_03' },
]
const result = alignCaptionsToDiarization(captions, turns)

assert.deepEqual(
  result.assignments.map(item => item.id),
  ['s1', 's2', 's3', 's4', 's5'],
  'caption ids survive alignment unchanged',
)
assert.deepEqual(
  result.assignments.map(item => item.speaker),
  [1, 2, 1, null, null],
  'strict majority wins; ties and speech-free lines stay unlabelled',
)
assert.equal(result.assignments[0].confidence, 1)
assert.equal(result.assignments[2].confidence, 0.333, 'confidence combines speaker share and speech coverage')
assert.equal(result.assignments[3].confidence, 0)
assert.equal(result.quality.units, 5, 'units remains the caption count')
assert.equal(result.quality.assigned, 3, 'assigned is the number of captions with a speaker')
assert.equal(result.quality.speakers, 2)
assert.equal(result.quality.mixed, 2, 'two captions span more than one diarized speaker')
assert.equal(result.quality.ambiguous, 1, 'the exact tie is reported as ambiguous')
assert.equal(result.quality.coverage, 0.682, 'coverage is diarized speech over all caption duration')
assert.equal(result.quality.lowConfidence, false)
assert.deepEqual(
  result.groups.map(group => [group.speaker, group.captions]),
  [
    [1, 2],
    [2, 1],
  ],
)
assert.equal(result.groups[0].seconds, 5)
assert.equal(result.groups[1].seconds, 2)
assert.equal(result.quality.silhouette, null, 'no fake cosine silhouette for a frame-level model')

// A single covering turn labels every caption, including a one-line track.
const one = alignCaptionsToDiarization(
  [
    { id: 'a', t0: 0, t1: 1 },
    { id: 'b', t0: 1, t1: 2 },
  ],
  [{ start: 0, end: 2, speaker: 'x' }],
)
assert.deepEqual(
  one.assignments.map(item => item.speaker),
  [1, 1],
)
assert.equal(one.quality.lowConfidence, false)

// Mostly uncovered speech is not accepted as a confident automatic split.
const sparse = alignCaptionsToDiarization(
  [
    { id: 'a', t0: 0, t1: 10 },
    { id: 'b', t0: 0, t1: 1 },
  ],
  [{ start: 0, end: 1, speaker: 'x' }],
)
assert.ok(MIN_ACCEPTED_COVERAGE > 0)
assert.equal(sparse.quality.lowConfidence, true)

// Empty output is a rejection, never a fabricated speaker.
const none = alignCaptionsToDiarization([{ id: 'a', t0: 0, t1: 2 }], [])
assert.equal(none.assignments[0].speaker, null)
assert.equal(none.quality.speakers, 0)
assert.equal(none.quality.lowConfidence, true)

// A caption spanning three voices without a majority is ambiguous.
const three = alignCaptionsToDiarization(
  [{ id: 'a', t0: 0, t1: 3 }],
  [
    { start: 0, end: 1, speaker: 'a' },
    { start: 1, end: 2, speaker: 'b' },
    { start: 2, end: 3, speaker: 'c' },
  ],
)
assert.equal(three.assignments[0].speaker, null)
assert.equal(three.quality.ambiguous, 1)

console.log('diarization alignment: majority, ambiguity, coverage and renumbering pass')
