/** Unit checks for the source-track wire contract and speaker namespaces. */
import assert from 'node:assert/strict'
import { pcm16Channels, parseSpeakerKey, parseTrackQuery, speakerKey } from '../engine/lib/tracks.js'
import { assignRefined } from '../engine/lib/whisper.js'

// The absent parameter is the old mono stream; a present malformed one must be
// refused rather than silently downgraded.
assert.deepEqual(parseTrackQuery(null), { legacy: true, ok: true, tracks: [] })
assert.deepEqual(parseTrackQuery('mic'), { legacy: false, ok: true, tracks: ['mic'] })
assert.deepEqual(parseTrackQuery('remote,mic'), { legacy: false, ok: true, tracks: ['mic', 'remote'] })
assert.equal(parseTrackQuery('mic,mic').tracks.join(','), 'mic')
assert.equal(parseTrackQuery('remote').ok, false)
assert.equal(parseTrackQuery('mic,garbage').ok, false)
assert.equal(parseTrackQuery('').ok, false)

// Interleaved frames decode to the right source at the right frame index.
const frame = Buffer.alloc(8)
frame.writeInt16LE(16384, 0) // frame 0 mic = 0.5
frame.writeInt16LE(-16384, 2) // frame 0 remote = -0.5
frame.writeInt16LE(8192, 4) // frame 1 mic = 0.25
frame.writeInt16LE(32767, 6) // frame 1 remote ~ 1
const [mic, remote] = pcm16Channels(frame, 2)
assert.deepEqual(
  [...mic].map(value => Number(value.toFixed(4))),
  [0.5, 0.25],
)
assert.equal(Number(remote[0].toFixed(4)), -0.5)
assert(remote[1] > 0.999)
assert.equal(pcm16Channels(Buffer.alloc(5), 2), null, 'a ragged interleaved frame is refused')
assert.equal(pcm16Channels(Buffer.alloc(0), 2), null)

// Source-local numbers are never allowed to collide in the names map.
assert.equal(speakerKey('mic', 1), 'mic:1')
assert.equal(speakerKey('remote', 1), 'remote:1')
assert.equal(speakerKey(null, 1), '1')
assert.deepEqual(parseSpeakerKey('remote:3'), { source: 'remote', speaker: 3 })
assert.deepEqual(parseSpeakerKey('2'), { source: null, speaker: 2 })

// Whisper segments may only refine captions from their own source, even when
// the two tracks have exactly overlapping timestamps.
const micCaption = { id: 's0001', source: 'mic', t0: 0, t1: 2, text: 'hello world' }
const remoteCaption = { id: 's0002', source: 'remote', t0: 0, t1: 2, text: 'good morning' }
assignRefined([micCaption, remoteCaption], [{ source: 'mic', t0: 0, t1: 2, text: 'hello there' }])
assert.equal(micCaption.refined, 'hello there')
assert.equal(remoteCaption.refined, undefined)

console.log('tracks contract: all checks passed')
