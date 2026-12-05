/** Minimal 16 kHz mono PCM16 WAV reader/writer (no dependencies). */
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs'

/** @param {string} path @returns {{samples: Float32Array, sampleRate: number}} */
export function readWav(path) {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file')
  }
  let offset = 12, fmt = null, data = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = buf.subarray(body, body + size)
    }
    offset = body + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('missing fmt or data chunk')
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported wav: format=${fmt.format} bits=${fmt.bits}`)
  const frames = data.length / 2 / fmt.channels
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < fmt.channels; c++) sum += data.readInt16LE((i * fmt.channels + c) * 2)
    samples[i] = sum / fmt.channels / 32768
  }
  return { samples, sampleRate: fmt.sampleRate }
}

/** Streaming 16 kHz mono PCM16 WAV writer that patches its header on close. */
export class WavWriter {
  /** @param {string} path */
  constructor(path) {
    this.path = path
    this.fd = openSync(path, 'w')
    this.bytes = 0
    const header = Buffer.alloc(44)
    header.write('RIFF', 0, 'ascii')
    header.writeUInt32LE(0, 4)
    header.write('WAVE', 8, 'ascii')
    header.write('fmt ', 12, 'ascii')
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(16000, 24)
    header.writeUInt32LE(32000, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36, 'ascii')
    header.writeUInt32LE(0, 40)
    writeSync(this.fd, header)
  }

  /** @param {Float32Array} samples */
  write(samples) {
    const buf = Buffer.allocUnsafe(samples.length * 2)
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]))
      buf.writeInt16LE(Math.round(v * 32767), i * 2)
    }
    writeSync(this.fd, buf)
    this.bytes += buf.length
  }

  close() {
    if (this.fd === null) return
    const header = Buffer.alloc(8)
    header.writeUInt32LE(36 + this.bytes, 0)
    header.writeUInt32LE(this.bytes, 4)
    writeSync(this.fd, header, 0, 4, 4)
    writeSync(this.fd, header, 4, 4, 40)
    closeSync(this.fd)
    this.fd = null
  }
}
