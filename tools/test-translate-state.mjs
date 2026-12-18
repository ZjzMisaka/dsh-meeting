/**
 * Translation service state machine without starting an engine or calling a model.
 * The service owns live retry/progress/backfill state and the manual retranslation job.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntimeState } from '../engine/runtime-state.js'
import { createTranslate } from '../engine/translate.js'
import { createMeetingWork } from '../engine/meeting-work.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-translate-state-'))
try {
  const dir = join(root, '20260101-000000')
  mkdirSync(dir)
  const state = createRuntimeState()
  const settings = {
    translateTo: ['ja'],
    translateContext: 2,
    translateModel: 'translate-model',
    translateEffort: 'off',
    retranslateModel: 'retranslate-model',
    retranslateEffort: 'high',
    retranslateBudget: 9000,
  }
  const broadcasts = []
  const runtime = {
    root,
    meetingWork: createMeetingWork(),
    refinement: { isActive: () => false },
    diarization: { isActive: () => false },
    recut: { isActive: () => false },
    state,
    settings,
    overlayLineCount: () => 3,
    paginationLimit: () => 64,
    broadcast: message => broadcasts.push(message),
  }
  state.dir = dir
  state.status = 'idle'
  state.captions = [
    { id: 's0001', seq: 1, t0: 0, t1: 1, text: 'first', lang: 'en', at: 1 },
    { id: 's0002', seq: 2, t0: 1, t1: 2, text: 'second', lang: 'en', at: 2 },
  ]
  state.seq = 2
  const service = createTranslate(runtime)
  service.epoch.set('ja', 0)

  // Job fields belong to the service, not to the flat runtime state.
  for (const field of ['translateRetry', 'translateProgress', 'backfillUntil', 'retranslate', 'retranslateRev']) {
    assert.equal(field in state, false, `${field} must not be stored in flat runtime state`)
  }
  assert.equal(service.translationRevision(), 0)
  assert.equal(service.isRetranslating(), false)
  assert.equal(service.retranslateDirectory(), null)
  assert.deepEqual(service.retranslateView(), {
    active: false,
    jobId: null,
    dir: null,
    total: 0,
    done: 0,
    failed: 0,
    rev: 0,
  })

  // Automatic translation bookkeeping.
  assert.equal(service.view().retry, 0)
  assert.equal(service.retry(), 1, 'retry returns the new token')
  assert.equal(service.view().retry, 1)
  state.status = 'recording'
  assert.equal(service.recordProgress({ dir, failed: [{ id: 's0001', langs: ['ja'], reason: 'provider' }] }), 1)
  assert.equal(service.view().failed, 1)
  assert.deepEqual(service.view().failedItems, [{ id: 's0001', langs: ['ja'], reason: 'provider' }])
  assert.equal(service.retry(), 2, 'retrying advances the token again')
  assert.equal(service.view().failed, 0, 'retry clears the previous failure list')

  // Stopping opens the bounded automatic backfill window; resetting closes it.
  state.status = 'idle'
  service.markStopped(true)
  assert.equal(service.view().mode, 'backfill')
  assert.equal(typeof service.view().backfillUntil, 'number')
  service.resetForNewMeeting()
  assert.equal(service.view().mode, 'off')
  assert.equal(service.view().backfillUntil, null)
  assert.equal(service.view().retry, 2, 'the host retry token is independent of one meeting')
  service.markStopped(false)
  assert.equal(service.view().backfillUntil, null)

  // Live translation batches share the revision used by caption polling.
  const first = state.captions[0]
  const second = state.captions[1]
  service.recordLiveTranslation([first])
  assert.equal(service.translationRevision(), 1)
  assert.equal(first.trRev, 1)
  assert.equal('trRev' in second, false)
  service.recordLiveTranslation([first, second])
  assert.equal(service.translationRevision(), 2)
  assert.equal(first.trRev, 2)
  assert.equal(second.trRev, 2)

  // Manual retranslation: the service starts, advances and finishes the job.
  service.markStopped(true)
  const started = service.beginRetranslation({ langs: ['ja'] })
  assert.equal(started.error, undefined)
  assert.equal(started.view.active, true)
  assert.equal(started.view.dir, dir)
  assert.equal(started.view.total, 2)
  assert.equal(started.view.rev, 0, 'a new job starts its per-job revision at zero')
  assert.equal(started.view.model, 'retranslate-model')
  assert.equal(started.view.effort, 'high')
  assert.equal(started.view.budget, 9000)
  const jobId = started.view.jobId
  assert.equal(typeof jobId, 'string')
  assert.equal(service.isRetranslating(), true)
  assert.equal(runtime.meetingWork.owner(dir)?.kind, 'retranslate')
  assert.equal(service.retranslateDirectory(), dir)
  assert.equal(service.view().backfillUntil, null, 'manual retranslation supersedes automatic backfill')
  assert.equal(service.beginRetranslation({ langs: ['ja'] }).error, 'already-running')
  assert.equal(broadcasts.at(-1).type, 'retranslate')

  const queued = service.queue(10)
  assert.equal(queued.items.length, 2)
  assert.deepEqual(queued.items[0].langs, ['ja'])
  assert.equal(queued.items[0].text, 'first')
  const applied = service.applyResults({ jobId, items: [{ id: 's0001', lang: 'ja', text: '最初' }] })
  assert.deepEqual(applied, { applied: 1, done: 1 })
  assert.equal(first.translations.ja, '最初')
  assert.equal(service.translationRevision(), 3)
  assert.equal(first.trRev, 3)
  assert.equal(service.retranslateView().done, 1)
  assert.equal(service.retranslateView().rev, 1)
  assert.equal(
    broadcasts.some(message => message.type === 'translations'),
    true,
  )
  assert.equal(JSON.parse(readFileSync(join(dir, 'translations.json'), 'utf8')).s0001.ja, '最初')

  assert.equal(service.reportFailures({ jobId, failed: [{ id: 's0002', reason: 'timeout' }] }), 1)
  assert.equal(service.retranslateView().failed, 1)
  assert.equal(service.retranslateView().rev, 2)
  assert.deepEqual(service.retranslateView().failedItems, [{ id: 's0002', langs: ['ja'], reason: 'timeout' }])
  assert.equal(service.finish(jobId), true)
  assert.equal(service.isRetranslating(), false)
  assert.equal(runtime.meetingWork.isBusy(dir), false, 'finishing releases the meeting write lease')
  assert.equal(service.retranslateView().active, false)
  assert.equal(service.finish(jobId), false, 'finishing twice is a no-op')
  assert.equal(service.cancel('late', jobId), false, 'a finished job cannot be canceled')
  assert.equal(service.retranslateView().rev, 3)

  // A new recording cancels an active manual job and resets live bookkeeping.
  const next = service.beginRetranslation({})
  assert.equal(next.error, undefined)
  assert.equal(next.view.rev, 0)
  service.resetForNewMeeting()
  assert.equal(service.isRetranslating(), false)
  assert.equal(runtime.meetingWork.isBusy(dir), false, 'canceling releases the meeting write lease')
  assert.equal(service.retranslateView().canceled, true)
  assert.equal(service.retranslateView().error, 'a new meeting started')

  // Invalid start requests are returned without replacing the finished job.
  assert.deepEqual(service.beginRetranslation({ langs: [] }), { error: 'no-targets', status: 400 })
  const otherLease = runtime.meetingWork.acquire(dir, 'recut')
  assert.ok(otherLease)
  assert.deepEqual(service.beginRetranslation({ langs: ['ja'] }), { error: 'meeting-busy', status: 409 })
  runtime.meetingWork.release(otherLease)

  console.log('translation service state: automatic bookkeeping and manual job lifecycle passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
