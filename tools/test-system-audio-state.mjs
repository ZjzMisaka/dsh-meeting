/**
 * The macOS system-audio helper's state contract in the engine: a missing
 * helper is visible as unavailable, and only the current helper's token may
 * report starting/ready/failed.
 *
 *   node tools/test-system-audio-state.mjs
 */
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createSidecars } from '../engine/sidecars.js'
import { systemAudioRoutes } from '../engine/routes/system-audio.js'

const state = {
  status: 'idle',
  dir: null,
  remoteMeeting: true,
  remoteAudioPort: 43001,
  remoteAudioToken: 'helper-token',
  remoteAudio: { status: 'starting' },
}
const broadcasts = []
const runtime = {
  state,
  settings: { remoteMeeting: true },
  port: 43000,
  systemAudioPath: '',
  overlayPath: '',
  broadcast: message => broadcasts.push(message),
  overlayLineCount: () => 3,
}
const sidecars = createSidecars(runtime)
sidecars.ensureSystemAudio(true)
assert.equal(state.remoteAudio.status, 'unavailable')
assert.equal(state.remoteAudio.reason, 'helper-missing')
assert.equal(state.remoteAudioPort, null)
assert.equal(state.remoteAudioToken, null)

state.remoteAudioPort = 43001
state.remoteAudioToken = 'helper-token'
state.remoteAudio = { status: 'starting' }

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

assert.equal((await invoke({ token: 'wrong', status: 'ready' })).status, 403)
assert.equal(state.remoteAudio.status, 'starting', 'a foreign token cannot change helper state')
assert.equal((await invoke({ token: 'helper-token', status: 'bogus' })).status, 400)
assert.equal(state.remoteAudio.status, 'starting')

const ready = await invoke({ token: 'helper-token', status: 'ready' })
assert.equal(ready.status, 200)
assert.deepEqual(state.remoteAudio, { status: 'ready' })
assert.equal(broadcasts.at(-1).type, 'status')

const failed = await invoke({
  token: 'helper-token',
  status: 'failed',
  reason: '  AudioHardwareCreateProcessTap failed (OSStatus 560947818)  ',
})
assert.equal(failed.status, 200)
assert.equal(state.remoteAudio.status, 'failed')
assert.equal(state.remoteAudio.reason, 'AudioHardwareCreateProcessTap failed (OSStatus 560947818)')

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
  retryRoute.handler(runtime, req, res)
})
assert.equal(retry.status, 409)
assert.equal(retry.body.error, 'helper-missing')

console.log('system audio state: all assertions passed')
