/**
 * Where the plugin keeps its files.
 *
 * The plugin directory is code: an install or upgrade replaces it. User data,
 * re-downloadable caches and disposable logs therefore live under the DSH home,
 * using the same categories and `$DSH_HOME` resolution as DSH itself:
 *
 *   data  — meetings, settings.json, speakers.json
 *   cache — models, the optional ONNX Runtime
 *   state — logs
 *
 * The category helpers are implemented here instead of importing
 * `@deepseek-ai/dsh-home-paths` because the plugin still supports DSH releases
 * that predate that package. The defaults and the environment precedence match
 * its `dshPath()` / `resolveDshHome()` behaviour.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** The plugin's own directory name under each DSH home category. */
export const PLUGIN_DIR_NAME = 'dsh-meeting-plugin'

/** Expand only the `~`, `~/...` and `~\...` forms, as DSH's helper does. */
const expandHomePath = (value, home) => {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

/**
 * Resolve the DSH home the way `@deepseek-ai/dsh-home-paths` does.
 *
 * Precedence: a non-blank `DSH_HOME`, then `~/.dsh`. A blank value is ignored
 * so a stray `DSH_HOME=` cannot resolve the home to the current directory.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [home] the operating-system home, injectable for tests
 * @returns {string} an absolute path
 */
export function resolveDshHome(env = process.env, home = homedir()) {
  const configured = env.DSH_HOME
  const root = typeof configured === 'string' && configured.trim() !== '' ? configured : join(home, '.dsh')
  return resolve(expandHomePath(root, home))
}

/**
 * Resolve one category root, honoring a non-blank environment override.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {string} fallback
 * @param {string} home
 */
const categoryRoot = (env, name, fallback, home) => {
  const configured = env[name]
  const value = typeof configured === 'string' && configured.trim() !== '' ? configured : fallback
  return resolve(expandHomePath(value, home))
}

/**
 * Every location the host and its engine child need, resolved once.
 *
 * `dataRoot` is the engine's `--data` (settings.json, speakers.json);
 * `meetings` is `--root`; `models` is `--models`; the engine's `--cache` is
 * `cacheRoot`, where it keeps the optional ONNX Runtime.
 *
 * @param {{env?: NodeJS.ProcessEnv, home?: string}} [options]
 */
export function resolveMeetingPaths({ env = process.env, home = homedir() } = {}) {
  const dshHome = resolveDshHome(env, home)
  const dataRoot = categoryRoot(env, 'DSH_MEETING_DATA', join(dshHome, 'data', PLUGIN_DIR_NAME), home)
  const cacheRoot = categoryRoot(env, 'DSH_MEETING_CACHE', join(dshHome, 'cache', PLUGIN_DIR_NAME), home)
  const stateRoot = categoryRoot(env, 'DSH_MEETING_STATE', join(dshHome, 'state', PLUGIN_DIR_NAME), home)
  return {
    dshHome,
    dataRoot,
    cacheRoot,
    stateRoot,
    meetings: join(dataRoot, 'meetings'),
    models: join(cacheRoot, 'models'),
    ort: join(cacheRoot, 'ort'),
    logs: join(stateRoot, 'logs'),
    settings: join(dataRoot, 'settings.json'),
    speakers: join(dataRoot, 'speakers.json'),
  }
}
