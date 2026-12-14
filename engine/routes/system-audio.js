/**
 * System-audio helper status and retry.
 *
 * The helper receives a fresh random token at launch and reports through this
 * loopback route. Only the currently launched helper's token is accepted, so a
 * stale process cannot mark a new helper ready (or failed).
 */
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readJsonBody, sendJson } from '../http.js'

const tokenMatches = (supplied, expected) => {
  if (typeof supplied !== 'string' || typeof expected !== 'string' || !expected) return false
  const a = Buffer.from(supplied, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export const systemAudioRoutes = [
  {
    method: 'POST',
    pattern: '/system-audio/status',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        if (!tokenMatches(payload.token, ctx.state.remoteAudioToken)) {
          return sendJson(req, res, 403, { error: 'bad-token' })
        }
        const status = String(payload.status ?? '')
        if (!['starting', 'ready', 'failed'].includes(status)) {
          return sendJson(req, res, 400, { error: 'bad-status' })
        }
        const reason =
          typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim().slice(0, 300) : undefined
        ctx.state.remoteAudio = { status, ...(reason ? { reason } : {}) }
        // Wakes the page's /state refresh so readiness is not a five-second guess.
        ctx.broadcast({ type: 'status', status: ctx.state.status, dir: ctx.state.dir })
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/system-audio/retry',
    handler: (ctx, req, res) => {
      if (ctx.settings.remoteMeeting !== true) return sendJson(req, res, 409, { error: 'remote-disabled' })
      if (!ctx.systemAudioPath || !existsSync(ctx.systemAudioPath)) {
        return sendJson(req, res, 409, { error: 'helper-missing' })
      }
      // Stop the old helper (if any) and give its fixed port a moment to close.
      ctx.sidecars.ensureSystemAudio(false)
      setTimeout(() => {
        if (ctx.settings.remoteMeeting === true) ctx.sidecars.ensureSystemAudio(true)
      }, 300)
      return sendJson(req, res, 202, { ok: true })
    },
  },
]
