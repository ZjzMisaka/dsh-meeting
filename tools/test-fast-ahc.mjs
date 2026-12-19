/** The optimized centroid-linkage AHC must produce the original labels. */
import assert from 'node:assert/strict'
import { centroidLinkageCluster as original } from 'diarization-js'
import { centroidLinkageCluster as fast } from '../engine/lib/fast-ahc.js'

let seed = 0x1234567
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}
const labels = input => Array.from(input)

const edge = (rows, cols) => ({ rows, cols, data: new Float64Array(rows * cols) })
assert.deepEqual(labels(fast(edge(0, 4), 0.6)), [])
assert.deepEqual(labels(fast({ rows: 1, cols: 4, data: new Float64Array([0, 1, 0, 0]) }, 0.6)), [0])
for (const [n, d, threshold] of [
  [6, 4, 0.6],
  [6, 4, 0],
  [6, 4, 100],
]) {
  const data = edge(n, d)
  for (let i = 0; i < n; i++) data.data[i * d] = 1
  assert.deepEqual(labels(fast(data, threshold)), labels(original(data, threshold)), `identical rows n=${n}`)
}

for (const [n, d, threshold, clusters] of [
  [17, 8, 0.6, 2],
  [60, 16, 0.6, 3],
  [120, 32, 0.6, 4],
  [140, 64, 0.8, 4],
]) {
  for (let trial = 0; trial < 4; trial++) {
    const centers = Array.from({ length: clusters }, () => Array.from({ length: d }, () => random() * 2 - 1))
    const data = edge(n, d)
    for (let i = 0; i < n; i++) {
      const center = centers[i % clusters]
      for (let k = 0; k < d; k++) data.data[i * d + k] = center[k] + (random() - 0.5) * (0.1 + trial * 0.08)
    }
    for (let i = 0; i < n; i++) {
      let sum = 0
      for (let k = 0; k < d; k++) sum += data.data[i * d + k] ** 2
      const norm = Math.sqrt(sum)
      for (let k = 0; k < d; k++) data.data[i * d + k] /= norm
    }
    const expected = original(data, threshold)
    const progress = []
    const actual = fast(data, threshold, value => progress.push(value))
    assert.deepEqual(labels(actual), labels(expected), `n=${n} d=${d} trial=${trial}`)
    assert.ok(progress.length > 0, 'AHC reports progress while merging')
    for (let i = 1; i < progress.length; i++) {
      assert.ok(progress[i].current >= progress[i - 1].current)
      assert.equal(progress[i].total, n - 1)
    }
    assert.ok(progress.at(-1).fraction <= 1)
  }
}

console.log('fast-ahc: optimized centroid-linkage matches the original labels and reports progress')
