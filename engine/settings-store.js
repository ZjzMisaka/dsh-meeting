/**
 * The post-meeting switches: defaults, on-disk load/save, and the normalisation
 * a patch has to go through.
 *
 * Startup and PATCH deliberately normalise different key sets — startup clamps
 * `expectedSpeakers`, a patch does not — so the two paths stay separate rather
 * than sharing one "normalize everything" step that would change behaviour.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Post-meeting switches; editable from the panel and persisted next to the models. */
export const DEFAULT_SETTINGS = {
  refine: false,
  refineMaxMinutes: 30,
  threads: 14,
  translateTo: [],
  autoMinutes: true,
  minRms: 0.002,
  expectedSpeakers: 0,
  micExpectedSpeakers: 0,
  remoteExpectedSpeakers: 0,
  // Display only: recording, transcription, translation and minutes keep
  // working when the floating captions are switched off. Fresh installs show
  // the overlay, exactly as before; an explicit false is kept on disk.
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
  // Retranslation is a separate, manual pass: a thinking model is allowed here,
  // and the budget is the estimated output tokens of one request.
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  // New installs capture the computer output as well as the microphone. A saved
  // choice (including an explicit false) still overrides this default.
  remoteMeeting: true,
  // The browser's own voice processing is tuned for calls, not for recognition: its
  // noise suppressor gates quiet audio to digital silence. The default keeps the echo
  // canceller and the automatic gain (which still feeds the engine's level gate) and
  // drops only the suppressor; `raw` turns every stage off for a microphone whose
  // gain is set by hand.
  micProcessing: 'clean',
  micDeviceId: '',
}

const EFFORTS = ['auto', 'off', 'low', 'high', 'max']
/** The capture modes the page understands; anything else falls back to `clean`. */
export const MIC_PROCESSING = ['clean', 'raw', 'call']

export function normalizeTargets(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  const allowed = list.filter(item => item === 'zh' || item === 'ja' || item === 'en')
  return [...new Set(allowed)]
}

/** An unknown or missing effort always falls back to the documented default. */
export function normalizeEffort(value, fallback) {
  return EFFORTS.includes(value) ? value : fallback
}

/**
 * The meeting-language lock, or null when the meeting is multi-language (`auto`).
 *
 * Two passes recognise a meeting — the live one and the re-cut — and both must
 * honour the same lock. It lives here so neither can drift: the re-cut used to
 * ignore the setting entirely and recognise everything as `auto`.
 *
 * @param {{meetingLanguage?: unknown}} settings
 * @returns {string|null}
 */
export function lockedMeetingLanguage(settings) {
  const value = settings?.meetingLanguage
  return value && value !== 'auto' ? String(value) : null
}

/** Context is a small quality hint: keep it a whole number of lines, 0-5. */
export function normalizeContext(value, fallback) {
  const count = Number(value)
  return Number.isInteger(count) && count >= 0 && count <= 5 ? count : fallback
}

/** One retranslation request: a few hundred tokens is pointless, a huge one truncates. */
export function normalizeBudget(value, fallback) {
  const tokens = Math.trunc(Number(value))
  return Number.isFinite(tokens) && tokens >= 500 && tokens <= 32000 ? tokens : fallback
}

/**
 * The speaker hint is clamped to what the diarizer can honour (0 = no hint).
 *
 * Load and PATCH both call this: a PATCH used to store the raw value, so the
 * clamp only took effect after a restart and `/settings` could echo a number the
 * next boot would silently change.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeExpectedSpeakers(value) {
  return Math.max(0, Math.min(20, Math.trunc(Number(value) || 0)))
}

/**
 * The capture mode: `clean` (echo cancellation only), `raw` (nothing), `call`
 * (everything, which is what every release before this one did).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeMicProcessing(value) {
  return MIC_PROCESSING.includes(value) ? String(value) : 'clean'
}

/**
 * A `MediaDeviceInfo.deviceId` is an opaque string the browser owns; the empty
 * string is "whatever the system calls default", which is what an unset install
 * has. Truncated so a malformed patch cannot grow settings.json without bound.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeMicDeviceId(value) {
  return typeof value === 'string' ? value.slice(0, 256) : ''
}

/** settings.json lives in the data directory (`--data`), beside nothing in particular. */
export function settingsPath(dataRoot) {
  return join(dataRoot, 'settings.json')
}

/**
 * Read settings.json, falling back to the defaults when there is none.
 *
 * @param {string} path
 * @param {string} [platform] the host OS; macOS keeps remote capture opt-in
 * @returns {Record<string, unknown>}
 */
