/**
 * Cross-process constants shared by the host, engine, client bundle and tools.
 *
 * Keep this module pure data: no Node built-ins and no browser globals. The
 * client build bundles it, while Node imports the same values directly.
 */

/** The engine binds and accepts requests only on loopback. */
export const ENGINE_HOST = '127.0.0.1'
export const DEFAULT_ENGINE_PORT = 41871

/** Per-launch engine capability, injected into the DSH page by the host half. */
export const MEETING_AUTH_GLOBAL = '__DSH_MEETING_AUTH_TOKEN__'

/** Capture sources in their on-wire channel order. */
export const TRACK_IDS = Object.freeze(['mic', 'remote'])
export const TRACK_FILES = Object.freeze({ mic: 'mic.wav', remote: 'remote.wav' })
export const TRACKS_FILE = 'tracks.json'

export const MINUTES_FILE = 'minutes.md'
export const MINUTES_AUDIT_FILE = 'minutes.audit.json'

/**
 * The on-disk layout of one meeting directory. Writers and readers import this
 * object so a new name cannot be added on only one side.
 */
export const MEETING_FILES = Object.freeze({
  audio: 'audio.wav',
  tracks: TRACKS_FILE,
  transcript: 'transcript.jsonl',
  finalTranscript: 'transcript.final.jsonl',
  whisperTranscript: 'transcript.whisper.jsonl',
  aiCorrections: 'ai-corrections.json',
  meta: 'meta.json',
  translations: 'translations.json',
  speakers: 'speakers.json',
  speakerNames: 'speaker-names.json',
  minutes: MINUTES_FILE,
  minutesAudit: MINUTES_AUDIT_FILE,
})

/**
 * Fresh-install defaults. `settingsVersion` is file metadata and therefore not
 * part of this object. Fields kept for compatibility are documented beside the
 * normalisers in engine/settings-store.js.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  refine: false,
  refineMaxMinutes: 30,
  threads: 14,
  translateTo: Object.freeze([]),
  autoMinutes: true,
  minRms: 0.002,
  expectedSpeakers: 0,
  micExpectedSpeakers: 0,
  remoteExpectedSpeakers: 0,
  voiceprintMatching: false,
  overlayEnabled: true,
  overlayScale: 1,
  overlayDrag: false,
  overlayLines: 3,
  meetingLanguage: 'auto',
  minutesModel: 'auto',
  minutesLanguage: 'auto',
  minutesEffort: 'auto',
  minutesPrompt: '',
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  aiCorrect: false,
  aiCorrectModel: 'auto',
  aiCorrectEffort: 'off',
  aiCorrectPrompt: '',
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  remoteMeeting: true,
  micProcessing: 'clean',
  micDeviceId: '',
})

/**
 * Fresh-install defaults for a platform. macOS requires an explicit opt-in for
 * computer-output capture; every other platform keeps remote capture on.
 *
 * @param {NodeJS.Platform} platform
 */
export const defaultSettingsForPlatform = platform =>
  platform === 'darwin' ? { ...DEFAULT_SETTINGS, remoteMeeting: false } : DEFAULT_SETTINGS
