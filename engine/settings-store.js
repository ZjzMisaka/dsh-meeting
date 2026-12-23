/**
 * Settings persistence: on-disk load/save, migrations, and the normalisation
 * every patch has to pass through. Fresh-install defaults live in
 * `lib/contracts.js` so the browser bundle can share them.
 *
 * The file carries its own format version, independent of the plugin release.
 * A new version migrates older files in order before normalising them; adding a
 * field with a default needs no migration, while renaming, removing or
 * re-meaning a field needs a step in `SETTINGS_MIGRATIONS`. Unknown keys are
 * dropped by the normaliser, so a removed switch cannot linger forever in the
 * file and collide with a later name.
 *
 * Writes go to a temporary file and are renamed into place. Before a migrated
 * or repaired file is replaced, its previous bytes are kept as a backup.
 */
import { closeSync, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, defaultSettingsForPlatform } from '../lib/contracts.js'

export { DEFAULT_SETTINGS }

/**
 * Current format version of settings.json. Version 1 is the unversioned file
 * shipped before settings moved out of the plugin directory.
 */
export const SETTINGS_VERSION = 2

const EFFORTS = ['auto', 'off', 'low', 'high', 'max']
/** The capture modes the page understands; anything else falls back to `clean`. */
export const MIC_PROCESSING = ['clean', 'raw', 'call']
const LANGUAGES = ['zh', 'ja', 'en']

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
 * The live pass and the re-cut both call this so a locked meeting keeps the same
 * recognition language in either version.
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
 * Load and PATCH both call this, so the value returned by `/settings` is already
 * the effective value the next load will see.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeExpectedSpeakers(value) {
  return Math.max(0, Math.min(20, Math.trunc(Number(value) || 0)))
}

/**
 * The capture mode: `clean` keeps echo cancellation and automatic gain, `raw`
 * disables browser processing, and `call` enables every browser DSP stage.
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

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** A real boolean, else the fallback; strings such as "false" must not flip a switch. */
const normalizeBoolean = (value, fallback) => (typeof value === 'boolean' ? value : fallback)

/**
 * Parse a numeric setting without letting null, booleans or arrays become 0.
 * Numeric strings are still accepted: settings.json has always been hand-editable.
 */
const finiteNumber = (value, fallback) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

const normalizeInteger = (value, fallback, min, max) =>
  Math.max(min, Math.min(max, Math.trunc(finiteNumber(value, fallback))))

const normalizeDecimal = (value, fallback, min, max) => Math.max(min, Math.min(max, finiteNumber(value, fallback)))

const normalizeLanguage = value => (value === 'auto' || LANGUAGES.includes(value) ? value : 'auto')

const normalizeModel = (value, fallback) => {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed === '' ? fallback : trimmed.slice(0, 256)
}

/** Correction instructions are sent with every caption, so keep them bounded. */
export function normalizeCorrectionPrompt(value, fallback = '') {
  return typeof value === 'string' ? value.slice(0, 8000) : fallback
}

const normalizeOverlayLines = (value, fallback) => normalizeInteger(value, fallback, 2, 5)

/**
 * Validate and normalise every known field from the merged document. Unknown
 * fields are intentionally not copied: a switch removed by this release stops
 * being returned and saved after the next rewrite.
 *
 * @param {Record<string, unknown>} stored
 * @param {NodeJS.Platform} [platform]
 * @returns {Record<string, unknown>} the settings without `settingsVersion`
 */
