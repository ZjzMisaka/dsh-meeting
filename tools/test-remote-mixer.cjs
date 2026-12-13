/**
 * Browser-free check for the remote-audio mixer inside client.js.
 *
 * The worklet source is a template string in the client bundle; this script
 * evaluates that exact string with a minimal AudioWorkletProcessor mock, so the
 * remote queue, prebuffer, drain, overflow and limiting paths can be tested
 * without DSH.
 *
 *   node tools/test-remote-mixer.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const match = source.match(/const code = `\n([\s\S]*?)`\n/)
if (!match) throw new Error('worklet code not found in client.js')

let outputs = []
class MockProcessor {
  constructor() {
    this.port = { postMessage: message => outputs.push(message), onmessage: null }
  }
}
global.AudioWorkletProcessor = MockProcessor
let Registered = null
global.registerProcessor = (name, processor) => {
  Registered = processor
}
eval(match[1])
if (!Registered) throw new Error('worklet processor was not registered')

const mic = new Float32Array(128).fill(0.5)
/** System audio comes in 3 dB down, so a quarter-scale frame contributes 0.175. */
const REMOTE_GAIN = 0.7

// 1. Without remote frames the microphone passes through unchanged.
outputs = []
let processor = new Registered()
processor.process([[mic]])
if (Math.abs(outputs[0][0] - 0.5) > 1e-6) throw new Error('mic-only mismatch: ' + outputs[0][0])
console.log('mic-only ok')

// 2. A 50 ms prebuffer starts mixing: 0.5 + 0.25 * 0.7 = 0.675.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: new Int16Array(800).fill(8192).buffer } })
processor.process([[mic]])
if (Math.abs(outputs[0][0] - (0.5 + 0.25 * REMOTE_GAIN)) > 1e-3) throw new Error('mix mismatch: ' + outputs[0][0])
console.log('mix ok: ' + outputs[0][0])

// 3. Once the remote queue drains the microphone still flows.
for (let i = 0; i < 10; i++) processor.process([[mic]])
if (Math.abs(outputs[outputs.length - 1][0] - 0.5) > 1e-6) throw new Error('drain mismatch')
console.log('drain ok')

// 4. A backlog longer than the prebuffer bound drops the oldest frames and keeps
//    mixing what is left.
outputs = []
processor = new Registered()
for (let i = 0; i < 60; i++) processor.port.onmessage({ data: { pcm: new Int16Array(320).fill(16384).buffer } })
processor.process([[mic]])
if (Math.abs(outputs[0][0] - (0.5 + 0.5 * REMOTE_GAIN)) > 1e-3)
  throw new Error('overflow changed the mix: ' + outputs[0][0])
if (processor.remoteCount > 16000 + 320) throw new Error('overflow did not bound the queue: ' + processor.remoteCount)
console.log('overflow ok: ' + outputs[0][0])

// 5. A loud sum is bent, not clipped: a hard clamp would add distortion.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: new Int16Array(800).fill(32767).buffer } })
processor.process([[new Float32Array(128).fill(0.9)]])
const limited = outputs[0][0]
if (!(limited < 1 && limited > 0.98)) throw new Error('limiter mismatch: ' + limited)
console.log('limiter ok: ' + limited.toFixed(4))

// 6. The limiter is transparent in the usual range.
outputs = []
processor = new Registered()
processor.process([[new Float32Array(128).fill(0.8)]])
if (Math.abs(outputs[0][0] - 0.8) > 1e-6) throw new Error('limiter is not transparent below 0.9: ' + outputs[0][0])
console.log('limiter transparency ok')

console.log('remote mixer: all checks passed')
