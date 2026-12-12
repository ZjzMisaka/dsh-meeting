/**
 * Speaker names and labels: the cross-meeting name book, per-meeting renames, and
 * manual assign/merge of a caption's speaker.
 *
 * `assign` and `merge` share one handler because they share the whole lookup and
 * save path; they only diverge on the payload they read.
 */
import { readJsonBody, sendJson } from '../http.js'

export const speakerRoutes = [
  {
    method: 'GET',
    pattern: '/speakers/registry',
    handler: (ctx, req, res) => sendJson(req, res, 200, { names: ctx.names.load() }),
  },
  {
    method: 'POST',
    pattern: '/speakers/registry/remove',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const target = String(payload.name ?? '')
          .trim()
          .toLowerCase()
        const names = ctx.names.load().filter(name => name.toLowerCase() !== target)
        ctx.names.save(names)
        return sendJson(req, res, 200, { names })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/speakers/rename',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : state.dir
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        const speaker = Number(payload.speaker)
        const name = String(payload.name ?? '').trim()
        if (!Number.isInteger(speaker) || speaker <= 0) return sendJson(req, res, 400, { error: 'bad-speaker' })
        const names = ctx.diarization.loadNames(dir)
        if (name) names[String(speaker)] = name
        else delete names[String(speaker)]
        ctx.diarization.saveNames(dir, names)
        if (name) ctx.names.remember(name)
        for (const caption of state.captions) {
          if (caption.speaker !== speaker) continue
          if (name) caption.speakerName = name
          else delete caption.speakerName
        }
        ctx.broadcast({ type: 'speakers', names })
        return sendJson(req, res, 200, { names })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/speakers/assign',
    handler: assignOrMerge,
  },
  {
    method: 'POST',
    pattern: '/speakers/merge',
    handler: assignOrMerge,
  },
]

/** One caption's speaker, or a merge of two speakers, on the live or a saved meeting. */
function assignOrMerge(ctx, req, res, params, url) {
  readJsonBody(req, res, payload => {
    const { state } = ctx
    const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : state.dir
    if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
    const captions = ctx.diarization.captionsFor(dir)
    const report = ctx.store.readSpeakerReport(dir)
    const quality = report?.quality ?? null

    if (url.pathname === '/speakers/merge') {
      const from = Number(payload.from)
      const to = Number(payload.to)
      if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0 || from === to) {
        return sendJson(req, res, 400, { error: 'bad-speakers' })
      }
      let touched = 0
      for (const caption of captions) {
        if (caption.speaker !== from) continue
        caption.speaker = to
        caption.speakerConfidence = 1
        touched += 1
      }
      if (touched === 0) return sendJson(req, res, 400, { error: 'nothing-to-merge' })
      ctx.diarization.renumber(dir, captions)
      const groups = ctx.diarization.groups(captions)
      ctx.store.writeFinalTranscript(dir, captions)
      ctx.diarization.saveReport(dir, { quality, groups, manual: true })
      return sendJson(req, res, 200, { ok: true, count: groups.length, groups })
    }

    const caption = captions.find(item => item.id === payload.captionId)
    if (!caption) return sendJson(req, res, 404, { error: 'no-such-caption' })
    const target = payload.speaker
    if (target === 'none') {
      delete caption.speaker
      delete caption.speakerConfidence
    } else {
      let number
      if (target === 'new') {
        const used = captions.map(item => Number(item.speaker) || 0)
        number = Math.max(0, ...used) + 1
      } else {
        number = Number(target)
      }
      if (!Number.isInteger(number) || number <= 0 || number > 99) {
        return sendJson(req, res, 400, { error: 'bad-speaker' })
      }
      caption.speaker = number
      caption.speakerConfidence = 1
    }
    const groups = ctx.diarization.groups(captions)
    ctx.store.writeFinalTranscript(dir, captions)
    ctx.diarization.saveReport(dir, { quality, groups, manual: true })
    return sendJson(req, res, 200, { ok: true, count: groups.length, groups })
  })
}
