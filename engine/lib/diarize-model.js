/** Installed files and readiness check for the accuracy-first speaker pipeline. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * pyannote ONNX port of speaker-diarization-community-1: segmentation,
 * WeSpeaker ResNet34 embeddings and PLDA/VBx parameters. Keeping all three
 * under one directory means a stray file cannot make a half-installed model
 * look ready.
 */
export const PRECISE_DIARIZATION_FILES = Object.freeze({
  segmentation: 'diarization/community1/segmentation-3.0.onnx',
  embedding: 'diarization/community1/embedding-resnet34.onnx',
  plda: 'diarization/community1/plda-params-vbx.json',
})

/** Whether all model files needed by community-1 diarization are present. */
export function diarizationAvailable(models) {
  return Object.values(PRECISE_DIARIZATION_FILES).every(file => existsSync(join(models, file)))
}
