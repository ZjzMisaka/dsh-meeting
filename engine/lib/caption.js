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
