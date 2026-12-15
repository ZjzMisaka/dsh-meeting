/** Stream a WAV into the engine exactly like a microphone would (for dev/testing). */
import { readWav } from '../engine/lib/wav.js'
import WebSocket from 'ws'

import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../lib/contracts.js'

const [, , wavPath, port = String(DEFAULT_ENGINE_PORT), token = '', speed = '1'] = process.argv
if (!wavPath) {
  console.error('usage: node send-wav.js <wav> [port] [token] [speed]')
  process.exit(2)
}
const { samples, sampleRate } = readWav(wavPath)
if (sampleRate !== 16000) throw new Error(`expected 16 kHz, got ${sampleRate}`)

const url = `ws://${ENGINE_HOST}:${port}/ingest${token ? `?token=${token}` : ''}`
await fetch(`http://${ENGINE_HOST}:${port}/start`, { method: 'POST' }).catch(() => {})
const socket = new WebSocket(url)
socket.on('open', async () => {
  console.log(`connected ${url}, streaming ${(samples.length / 16000).toFixed(1)}s at ${speed}x`)
  const chunk = 1600
  const delay = 100 / Number(speed)
  for (let i = 0; i < samples.length; i += chunk) {
    const slice = samples.subarray(i, i + chunk)
    const buf = Buffer.allocUnsafe(slice.length * 2)
    for (let j = 0; j < slice.length; j++)
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(slice[j] * 32767))), j * 2)
    socket.send(buf, { binary: true })
    await new Promise(r => setTimeout(r, delay))
  }
  await new Promise(r => setTimeout(r, 800))
  socket.send(JSON.stringify({ type: 'stop' }))
  setTimeout(() => process.exit(0), 500)
})
socket.on('error', error => {
  console.error(error.message)
  process.exit(1)
})
