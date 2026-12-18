/**
 * HTTP/JSON access to the engine process.
 *
 * Everything that talks to the engine goes through this client, so the base URL,
 * the per-endpoint timeouts and the "404 means this engine is older" rule live in
 * one place instead of at every call site.
 */
import { ENGINE_HOST } from '../lib/contracts.js'

/** Sentinel `withDeadline` resolves with when the deadline wins. */
export const TIMED_OUT = Symbol('timed-out')

let warnedNoTimeout = false

/**
 * A signal that aborts after `ms`. `AbortSignal.timeout` is the fast path; the
 * controller fallback keeps the timeout instead of silently dropping it, and the
 * case with neither is reported once rather than left to hang.
 *
 * @param {number} ms
 * @returns {AbortSignal|undefined}
 */
export const timeoutSignal = ms => {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  if (typeof AbortController === 'function') {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ms)
    if (typeof timer.unref === 'function') timer.unref()
    return controller.signal
  }
  if (!warnedNoTimeout) {
    warnedNoTimeout = true
    console.error(
      '[dsh-meeting] AbortSignal.timeout and AbortController are both missing; engine calls have no timeout',
    )
  }
  return undefined
}

/** Resolve after `ms`, or settle `TIMED_OUT` so a stalled stream cannot hang a call. */
export const withDeadline = (value, ms) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms)
    Promise.resolve(value).then(
      result => {
        clearTimeout(timer)
        resolve(result)
      },
      error => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/**
 * @param {{port: number, token?: string, log: (message: string) => void}} options
 */
export function createEngineClient({ port, token = '', log }) {
  const base = `http://${ENGINE_HOST}:${port}`
  const authorization = token ? { authorization: `Bearer ${token}` } : {}
  let legacyQueueWarned = false
  let retranslateMissing = false

  /**
   * One request, without deciding what an HTTP failure means: callers below turn a
   * bad status into their own message, and the 404 tests are part of the protocol.
   * `timeoutMs: 0` sends no signal at all, for the one legacy call that never had one.
   *
   * @param {string} path
   * @param {{method?: string, body?: unknown, timeoutMs?: number}} [options]
   */
  const request = (path, { method = 'GET', body, timeoutMs = 15000 } = {}) =>
    fetch(base + path, {
      method,
      headers: { ...authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeoutMs ? timeoutSignal(timeoutMs) : undefined,
    })

  const api = async (path, body) => {
    const response = await request(path, { method: 'POST', body })
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  /** GET an engine endpoint as JSON; a stalled engine must not hang a timer tick. */
  const getJson = async path => {
    const response = await request(path)
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  const status = async () => {
    try {
      const response = await request('/state', { timeoutMs: 10000 })
      return await response.json()
    } catch {
      // Best-effort read: "offline" is a state every caller already handles, and a
      // call that must fail loudly uses `api` or `getJson` instead.
      return { status: 'offline', captions: [], count: 0, dir: null }
    }
  }

  /** Enough of the old /state shape to build a queue for an engine without /translate/queue. */
  const legacyQueue = async () => {
    const value = await status()
    const targets = Array.isArray(value.translateTo) ? value.translateTo : []
    const captions = []
    for (const caption of value.captions ?? []) {
      if (!caption.text) continue
      const existing = caption.translations ?? {}
      const missing = targets.filter(lang => lang !== caption.lang && !existing[lang])
      if (missing.length === 0) continue
      captions.push({ id: caption.id, seq: caption.seq, lang: caption.lang, text: caption.text, missing, context: [] })
    }
    return {
      dir: value.dir,
      status: value.status,
      maxSeq: (value.captions ?? []).reduce((max, caption) => Math.max(max, Number(caption.seq) || 0), 0),
      targets,
      translateModel: value.translateModel,
      translateEffort: value.translateEffort,
      overlayLines: value.overlayLines,
      retry: value.translateRetry ?? 0,
      captions,
    }
  }

  /**
   * @param {number} limit
   * @param {number} newest
   */
  const fetchQueue = async (limit, newest) => {
    const response = await request(`/translate/queue?limit=${limit}&newest=${newest}`, { timeoutMs: 10000 })
    if (response.ok) return response.json()
    if (response.status !== 404) throw new Error(`queue ${response.status}`)
    // Engine without /translate/queue: build the queue from the /state window.
    if (!legacyQueueWarned) {
      legacyQueueWarned = true
      log('engine has no /translate/queue; falling back to the /state caption window')
    }
    return legacyQueue()
  }

  /**
   * A retranslation call. A 404 means an engine from before this feature: it is
   * remembered so the loop stops asking, and reported as `null` instead of throwing.
   *
   * @param {string} path
   * @param {unknown} [body] omitted for a GET
   */
  const retranslateRequest = async (path, body) => {
    const response = await request(path, { method: body === undefined ? 'GET' : 'POST', body, timeoutMs: 20000 })
    if (response.status === 404) {
      retranslateMissing = true
      return null
    }
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  return {
    request,
    api,
    getJson,
    status,
    fetchQueue,
    retranslateRequest,
    /** True once a retranslation endpoint answered 404. */
    get retranslateMissing() {
      return retranslateMissing
    },
  }
}
