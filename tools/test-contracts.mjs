/** Shared cross-process constants and defaults have exactly one source of truth. */
import assert from 'node:assert/strict'
import {
  DEFAULT_ENGINE_PORT,
  DEFAULT_SETTINGS,
  ENGINE_HOST,
  MEETING_FILES,
  MINUTES_AUDIT_FILE,
  MINUTES_FILE,
  TRACK_FILES,
  TRACK_IDS,
  TRACKS_FILE,
  defaultSettingsForPlatform,
} from '../lib/contracts.js'
import { MEETING_FILES as ENGINE_FILES } from '../engine/meeting-files.js'
import { DEFAULT_SETTINGS as ENGINE_DEFAULTS } from '../engine/settings-store.js'
import { TRACK_FILES as ENGINE_TRACK_FILES, TRACK_IDS as ENGINE_TRACK_IDS } from '../engine/lib/tracks.js'
import { MINUTES_AUDIT_FILE as VERIFY_AUDIT, MINUTES_FILE as VERIFY_MINUTES } from '../lib/minutes-verify.js'

assert.equal(ENGINE_HOST, '127.0.0.1', 'the engine is loopback-only')
assert.equal(DEFAULT_ENGINE_PORT, 41871, 'the default port is part of the installed-plugin contract')
assert.equal(Object.isFrozen(TRACK_IDS), true)
assert.deepEqual(TRACK_IDS, ['mic', 'remote'], 'capture channel order is on the wire')
assert.deepEqual(TRACK_FILES, { mic: 'mic.wav', remote: 'remote.wav' })
assert.equal(TRACKS_FILE, 'tracks.json')
assert.equal(MINUTES_FILE, 'minutes.md')
assert.equal(MINUTES_AUDIT_FILE, 'minutes.audit.json')

assert.deepEqual(Object.keys(MEETING_FILES), [
  'audio',
  'tracks',
  'transcript',
  'finalTranscript',
  'whisperTranscript',
  'aiCorrections',
  'meta',
  'translations',
  'speakers',
  'speakerNames',
  'minutes',
  'minutesAudit',
])
assert.equal(MEETING_FILES.minutes, MINUTES_FILE)
assert.equal(MEETING_FILES.minutesAudit, MINUTES_AUDIT_FILE)

// Re-exports keep older imports working without allowing their values to drift.
assert.strictEqual(ENGINE_FILES, MEETING_FILES)
assert.strictEqual(ENGINE_TRACK_IDS, TRACK_IDS)
assert.strictEqual(ENGINE_TRACK_FILES, TRACK_FILES)
assert.strictEqual(VERIFY_MINUTES, MINUTES_FILE)
assert.strictEqual(VERIFY_AUDIT, MINUTES_AUDIT_FILE)
assert.strictEqual(ENGINE_DEFAULTS, DEFAULT_SETTINGS)

assert.deepEqual(Object.keys(DEFAULT_SETTINGS), [
  'refine',
  'refineMaxMinutes',
  'threads',
  'translateTo',
  'autoMinutes',
  'minRms',
  'expectedSpeakers',
  'micExpectedSpeakers',
  'remoteExpectedSpeakers',
  'voiceprintMatching',
  'overlayEnabled',
  'overlayScale',
  'overlayDrag',
  'overlayLines',
  'streamingPreview',
  'meetingLanguage',
  'minutesModel',
  'minutesLanguage',
  'minutesEffort',
  'minutesPrompt',
  'translateModel',
  'translateEffort',
  'translateContext',
  'aiCorrect',
  'aiCorrectModel',
  'aiCorrectEffort',
  'aiCorrectPrompt',
  'retranslateModel',
  'retranslateEffort',
  'retranslateBudget',
  'remoteMeeting',
  'micProcessing',
  'micDeviceId',
])
assert.equal(Object.isFrozen(DEFAULT_SETTINGS), true)
assert.equal(DEFAULT_SETTINGS.refine, false, 'automatic refinement is opt-in')
assert.equal(DEFAULT_SETTINGS.aiCorrect, false, 'AI correction is opt-in')
assert.equal(DEFAULT_SETTINGS.streamingPreview, false, 'streaming provisional captions are opt-in')
assert.equal(DEFAULT_SETTINGS.aiCorrectEffort, 'off', 'AI correction defaults to no extra thinking')
assert.equal(DEFAULT_SETTINGS.remoteMeeting, true, 'Windows/Linux fresh installs default remote audio on')
assert.equal(defaultSettingsForPlatform('win32'), DEFAULT_SETTINGS)
assert.equal(defaultSettingsForPlatform('darwin').remoteMeeting, false, 'macOS fresh installs default remote audio off')
assert.equal(defaultSettingsForPlatform('darwin').refine, DEFAULT_SETTINGS.refine)
assert.equal(DEFAULT_SETTINGS.remoteMeeting, true, 'platform defaults must not mutate the shared object')

console.log('contracts: cross-process constants and platform defaults agree')
