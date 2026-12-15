/**
 * The engine runtime: the one object routes are handed.
 *
 * It owns every mutable value the routes need — the live `state`, the `settings`
 * object, the sidecar and writer handles, the broadcast socket set, the models and
 * meetings paths, and the caps/limits — and hangs the domain services off itself.
 * No route module and no service keeps module-level mutable state of its own, so a
 * second runtime in the same process is a fresh engine rather than a shared one.
 */
import { DEFAULT_QUEUE_LIMIT, MAX_QUEUE_LIMIT, paginationLimit as pageLimit } from './http.js'
import {
  applySettingsPatch,
  loadSettingsForRuntime,
  overlayLineCount,
  saveSettings as writeSettings,
  settingsPath,
} from './settings-store.js'
import {
  MEETING_FILES,
  freshMeetingDir,
  listDirNames,
  listMeetingIds,
  meetingSummary,
  readJsonl,
  readMeetingCaptions,
  readMeetingMeta,
  readSpeakerReport,
  meetingTrackIds,
  meetingTracks,
  resolveMeetingTarget,
  validatedMeetingDir,
  writeFinalTranscript,
} from './meeting-files.js'
import { loadNameBook, rememberName, saveNameBook } from './name-book.js'
import { createCapabilities } from './capability-cache.js'
import { createTranslate } from './translate.js'
import { createCapture } from './capture.js'
import { createDiarization } from './diarization.js'
import { createRecut } from './recut-job.js'
import { createSidecars } from './sidecars.js'

/**
 * Live engine state.
 *
 * `status`, `dir`, `captions` and `seq` are the recording itself; the rest are
 * per-job progress and result fields that a running pass fills in (`progress`,
 * `modelError`, `download`, `clientStats` and friends are created on first use
 * rather than declared here, so this list is not the full key set).
 */
function createState() {
  return {
    status: 'idle',
    dir: null,
    startedAt: null,
    captions: [],
    seq: 0,
    diarizing: false,
    /** The meeting the current (or last) diarization was aimed at, so notices can be scoped. */
    diarizeDir: null,
    /** Bumped for every diarization attempt, so a repeated warning can be told apart. */
    diarizeRev: 0,
    refining: false,
    /** The meeting being refined right now, and a counter bumped when a pass ends. */
    refineDir: null,
    refineRev: 0,
    recutting: false,
    recutProgress: null,
    speakerCount: 0,
    speakerQuality: null,
    speakerTracks: null,
    tracks: [],
    diarizationRev: 0,
    diarizeProgress: null,
    refineSkipped: null,
    llmRoutes: [],
    minutesRequest: 0,
    minutesRequestDir: null,
    minutesGenerating: false,
    minutesError: null,
    remoteAudioPort: null,
    // Per-launch secret the browser must present to the system-audio helper.
    // Never persisted; rotated every time the helper is started.
    remoteAudioToken: null,
    // off | unavailable | starting | ready | failed (+ optional reason)
    remoteAudio: { status: 'off' },
    translateRetry: 0,
    translateProgress: null,
    backfillUntil: null,
    retranslate: null,
    retranslateRev: 0,
  }
}

/**
 * Build one engine runtime.
 *
 * @param {object} options
 * @param {number} options.port
 * @param {string} options.models
 * @param {string} options.root
 * @param {string} options.dataRoot where settings.json and the name book live
 * @param {string} [options.cacheRoot] where the downloaded ONNX Runtime lives; defaults to dataRoot
 * @param {string} options.token
 * @param {string} options.overlayPath
 * @param {string} options.systemAudioPath
 * @param {string} options.language
 * @param {number} options.segmentSeconds
 * @param {boolean} options.ortReady
 * @param {boolean} options.ortWanted
 * @param {{OPEN: number}} options.webSocket the `ws` WebSocket class, for its OPEN constant
 * @returns {object}
 */
export function createRuntime(options) {
  const settingsFile = settingsPath(options.dataRoot)

  const runtime = {
    port: options.port,
    models: options.models,
    root: options.root,
    // The one spelling of the user-state directory: every non-meeting file the
    // engine writes derives from it, so relocating state is one flag.
    dataRoot: options.dataRoot,
    // Caches are not user work: the optional ONNX Runtime sits in the cache
    // root while settings and the name book stay in dataRoot. Standalone engine
    // callers that only pass --data keep the old layout.
    cacheRoot: options.cacheRoot ?? options.dataRoot,
    token: options.token,
    language: options.language,
    segmentSeconds: options.segmentSeconds,
    overlayPath: options.overlayPath,
    systemAudioPath: options.systemAudioPath,
    ortReady: options.ortReady === true,
    ortWanted: options.ortWanted === true,

    state: createState(),
    settings: loadSettingsForRuntime(settingsFile),

    // Recording handles, replaced as a meeting starts and stops.
    wavWriter: null,
    overlayProcess: null,
    systemAudioProcess: null,
    segmenter: null,
    recognizer: null,

    // Every `/ingest` connection; the caption events go back out over them.
    sockets: new Set(),

    /** Caps and limits the routes and the services share. */
    caps: {
      maxCaptions: 5000,
      stateCaptionWindow: 300,
      defaultQueueLimit: DEFAULT_QUEUE_LIMIT,
      maxQueueLimit: MAX_QUEUE_LIMIT,
    },

    /** The on-disk contract, so a route can name a file without a literal. */
    files: MEETING_FILES,
  }

  runtime.settingsStore = {
    /** Apply a PATCH body in place and normalise exactly what a patch normalises. */
    patch: patch => applySettingsPatch(runtime.settings, patch),
    save: () => writeSettings(settingsFile, runtime.settings),
    file: settingsFile,
  }

  runtime.store = {
    readJsonl,
    readCaptions: readMeetingCaptions,
    writeFinalTranscript,
    readSpeakerReport,
    trackIds: meetingTrackIds,
    tracks: meetingTracks,
    summary: id => meetingSummary(runtime.root, id),
    recutOf: id => readMeetingMeta(runtime.root, id).recutOf ?? null,
    meetingDir: id => validatedMeetingDir(runtime.root, id),
    resolveTarget: payload => resolveMeetingTarget({ root: runtime.root, stateDir: runtime.state.dir }, payload),
    freshDir: () => freshMeetingDir(runtime.root),
    listIds: () => listMeetingIds(runtime.root),
    listDirNames: () => listDirNames(runtime.root),
    files: MEETING_FILES,
  }

  runtime.names = {
    load: () => loadNameBook(runtime.dataRoot),
    save: names => saveNameBook(runtime.dataRoot, names),
    remember: name => rememberName(runtime.dataRoot, name),
  }

  /**
   * Send one event to every connected viewer.
   *
   * The sockets in here are the `/ingest` connections; a recorder that has gone
   * away is skipped rather than treated as an error.
   *
   * @param {object} message
   */
  runtime.broadcast = message => {
    const data = JSON.stringify(message)
    for (const socket of runtime.sockets) if (socket.readyState === options.webSocket.OPEN) socket.send(data)
  }

  runtime.overlayLineCount = () => overlayLineCount(runtime.settings)
  runtime.paginationLimit = (url, caps) => pageLimit(url, caps ?? runtime.caps)

  // The capability probes `/state` reports, cached so a poll is not six stats.
  runtime.capabilities = createCapabilities(runtime.models, runtime.cacheRoot)

  runtime.translate = createTranslate(runtime)
  runtime.sidecars = createSidecars(runtime)
  runtime.diarization = createDiarization(runtime)
  runtime.recut = createRecut(runtime)
  runtime.capture = createCapture(runtime)

  return runtime
}
