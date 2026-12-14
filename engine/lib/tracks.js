/**
 * Audio source tracks: the capture -> engine -> meeting contract.
 *
 * A tracked meeting keeps the microphone and the computer output as two
 * independent mono recordings, indexed on one shared capture timeline. The
 * mixed `audio.wav` is still written for older features, but it is never the
 * source of a tracked meeting's speech or speaker labels.
 */

/** The only capture sources, in their on-wire channel order. */
export const TRACK_IDS = ['mic', 'remote']

/** The independent mono recording each source owns. */
export const TRACK_FILES = { mic: 'mic.wav', remote: 'remote.wav' }

/** The manifest that tells a meeting apart from the pre-track format. */
export const TRACKS_FILE = 'tracks.json'

/**
 * Read the optional `tracks` query parameter.
 *
 * No parameter is the legacy one-stream input, not an error. A present but
 * malformed parameter is refused, so a corrupt URL cannot silently turn a
 * two-track recording into a one-track one.
 *
 * @param {string|null|undefined} value
 * @returns {{legacy:boolean, ok:boolean, tracks:string[]}}
 */
export function parseTrackQuery(value) {
  if (value == null) return { legacy: true, ok: true, tracks: [] }
  const parts = String(value)
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
  const unique = [...new Set(parts)]
  if (unique.length === 0 || unique.some(id => !TRACK_IDS.includes(id)) || !unique.includes('mic')) {
    return { legacy: false, ok: false, tracks: [] }
  }
  return { legacy: false, ok: true, tracks: TRACK_IDS.filter(id => unique.includes(id)) }
}

/** A valid source id, or null when a legacy caption has none / a bad input. */
export function normalizeSource(value) {
  return TRACK_IDS.includes(value) ? value : null
}

/**
 * Decode interleaved PCM16LE frames into one Float32Array per channel.
 * Returns null for a ragged frame; callers drop it rather than shift channels.
 *
 * @param {Buffer} buf
 * @param {number} channels
 * @returns {Float32Array[]|null}
 */
export function pcm16Channels(buf, channels) {
  const bytesPerFrame = channels * 2
  if (channels < 1 || buf.byteLength === 0 || buf.byteLength % bytesPerFrame !== 0) return null
  const frames = buf.byteLength / bytesPerFrame
  const out = Array.from({ length: channels }, () => new Float32Array(frames))
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      out[channel][frame] = buf.readInt16LE((frame * channels + channel) * 2) / 32768
    }
  }
  return out
}

/** The canonical key a speaker name / UI control uses; legacy stays `1`. */
export function speakerKey(source, speaker) {
  const id = normalizeSource(source)
  return `${id ? `${id}:` : ''}${speaker}`
}

/** Parse a canonical speaker key back into its source and local number. */
export function parseSpeakerKey(key) {
  const text = String(key ?? '')
  const at = text.indexOf(':')
  if (at < 0) return { source: null, speaker: Number(text) }
  const source = normalizeSource(text.slice(0, at))
  return { source, speaker: Number(text.slice(at + 1)) }
}

/** Whether a parsed speaker key is usable (a positive local speaker number). */
export function validSpeakerKey(key) {
  const { source, speaker } = parseSpeakerKey(key)
  return Number.isInteger(speaker) && speaker > 0 && (String(key).includes(':') ? source != null : true)
}
