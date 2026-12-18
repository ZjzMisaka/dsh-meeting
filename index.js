/**
 * Host half of the meeting bundle: resolves the paths, wires the modules under
 * `host/` together and hands them to DSH. There is no business logic here.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_ENGINE_PORT } from './lib/contracts.js'
import { macOSAtLeast, sidecarPaths, systemAudioProtocolSafe } from './lib/platform.js'
import { createEngineClient } from './host/engine-client.js'
import { createEngineProcess } from './host/engine-process.js'
import { createLlm } from './host/llm.js'
import { createLogging } from './host/logger.js'
import { createMinutes } from './host/minutes.js'
import { createRetranslateLoop } from './host/retranslate-loop.js'
import { registerTools } from './host/tools.js'
import { createTranslateLoop } from './host/translate-loop.js'
import { resolveMeetingPaths } from './lib/paths.js'
import { migrateLegacyData } from './host/data-migration.js'

export const name = 'dsh-meeting-plugin'
export const inject = ['tools', 'llm', 'webServer']

const PORT = DEFAULT_ENGINE_PORT
const ROOT = dirname(fileURLToPath(import.meta.url))

/**
 * Wire the meeting bundle into DSH: start and supervise the engine process, run the
 * live-translation, retranslation and minutes loops, and register the
 * `meeting_*` tools.
 *
 * Every timer, socket and child process is owned by a `ctx.effect` disposer, and a
 * disposer also sets `lifecycle.disposed` so no loop can re-arm a timer while the
 * plugin is unloading. The modules share one context object built here; the state
 * they keep is private to each module.
 *
 * @param {*} ctx plugin context; `tools` and `llm` are the capabilities this half needs
 */
export function apply(ctx) {
  const sidecars = sidecarPaths(ROOT)
  // The Core Audio tap the macOS system-audio helper uses exists from 14.2.
  // Below that the optional remote-meeting feature is simply unavailable; the
  // microphone path and the overlay (built for macOS 12) still work.
  let systemAudio = sidecars.systemAudio
  if (process.platform === 'darwin') {
    let version = ''
    try {
      version = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 3000 }).trim()
    } catch {
      /* not a usable macOS toolchain: leave the optional helper off */
    }
    if (!macOSAtLeast(version)) systemAudio = ''
    // A binary built before the loopback/token handshake would still listen on
    // every interface. The manifest written by the macOS workflow marks the
    // safe protocol; keep an older committed app bundle disabled until it is
    // rebuilt rather than launching it with this engine.
    if (systemAudio) {
      try {
        const manifest = JSON.parse(readFileSync(join(ROOT, 'sidecar', 'macos', 'macos-manifest.json'), 'utf8'))
        if (!systemAudioProtocolSafe(manifest)) systemAudio = ''
      } catch {
        systemAudio = ''
      }
    }
  }
  const resolved = resolveMeetingPaths()
  const paths = {
    root: ROOT,
    enginePath: join(ROOT, 'engine', 'server.js'),
    models: resolved.models,
    meetings: resolved.meetings,
    // User data, re-downloadable cache and disposable logs never live inside
    // the plugin directory: the next install replaces that directory.
    dataRoot: resolved.dataRoot,
    cacheRoot: resolved.cacheRoot,
    stateRoot: resolved.stateRoot,
    overlay: sidecars.overlay,
    systemAudio,
  }
  // Build the logger from the state directory once per apply; its directory has
  // to exist before the first line is written.
  const logging = createLogging({ logDir: resolved.logs })
  mkdirSync(paths.dataRoot, { recursive: true })
  mkdirSync(paths.cacheRoot, { recursive: true })
  // Copy before creating the destination directories: a pre-created empty
  // meetings/ directory must not hide the legacy one from the migration.
  migrateLegacyData({ root: ROOT, paths, legacyDataRoot: resolved.dataRoot, log: logging.log })
  mkdirSync(paths.meetings, { recursive: true })

  /** Set by every disposer; read by every loop before it re-arms anything. */
  const lifecycle = { disposed: false }
  const token = randomBytes(32).toString('base64url')
  /**
   * @type {{ctx: *, lifecycle: {disposed: boolean}, port: number, paths: object,
   *         log: (message: string) => void, logThrottled: (key: string, message: string) => void,
   *         client?: *, llm?: *}}
   */
  const context = {
    ctx,
    lifecycle,
    port: PORT,
    token,
    paths,
    log: logging.log,
    logThrottled: logging.logThrottled,
  }

  context.client = createEngineClient({ port: PORT, token, log: logging.log })
  context.llm = createLlm(context)
  const translate = createTranslateLoop(context)
  const retranslate = createRetranslateLoop(context)
  const minutes = createMinutes({ ...context, isCorrecting: () => translate.isCorrecting() })
  const engine = createEngineProcess({
    ...paths,
    port: PORT,
    token,
    writeLog: logging.makeLogger('engine'),
    // A restarted engine has forgotten the catalogue the page's model picker reads,
    // so clear the publish latch and let the 5s catalogue tick send it again.
    onRestart: () => context.llm.resetRoutes(),
  })

  // —— Lifecycle ——
  // Registration order matches the order the loops start in: engine first, then the
  // live stream, the model catalogue, the manual pass and finally minutes.
  engine.start()
  // The page may already be loaded before this plugin activates, so an index
  // transform cannot deliver its capability. Serve it from an authenticated
  // same-origin DSH route instead; the browser fetches it lazily (and refreshes
  // it once on 401), including after a plugin reload rotates the value.
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-meeting/token',
        auth: 'required',
        handler(req, res) {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'application/json; charset=utf-8' })
            return res.end(JSON.stringify({ error: 'method-not-allowed' }))
          }
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          return res.end(JSON.stringify({ token }))
        },
      }),
    'meeting: engine capability',
  )
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      engine.stop()
    },
    'meeting: engine lifecycle',
  )

  translate.start()
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      translate.stopEvents()
    },
    'meeting: caption events',
  )
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      translate.stop()
    },
    'meeting: translation loop',
  )

  context.llm.start()
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      context.llm.stop()
    },
    'meeting: model catalogue',
  )

  retranslate.start()
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      retranslate.stop()
    },
    'meeting: retranslation loop',
  )

  minutes.start()
  ctx.effect(
    () => () => {
      lifecycle.disposed = true
      minutes.stop()
    },
    'meeting: minutes loop',
  )

  registerTools({
    ctx,
    client: context.client,
    meetings: paths.meetings,
    minutes,
    logThrottled: logging.logThrottled,
  })
}
