/**
 * End-to-end tracked recording: interleaved mic + remote frames must become two
 * independent WAVs on a shared timeline, captions tagged with their source, and
 * per-source expected counts / names that never collide.
 *
 * Uses the real speech models, VAD, HTTP API and /ingest socket.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { readWav } from '../engine/lib/wav.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const MODELS = resolve(process.cwd(), process.argv[2] ?? join(ROOT, 'models'))
const PORT = 41996
const BASE = `http://127.0.0.1:${PORT}`
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-tracked-'))
const meetings = join(sandbox, 'meetings')
const data = join(sandbox, 'data')
mkdirSync(meetings, { recursive: true })
mkdirSync(data, { recursive: true })
// The dev checkout ships the ORT runtime beside models. Copy it into the
// throwaway data root so the optional re-cut branch runs without touching the
// real settings/state directory.
if (existsSync(join(ROOT, 'ort'))) cpSync(join(ROOT, 'ort'), join(data, 'ort'), { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(
  process.execPath,
  [
    join(ROOT, 'engine', 'server.js'),
    '--models',
    MODELS,
    '--root',
    meetings,
    '--data',
    data,
    '--port',
    String(PORT),
    '--segment-seconds',
    '4',
    '--token',
    '',
  ],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
)
let log = ''
child.stdout.on('data', chunk => (log += chunk))
child.stderr.on('data', chunk => (log += chunk))
child.on('exit', (code, signal) => {
  log += `\n[test] engine exit code=${code} signal=${signal}\n`
})

const getState = async () => (await fetch(`${BASE}/state`)).json()
const waitUntil = async (label, fn, attempts = 200) => {
  for (let i = 0; i < attempts; i++) {
    let value
    try {
      value = await fn()
    } catch {
      value = false
    }
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}\n${log}`)
}

try {
  await waitUntil('health', async () => {
    try {
      return (await fetch(`${BASE}/health`)).ok
    } catch {
      return false
    }
  })
  const started = await fetch(`${BASE}/start`, { method: 'POST' })
  assert.equal(started.status, 200)
  const dir = (await getState()).dir
  assert(dir, 'the engine created a meeting directory')

  const mic = readWav(join(ROOT, 'samples', 'zh.wav')).samples
  const remote = readWav(join(ROOT, 'samples', 'ja.wav')).samples
  const frames = Math.max(mic.length, remote.length)
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?tracks=mic,remote`)
  await new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  const chunk = 1600
  for (let at = 0; at < frames; at += chunk) {
    const size = Math.min(chunk, frames - at)
    const buf = Buffer.alloc(size * 4)
    for (let i = 0; i < size; i++) {
      const a = Math.max(-1, Math.min(1, mic[at + i] || 0))
      const b = Math.max(-1, Math.min(1, remote[at + i] || 0))
      buf.writeInt16LE(Math.round(a * 32767), i * 4)
      buf.writeInt16LE(Math.round(b * 32767), i * 4 + 2)
    }
    socket.send(buf, { binary: true })
    await sleep(2)
  }
  await sleep(300)
  socket.send(JSON.stringify({ type: 'stop' }))
  await waitUntil('finalize', async () => {
    const state = await getState()
    return state.status === 'idle' && !state.refining
  })
  socket.close()

  // Two independent mono recordings, the same frame count as the sent timeline.
  const manifest = JSON.parse(readFileSync(join(dir, 'tracks.json'), 'utf8'))
  assert.deepEqual(
    manifest.tracks.map(track => track.source),
    ['mic', 'remote'],
  )
  assert.equal(manifest.version, 1)
  assert(
    manifest.tracks.every(track => track.samples === frames),
    JSON.stringify(manifest.tracks),
  )
  assert(
    manifest.tracks.every(track => track.droppedSamples === 0),
    'a clean capture records no dropped frames',
  )
  const storedMic = readWav(join(dir, 'mic.wav')).samples
  const storedRemote = readWav(join(dir, 'remote.wav')).samples
  assert.equal(storedMic.length, frames)
  assert.equal(storedRemote.length, frames)
  const errorAt = (a, b, index) => Math.abs(a[index] - Math.round(b[index] * 32767) / 32768)
  assert(errorAt(storedMic, mic, 20000) < 1e-4, 'mic.wav holds the microphone samples')
  assert(errorAt(storedRemote, remote, 20000) < 1e-4, 'remote.wav holds the remote samples')
  assert(errorAt(storedMic, remote, 20000) > 0.001, 'mic.wav is not a copy of the remote source')
  const mixed = readWav(join(dir, 'audio.wav')).samples
  assert.equal(mixed.length, frames)
  assert(
    Math.abs(mixed[20000] - (storedMic[20000] + storedRemote[20000] * 0.7)) < 0.01,
    'audio.wav is the compatibility mix',
  )

  const state = await getState()
  assert.deepEqual(state.tracks, ['mic', 'remote'])
  const sources = new Set(state.captions.map(caption => caption.source))
  assert(sources.has('mic'), 'microphone speech produced microphone captions')
  assert(sources.has('remote'), 'remote speech produced remote captions')
  assert(state.captions.every(caption => caption.source === 'mic' || caption.source === 'remote'))
  const id = dir.split(/[\\/]/).pop()
  const detail = async () => (await fetch(`${BASE}/meetings/${encodeURIComponent(id)}`)).json()
  const before = await detail()
  assert.deepEqual(before.tracks, ['mic', 'remote'])
  const micCaption = before.captions.find(caption => caption.source === 'mic')
  const remoteCaption = before.captions.find(caption => caption.source === 'remote')
  assert(micCaption && remoteCaption)

  // Each source clip is cut from its own recording, not from the mixed file.
  for (const source of ['mic', 'remote']) {
    const clip = await fetch(`${BASE}/meetings/${encodeURIComponent(id)}/clip?t0=0&t1=1&source=${source}`)
    assert.equal(clip.status, 200)
    assert.equal(clip.headers.get('content-type'), 'audio/wav')
  }

  // Expected counts are per source. 1 means direct assignment (no clustering).
  const patch = await fetch(`${BASE}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ micExpectedSpeakers: 1, remoteExpectedSpeakers: 1 }),
  })
  assert.equal(patch.status, 200)
  const rev = state.diarizationRev
  const startedDiarize = await fetch(`${BASE}/diarize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(startedDiarize.status, 202)
  await waitUntil('diarization', async () => {
    const next = await getState()
    return !next.diarizing && next.diarizationRev > rev
  })
  const separated = await detail()
  assert(
    separated.captions.every(caption => caption.speaker === 1),
    'each source has its own speaker 1',
  )
  assert.deepEqual(Object.keys(separated.speakers.tracks), ['mic', 'remote'])
  assert.equal(separated.speakers.tracks.mic.count, 1)
  assert.equal(separated.speakers.tracks.remote.count, 1)
  assert.equal(separated.speakers.count, 2)

  // The real embedding worker also runs per track with automatic counts. Each
  // sample is one speaker on its own track, so both are accepted independently.
  let response
  response = await fetch(`${BASE}/diarize/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(response.status, 200)
  await fetch(`${BASE}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ micExpectedSpeakers: 0, remoteExpectedSpeakers: 0 }),
  })
  const beforeAuto = await getState()
  response = await fetch(`${BASE}/diarize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(response.status, 202)
  await waitUntil('automatic per-track diarization', async () => {
    const next = await getState()
    return !next.diarizing && next.diarizationRev > beforeAuto.diarizationRev
  })
  const auto = await detail()
  assert.equal(auto.speakers.tracks.mic.count, 1)
  assert.equal(auto.speakers.tracks.remote.count, 1)
  assert.equal(auto.speakers.tracks.mic.quality.rejected, undefined)
  assert.equal(auto.speakers.tracks.remote.quality.rejected, undefined)

  // A manifest naming a source whose WAV vanished is refused before starting;
  // the previously saved report is not rewritten or cleared.
  renameSync(join(dir, 'remote.wav'), join(dir, 'remote.wav.away'))
  try {
    response = await fetch(`${BASE}/diarize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 400, 'missing source WAV is refused')
    assert.equal((await response.json()).error, 'no-audio')
    const kept = await detail()
    assert.equal(kept.speakers.tracks.remote.count, 1, 'old remote labels survive the refused run')
  } finally {
    renameSync(join(dir, 'remote.wav.away'), join(dir, 'remote.wav'))
  }

  // Optional Whisper refinement also works per source when its model is here.
  // Its segments carry the source that produced them, so overlapping lines on
  // the other track cannot receive a refined text from the wrong recording.
  if (
    existsSync(join(MODELS, 'whisper', 'Release', 'whisper-cli.exe')) &&
    existsSync(join(MODELS, 'whisper', 'ggml-large-v3-turbo-q5_0.bin'))
  ) {
    const beforeRefine = await getState()
    response = await fetch(`${BASE}/refine`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    assert.equal(response.status, 202, await response.text())
    await waitUntil(
      'per-track Whisper refinement',
      async () => {
        const next = await getState()
        return !next.refining && next.refineRev > beforeRefine.refineRev
      },
      1200,
    )
    const refinedState = await getState()
    assert.equal(refinedState.skipped?.code, undefined, JSON.stringify(refinedState.skipped))
    const whisperSegments = readFileSync(join(dir, 'transcript.whisper.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert(whisperSegments.length > 0)
    assert(whisperSegments.every(segment => segment.source === 'mic' || segment.source === 'remote'))
  }

  // Same local number, different names. The namespaced map must not collide.
  for (const [source, name] of [
    ['mic', '本地甲'],
    ['remote', '远端乙'],
  ]) {
    const response = await fetch(`${BASE}/speakers/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ speaker: 1, source, name }),
    })
    assert.equal(response.status, 200)
  }
  const named = await detail()
  assert(named.captions.filter(c => c.source === 'mic').every(c => c.speakerName === '本地甲'))
  assert(named.captions.filter(c => c.source === 'remote').every(c => c.speakerName === '远端乙'))

  // Assigning a remote caption a new local number leaves microphone numbering alone.
  response = await fetch(`${BASE}/speakers/assign`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ captionId: remoteCaption.id, speaker: 'new', source: 'remote' }),
  })
  assert.equal(response.status, 200)
  let assigned = await detail()
  assert(assigned.captions.every(c => (c.source === 'mic' ? c.speaker === 1 : c.speaker === 1 || c.speaker === 2)))
  const assignedNumbers = new Set(assigned.captions.filter(c => c.source === 'remote').map(c => c.speaker))
  assert(assignedNumbers.has(2), 'the assigned remote caption received local number 2')
  assert.equal(assigned.speakers.tracks.remote.count, assignedNumbers.size)
  assert.equal(assigned.speakers.tracks.mic.count, 1)

  // A merge is source-scoped: even an invalid microphone merge must not see the
  // remote speaker with the same local number.
  response = await fetch(`${BASE}/speakers/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 99, to: 2, source: 'mic' }),
  })
  assert.equal(response.status, 400, 'the microphone namespace has no speaker 99')
  const untouched = await detail()
  assert(
    untouched.captions.filter(c => c.source === 'remote').some(c => c.speaker === 2),
    'remote rows stayed put',
  )

  response = await fetch(`${BASE}/speakers/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 2, to: 1, source: 'remote' }),
  })
  assert.equal(response.status, 200)
  const merged = await detail()
  assert(merged.captions.filter(c => c.source === 'remote').every(c => c.speaker === 1))
  assert(merged.captions.filter(c => c.source === 'mic').every(c => c.speaker === 1))
  assert.equal(merged.speakers.tracks.remote.count, 1)
  assert.equal(merged.speakers.tracks.mic.count, 1)

  // Re-cut a tracked meeting when the optional segmentation model and runtime
  // are available: each source is segmented and transcribed on its own again.
  if (existsSync(join(MODELS, 'segmentation', 'model.onnx')) && existsSync(join(data, 'ort'))) {
    // Give every original line a live AI revision. The re-cut transcript is
    // retranscribed with fresh ids, but applied text edits must follow their
    // matching words into the re-cut without changing its raw recognition.
    const preRecut = await detail()
    const marker = '〔已校正〕'
    const corrections = {}
    for (const caption of preRecut.captions) {
      if (!caption.text) continue
      corrections[caption.id] = {
        text: caption.text + marker,
        model: 'test-correction-model',
        signature: 'test-signature',
        at: Date.now(),
      }
    }
    writeFileSync(join(dir, 'ai-corrections.json'), JSON.stringify({ version: 1, corrections }, null, 2))
    response = await fetch(`${BASE}/recut`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    const recut = await response.json()
    assert.equal(response.status, 200, JSON.stringify(recut))
    assert.equal(recut.ok, true, JSON.stringify(recut))
    assert.equal(recut.id, `${id}/recut`)
    assert.equal(recut.aiCorrections.source, Object.keys(corrections).length)
    assert.ok(recut.aiCorrections.carried >= 1, 'at least one aligned AI edit follows its words into the re-cut')
    const cut = await (await fetch(`${BASE}/meetings/${encodeURIComponent(`${id}/recut`)}`)).json()
    assert.deepEqual(cut.tracks, ['mic', 'remote'])
    assert(cut.captions.length > 0)
    assert(new Set(cut.captions.map(c => c.source)).has('mic'))
    assert(new Set(cut.captions.map(c => c.source)).has('remote'))
    assert(
      cut.captions.some(caption => caption.ai?.text?.includes(marker)),
      'the re-cut page receives the carried AI revision',
    )
    assert(
      cut.captions.every(caption => !caption.text.includes(marker)),
      'carried corrections stay display metadata and never overwrite raw re-cut text',
    )
    const cutClip = await fetch(`${BASE}/meetings/${encodeURIComponent(`${id}/recut`)}/clip?t0=0&t1=1&source=remote`)
    assert.equal(cutClip.status, 200, 'a re-cut clip reads the original remote track')
  }

  // A microphone-only meeting still uses the tracked format: one source file
  // and a one-entry manifest, with no empty remote.wav.
  const secondStart = await fetch(`${BASE}/start`, { method: 'POST' })
  const second = await secondStart.json()
  assert.equal(secondStart.status, 200)
  assert(second.dir && second.dir !== dir)
  const micOnly = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?tracks=mic`)
  await new Promise((resolve, reject) => {
    micOnly.once('open', resolve)
    micOnly.once('error', reject)
  })
  micOnly.send(Buffer.alloc(1600 * 2), { binary: true })
  await sleep(100)
  micOnly.send(JSON.stringify({ type: 'stop' }))
  await waitUntil('microphone-only stop', async () => {
    const current = await getState()
    return current.status === 'idle' && current.dir === second.dir && !current.refining
  })
  micOnly.close()
  const solo = JSON.parse(readFileSync(join(second.dir, 'tracks.json'), 'utf8'))
  assert.deepEqual(
    solo.tracks.map(track => track.source),
    ['mic'],
  )
  assert.equal(solo.tracks[0].samples, 1600)
  assert.equal(readWav(join(second.dir, 'mic.wav')).samples.length, 1600)
  assert.equal(existsSync(join(second.dir, 'remote.wav')), false)

  console.log(`tracked meeting: ${frames} frames, sources=${[...sources].join('+')}, namespaces and counts ok`)
  console.log('tracked meeting end-to-end passed')
} catch (error) {
  console.error('--- engine log ---\n' + log)
  throw error
} finally {
  child.kill()
  await new Promise(resolve => {
    if (child.exitCode !== null) resolve()
    else child.once('exit', resolve)
  })
  rmSync(sandbox, { recursive: true, force: true })
}
