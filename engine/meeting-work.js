/**
 * One exclusive write lease per meeting tree.
 *
 * Heavy jobs (refine, diarize, re-cut, voiceprint enrollment/matching) hold a
 * lease across their awaits. Synchronous edits acquire, mutate and release in
 * one turn, so JavaScript's run-to-completion rule turns the check and the write
 * into one atomic decision. A re-cut child shares its original's lease: both
 * write that child and read the original's recording.
 */
import { basename, dirname } from 'node:path'

const lockDirOf = dir => (dir && basename(dir) === 'recut' ? dirname(dir) : dir)

export function createMeetingWork() {
  const leases = new Map()
  let nextId = 0

  const service = {
    /** The lease blocking this meeting, if any. */
    owner: dir => {
      const lease = leases.get(lockDirOf(dir))
      return lease ? { kind: lease.kind, id: lease.id } : null
    },
    isBusy: dir => leases.has(lockDirOf(dir)),
    /**
     * Take the meeting's lease, or return null when another operation owns it.
     * @param {string} dir
     * @param {string} kind
     */
    acquire: (dir, kind) => {
      const key = lockDirOf(dir)
      if (!key || leases.has(key)) return null
      const lease = { id: ++nextId, key, dir, kind }
      leases.set(key, lease)
      return lease
    },
    /** Release only the exact lease handed out by acquire. */
    release: lease => {
      if (lease && leases.get(lease.key)?.id === lease.id) leases.delete(lease.key)
    },
    /** True when `lease` still owns its meeting. */
    holds: lease => Boolean(lease && leases.get(lease.key)?.id === lease.id),
  }
  return service
}
