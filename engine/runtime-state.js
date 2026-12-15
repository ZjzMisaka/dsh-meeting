/**
 * Fresh state for one engine runtime.
 *
 * The fields are grouped by the service that owns their writes. They are still
 * merged into the legacy flat `runtime.state` object so routes and services
 * migrate incrementally without changing `/state` or persisted data.
 */

/** Capture and the active/last meeting. */
export function createRecordingState() {
  return {
    status: 'idle',
    dir: null,
    startedAt: null,
    captions: [],
    seq: 0,
    tracks: [],
  }
}

/** Speaker separation progress and its last result. */
export function createDiarizationState() {
  return {
    diarizing: false,
    diarizeDir: null,
    diarizeRev: 0,
    speakerCount: 0,
    speakerQuality: null,
    speakerTracks: null,
    diarizationRev: 0,
    diarizeProgress: null,
  }
}

/** Whisper refinement progress and skip/failure notice. */
export function createRefinementState() {
  return {
    refining: false,
    refineDir: null,
    refineRev: 0,
    refineSkipped: null,
    progress: null,
  }
}

/** Whole-meeting re-cut progress. */
export function createRecutState() {
  return {
    recutting: false,
    recutProgress: null,
  }
}

/** Model catalogue last sent to connected pages. */
export function createModelState() {
  return { llmRoutes: [] }
}

/** Manual/automatic minutes request tracking. */
export function createMinutesState() {
  return {
    minutesRequest: 0,
    minutesRequestDir: null,
    minutesGenerating: false,
    minutesError: null,
  }
}

/** Loopback system-audio helper handshake; the token exists only in memory. */
export function createRemoteAudioState() {
  return {
    remoteAudioPort: null,
    // Per-launch secret the browser must present to the helper. Rotated when it starts.
    remoteAudioToken: null,
    // off | unavailable | starting | ready | failed (+ optional reason)
    remoteAudio: { status: 'off' },
  }
}

/** Translation retry/backfill cursors and the manual retranslation job. */
export function createTranslateState() {
  return {
    translateRetry: 0,
    translateProgress: null,
    backfillUntil: null,
    retranslate: null,
    retranslateRev: 0,
  }
}

/**
 * Return an independent state object for one runtime. Every array/object field
 * that is safe to preallocate is created fresh; a second runtime must not see
 * mutations made by the first.
 */
export function createRuntimeState() {
  return {
    ...createRecordingState(),
    ...createDiarizationState(),
    ...createRefinementState(),
    ...createRecutState(),
    ...createModelState(),
    ...createMinutesState(),
    ...createRemoteAudioState(),
    ...createTranslateState(),
  }
}
