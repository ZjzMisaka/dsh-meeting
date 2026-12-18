/**
 * Model downloads: the panel asks for the pieces it is missing, the engine streams
 * them in the background and reports progress through `/state`.
 *
 * A download is a long job with its own busy flag, so a second request while one
 * runs is a 409 rather than a queue.
 */
import { modelStatus, downloadModels } from '../lib/models.js'
import { loadOrt, ortInstalled, recutSupported } from '../lib/ort-runtime.js'
import { whisperSupported } from '../lib/whisper.js'
import { readJsonBody, sendJson } from '../http.js'

export const modelRoutes = [
  {
    method: 'POST',
    pattern: '/models/download',
    handler: (ctx, req, res) => {
      if (ctx.download.isActive()) return sendJson(req, res, 409, { error: 'busy' })
      readJsonBody(req, res, want => {
        const installed = modelStatus(ctx.models)
        const canUseOrt = recutSupported()
        const ortPresent = ortInstalled(ctx.cacheRoot)
        // The re-cut needs the segmentation model and its ONNX runtime; the panel
        // offers the download while either half is missing. Speaker separation
        // now needs the same runtime alongside its three community-1 files.
        const plan = {
          core: want.core === true && !installed.core,
          diarization: want.diarization === true && canUseOrt && (!installed.diarization || !ortPresent),
          whisper: want.whisper === true && whisperSupported() && !installed.whisper,
          segmentation: want.segmentation === true && canUseOrt && (!installed.segmentation || !ortPresent),
        }
        if (!plan.core && !plan.diarization && !plan.whisper && !plan.segmentation) {
          return sendJson(req, res, 400, { error: 'nothing-to-download' })
        }
        ctx.download.begin()
        sendJson(req, res, 202, { started: true })
        downloadModels({
          models: ctx.models,
          cacheRoot: ctx.cacheRoot,
          want: plan,
          onProgress: progress => {
            ctx.download.progress(progress)
          },
        })
          .then(() => {
            ctx.download.complete()
            // The files just appeared; the cached `/state` answer is now wrong.
            ctx.capabilities.invalidate()
            // A runtime that arrived with this download is usable immediately; loading
            // it here also keeps the ORT-before-sherpa order the engine relies on.
            if (plan.segmentation || plan.diarization) activateOrt(ctx)
            console.log('[engine] models downloaded:', JSON.stringify(modelStatus(ctx.models)))
          })
          .catch(error => {
            ctx.download.fail(error.message)
            // A failed download can still have written some files (it unzips and
            // renames as it goes), so the answer is uncertain either way.
            ctx.capabilities.invalidate()
            console.error('[engine] model download failed:', error.message)
          })
      })
    },
  },
]

/**
 * Load the freshly downloaded runtime and lift the re-cut gates.
 *
 * `/recut` refuses while `ortReady` is false, and the engine only sets it at start-up;
 * a download that finishes later has to flip it here or the button stays dead until
 * the next restart.
 *
 * @param {object} ctx
 */
function activateOrt(ctx) {
  ctx.ortWanted = true
  try {
    loadOrt(ctx.cacheRoot)
    ctx.ortReady = true
    console.log('[engine] ONNX Runtime ready for the re-cut')
  } catch (error) {
    console.error('[engine] cannot load the ONNX Runtime:', error.message)
  }
}
