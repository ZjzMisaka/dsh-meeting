/**
 * HTTP plumbing shared by every route: CORS, JSON bodies, path decoding.
 *
 * Nothing here reaches into engine state; a helper that needs the runtime takes
 * it as an argument, so this file can be exercised on its own.
 */

/**
 * The page runs on another loopback port, so it needs CORS. A page served from
 * the open internet does not, and must not be able to read transcripts from here.
 */
const LOOPBACK_ORIGIN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/
const EXTRA_ORIGIN = process.env.DSH_MEETING_ALLOW_ORIGIN ?? ''

/** The value to echo in `access-control-allow-origin`, or '' for a foreign caller. */
export function allowedOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return ''
  return LOOPBACK_ORIGIN.test(origin) || origin === EXTRA_ORIGIN ? origin : ''
}

/** The CORS headers for one caller: the page's own loopback origin, or nothing. */
export function corsHeadersFor(req) {
  const origin = allowedOrigin(req)
  return origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}
}

/**
 * Answer one request with JSON, granting CORS only to an allowed origin.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {number} code
 * @param {object} body
 */
export function sendJson(req, res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...corsHeadersFor(req) })
  res.end(JSON.stringify(body))
}

/** The largest request body the engine reads; the host posts caption batches, never more. */
export const MAX_BODY_BYTES = 1024 * 1024

/**
 * Read one JSON request body and hand the parsed object to `handler`.
 *
 * A malformed body is a 400 and an oversized one a 413, answered here so that no
 * route repeats either. The body is capped so a bad client cannot grow the
 * engine's heap, and a handler that throws still answers instead of leaving the
 * caller waiting.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {(payload: object) => unknown} handler
 * @param {number} [maxBytes]
 */
export function readJsonBody(req, res, handler, maxBytes = MAX_BODY_BYTES) {
  let body = ''
  let answered = false
  req.on('data', chunk => {
    if (answered) return
    body += chunk
    if (body.length > maxBytes) {
      answered = true
      body = ''
      req.resume()
      sendJson(req, res, 413, { error: 'body-too-large' })
    }
  })
  req.on('error', error => {
    if (answered) return
    answered = true
    console.error('[engine] request body failed:', error.message)
    sendJson(req, res, 400, { error: 'bad-request' })
  })
  req.on('end', () => {
    if (answered) return
    let payload
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      return sendJson(req, res, 400, { error: 'bad-json' })
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return sendJson(req, res, 400, { error: 'bad-json' })
    }
    try {
      const result = handler(payload)
      if (result && typeof result.then === 'function') {
        result.catch(error => console.error('[engine] request handler failed:', error))
      }
    } catch (error) {
      console.error('[engine] request handler failed:', error?.stack ?? error)
      if (!res.headersSent) sendJson(req, res, 500, { error: 'internal' })
    }
  })
}

/** Decode one path segment; a malformed escape is a client error, not a crash. */
export function decodeSegment(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** Queue paging defaults, overridable through the runtime's `caps`. */
export const DEFAULT_QUEUE_LIMIT = 64
export const MAX_QUEUE_LIMIT = 400

/**
 * `?limit=`, bounded so one poll cannot ask for the whole meeting.
 *
 * @param {URL} url
 * @param {{defaultQueueLimit?: number, maxQueueLimit?: number}} [caps]
 * @returns {number}
 */
export function paginationLimit(url, caps = {}) {
  const fallback = caps.defaultQueueLimit ?? DEFAULT_QUEUE_LIMIT
  const asked = Number(url.searchParams.get('limit') ?? fallback) || fallback
  return Math.max(1, Math.min(caps.maxQueueLimit ?? MAX_QUEUE_LIMIT, asked))
}

/**
 * Match one `:name`-style pattern against a pathname.
 *
 * Only whole segments match: `/meetings/:id` does not match `/meetings/a/b`, so
 * a route that wants a slashed remainder has to say so with its own matcher.
 *
 * @param {string} pattern
 * @param {string} pathname
 * @returns {Record<string, string>|null} the captured params, or null
 */
export function matchPattern(pattern, pathname) {
  if (!pattern.includes(':')) return pathname === pattern ? {} : null
  const want = pattern.split('/')
  const got = pathname.split('/')
  if (want.length !== got.length) return null
  const params = {}
  for (let index = 0; index < want.length; index++) {
    const part = want[index]
    if (part.startsWith(':')) params[part.slice(1)] = got[index]
    else if (part !== got[index]) return null
  }
  return params
}

/**
 * Flatten the per-resource route arrays into the one ordered table the server walks.
 *
 * @param {Array<Array<object>>} groups
 * @returns {Array<{method: string, pattern?: string, match?: Function, handler: Function}>}
 */
export function flattenRoutes(groups) {
  return groups.flat()
}
