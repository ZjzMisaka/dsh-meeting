/**
 * What the host may translate on its own.
 *
 * Two independent questions decide it, and keeping them apart is what makes the
 * behaviour explainable:
 *
 *   - When. A live meeting is translated as it is spoken. A finished meeting
 *     keeps accepting automatic backfill only inside a short window after it
 *     stops, so a page reload or a restart never starts spending tokens on last
 *     week's recording.
 *   - What. A target language only covers the lines spoken after it was turned
 *     on. Adding a language later therefore never reads as "this meeting needs a
 *     backfill"; the lines it predates are left to the manual retranslation.
 *
 * Nothing here touches the manual path: retranslation ignores both rules, since
 * the user asked for it explicitly.
 */

/** How long a finished meeting keeps accepting automatic backfill. */
export const BACKFILL_WINDOW_MS = 30 * 60 * 1000

/**
 * Remember when each target language was turned on, and forget the ones turned
 * off: removing and restoring a language must count as a new target, not as an
 * excuse to re-translate the meeting.
 *
 * @param {string[]} previous targets the engine had before this change
 * @param {string[]} next targets it has now
 * @param {Map<string, number>} epochs current bookkeeping
 * @param {number} now
 * @returns {Map<string, number>}
 */
export function epochsFor(previous, next, epochs, now) {
  const map = new Map(epochs)
  const before = new Set(previous)
  const after = new Set(next)
  for (const lang of after) if (!before.has(lang)) map.set(lang, now)
  for (const lang of [...map.keys()]) if (!after.has(lang)) map.delete(lang)
  return map
}

/**
 * `live` while recording, `backfill` only inside the window opened when the
 * meeting stops, otherwise `off`. A restored meeting has no window, so opening
 * one is never a reason to translate.
 *
 * @param {{status: string, backfillUntil: number|null, now: number}} input
 * @returns {'live'|'backfill'|'off'}
 */
export function autoMode({ status, backfillUntil, now }) {
  if (status === 'recording') return 'live'
  return Number(backfillUntil) > now ? 'backfill' : 'off'
}

/** A caption older than the moment its target language was turned on is not its business. */
export function langEligible(caption, lang, epochs) {
  const since = epochs.get(lang)
  if (since === undefined) return false
  return Number(caption.at ?? 0) >= since
}

/**
 * Targets this caption may still receive automatically: missing, not its own
 * language, and turned on before the line was spoken.
 *
 * @param {{text?: string, lang?: string, at?: number, translations?: object}} caption
 * @param {string[]} targets
 * @param {Map<string, number>} epochs
 * @returns {string[]}
 */
export function autoMissing(caption, targets, epochs) {
  if (!caption || !caption.text) return []
  const existing = caption.translations ?? {}
  return targets.filter(lang => lang !== caption.lang && !existing[lang] && langEligible(caption, lang, epochs))
}
