/**
 * The two sidecar processes: the caption overlay and the remote-meeting system
 * audio bridge.
 *
 * Both are optional binaries; a missing path simply leaves the corresponding
 * handle null, and a stale child's exit must never clear a newer reference.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Where the macOS helper records its pid so the engine can stop it directly. */
const darwinPidFile = port => join(tmpdir(), `dsh-meeting-system-audio-${port}.pid`)

/** A helper executable as `ps` prints it: the bundle path or its inner binary. */
const SIDECAR_NAME =
  /(?:^|\/)(?:MeetingOverlay|SystemAudio)(?:\.app\/Contents\/MacOS\/(?:MeetingOverlay|SystemAudio))?(?=\s|$)/
const ownsPortPattern = port => new RegExp(`--(?:port|engine-port) ${port}(?![0-9])`)

/**
 * Whether a `ps` line names a helper left behind for this engine's port.
 *
 * The engine's own command line names both helper paths in its `--overlay` and
 * `--system-audio` arguments together with `--port`, so it matches the two
 * patterns as well. It is excluded by pid, the one thing it cannot fake: until
 * that exclusion, the sweep SIGTERM'd the engine itself on start-up, before it
 * had installed a handler, which is an exit with no code and no output at all.
 *
 * @param {string} command the `ps` command column
 * @param {number} port this engine's port
 * @param {number} [pid] the pid the line describes
 * @param {number} [ownPid] the engine's pid
 * @returns {boolean}
 */
export function isStaleSidecarCommand(command, port, pid = 0, ownPid = 0) {
  if (pid && pid === ownPid) return false
  return SIDECAR_NAME.test(command) && ownsPortPattern(port).test(command)
}

/** Stop the helper launched through LaunchServices. Its watchdog also exits on its own. */
function stopDarwinHelper(pidFile) {
  if (!pidFile) return
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 1) process.kill(pid, 'SIGTERM')
  } catch {
    // Already gone.
  }
  try {
    rmSync(pidFile, { force: true })
  } catch {}
}

/**
 * Kill sidecars left behind by an engine that died without a shutdown: a hard kill
 * skips every exit path, and Windows does not reap a child with its parent.
 *
 * Only processes whose command line names this engine's own port are touched, so
 * a second instance on another port is never affected.
 *
 * @param {number} port the port this engine is about to listen on
 */
export function killStaleSidecars(port) {
  if (process.platform === 'darwin') {
    // macOS does not reap a child when a hard-killed engine dies either. Match the
    // same port-scoped contract as the Windows sweep, without PowerShell/WMI.
    try {
      const table = spawnSync('ps', ['-axo', 'pid=,command='], {
        encoding: 'utf8',
        timeout: 10000,
      })
      if (table.error || !table.stdout) return
      for (const line of table.stdout.split('\n')) {
        const match = line.trim().match(/^(\d+)\s+(.+)$/)
        if (!match) continue
        const [, pid, command] = match
        if (!isStaleSidecarCommand(command, port, Number(pid), process.pid)) continue
        try {
          process.kill(Number(pid), 'SIGTERM')
        } catch {}
      }
    } catch {
      // A restricted ps is not fatal: the helpers also watch /state and leave by themselves.
    }
    return
  }
  if (process.platform !== 'win32') return
  const ownsPort = `$_.CommandLine -match '--(?:port|engine-port) ${port}(?![0-9])'`
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='MeetingOverlay.exe' or Name='SystemAudio.exe'\" | " +
    `Where-Object { ${ownsPort} } | ` +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'
  try {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10000,
    })
  } catch {
    // No PowerShell is a normal Windows-with-restrictions case; a stale overlay is
    // then closed by hand, which is what happened before this sweep existed.
  }
}

/**
 * Build the sidecar service for one runtime.
 *
 * @param {object} runtime
 * @param {{spawnProcess?: typeof spawn}} [deps] injectable for tests
 */
