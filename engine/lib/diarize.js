/**
 * Offline speaker clustering for finished meetings.
 *
 * The old pipeline re-clustered pyannote's ~1 s frames with a fixed cosine
 * threshold: a small change in that threshold turned one speaker into fifty,
 * and a forced speaker count collapsed almost every caption onto speaker 1.
 * This module works on the ASR segments instead ("sentence level"): every unit
 * is a caption someone actually said, so a label is attached directly instead
 * of being inferred from frame overlap, and the number of speakers is estimated
 * from the embeddings rather than demanded from the user.
 *
 * Everything here is model agnostic and language agnostic: it takes normalized
 * vectors and durations, and returns labels plus a quality report.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Models of the accuracy-first pipeline: a pyannote ONNX port of
 * speaker-diarization-community-1 (segmentation + WeSpeaker ResNet34 + VBx
 * parameters). The files are kept together so an old CAM++ download cannot
 * make a half-installed community-1 pipeline look ready.
 */
export const PRECISE_DIARIZATION_FILES = Object.freeze({
  segmentation: 'diarization/community1/segmentation-3.0.onnx',
  embedding: 'diarization/community1/embedding-resnet34.onnx',
  plda: 'diarization/community1/plda-params-vbx.json',
})

/** All model files needed by the accuracy-first speaker pipeline. */
export function diarizationAvailable(models) {
  return Object.values(PRECISE_DIARIZATION_FILES).every(file => existsSync(join(models, file)))
}

export const DIARIZE_DEFAULTS = {
  /** Upper bound when the user leaves "expected speakers" at 0. */
  maxSpeakers: 12,
  /** Clusters under this share of speech are folded into their nearest neighbour. */
  minShare: 0.02,
  /** A cluster needs at least this many captions to be worth a label. */
  minUnits: 2,
  /** Segments shorter than this are labelled by their temporal neighbour. */
  minUnitSeconds: 0.4,
  /** Below this silhouette the labels are not trustworthy enough to show. */
  silhouetteFloor: 0.1,
  /** One cluster holding more than this share of speech means the split failed. */
  maxShareCeiling: 0.8,
  /** Per-caption margin under which the caption is left unlabelled. */
  lowConfidence: 0.05,
  /** How far a short caption may look for a labelled neighbour. */
  inheritSeconds: 2,
  /** Clustering runs on a deterministic subsample above this many units. */
  maxUnits: 1200,
  seed: 20240101,
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** @param {Float32Array|number[]} vector */
function l2normalize(vector) {
  const out = Float32Array.from(vector)
  let sum = 0
  for (let i = 0; i < out.length; i++) sum += out[i] * out[i]
  const norm = Math.sqrt(sum) || 1
  for (let i = 0; i < out.length; i++) out[i] /= norm
  return out
}

function dot(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

/** Cosine distance matrix, [0, 2]. */
function distanceMatrix(vectors) {
  const n = vectors.length
  const out = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = Math.max(0, 2 - 2 * dot(vectors[i], vectors[j]))
      out[i * n + j] = d
      out[j * n + i] = d
    }
  }
  return out
}

