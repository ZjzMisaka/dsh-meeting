/** Pure text helpers shared by the engine, the host and their tests. */

const DIFF_CELL_LIMIT = 1_000_000

/** Split into words, whitespace and one CJK character per token. */
export function diffTokens(text) {
  return (
    String(text ?? '').match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+(?:['’-][\p{L}\p{N}_]+)*|\s+|[^\s\p{L}\p{N}_]/gu,
    ) ?? []
  )
}

function appendSpan(spans, op, text) {
  if (!text) return
  const last = spans[spans.length - 1]
  if (last && last.op === op) last.text += text
  else spans.push({ op, text })
}

/**
 * Word/CJK-character diff for the page and both overlays. Very long
 * replacements fall back to one delete and one insert rather than allocating a
 * huge table.
 *
 * @param {string} before raw ASR text
 * @param {string} after AI-revised text
 * @returns {Array<{op: 'eq'|'del'|'ins', text: string}>}
 */
export function diffText(before, after) {
  const left = diffTokens(before)
  const right = diffTokens(after)
  if (left.length === 0 && right.length === 0) return []
  if (left.join('') === right.join('')) return [{ op: 'eq', text: String(after ?? '') }]

  const n = left.length
  const m = right.length
  const spans = []
  if (n * m > DIFF_CELL_LIMIT) {
    appendSpan(spans, 'del', String(before ?? ''))
    appendSpan(spans, 'ins', String(after ?? ''))
    return spans
  }

  const width = m + 1
  const lcs = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        left[i] === right[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    }
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      appendSpan(spans, 'eq', left[i])
      i++
      j++
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
      appendSpan(spans, 'del', left[i++])
    } else {
      appendSpan(spans, 'ins', right[j++])
    }
  }
  while (i < n) appendSpan(spans, 'del', left[i++])
  while (j < m) appendSpan(spans, 'ins', right[j++])
  return spans
}

/**
 * Accept only a plausible revision: non-empty and not wildly longer than the
 * spoken subtitle. A failed check leaves the raw caption on screen.
 */
export function normalizeRevisedText(value, rawText) {
  if (typeof value !== 'string') return null
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (!text) return null
  const raw = String(rawText ?? '')
  if (text.length > Math.max(1000, raw.length * 4 + 200)) return null
  return text
}
