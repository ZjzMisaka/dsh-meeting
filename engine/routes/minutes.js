/**
 * Minutes: the file the host writes, and the request/result handshake around it.
 *
 * The engine never generates minutes itself — the host owns the model. The engine
 * only remembers that a request was made, who answered, and what went wrong.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonBody, sendJson } from '../http.js'
import { readMinutesAudit } from '../meeting-files.js'

export const minuteRoutes = [
  {
    method: 'GET',
    pattern: '/minutes',
    handler: (ctx, req, res) => {
      let minutes = null
      let audit = null
      if (ctx.state.dir) {
        try {
          minutes = readFileSync(join(ctx.state.dir, ctx.files.minutes), 'utf8')
        } catch {
          minutes = null
        }
        if (minutes != null) {
          // Verification is against the full saved transcript, not the bounded
          // live caption window. Speaker names must be applied exactly as the
          // detail view applies them because the digest includes them.
          try {
            const captions = ctx.store.readCaptions(ctx.state.dir)
            ctx.diarization.applyNames(ctx.state.dir, captions)
            audit = readMinutesAudit(ctx.state.dir, { minutes, captions })
          } catch {
            // A record that cannot be checked against the current transcript
            // must not turn into a green check on the page.
            audit = null
          }
        }
      }
      return sendJson(req, res, 200, { dir: ctx.state.dir, minutes, audit })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generating',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        ctx.state.minutesGenerating = payload.generating === true
        return sendJson(req, res, 200, { generating: ctx.state.minutesGenerating })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generate',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (state.minutesGenerating) return sendJson(req, res, 409, { error: 'already-generating' })
        const id = payload.id ? String(payload.id) : null
        const dir = id ? ctx.store.meetingDir(id) : state.dir
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        // The request target is the one thing the page can get wrong; leave it in
        // the log so a minutes file landing in the wrong directory is diagnosable.
        console.log(`[engine] minutes request: ${id ?? 'current meeting'} -> ${dir}`)
        state.minutesRequest = (state.minutesRequest ?? 0) + 1
        state.minutesRequestDir = dir
        state.minutesError = null
        return sendJson(req, res, 202, { requested: true, dir })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generated',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (!payload.dir || payload.dir === state.minutesRequestDir) state.minutesRequestDir = null
        if (typeof payload.error === 'string' && payload.error) {
          state.minutesError = {
            dir: payload.dir ?? state.dir,
            message: payload.error.slice(0, 300),
            at: Date.now(),
          }
        } else if (!payload.dir || state.minutesError?.dir === payload.dir) {
          state.minutesError = null
        }
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
]
