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
    // Provisional, unpersisted lines decoded from the in-progress VAD segment.
    // They are replaced by a caption when the segment closes and are never part
    // of the transcript, translation queue or translation context.
    partials: [],
    seq: 0,
    tracks: [],
  }
}

/** The last speaker-separation result; job activity lives in the diarization service. */
export function createSpeakerResultState() {
  return {
    speakerCount: 0,
    speakerQuality: null,
    speakerTracks: null,
    diarizationRev: 0,
    speakerNamesRev: 0,
  }
}

/** Model catalogue last sent to connected pages. */
export function createModelState() {
  return { llmRoutes: [] }
}

/**
 * Return an independent state object for one runtime. Every array/object field
 * that is safe to preallocate is created fresh; a second runtime must not see
 * mutations made by the first.
 */
export function createRuntimeState() {
  return {
    ...createRecordingState(),
    ...createSpeakerResultState(),
    ...createModelState(),
  }
}
