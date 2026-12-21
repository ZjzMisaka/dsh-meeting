/**
 * Browser-free check for the source-track worklet source used by the client.
 *
 * The worklet source is a template string in the client bundle; this script
 * evaluates that exact string with a minimal AudioWorkletProcessor mock. The
 * old mixer combined both sources and limited the sum here; the new contract is
 * two raw channels on one clock, with drop-induced gaps kept as silence.
 *
 *   node tools/test-remote-mixer.mjs
 */
import { CAPTURE_WORKLET_SOURCE } from '../src/client/capture-worklet.js'

let outputs = []
class MockProcessor {
  constructor(options) {
    this.options = options
    this.port = { postMessage: message => outputs.push(message), onmessage: null }
  }
}
global.AudioWorkletProcessor = MockProcessor
let Registered = null
global.registerProcessor = (name, processor) => {
  Registered = processor
}
eval(CAPTURE_WORKLET_SOURCE)
if (!Registered) throw new Error('worklet processor was not registered')

const pcmChunk = (samples, value) => new Int16Array(samples).fill(value).buffer
const micFrame = value => new Float32Array(128).fill(value)
let processor

// 1. Without remote frames the microphone passes through unchanged and the
//    remote channel is silence, not a copy of the microphone.
outputs = []
processor = new Registered()
processor.process([[micFrame(0.5)]])
if (Math.abs(outputs[0].mic[0] - 0.5) > 1e-6) throw new Error('mic mismatch: ' + outputs[0].mic[0])
if (outputs[0].remote.some(value => value !== 0)) throw new Error('mic leaked into the remote channel')
console.log('mic-only raw passthrough ok')

// The real page upsamples the 16 kHz sidecar to the AudioContext rate and posts
// Float32 frames. The worklet must accept that path too, not only raw PCM16.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcmFloat: new Float32Array(800).fill(0.3) } })
processor.process([[micFrame(0.5)]])
if (Math.abs(outputs[0].remote[0] - 0.3) > 1e-6) throw new Error('float remote path mismatch: ' + outputs[0].remote[0])
console.log('Float32 remote path ok')

// The worklet runs at the AudioContext rate. At 48 kHz the same one-second cap
// and 50 ms prebuffer must be 48000/2400 frames, not the 16 kHz constants.
outputs = []
processor = new Registered({ processorOptions: { sampleRate: 48000 } })
if (processor.maxRemote !== 48000 || processor.prebuffer !== 2400)
  throw new Error('48 kHz thresholds not scaled: ' + processor.maxRemote + '/' + processor.prebuffer)
for (let i = 0; i < 150; i++) processor.port.onmessage({ data: { pcm: pcmChunk(320, 16384) } })
if (outputs.some(item => item.type === 'dropped'))
  throw new Error('48 kHz queue must hold a full second before dropping')
processor.port.onmessage({ data: { pcm: pcmChunk(320, 8192) } })
const dropped48 = outputs.filter(item => item.type === 'dropped').reduce((sum, item) => sum + item.samples, 0)
if (dropped48 !== 45920) throw new Error('48 kHz overflow drop mismatch: ' + dropped48)
if (processor.remoteCount - processor.remoteOffset !== 2400)
  throw new Error('48 kHz overflow should resync to its 50 ms prebuffer')
console.log('48 kHz worklet thresholds scale with the graph rate ok')

// 2. A 50 ms prebuffer keeps the remote channel silent, then starts it at the
//    same worklet instant as the microphone. No sum, no limiter: 8192/32768.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: pcmChunk(320, 8192) } })
processor.process([[micFrame(0.5)]])
if (outputs[0].remote.some(value => value !== 0)) throw new Error('prebuffer should still be silent')
processor.port.onmessage({ data: { pcm: pcmChunk(480, 8192) } })
processor.process([[micFrame(0.5)]])
const started = outputs[outputs.length - 1]
if (started.mic[0] !== 0.5) throw new Error('mic was altered: ' + started.mic[0])
if (Math.abs(started.remote[0] - 0.25) > 1e-6) throw new Error('remote did not start: ' + started.remote[0])
console.log('shared-timeline prebuffer and raw remote ok')

// 3. Once the queue drains the microphone still flows and remote is zero.
for (let i = 0; i < 10; i++) processor.process([[micFrame(0.5)]])
const drained = outputs[outputs.length - 1]
if (drained.mic[0] !== 0.5 || drained.remote.some(value => value !== 0)) throw new Error('drain mismatch')
console.log('drain pads remote with silence ok')

