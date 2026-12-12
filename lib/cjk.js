/**
 * The one definition of CJK ranges in this repository.
 *
 * Two questions are asked of CJK text, and they need different answers:
 *
 *   - "is this a CJK *word*?" — kana, Han (including Extension A) and Hangul
 *     syllables. Used to accept a one-character caption such as "好。" and to
 *     drop the spaces Whisper inserts between CJK words.
 *   - "does this character occupy CJK width, i.e. cost about one token?" — the
 *     same letters plus CJK punctuation and full-width forms. Used by the host's
 *     token estimate, where under-counting is the unsafe direction.
 *
 * Both ranges live here so no third copy can drift. The engine uses `CJK_WORD`;
 * `host/` is meant to import `isCjkChar` (or `CJK_CHAR`) from this file for its
 * token estimate, in place of its own copy.
 */

/** Letters that carry a CJK word: kana, CJK Extension A, Han, Hangul syllables. */
export const CJK_WORD_SOURCE = '\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af'

/** CJK punctuation and full-width forms, which are wide but are not words. */
export const CJK_WIDE_SOURCE = '\\u3000-\\u303f\\uff00-\\uffef'

/** Matches one CJK word character (kana / Han / Hangul). */
export const CJK_WORD = new RegExp(`[${CJK_WORD_SOURCE}]`)

/** Matches one CJK-wide character: a word character or CJK punctuation. */
export const CJK_CHAR = new RegExp(`[${CJK_WORD_SOURCE}${CJK_WIDE_SOURCE}]`)

/**
 * True when one character is CJK-wide, i.e. about one token.
 *
 * @param {string} ch a single character; a longer string tests as "contains"
 * @returns {boolean}
 */
export function isCjkChar(ch) {
  return CJK_CHAR.test(ch)
}