function normalizeValues(stored, platform = process.platform) {
  const defaults = defaultSettingsForPlatform(platform)
  const merged = { ...defaults, ...(isPlainObject(stored) ? stored : {}) }
  return {
    refine: normalizeBoolean(merged.refine, defaults.refine),
    refineMaxMinutes: normalizeInteger(merged.refineMaxMinutes, defaults.refineMaxMinutes, 5, 240),
    threads: normalizeInteger(merged.threads, defaults.threads, 1, 32),
    translateTo: normalizeTargets(merged.translateTo),
    autoMinutes: normalizeBoolean(merged.autoMinutes, defaults.autoMinutes),
    minRms: normalizeDecimal(merged.minRms, defaults.minRms, 0, 1),
    expectedSpeakers: normalizeExpectedSpeakers(merged.expectedSpeakers),
    micExpectedSpeakers: normalizeExpectedSpeakers(merged.micExpectedSpeakers),
    remoteExpectedSpeakers: normalizeExpectedSpeakers(merged.remoteExpectedSpeakers),
    voiceprintMatching: normalizeBoolean(merged.voiceprintMatching, defaults.voiceprintMatching),
    overlayEnabled: normalizeBoolean(merged.overlayEnabled, defaults.overlayEnabled),
    overlayScale: normalizeDecimal(merged.overlayScale, defaults.overlayScale, 0.6, 1.5),
    overlayDrag: normalizeBoolean(merged.overlayDrag, defaults.overlayDrag),
    overlayLines: normalizeOverlayLines(merged.overlayLines, defaults.overlayLines),
    streamingPreview: normalizeBoolean(merged.streamingPreview, defaults.streamingPreview),
    meetingLanguage: normalizeLanguage(merged.meetingLanguage),
    minutesModel: normalizeModel(merged.minutesModel, defaults.minutesModel),
    minutesLanguage: normalizeLanguage(merged.minutesLanguage),
    minutesEffort: normalizeEffort(merged.minutesEffort, defaults.minutesEffort),
    minutesPrompt: typeof merged.minutesPrompt === 'string' ? merged.minutesPrompt : defaults.minutesPrompt,
    translateModel: normalizeModel(merged.translateModel, defaults.translateModel),
    translateEffort: normalizeEffort(merged.translateEffort, defaults.translateEffort),
    translateContext: normalizeContext(merged.translateContext, defaults.translateContext),
    aiCorrect: normalizeBoolean(merged.aiCorrect, defaults.aiCorrect),
    aiCorrectModel: normalizeModel(merged.aiCorrectModel, defaults.aiCorrectModel),
    aiCorrectEffort: normalizeEffort(merged.aiCorrectEffort, defaults.aiCorrectEffort),
    aiCorrectPrompt: normalizeCorrectionPrompt(merged.aiCorrectPrompt, defaults.aiCorrectPrompt),
    retranslateModel: normalizeModel(merged.retranslateModel, defaults.retranslateModel),
    retranslateEffort: normalizeEffort(merged.retranslateEffort, defaults.retranslateEffort),
    retranslateBudget: normalizeBudget(merged.retranslateBudget, defaults.retranslateBudget),
    remoteMeeting: normalizeBoolean(merged.remoteMeeting, defaults.remoteMeeting),
    micProcessing: normalizeMicProcessing(merged.micProcessing),
    micDeviceId: normalizeMicDeviceId(merged.micDeviceId),
  }
}

/** Append the format stamp in a stable key order, so a saved file reloads unchanged. */
function withVersion(values) {
  return { settingsVersion: SETTINGS_VERSION, ...values }
}

/**
 * Migrations from one format version to the next, keyed by the version being
 * left. Every step receives a copy of the stored object and must return the
 * object at version + 1. The normaliser runs afterwards and drops retired keys.
 *
 * @type {Record<number, (stored: Record<string, unknown>) => Record<string, unknown>>}
 */
const SETTINGS_MIGRATIONS = {
  1(stored) {
    const next = { ...stored }
    // Pre-track settings had one expected count. It migrates once into the
    // visible microphone count; editing that count retires the legacy hint.
    const hasTrackedCounts =
      Object.prototype.hasOwnProperty.call(next, 'micExpectedSpeakers') ||
      Object.prototype.hasOwnProperty.call(next, 'remoteExpectedSpeakers')
    if (!hasTrackedCounts && Object.prototype.hasOwnProperty.call(next, 'expectedSpeakers')) {
      next.micExpectedSpeakers = normalizeExpectedSpeakers(next.expectedSpeakers)
      next.expectedSpeakers = 0
    }
    // `diarize` and `diarizationThreshold` left DEFAULT_SETTINGS before the
    // versioned format existed. Dropping unknown keys in the normaliser removes
    // them, as it will remove any switch a later release retires.
    next.settingsVersion = 2
    return next
  },
}

/**
 * Run the ordered migration chain on a stored document.
 *
 * @param {Record<string, unknown>} stored
 * @param {NodeJS.Platform} [platform]
 * @returns {Record<string, unknown>} migrated and normalised, with settingsVersion
 */
export function migrateSettings(stored, platform = process.platform) {
  if (!isPlainObject(stored)) throw new Error('settings.json must contain a JSON object')
  const rawVersion = stored.settingsVersion
  let version = rawVersion === undefined ? 1 : rawVersion
  // A malformed stamp cannot describe a future format; treat it as the
  // unversioned baseline so the chain can repair the document.
  if (!Number.isInteger(version) || version < 1) version = 1
  if (version > SETTINGS_VERSION) {
    throw new Error(
      `settings.json format version ${version} is newer than this plugin supports (${SETTINGS_VERSION}); refusing to overwrite it`,
    )
  }
  let current = { ...stored }
  while (version < SETTINGS_VERSION) {
    const step = SETTINGS_MIGRATIONS[version]
    if (!step) throw new Error(`no migration from settings.json format version ${version}`)
    current = step(current)
    version += 1
    current.settingsVersion = version
  }
  return withVersion(normalizeValues(current, platform))
}

/**
 * Read and normalise the document, reporting whether the file on disk needs a
 * rewrite. Kept separate from `loadSettingsForRuntime` so pure readers and
 * tests do not write files.
 */
