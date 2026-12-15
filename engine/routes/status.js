/**
 * Liveness and the one big snapshot the page polls.
 *
 * `/state` is the engine's whole visible surface, so it lists every field the
 * panel reads; adding a field here is how a new capability becomes visible.
 *
 * Two fields describe how much of a meeting is in memory:
 *
 *   `count`      captions still held in memory, capped at `caps.maxCaptions`
 *   `countTotal` captions recorded for this meeting, which is what the transcript
 *                file holds; it keeps counting past the cap
 *
 * They only differ on a meeting longer than the cap. `count` is what the panel
 * can render; `countTotal` is the honest total the file has.
 */
import { existsSync } from 'node:fs'
import { sendJson } from '../http.js'
import { recutSupported } from '../lib/ort-runtime.js'
import { whisperSupported } from '../lib/whisper.js'
import { buildStateView } from '../state-view.js'

/** The `/state` body: status, per-job progress, settings the panel mirrors, captions. */
function viewFor(ctx) {
  return buildStateView({
    state: ctx.state,
    settings: ctx.settings,
    capabilities: ctx.capabilities.read(),
    // Which optional platform-bound pieces this host can actually run. The page
    // uses this to hide downloads/actions that would be dead on this Mac.
    support: {
      platform: process.platform,
      arch: process.arch,
      whisper: whisperSupported(),
      recut: recutSupported(),
      overlay: Boolean(ctx.overlayPath && existsSync(ctx.overlayPath)),
      systemAudio: Boolean(ctx.systemAudioPath && existsSync(ctx.systemAudioPath)),
    },
    translation: ctx.translate.view(),
    retranslate: ctx.translate.retranslateView(),
    recut: ctx.recut.view(),
    speakerJob: ctx.diarization.view(),
    minutes: ctx.minutes.view(),
    refinement: ctx.refinement.view(),
    remoteAudioState: ctx.sidecars.view(),
    downloadState: ctx.download.view(),
    overlayLines: ctx.overlayLineCount(),
    caps: ctx.caps,
  })
}

export const statusRoutes = [
  {
    method: 'GET',
    pattern: '/health',
    handler: (ctx, req, res) => sendJson(req, res, 200, { ok: true, status: ctx.state.status }),
  },
  {
    method: 'GET',
    pattern: '/state',
    handler: (ctx, req, res) => sendJson(req, res, 200, viewFor(ctx)),
  },
]
