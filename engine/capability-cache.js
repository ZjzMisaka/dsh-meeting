/**
 * The three capability probes `/state` reports, cached for a couple of seconds.
 *
 * Each probe is a handful of `existsSync` calls over the models directory, and
 * `/state` is polled by the page and by the host, so uncached it was the hottest
 * filesystem path in the engine for data that changes only when a download
 * finishes or a model is deleted. The TTL is short enough that a manual change is
 * noticed within one poll interval, and the download route invalidates explicitly
 * so a finished download is visible immediately.
 */
import { modelStatus } from './lib/models.js'
import { ortInstalled, recutSupported } from './lib/ort-runtime.js'
import { whisperAvailable } from './lib/whisper.js'

/** How long one answer stays good, in ms. */
export const CAPABILITY_TTL_MS = 2000

/**
 * @param {string} models
 * @param {string} cacheRoot where the downloaded ONNX runtime lives
 * @param {number} [ttl]
 * @returns {{read: () => {whisper: boolean, diarization: boolean,
 *           models: {core: boolean, diarization: boolean, whisper: boolean, segmentation: boolean}},
 *           invalidate: () => void}}
 */
export function createCapabilities(models, cacheRoot, ttl = CAPABILITY_TTL_MS) {
  let cached = null

  const read = () => {
    const now = Date.now()
    if (!cached || now - cached.at >= ttl) {
      const status = modelStatus(models)
      // Both the accuracy-first speaker model and the re-cut also need the
      // optional ONNX Runtime. Until all three pieces are present the feature
      // is not installed, so the page keeps offering the download.
      const onnxRuntime = ortInstalled(cacheRoot) && recutSupported()
      const diarization = status.diarization && onnxRuntime
      cached = {
        at: now,
        value: {
          whisper: whisperAvailable(models),
          diarization,
          // The re-cut is only usable once its runtime is here too, so the panel
          // offers the download while either half is missing.
          models: {
            ...status,
            diarization,
            segmentation: status.segmentation && onnxRuntime,
          },
        },
      }
    }
    return cached.value
  }

  /** Drop the answer: call this whenever the models directory may have changed. */
  const invalidate = () => {
    cached = null
  }

  return { read, invalidate }
}
