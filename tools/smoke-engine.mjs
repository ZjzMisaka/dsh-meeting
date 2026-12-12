/**
 * Smoke test for the engine's HTTP surface: boots the real engine against a
 * throwaway data directory and checks the guarantees a malformed request, a
 * foreign origin or a changing models directory must not break.
 *
 *   node tools/smoke-engine.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { CAPABILITY_TTL_MS } from '../engine/capability-cache.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 41999
const BASE = `http://127.0.0.1:${PORT}`
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-smoke-'))

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(
  process.execPath,
  [join(ROOT, 'engine', 'server.js'), '--models', sandbox, '--root', sandbox, '--port', String(PORT), '--token', ''],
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

const request = async (path, init) => {
  const response = await fetch(`${BASE}${path}`, init)
  return { status: response.status, headers: response.headers, body: await response.text() }
}

try {
  if (!(await waitForListen())) {
    console.error('engine did not listen; log:\n' + engineLog)
    process.exit(1)
  }

  const health = await request('/health')
  check('GET /health answers 200', health.status === 200, `status=${health.status}`)

  const state = await request('/state')
  check('GET /state answers 200', state.status === 200, `status=${state.status}`)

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
  const probeSocket = options =>
    new Promise(resolve => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ingest`, options)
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
