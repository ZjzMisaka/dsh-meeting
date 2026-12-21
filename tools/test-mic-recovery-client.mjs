/**
 * Browser-free exercise of the capture controller in the built client bundle.
 *
 * Fake Web Audio and media devices keep the exact AudioContext, worklet and
 * upload socket alive across an unplug/replug. The test checks what users rely
 * on: no unrelated microphone is opened, silence keeps reaching the engine, and
 * the original device reattaches only after its own input frames arrive.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// ── a one-component hooks runtime ──
const runtime = { current: null, instance: null }
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState(initial) {
    const instance = runtime.current
    const index = instance.cursor++
    if (!instance.hooks[index]) {
      instance.hooks[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial }
    }
    const hook = instance.hooks[index]
    return [
      hook.value,
      next => {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (!Object.is(value, hook.value)) {
          hook.value = value
          instance.dirty = true
        }
      },
    ]
  },
  useEffect(fn, deps) {
    const instance = runtime.current
    const index = instance.cursor++
    const previous = instance.hooks[index]
    if (!previous) {
      instance.hooks[index] = { kind: 'effect', fn, deps, queued: true, cleanup: undefined }
      return
    }
    if (
      !deps ||
      !previous.deps ||
      deps.length !== previous.deps.length ||
      deps.some((value, i) => !Object.is(value, previous.deps[i]))
    ) {
      previous.fn = fn
      previous.deps = deps
      previous.queued = true
    }
  },
  memo: component => component,
}

const originalFetch = globalThis.fetch
const originalWindow = globalThis.window
const originalNavigator = globalThis.navigator
const originalDocument = globalThis.document
const originalWebSocket = globalThis.WebSocket
const originalAudioContext = globalThis.AudioContext
const originalAudioWorkletNode = globalThis.AudioWorkletNode
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

/** @type {FakeMediaDevices} */
let media
/** @type {FakeAudioWorkletNode[]} */
let workletNodes
/** @type {FakeWebSocket[]} */
let sockets
let tracks

class FakeTrack {
  constructor(stream, device, { followDefault, alias }) {
    this.stream = stream
    this.device = device
    this.kind = 'audio'
    this.id = `track-${tracks.length + 1}`
    this.followDefault = followDefault
    this.settingsDeviceId = followDefault ? alias || 'default' : device.deviceId
    this.groupId = device.groupId
    this.label = followDefault ? `Default - ${device.label}` : device.label
    this.readyState = 'live'
    this.listeners = new Map()
  }
  getSettings() {
    return { deviceId: this.settingsDeviceId, groupId: this.groupId, sampleRate: 16000, channelCount: 1 }
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener)
  }
  emit(type) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, target: this })
  }
  stop() {
    this.readyState = 'ended'
  }
  unplug() {
    if (this.readyState === 'ended') return
    this.readyState = 'ended'
    this.emit('ended')
  }
}

class FakeMediaStream {
  constructor(device, options = {}) {
    this.device = device
    this.id = `stream-${tracks.length + 1}`
    this.track = new FakeTrack(this, device, options)
    tracks.push(this.track)
  }
  getTracks() {
    return [this.track]
  }
  getAudioTracks() {
    return [this.track]
  }
}

