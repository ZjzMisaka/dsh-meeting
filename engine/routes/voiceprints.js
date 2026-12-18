/** Local voiceprint profiles: list, forget, enroll one speaker, rematch a meeting. */
import { readJsonBody, sendJson } from '../http.js'
import { normalizeSource, speakerKey } from '../lib/tracks.js'

function failure(req, res, error) {
  const code = String(error?.message ?? error)
  if (code === 'voiceprints-busy') return sendJson(req, res, 409, { error: code })
  if (
    [
      'voiceprints-unavailable',
      'not-enough-speech',
      'no-speakers',
      'name-missing',
      'bad-source',
      'bad-speaker',
    ].includes(code)
  ) {
    return sendJson(req, res, 400, { error: code })
  }
  console.error('[voiceprints] request failed:', error)
  return sendJson(req, res, 500, { error: 'failed' })
}

export const voiceprintRoutes = [
  {
    method: 'GET',
    pattern: '/voiceprints',
    handler: (ctx, req, res) => sendJson(req, res, 200, { profiles: ctx.voiceprints.list() }),
  },
  {
    method: 'POST',
    pattern: '/voiceprints/remove',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const removed = ctx.voiceprints.remove(String(payload.id ?? ''))
        ctx.broadcast({ type: 'voiceprints', kind: 'removed' })
        return sendJson(req, res, 200, { ok: true, removed, profiles: ctx.voiceprints.list() })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/clear',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, () => {
        ctx.voiceprints.clear()
        ctx.broadcast({ type: 'voiceprints', kind: 'cleared' })
        return sendJson(req, res, 200, { ok: true, profiles: [] })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/learn',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        try {
          const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : ctx.state.dir
          if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
          const source = payload.source == null ? null : normalizeSource(payload.source)
          if (payload.source != null && source == null) return sendJson(req, res, 400, { error: 'bad-source' })
          const speaker = Number(payload.speaker)
          if (!Number.isInteger(speaker) || speaker <= 0) return sendJson(req, res, 400, { error: 'bad-speaker' })
          const names = ctx.diarization.loadNames(dir)
          const name = String(payload.name ?? names[speakerKey(source, speaker)] ?? '').trim()
          const result = await ctx.voiceprints.learnFromSpeaker({ dir, source, speaker, name })
          return sendJson(req, res, 200, { ok: true, ...result })
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/rematch',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        try {
          if (ctx.state.status === 'recording') return sendJson(req, res, 409, { error: 'meeting-recording' })
          const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : ctx.state.dir
          if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
          const result = await ctx.voiceprints.rematchMeeting({ dir })
          return sendJson(req, res, 200, result)
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
]