/** Spherical k-means with k-means++ seeding; deterministic for a given seed. */
function kmeans(vectors, k, seed) {
  const n = vectors.length
  const dim = vectors[0].length
  const random = mulberry32(seed)
  const centroids = [Float32Array.from(vectors[Math.floor(random() * n)])]
  const closest = new Float64Array(n).fill(Infinity)

  while (centroids.length < k) {
    const latest = centroids[centroids.length - 1]
    let total = 0
    for (let i = 0; i < n; i++) {
      const distance = Math.max(0, 1 - dot(vectors[i], latest))
      if (distance < closest[i]) closest[i] = distance
      total += closest[i] * closest[i]
    }
    let target = random() * total
    let pick = n - 1
    for (let i = 0; i < n; i++) {
      target -= closest[i] * closest[i]
      if (target <= 0) {
        pick = i
        break
      }
    }
    centroids.push(Float32Array.from(vectors[pick]))
  }

  const labels = new Int32Array(n).fill(-1)
  let changed = true
  let iterations = 0
  while (changed && iterations < 20) {
    changed = false
    iterations += 1
    const sums = new Float64Array(k * dim)
    const counts = new Int32Array(k)
    for (let i = 0; i < n; i++) {
      let best = 0
      let bestScore = -Infinity
      for (let c = 0; c < k; c++) {
        const score = dot(vectors[i], centroids[c])
        if (score > bestScore) {
          bestScore = score
          best = c
        }
      }
      if (labels[i] !== best) {
        labels[i] = best
        changed = true
      }
      counts[best] += 1
      const base = best * dim
      for (let d = 0; d < dim; d++) sums[base + d] += vectors[i][d]
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue
      const base = c * dim
      let norm = 0
      for (let d = 0; d < dim; d++) norm += sums[base + d] * sums[base + d]
      norm = Math.sqrt(norm) || 1
      for (let d = 0; d < dim; d++) centroids[c][d] = sums[base + d] / norm
    }
  }
  return labels
}

/** Mean silhouette over all units; -1 when the split is trivial. */
function silhouette(dist, labels, n, k) {
  if (k < 2 || n < 3) return -1
  const counts = new Int32Array(k)
  for (let i = 0; i < n; i++) counts[labels[i]] += 1
  const sums = new Float64Array(n * k)
  for (let i = 0; i < n; i++) {
    const row = i * n
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      sums[i * k + labels[j]] += dist[row + j]
    }
  }
  let total = 0
  for (let i = 0; i < n; i++) {
    const own = labels[i]
    // A singleton cluster always looks perfect; count it as no evidence instead.
    if (counts[own] <= 1) continue
    const ownCount = counts[own] - 1
    const a = sums[i * k + own] / ownCount
    let b = Infinity
    for (let c = 0; c < k; c++) {
      if (c === own || counts[c] === 0) continue
      const value = sums[i * k + c] / counts[c]
      if (value < b) b = value
    }
    if (!Number.isFinite(b)) b = 0
    const denominator = Math.max(a, b)
    total += denominator > 0 ? (b - a) / denominator : 0
  }
  return total / n
}

function centroidsFor(vectors, labels, k) {
  const dim = vectors[0].length
  const sums = new Float64Array(k * dim)
  const counts = new Int32Array(k)
  for (let i = 0; i < vectors.length; i++) {
    const label = labels[i]
    counts[label] += 1
    const base = label * dim
    for (let d = 0; d < dim; d++) sums[base + d] += vectors[i][d]
  }
  return { sums, counts, dim }
}

function centroidVector(centroids, label) {
  const { sums, counts, dim } = centroids
  const out = new Float32Array(dim)
  const count = counts[label] || 1
  let norm = 0
  for (let d = 0; d < dim; d++) {
    out[d] = sums[label * dim + d] / count
    norm += out[d] * out[d]
  }
  norm = Math.sqrt(norm) || 1
  for (let d = 0; d < dim; d++) out[d] /= norm
  return out
}

/** Fold clusters below the minimum share or size into their nearest neighbour. */
function pruneSmall(vectors, labels, durations, minShare, minUnits) {
  let current = Array.from(labels)
  let k = Math.max(0, ...current) + 1
  const total = durations.reduce((sum, value) => sum + value, 0) || 1
  for (let guard = 0; guard < k; guard++) {
    const shares = new Float64Array(k)
    const counts = new Int32Array(k)
    for (let i = 0; i < current.length; i++) {
      shares[current[i]] += durations[i]
      counts[current[i]] += 1
    }
    let smallest = -1
    let smallestShare = Infinity
    let present = 0
    for (let c = 0; c < k; c++) {
      if (shares[c] <= 0) continue
      present += 1
      const share = shares[c] / total
      const weak = share < minShare || counts[c] < minUnits
      if (weak && share < smallestShare) {
        smallestShare = share
        smallest = c
      }
    }
    if (present <= 1 || smallest < 0) break
    const centroids = centroidsFor(vectors, current, k)
    const from = centroidVector(centroids, smallest)
    let target = -1
    let best = Infinity
    for (let c = 0; c < k; c++) {
      if (c === smallest || shares[c] <= 0) continue
      const distance = 2 - 2 * dot(from, centroidVector(centroids, c))
      if (distance < best) {
        best = distance
        target = c
      }
    }
    if (target < 0) break
    for (let i = 0; i < current.length; i++) if (current[i] === smallest) current[i] = target
  }
  return current
}