class FakeMediaDevices {
  constructor() {
    this.devices = []
    this.listeners = new Set()
    this.calls = []
    this.streams = []
  }
  addEventListener(type, listener) {
    if (type === 'devicechange') this.listeners.add(listener)
  }
  removeEventListener(type, listener) {
    if (type === 'devicechange') this.listeners.delete(listener)
  }
  deviceChange() {
    for (const listener of [...this.listeners]) listener({ type: 'devicechange' })
  }
  async enumerateDevices() {
    const activeDefault = this.devices.find(device => device.deviceId === 'A') || this.devices[0]
    const list = [
      { kind: 'audiooutput', deviceId: 'default', groupId: 'group-speakers', label: 'Default - Speakers' },
      {
        kind: 'audioinput',
        deviceId: 'default',
        groupId: activeDefault?.groupId,
        label: `Default - ${activeDefault?.label || ''}`,
      },
      {
        kind: 'audioinput',
        deviceId: 'communications',
        groupId: activeDefault?.groupId,
        label: `Communications - ${activeDefault?.label || ''}`,
      },
      ...this.devices.map(device => ({
        kind: 'audioinput',
        deviceId: device.deviceId,
        groupId: device.groupId,
        label: device.label,
      })),
    ]
    return list
  }
  async getUserMedia(constraints) {
    this.calls.push(JSON.parse(JSON.stringify(constraints)))
    const exact = constraints && constraints.audio && constraints.audio.deviceId && constraints.audio.deviceId.exact
    const synthetic = exact === 'default' || exact === 'communications'
    const device = exact && !synthetic ? this.devices.find(item => item.deviceId === exact) : this.defaultDevice()
    if (!device) {
      const error = new Error('the requested microphone is unavailable')
      error.name = exact ? 'OverconstrainedError' : 'NotFoundError'
      throw error
    }
    const followDefault = !exact || synthetic
    const stream = new FakeMediaStream(device, { followDefault, alias: synthetic ? exact : undefined })
    this.streams.push(stream)
    return stream
  }
  defaultDevice() {
    return this.devices.find(item => item.deviceId === 'A') || this.devices[0]
  }
}

class FakeSource {
  constructor(stream) {
    this.stream = stream
    this.node = null
  }
  connect(node) {
    this.node = node
    node.inputs.add(this)
  }
  disconnect() {
    if (this.node) this.node.inputs.delete(this)
    this.node = null
  }
}

class FakeAudioContext {
  constructor() {
    this.sampleRate = 16000
    this.state = 'running'
    this.destination = {}
    this.audioWorklet = { addModule: async () => {} }
    this.sources = []
    this.closed = false
  }
  createMediaStreamSource(stream) {
    const source = new FakeSource(stream)
    this.sources.push(source)
    return source
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} }
  }
  createOscillator() {
    return { frequency: { value: 0 }, connect() {}, disconnect() {}, start() {}, stop() {} }
  }
  addEventListener() {}
  removeEventListener() {}
  async close() {
    this.closed = true
  }
}

class FakeAudioWorkletNode {
  constructor(context) {
    this.context = context
    this.inputs = new Set()
    this.epoch = 0
    this.connected = false
    this.ticker = null
    this.port = {
      onmessage: null,
      postMessage: message => {
        if (message && message.type === 'micEpoch') this.epoch = message.epoch
        // Remote PCM is not needed for the microphone-recovery contract.
      },
    }
    workletNodes.push(this)
  }
  connect() {
    this.connected = true
    if (this.ticker) return
    // The real processor runs at 125 Hz even with no input. A faster clock keeps
    // the test short without changing which frames are marked as real input.
    this.ticker = setInterval(() => {
      if (!this.connected || !this.port.onmessage) return
      const live = [...this.inputs].find(source => source.stream.track.readyState === 'live')
      const mic = new Float32Array(128)
      if (live) mic.fill(live.stream.device.value)
      const remote = new Float32Array(128)
      this.port.onmessage({
        data: { mic, remote, epoch: this.epoch, micInput: Boolean(live) },
      })
    }, 4)
  }
  disconnect() {
    this.connected = false
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
  }
}

class FakeWebSocket {
  constructor(url) {
    this.url = String(url)
    this.readyState = 0
    this.sent = []
    this.listeners = new Map()
    sockets.push(this)
    queueMicrotask(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      if (typeof this.onopen === 'function') this.onopen({})
      this.emit('open', {})
    })
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  emit(type, event) {
    if (typeof this[`on${type}`] === 'function') this[`on${type}`](event)
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
  }
  send(data) {
    if (this.readyState !== 1) throw new Error('socket is not open')
    if (this.url.includes('tracks=')) this.sent.push(new Int16Array(data.slice(0)))
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.emit('close', {})
  }
}

