/**
 * The two sidecar processes: the caption overlay and the remote-meeting system
 * audio bridge.
 *
 * Both are optional binaries; a missing path simply leaves the corresponding
 * handle null, and a stale child's exit must never clear a newer reference.
 */
import { existsSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'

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
    if (!runtime.systemAudioPath || !existsSync(runtime.systemAudioPath)) {
      state.remoteAudioPort = null
      return
    }
    if (running && !runtime.systemAudioProcess) {
      const child = spawn(
        runtime.systemAudioPath,
        ['--port', String(runtime.port + 1), '--engine-port', String(runtime.port)],
        { stdio: 'ignore', windowsHide: true },
      )
      runtime.systemAudioProcess = child
      state.remoteAudioPort = runtime.port + 1
      // A stale child's exit must not clear a newer sidecar reference.
      child.on('exit', code => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        state.remoteAudioPort = null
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
    }
  }

  return service
}
