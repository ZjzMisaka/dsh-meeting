/** Offline check: the clustering and labelling rules alone, on synthetic data (no model needed). */
import { clusterEmbeddings } from '../engine/lib/diarize.js'
import { assignShortCaptions } from '../engine/lib/diarize-core.js'

const DIM = 64

function randomUnit(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gaussian(random) {
  let u = 0
  let v = 0
  while (u === 0) u = random()
  while (v === 0) v = random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Ground-truth speakers as fixed centroids, with per-utterance noise. */
function synthetic(speakers, perSpeaker, noise, seed) {
  const random = randomUnit(seed)
  const centroids = Array.from({ length: speakers }, () => {
    const vector = new Float32Array(DIM)
    for (let d = 0; d < DIM; d++) vector[d] = gaussian(random)
    return vector
  })
  const vectors = []
  const truth = []
  const durations = []
  for (let s = 0; s < speakers; s++) {
    for (let i = 0; i < perSpeaker; i++) {
      const vector = new Float32Array(DIM)
      for (let d = 0; d < DIM; d++) vector[d] = centroids[s][d] + noise * gaussian(random)
      vectors.push(vector)
      truth.push(s + 1)
      durations.push(2 + random() * 3)
    }
  }
  return { vectors, truth, durations }
}

function accuracy(truth, labels) {
  // Best one-to-one mapping by majority vote per predicted cluster.
  const pairs = new Map()
  for (let i = 0; i < truth.length; i++) {
    const key = labels[i]
    const bucket = pairs.get(key) ?? new Map()
    bucket.set(truth[i], (bucket.get(truth[i]) ?? 0) + 1)
    pairs.set(key, bucket)
  }
  let correct = 0
  for (const bucket of pairs.values()) correct += Math.max(...bucket.values())
  return correct / truth.length
}

const cases = [
  { name: '3 speakers, clean', speakers: 3, perSpeaker: 40, noise: 0.25 },
  { name: '4 speakers, noisy', speakers: 4, perSpeaker: 40, noise: 0.55 },
  { name: '2 speakers, very noisy', speakers: 2, perSpeaker: 40, noise: 0.9 },
  { name: '5 speakers, clean', speakers: 5, perSpeaker: 30, noise: 0.3 },
]

let failed = 0
for (const item of cases) {
  const { vectors, truth, durations } = synthetic(item.speakers, item.perSpeaker, item.noise, 4242 + item.speakers)
  const result = clusterEmbeddings({ vectors, durations })
  const acc = accuracy(truth, result.labels)
  const ok = result.quality.speakers === item.speakers && acc > 0.9 && !result.quality.lowConfidence
  if (!ok) failed += 1
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${item.name}: speakers=${result.quality.speakers} (want ${item.speakers})` +
      ` accuracy=${(acc * 100).toFixed(1)}% silhouette=${result.quality.silhouette}` +
      ` maxShare=${result.quality.maxShare} low=${result.quality.lowConfidence}`,
  )
}

// A single blurry blob must not be reported as a confident split.
{
  const random = randomUnit(99)
  const vectors = Array.from({ length: 60 }, () => {
    const vector = new Float32Array(DIM)
    for (let d = 0; d < DIM; d++) vector[d] = gaussian(random)
    return vector
  })
  const result = clusterEmbeddings({ vectors, durations: vectors.map(() => 3) })
  const guarded = result.quality.lowConfidence || result.quality.speakers === 1
  if (!guarded) failed += 1
  console.log(
    `${guarded ? 'ok  ' : 'FAIL'} random vectors: speakers=${result.quality.speakers} silhouette=${result.quality.silhouette} low=${result.quality.lowConfidence}`,
  )
}

// Degenerate inputs stay sane.
{
  const one = clusterEmbeddings({ vectors: [Float32Array.from({ length: 8 }, () => 1)], durations: [3] })
  const two = clusterEmbeddings({
    vectors: [Float32Array.from({ length: 8 }, () => 1), Float32Array.from({ length: 8 }, (_, i) => i)],
    durations: [3, 4],
  })
  const ok = one.quality.speakers === 1 && two.quality.speakers === 1 && one.labels.length === 1
  if (!ok) failed += 1
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} degenerate: n=1 speakers=${one.quality.speakers}, n=2 speakers=${two.quality.speakers}`,
  )
}

// The user's failure mode: forcing fewer clusters than people must not collapse silently.
{
  const { vectors, durations } = synthetic(4, 30, 0.35, 777)
  const forced = clusterEmbeddings({ vectors, durations, maxSpeakers: 2 })
  const balanced = forced.quality.maxShare < 0.8
  if (!balanced) failed += 1
  console.log(
    `${balanced ? 'ok  ' : 'FAIL'} cap=2 on 4 people: speakers=${forced.quality.speakers} maxShare=${forced.quality.maxShare} low=${forced.quality.lowConfidence}`,
  )
}

// Short lines borrow a neighbour, but only when the two turns around them agree.
{
  const line = (id, t0, t1) => ({ id, t0, t1 })
  const labelsOf = entries => new Map(entries.map(([id, speaker]) => [id, { speaker, confidence: 0.8 }]))
  const caseOf = (label, captions, labelled, id, expected, uncertainExpected) => {
    const { assignments, uncertain } = assignShortCaptions(captions, labelsOf(labelled))
    const found = assignments.find(item => item.id === id)
    const ok =
      found && found.speaker === expected && (uncertainExpected === undefined || uncertain === uncertainExpected)
    if (!ok) failed += 1
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: speaker=${found ? found.speaker : 'missing'} uncertain=${uncertain}`)
  }

  caseOf(
    'short line inside one turn',
    [line('a', 0, 4), line('short', 4.2, 4.6), line('b', 4.8, 9)],
    [
      ['a', 1],
      ['b', 1],
    ],
    'short',
    1,
    0,
  )
  caseOf(
    'short line between two turns',
    [line('a', 0, 4), line('interjection', 4.2, 4.6), line('b', 4.8, 9)],
    [
      ['a', 1],
      ['b', 2],
    ],
    'interjection',
    null,
    1,
  )
  caseOf('short line with one neighbour', [line('short', 4.2, 4.6), line('b', 4.8, 9)], [['b', 2]], 'short', 2)
  caseOf(
    'short line with no neighbour in reach',
    [line('a', 0, 4), line('lonely', 60, 60.4)],
    [['a', 3]],
    'lonely',
    null,
    0,
  )
  caseOf('short line inside a labelled turn', [line('a', 0, 4), line('inside', 1.5, 2)], [['a', 2]], 'inside', 2)
}

if (failed > 0) {
  console.error(`${failed} case(s) failed`)
  process.exit(1)
}
console.log('all clustering cases passed')