const enginePayload = {
  status: 'recording',
  dir: 'C:\\meetings\\synthetic-recovery',
  captions: [],
  count: 0,
  countTotal: 0,
  micProcessing: 'clean',
  micDeviceId: '',
  remoteMeeting: false,
  remoteAudio: null,
  remoteAudioPort: null,
  tracks: [],
}
const fakeFetch = async url => {
  const path = String(url)
  const json = value => ({ ok: true, status: 200, json: async () => value })
  if (path.endsWith('/dsh-meeting/token')) return json({ token: 'recovery-token' })
  if (path.endsWith('/state')) return json({ ...enginePayload })
  return { ok: false, status: 404, json: async () => ({}) }
}

try {
  media = new FakeMediaDevices()
  media.devices = [
    { deviceId: 'A', groupId: 'group-A', label: 'USB headset', value: 0.25 },
    { deviceId: 'B', groupId: 'group-B', label: 'Built-in microphone', value: 0.5 },
  ]
  workletNodes = []
  sockets = []
  tracks = []
  globalThis.fetch = fakeFetch
  globalThis.WebSocket = FakeWebSocket
  globalThis.AudioContext = FakeAudioContext
  globalThis.AudioWorkletNode = FakeAudioWorkletNode
  URL.createObjectURL = () => 'blob:recovery-worklet'
  URL.revokeObjectURL = () => {}
  globalThis.window = {
    __ModuleLoader__: {
      load({ factory }) {
        globalThis.__meetingTestModule = factory(name => (name === 'react' ? React : {}))
      },
    },
    addEventListener() {},
    removeEventListener() {},
  }
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: media }, configurable: true })
  globalThis.document = {
    hidden: false,
    hasFocus: () => true,
    addEventListener() {},
    removeEventListener() {},
  }

  new Function(readFileSync(join(ROOT, 'client.js'), 'utf8'))()
  const loaded = globalThis.__meetingTestModule
  const registrations = []
  loaded.apply({
    effect(fn) {
      fn()
    },
    slots: {
      register(spec, component) {
        registrations.push({ spec, component })
      },
    },
    locale: { register: () => () => {}, bind: () => key => key },
  })
  const keeper = registrations.find(entry => entry.spec.name === 'shell.overlay').component
  runtime.instance = { type: keeper, hooks: [], cursor: 0, dirty: true, mounted: true }

  const render = () => {
    const instance = runtime.instance
    instance.cursor = 0
    runtime.current = instance
    try {
      instance.type({})
    } finally {
      runtime.current = null
    }
  }
  const settle = async ms => {
    const until = Date.now() + ms
    do {
      const instance = runtime.instance
      if (instance.dirty) {
        instance.dirty = false
        render()
      }
      for (const hook of instance.hooks) {
        if (!hook || hook.kind !== 'effect' || !hook.queued) continue
        hook.queued = false
        if (typeof hook.cleanup === 'function') hook.cleanup()
        hook.cleanup = hook.fn()
      }
      await delay(10)
    } while (Date.now() < until)
  }

  // Initial capture: frames from the opened device reach the capture socket.
  await settle(220)
  assert.equal(media.calls.length, 2, 'the default capture is pinned to its physical microphone')
  assert.equal(media.calls[0].audio.deviceId, undefined, 'the first request follows the system default')
  assert.equal(media.calls[1].audio.deviceId.exact, 'A', 'the default-following track is replaced by real hardware')
  assert.equal(media.streams[0].track.readyState, 'ended', 'the following-default track is stopped')
  assert.equal(workletNodes.length, 1, 'the shared AudioWorklet is created once')
  const node = workletNodes[0]
  const capture = sockets.find(socket => socket.url.includes('tracks='))
  assert.ok(capture, 'the capture socket was opened')
  assert.equal(node.inputs.size, 1)
  const firstSource = [...node.inputs][0]
  assert.equal(firstSource.stream.device.deviceId, 'A')
  assert.equal(firstSource.stream.track, media.streams[1].track)
  assert.equal(firstSource.stream.track.getSettings().deviceId, 'A', 'the active track is physically pinned')
  assert.equal(firstSource.stream.track.label, 'USB headset', 'the synthetic Default prefix is gone')
  const originalTrack = firstSource.stream.track
  assert.ok(
    capture.sent.some(chunk => chunk.some(value => value === Math.round(0.25 * 32767))),
    'real microphone samples reached the engine',
  )

  // Unplug A while B stays available. Recovery must not touch B; the existing
  // worklet keeps sending silent frames over the same capture socket.
  media.devices = media.devices.filter(device => device.deviceId !== 'A')
  capture.sent.length = 0
  originalTrack.unplug()
  await settle(260)
  assert.equal(media.calls.length, 2, 'a different available microphone is never opened automatically')
  assert.equal(node.inputs.size, 0, 'the ended source was detached')
  const silent = capture.sent.flatMap(chunk => [...chunk])
  assert.ok(silent.length > 1280, 'the engine keeps receiving frames while the microphone is absent')
  assert.ok(
    silent.slice(640).every(value => value === 0),
    'the outage is written as silence on the same timeline',
  )
  assert.ok(
    !silent.some(value => value === Math.round(0.5 * 32767)),
    'no audio from the unrelated microphone entered the gap',
  )
  assert.equal(sockets.filter(socket => socket.url.includes('tracks=')).length, 1, 'the upload socket was not rebuilt')

  // A returns with the same id. Its arrival triggers exactly one strict attempt
  // after the debounce; a fresh real input frame confirms the attachment.
  media.devices.push({ deviceId: 'A', groupId: 'group-A', label: 'USB headset', value: 0.25 })
  capture.sent.length = 0
  media.deviceChange()
  await settle(500)
  assert.equal(media.calls.length, 3, 'the original device triggers exactly one reconnect attempt')
  assert.equal(media.calls[2].audio.deviceId.exact, 'A', 'recovery opens the exact device that was lost')
  assert.equal(node.inputs.size, 1, 'one microphone source is attached after reconnecting')
  const reconnected = [...node.inputs][0]
  assert.equal(reconnected.stream.device.deviceId, 'A')
  assert.notEqual(reconnected.stream.track, originalTrack, 'a new live track replaces the ended one')
  assert.equal(reconnected.stream.track.readyState, 'live')
  assert.ok(
    capture.sent.some(chunk => chunk.some(value => value === Math.round(0.25 * 32767))),
    'samples from the reconnected microphone reach the same socket',
  )
  assert.equal(
    sockets.filter(socket => socket.url.includes('tracks=')).length,
    1,
    'recovery stays in one meeting stream',
  )

  // A second loss in the same meeting recovers through the replacement track's
  // own ended listener, not just the first capture's listener.
  media.devices.push({ deviceId: 'B', groupId: 'group-B', label: 'Built-in microphone', value: 0.5 })
  media.devices = media.devices.filter(device => device.deviceId !== 'A')
  reconnected.stream.track.unplug()
  await settle(100)
  assert.equal(media.calls.length, 3, 'no attempt occurs while A is absent again')
  media.devices.push({ deviceId: 'A', groupId: 'group-A', label: 'USB headset', value: 0.25 })
  media.deviceChange()
  await settle(500)
  assert.equal(media.calls.length, 4, 'the replacement track is monitored for a later loss')
  assert.equal(media.calls[3].audio.deviceId.exact, 'A')
  assert.equal(node.inputs.size, 1)

  // Unmount stops capture and its listeners; a later devicechange does nothing.
  for (const hook of runtime.instance.hooks) {
    if (hook && hook.kind === 'effect' && typeof hook.cleanup === 'function') hook.cleanup()
  }
  runtime.instance.mounted = false
  await delay(50)
  assert.equal(node.connected, false, 'the audio graph stopped with the recording')
  media.deviceChange()
  await delay(80)
  assert.equal(media.calls.length, 4, 'no recovery work survives the capture effect')

  console.log('mic recovery client: silence gap, strict original-device reconnect and cleanup passed')
} finally {
  globalThis.fetch = originalFetch
  globalThis.window = originalWindow
  Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true })
  globalThis.document = originalDocument
  globalThis.WebSocket = originalWebSocket
  globalThis.AudioContext = originalAudioContext
  globalThis.AudioWorkletNode = originalAudioWorkletNode
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
}
