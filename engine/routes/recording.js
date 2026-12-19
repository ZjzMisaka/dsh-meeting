/**
 * Recording control and the post-meeting jobs that rewrite a finished meeting:
 * refine, diarize, re-cut, and start/stop themselves.
 *
 * These routes share the engine-wide per-launch capability checked in server.js;
 * the overlay and page both present it. Job ownership is separate: meetingWork
 * leases keep edits and other jobs out while a long writer holds the meeting.
 */
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { diarizationAvailable } from '../lib/diarize-model.js'
import { modelStatus } from '../lib/models.js'
import { ortInstalled, recutSupported } from '../lib/ort-runtime.js'
import { segmentationAvailable } from '../lib/recut.js'
import { whisperAvailable } from '../lib/whisper.js'
import { readJsonBody, sendJson } from '../http.js'
import { meetingAudioFile } from '../meeting-files.js'

export const recordingRoutes = [
  {
    method: 'POST',
    pattern: '/refine',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (ctx.refinement.isActive()) return sendJson(req, res, 409, { error: 'already-refining' })
        if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'already-diarizing' })
        if (ctx.recut.isActive()) return sendJson(req, res, 409, { error: 'already-recutting' })
        // A recording owns the microphone and the CPU; a heavy Whisper pass
        // alongside it would degrade the live captions and the meeting's state.
        if (state.status === 'recording') return sendJson(req, res, 409, { error: 'meeting-recording' })
        // The live meeting and any saved one are addressed the same way: the id
        // names a directory, and the transcript is read from disk in full.
        const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : state.dir
        if (!dir) {
          return payload.id
            ? sendJson(req, res, 404, { error: 'no-such-meeting' })
            : sendJson(req, res, 400, { error: 'no-meeting' })
        }
        if (ctx.meetingWork.isBusy(dir)) return sendJson(req, res, 409, { error: 'meeting-busy' })
        const captions = ctx.store.readCaptions(dir)
        if (captions.length === 0) return sendJson(req, res, 400, { error: 'no-meeting' })
        const sources = ctx.store.trackIds(dir)
        const missingTrack = sources.some(source => !meetingAudioFile(dir, source))
        if (!existsSync(meetingAudioFile(dir)) || missingTrack) return sendJson(req, res, 400, { error: 'no-audio' })
        if (!whisperAvailable(ctx.models)) return sendJson(req, res, 400, { error: 'whisper-missing' })
        void ctx.capture.runWhisperRefine(dir, captions)
        return sendJson(req, res, 202, { started: true })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/diarize',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'already-diarizing' })
        if (ctx.refinement.isActive()) return sendJson(req, res, 409, { error: 'already-refining' })
        if (ctx.recut.isActive()) return sendJson(req, res, 409, { error: 'already-recutting' })
        if (state.status === 'recording') return sendJson(req, res, 409, { error: 'stop the meeting first' })
        if (!diarizationAvailable(ctx.models) || !ortInstalled(ctx.cacheRoot) || !recutSupported())
          return sendJson(req, res, 400, { error: 'diarization-model-missing' })
        const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : state.dir
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        if (ctx.meetingWork.isBusy(dir)) return sendJson(req, res, 409, { error: 'meeting-busy' })
        const sources = ctx.store.trackIds(dir)
        const missingTrack = sources.some(source => !meetingAudioFile(dir, source))
        if (!existsSync(meetingAudioFile(dir)) || missingTrack) return sendJson(req, res, 400, { error: 'no-audio' })
        void ctx.diarization.start(dir)
        return sendJson(req, res, 202, { started: true })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/diarize/cancel',
    handler: (ctx, req, res) => {
      const stopped = ctx.diarization.cancel()
      return sendJson(req, res, 200, { ok: true, stopped })
    },
  },
  {
    method: 'POST',
    pattern: '/diarize/delete',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'already-diarizing' })
        const dir = payload.id ? ctx.store.meetingDir(String(payload.id)) : ctx.state.dir
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        if (ctx.meetingWork.isBusy(dir)) return sendJson(req, res, 409, { error: 'meeting-busy' })
        ctx.diarization.clear(dir)
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/recut',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        if (ctx.recut.isActive()) return sendJson(req, res, 409, { error: 'already-recutting' })
        if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'already-diarizing' })
        if (ctx.refinement.isActive()) return sendJson(req, res, 409, { error: 'already-refining' })
        if (ctx.state.status === 'recording') return sendJson(req, res, 409, { error: 'meeting-recording' })
        const target = ctx.store.resolveTarget(payload)
        if (!target) return sendJson(req, res, 400, { error: 'no-meeting' })
        // A re-cut lives in its original's recut/ child; asking to re-cut either
        // version regenerates that one child from the original recording.
        const dir = basename(target) === 'recut' ? dirname(target) : target
        if (ctx.meetingWork.isBusy(dir)) return sendJson(req, res, 409, { error: 'meeting-busy' })
        const missingTrack = ctx.store.trackIds(dir).some(source => !meetingAudioFile(dir, source))
        if (!existsSync(join(dir, ctx.files.audio)) || missingTrack)
          return sendJson(req, res, 400, { error: 'no-audio' })
        if (!segmentationAvailable(ctx.models)) return sendJson(req, res, 200, { available: false, reason: 'no-model' })
        // The package loads once at start-up, so a model that arrived afterwards
        // cannot be served until the engine restarts; a package that failed to
        // load is a different problem and says so.
        if (!ctx.ortReady)
          return sendJson(req, res, 200, { available: false, reason: ctx.ortWanted ? 'no-engine' : 'restart' })
        try {
          const result = await ctx.recut.run(dir)
          return sendJson(req, res, 200, { available: true, ok: true, ...result })
        } catch (error) {
          console.error('[engine] re-cut failed:', error.message)
          return sendJson(req, res, 500, { error: error.message })
        }
      })
    },
  },
  {
    method: '*',
    pattern: '/start',
    handler: startOrStop,
  },
  {
    method: '*',
    pattern: '/stop',
    handler: startOrStop,
  },
]

/**
 * `/start` and `/stop` share their response shape. The capability is checked
 * once for every route in server.js; checking a query parameter again here would
 * reject the browser's Authorization header and break recording with bad-token.
 */
function startOrStop(ctx, req, res, params, url) {
  const { state } = ctx
  if (url.pathname === '/start') {
    if (ctx.refinement.isActive()) return sendJson(req, res, 409, { error: 'refining' })
    if (ctx.diarization.isActive()) return sendJson(req, res, 409, { error: 'diarizing' })
    if (ctx.recut.isActive()) return sendJson(req, res, 409, { error: 'recutting' })
    if (!modelStatus(ctx.models).core) return sendJson(req, res, 400, { error: 'models-missing' })
    ctx.capture.start()
  } else {
    ctx.capture.stop()
  }
  return sendJson(req, res, 200, { status: state.status, dir: state.dir })
}