export function loadSettings(path, platform = process.platform) {
  let stored
  try {
    stored = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    stored = {}
  }
  // Remote capture is a young platform-bound path. Keep it off on a fresh macOS
  // install until it has been validated on real hardware; an explicit choice in
  // settings.json (true or false) is always kept. Windows keeps its existing
  // default.
  const defaults = platform === 'darwin' ? { ...DEFAULT_SETTINGS, remoteMeeting: false } : DEFAULT_SETTINGS
  const merged = { ...defaults, ...stored }
  const hasTrackedCounts =
    Object.prototype.hasOwnProperty.call(stored, 'micExpectedSpeakers') ||
    Object.prototype.hasOwnProperty.call(stored, 'remoteExpectedSpeakers')
  if (!hasTrackedCounts && Object.prototype.hasOwnProperty.call(stored, 'expectedSpeakers')) {
    // A pre-track install only had one count. Make that value the visible
    // microphone count once; new meetings otherwise start from a hidden old hint.
    merged.micExpectedSpeakers = normalizeExpectedSpeakers(stored.expectedSpeakers)
    merged.expectedSpeakers = 0
  }
  merged.translateTo = normalizeTargets(merged.translateTo)
  merged.translateEffort = normalizeEffort(merged.translateEffort, 'off')
  merged.minutesEffort = normalizeEffort(merged.minutesEffort, 'auto')
  merged.retranslateEffort = normalizeEffort(merged.retranslateEffort, 'auto')
  merged.translateContext = normalizeContext(merged.translateContext, 2)
  merged.retranslateBudget = normalizeBudget(merged.retranslateBudget, 8000)
  merged.remoteMeeting = merged.remoteMeeting === true
  merged.overlayEnabled = merged.overlayEnabled !== false
  merged.expectedSpeakers = normalizeExpectedSpeakers(merged.expectedSpeakers)
  merged.micExpectedSpeakers = normalizeExpectedSpeakers(merged.micExpectedSpeakers)
  merged.remoteExpectedSpeakers = normalizeExpectedSpeakers(merged.remoteExpectedSpeakers)
  merged.micProcessing = normalizeMicProcessing(merged.micProcessing)
  merged.micDeviceId = normalizeMicDeviceId(merged.micDeviceId)
  return merged
}

/**
 * Apply one PATCH body to the live settings object, in the order the panel expects.
 *
 * Mutates `settings` rather than replacing it: every holder of the object (a
 * running job, a queued broadcast) keeps reading the current values.
 *
 * @param {Record<string, unknown>} settings
 * @param {Record<string, unknown>} patch
 */
export function applySettingsPatch(settings, patch) {
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in patch) settings[key] = patch[key]
  }
  // Editing the visible microphone count retires a hidden legacy hint. Otherwise
  // setting it back to "auto" would still be overridden by the old single count.
  if ('micExpectedSpeakers' in patch && !('expectedSpeakers' in patch)) settings.expectedSpeakers = 0
  settings.translateTo = normalizeTargets(settings.translateTo)
  settings.translateEffort = normalizeEffort(settings.translateEffort, 'off')
  settings.minutesEffort = normalizeEffort(settings.minutesEffort, 'auto')
  settings.retranslateEffort = normalizeEffort(settings.retranslateEffort, 'auto')
  settings.translateContext = normalizeContext(settings.translateContext, 2)
  settings.retranslateBudget = normalizeBudget(settings.retranslateBudget, 8000)
  settings.remoteMeeting = settings.remoteMeeting === true
  settings.overlayEnabled = settings.overlayEnabled !== false
  settings.expectedSpeakers = normalizeExpectedSpeakers(settings.expectedSpeakers)
  settings.micExpectedSpeakers = normalizeExpectedSpeakers(settings.micExpectedSpeakers)
  settings.remoteExpectedSpeakers = normalizeExpectedSpeakers(settings.remoteExpectedSpeakers)
  settings.micProcessing = normalizeMicProcessing(settings.micProcessing)
  settings.micDeviceId = normalizeMicDeviceId(settings.micDeviceId)
}

/**
 * Write settings.json; a read-only models directory must not stop the engine.
 *
 * @param {string} path
 * @param {Record<string, unknown>} settings
 */
export function saveSettings(path, settings) {
  try {
    writeFileSync(path, JSON.stringify(settings, null, 2))
  } catch (error) {
    console.error('[engine] cannot save settings:', error.message)
  }
}

/** The overlay's line count, clamped to what the sidecar can draw. */
export function overlayLineCount(settings) {
  return Math.max(2, Math.min(5, Number(settings.overlayLines ?? 3) || 3))
}
