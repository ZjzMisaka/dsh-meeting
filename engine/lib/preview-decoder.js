/**
 * A dedicated worker for provisional SenseVoice decodes.
 *
 * The engine's main-thread recognizer is reserved for final VAD segments. A
 * separate recognizer in this worker would otherwise duplicate the model; we
 * accept that memory cost so preview decoding never blocks audio ingest,
 * caption emission or HTTP translation-queue responses.
 */
import { Worker } from 'node:worker_threads'
import { hostModulesDir } from './deps.js'

/**
 * @param {{models: string, language?: string, threads?: number}} options
 * @returns {{decode: (samples: Float32Array, language?: string) => Promise<{text: string, lang: string|null}>,
 *            close: () => void}}
 */
export function createPreviewDecoder({ models, language = 'auto', threads = 1 }) {
  if (!models) throw new Error('preview decoder requires models')
  const worker = new Worker(new URL('./preview-worker.js', import.meta.url), {
    workerData: { models, language, threads, hostModules: hostModulesDir() },
  })
  let nextId = 1
  let closed = false
  let failure = null
  const pending = new Map()

  const rejectPending = error => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }

  worker.on('message', message => {
    const request = pending.get(message?.id)
    if (!request) return
    pending.delete(message.id)
    if (message.ok) request.resolve({ text: message.text ?? '', lang: message.lang ?? null })
    else request.reject(new Error(message.message || 'preview decode failed'))
  })
  worker.on('error', error => {
    failure = error
    rejectPending(error)
  })
  worker.on('exit', code => {
    if (closed) return
    const error = failure ?? new Error(`preview worker exited (${code ?? 'unknown'})`)
    failure = error
    rejectPending(error)
  })

  return {
    /**
     * Decode one draft on the worker. The structured clone copies the samples;
     * the main thread's draft buffer stays usable by the VAD segmenter.
     */
    decode(samples, lang = language) {
      if (closed) return Promise.reject(new Error('preview decoder closed'))
      if (failure) return Promise.reject(failure)
      return new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        try {
          worker.postMessage({ id, samples, language: lang })
        } catch (error) {
          pending.delete(id)
          reject(error)
        }
      })
    },

    /** Stop the worker and reject its outstanding request; late results are ignored. */
    close() {
      if (closed) return
      closed = true
      rejectPending(new Error('preview decoder closed'))
      try {
        worker.postMessage({ type: 'close' })
      } catch {}
      try {
        void worker.terminate().catch(() => {})
      } catch {}
    },
  }
}
