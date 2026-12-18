/**
 * The engine child process: spawn it with the arguments the engine expects, echo
 * its output into the engine log one line at a time, supervise it, and stop it on
 * unload.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

/** Delay before each consecutive restart attempt; the last value is also the cap. */
const RESTART_DELAYS_MS = [1000, 2000, 5000, 10000, 30000]
/** Consecutive restarts allowed before the supervisor gives up. */
const MAX_RESTART_ATTEMPTS = RESTART_DELAYS_MS.length
/** Uptime that counts as healthy enough to refill the restart budget. */
const RESTART_RESET_MS = 60000

/**
 * Log a child's output one complete line at a time. The decoder keeps a multibyte
 * character that a chunk boundary split, and a half line waits for the rest, so an
 * engine line is one log line instead of one line per pipe chunk.
 */
const pipeLines = (stream, write) => {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  const drain = () => {
    while (pending.includes('\n')) {
      const index = pending.indexOf('\n')
      const line = pending.slice(0, index).trim()
      pending = pending.slice(index + 1)
      if (line) write(line)
    }
  }
  stream.on('data', data => {
    pending += decoder.write(data)
    drain()
  })
  stream.on('end', () => {
    pending += decoder.end()
    drain()
    if (pending.trim()) write(pending.trim())
    pending = ''
  })
}

/**
 * The DSH install ships the packages the engine borrows, because a `link:` install
 * has no node_modules of its own. Only `ws` is probed: every DSH install has it, and
 * sherpa-onnx-node sits beside it in the same directory.
 */
const findHostModules = () => {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) candidates.push(join(process.env.DSH_INSTALL_DIR, 'node_modules'))
  // In a packaged Electron app on macOS the executable is Contents/MacOS/<app>
  // and resources live in Contents/Resources; the Windows/Linux-shaped paths
  // below cannot see the asar there.
  if (process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules'))
    candidates.push(join(process.resourcesPath, 'app', 'dsh', 'node_modules'))
  }
  candidates.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules'))
  candidates.push(join(dirname(process.execPath), 'resources', 'app', 'dsh', 'node_modules'))
  return candidates.find(dir => existsSync(join(dir, 'ws', 'package.json')))
}

/**
 * @param {{root: string, enginePath: string, models: string, meetings: string, overlay: string,
 *          systemAudio: string, port: number, writeLog: (line: string) => void,
 *          dataRoot?: string, cacheRoot?: string,
 *          token?: string,
 *          onSpawn?: (child: import('node:child_process').ChildProcess) => void,
 *          onRestart?: (child: import('node:child_process').ChildProcess) => void}} options
 * @returns {{start: () => void, stop: () => void, token: string}}
 */
export function createEngineProcess({
  root,
  enginePath,
  models,
  meetings,
  dataRoot,
  cacheRoot,
  overlay,
  systemAudio,
  port,
  token = randomBytes(32).toString('base64url'),
  writeLog,
  onSpawn,
  onRestart,
}) {
  let child = null
  let stopping = false
  /** Consecutive restarts since the engine last stayed up; reset by `upTimer`. */
  let restartAttempts = 0
  let restartTimer = null
  let upTimer = null
  const hostModules = findHostModules()
  // The host always passes the resolved roots. The environment fallbacks keep
  // direct callers/tests working; an unset data root still leaves the engine's
  // legacy default ("beside the models") in charge.
  const dataDir = dataRoot || process.env.DSH_MEETING_DATA || ''
  const cacheDir = cacheRoot || process.env.DSH_MEETING_CACHE || ''

  const launch = restarting => {
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (child) return
    if (!existsSync(enginePath)) {
      console.error('[dsh-meeting] engine entry missing:', enginePath)
      return
    }
    mkdirSync(models, { recursive: true })
    // Every spawn starts from "wanted"; only `stop()` flips this back, so a restart
    // armed before an unload cannot resurrect the engine afterwards.
    stopping = false
    const spawned = spawn(
      process.execPath,
      [
        enginePath,
        '--models',
        models,
        '--root',
        meetings,
        '--port',
        String(port),
        '--overlay',
        existsSync(overlay) ? overlay : '',
        '--system-audio',
        existsSync(systemAudio) ? systemAudio : '',
        ...(dataDir ? ['--data', dataDir] : []),
        ...(cacheDir ? ['--cache', cacheDir] : []),
        ...(hostModules ? ['--host-modules', hostModules] : []),
      ],
      {
        cwd: root,
        // The capability travels in the environment, not argv. The DSH page gets
        // the same value through a host-injected script; native sidecars keep
        // receiving it explicitly through their own spawn arguments.
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_MEETING_TOKEN: token },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    child = spawned
    pipeLines(spawned.stdout, writeLog)
    pipeLines(spawned.stderr, writeLog)
    onSpawn?.(spawned)
    // A run that lasts this long is healthy again: refill the budget so yesterday's
    // crash does not count against today's.
    if (upTimer) clearTimeout(upTimer)
    upTimer = setTimeout(() => {
      upTimer = null
      restartAttempts = 0
    }, RESTART_RESET_MS)
    spawned.on('exit', code => {
      // A child that was already replaced, or killed by `stop()`, must not drive the
      // supervisor: match it against the child this factory is currently tracking.
      if (spawned !== child) return
      child = null
      if (upTimer) {
        clearTimeout(upTimer)
        upTimer = null
      }
      if (stopping) return
      console.error(`[dsh-meeting] engine exited (${code}); see engine logs above`)
      restartAttempts += 1
      if (restartAttempts > MAX_RESTART_ATTEMPTS) {
        writeLog(`engine exited (${code}); giving up; restart DSH`)
        return
      }
      const delay = RESTART_DELAYS_MS[restartAttempts - 1]
      writeLog(`engine exited (${code}); restart #${restartAttempts} in ${delay}ms`)
      // The loops need no signal from here. They re-read `/state` (4s) and
      // `/translate/queue` (2s) on their own timers, so they rediscover the new
      // process by themselves; this timer only has to get it running again.
      restartTimer = setTimeout(() => {
        restartTimer = null
        launch(true)
      }, delay)
    })
    // A supervised restart is the one moment the engine has forgotten everything the
    // host published into it (the model catalogue, for one). Report it only once the
    // new process is fully wired, and never for the first spawn or after `stop()`.
    if (restarting) onRestart?.(spawned)
  }

  const start = () => launch(false)

  const stop = () => {
    stopping = true
    // A new episode starts with a full budget; `stop()` is where the previous one
    // ends, not a crash.
    restartAttempts = 0
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (upTimer) {
      clearTimeout(upTimer)
      upTimer = null
    }
    child?.kill()
    child = null
  }

  return { start, stop, token }
}
