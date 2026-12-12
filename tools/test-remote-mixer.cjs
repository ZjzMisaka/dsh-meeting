/**
 * Browser-free check for the remote-audio mixer inside client.js.
 *
 * The worklet source is a template string in the client bundle; this script
 * evaluates that exact string with a minimal AudioWorkletProcessor mock, so the
 * remote queue, prebuffer, drain and overflow paths can be tested without DSH.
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

// 1. Without remote frames the microphone passes through unchanged.
outputs = []
let processor = new Registered()
processor.process([[mic]])
if (Math.abs(outputs[0][0] - 0.5) > 1e-6) throw new Error('mic-only mismatch: ' + outputs[0][0])
console.log('mic-only ok')

// 2. A 50 ms prebuffer starts mixing: 0.5 + 0.25 = 0.75.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: new Int16Array(800).fill(8192).buffer } })
processor.process([[mic]])
if (Math.abs(outputs[0][0] - 0.75) > 1e-3) throw new Error('mix mismatch: ' + outputs[0][0])
console.log('mix ok: ' + outputs[0][0])

// 3. Once the remote queue drains the microphone still flows.
for (let i = 0; i < 10; i++) processor.process([[mic]])
if (Math.abs(outputs[outputs.length - 1][0] - 0.5) > 1e-6) throw new Error('drain mismatch')
console.log('drain ok')

// 4. Overflow drops the oldest frames without corrupting the read offset.
outputs = []
processor = new Registered()
processor.port.onmessage({ data: { pcm: new Int16Array(20000).fill(16384).buffer } })
processor.process([[mic]])
if (!Number.isFinite(outputs[0][0])) throw new Error('overflow produced a non-finite sample')
console.log('overflow ok: ' + outputs[0][0])

console.log('remote mixer: all checks passed')
