/**
 * The system-audio helper's state contract: a missing helper is unavailable,
 * starting one publishes a port and per-launch token, and only that token may
 * report starting/ready/failed.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createSidecars } from '../engine/sidecars.js'
import { systemAudioRoutes } from '../engine/routes/system-audio.js'

const state = { status: 'idle', dir: null }
const broadcasts = []
const missingRuntime = {
  state,
  settings: { remoteMeeting: true },
  port: 43000,
  systemAudioPath: '',
  overlayPath: '',
  broadcast: message => broadcasts.push(message),
  overlayLineCount: () => 3,
}
const missingSidecars = createSidecars(missingRuntime)
missingRuntime.sidecars = missingSidecars
missingSidecars.ensureSystemAudio(true)
assert.deepEqual(missingSidecars.view(), {
  port: null,
  token: null,
  audio: { status: 'unavailable', reason: 'helper-missing' },
})

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-system-audio-'))
try {
  const helper = join(root, 'system-audio.exe')
  writeFileSync(helper, '')
  const child = new EventEmitter()
  child.kill = () => {}
  let spawned = null
  const runtime = {
    ...missingRuntime,
    systemAudioPath: helper,
  }
  const spawnProcess = (command, args, options) => {
    spawned = { command, args, options }
    return child
  }
  const sidecars = createSidecars(runtime, { spawnProcess })
  runtime.sidecars = sidecars

  sidecars.ensureSystemAudio(true)
  const launched = sidecars.view()
  assert.equal(spawned.command, helper)
  assert.deepEqual(spawned.args.slice(0, 4), ['--port', '43001', '--engine-port', '43000'])
  assert.equal(launched.port, 43001)
  assert.equal(typeof launched.token, 'string')
  assert.ok(launched.token.length >= 24, 'a fresh per-launch token is published')
  assert.equal(launched.audio.status, process.platform === 'darwin' ? 'starting' : 'ready')
  assert.equal(sidecars.acceptsToken('wrong'), false)
  assert.equal(sidecars.acceptsToken(''), false)
  assert.equal(sidecars.acceptsToken(undefined), false)
  assert.equal(sidecars.acceptsToken(launched.token), true)

  const statusRoute = systemAudioRoutes.find(route => route.pattern === '/system-audio/status')
  const invoke = payload =>
    new Promise(resolve => {
      const req = Readable.from([Buffer.from(JSON.stringify(payload))])
      req.headers = {}
      const res = {
        statusCode: 0,
        writeHead(code, headers) {
          this.statusCode = code
          this.headers = headers
        },
        end(text) {
          resolve({ status: this.statusCode, body: JSON.parse(text) })
        },
      }
      statusRoute.handler(runtime, req, res)
    })

  const token = launched.token
  assert.equal((await invoke({ token: 'wrong', status: 'failed' })).status, 403)
  assert.deepEqual(sidecars.view().audio, launched.audio, 'a foreign token cannot change helper state')
  assert.equal((await invoke({ token, status: 'bogus' })).status, 400)
  assert.deepEqual(sidecars.view().audio, launched.audio)

  const ready = await invoke({ token, status: 'ready' })
  assert.equal(ready.status, 200)
  assert.deepEqual(sidecars.view().audio, { status: 'ready' })
  assert.equal(broadcasts.at(-1).type, 'status')

  const failed = await invoke({
    token,
    status: 'failed',
    reason: '  AudioHardwareCreateProcessTap failed (OSStatus 560947818)  ',
  })
  assert.equal(failed.status, 200)
  assert.equal(sidecars.view().audio.status, 'failed')
  assert.equal(sidecars.view().audio.reason, 'AudioHardwareCreateProcessTap failed (OSStatus 560947818)')

  // Stopping revokes the token and clears the port; a stale helper is refused.
  sidecars.ensureSystemAudio(false)
  assert.deepEqual(sidecars.view(), { port: null, token: null, audio: { status: 'off' } })
  assert.equal((await invoke({ token, status: 'ready' })).status, 403)

  // Missing helper path: retry is a conflict, not a silent no-op.
  const retryRoute = systemAudioRoutes.find(route => route.pattern === '/system-audio/retry')
  const retry = await new Promise(resolve => {
    const req = Readable.from([])
    req.headers = {}
    const res = {
      statusCode: 0,
      writeHead(code) {
        this.statusCode = code
      },
      end(text) {
        resolve({ status: this.statusCode, body: JSON.parse(text) })
      },
    }
    retryRoute.handler(missingRuntime, req, res)
  })
  assert.equal(retry.status, 409)
  assert.equal(retry.body.error, 'helper-missing')

  console.log('system audio state: service-owned handshake assertions passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
