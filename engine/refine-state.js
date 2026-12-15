/**
 * Whisper refinement job state: reservation before finalization, progress,
 * skipped/failed reason and the completion revision used by page notices.
 */
export function createRefinementService() {
  const service = {}
  let active = false
  let dir = null
  let revision = 0
  let skipped = null
  let progress = null

  service.view = () => ({ active, dir, revision, skipped, progress })
  service.isActive = () => active
  /** Claim the refinement slot before scheduling the automatic final pass. */
  service.reserve = () => {
    active = true
  }
  /** Release the slot without recording a completed pass. */
  service.release = () => {
    active = false
  }
  service.begin = targetDir => {
    active = true
    dir = targetDir
    skipped = null
    progress = { phase: 'refining', percent: 0, elapsed: 0 }
  }
  service.clearSkipped = () => {
    skipped = null
  }
  service.skip = record => {
    skipped = record
  }
  service.fail = targetDir => {
    skipped = { code: 'failed', dir: targetDir }
  }
  /** Advance progress monotonically; returns whether a broadcast is warranted. */
  service.setProgress = fraction => {
    const percent = Math.min(99, Math.max(0, Math.round(fraction)))
    if (percent <= (progress?.percent ?? 0)) return false
    progress = { phase: 'refining', percent }
    return true
  }
  /** Complete a pass and bump the revision used by page notices. */
  service.finish = () => {
    active = false
    dir = null
    revision += 1
    progress = null
  }
  /** Clear job-only fields for a new meeting; retain revision/dir semantics. */
  service.resetForNewMeeting = () => {
    active = false
    skipped = null
    progress = null
  }
  return service
}
