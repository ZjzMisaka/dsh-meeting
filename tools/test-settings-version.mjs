/**
 * settings.json is long-lived user data now: adding, removing or changing a
 * setting must survive upgrades through the explicit format version instead of
 * relying on the next plugin install to reset the file.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  applySettingsPatch,
  loadSettings,
  loadSettingsForRuntime,
  migrateSettings,
  saveSettings,
} from '../engine/settings-store.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-settings-version-'))
const file = join(dir, 'settings.json')
try {
  // Missing file: defaults in memory, version stamped, file not eagerly created.
  const fresh = loadSettings(file, 'win32')
  assert.equal(fresh.settingsVersion, SETTINGS_VERSION)
  assert.equal(fresh.threads, DEFAULT_SETTINGS.threads)
  assert.equal(fresh.settingsVersion, 2)
  assert.equal(existsSync(file), false)

  // An unversioned 0.6.x file is format 1. It migrates the old single speaker
  // count, bounds values, repairs choices, and drops retired/unknown keys.
  const legacy = {
    expectedSpeakers: 3,
    threads: 64,
    meetingLanguage: 'fr',
    overlayLines: 99,
    translateTo: ['zh', 'zh', 'de', 'en'],
    diarize: true,
    diarizationThreshold: 0.3,
    junk: 1,
  }
  const legacyText = JSON.stringify(legacy)
  writeFileSync(file, legacyText)
  const pure = loadSettings(file, 'win32')
  assert.equal(pure.settingsVersion, SETTINGS_VERSION)
  assert.equal(pure.micExpectedSpeakers, 3, 'the old count becomes the microphone count')
  assert.equal(pure.expectedSpeakers, 0, 'the legacy hint is retired')
  assert.equal(pure.threads, 32, 'threads are bounded by the supported range')
  assert.equal(pure.meetingLanguage, 'auto', 'an unknown language falls back to auto')
  assert.equal(pure.overlayLines, 5, 'overlay lines are bounded')
  assert.deepEqual(pure.translateTo, ['zh', 'en'], 'targets are filtered and deduplicated')
  assert.ok(!('diarize' in pure) && !('diarizationThreshold' in pure), 'retired switches are dropped')
  assert.ok(!('junk' in pure), 'unknown keys are dropped')
  assert.equal(readFileSync(file, 'utf8'), legacyText, 'the pure loader does not write')

  // The runtime load persists the migration atomically, keeping the old bytes.
  const prepared = loadSettingsForRuntime(file, 'win32')
  assert.deepEqual(prepared, pure)
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), legacyText, 'the old document is backed up first')
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.settingsVersion, SETTINGS_VERSION)
  assert.equal(stored.micExpectedSpeakers, 3)
  assert.equal(stored.expectedSpeakers, 0)
  assert.ok(!('diarize' in stored) && !('junk' in stored))

  // A migrated file reloads unchanged, without rewriting or replacing the backup.
  const settled = readFileSync(file, 'utf8')
  loadSettingsForRuntime(file, 'win32')
  assert.equal(readFileSync(file, 'utf8'), settled)
  assert.equal(readFileSync(`${file}.bak`, 'utf8'), legacyText)

  // A document from a newer release is refused and left alone: an older
  // reader must not silently strip fields it does not understand.
  const newer = JSON.stringify({ settingsVersion: SETTINGS_VERSION + 1, threads: 3 })
  writeFileSync(file, newer)
  assert.throws(() => loadSettingsForRuntime(file, 'win32'), /newer than this plugin supports/)
  assert.equal(readFileSync(file, 'utf8'), newer, 'a newer document is never overwritten')

  // Unknown keys in an already-versioned file are removed on the next rewrite.
  writeFileSync(file, JSON.stringify({ settingsVersion: SETTINGS_VERSION, threads: 7, retired: true }))
  const versioned = loadSettingsForRuntime(file, 'win32')
  assert.equal(versioned.threads, 7)
  assert.ok(!('retired' in versioned))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).retired, undefined)

  // Corrupt JSON is kept as a .corrupt backup; only then are defaults written.
  writeFileSync(file, '{ broken')
  const recovered = loadSettingsForRuntime(file, 'win32')
  assert.equal(recovered.threads, DEFAULT_SETTINGS.threads)
  assert.equal(recovered.settingsVersion, SETTINGS_VERSION)
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), '{ broken')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).settingsVersion, SETTINGS_VERSION)

  // PATCH goes through the same normaliser and cannot change the format stamp.
  const patched = { ...DEFAULT_SETTINGS, settingsVersion: SETTINGS_VERSION }
  applySettingsPatch(patched, {
    threads: 999,
    overlayScale: 9,
    minRms: 'bad',
    minutesLanguage: 'xx',
    minutesModel: '  custom-model  ',
    settingsVersion: 999,
    newThing: 1,
  })
  assert.equal(patched.threads, 32)
  assert.equal(patched.overlayScale, 1.5)
  assert.equal(patched.minRms, DEFAULT_SETTINGS.minRms)
  assert.equal(patched.minutesLanguage, 'auto')
  assert.equal(patched.minutesModel, 'custom-model')
  assert.equal(patched.settingsVersion, SETTINGS_VERSION, 'a PATCH cannot change settingsVersion')
  assert.ok(!('newThing' in patched))

  // Saving stamps the version and leaves no temporary file behind.
  const savedPath = join(dir, 'saved.json')
  saveSettings(savedPath, { ...DEFAULT_SETTINGS, settingsVersion: 1, threads: 5 })
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'))
  assert.equal(saved.settingsVersion, SETTINGS_VERSION)
  assert.equal(saved.threads, 5)
  assert.deepEqual(
    readdirSync(dir).filter(name => name.endsWith('.tmp')),
    [],
  )

  // Direct migration exposes the ordered chain for a future format change.
  const fromOne = migrateSettings({ expectedSpeakers: 2 }, 'linux')
  assert.equal(fromOne.settingsVersion, SETTINGS_VERSION)
  assert.equal(fromOne.micExpectedSpeakers, 2)
  assert.equal(fromOne.remoteExpectedSpeakers, 0)

  console.log('settings versions and recovery: all checks passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