// 4. Overflow drops the oldest queued audio down to the prebuffer, then keeps
//    accepting live audio. It must never enter a permanent "gap owed" state.
outputs = []
processor = new Registered()
for (let i = 0; i < 50; i++) processor.port.onmessage({ data: { pcm: pcmChunk(320, 16384) } })
processor.port.onmessage({ data: { pcm: pcmChunk(320, 8192) } })
const dropped = outputs.filter(item => item.type === 'dropped').reduce((sum, item) => sum + item.samples, 0)
if (dropped !== 15520) throw new Error('dropped sample count mismatch: ' + dropped)
const remaining = () => processor.remoteCount - processor.remoteOffset
if (remaining() !== 800) throw new Error('overflow should resync to the prebuffer: ' + remaining())
// After dropping the first 48.5 chunks, output starts in the preserved tail
// (0.5), and the newly accepted value (0.25) arrives after the remaining 480.
processor.process([[micFrame(0)]])
if (outputs[outputs.length - 1].remote[0] !== 0.5) throw new Error('preserved tail mismatch')
let sawNew = false
let accumulated = 128
for (let i = 0; i < 124; i++) {
  processor.process([[micFrame(0)]])
  const frame = outputs[outputs.length - 1]
  if (frame.remote.includes(0.25)) sawNew = true
  accumulated += 128
  if (accumulated >= 320) {
    accumulated -= 320
    processor.port.onmessage({ data: { pcm: pcmChunk(320, 16384) } })
  }
}
const droppedAfter = outputs.filter(item => item.type === 'dropped').reduce((sum, item) => sum + item.samples, 0)
if (droppedAfter !== 15520) throw new Error('steady arrivals after recovery overflowed again: ' + droppedAfter)
if (!sawNew) throw new Error('new audio never came out after overflow')
if (remaining() <= 0 || remaining() > 800) throw new Error('queue did not continue consuming after recovery')
console.log('overflow sheds oldest backlog then keeps accepting live remote audio ok')

// 5. Loud microphone and remote values remain separate full-scale channels; the
//    old soft limiter / 0.7 attenuation lived in the mixer and must not return.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: pcmChunk(800, 32767) } })
processor.process([[micFrame(0.9)]])
const loud = outputs[0]
if (Math.abs(loud.mic[0] - 0.9) > 1e-6) throw new Error('microphone was limited')
if (loud.remote[0] < 0.9998) throw new Error('remote was attenuated or limited: ' + loud.remote[0])
console.log('unmixed, unlimited full-range channels ok')

// 6. A dropped microphone still advances the graph: the worklet emits a full
//    silent render quantum and keeps consuming the remote track on that clock.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcmFloat: new Float32Array(800).fill(0.3) } })
processor.process([[micFrame(0.5)]])
processor.process([])
const absent = outputs.at(-1)
if (absent.mic.length !== 128 || absent.mic.some(value => value !== 0))
  throw new Error('a missing microphone must produce one quantum of silence')
if (absent.micInput !== false) throw new Error('a synthetic frame must not claim to come from a live input')
processor.process([[]])
if (outputs.at(-1).mic.length !== 128 || outputs.at(-1).micInput !== false)
  throw new Error('an empty channel list must still produce silence')
processor.port.onmessage({ data: { pcmFloat: new Float32Array(800).fill(0.3) } })
let remoteWhileAbsent = 0
for (let i = 0; i < 10; i++) {
  processor.process([])
  if (outputs.at(-1).remote.some(value => Math.abs(value - 0.3) < 1e-6)) remoteWhileAbsent++
}
if (remoteWhileAbsent === 0) throw new Error('remote audio stopped while the microphone was absent')
console.log('missing microphone emits silence and keeps the shared remote clock ok')

// 7. The capture page changes epoch atomically with a new source. Audio already
//    posted under the previous epoch stays distinguishable from the new input.
outputs = []
processor = new Registered()
processor.process([[micFrame(0.25)]])
if (outputs.at(-1).epoch !== 0 || outputs.at(-1).micInput !== true)
  throw new Error('the initial input was not tagged with epoch 0')
processor.port.onmessage({ data: { type: 'micEpoch', epoch: 4 } })
processor.process([])
if (outputs.at(-1).epoch !== 4 || outputs.at(-1).micInput !== false)
  throw new Error('silence after switching epochs was tagged incorrectly')
processor.process([[micFrame(0.75)]])
if (outputs.at(-1).epoch !== 4 || outputs.at(-1).micInput !== true || outputs.at(-1).mic[0] !== 0.75)
  throw new Error('the new microphone source was not distinguishable from the outage')
console.log('microphone attachment epochs tag real input frames ok')

console.log('remote tracks: all checks passed')
