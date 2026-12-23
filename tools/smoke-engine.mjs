/**
 * Smoke test for the engine's HTTP surface: boots the real engine against a
 * throwaway data directory and checks the guarantees a malformed request, a
 * foreign origin or a changing models directory must not break.
 *
 *   node tools/smoke-engine.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { CAPABILITY_TTL_MS } from '../engine/capability-cache.js'
import { textDigest, transcriptDigest } from '../lib/minutes-verify.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 41999
const BASE = `http://127.0.0.1:${PORT}`
const TEST_TOKEN = 'smoke-capability-token'
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-smoke-'))

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(
  process.execPath,
  [
    join(ROOT, 'engine', 'server.js'),
    '--models',
    sandbox,
    '--root',
    sandbox,
    '--port',
    String(PORT),
    '--token',
    TEST_TOKEN,
  ],
  { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
)

let engineLog = ''
child.stdout.on('data', data => {
  engineLog += data
})
child.stderr.on('data', data => {
  engineLog += data
})

const waitForListen = async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${BASE}/health`)
      if (response.ok) return true
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return false
}

const request = async (path, { anonymous = false, ...init } = {}) => {
  const headers = new Headers(init.headers)
  if (!anonymous) headers.set('authorization', `Bearer ${TEST_TOKEN}`)
  const response = await fetch(`${BASE}${path}`, { ...init, headers })
  return { status: response.status, headers: response.headers, body: await response.text() }
}

try {
  if (!(await waitForListen())) {
    console.error('engine did not listen; log:\n' + engineLog)
    process.exit(1)
  }

  const health = await request('/health')
  check('GET /health answers 200', health.status === 200, `status=${health.status}`)
  const anonymousState = await request('/state', { anonymous: true })
  check('GET /state refuses a request without the capability', anonymousState.status === 401)
  const anonymousStop = await request('/stop', { anonymous: true })
  check('GET /stop refuses a request without the capability', anonymousStop.status === 401)
  const startWithBearer = await request('/start', { method: 'POST' })
  check(
    'POST /start accepts the bearer capability instead of demanding a query token',
    startWithBearer.status === 400 && JSON.parse(startWithBearer.body).error === 'models-missing',
    `status=${startWithBearer.status} body=${startWithBearer.body}`,
  )

  const state = await request('/state')
  check('GET /state answers 200', state.status === 200, `status=${state.status}`)
  const freshState = JSON.parse(state.body)
  const expectedRemoteMeeting = process.platform !== 'darwin'
  check(
    process.platform === 'darwin'
      ? 'a fresh macOS install keeps remote meeting opt-in'
      : 'a fresh install has remote meeting enabled',
    freshState.remoteMeeting === expectedRemoteMeeting,
    `remoteMeeting=${freshState.remoteMeeting}`,
  )
  check('the state exposes the remote-audio readiness object', freshState.remoteAudio?.status === 'off')

  // ——— a re-cut is one child directory, not a second history entry ———
  const originalId = '20260101-000000'
  const originalDir = join(sandbox, originalId)
  const recutDir = join(originalDir, 'recut')
  mkdirSync(recutDir, { recursive: true })
  const caption = text => JSON.stringify({ id: 's0001', seq: 1, t0: 0, t1: 1, text, lang: 'en' }) + '\n'
  writeFileSync(join(originalDir, 'transcript.jsonl'), caption('original'))
  writeFileSync(join(originalDir, 'meta.json'), JSON.stringify({ startedAt: '2026-01-01T00:00:00.000Z' }))
  const originalMinutes = '# Weekly sync\n\n## Summary\n- one item\n'
  const originalCaptions = [JSON.parse(caption('original').trim())]
  writeFileSync(join(originalDir, 'minutes.md'), originalMinutes)
  writeFileSync(
    join(originalDir, 'minutes.audit.json'),
    JSON.stringify({
      schema: 1,
      status: 'verified',
      claims: [],
      minutesDigest: textDigest(originalMinutes),
      transcriptDigest: transcriptDigest(originalCaptions),
    }),
  )
  // A meeting whose only minutes belong to its re-cut still needs a history title.
  const recutOnlyId = '20260102-000000'
  const recutOnlyDir = join(sandbox, recutOnlyId)
  mkdirSync(join(recutOnlyDir, 'recut'), { recursive: true })
  writeFileSync(join(recutOnlyDir, 'transcript.jsonl'), caption('original only'))
  writeFileSync(join(recutOnlyDir, 'recut', 'transcript.jsonl'), caption('recut only'))
  writeFileSync(join(recutOnlyDir, 'recut', 'minutes.md'), '# Re-cut title\n')
  // One second of silence: enough for the clip route to prove it reads the
  // original's recording for a re-cut that has no audio file of its own.
  const wav = Buffer.alloc(44 + 16000 * 2)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + 16000 * 2, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(16000 * 2, 40)
  writeFileSync(join(originalDir, 'audio.wav'), wav)
  writeFileSync(join(recutDir, 'transcript.jsonl'), caption('re-cut'))
  writeFileSync(join(recutDir, 'meta.json'), JSON.stringify({ recutOf: originalId }))
  const listed = JSON.parse((await request('/meetings')).body).meetings
  const original = listed.find(meeting => meeting.id === originalId)
  check('history lists the original with its re-cut id', original?.recutId === `${originalId}/recut`)
  check('a meeting summary carries the minutes title', original?.title === 'Weekly sync', `title=${original?.title}`)
  const recutOnly = listed.find(meeting => meeting.id === recutOnlyId)
  check(
    'a re-cut-only minutes title names the history row',
    recutOnly?.title === 'Re-cut title',
    `title=${recutOnly?.title}`,
  )
  check(
    'a re-cut-only minutes meeting reports recutMinutes, not minutes',
    recutOnly?.minutes === false && recutOnly?.recutMinutes === true,
    `minutes=${recutOnly?.minutes} recutMinutes=${recutOnly?.recutMinutes}`,
  )
  check('history does not list the re-cut as a meeting', !listed.some(meeting => meeting.id.includes('/recut')))
  const originalDetail = JSON.parse((await request(`/meetings/${originalId}`)).body)
  check(
    'the meeting detail carries a current verification record',
    originalDetail.audit?.status === 'verified' && originalDetail.audit.stale === false,
  )
  writeFileSync(join(originalDir, 'minutes.md'), `${originalMinutes}\nedited`)
  const staleDetail = JSON.parse((await request(`/meetings/${originalId}`)).body)
  check(
    'editing minutes without its audit makes the verification stale',
    staleDetail.audit?.stale === true && staleDetail.audit.staleReasons.includes('minutes-changed'),
  )
  const recutDetail = await request(`/meetings/${encodeURIComponent(`${originalId}/recut`)}`)
  check('the composite re-cut id opens as a meeting', recutDetail.status === 200, `status=${recutDetail.status}`)
  check('the re-cut detail reads its own transcript', JSON.parse(recutDetail.body).captions?.[0]?.text === 're-cut')
  const recutClip = await request(`/meetings/${encodeURIComponent(`${originalId}/recut`)}/clip?t0=0&t1=1`)
  check(
    'a re-cut clip reads the original recording',
    recutClip.status === 200 && recutClip.headers.get('content-type') === 'audio/wav',
    `status=${recutClip.status}`,
  )
  const retranslate = await request('/translate/retranslate/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: `${originalId}/recut`, langs: ['zh'] }),
  })
  const retranslateState = JSON.parse((await request('/state')).body).retranslate
  check('retranslation starts for the re-cut', retranslate.status === 202, `status=${retranslate.status}`)
  check(
    'retranslation writes the re-cut directory',
    retranslateState?.dir === recutDir && retranslateState?.meetingId === `${originalId}/recut`,
    `dir=${retranslateState?.dir} id=${retranslateState?.meetingId}`,
  )
  const applied = await request('/translate/retranslate/results', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jobId: retranslateState.jobId,
      items: [{ id: 's0001', lang: 'zh', text: '译文' }],
    }),
  })
  check('re-cut translation results are accepted', applied.status === 200, `status=${applied.status}`)
  check(
    'translations are saved in the re-cut directory',
    existsSync(join(recutDir, 'translations.json')) &&
      !existsSync(join(originalDir, 'translations.json')) &&
      JSON.parse(readFileSync(join(recutDir, 'translations.json'), 'utf8')).s0001?.zh === '译文',
  )
  await request('/translate/retranslate/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: retranslateState.jobId }),
  })

  // Refinement names its meeting the same way diarization and retranslation do.
  const refineUnknown = await request('/refine', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: '20990101-000000' }),
  })
  check('refine refuses an unknown meeting id', refineUnknown.status === 404, `status=${refineUnknown.status}`)
  const refineSaved = await request('/refine', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: originalId }),
  })
  check(
    'refine reaches a saved meeting and reports the missing model',
    refineSaved.status === 400 && JSON.parse(refineSaved.body).error === 'whisper-missing',
    `status=${refineSaved.status} body=${refineSaved.body}`,
  )
  const refineNothing = await request('/refine', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  check(
    'refine with no meeting and no id is a 400, not a crash',
    refineNothing.status === 400 && JSON.parse(refineNothing.body).error === 'no-meeting',
    `status=${refineNothing.status} body=${refineNothing.body}`,
  )

  // Deleting the original takes the nested re-cut with it.
  const removed = await request('/meetings/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: [originalId] }),
  })
  check('deleting the original removes the re-cut directory', !existsSync(originalDir) && !existsSync(recutDir))
  check('the delete answer names the original', JSON.parse(removed.body).deleted?.includes(originalId))

  // A malformed percent-escape used to throw URIError inside the request handler.
  const malformed = await request('/meetings/%E0%A4%A/clip')
  check('malformed meeting id is a 400, not a crash', malformed.status === 400, `status=${malformed.status}`)

  const afterMalformed = await request('/health')
  check('engine still answers after the malformed request', afterMalformed.status === 200)

  // CORS: the page needs a loopback origin, a website must not get one.
  const loopback = await request('/health', { headers: { origin: 'http://127.0.0.1:3635' } })
  check(
    'loopback origin is echoed',
    loopback.headers.get('access-control-allow-origin') === 'http://127.0.0.1:3635',
    String(loopback.headers.get('access-control-allow-origin')),
  )

  // The desktop window is not an http page: DSH serves it from its own scheme, and
  // refusing that origin is what made a working engine look offline.
  const app = await request('/health', { headers: { origin: 'dsh-app://dsh' } })
  check(
    "the app's own scheme is echoed",
    app.headers.get('access-control-allow-origin') === 'dsh-app://dsh',
    String(app.headers.get('access-control-allow-origin')),
  )

  const foreign = await request('/health', { headers: { origin: 'https://evil.example' } })
  check(
    'foreign origin gets no CORS grant',
    foreign.headers.get('access-control-allow-origin') === null,
    String(foreign.headers.get('access-control-allow-origin')),
  )

  const nullOrigin = await request('/health', { headers: { origin: 'null' } })
  check('an opaque (null) origin gets no CORS grant', nullOrigin.headers.get('access-control-allow-origin') === null)

  const preflight = await request('/state', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })
  check('foreign preflight gets no CORS grant', preflight.headers.get('access-control-allow-origin') === null)

  // A dir outside the meetings tree must not be accepted as a re-cut target.
  const escape = await request('/recut', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: 'C:\\' }),
  })
  check('re-cut refuses a path outside the meetings root', escape.status === 400, `status=${escape.status}`)

  const unknown = await request('/nope')
  check('unknown route is a 404', unknown.status === 404)

  // The ingest socket is not covered by CORS, so it must refuse a foreign Origin
  // itself while still accepting a native client, which sends no Origin at all.
  const probeSocket = (options, query = `?token=${TEST_TOKEN}`) =>
    new Promise(resolve => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ingest${query}`, options)
      const timer = setTimeout(() => {
        socket.terminate()
        resolve('timeout')
      }, 3000)
      const settle = outcome => {
        clearTimeout(timer)
        resolve(outcome)
      }
      socket.on('open', () => {
        socket.close()
        settle('open')
      })
      socket.on('error', () => settle('rejected'))
      socket.on('close', code => settle(code === 1008 ? 'rejected' : 'closed'))
    })

  check(
    'ingest socket refuses a foreign origin',
    (await probeSocket({ origin: 'https://evil.example' })) === 'rejected',
  )
  check("ingest socket accepts the app's own scheme", (await probeSocket({ origin: 'dsh-app://dsh' })) === 'open')
  check('ingest socket accepts a client that sends no origin', (await probeSocket({})) === 'open')
  check('ingest socket refuses a missing capability', (await probeSocket({}, '')) === 'rejected')
  check('ingest socket refuses a wrong capability', (await probeSocket({}, '?token=wrong')) === 'rejected')

  // A manual minutes request must become busy immediately and tell open pages
  // over the ingest socket, without waiting for the host poll or /state poll.
  const minuteEvents = []
  const minuteSocket = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?token=${TEST_TOKEN}`)
  minuteSocket.on('message', data => {
    try {
      const message = JSON.parse(String(data))
      if (message.type === 'minutes') minuteEvents.push(message)
    } catch {}
  })
  await new Promise((resolve, reject) => {
    minuteSocket.once('open', resolve)
    minuteSocket.once('error', reject)
  })
  const minutesHeaders = { 'content-type': 'application/json' }
  const requestedMinutes = await request('/minutes/generate', {
    method: 'POST',
    headers: minutesHeaders,
    body: JSON.stringify({ id: recutOnlyId }),
  })
  check('POST /minutes/generate is accepted', requestedMinutes.status === 202, `status=${requestedMinutes.status}`)
  const busyState = JSON.parse((await request('/state')).body)
  check(
    'a minutes request is generating immediately, before the host picks it up',
    busyState.minutesGenerating === true,
  )
  await sleep(100)
  check(
    'a minutes request broadcasts its busy state to open pages',
    minuteEvents.some(event => event.generating === true && event.requestDir),
  )
  // The host may publish the first model result while verification is still in
  // flight. It is visible by state, detail and push, but creates no final file.
  const previewText = '# First pass\n\n- Unverified claim [00:00](#s0001)\n'
  const postedPreview = await request('/minutes/preview', {
    method: 'POST',
    headers: minutesHeaders,
    body: JSON.stringify({
      dir: recutOnlyDir,
      text: previewText,
      title: 'First pass',
      language: 'en',
      writer: 'automatic',
    }),
  })
  const postedPreviewBody = JSON.parse(postedPreview.body)
  check(
    'POST /minutes/preview accepts the first model result',
    postedPreview.status === 200 && postedPreviewBody.preview?.text === previewText,
    `status=${postedPreview.status}`,
  )
  const previewState = JSON.parse((await request('/state')).body)
  check(
    '/state exposes the transient preview while generating',
    previewState.minutesGenerating === true &&
      previewState.minutesPreview?.text === previewText &&
      previewState.minutesPreview?.dir === recutOnlyDir,
  )
  await sleep(100)
  check(
    'a preview broadcasts to open pages',
    minuteEvents.some(event => event.preview?.text === previewText),
  )
  const previewDetail = JSON.parse((await request(`/meetings/${recutOnlyId}`)).body)
  check('the meeting detail carries its own transient preview', previewDetail.preview?.text === previewText)
  const otherDetail = JSON.parse((await request(`/meetings/${encodeURIComponent(`${recutOnlyId}/recut`)}`)).body)
  check('the preview is not exposed on another meeting detail', otherDetail.preview === null)
  check(
    'the preview does not create a final minutes file',
    readFileSync(join(recutOnlyDir, 'recut', 'minutes.md'), 'utf8') === '# Re-cut title\n',
  )
  const duplicateMinutes = await request('/minutes/generate', {
    method: 'POST',
    headers: minutesHeaders,
    body: JSON.stringify({ id: recutOnlyId }),
  })
  check('a second minutes request is refused while the first is pending', duplicateMinutes.status === 409)
  await request('/minutes/generating', {
    method: 'POST',
    headers: minutesHeaders,
    body: JSON.stringify({ generating: false }),
  })
  await request('/minutes/generated', { method: 'POST', headers: minutesHeaders, body: '{}' })
  await sleep(100)
  check(
    'finishing minutes clears the busy state for the next click',
    JSON.parse((await request('/state')).body).minutesGenerating === false,
  )
  check(
    'finishing minutes withdraws the transient preview',
    JSON.parse((await request('/state')).body).minutesPreview === null,
  )
  const previewOutsideJob = await request('/minutes/preview', {
    method: 'POST',
    headers: minutesHeaders,
    body: JSON.stringify({ dir: recutOnlyDir, text: previewText }),
  })
  check('a preview is refused when no minutes job is generating', previewOutsideJob.status === 409)
  minuteSocket.close()

  // ——— /state reuses a capability probe for a moment ———
  // The models directory can change under a running engine, but /state is polled
  // constantly and must not stat it on every request. A whisper install appears,
  // is observed, then loses half its files: the report keeps the old answer until
  // the TTL runs out, then corrects itself.
  const stateOf = async () => JSON.parse((await request('/state')).body)
  const whisperDir = join(sandbox, 'whisper')
  const whisperModel = join(whisperDir, 'ggml-large-v3-turbo-q5_0.bin')
  mkdirSync(join(whisperDir, 'Release'), { recursive: true })
  writeFileSync(join(whisperDir, 'Release', 'whisper-cli.exe'), '')
  writeFileSync(whisperModel, '')
  await sleep(CAPABILITY_TTL_MS + 250)
  check('whisper is reported once its model files exist', (await stateOf()).whisper === true)

  rmSync(whisperModel, { force: true })
  check('a model that vanishes is not reported within the TTL', (await stateOf()).whisper === true)
  await sleep(CAPABILITY_TTL_MS + 250)
  check('and is reported gone once the TTL has passed', (await stateOf()).whisper === false)
} finally {
  child.kill()
  await new Promise(resolve => child.on('exit', resolve))
  rmSync(sandbox, { recursive: true, force: true })
  console.log(failed === 0 ? '\nengine smoke passed' : `\n${failed} engine smoke check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}