/** Renumber 1..N by first appearance so the labels follow the meeting order. */
function renumber(labels) {
  const map = new Map()
  const out = new Array(labels.length)
  for (let i = 0; i < labels.length; i++) {
    if (!map.has(labels[i])) map.set(labels[i], map.size + 1)
    out[i] = map.get(labels[i])
  }
  return out
}

/** Assign every vector to its nearest cluster centroid (used for the tail of a subsample). */
function assignToCentroids(vectors, labels, k) {
  const centroids = centroidsFor(vectors, labels, k)
  const list = Array.from({ length: k }, (_, index) => centroidVector(centroids, index))
  return vectors.map(vector => {
    let best = 0
    let bestScore = -Infinity
    for (let c = 0; c < k; c++) {
      const score = dot(vector, list[c])
      if (score > bestScore) {
        bestScore = score
        best = c
      }
    }
    return best
  })
}

/**
 * Cluster normalized vectors; returns 0-based labels.
 *
 * The cosine matrix is handed back alongside the labels when the candidate search
 * had to build one, so a caller that wants to score these labels does not build
 * the same O(n²) matrix twice. It is over `vectors` and nothing else: a caller
 * that clustered a sample must not reuse it for the full set.
 *
 * @param {Float32Array[]} vectors
 * @param {number[]} durations
 * @param {{maxSpeakers?: number, forceSpeakers?: number, minUnits?: number}} options
 * @returns {{labels: number[], dist: Float32Array|null}}
 */
function clusterUnits(vectors, durations, options) {
  const n = vectors.length
  const forced = Math.trunc(options.forceSpeakers) || 0
  if (forced > 1) {
    // The user knows the room; honour the count instead of estimating it.
    const k = Math.min(forced, n)
    return { labels: Array.from(kmeans(vectors, k, DIARIZE_DEFAULTS.seed + k * 7919)), dist: null }
  }
  const minUnits = Math.max(2, options.minUnits || DIARIZE_DEFAULTS.minUnits)
  const cap = Math.max(
    1,
    Math.min(Math.trunc(options.maxSpeakers) || DIARIZE_DEFAULTS.maxSpeakers, n, Math.floor(n / minUnits)),
  )
  if (n <= 2 || cap < 2) return { labels: new Array(n).fill(0), dist: null }

  const dist = distanceMatrix(vectors)
  let best = null
  for (let candidate = 2; candidate <= Math.min(cap, n - 1); candidate++) {
    const attempt = kmeans(vectors, candidate, DIARIZE_DEFAULTS.seed + candidate * 7919)
    const score = silhouette(dist, attempt, n, candidate)
    // A small margin keeps the simpler split when the scores are within noise.
    if (!best || score > best.score + 0.002) best = { labels: attempt, score }
  }
  return { labels: best ? Array.from(best.labels) : new Array(n).fill(0), dist }
}

/**
 * Cluster unit embeddings and report how much the result can be trusted.
 *
 * @param {{vectors: Float32Array[], durations: number[], maxSpeakers?: number, minShare?: number,
 *          silhouetteFloor?: number, maxShareCeiling?: number, lowConfidence?: number}} input
 * @returns {{labels: number[], confidence: number[],
 *            quality: {silhouette: number, maxShare: number, lowConfidence: boolean, speakers: number, units: number}}}
 */
