/** The browser's HTTP boundary to the loopback engine. */
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../../lib/contracts.js'

const TOKEN_PATH = '/dsh-meeting/token'

/**
 * Build the request helpers for one engine origin.
 *
 * The capability is obtained lazily from the DSH page's same-origin host route,
 * so it works on the first boot (before any index transform could apply) and
 * after a plugin reload rotates it. An explicit `token` skips that route (unit
 * tests use it). A rejected request refreshes the capability once and is then
 * retried, so a rotated token does not leave the page permanently offline.
 *
 * The read helper returns null on refusal or transport failure by design: callers
 * treat both as "not available". Mutating calls return a status record so a
 * notice can explain a refusal. The fetch implementation is injectable for tests.
 *
 * @param {{port?: number, token?: string, fetchImpl?: typeof fetch, tokenPath?: string}} [options]
 */
export function createEngineApi({ port = DEFAULT_ENGINE_PORT, token = '', fetchImpl, tokenPath = TOKEN_PATH } = {}) {
  const baseUrl = `http://${ENGINE_HOST}:${port}`
  const request = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  let capability = typeof token === 'string' ? token : ''
  let tokenPending = null

  /** Read the host-issued capability once; a transient failure is retried later. */
  const getToken = async (force = false) => {
    if (!force && capability) return capability
    if (tokenPending) return tokenPending
    tokenPending = (async () => {
      try {
        const response = await request(tokenPath, { cache: 'no-store', credentials: 'same-origin' })
        if (!response.ok) return ''
        const payload = await response.json()
        const next = typeof payload?.token === 'string' ? payload.token : ''
        if (next) capability = next
        return next
      } catch {
        return ''
      }
    })()
    try {
      return await tokenPending
    } finally {
      tokenPending = null
    }
  }

  /**
   * One authenticated request. The bearer stays out of URLs; only native WebSocket
   * and media-element clients, which cannot set request headers, use a query token.
   */
  const engineRequest = async (path, init = {}, retried = false) => {
    const auth = await getToken()
    const response = await request(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
        ...(init.headers ?? {}),
      },
    })
    if (response.status !== 401 || retried) return response
    capability = ''
    if (!(await getToken(true))) return response
    return engineRequest(path, init, true)
  }

  /** GET a JSON resource; null when the engine refuses or does not answer. */
  const getJson = async path => {
    try {
      const response = await engineRequest(path, { cache: 'no-store' })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  /** POST a JSON body; the parsed answer, or null on a transport/non-2xx failure. */
  const postAction = async (path, body) => {
    try {
      const response = await engineRequest(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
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
      const response = await engineRequest(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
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
      const response = await engineRequest(path, { method: 'POST' })
      const payload = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, data: payload }
    } catch (error) {
      return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
    }
  }

  return { baseUrl, getJson, postAction, postJson, postControl, request: engineRequest, getToken }
}
