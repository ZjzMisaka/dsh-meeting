/**
 * Split one caption into two lines at a speaker change, without re-recognising it.
 *
 * A caption is one VAD segment, so two people whose turns met inside a pause
 * shorter than the detector's silence threshold end up on the same line. The
 * recogniser already stamps every token, and `tokens.join('')` reproduces the
 * caption text exactly (checked for zh/en/ja), so the line can be cut between two
 * tokens wherever the audio says a new voice started. Because nothing is decoded
 * again, the text cannot change: a cut moves characters onto another line and
 * nothing else. That is the whole point — it makes the label improvable without
 * risking the transcript.
 */

export const RESEGMENT_DEFAULTS = {
  /** Shortest piece worth giving its own line, in seconds. */
  minPieceSeconds: 1.0,
  /** Interval between two token starts that can hide a pause between turns. */
  minIntervalSeconds: 0.35,
  /** Cosine distance above which the two sides count as different voices. */
  minDistance: 0.5,
  /** A caption longer than this is worth looking at; shorter ones rarely hide a turn. */
  minCaptionSeconds: 2.5,
}

/**
 * Token boundaries inside a caption where a turn change could sit.
 *
 * Times are the token starts, so a candidate says "cut before token i". The
 * interval test is a cheap screen: a real pause between turns almost always
 * stretches the interval between two token starts, and the caller still has the
 * audio to confirm the silence.
 *
 * @param {{t0: number, t1: number, tokens?: string[], timestamps?: number[]}} caption
 * @param {{minPieceSeconds?: number, minIntervalSeconds?: number}} [options]
 * @returns {Array<{tokenIndex: number, at: number, leftSeconds: number, rightSeconds: number, interval: number}>}
 */
export function splitCandidates(caption, options = {}) {
  const minPiece = options.minPieceSeconds ?? RESEGMENT_DEFAULTS.minPieceSeconds
  const minInterval = options.minIntervalSeconds ?? RESEGMENT_DEFAULTS.minIntervalSeconds
  const stamps = caption.timestamps ?? []
  const tokens = caption.tokens ?? []
  if (stamps.length !== tokens.length || stamps.length < 2) return []
  const duration = caption.t1 - caption.t0
  const out = []
  for (let index = 1; index < stamps.length; index++) {
    const at = stamps[index]
    const leftSeconds = at
    const rightSeconds = duration - at
    if (leftSeconds < minPiece || rightSeconds < minPiece) continue
    const interval = stamps[index] - stamps[index - 1]
    if (interval < minInterval) continue
    out.push({ tokenIndex: index, at, leftSeconds, rightSeconds, interval })
  }
  return out
}

/**
 * Cut a caption before `tokenIndex`.
 *
 * The two halves' texts concatenate to exactly the original text, and their
 * spans meet at the token start so nothing between them is dropped.
 *
 * @param {{id: string, t0: number, t1: number, text: string, lang?: string,
 *          tokens?: string[], timestamps?: number[]}} caption
 * @param {number} tokenIndex
 * @returns {[object, object] | null} null when the index is not a usable cut
 */
export function cutCaption(caption, tokenIndex) {
  const tokens = caption.tokens ?? []
  const stamps = caption.timestamps ?? []
  if (tokens.length !== stamps.length || tokenIndex <= 0 || tokenIndex >= tokens.length) return null
  const at = caption.t0 + stamps[tokenIndex]
  const head = tokens.slice(0, tokenIndex).join('')
  const tail = tokens.slice(tokenIndex).join('')
  // Refuse a cut that would drop or duplicate characters: the invariant this
  // whole approach rests on is that the text is preserved exactly.
  if (head + tail !== caption.text) return null
  const shared = {
    lang: caption.lang,
    parts: 2,
    source: caption.id,
  }
  return [
    { ...shared, id: `${caption.id}a`, t0: caption.t0, t1: at, text: head, tokens: tokens.slice(0, tokenIndex), timestamps: stamps.slice(0, tokenIndex) },
    { ...shared, id: `${caption.id}b`, t0: at, t1: caption.t1, text: tail, tokens: tokens.slice(tokenIndex), timestamps: stamps.slice(tokenIndex).map(value => value - stamps[tokenIndex]) },
  ]
}

/** Captions long enough to be worth testing for an internal turn change. */
export function worthSplitting(caption, options = {}) {
  const minimum = options.minCaptionSeconds ?? RESEGMENT_DEFAULTS.minCaptionSeconds
  if (!caption.tokens || !caption.timestamps) return false
  if (caption.tokens.length !== caption.timestamps.length) return false
  if (caption.t1 - caption.t0 < minimum) return false
  return caption.tokens.join('') === caption.text
}