export function clusterEmbeddings({
  vectors,
  durations,
  maxSpeakers = DIARIZE_DEFAULTS.maxSpeakers,
  forceSpeakers = 0,
  minShare = DIARIZE_DEFAULTS.minShare,
  minUnits = DIARIZE_DEFAULTS.minUnits,
  silhouetteFloor = DIARIZE_DEFAULTS.silhouetteFloor,
  maxShareCeiling = DIARIZE_DEFAULTS.maxShareCeiling,
  lowConfidence = DIARIZE_DEFAULTS.lowConfidence,
}) {
  const n = vectors.length
  if (n === 0) {
    return {
      labels: [],
      confidence: [],
      quality: { silhouette: 0, maxShare: 0, lowConfidence: true, speakers: 0, units: 0 },
    }
  }

  const normalized = vectors.map(l2normalize)
  const options = { maxSpeakers, forceSpeakers, minShare, minUnits }
  let labels
  let scoredDist = null
  let qualitySilhouette = 0

  if (n > DIARIZE_DEFAULTS.maxUnits) {
    // Very long meetings: cluster a deterministic stride sample, then classify the rest.
    const stride = Math.ceil(n / DIARIZE_DEFAULTS.maxUnits)
    const sample = []
    for (let i = 0; i < n; i += stride) sample.push(i)
    const sampleVectors = sample.map(index => normalized[index])
    const sampleDurations = sample.map(index => durations[index])
    const sampled = clusterUnits(sampleVectors, sampleDurations, options)
    const sampleK = Math.max(...sampled.labels) + 1
    labels = assignToCentroids(normalized, sampled.labels, sampleK)
    // `sampled.dist` is over the sample, not over these units: the quality score
    // below has to build its own matrix for the full set.
  } else {
    const clustered = clusterUnits(normalized, durations, options)
    labels = clustered.labels
    scoredDist = clustered.dist
  }

  // A user-specified count is kept as-is; automatic splits drop their fragments.
  if (!(forceSpeakers > 1)) labels = pruneSmall(normalized, labels, durations, minShare, minUnits)
  labels = renumber(labels)
  const k = Math.max(...labels)

  if (k > 1) {
    // Same units, same vectors: reuse the search matrix when there is one.
    const dist = scoredDist ?? distanceMatrix(normalized)
    qualitySilhouette = silhouette(
      dist,
      labels.map(value => value - 1),
      n,
      k,
    )
  }

  // Centroid margin per unit: how clearly this caption belongs to its cluster.
  const centroids = centroidsFor(
    normalized,
    labels.map(value => value - 1),
    k,
  )
  const centroidList = Array.from({ length: k }, (_, index) => centroidVector(centroids, index))
  const confidences = new Array(n).fill(1)
  for (let i = 0; i < n; i++) {
    const own = labels[i] - 1
    if (k < 2) {
      confidences[i] = 1
      continue
    }
    const ownDistance = 2 - 2 * dot(normalized[i], centroidList[own])
    let other = Infinity
    for (let c = 0; c < k; c++) {
      if (c === own) continue
      const distance = 2 - 2 * dot(normalized[i], centroidList[c])
      if (distance < other) other = distance
    }
    if (!Number.isFinite(other)) {
      confidences[i] = 1
      continue
    }
    const margin = 1 - ownDistance / Math.max(other, 1e-6)
    confidences[i] = Math.max(0, Math.min(1, margin))
  }

  const total = durations.reduce((sum, value) => sum + value, 0) || 1
  const shares = new Array(k).fill(0)
  for (let i = 0; i < n; i++) shares[labels[i] - 1] += durations[i]
  const maxShare = Math.max(0, ...shares) / total
  const ambiguous = confidences.filter(value => value < lowConfidence).length

  return {
    labels,
    confidence: confidences.map(value => (value < lowConfidence ? 0 : value)),
    quality: {
      silhouette: Number(qualitySilhouette.toFixed(3)),
      maxShare: Number(maxShare.toFixed(3)),
      lowConfidence: k > 1 && (qualitySilhouette < silhouetteFloor || maxShare > maxShareCeiling),
      speakers: k,
      units: n,
      ambiguous,
    },
  }
}
