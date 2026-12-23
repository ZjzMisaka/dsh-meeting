/**
 * The capture settings: defaults, patching, normalisation and persistence.
 *
 * `micProcessing` decides what the browser is allowed to do to the microphone, so a
 * malformed patch that silently fell back to `call` would undo the fix without
 * failing anything else.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, applySettingsPatch, loadSettings, normalizeMicDeviceId } from '../engine/settings-store.js'

assert.equal(DEFAULT_SETTINGS.micProcessing, 'clean', 'the default must not enable the noise suppressor')
assert.equal(DEFAULT_SETTINGS.micDeviceId, '', 'the default must follow the system device')
assert.equal(DEFAULT_SETTINGS.remoteMeeting, true, 'a fresh install enables remote meeting by default')
assert.equal(DEFAULT_SETTINGS.overlayEnabled, true, 'a fresh install shows the floating captions by default')
assert.equal(DEFAULT_SETTINGS.streamingPreview, false, 'streaming provisional captions are opt-in')

const settings = { ...DEFAULT_SETTINGS }
applySettingsPatch(settings, { micProcessing: 'raw', micDeviceId: 'device-id' })
assert.equal(settings.micProcessing, 'raw')
assert.equal(settings.micDeviceId, 'device-id')

applySettingsPatch(settings, { micProcessing: 'bogus', micDeviceId: 42 })
assert.equal(settings.micProcessing, 'clean', 'an unknown mode falls back to clean')
assert.equal(settings.micDeviceId, '', 'a non-string device id falls back to the default')

applySettingsPatch(settings, { unrelated: 'x' })
assert.ok(!('unrelated' in settings), 'a key the engine does not own is not stored')

const path = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-settings-')), 'settings.json')
writeFileSync(path, JSON.stringify({ micProcessing: 'call', micDeviceId: 'saved', minRms: 0.01 }))
const loaded = loadSettings(path)
assert.equal(loaded.micProcessing, 'call')
assert.equal(loaded.micDeviceId, 'saved')
assert.equal(loaded.minRms, 0.01, 'other settings still load')

writeFileSync(path, JSON.stringify({ micProcessing: 7, micDeviceId: { nested: true } }))
const junk = loadSettings(path)
assert.equal(junk.micProcessing, 'clean', 'junk in settings.json falls back to clean')
assert.equal(junk.micDeviceId, '', 'junk in settings.json falls back to the default')

const remotePath = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-remote-settings-')), 'settings.json')
assert.equal(
  loadSettings(remotePath, 'win32').remoteMeeting,
  true,
  'a missing settings file keeps the Windows new-install default',
)
assert.equal(
  loadSettings(remotePath, 'darwin').remoteMeeting,
  false,
  'a fresh macOS install keeps the not-yet-hardware-verified remote capture opt-in',
)
writeFileSync(remotePath, JSON.stringify({ remoteMeeting: false }))
assert.equal(loadSettings(remotePath, 'win32').remoteMeeting, false, 'an existing opt-out survives the default change')
writeFileSync(remotePath, JSON.stringify({ remoteMeeting: true }))
assert.equal(loadSettings(remotePath, 'darwin').remoteMeeting, true, 'an explicit macOS opt-in is preserved')
const optedOut = { ...DEFAULT_SETTINGS }
applySettingsPatch(optedOut, { remoteMeeting: false })
assert.equal(optedOut.remoteMeeting, false, 'remote meeting can be turned off')
applySettingsPatch(optedOut, { remoteMeeting: true })
assert.equal(optedOut.remoteMeeting, true, 'remote meeting can be turned back on')

const overlaySettings = { ...DEFAULT_SETTINGS }
applySettingsPatch(overlaySettings, { overlayEnabled: false })
assert.equal(overlaySettings.overlayEnabled, false, 'the floating captions can be switched off')
applySettingsPatch(overlaySettings, { overlayEnabled: true })
assert.equal(overlaySettings.overlayEnabled, true, 'the floating captions can be switched back on')
applySettingsPatch(overlaySettings, { overlayEnabled: 'false' })
assert.equal(overlaySettings.overlayEnabled, true, 'a non-boolean value does not hide the overlay')

const overlayPath = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-overlay-settings-')), 'settings.json')
assert.equal(loadSettings(overlayPath).overlayEnabled, true, 'a missing settings file keeps the overlay on')
writeFileSync(overlayPath, JSON.stringify({ overlayEnabled: false }))
assert.equal(loadSettings(overlayPath).overlayEnabled, false, 'an explicit opt-out survives reload')
writeFileSync(overlayPath, JSON.stringify({ overlayEnabled: 0 }))
assert.equal(loadSettings(overlayPath).overlayEnabled, true, 'a malformed stored value falls back to on')

const previewSettings = { ...DEFAULT_SETTINGS }
applySettingsPatch(previewSettings, { streamingPreview: true })
assert.equal(previewSettings.streamingPreview, true, 'streaming preview can be enabled explicitly')
applySettingsPatch(previewSettings, { streamingPreview: 'true' })
assert.equal(previewSettings.streamingPreview, false, 'a non-boolean value falls back to the off default')

const previewPath = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-streaming-settings-')), 'settings.json')
assert.equal(loadSettings(previewPath).streamingPreview, false, 'an old settings file defaults streaming preview off')
writeFileSync(previewPath, JSON.stringify({ streamingPreview: true }))
assert.equal(loadSettings(previewPath).streamingPreview, true, 'an explicit opt-in survives reload')
writeFileSync(previewPath, JSON.stringify({ streamingPreview: 1 }))
assert.equal(loadSettings(previewPath).streamingPreview, false, 'a malformed stored value stays off')

assert.equal(normalizeMicDeviceId('x'.repeat(300)).length, 256, 'a huge device id is truncated')

// Pre-track settings had one expected count. It migrates once into the visible
// microphone count; editing that count retires the old hidden hint so "auto"
// can really mean zero again.
writeFileSync(path, JSON.stringify({ expectedSpeakers: 3 }))
const migrated = loadSettings(path)
assert.equal(migrated.micExpectedSpeakers, 3, 'old count becomes the microphone count')
assert.equal(migrated.expectedSpeakers, 0, 'the old count does not remain a hidden override')
assert.equal(migrated.remoteExpectedSpeakers, 0)
const scoped = { ...DEFAULT_SETTINGS, expectedSpeakers: 4 }
applySettingsPatch(scoped, { micExpectedSpeakers: 2 })
assert.equal(scoped.micExpectedSpeakers, 2)
assert.equal(scoped.expectedSpeakers, 0, 'editing the microphone count retires the legacy hint')
const existing = loadSettings(path)
assert.equal(existing.micExpectedSpeakers, 3, 'an already migrated file is stable on reload')
applySettingsPatch(scoped, { micExpectedSpeakers: 99, remoteExpectedSpeakers: -3 })
assert.equal(scoped.micExpectedSpeakers, 20, 'each per-source count is clamped to the diarizer limit')
assert.equal(scoped.remoteExpectedSpeakers, 0)

console.log('mic settings: all checks passed')
