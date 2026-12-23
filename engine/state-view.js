/**
 * Pure projection of runtime state, settings and capabilities into the `/state`
 * response. Transport-specific filesystem/platform probes stay in the route.
 *
 * `count` is the bounded in-memory caption array length; `countTotal` is the
 * true number recorded for the meeting and can be larger after the cap is hit.
 * The returned captions are a copy of the trailing window and never trim state.
 */
export function buildStateView({
  state,
  settings,
  capabilities,
  support,
  translation,
  retranslate,
  recut,
  speakerJob,
  minutes,
  refinement,
  remoteAudioState,
  downloadState,
  overlayLines,
  caps,
}) {
  return {
    status: state.status,
    dir: state.dir,
    startedAt: state.startedAt,
    count: state.captions.length,
    countTotal: state.seq,
    diarizing: speakerJob.active,
    diarizeDir: speakerJob.dir ?? null,
    diarizeRev: speakerJob.revision ?? 0,
    diarizeProgress: speakerJob.progress ?? null,
    speakerQuality: state.speakerQuality,
    speakerTracks: state.speakerTracks ?? null,
    diarizationRev: state.diarizationRev ?? 0,
    speakerNamesRev: state.speakerNamesRev ?? 0,
    recutting: recut.active,
    recutProgress: recut.progress ?? null,
    refining: refinement.active,
    refineDir: refinement.dir ?? null,
    refineRev: refinement.revision ?? 0,
    progress: refinement.progress ?? null,
    skipped: refinement.skipped,
    whisper: capabilities.whisper,
    diarization: capabilities.diarization,
    models: capabilities.models,
    support,
    download: downloadState ?? null,
    translateTo: settings.translateTo ?? 'off',
    overlayLines,
    minutesModel: settings.minutesModel ?? 'auto',
    minutesLanguage: settings.minutesLanguage ?? 'auto',
    minutesEffort: settings.minutesEffort ?? 'auto',
    expectedSpeakers: Number(settings.expectedSpeakers ?? 0),
    micExpectedSpeakers: Number(settings.micExpectedSpeakers ?? 0),
    remoteExpectedSpeakers: Number(settings.remoteExpectedSpeakers ?? 0),
    minutesRequest: minutes.request,
    minutesGenerating: minutes.generating === true,
    minutesError: minutes.error ?? null,
    minutesRequestDir: minutes.requestDir ?? null,
    // The unverified first model result while its independent check is running.
    // Transient engine memory only; minutes.md and minutes.audit.json stay final.
    minutesPreview: minutes.preview ?? null,
    translateModel: settings.translateModel ?? 'auto',
    translateEffort: settings.translateEffort ?? 'off',
    translateContext: Number(settings.translateContext ?? 2),
    translateRetry: translation?.retry ?? 0,
    translation,
    retranslateModel: settings.retranslateModel ?? 'auto',
    retranslateEffort: settings.retranslateEffort ?? 'auto',
    retranslateBudget: settings.retranslateBudget ?? 8000,
    retranslate,
    remoteMeeting: settings.remoteMeeting === true,
    remoteAudioPort: remoteAudioState.port ?? null,
    remoteAudioToken: remoteAudioState.token ?? null,
    remoteAudio: remoteAudioState.audio ?? { status: 'off' },
    tracks: state.tracks ?? [],
    micProcessing: settings.micProcessing ?? 'clean',
    micDeviceId: settings.micDeviceId ?? '',
    llmRoutes: state.llmRoutes,
    speakers: state.speakerCount,
    captions: state.captions.slice(-caps.stateCaptionWindow),
    // Live drafts only: never persisted, counted, translated or included in the
    // caption window above. A final caption replaces the draft for its source.
    partials: (state.partials ?? []).map(partial => ({ ...partial })),
  }
}
