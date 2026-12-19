/**
 * Revisions that make the cached full transcript older than the current state.
 * Name-only edits have their own revision because they rewrite speakerName
 * without recomputing the diarization report.
 */
export const fullCaptionsStale = (previous, next) =>
  ['diarizationRev', 'refineRev', 'speakerNamesRev'].some(key => (previous?.[key] ?? 0) !== (next?.[key] ?? 0))