function readSettingsDocument(path, platform = process.platform) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { exists: false, settings: migrateSettings({}, platform), needsRewrite: false }
    }
    console.error('[engine] cannot read settings.json:', error.message)
    return { exists: true, unreadable: error.message, settings: migrateSettings({}, platform), needsRewrite: false }
  }
  let stored
  try {
    stored = JSON.parse(text)
    if (!isPlainObject(stored)) throw new Error('the file is not a JSON object')
  } catch (error) {
    return {
      exists: true,
      corrupt: error.message,
      settings: migrateSettings({}, platform),
      needsRewrite: true,
    }
  }
  let settings
  try {
    settings = migrateSettings(stored, platform)
  } catch (error) {
    if (Number.isInteger(stored.settingsVersion) && stored.settingsVersion > SETTINGS_VERSION) throw error
    // Invalid JSON shape that JSON.parse accepted, or a broken migration: report
    // it and keep the original bytes, like any other corrupt document.
    return { exists: true, corrupt: error.message, settings: migrateSettings({}, platform), needsRewrite: true }
  }
  return {
    exists: true,
    settings,
    needsRewrite: JSON.stringify(settings) !== JSON.stringify(stored),
  }
}

/** `settings.json.bak` before a migration/normalisation, `.corrupt` for unreadable JSON. */
function backupSettingsFile(path, suffix) {
  const target = `${path}.${suffix}`
  try {
    copyFileSync(path, target)
    return target
  } catch (error) {
    console.error(`[engine] cannot back up settings.json to ${target}:`, error.message)
    return ''
  }
}

/**
 * Load settings for the engine, writing a migrated or repaired document back
 * atomically. The old bytes are backed up first. A corrupt file falls back to
 * defaults only after its backup succeeds, so bad JSON is never silently lost.
 */
export function loadSettingsForRuntime(path, platform = process.platform) {
  const document = readSettingsDocument(path, platform)
  if (!document.needsRewrite) return document.settings

  if (document.exists) {
    const backup = backupSettingsFile(path, document.corrupt ? 'corrupt' : 'bak')
    if (!backup) {
      console.error('[engine] settings.json was not rewritten because its backup failed')
      return document.settings
    }
    if (document.corrupt) {
      console.error(`[engine] settings.json was unreadable (${document.corrupt}); kept ${backup} and restored defaults`)
    } else {
      console.log(`[engine] settings.json was updated by the current version; previous copy kept at ${backup}`)
    }
  }
  saveSettings(path, document.settings)
  return document.settings
}

/**
 * Pure load: read, migrate and normalise without touching the file. Runtime
 * callers use `loadSettingsForRuntime`, which also persists the migration.
 *
 * @param {string} path
 * @param {NodeJS.Platform} [platform] the host OS; macOS keeps remote capture opt-in
 * @returns {Record<string, unknown>}
 */
export function loadSettings(path, platform = process.platform) {
  return readSettingsDocument(path, platform).settings
}

/** settings.json lives in the data directory (`--data`), beside nothing in particular. */
export function settingsPath(dataRoot) {
  return join(dataRoot, 'settings.json')
}

/**
 * Apply one PATCH body to the live settings object, in the order the panel expects.
 *
 * Mutates `settings` rather than replacing it: every holder of the object (a
 * running job, a queued broadcast) keeps reading the current values. Unknown
 * fields are ignored, and every field goes through the same normaliser as load.
 *
 * @param {Record<string, unknown>} settings
 * @param {Record<string, unknown>} patch
 */
export function applySettingsPatch(settings, patch) {
  if (!isPlainObject(patch)) return
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in patch) settings[key] = patch[key]
  }
  // Editing the visible microphone count retires a hidden legacy hint. Otherwise
  // setting it back to "auto" would still be overridden by the old single count.
  if ('micExpectedSpeakers' in patch && !('expectedSpeakers' in patch)) settings.expectedSpeakers = 0
  const normalized = normalizeValues(settings, process.platform)
  // Fill only keys the object already had, preserving the old contract for a
  // caller that handed in a partial object; runtime settings always have all keys.
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in settings) settings[key] = normalized[key]
  }
}

/**
 * Publish the whole document without exposing a half-written JSON file.
 * The temporary file lives beside the target so rename() is same-volume.
 */
function writeSettingsAtomic(path, text) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(temporary, 'w')
    writeSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, path)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
    rmSync(temporary, { force: true })
  }
}

/**
 * Write settings.json; a read-only data directory must not stop the engine.
 *
 * @param {string} path
 * @param {Record<string, unknown>} settings
 */
export function saveSettings(path, settings) {
  try {
    const document = { settingsVersion: SETTINGS_VERSION, ...settings }
    document.settingsVersion = SETTINGS_VERSION
    writeSettingsAtomic(path, JSON.stringify(document, null, 2))
  } catch (error) {
    console.error('[engine] cannot save settings:', error.message)
  }
}

/** The overlay's line count, clamped to what the sidecar can draw. */
export function overlayLineCount(settings) {
  return Math.max(2, Math.min(5, Number(settings.overlayLines ?? 3) || 3))
}
