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

/** The `/state` body: status, per-job progress, settings the panel mirrors, captions. */
function buildStateView(ctx) {
  const { state, settings } = ctx
  const capabilities = ctx.capabilities.read()
  return {
    status: state.status,
    dir: state.dir,
    startedAt: state.startedAt,
    count: state.captions.length,
    countTotal: state.seq,
    diarizing: state.diarizing,
    diarizeDir: state.diarizeDir ?? null,
    diarizeRev: state.diarizeRev ?? 0,
    diarizeProgress: state.diarizeProgress ?? null,
    speakerQuality: state.speakerQuality,
    speakerTracks: state.speakerTracks ?? null,
    diarizationRev: state.diarizationRev ?? 0,
    recutting: state.recutting,
    recutProgress: state.recutProgress ?? null,
    refining: state.refining,
    refineDir: state.refineDir ?? null,
    refineRev: state.refineRev ?? 0,
    progress: state.progress ?? null,
    skipped: state.refineSkipped,
    whisper: capabilities.whisper,
    diarization: capabilities.diarization,
    models: capabilities.models,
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
    download: state.download ?? null,
    translateTo: settings.translateTo ?? 'off',
    overlayLines: ctx.overlayLineCount(),
    minutesModel: settings.minutesModel ?? 'auto',
    minutesLanguage: settings.minutesLanguage ?? 'auto',
    minutesEffort: settings.minutesEffort ?? 'auto',
    expectedSpeakers: Number(settings.expectedSpeakers ?? 0),
    micExpectedSpeakers: Number(settings.micExpectedSpeakers ?? 0),
    remoteExpectedSpeakers: Number(settings.remoteExpectedSpeakers ?? 0),
    minutesRequest: state.minutesRequest ?? 0,
    minutesGenerating: state.minutesGenerating === true,
    minutesError: state.minutesError ?? null,
    minutesRequestDir: state.minutesRequestDir ?? null,
    translateModel: settings.translateModel ?? 'auto',
    translateEffort: settings.translateEffort ?? 'off',
    translateContext: Number(settings.translateContext ?? 2),
    translateRetry: state.translateRetry ?? 0,
    translation: ctx.translate.view(),
    retranslateModel: settings.retranslateModel ?? 'auto',
    retranslateEffort: settings.retranslateEffort ?? 'auto',
    retranslateBudget: settings.retranslateBudget ?? 8000,
    retranslate: ctx.translate.retranslateView(),
    remoteMeeting: settings.remoteMeeting === true,
    remoteAudioPort: state.remoteAudioPort ?? null,
    remoteAudioToken: state.remoteAudioToken ?? null,
    // off | unavailable | starting | ready | failed, plus a displayable reason.
    remoteAudio: state.remoteAudio ?? { status: 'off' },
    tracks: state.tracks ?? [],
    // The recorder reads its capture constraints from here, so a change reaches the
    // microphone at the start of the next meeting rather than mid-recording.
    micProcessing: settings.micProcessing ?? 'clean',
    micDeviceId: settings.micDeviceId ?? '',
    llmRoutes: state.llmRoutes,
    speakers: state.speakerCount,
    captions: state.captions.slice(-ctx.caps.stateCaptionWindow),
  }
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
    handler: (ctx, req, res) => sendJson(req, res, 200, buildStateView(ctx)),
  },
]
