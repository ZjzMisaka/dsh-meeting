/**
 * The two sidecar processes: the caption overlay and the remote-meeting system
 * audio bridge.
 *
 * Both are optional binaries; a missing path simply leaves the corresponding
 * handle null, and a stale child's exit must never clear a newer reference.
 */
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'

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
