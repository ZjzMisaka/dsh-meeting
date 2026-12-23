/** Local voiceprint profiles: list, manage, enroll one speaker, rematch a meeting. */
import { readFileSync } from 'node:fs'
import { corsHeadersFor, readJsonBody, sendJson } from '../http.js'
import { normalizeSource, speakerKey } from '../lib/tracks.js'

const BAD_REQUEST = [
  'voiceprints-unavailable',
  'not-enough-speech',
  'no-speakers',
  'name-missing',
  'bad-source',
  'bad-speaker',
  'bad-vector',
  'bad-template',
  'same-profile',
  'bad-selection',
]

function failure(req, res, error) {
  const code = String(error?.message ?? error)
  if (code === 'voiceprints-busy' || code === 'meeting-recording') return sendJson(req, res, 409, { error: code })
  if (code === 'preview-expired' || code === 'preview-stale') return sendJson(req, res, 409, { error: code })
  if (code === 'preview-missing' || code === 'no-such-clip') return sendJson(req, res, 404, { error: code })
  if (code === 'no-such-profile' || code === 'no-such-template' || code === 'no-such-meeting') {
    return sendJson(req, res, 404, { error: code })
  }
  if (BAD_REQUEST.includes(code)) return sendJson(req, res, 400, { error: code })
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
    method: 'GET',
    pattern: '/voiceprints/sample',
    handler: (ctx, req, res, _params, url) => {
      const path = ctx.voiceprints.sampleFile(String(url.searchParams.get('id') ?? ''))
      if (!path) return sendJson(req, res, 404, { error: 'no-sample' })
      try {
        const buffer = readFileSync(path)
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-length': buffer.length,
          'cache-control': 'no-store',
          ...corsHeadersFor(req),
        })
        return res.end(buffer)
      } catch {
        return sendJson(req, res, 404, { error: 'no-sample' })
      }
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/preview',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        try {
          const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : ctx.state.dir
          if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
          const source = payload.source == null ? null : normalizeSource(payload.source)
          if (payload.source != null && source == null) return sendJson(req, res, 400, { error: 'bad-source' })
          const speaker = Number(payload.speaker)
          if (!Number.isInteger(speaker) || speaker <= 0) return sendJson(req, res, 400, { error: 'bad-speaker' })
          const result = await ctx.voiceprints.preview({ dir, source, speaker })
          return sendJson(req, res, 200, result)
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'GET',
    pattern: '/voiceprints/preview/clip',
    handler: (ctx, req, res, _params, url) => {
      try {
        const wav = ctx.voiceprints.previewClip(
          String(url.searchParams.get('preview') ?? ''),
          Number(url.searchParams.get('index')),
        )
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-length': wav.buffer.length,
          'cache-control': 'no-store',
          ...corsHeadersFor(req),
        })
        return res.end(wav.buffer)
      } catch (error) {
        return failure(req, res, error)
      }
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/preview/plan',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        try {
          const result = ctx.voiceprints.planPreview({
            token: String(payload.token ?? ''),
            exclude: payload.exclude ?? [],
            profileId: payload.profileId ? String(payload.profileId) : null,
            newProfile: payload.newProfile === true,
            replaceTemplateId: payload.replaceTemplateId ? String(payload.replaceTemplateId) : null,
            newTemplate: payload.newTemplate === true,
            name: payload.name == null ? '' : String(payload.name),
          })
          return sendJson(req, res, 200, result)
        } catch (error) {
          const code = String(error?.message ?? error)
          if (code === 'template-limit' || code === 'ambiguous-profile') {
            return sendJson(req, res, 409, { ...(error.details ?? {}), error: code, profiles: ctx.voiceprints.list() })
          }
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/preview/commit',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        try {
          const result = ctx.voiceprints.commitPreview({
            token: String(payload.token ?? ''),
            exclude: payload.exclude ?? [],
            profileId: payload.profileId ? String(payload.profileId) : null,
            newProfile: payload.newProfile === true,
            replaceTemplateId: payload.replaceTemplateId ? String(payload.replaceTemplateId) : null,
            newTemplate: payload.newTemplate === true,
            name: payload.name == null ? '' : String(payload.name),
          })
          return sendJson(req, res, 200, { ...result, profiles: ctx.voiceprints.list() })
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/rename',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        try {
          ctx.voiceprints.rename(String(payload.id ?? ''), payload.name)
          ctx.broadcast({ type: 'voiceprints', kind: 'renamed' })
          return sendJson(req, res, 200, { ok: true, profiles: ctx.voiceprints.list() })
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/remove-template',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        try {
          ctx.voiceprints.removeTemplate(payload.profileId, payload.templateId)
          ctx.broadcast({ type: 'voiceprints', kind: 'removed' })
          return sendJson(req, res, 200, { ok: true, profiles: ctx.voiceprints.list() })
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/merge',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        try {
          const result = ctx.voiceprints.mergeProfiles({
            fromId: payload.fromId,
            intoId: payload.intoId,
            name: payload.name == null ? null : String(payload.name),
          })
          ctx.broadcast({ type: 'voiceprints', kind: 'merged' })
          return sendJson(req, res, 200, { ok: true, ...result, profiles: ctx.voiceprints.list() })
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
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
          const result = await ctx.voiceprints.learnFromSpeaker({
            dir,
            source,
            speaker,
            name,
            profileId: payload.profileId ? String(payload.profileId) : null,
            newProfile: payload.newProfile === true,
            replaceTemplateId: payload.replaceTemplateId ? String(payload.replaceTemplateId) : null,
          })
          return sendJson(req, res, 200, { ...result, profiles: ctx.voiceprints.list() })
        } catch (error) {
          const code = String(error?.message ?? error)
          if (code === 'template-limit' || code === 'ambiguous-profile') {
            return sendJson(req, res, 409, { ...(error.details ?? {}), error: code, profiles: ctx.voiceprints.list() })
          }
          return failure(req, res, error)
        }
      })
    },
  },
  {
    method: 'POST',
    pattern: '/voiceprints/match',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        try {
          if (ctx.state.status === 'recording') return sendJson(req, res, 409, { error: 'meeting-recording' })
          const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : ctx.state.dir
          if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
          const result = await ctx.voiceprints.matchMeeting({ dir })
          return sendJson(req, res, 200, result)
        } catch (error) {
          return failure(req, res, error)
        }
      })
    },
  },
]
