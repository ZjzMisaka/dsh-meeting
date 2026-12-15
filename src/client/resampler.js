/**
 * Band-limited streaming resampler for the browser audio graph.
 *
 * The graph normally runs at 16 kHz; when a browser ignores that request this
 * module filters before decimation so content above 8 kHz cannot fold back into
 * the speech band. Block size does not affect the result.
 */
// The audio graph is normally built at 16 kHz, so there is nothing to convert and
// none of this runs. When a browser ignores that request the graph runs at the
// device rate, and taking every n-th sample folds everything above 8 kHz back
// into the speech band — which is the band recognition reads. This filters first.
export const RESAMPLE_TAPS = 96
const RESAMPLE_PHASES = 256
/** Fraction of the output Nyquist the filter passes; the rest is transition band. */
const RESAMPLE_PASS = 0.92

/** Blackman-windowed sinc, one DC-normalised row per fractional phase. */
function resampleTable(ratio) {
  const cutoff = ratio > 1 ? (0.5 * RESAMPLE_PASS) / ratio : 0.5 * RESAMPLE_PASS
  const table = new Float32Array(RESAMPLE_PHASES * RESAMPLE_TAPS)
  const half = RESAMPLE_TAPS / 2
  for (let phase = 0; phase < RESAMPLE_PHASES; phase++) {
    const row = phase * RESAMPLE_TAPS
    let sum = 0
    for (let tap = 0; tap < RESAMPLE_TAPS; tap++) {
      // Distance from this tap to the fractional position being interpolated.
      const u = tap - half + 1 - phase / RESAMPLE_PHASES
      const x = 2 * cutoff * u
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const n = (tap + 0.5) / RESAMPLE_TAPS
      const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n)
      const value = sinc * window
      table[row + tap] = value
      sum += value
    }
    // Unity gain at DC, so the level cannot depend on the fractional phase.
    for (let tap = 0; tap < RESAMPLE_TAPS; tap++) table[row + tap] /= sum
  }
  return table
}

/**
 * Stream `rateIn` samples in, get 16 kHz samples out, block size irrelevant.
 *
 * `read` is the fractional input position of the next output; history before the
 * start of the stream reads as silence, so the first output sits at input time 0
 * instead of half a filter later.
 *
 * @param {number} rateIn
 * @param {number} [rateOut]
 */
export function createResampler(rateIn, rateOut = 16000) {
  const ratio = rateIn / rateOut
  const table = resampleTable(ratio)
  const half = RESAMPLE_TAPS / 2
  /** Samples kept as `start` (absolute index of data[0]) plus data. */
  const history = { data: new Float32Array(half), start: -half }
  let read = 0

  return {
    /** @param {Float32Array} input @returns {Float32Array} */
    push(input) {
      const merged = new Float32Array(history.data.length + input.length)
      merged.set(history.data)
      merged.set(input, history.data.length)
      history.data = merged
      const out = new Float32Array(Math.ceil(input.length / ratio) + 2)
      let count = 0
      for (;;) {
        const base = Math.floor(read)
        // The kernel reads [base - half + 1, base + half]; wait until it exists.
        if (base + half - history.start >= history.data.length) break
        const phase = Math.min(RESAMPLE_PHASES - 1, Math.round((read - base) * RESAMPLE_PHASES))
        const row = phase * RESAMPLE_TAPS
        const from = base - half + 1 - history.start
        let sum = 0
        for (let tap = 0; tap < RESAMPLE_TAPS; tap++) sum += history.data[from + tap] * table[row + tap]
        out[count++] = sum
        read += ratio
      }
      // Drop history no future output can reach, in one move rather than per block.
      const keep = Math.floor(read) - half + 1
      if (keep - history.start > 4096) {
        history.data = history.data.slice(keep - history.start)
        history.start = keep
      }
      return out.subarray(0, count)
    },
  }
}
