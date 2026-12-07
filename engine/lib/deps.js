/** Load runtime packages from the plugin, falling back to the DSH installation.
 *
 * A `link:` install never creates the plugin's own node_modules, but DSH ships
 * `ws` and `sherpa-onnx-node` for its voice-input bundle. The host passes
 * --host-modules so the engine can use those copies instead of failing with
 * ERR_MODULE_NOT_FOUND.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
let hostModules = process.env.DSH_HOST_MODULES || ''

export function setHostModules(dir) {
  if (dir) hostModules = dir
}

export function hostModulesDir() {
  return hostModules
}

export function loadPackage(name) {
  try {
    return require(name)
  } catch (error) {
    if (!hostModules) throw error
    try {
      return require(join(hostModules, name))
    } catch {
      throw error
    }
  }
}
