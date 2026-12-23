/** Engine state ownership and the pure /state projection used by the status route. */
import assert from 'node:assert/strict'
import { createDiarization } from '../engine/diarization.js'
import { createMinutesService } from '../engine/minutes-state.js'
import { createRecut } from '../engine/recut-job.js'
import { createRefinementService } from '../engine/refine-state.js'
import { createRuntimeState } from '../engine/runtime-state.js'
import { buildStateView } from '../engine/state-view.js'

const first = createRuntimeState()
const second = createRuntimeState()
assert.equal(first.status, 'idle')
assert.deepEqual(first.captions, [])
assert.notEqual(first.captions, second.captions, 'a second runtime must not share caption storage')
assert.notEqual(first.tracks, second.tracks, 'a second runtime must not share its track list')
assert.deepEqual(first.partials, [])
assert.notEqual(first.partials, second.partials, 'a second runtime must not share provisional caption storage')
first.captions.push({ id: 's0001' })
first.tracks.push('mic')
assert.deepEqual(second.captions, [])
assert.deepEqual(second.tracks, [])
for (const field of ['remoteAudioPort', 'remoteAudioToken', 'remoteAudio']) {
  assert.equal(field in first, false, `${field} is owned by the sidecar service`)
}

// A long-running service owns its own activity/progress fields. The flat `/state`
// fields are a projection, not shared storage another module may mutate.
const recut = createRecut({})
assert.deepEqual(recut.view(), { active: false, progress: null })
assert.equal(recut.isActive(), false)
assert.equal('recutting' in first, false, 're-cut job state is owned by its service')
const diarization = createDiarization({})
assert.deepEqual(diarization.view(), { active: false, dir: null, revision: 0, progress: null })
assert.equal(diarization.isActive(), false)
assert.equal('diarizing' in first, false, 'speaker-separation job state is owned by its service')
for (const field of ['minutesRequest', 'minutesRequestDir', 'minutesGenerating', 'minutesError']) {
  assert.equal(field in first, false, `${field} is owned by the minutes service`)
}
for (const field of ['refining', 'refineDir', 'refineRev', 'refineSkipped', 'progress']) {
  assert.equal(field in first, false, `${field} is owned by the refinement service`)
}
assert.equal('download' in first, false, 'download state is owned by the download service')
assert.deepEqual(createRefinementService().view(), {
  active: false,
  dir: null,
  revision: 0,
  skipped: null,
  progress: null,
})

// The projection is a complete snapshot of what /state promises the page. Pin
// field names: a removal or rename is a client-visible contract change.
const state = createRuntimeState()
state.status = 'recording'
state.dir = '/meetings/20260101-000000'
state.startedAt = 123
state.seq = 9
state.captions = [{ id: 's0001' }, { id: 's0002' }, { id: 's0003' }, { id: 's0004' }, { id: 's0005' }]
state.partials = [{ source: 'mic', t0: 1.2, t1: 2, text: '正在识别', lang: 'zh' }]
state.speakerCount = 3
state.speakerQuality = { accepted: true }
state.speakerTracks = { mic: 2 }
state.diarizationRev = 4
state.speakerNamesRev = 3
state.translateRetry = 2
state.translationRev = 7
state.remoteMeeting = undefined
state.tracks = ['mic']
state.llmRoutes = [{ provider: 'fake', models: [] }]

const settings = {
  translateTo: ['zh', 'en'],
  minutesModel: 'minutes-model',
  minutesLanguage: 'ja',
  minutesEffort: 'high',
  expectedSpeakers: '2',
  micExpectedSpeakers: 2,
  remoteExpectedSpeakers: 1,
  translateModel: 'translate-model',
  translateEffort: 'low',
  translateContext: '3',
  retranslateModel: 'retranslate-model',
  retranslateEffort: 'max',
  retranslateBudget: 9000,
  remoteMeeting: true,
  micProcessing: 'raw',
  micDeviceId: 'device-1',
}
const capabilities = {
  whisper: { available: true },
  diarization: { available: true },
  models: { core: { installed: true } },
}
const support = { platform: 'win32', arch: 'x64', whisper: true, recut: true, overlay: true, systemAudio: true }
const translation = { pending: 2, failed: 1 }
translation.retry = 4
const retranslate = { active: false, total: 0, done: 0, failed: 0 }
const minutes = createMinutesService()
minutes.request(state.dir)
minutes.recordGenerated({ dir: state.dir, currentDir: state.dir, error: 'failed' })
const refinement = {
  active: true,
  dir: state.dir,
  revision: 5,
  skipped: null,
  progress: { phase: 'refining', percent: 30 },
}
const view = buildStateView({
  state,
  settings,
  capabilities,
  support,
  translation,
  retranslate,
  recut: { active: true, progress: { phase: 'recut-segmenting', percent: 50 } },
  speakerJob: { active: true, dir: state.dir, revision: 2, progress: { done: 1, total: 2 } },
  minutes: minutes.view(),
  refinement,
  remoteAudioState: { port: 43000, token: 'secret', audio: { status: 'ready' } },
  downloadState: null,
  overlayLines: 3,
  caps: { stateCaptionWindow: 3 },
})