export function createSidecars(runtime, { spawnProcess = spawn } = {}) {
  const service = {}
  let remoteAudioPort = null
  let remoteAudioToken = null
  let remoteAudio = { status: 'off' }

  /** Publish the helper state the page uses to decide whether remote capture is usable. */
  const setRemoteAudio = (status, reason) => {
    remoteAudio = {
      status,
      ...(reason ? { reason: String(reason).slice(0, 300) } : {}),
    }
  }
  /** Remote capture handshake fields projected into `/state`. */
  service.view = () => ({ port: remoteAudioPort, token: remoteAudioToken, audio: remoteAudio })
  service.remoteAudioStatus = () => remoteAudio.status
  /** Only the currently launched helper's random token may report readiness. */
  service.acceptsToken = supplied => {
    if (typeof supplied !== 'string' || typeof remoteAudioToken !== 'string' || !remoteAudioToken) return false
    const a = Buffer.from(supplied, 'utf8')
    const b = Buffer.from(remoteAudioToken, 'utf8')
    return a.length === b.length && timingSafeEqual(a, b)
  }
  /** Record a status report from the authenticated helper. */
  service.updateRemoteAudio = (status, reason) => setRemoteAudio(status, reason)

  /**
   * Start or stop the overlay sidecar, which draws the live captions.
   *
   * `overlayEnabled` only vetoes starting the window: it is a display setting and
   * never affects the recording pipeline. Passing false always stops a running
   * overlay, so a switch turned off mid-meeting closes the window immediately.
   *
   * @param {boolean} running true to run it, false to stop it
   */
  service.ensureOverlay = running => {
    const { settings } = runtime
    if (!runtime.overlayPath || !existsSync(runtime.overlayPath)) return
    const visible = running === true && settings.overlayEnabled !== false
    if (visible && !runtime.overlayProcess) {
      const child = spawnProcess(
        runtime.overlayPath,
        [
          '--port',
          String(runtime.port),
          '--token',
          runtime.token,
          '--scale',
          String(Number(settings.overlayScale ?? 1) || 1),
          '--drag',
          settings.overlayDrag === true ? '1' : '0',
          '--lines',
          String(runtime.overlayLineCount()),
        ],
        { stdio: 'ignore', detached: false },
      )
      runtime.overlayProcess = child
      // A stale child's exit must not clear a newer overlay reference.
      child.on('exit', () => {
        if (runtime.overlayProcess === child) runtime.overlayProcess = null
      })
    } else if (!visible && runtime.overlayProcess) {
      const child = runtime.overlayProcess
      runtime.overlayProcess = null
      child.kill()
    }
  }

  /**
   * Start or stop the system-audio sidecar.
   *
   * It is spawned only when the setting is on and the binary shipped; a missing
   * binary simply leaves remoteAudioPort null.
   *
   * @param {boolean} running true to run it, false to stop it
   */
  service.ensureSystemAudio = running => {
    const { state } = runtime
    const isDarwin = process.platform === 'darwin'
    const pidFile = isDarwin ? darwinPidFile(runtime.port) : ''
    if (!runtime.systemAudioPath || !existsSync(runtime.systemAudioPath)) {
      remoteAudioPort = null
      remoteAudioToken = null
      setRemoteAudio('unavailable', 'helper-missing')
      return
    }
    if (running && !runtime.systemAudioProcess) {
      // Shared only between this engine and the helper it just launched. It is
      // exposed through /state, which the loopback-only engine already trusts.
      const token = randomBytes(24).toString('base64url')
      let child
      if (isDarwin) {
        // LaunchServices gives the helper its own responsible-process identity, which
        // the Audio Recording TCC permission requires; a direct child would be
        // attributed to the DSH app and its Info.plist instead.
        try {
          rmSync(pidFile, { force: true })
        } catch {}
        child = spawnProcess(
          '/usr/bin/open',
          [
            '-n',
            '-W',
            '-a',
            runtime.systemAudioPath,
            '--args',
            '--port',
            String(runtime.port + 1),
            '--engine-port',
            String(runtime.port),
            '--pid-file',
            pidFile,
            '--token',
            token,
          ],
          { stdio: 'ignore' },
        )
        runtime.systemAudioPidFile = pidFile
      } else {
        child = spawnProcess(
          runtime.systemAudioPath,
          ['--port', String(runtime.port + 1), '--engine-port', String(runtime.port), '--token', token],
          { stdio: 'ignore', windowsHide: true },
        )
      }
      runtime.systemAudioProcess = child
      remoteAudioPort = runtime.port + 1
      remoteAudioToken = token
      // macOS reports starting -> ready/failed from the helper itself. The
      // Windows helper's protocol is unchanged, so it is usable as soon as the
      // process exists, exactly as before.
      setRemoteAudio(isDarwin ? 'starting' : 'ready')
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      child.on('error', error => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        remoteAudioPort = null
        remoteAudioToken = null
        if (isDarwin) {
          runtime.systemAudioPidFile = null
          try {
            rmSync(pidFile, { force: true })
          } catch {}
        }
        setRemoteAudio('failed', `spawn-failed: ${error.message}`)
        console.error(`[engine] system audio could not start: ${error.message}`)
        runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      })
      // A stale child's exit must not clear a newer sidecar reference.
      child.on('exit', code => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        remoteAudioPort = null
        remoteAudioToken = null
        if (isDarwin) {
          runtime.systemAudioPidFile = null
          try {
            rmSync(pidFile, { force: true })
          } catch {}
        }
        const reported = remoteAudio
        // Keep a more specific failure the helper already reported (denied
        // permission, missing OS support, a tap error) instead of replacing it
        // with a generic exit code.
        if (reported?.status !== 'failed') {
          // On macOS this handler only runs for an unexpected exit: an explicit
          // stop clears the process first, so even exit code 0 is a failure.
          const clean = !isDarwin && code === 0
          setRemoteAudio(
            clean ? 'off' : 'failed',
            clean ? undefined : `${isDarwin ? 'helper' : 'process'}-exited-${code ?? 'unknown'}`,
          )
        }
        if (code !== 0) console.error(`[engine] system audio exited (${code})`)
        runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      })
    } else if (!running) {
      remoteAudioPort = null
      remoteAudioToken = null
      if (runtime.systemAudioProcess) {
        const child = runtime.systemAudioProcess
        runtime.systemAudioProcess = null
        try {
          child.kill()
        } catch {}
      }
      if (isDarwin) {
        stopDarwinHelper(runtime.systemAudioPidFile ?? pidFile)
        runtime.systemAudioPidFile = null
      }
      setRemoteAudio('off')
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
    }
  }

  return service
}
