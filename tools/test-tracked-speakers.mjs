/**
 * Track-aware speaker service, with the embedding worker stubbed out.
 *
 * Checks the behaviour that matters beyond the model: two source namespaces,
 * separate expected counts, and a weak verdict on one track not clearing or
 * blocking the other.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDiarization, loadSpeakerNames, saveSpeakerNames, applySpeakerNames } from '../engine/diarization.js'
import { createMeetingWork } from '../engine/meeting-work.js'
import { readJsonl } from '../engine/meeting-files.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-tracks-'))
const fakeModels = join(root, 'models')
const fakeDiarization = join(fakeModels, 'diarization', 'community1')
mkdirSync(fakeDiarization, { recursive: true })
writeFileSync(join(fakeDiarization, 'segmentation-3.0.onnx'), '')
writeFileSync(join(fakeDiarization, 'embedding-resnet34.onnx'), '')
writeFileSync(join(fakeDiarization, 'plda-params-vbx.json'), '{}')
const caption = (id, source, t0) => ({ id, seq: Number(id.slice(1)), source, t0, t1: t0 + 1.5, text: id, lang: 'zh' })

function fixture(name, expected = {}, { rejectWhenForced = false } = {}) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'tracks.json'),
    JSON.stringify({
      version: 1,
      sampleRate: 16000,
      tracks: [
        { source: 'mic', file: 'mic.wav', samples: 16000 },
        { source: 'remote', file: 'remote.wav', samples: 16000 },
      ],
    }),
  )
  writeFileSync(join(dir, 'mic.wav'), '')
  writeFileSync(join(dir, 'remote.wav'), '')
  const state = { diarizing: false, dir, captions: [], speakerCount: 0, speakerQuality: null, speakerTracks: null }
  const settings = { micExpectedSpeakers: 0, remoteExpectedSpeakers: 0, expectedSpeakers: 0, ...expected }
  const runtime = {
    root,
    meetingWork: createMeetingWork(),
    models: fakeModels,
    state,
    settings,
    broadcast() {},
    store: {
      readSpeakerReport() {
        try {
          return JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8'))
        } catch {
          return null
        }
      },
    },
  }
  const service = createDiarization(runtime)
  const calls = []
  service.runWorker = async (target, captions, options, onProgress) => {
    calls.push({
      target,
      ids: captions.map(item => item.id),
      requested: options.requestedSpeakers,
      wavPath: options.wavPath,
    })
    onProgress(1, 1)
    if (options.wavPath.endsWith('remote.wav') && settings.remoteExpectedSpeakers === 0) {
      return {
        assignments: captions.map(item => ({ id: item.id, speaker: null, confidence: 0 })),
        quality: { silhouette: 0.01, maxShare: 0.99, lowConfidence: true, speakers: 1, units: captions.length },
        groups: [],
      }
    }
    return {
      assignments: captions.map((item, index) => ({
        id: item.id,
        speaker: (index % (options.requestedSpeakers || 2)) + 1,
        confidence: 0.9,
      })),
      quality: {
        silhouette: 0.62,
        maxShare: 0.55,
        // Expected counts above 1 are hints now; the automatic verdict stands.
        lowConfidence: rejectWhenForced && options.requestedSpeakers > 1,
        speakers: options.requestedSpeakers || 2,
        units: captions.length,
      },
      groups: [],
    }
  }
  return { dir, runtime, service, calls, state, settings }
}

try {
  // Auto mode, one good side and one rejected side: the good side stays stored.
  {
    const f = fixture('independent', {})
    const captions = [
      caption('s0001', 'mic', 0),
      caption('s0002', 'mic', 3),
      caption('s0003', 'remote', 1),
      caption('s0004', 'remote', 4),
    ]
    f.state.captions = captions
    f.runtime.store.readCaptions = () => captions
    writeFileSync(join(f.dir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c)).join('\n') + '\n')
    const result = await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    assert.equal(result.ok, true)
    assert.equal(f.calls.length, 2)
    assert.deepEqual(
      f.calls.map(call => call.requested),
      [0, 0],
    )
    assert(
      captions.filter(c => c.source === 'mic').every(c => c.speaker >= 1),
      'good mic track keeps its labels',
    )
    assert(
      captions.filter(c => c.source === 'remote').every(c => c.speaker == null),
      'rejected remote track has no labels',
    )
    const report = JSON.parse(readFileSync(join(f.dir, 'speakers.json'), 'utf8'))
    assert.equal(report.version, 3)
    assert.equal(report.count, 2)
    assert.equal(report.tracks.mic.count, 2)
    assert.equal(report.tracks.mic.quality.rejected, undefined)
    assert.equal(report.tracks.remote.quality.rejected, true)
    assert.equal(report.tracks.remote.count, 0)
    assert(f.state.speakerCount === 2)
    assert(f.state.speakerTracks.remote.quality.rejected === true)
    const saved = readJsonl(join(f.dir, 'transcript.final.jsonl'))
    assert.deepEqual(
      saved.map(c => c.source),
      ['mic', 'mic', 'remote', 'remote'],
    )
    assert.equal(saved[2].speaker, null, 'the rejected source is not given a stale speaker')
    console.log('independent per-track verdicts keep the good side ok')
  }

  // Explicit counts: 1 on mic is handled directly (no worker), 2 on remote is
  // passed to the worker as a requested hint without bypassing its confidence
  // decision.
  {
    const f = fixture('counts', { micExpectedSpeakers: 1, remoteExpectedSpeakers: 2 })
    const captions = [
      caption('s0001', 'mic', 0),
      caption('s0002', 'mic', 3),
      caption('s0003', 'remote', 1),
      caption('s0004', 'remote', 4),
    ]
    f.state.captions = captions
    writeFileSync(join(f.dir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c) + '\n').join(''))
    await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    assert.equal(f.calls.length, 1, 'mic expected=1 must not invoke clustering')
    assert.equal(f.calls[0].wavPath.endsWith('remote.wav'), true)
    assert.equal(f.calls[0].requested, 2)
    assert.deepEqual(
      captions.filter(c => c.source === 'mic').map(c => c.speaker),
      [1, 1],
    )
    assert.deepEqual(
      captions.filter(c => c.source === 'remote').map(c => c.speaker),
      [1, 2],
    )
    const report = JSON.parse(readFileSync(join(f.dir, 'speakers.json'), 'utf8'))
    assert.equal(report.tracks.mic.count, 1)
    assert.equal(report.tracks.remote.count, 2)
    assert.equal(report.count, 3)
    assert.equal(report.tracks.remote.quality.lowConfidence, false)
    assert.equal(report.tracks.remote.quality.rejected, undefined)

    // Names live in source-local namespaces: same number, different people.
    const names = { 'mic:1': '本地甲', 'remote:1': '远端乙', 'remote:2': '远端丙' }
    saveSpeakerNames(f.dir, names)
    applySpeakerNames(f.dir, captions)
    assert.equal(captions[0].speakerName, '本地甲')
    assert.equal(captions[2].speakerName, '远端乙')
    assert.equal(captions[3].speakerName, '远端丙')
    assert.deepEqual(Object.keys(loadSpeakerNames(f.dir)).sort(), Object.keys(names).sort())

    // Merging remote 1 into remote 2 renumbers only the remote namespace and
    // keeps the surviving target's name; microphone names and numbers survive.
    for (const c of captions) if (c.source === 'remote' && c.speaker === 1) c.speaker = 2
    f.service.renumber(f.dir, captions)
    applySpeakerNames(f.dir, captions)
    assert.deepEqual(
      captions.filter(c => c.source === 'mic').map(c => [c.speaker, c.speakerName]),
      [
        [1, '本地甲'],
        [1, '本地甲'],
      ],
    )
    assert(captions.filter(c => c.source === 'remote').every(c => c.speaker === 1 && c.speakerName === '远端丙'))
    console.log('per-source expected counts, names and renumbering ok')
  }

  // A requested count is not permission to keep a low-confidence result. The
  // new model estimates its own count; only expected=1 skips the worker.
  {
    const f = fixture('count-is-only-a-hint', { remoteExpectedSpeakers: 2 }, { rejectWhenForced: true })
    const captions = [caption('s0001', 'remote', 1), caption('s0002', 'remote', 4)]
    f.state.captions = captions
    writeFileSync(join(f.dir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c)).join('\n') + '\n')
    const result = await f.service.startTracked(f.dir, captions, ['remote'])
    assert.equal(f.calls[0].requested, 2, 'the hint still reaches the worker for reporting')
    assert.equal(result.tracks.remote.quality.rejected, true)
    assert.equal(result.tracks.remote.count, 0)
    assert(
      captions.every(c => c.speaker == null),
      'low-confidence labels from a hinted count are not stored',
    )
    console.log('expected counts above 1 remain hints and cannot bypass confidence ok')
  }

  // A rerun re-clusters people and may hand a different cluster the same number.
  // Saved names follow the same caption partition, never the bare number.
  {
    const f = fixture('name-rerun', { micExpectedSpeakers: 2, remoteExpectedSpeakers: 2 })
    const captions = [
      caption('s0001', 'mic', 0),
      caption('s0002', 'mic', 3),
      caption('s0003', 'remote', 1),
      caption('s0004', 'remote', 4),
    ]
    f.state.captions = captions
    writeFileSync(join(f.dir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c)).join('\n') + '\n')
    await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    assert.deepEqual(
      captions.map(c => c.speaker),
      [1, 2, 1, 2],
    )
    saveSpeakerNames(f.dir, {
      'mic:1': 'Alice',
      'mic:2': 'Bob',
      'remote:1': 'Carol',
      'remote:2': 'Dave',
    })
    applySpeakerNames(f.dir, captions)

    // The microphone clusters swap numbers: s0001 is still Alice's, now mic:2.
    const defaultWorker = f.service.runWorker
    f.service.runWorker = async (target, caps, options, onProgress) => {
      if (options.wavPath.endsWith('mic.wav')) {
        onProgress(1, 1)
        return {
          assignments: caps.map((c, i) => ({ id: c.id, speaker: i === 0 ? 2 : 1, confidence: 0.9 })),
          quality: { silhouette: 0.7, maxShare: 0.6, lowConfidence: false, speakers: 2, units: caps.length },
          groups: [],
        }
      }
      return defaultWorker(target, caps, options, onProgress)
    }
    await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    assert.deepEqual(
      captions.filter(c => c.source === 'mic').map(c => [c.speaker, c.speakerName]),
      [
        [2, 'Alice'],
        [1, 'Bob'],
      ],
      'names stay with the same captions after the cluster numbers swap',
    )
    assert.deepEqual(
      captions.filter(c => c.source === 'remote').map(c => c.speakerName),
      ['Carol', 'Dave'],
    )

    // Two old clusters merge into one new cluster: neither name can be trusted.
    f.service.runWorker = async (target, caps, options, onProgress) => {
      if (options.wavPath.endsWith('mic.wav')) {
        onProgress(1, 1)
        return {
          assignments: caps.map(c => ({ id: c.id, speaker: 1, confidence: 0.9 })),
          quality: { silhouette: 0.7, maxShare: 0.9, lowConfidence: false, speakers: 1, units: caps.length },
          groups: [],
        }
      }
      return defaultWorker(target, caps, options, onProgress)
    }
    await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    assert.deepEqual(
      captions.filter(c => c.source === 'mic').map(c => [c.speaker, c.speakerName]),
      [
        [1, undefined],
        [1, undefined],
      ],
      'a merged cluster does not inherit either old name',
    )
    assert.deepEqual(
      captions.filter(c => c.source === 'remote').map(c => c.speakerName),
      ['Carol', 'Dave'],
      'names on an unchanged track are unaffected',
    )
    console.log('speaker names follow the caption partition across reruns ok')
  }

  // A vanished source recording must fail before clearing the good stored
  // report and labels it had. The route also refuses it before starting.
  {
    const f = fixture('missing-source', { micExpectedSpeakers: 1, remoteExpectedSpeakers: 1 })
    const captions = [caption('s0001', 'mic', 0), caption('s0002', 'remote', 1)]
    f.state.captions = captions
    await f.service.startTracked(f.dir, captions, ['mic', 'remote'])
    const reportBefore = readFileSync(join(f.dir, 'speakers.json'), 'utf8')
    const finalBefore = readFileSync(join(f.dir, 'transcript.final.jsonl'), 'utf8')
    rmSync(join(f.dir, 'remote.wav'))
    await assert.rejects(
      () => f.service.startTracked(f.dir, captions, ['mic', 'remote']),
      /missing source recording: remote/,
    )
    assert.deepEqual(
      captions.map(c => c.speaker),
      [1, 1],
      'existing labels survive a failed rerun',
    )
    assert.equal(readFileSync(join(f.dir, 'speakers.json'), 'utf8'), reportBefore)
    assert.equal(readFileSync(join(f.dir, 'transcript.final.jsonl'), 'utf8'), finalBefore)
    assert.deepEqual(await f.service.start(f.dir), { error: 'missing-track', sources: ['remote'] })
  }

  // Legacy single-stream meetings keep their old numeric namespace, top-level
  // quality and report shape; the per-source fields do not leak into them.
  {
    const dir = join(root, 'legacy')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'audio.wav'), '')
    const state = { diarizing: false, dir, captions: [], speakerCount: 0, speakerQuality: null, speakerTracks: null }
    const runtime = {
      root,
      meetingWork: createMeetingWork(),
      models: fakeModels,
      state,
      settings: { expectedSpeakers: 0, micExpectedSpeakers: 2, remoteExpectedSpeakers: 0 },
      broadcast() {},
      store: {
        readSpeakerReport: () => JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8')),
      },
    }
    const service = createDiarization(runtime)
    service.runWorker = async (target, caps, options) => {
      assert.equal(options.wavPath.endsWith('audio.wav'), true)
      assert.equal(options.requestedSpeakers, 2)
      return {
        assignments: caps.map((c, i) => ({ id: c.id, speaker: i + 1, confidence: 0.9 })),
        quality: { silhouette: 0.7, maxShare: 0.6, lowConfidence: false, speakers: 2, units: caps.length },
        groups: caps.map((c, i) => ({ speaker: i + 1, captions: 1, seconds: 1.5 })),
      }
    }
    const legacyCaptions = [
      { id: 's0001', seq: 1, t0: 0, t1: 1.5, text: '一', lang: 'zh' },
      { id: 's0002', seq: 2, t0: 3, t1: 4.5, text: '二', lang: 'zh' },
    ]
    state.captions = legacyCaptions
    writeFileSync(join(dir, 'transcript.jsonl'), legacyCaptions.map(c => JSON.stringify(c)).join('\n') + '\n')
    const result = await service.start(dir)
    assert.equal(result.ok, true)
    assert.equal(service.isActive(), false, 'the job releases its active flag after finishing')
    assert.equal(service.view().progress, null, 'progress is cleared when the job finishes')
    assert.equal(service.view().dir, dir, 'the last job directory remains for notice scoping')
    assert.equal(service.view().revision, 1, 'a started pass advances the job revision')
    assert.deepEqual(
      legacyCaptions.map(c => c.speaker),
      [1, 2],
    )
    const report = JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8'))
    assert.equal(report.version, 2)
    assert.equal(report.quality.silhouette, 0.7)
    assert.equal(report.tracks, undefined)
    assert.deepEqual(
      report.groups.map(g => [g.speaker, g.source]),
      [
        [1, undefined],
        [2, undefined],
      ],
    )
    const names = { 1: '甲', 2: '乙' }
    saveSpeakerNames(dir, names)
    applySpeakerNames(dir, legacyCaptions)
    assert.deepEqual(
      legacyCaptions.map(c => c.speakerName),
      ['甲', '乙'],
    )
    legacyCaptions[1].speaker = 1
    service.renumber(dir, legacyCaptions)
    const saved = service.saveEdited(dir, legacyCaptions)
    assert.equal(saved.count, 1)
    assert.equal(saved.groups[0].source, undefined)
    assert.equal(JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8')).quality.silhouette, 0.7)

    // Legacy expected=1 must also be a direct one-group answer. It previously
    // fell through to automatic clustering because only >1 was forced.
    const oneDir = join(root, 'legacy-one')
    mkdirSync(oneDir, { recursive: true })
    writeFileSync(join(oneDir, 'audio.wav'), '')
    const oneState = {
      diarizing: false,
      dir: oneDir,
      captions: [],
      speakerCount: 0,
      speakerQuality: null,
      speakerTracks: null,
    }
    const oneRuntime = {
      root,
      meetingWork: createMeetingWork(),
      models: fakeModels,
      state: oneState,
      settings: { expectedSpeakers: 0, micExpectedSpeakers: 1, remoteExpectedSpeakers: 0 },
      broadcast() {},
      store: {
        readSpeakerReport: () => JSON.parse(readFileSync(join(oneDir, 'speakers.json'), 'utf8')),
      },
    }
    const oneService = createDiarization(oneRuntime)
    oneService.runWorker = async () => {
      throw new Error('expected=1 must not invoke clustering')
    }
    const oneCaptions = [
      { id: 's0001', seq: 1, t0: 0, t1: 1.5, text: '一', lang: 'zh' },
      { id: 's0002', seq: 2, t0: 3, t1: 4.5, text: '二', lang: 'zh' },
    ]
    oneState.captions = oneCaptions
    writeFileSync(join(oneDir, 'transcript.jsonl'), oneCaptions.map(c => JSON.stringify(c)).join('\n') + '\n')
    const oneResult = await oneService.start(oneDir)
    assert.equal(oneResult.ok, true)
    assert.deepEqual(
      oneCaptions.map(c => c.speaker),
      [1, 1],
    )
    assert.equal(oneResult.quality.forced, true)
    assert.equal(oneResult.groups.length, 1)
    console.log('legacy single-stream meetings keep their old namespace and report ok')
  }

  // Diarizing a saved meeting must not clear or replace the live meeting's
  // speaker projection. The old condition wrote a saved meeting's reports into
  // state.speakerTracks and wiped its quality before the job even started.
  {
    const f = fixture('saved-target', { micExpectedSpeakers: 1, remoteExpectedSpeakers: 1 })
    const liveDir = join(root, 'live-owner')
    mkdirSync(liveDir, { recursive: true })
    const liveQuality = { silhouette: 0.9, speakers: 2 }
    const liveTracks = { mic: { count: 2, quality: { silhouette: 0.9 }, groups: [] } }
    f.state.dir = liveDir
    f.state.speakerQuality = liveQuality
    f.state.speakerTracks = liveTracks
    f.state.speakerCount = 2
    const captions = [caption('s0001', 'mic', 0), caption('s0002', 'mic', 3)]
    f.state.captions = captions
    writeFileSync(join(f.dir, 'transcript.jsonl'), captions.map(item => JSON.stringify(item)).join('\n') + '\n')
    const held = f.runtime.meetingWork.acquire(f.dir, 'recut')
    assert.deepEqual(await f.service.start(f.dir), { error: 'meeting-busy' }, 'a re-cut blocks diarization')
    f.runtime.meetingWork.release(held)
    const result = await f.service.start(f.dir)
    assert.equal(result.ok, true)
    assert.equal(f.state.dir, liveDir)
    assert.equal(f.state.speakerQuality, liveQuality, 'the live quality object was not cleared')
    assert.equal(f.state.speakerTracks, liveTracks, 'a saved report did not replace live tracks')
    assert.equal(f.state.speakerCount, 2)
    assert.equal(JSON.parse(readFileSync(join(f.dir, 'speakers.json'), 'utf8')).tracks.mic.count, 1)
    assert.equal(f.runtime.meetingWork.isBusy(f.dir), false, 'the job released its meeting lease')
  }

  console.log('tracked speakers: all checks passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
