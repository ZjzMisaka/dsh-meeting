/** Refinement job state owned by its service, independent of capture orchestration. */
import assert from 'node:assert/strict'
import { createRefinementService } from '../engine/refine-state.js'

const service = createRefinementService()
assert.deepEqual(service.view(), { active: false, dir: null, revision: 0, skipped: null, progress: null })
assert.equal(service.isActive(), false)

service.reserve()
assert.equal(service.isActive(), true)
service.release()
assert.equal(service.isActive(), false)
assert.equal(service.view().revision, 0, 'reserving and releasing without a pass does not bump the revision')

service.begin('/meetings/20260101-000000')
assert.equal(service.isActive(), true)
assert.equal(service.view().dir, '/meetings/20260101-000000')
assert.deepEqual(service.view().progress, { phase: 'refining', percent: 0, elapsed: 0 })
assert.equal(service.setProgress(0), false, 'zero does not replace the initial progress')
assert.equal(service.setProgress(25), true)
assert.deepEqual(service.view().progress, { phase: 'refining', percent: 25 })
assert.equal(service.setProgress(25), false, 'progress is monotonic')
assert.equal(service.setProgress(20), false, 'stale updates are ignored')
assert.equal(service.setProgress(99), true)
assert.equal(service.view().progress.percent, 99, 'the service caps progress below completion')
assert.equal(service.setProgress(150), false)

service.fail('/meetings/20260101-000000')
assert.deepEqual(service.view().skipped, { code: 'failed', dir: '/meetings/20260101-000000' })
service.finish()
assert.deepEqual(service.view(), {
  active: false,
  dir: null,
  revision: 1,
  skipped: { code: 'failed', dir: '/meetings/20260101-000000' },
  progress: null,
})

// Skip decisions are records, clearable independently, and remain visible until replaced.
service.clearSkipped()
assert.equal(service.view().skipped, null)
service.skip({ code: 'too-long', dir: '/meetings/a', minutes: 42, max: 30 })
assert.equal(service.view().skipped.code, 'too-long')
service.begin('/meetings/a')
assert.equal(service.view().skipped, null, 'a real pass clears any previous skip')
service.finish()
assert.equal(service.view().revision, 2)

// Starting a new meeting clears job flags but keeps the last pass revision/dir for notices.
service.reserve()
service.resetForNewMeeting()
assert.equal(service.isActive(), false)
assert.equal(service.view().progress, null)
assert.equal(service.view().skipped, null)
assert.equal(service.view().revision, 2)
assert.equal(service.view().dir, null)

const another = createRefinementService()
assert.equal(another.view().revision, 0)
another.reserve()
assert.equal(service.isActive(), false, 'runtimes never share refinement state')

console.log('refinement service state: reservation, progress, skip and completion passed')
