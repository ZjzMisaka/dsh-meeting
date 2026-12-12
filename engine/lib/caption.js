/**
 * The caption id scheme, in one place.
 *
 * A live caption and a re-cut caption are the same kind of thing, so both build
 * their id here: `s` + the sequence number, zero-padded to four digits. The page
 * uses these ids as DOM anchors and the minutes link to them, so the shape is
 * part of the API, not an implementation detail.
 */

/** Four digits holds a 27-hour meeting at one caption per 20 seconds. */
const ID_WIDTH = 4

/**
 * @param {number} seq 1-based sequence number
 * @returns {string} e.g. `s0007`
 */
export function captionId(seq) {
  return `s${String(seq).padStart(ID_WIDTH, '0')}`
}

/**
 * The language a caption stores: a bare code, never SenseVoice's `<|ja|>` wrapper.
 *
 * The recogniser reports the wrapped form, while every comparison in the engine
 * (translation targets, refinement runs) works with `zh` / `ja` / `en`. Stripping
 * it at the one place a caption is built keeps those comparisons honest; a
 * re-cut once stored the wrapper, so a Japanese line was compared against `ja`,
 * found not to match, and got "translated" into Japanese.
 *
 * Idempotent, so a caller that already has a bare code is unaffected.
 *
 * @param {unknown} value
 * @returns {string|null} the bare tag, or null when there is no usable one
 */
export function normalizeLang(value) {
  const tag = String(value ?? '')
    .trim()
    .replace(/^<\|(.+)\|>$/, '$1')
  return tag || null
}
