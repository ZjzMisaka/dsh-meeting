/** Host-issued browser capability, refresh on rotation, and authenticated host requests. */
import assert from 'node:assert/strict'
import { createEngineClient } from '../host/engine-client.js'
import { createEngineApi } from '../src/client/api.js'

const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

{
  const calls = []
  let issued = 0
  let beforeRefresh = true
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (url === '/dsh-meeting/token') {
      issued += 1
      return response(200, { token: `browser-capability-${issued}` })
    }
    const authorization = init.headers?.authorization
    if (beforeRefresh) {
      beforeRefresh = false
      return response(401, { error: 'unauthorized' })
    }
    if (authorization !== 'Bearer browser-capability-2') return response(401, { error: 'unauthorized' })
    return response(200, { ok: true })
  }
  const api = createEngineApi({ port: 43210, fetchImpl })
  assert.deepEqual(await api.getJson('/state'), { ok: true })
  assert.equal(calls[0].url, '/dsh-meeting/token', 'the host route is read before the first engine call')
  assert.equal(calls[1].url, 'http://127.0.0.1:43210/state')
  assert.equal(calls[1].init.headers.authorization, 'Bearer browser-capability-1')
  assert.equal(calls[2].url, '/dsh-meeting/token', 'one rejected call refreshes a rotated capability')
  assert.equal(calls[3].init.headers.authorization, 'Bearer browser-capability-2')
  assert.equal(issued, 2)

  await api.postAction('/settings', { expectedSpeakers: 1 })
  const last = calls.at(-1)
  assert.equal(last.init.headers.authorization, 'Bearer browser-capability-2')
  assert.equal(last.init.headers['content-type'], 'application/json')
}

{
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  try {
    const client = createEngineClient({ port: 41999, token: 'host-capability', log() {} })
    await client.getJson('/state')
    await client.api('/settings', { expectedSpeakers: 2 })
    assert.equal(calls[0].init.headers.authorization, 'Bearer host-capability')
    assert.equal(calls[1].init.headers.authorization, 'Bearer host-capability')
    assert.equal(calls[1].init.headers['content-type'], 'application/json')
  } finally {
    globalThis.fetch = originalFetch
  }
}

console.log('auth contract: host capability route, rotation refresh and authenticated requests passed')
