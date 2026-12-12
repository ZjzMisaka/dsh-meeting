/** Reject non-speech artefacts that a VAD segment can still produce. */

const SENSE_VOICE_TAG = /<\|[^|>]*\|>/g
const CJK = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/

/**
 * True when the text carries actual words, not punctuation, a lone Latin
 * letter or a SenseVoice event tag such as <|Laughter|>.
 * @param {string} raw
 * @returns {boolean}
 */
export function isMeaningfulText(raw) {
  const text = String(raw ?? '')
    .replace(SENSE_VOICE_TAG, '')
    .trim()
  if (text === '') return false
  const letters = text.replace(/[^\p{L}\p{N}]/gu, '')
  if (letters.length === 0) return false
  // One CJK character is a valid short answer ("好。"); a lone Latin letter is not.
  if (CJK.test(text)) return true
  if (/^[A-Za-z][.。,，]?$/.test(text)) return false
  return letters.length >= 2
}

/**
 * Root-mean-square level of a segment, used to drop near-silent bursts that the
 * VAD mistook for speech.
 * @param {Float32Array} samples
 * @returns {number}
 */
export function segmentRms(samples) {
  if (!samples || samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}
