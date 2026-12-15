/**
 * Persistent locations and the one-time copy out of the plugin directory.
 *
 * The plugin directory is replaced by an upgrade; data must resolve to the DSH
 * home categories (or the explicit environment overrides) and the legacy copy
 * must never overwrite anything the new layout already owns.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveMeetingPaths } from '../lib/paths.js'
import { MIGRATION_MARKER, migrateLegacyData, readMigrationMarker } from '../host/data-migration.js'

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-paths-'))
try {
  const home = join(sandbox, 'home')
  const defaults = resolveMeetingPaths({ env: {}, home })
  assert.equal(defaults.dshHome, join(home, '.dsh'))
  assert.equal(defaults.dataRoot, join(home, '.dsh', 'data', 'dsh-meeting-plugin'))
  assert.equal(defaults.cacheRoot, join(home, '.dsh', 'cache', 'dsh-meeting-plugin'))
  assert.equal(defaults.stateRoot, join(home, '.dsh', 'state', 'dsh-meeting-plugin'))
  assert.equal(defaults.meetings, join(defaults.dataRoot, 'meetings'))
  assert.equal(defaults.models, join(defaults.cacheRoot, 'models'))
  assert.equal(defaults.ort, join(defaults.cacheRoot, 'ort'))
  assert.equal(defaults.logs, join(defaults.stateRoot, 'logs'))

  const customHome = join(sandbox, 'elsewhere', 'dsh-home')
  const fromHome = resolveMeetingPaths({ env: { DSH_HOME: customHome }, home })
  assert.equal(fromHome.dataRoot, join(customHome, 'data', 'dsh-meeting-plugin'))
  assert.equal(
    resolveMeetingPaths({ env: { DSH_HOME: '   ' }, home }).dshHome,
    join(home, '.dsh'),
    'a blank DSH_HOME is ignored',
  )

  const data = join(sandbox, 'override-data')
  const cache = join(sandbox, 'override-cache')
  const state = join(sandbox, 'override-state')
  const overridden = resolveMeetingPaths({
    env: { DSH_HOME: customHome, DSH_MEETING_DATA: data, DSH_MEETING_CACHE: cache, DSH_MEETING_STATE: state },
    home,
  })
  assert.equal(overridden.dataRoot, data)
  assert.equal(overridden.meetings, join(data, 'meetings'))
  assert.equal(overridden.models, join(cache, 'models'))
  assert.equal(overridden.logs, join(state, 'logs'))

  // —— Legacy copy: all five runtime items go to their new category ——
  const legacy = join(sandbox, 'plugin')
  const meetingId = '20261215-120000'
  mkdirSync(join(legacy, 'meetings', meetingId), { recursive: true })
  writeFileSync(join(legacy, 'meetings', meetingId, 'meta.json'), '{"ok":true}')
  writeFileSync(join(legacy, 'settings.json'), '{"threads":9}')
  writeFileSync(join(legacy, 'speakers.json'), '["Speaker A"]')
  mkdirSync(join(legacy, 'models', 'sensevoice'), { recursive: true })
  writeFileSync(join(legacy, 'models', 'sensevoice', 'tokens.txt'), 'token')
  mkdirSync(join(legacy, 'ort', '1.0.0'), { recursive: true })
  writeFileSync(join(legacy, 'ort', '1.0.0', 'package.json'), '{}')

  const migratedPaths = resolveMeetingPaths({ env: { DSH_MEETING_DATA: data, DSH_MEETING_CACHE: cache }, home })
  const first = migrateLegacyData({ root: legacy, paths: migratedPaths })
  assert.equal(first.ran, true)
  assert.deepEqual(first.failed, [])
  assert.deepEqual(first.copied.sort(), ['meetings', 'models', 'ort', 'settings.json', 'speakers.json'])
  assert.equal(readFileSync(join(migratedPaths.meetings, meetingId, 'meta.json'), 'utf8'), '{"ok":true}')
  assert.equal(readFileSync(join(migratedPaths.models, 'sensevoice', 'tokens.txt'), 'utf8'), 'token')
  assert.equal(readFileSync(join(cache, 'ort', '1.0.0', 'package.json'), 'utf8'), '{}')
  assert.ok(existsSync(join(legacy, 'meetings', meetingId, 'meta.json')), 'legacy data is left in place')
  assert.ok(existsSync(join(data, MIGRATION_MARKER)))
  assert.equal(readMigrationMarker(data)?.version, 1)

  // The marker makes the pass one-time even if a migrated meeting is later
  // deleted; otherwise the stale legacy copy would silently resurrect it.
  writeFileSync(join(migratedPaths.meetings, meetingId, 'meta.json'), '{"edited":true}')
  rmSync(join(migratedPaths.models), { recursive: true, force: true })
  const second = migrateLegacyData({ root: legacy, paths: migratedPaths })
  assert.equal(second.ran, false)
  assert.equal(second.reason, 'already-migrated')
  assert.equal(readFileSync(join(migratedPaths.meetings, meetingId, 'meta.json'), 'utf8'), '{"edited":true}')
  assert.equal(existsSync(join(migratedPaths.models)), false, 'deleted cache is not re-imported after the marker')

  // A destination that already exists wins; the rest of the legacy items can
  // still migrate. In particular new settings are never overwritten by old.
  const legacy2 = join(sandbox, 'plugin2')
  const data2 = join(sandbox, 'data2')
  const cache2 = join(sandbox, 'cache2')
  mkdirSync(join(legacy2, 'meetings', 'old'), { recursive: true })
  writeFileSync(join(legacy2, 'meetings', 'old', 'meta.json'), 'legacy')
  writeFileSync(join(legacy2, 'settings.json'), '{"threads":9}')
  mkdirSync(data2, { recursive: true })
  writeFileSync(join(data2, 'settings.json'), '{"threads":20}')
  mkdirSync(join(data2, 'meetings'), { recursive: true }) // host may prepare an empty root first
  const paths2 = resolveMeetingPaths({ env: { DSH_MEETING_DATA: data2, DSH_MEETING_CACHE: cache2 }, home })
  const partial = migrateLegacyData({ root: legacy2, paths: paths2 })
  assert.ok(partial.keptExisting.includes('settings.json'))
  assert.equal(readFileSync(join(data2, 'settings.json'), 'utf8'), '{"threads":20}')
  assert.equal(readFileSync(join(paths2.meetings, 'old', 'meta.json'), 'utf8'), 'legacy')
  assert.ok(existsSync(join(data2, MIGRATION_MARKER)))

  // DSH_MEETING_DATA predates the cache split: a user who set it kept settings,
  // names and ORT under that directory even though meetings/models stayed in
  // the plugin. Those older custom-root items must still be found.
  const legacyData = join(sandbox, 'legacy-custom-data')
  mkdirSync(join(legacyData, 'ort', '1.0.0'), { recursive: true })
  writeFileSync(join(legacyData, 'ort', '1.0.0', 'keep.txt'), 'ort')
  writeFileSync(join(legacyData, 'settings.json'), '{"threads":11}')
  const data3 = join(sandbox, 'data3')
  const cache3 = join(sandbox, 'cache3')
  const paths3 = resolveMeetingPaths({ env: { DSH_MEETING_DATA: data3, DSH_MEETING_CACHE: cache3 }, home })
  const custom = migrateLegacyData({
    root: join(sandbox, 'empty-legacy-root'),
    paths: paths3,
    legacyDataRoot: legacyData,
  })
  assert.deepEqual(custom.copied.sort(), ['ort', 'settings.json'])
  assert.equal(readFileSync(join(cache3, 'ort', '1.0.0', 'keep.txt'), 'utf8'), 'ort')
  assert.equal(readFileSync(join(data3, 'settings.json'), 'utf8'), '{"threads":11}')

  const none = migrateLegacyData({ root: join(sandbox, 'empty-plugin'), paths: migratedPaths })
  assert.equal(none.ran, false)
  assert.equal(none.reason, 'already-migrated')

  console.log('data paths and legacy migration: all checks passed')
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}
