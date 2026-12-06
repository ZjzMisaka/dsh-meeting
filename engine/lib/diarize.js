/** Offline speaker diarization (pyannote segmentation + 3D-Speaker CAM++ embeddings). */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const sherpa = require('sherpa-onnx-node')

/** @param {string} models */
export function diarizationAvailable(models) {
  return existsSync(join(models, 'diarization', '3dspeaker_campplus.onnx'))
    && existsSync(join(models, 'diarization', 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx'))
}

/**
 * @param {{models: string, threshold?: number}} options
 * @returns {{process: (samples: Float32Array) => {start:number,end:number,speaker:number}[]}}
 */
export function createDiarizer({ models, threshold = 0.5 }) {
  const diarizer = new sherpa.OfflineSpeakerDiarization({
    segmentation: {
      pyannote: { model: join(models, 'diarization', 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx') },
      numThreads: 2,
      debug: 0,
      provider: 'cpu',
    },
    embedding: {
      model: join(models, 'diarization', '3dspeaker_campplus.onnx'),
      numThreads: 2,
      debug: 0,
      provider: 'cpu',
    },
    clustering: { numClusters: -1, threshold },
    minDurationOn: 0.3,
    minDurationOff: 0.5,
  })
  return { process: samples => diarizer.process(samples) }
}

/**
 * Pick the speaker covering most of [t0, t1]; fall back to the nearest turn.
 * @param {{start:number,end:number,speaker:number}[]} turns
 */
export function speakerAt(turns, t0, t1) {
  let best = null
  let bestOverlap = 0
  for (const turn of turns) {
    const overlap = Math.min(t1, turn.end) - Math.max(t0, turn.start)
    if (overlap > bestOverlap) { bestOverlap = overlap; best = turn }
  }
  if (best) return best.speaker
  // Outside every turn: only trust a turn that ends or starts within 2 s.
  let nearest = null
  let distance = Infinity
  for (const turn of turns) {
    const d = Math.min(Math.abs(turn.start - t1), Math.abs(turn.end - t0))
    if (d < distance) { distance = d; nearest = turn }
  }
  return nearest && distance <= 2 ? nearest.speaker : null
}
