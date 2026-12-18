/** The browser's HTTP boundary to the loopback engine. */
import { DEFAULT_ENGINE_PORT, ENGINE_HOST, MEETING_AUTH_GLOBAL } from '../../lib/contracts.js'

/**
 * Build the request helpers for one engine origin.
 *
 * The read helper returns null on refusal or transport failure by design: callers
 * treat both as "not available". Mutating calls return a status record so a
 * notice can explain a refusal. The fetch implementation is injectable for tests.
 *
 * @param {{port?: number, token?: string, fetchImpl?: typeof fetch}} [options]
 */
export function createEngineApi({
  port = DEFAULT_ENGINE_PORT,
  token = globalThis[MEETING_AUTH_GLOBAL] ?? '',
  fetchImpl,
} = {}) {
  const baseUrl = `http://${ENGINE_HOST}:${port}`
  const request = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const authorization = token ? { authorization: `Bearer ${token}` } : {}

  /** GET a JSON resource; null when the engine refuses or does not answer. */
  const getJson = async path => {
    try {
      const response = await request(`${baseUrl}${path}`, {
        cache: 'no-store',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  /** POST a JSON body; the parsed answer, or null on a transport/non-2xx failure. */
  const postAction = async (path, body) => {
    try {
      const response = await request(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { ...authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  /** POST that also reports the refusal, so a notice can say why it failed. */
  const postJson = async (path, body) => {
    try {
      const response = await request(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { ...authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      })
      const payload = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, data: payload }
    } catch (error) {
      return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
    }
  }

  /** POST with no body: the recording control routes read the query only. */
  const postControl = async path => {
    try {
      const response = await request(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      const payload = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, data: payload }
    } catch (error) {
      return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
    }
  }

  return { baseUrl, getJson, postAction, postJson, postControl }
}
