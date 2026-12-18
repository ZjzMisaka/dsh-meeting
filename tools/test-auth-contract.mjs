/** Browser capability injection and host-side authenticated engine requests. */
import assert from 'node:assert/strict'
import { injectEngineToken } from '../host/browser-auth.js'
import { createEngineClient } from '../host/engine-client.js'
import { createEngineApi } from '../src/client/api.js'
import { MEETING_AUTH_GLOBAL } from '../lib/contracts.js'

{
  const token = 'abc</script><script>alert(1)</script>'
  const html = '<html><head><title>test</title></head><body></body></html>'
  const injected = injectEngineToken(html, token)
  assert.equal(injected.includes('</script><script>alert(1)'), false, 'the token cannot close the injected script')
  assert.equal(
    injected.indexOf(`globalThis[${JSON.stringify(MEETING_AUTH_GLOBAL)}]`) < injected.indexOf('</head>'),
    true,
  )
  assert.equal(
    injectEngineToken('<body></body>', 'abc').startsWith('<script>'),
    true,
    'an index without head still gets it',
  )
  const literal = JSON.stringify(token).replace(/</g, '\\u003c')
  assert.equal(injected.includes(literal), true)
}

{
  const previous = globalThis[MEETING_AUTH_GLOBAL]
  const injected = injectEngineToken('<head></head>', 'browser-capability')
  const script = injected.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  new Function(script)()
  const calls = []
  try {
    const api = createEngineApi({
      port: 43210,
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })
    await api.getJson('/state')
    await api.postAction('/settings', { expectedSpeakers: 1 })
    assert.equal(calls[0].init.headers.authorization, 'Bearer browser-capability')
    assert.equal(calls[1].init.headers.authorization, 'Bearer browser-capability')
  } finally {
    if (previous === undefined) delete globalThis[MEETING_AUTH_GLOBAL]
    else globalThis[MEETING_AUTH_GLOBAL] = previous
  }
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

console.log('auth contract: browser injection and authenticated host requests passed')
