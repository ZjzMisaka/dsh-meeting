/** Persistent low-priority worker: extract WeSpeaker voice vectors from clips. */
import { parentPort, workerData } from 'node:worker_threads'
import { EmbeddingModel, pyannoteFbank } from 'diarization-js'
import { PRECISE_DIARIZATION_FILES } from './diarize-model.js'
import { loadOrt } from './ort-runtime.js'
import { readWav } from './wav.js'

let modelPromise = null

function embeddingModel() {
  if (!modelPromise) {
    const ort = loadOrt(workerData.cacheRoot)
    modelPromise = EmbeddingModel.load(
      workerData.embeddingModel ?? `${workerData.models}/${PRECISE_DIARIZATION_FILES.embedding}`,
      ort,
      { graphOptimizationLevel: 'all', intraOpNumThreads: 1, interOpNumThreads: 1 },
    )
  }
  return modelPromise
}

function clipSamples(clip, cache) {
  if (clip.samples instanceof Float32Array) return { samples: clip.samples, sampleRate: 16000 }
  let wav = cache.get(clip.path)
  if (!wav) {
    wav = readWav(clip.path)
    cache.set(clip.path, wav)
  }
  const from = Math.max(0, Math.round((Number(clip.t0) || 0) * wav.sampleRate))
  const to = Math.min(wav.samples.length, Math.round((Number(clip.t1) || 0) * wav.sampleRate))
  return { samples: wav.samples.subarray(from, to), sampleRate: wav.sampleRate }
}

async function embed(clips) {
  const model = await embeddingModel()
  const cache = new Map()
  const requests = []
  for (const [index, clip] of clips.entries()) {
    const { samples, sampleRate } = clipSamples(clip, cache)
    if (sampleRate !== 16000 || samples.length < 8000) continue
    const fbank = pyannoteFbank(samples)
    if (fbank.numFrames < 30) continue
    requests.push({
      id: index,
      fbank: Float32Array.from(fbank.data),
      numFrames: fbank.numFrames,
    })
  }
  const embeddings = await model.embedBatch(requests, { batchSize: 8 })
  return clips.map((_, index) => {
    const vector = embeddings.get(index)
    return vector ? Array.from(vector) : null
  })
}

let chain = Promise.resolve()
parentPort.on('message', message => {
  chain = chain.then(async () => {
    try {
      const result = await embed(message.clips ?? [])
      parentPort.postMessage({ id: message.id, ok: true, result })
    } catch (error) {
      parentPort.postMessage({
        id: message.id,
        ok: false,
        message: String(error && error.message ? error.message : error),
      })
    }
  })
})
