/**
 * One-time, non-destructive move of data written by older versions into the
 * plugin directory: meetings, the two JSON state files, models and the
 * optional ONNX Runtime.
 *
 * The copy is the fallback. An upgrade that already replaced the plugin
 * directory leaves nothing to copy from, so a pre-upgrade backup still matters;
 * this function rescues installs where the old directory is still present
 * (linked development installs, manual backups extracted beside the plugin).
 *
 * Copies are staged beside the destination and renamed into place, so a crash
 * or a full disk never leaves a partial directory that looks migrated. The
 * legacy files are never removed here; the next plugin install removes the old
 * directory. A marker records that the one-time pass already ran, so deleting
 * a meeting later does not silently import the stale legacy copy again.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

/** Written after the pass finishes; its presence disables any later pass. */
export const MIGRATION_MARKER = '.migrated-from-plugin-dir.json'

/**
 * @param {{root: string, paths: {dataRoot: string, cacheRoot: string, meetings: string, models: string},
 *          legacyDataRoot?: string, log?: (message: string) => void}} options
 *        `legacyDataRoot` is where an older install with DSH_MEETING_DATA kept
 *        settings, names and ORT; it defaults to `root`.
 * @returns {{ran: boolean, reason?: string, copied: string[], keptExisting: string[], failed: {name: string, message: string}[]}}
 */
export function migrateLegacyData({ root, paths, legacyDataRoot = root, log = () => {} }) {
  const marker = join(paths.dataRoot, MIGRATION_MARKER)
  const result = { ran: false, copied: [], keptExisting: [], failed: [] }

  if (existsSync(marker)) return { ...result, reason: 'already-migrated' }

  // settings.json, speakers.json and ort followed --data before it meant the
  // whole data root. A user who had pointed DSH_MEETING_DATA elsewhere kept
  // those under the old custom root while meetings/models stayed in the plugin.
  const legacyState = name => {
    const custom = join(legacyDataRoot, name)
    return existsSync(custom) ? custom : join(root, name)
  }
  const items = [
    { name: 'meetings', from: join(root, 'meetings'), to: paths.meetings },
    { name: 'settings.json', from: legacyState('settings.json'), to: join(paths.dataRoot, 'settings.json') },
    { name: 'speakers.json', from: legacyState('speakers.json'), to: join(paths.dataRoot, 'speakers.json') },
    { name: 'models', from: join(root, 'models'), to: paths.models },
    { name: 'ort', from: legacyState('ort'), to: join(paths.cacheRoot, 'ort') },
  ].filter(item => existsSync(item.from))

  if (items.length === 0) return { ...result, reason: 'no-legacy-data' }
  result.ran = true

  for (const item of items) {
    // Never replace something the new layout already owns. In particular an
    // older settings.json must not overwrite settings the new version saved.
    // An empty directory is the one exception: the host prepares the meeting
    // root before spawning the engine, and that placeholder must not block the
    // legacy copy.
    const destinationExists = existsSync(item.to)
    const emptyDirectory = destinationExists && statSync(item.to).isDirectory() && readdirSync(item.to).length === 0
    if (destinationExists && !emptyDirectory) {
      result.keptExisting.push(item.name)
      continue
    }
    if (emptyDirectory) rmSync(item.to, { recursive: true, force: true })
    const temporary = `${item.to}.migrating-${process.pid}-${randomUUID()}`
    try {
      log(`migrating legacy ${item.name} from the plugin directory`)
      mkdirSync(dirname(item.to), { recursive: true })
      cpSync(item.from, temporary, { recursive: true, force: false, errorOnExist: true })
      renameSync(temporary, item.to)
      result.copied.push(item.name)
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true })
      result.failed.push({ name: item.name, message: error.message })
      log(`legacy ${item.name} could not be migrated: ${error.message}`)
    }
  }

  // Without a complete pass the next start retries the still-missing items.
  // Successful items already exist in the destination and are then kept as-is.
  if (result.failed.length === 0) {
    mkdirSync(paths.dataRoot, { recursive: true })
    writeFileSync(
      marker,
      JSON.stringify(
        {
          version: 1,
          migratedAt: new Date().toISOString(),
          from: root,
          copied: result.copied,
          keptExisting: result.keptExisting,
        },
        null,
        2,
      ),
    )
  }
  return result
}

/** Read the marker for diagnostics/tests; missing or malformed returns null. */
export function readMigrationMarker(dataRoot) {
  try {
    return JSON.parse(readFileSync(join(dataRoot, MIGRATION_MARKER), 'utf8'))
  } catch {
    return null
  }
}
