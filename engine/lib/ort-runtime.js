/**
 * The ONNX Runtime the re-cut needs, fetched when the re-cut model is downloaded.
 *
 * `onnxruntime-node` is deliberately not a dependency: its package runs a postinstall
 * script, and pnpm asks the user to approve every such script before a store install
 * can finish. The runtime is unpacked into the cache directory on demand instead, so an
 * install stays free of build scripts and the download rides on the model button that
 * already exists.
 *
 * The npm package carries binaries for every platform and is about 110 MB compressed;
 * only this machine's platform directory is unpacked (about 50 MB), the rest is
 * discarded with the archive.
 */
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { downloadFile, runCommand } from './download.js'
import { loadPackage } from './deps.js'

const require = createRequire(import.meta.url)

// The URLs and the version live next to the model URLs, so the panel, the script
// install and this module cannot drift apart.
const URLS = JSON.parse(readFileSync(new URL('./model-urls.json', import.meta.url), 'utf8'))

/** Pinned to the version the re-cut was tested against. */
export const ORT_VERSION = URLS.onnxRuntime.version

const NODE_PACKAGE = 'onnxruntime-node'
const COMMON_PACKAGE = 'onnxruntime-common'
const ARCHIVES = {
  [NODE_PACKAGE]: URLS.onnxRuntime.node,
  [COMMON_PACKAGE]: URLS.onnxRuntime.common,
}

/**
 * onnxruntime-node 1.31.1 ships napi-v6 binaries for darwin/arm64 but not
 * darwin/x64, so the re-cut (which needs that runtime) is unavailable on Intel
 * Macs. The Windows x64 build, and every other platform this plugin supports,
 * is unchanged.
 *
 * @param {NodeJS.Platform} [platform]
 * @param {string} [arch]
 */
export function recutSupported(platform = process.platform, arch = process.arch) {
  return !(platform === 'darwin' && arch !== 'arm64')
}

/** Where the runtime lives: `<data>/ort/<version>/node_modules/<package>`. */
export function ortRoot(cacheRoot) {
  return join(cacheRoot, 'ort', ORT_VERSION)
}

/** The native binding the loader in `dist` reads; its presence means a usable install. */
function bindingPath(root) {
  return join(
    root,
    'node_modules',
    NODE_PACKAGE,
    'bin',
    'napi-v6',
    process.platform,
    process.arch,
    'onnxruntime_binding.node',
  )
}

/** @param {string} cacheRoot @returns {boolean} */
export function ortInstalled(cacheRoot) {
  const root = ortRoot(cacheRoot)
  return existsSync(join(root, 'node_modules', NODE_PACKAGE, 'package.json')) && existsSync(bindingPath(root))
}

/**
 * Load the runtime: the downloaded copy first, then a package that an older install
 * still has in `node_modules` (a dev checkout, or a profile that approved the script).
 *
 * @param {string} cacheRoot
 */
export function loadOrt(cacheRoot) {
  if (ortInstalled(cacheRoot)) return require(join(ortRoot(cacheRoot), 'node_modules', NODE_PACKAGE))
  return loadPackage(NODE_PACKAGE)
}

/**
 * Download and unpack the runtime, reporting through the same progress channel the
 * model files use.
 *
 * @param {{cacheRoot: string, onProgress?: (progress: {label: string, received: number, total: number}) => void}} options
 * @returns {Promise<string>} the runtime root
 */
export async function installOrt({ cacheRoot, onProgress = () => {} }) {
  if (!recutSupported()) throw new Error('ONNX Runtime is not available for this macOS architecture')
  if (ortInstalled(cacheRoot)) return ortRoot(cacheRoot)
  const root = ortRoot(cacheRoot)
  const modules = join(root, 'node_modules')
  const staging = join(root, 'staging')
  mkdirSync(modules, { recursive: true })
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    for (const name of [NODE_PACKAGE, COMMON_PACKAGE]) {
      const archive = join(root, `${name}.tgz`)
      await downloadFile(ARCHIVES[name], archive, onProgress)
      onProgress({ label: `解压 ${name}`, received: 0, total: 0 })
      const unpacked = join(staging, name)
      mkdirSync(unpacked, { recursive: true })
      // The node package holds six platforms; only this one can ever be loaded here.
      const entries =
        name === NODE_PACKAGE
          ? ['package/package.json', 'package/dist', `package/bin/napi-v6/${process.platform}/${process.arch}`]
          : []
      await runCommand('tar', ['-xzf', archive, '-C', unpacked, ...entries], `解压 ${name}`)
      rmSync(join(modules, name), { recursive: true, force: true })
      renameSync(join(unpacked, 'package'), join(modules, name))
      rmSync(archive, { force: true })
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  if (!ortInstalled(cacheRoot)) throw new Error('ONNX Runtime 解压后不完整')
  return root
}
