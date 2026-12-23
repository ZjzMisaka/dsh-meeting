/**
 * Saved meetings: the history list, one meeting's detail, one caption's audio
 * clip, and deletion.
 *
 * The clip route is registered before the detail route on purpose: both are GETs
 * under `/meetings/`, and the detail route's matcher accepts anything after the
 * slash, so it would otherwise swallow `/meetings/<id>/clip`.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { readWavClip } from '../lib/wav.js'
import { normalizeSource } from '../lib/tracks.js'
import { corsHeadersFor, decodeSegment, readJsonBody, sendJson } from '../http.js'
import { meetingAudioFile, readMinutesAudit } from '../meeting-files.js'

const MEETINGS_PREFIX = '/meetings/'
const CLIP_SUFFIX = '/clip'

/** `/meetings/<id>/clip` — the id may itself contain slashes, which is the client's error to see. */
function matchClip(pathname) {
  if (!pathname.startsWith(MEETINGS_PREFIX) || !pathname.endsWith(CLIP_SUFFIX)) return null
  return { id: pathname.slice(MEETINGS_PREFIX.length, -CLIP_SUFFIX.length) }
}

/** `/meetings/<anything>` — deliberately greedy, so a bad id still answers as a bad id. */
function matchMeeting(pathname) {
  if (!pathname.startsWith(MEETINGS_PREFIX)) return null
  return { id: pathname.slice(MEETINGS_PREFIX.length) }
}

export const meetingRoutes = [
  {
    method: 'GET',
    pattern: '/meetings',
    handler: (ctx, req, res) => {
      const ids = ctx.store.listIds()
      return sendJson(req, res, 200, { meetings: ids.sort().reverse().map(id => ctx.store.summary(id)) })
    },
  },
  {
    method: 'GET',
    match: matchClip,
    handler: (ctx, req, res, params, url) => {
      const id = decodeSegment(params.id)
      if (!id) return sendJson(req, res, 400, { error: 'bad-meeting-id' })
      const dir = ctx.store.meetingDir(id)
      if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
      let source = null
      const rawSource = url.searchParams.get('source')
      if (rawSource) {
        source = normalizeSource(rawSource)
        if (!source) return sendJson(req, res, 400, { error: 'bad-source' })
      }
      const audio = meetingAudioFile(dir, source)
      if (!audio || !existsSync(audio)) return sendJson(req, res, 404, { error: 'no-audio' })
      const t0 = Number(url.searchParams.get('t0') ?? 0)
      const t1 = Number(url.searchParams.get('t1') ?? t0)
      if (!Number.isFinite(t0) || !Number.isFinite(t1)) return sendJson(req, res, 400, { error: 'bad-range' })
      // Half a second of lead-in and tail so the line does not start or end clipped.
      const start = Math.max(0, Math.min(t0, t1) - 0.5)
      const end = Math.max(t0, t1) + 0.5
      try {
        const clip = readWavClip(audio, start, end)
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-length': clip.buffer.length,
          ...corsHeadersFor(req),
          'cache-control': 'no-store',
        })
        return res.end(clip.buffer)
      } catch (error) {
        console.error('[engine] clip failed:', error.message)
        return sendJson(req, res, 400, { error: 'cannot-read-audio' })
      }
    },
  },
  {
    method: 'GET',
    match: matchMeeting,
    handler: (ctx, req, res, params) => {
      const id = decodeSegment(params.id)
      if (!id) return sendJson(req, res, 400, { error: 'bad-meeting-id' })
      const dir = ctx.store.meetingDir(id)
      if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
      let minutes = null
      try {
        minutes = readFileSync(join(dir, ctx.files.minutes), 'utf8')
      } catch {}
      const captions = ctx.store.readCaptions(dir)
      ctx.diarization.applyNames(dir, captions)
      ctx.translate.applyTo(dir, captions)
      const audit = readMinutesAudit(dir, { minutes, captions })
      const report = ctx.store.readSpeakerReport(dir)
      return sendJson(req, res, 200, {
        meeting: ctx.store.summary(id),
        captions,
        minutes,
        audit,
        preview: ctx.minutes.previewFor(dir),
        speakers: report
          ? {
              version: report.version ?? 2,
              count: report.count ?? 0,
              quality: report.quality ?? null,
              groups: report.groups ?? [],
              ...(report.tracks ? { tracks: report.tracks } : {}),
            }
          : null,
        tracks: ctx.store.trackIds(dir),
      })
    },
  },
  {
    method: 'POST',
    pattern: '/meetings/delete',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        const ids = payload.ids ?? []
        if (!Array.isArray(ids) || ids.length === 0) return sendJson(req, res, 400, { error: 'nothing-to-delete' })
        if (state.status === 'recording') return sendJson(req, res, 409, { error: 'stop the meeting first' })
        // A re-cut is writing into a meeting directory; deleting either side now
        // would leave the job writing into a removed tree.
        if (ctx.recut.isActive()) return sendJson(req, res, 409, { error: 'stop the re-cut first' })
        // Speaker separation and refinement write into the same directory; a
        // delete mid-write would make the job fail against a removed tree.
        if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'stop the speaker separation first' })
        if (ctx.refinement.isActive()) return sendJson(req, res, 409, { error: 'stop the refinement first' })
        if (ids.some(id => ctx.meetingWork.isBusy(ctx.store.meetingDir(id)))) {
          return sendJson(req, res, 409, { error: 'meeting-busy' })
        }
        const deleted = []
        const failed = []
        for (const id of ids) {
          const dir = ctx.store.meetingDir(id)
          if (!dir) {
            failed.push(id)
            continue
          }
          try {
            rmSync(dir, { recursive: true, force: true })
            deleted.push(id)
            // A re-cut lives inside the meeting it was cut from, and its own jobs
            // point at that child directory.
            const under = path => typeof path === 'string' && (path === dir || path.startsWith(dir + sep))
            // A job writing into a deleted directory would fail on every batch.
            if (under(ctx.translate.retranslateDirectory())) ctx.translate.cancel('the meeting was deleted')
            ctx.minutes.forgetMeeting(dir)
            if (state.dir === dir) {
              state.dir = null
              state.captions = []
              state.seq = 0
              state.speakerCount = 0
            }
          } catch {
            failed.push(id)
          }
        }
        console.log(`[engine] deleted ${deleted.length} meetings, ${failed.length} failed`)
        // Voiceprints live on their own and survive meeting deletion by default.
        // Only an explicit request removes templates whose origins include a
        // meeting that was actually deleted.
        let voiceprintsRemoved = 0
        if (payload.deleteVoiceprints === true && deleted.length > 0) {
          voiceprintsRemoved = ctx.voiceprints.removeForMeetings(deleted)
          if (voiceprintsRemoved > 0) ctx.broadcast({ type: 'voiceprints', kind: 'removed' })
        }
        return sendJson(req, res, 200, { deleted, failed, voiceprintsRemoved })
      })
    },
  },
]
