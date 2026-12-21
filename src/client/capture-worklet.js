/**
 * AudioWorklet processor source for two raw capture channels on one clock.
 * It is shipped as text because AudioWorkletGlobalScope has no module loader.
 */
export const CAPTURE_WORKLET_SOURCE = `
// Two raw source channels on one AudioContext clock. The microphone
// passes through untouched; the remote queue is held briefly and then
// consumed at exactly the microphone's sample rate. No sum or limiter
// happens here: only the compatibility mix is derived in the engine.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.remote = []
    this.remoteOffset = 0
    this.remoteCount = 0
    this.mixing = false
    // The page stamps each microphone attachment with a new epoch. Frames keep
    // flowing while no input is connected so an outage becomes real silence on
    // the shared timeline and the main thread can tell a new source is audible.
    this.epoch = 0
    // Frames here are at the AudioContext rate, not always 16 kHz.
    // Keep the documented one-second cap and ~50 ms prebuffer at
    // whatever rate the graph actually runs at.
    const rate = Number(options && options.processorOptions && options.processorOptions.sampleRate) || 16000
    this.maxRemote = Math.max(1, Math.round(rate))
    this.prebuffer = Math.max(1, Math.round(rate * 0.05))
    this.port.onmessage = event => {
      const incoming = event.data
      if (!incoming) return
      if (incoming.type === 'micEpoch') {
        const epoch = Number(incoming.epoch)
        if (Number.isFinite(epoch)) this.epoch = epoch
        return
      }
      let float
      if (incoming.pcmFloat) {
        float = incoming.pcmFloat instanceof Float32Array
          ? incoming.pcmFloat
          : new Float32Array(incoming.pcmFloat)
      } else if (incoming.pcm) {
        const pcm = new Int16Array(incoming.pcm)
        float = new Float32Array(pcm.length)
        for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
      } else {
        return
      }
      const queued = this.remoteCount - this.remoteOffset
      // Recovery beats keeping a stale backlog. If one slow batch
      // overflows the real-time queue, discard the oldest queued
      // audio down to the prebuffer, then append the new chunk. This
      // keeps accepting live audio; a gap accumulator would instead
      // never catch up with a steady producer. Lost samples are
      // reported, and the remote track may shift by that amount.
      if (queued + float.length > this.maxRemote) {
        // Keep the queue near the prebuffer after adding the new
        // chunk, so an overflow also sheds its accumulated latency.
        const target = Math.max(0, Math.min(this.prebuffer - float.length, this.maxRemote - float.length))
        const dropped = this.dropOldest(queued - target)
        if (dropped > 0) this.port.postMessage({ type: 'dropped', samples: dropped })
      }
      this.remote.push(float)
      this.remoteCount += float.length
    }
  }
  dropOldest(count) {
    let dropped = 0
    while (count > 0 && this.remote.length > 0) {
      const front = this.remote[0]
      const available = front.length - this.remoteOffset
      if (available <= count) {
        this.remote.shift()
        this.remoteOffset = 0
        this.remoteCount -= front.length
        count -= available
        dropped += available
      } else {
        this.remoteOffset += count
        dropped += count
        count = 0
      }
    }
    return dropped
  }
  takeRemote() {
    while (this.remote.length > 0) {
      const chunk = this.remote[0]
      if (this.remoteOffset < chunk.length) return chunk[this.remoteOffset++]
      this.remote.shift()
      this.remoteOffset = 0
      this.remoteCount -= chunk.length
    }
    return 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    const micInput = Boolean(channel && channel.length > 0)
    const frames = micInput ? channel.length : 128
    const mic = new Float32Array(frames)
    if (micInput) mic.set(channel)
    const remote = new Float32Array(frames)
    if (!this.mixing && this.remoteCount - this.remoteOffset >= this.prebuffer) this.mixing = true
    if (this.mixing) {
      for (let i = 0; i < remote.length; i++) remote[i] = this.takeRemote()
    }
    this.port.postMessage({ mic, remote, epoch: this.epoch, micInput }, [mic.buffer, remote.buffer])
    return true
  }
}
registerProcessor('dsh-meeting-capture', CaptureProcessor)
`
