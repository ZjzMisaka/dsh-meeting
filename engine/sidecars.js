/**
 * The two sidecar processes: the caption overlay and the remote-meeting system
 * audio bridge.
 *
 * Both are optional binaries; a missing path simply leaves the corresponding
 * handle null, and a stale child's exit must never clear a newer reference.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Where the macOS helper records its pid so the engine can stop it directly. */
const darwinPidFile = port => join(tmpdir(), `dsh-meeting-system-audio-${port}.pid`)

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
      const ours =
        /(?:^|\/)(?:MeetingOverlay|SystemAudio)(?:\.app\/Contents\/MacOS\/(?:MeetingOverlay|SystemAudio))?(?=\s|$)/
      const ownsPort = new RegExp(`--(?:port|engine-port) ${port}(?![0-9])`)
      for (const line of table.stdout.split('\n')) {
        const match = line.trim().match(/^(\d+)\s+(.+)$/)
        if (!match) continue
        const [, pid, command] = match
        if (!ours.test(command) || !ownsPort.test(command)) continue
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
 */
export function createSidecars(runtime) {
  const service = {}

  /**
   * Start or stop the overlay sidecar, which draws the live captions.
   *
   * @param {boolean} running true to run it, false to stop it
   */
  service.ensureOverlay = running => {
    const { settings } = runtime
    if (!runtime.overlayPath || !existsSync(runtime.overlayPath)) return
    if (running && !runtime.overlayProcess) {
      const child = spawn(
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
    } else if (!running && runtime.overlayProcess) {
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
      state.remoteAudioPort = null
      return
    }
    if (running && !runtime.systemAudioProcess) {
      let child
      if (isDarwin) {
        // LaunchServices gives the helper its own responsible-process identity, which
        // the Audio Recording TCC permission requires; a direct child would be
        // attributed to the DSH app and its Info.plist instead.
        try {
          rmSync(pidFile, { force: true })
        } catch {}
        child = spawn(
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
          ],
          { stdio: 'ignore' },
        )
        runtime.systemAudioPidFile = pidFile
      } else {
        child = spawn(
          runtime.systemAudioPath,
          ['--port', String(runtime.port + 1), '--engine-port', String(runtime.port)],
          { stdio: 'ignore', windowsHide: true },
        )
      }
      runtime.systemAudioProcess = child
      state.remoteAudioPort = runtime.port + 1
      // A stale child's exit must not clear a newer sidecar reference.
      child.on('exit', code => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        state.remoteAudioPort = null
        if (isDarwin) {
          runtime.systemAudioPidFile = null
          try {
            rmSync(pidFile, { force: true })
          } catch {}
        }
        if (code !== 0) console.error(`[engine] system audio exited (${code})`)
      })
    } else if (!running) {
      state.remoteAudioPort = null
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
    }
  }

  return service
}