assert.deepEqual(Object.keys(view), [
  'status',
  'dir',
  'startedAt',
  'count',
  'countTotal',
  'diarizing',
  'diarizeDir',
  'diarizeRev',
  'diarizeProgress',
  'speakerQuality',
  'speakerTracks',
  'diarizationRev',
  'speakerNamesRev',
  'recutting',
  'recutProgress',
  'refining',
  'refineDir',
  'refineRev',
  'progress',
  'skipped',
  'whisper',
  'diarization',
  'models',
  'support',
  'download',
  'translateTo',
  'overlayLines',
  'minutesModel',
  'minutesLanguage',
  'minutesEffort',
  'expectedSpeakers',
  'micExpectedSpeakers',
  'remoteExpectedSpeakers',
  'minutesRequest',
  'minutesGenerating',
  'minutesError',
  'minutesRequestDir',
  'minutesPreview',
  'translateModel',
  'translateEffort',
  'translateContext',
  'translateRetry',
  'translation',
  'retranslateModel',
  'retranslateEffort',
  'retranslateBudget',
  'retranslate',
  'remoteMeeting',
  'remoteAudioPort',
  'remoteAudioToken',
  'remoteAudio',
  'tracks',
  'micProcessing',
  'micDeviceId',
  'llmRoutes',
  'speakers',
  'captions',
  'partials',
])
assert.equal(view.status, 'recording')
assert.equal(view.count, 5, 'count is the in-memory caption array length')
assert.equal(view.countTotal, 9, 'countTotal keeps counting beyond the in-memory cap')
assert.deepEqual(view.captions, [{ id: 's0003' }, { id: 's0004' }, { id: 's0005' }])
assert.notEqual(view.captions, state.captions, 'the response gets a copy of the bounded window')
assert.equal(state.captions.length, 5, 'building a snapshot must not trim live state')
assert.deepEqual(view.partials, [{ source: 'mic', t0: 1.2, t1: 2, text: '正在识别', lang: 'zh' }])
assert.notEqual(view.partials, state.partials, 'the response gets a copy of the provisional lines')
assert.equal(view.expectedSpeakers, 2)
assert.equal(view.translateContext, 3)
assert.equal(view.remoteMeeting, true)
assert.equal(view.speakers, 3)
assert.equal(view.translateRetry, 4)
assert.equal(view.diarizing, true)
assert.equal(view.diarizeDir, state.dir)
assert.equal(view.diarizeRev, 2)
assert.equal(view.diarizationRev, 4)
assert.equal(view.speakerNamesRev, 3)
assert.deepEqual(view.diarizeProgress, { done: 1, total: 2 })
assert.equal(view.recutting, true)
assert.deepEqual(view.recutProgress, { phase: 'recut-segmenting', percent: 50 })
assert.deepEqual(view.translation, translation)
assert.deepEqual(view.retranslate, retranslate)
assert.equal(view.translationRev, undefined, 'internal revision stays out of the visible snapshot')
assert.equal(view.remoteAudioToken, 'secret')
assert.equal(view.minutesGenerating, false)
assert.equal(view.minutesPreview, null, 'no transient draft is exposed once generation finished')
assert.equal(view.support.overlay, true)
assert.equal(view.overlayLines, 3)

// Missing optional state/settings use the same safe fallbacks as the old route.
const minimal = buildStateView({
  state: createRuntimeState(),
  settings: {},
  capabilities: { whisper: null, diarization: null, models: null },
  support,
  translation: null,
  retranslate: null,
  recut: { active: false, progress: null },
  speakerJob: { active: false, dir: null, revision: 0, progress: null },
  minutes: createMinutesService().view(),
  refinement: createRefinementService().view(),
  remoteAudioState: { port: null, token: null, audio: { status: 'off' } },
  downloadState: null,
  overlayLines: 3,
  caps: { stateCaptionWindow: 300 },
})
assert.equal(minimal.translateTo, 'off')
assert.equal(minimal.minutesModel, 'auto')
assert.equal(minimal.minutesLanguage, 'auto')
assert.equal(minimal.minutesEffort, 'auto')
assert.equal(minimal.expectedSpeakers, 0)
assert.equal(minimal.translateModel, 'auto')
assert.equal(minimal.translateEffort, 'off')
assert.equal(minimal.translateContext, 2)
assert.equal(minimal.retranslateModel, 'auto')
assert.equal(minimal.retranslateEffort, 'auto')
assert.equal(minimal.retranslateBudget, 8000)
assert.equal(minimal.remoteMeeting, false)
assert.equal(minimal.micProcessing, 'clean')
assert.equal(minimal.micDeviceId, '')
assert.equal(minimal.remoteAudio.status, 'off')
assert.deepEqual(minimal.captions, [])
assert.deepEqual(minimal.partials, [])

console.log('runtime state and /state projection: all assertions passed')
