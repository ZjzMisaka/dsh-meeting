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
            ctx.translate.applyTo(ctx.state.dir, captions)
            audit = readMinutesAudit(ctx.state.dir, { minutes, captions })
          } catch {
            // A record that cannot be checked against the current transcript
            // must not turn into a green check on the page.
            audit = null
          }
        }
      }
      return sendJson(req, res, 200, {
        dir: ctx.state.dir,
        minutes,
        audit,
        preview: ctx.state.dir ? ctx.minutes.previewFor(ctx.state.dir) : null,
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/preview',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        if (!ctx.minutes.isGenerating()) return sendJson(req, res, 409, { error: 'not-generating' })
        const dir = ctx.store.resolveTarget(payload)
        if (!dir) return sendJson(req, res, 400, { error: 'no-such-meeting' })
        const preview = ctx.minutes.setPreview({
          dir,
          text: payload.text,
          title: payload.title,
          language: payload.language,
          writer: payload.writer,
        })
        if (!preview) return sendJson(req, res, 400, { error: 'bad-preview' })
        ctx.broadcast({ type: 'minutes', ...ctx.minutes.view() })
        return sendJson(req, res, 200, { preview })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generating',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const generating = ctx.minutes.setGenerating(payload.generating === true)
        ctx.broadcast({ type: 'minutes', ...ctx.minutes.view() })
        return sendJson(req, res, 200, { generating })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generate',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (ctx.minutes.isGenerating()) return sendJson(req, res, 409, { error: 'already-generating' })
        const id = payload.id ? String(payload.id) : null
        const dir = id ? ctx.store.meetingDir(id) : state.dir
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        // The request target is the one thing the page can get wrong; leave it in
        // the log so a minutes file landing in the wrong directory is diagnosable.
        console.log(`[engine] minutes request: ${id ?? 'current meeting'} -> ${dir}`)
        ctx.minutes.request(dir)
        ctx.broadcast({ type: 'minutes', ...ctx.minutes.view() })
        return sendJson(req, res, 202, { requested: true, dir })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/minutes/generated',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        ctx.minutes.recordGenerated({
          dir: payload.dir ?? null,
          error: payload.error ?? null,
          currentDir: ctx.state.dir,
        })
        ctx.broadcast({ type: 'minutes', ...ctx.minutes.view() })
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
]
