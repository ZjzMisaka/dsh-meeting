/** One exclusive write lease per meeting tree, shared by a re-cut and its original. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createMeetingWork } from '../engine/meeting-work.js'

const work = createMeetingWork()
const original = join('root', '20261219-060000')
const recut = join(original, 'recut')
assert.equal(work.isBusy(original), false)
const lease = work.acquire(original, 'diarize')
assert.ok(lease)
assert.equal(work.acquire(original, 'refine'), null, 'a second writer is refused')
assert.equal(work.acquire(recut, 'voiceprints'), null, 'the re-cut shares its original lease')
assert.equal(work.owner(recut)?.kind, 'diarize')
assert.equal(work.holds(lease), true)
work.release({ ...lease, id: lease.id + 1 })
assert.equal(work.isBusy(original), true, 'a stale release cannot clear a live lease')
work.release(lease)
assert.equal(work.isBusy(original), false)
assert.equal(work.holds(lease), false)
const next = work.acquire(recut, 'refine')
assert.equal(work.owner(original)?.kind, 'refine')
work.release(next)
assert.equal(work.acquire(null, 'diarize'), null, 'an unaddressed operation gets no global lock')
console.log('meeting work: exclusive, canonical and lease-checked ownership passed')
