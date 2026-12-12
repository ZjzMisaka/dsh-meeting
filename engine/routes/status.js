/**
 * Liveness and the one big snapshot the page polls.
 *
 * `/state` is the engine's whole visible surface, so it lists every field the
 * panel reads; adding a field here is how a new capability becomes visible.
 */
import { diarizationAvailable } from '../lib/diarize.js'
import { modelStatus } from '../lib/models.js'
import { whisperAvailable } from '../lib/whisper.js'
import { sendJson } from '../http.js'

/** The `/state` body: status, per-job progress, settings the panel mirrors, captions. */
function buildStateView(ctx) {
  const { state, settings } = ctx
  return {
    status: state.status,
    dir: state.dir,
    startedAt: state.startedAt,
    count: state.captions.length,
    diarizing: state.diarizing,
    diarizeProgress: state.diarizeProgress ?? null,
    speakerQuality: state.speakerQuality,
    diarizationRev: state.diarizationRev ?? 0,
    recutting: state.recutting,
    recutProgress: state.recutProgress ?? null,
    refining: state.refining,
    progress: state.progress ?? null,
    skipped: state.refineSkipped,
    whisper: whisperAvailable(ctx.models),
    diarization: diarizationAvailable(ctx.models),
    models: modelStatus(ctx.models),
    download: state.download ?? null,
    translateTo: settings.translateTo ?? 'off',
    overlayLines: ctx.overlayLineCount(),
    minutesModel: settings.minutesModel ?? 'auto',
    minutesLanguage: settings.minutesLanguage ?? 'auto',
    minutesEffort: settings.minutesEffort ?? 'auto',
    expectedSpeakers: Number(settings.expectedSpeakers ?? 0),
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
