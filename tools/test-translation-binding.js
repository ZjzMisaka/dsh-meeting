/** A late translation belongs to its meeting, caption version and in-flight ticket. */
import assert from 'node:assert/strict'
import { createTranslateLoop } from '../host/translate-loop.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const OriginalWebSocket = globalThis.WebSocket
globalThis.WebSocket = class {
  addEventListener() {}
  close() {}
}
let releaseA
let releaseB
const gateA = new Promise(resolve => {
  releaseA = resolve
})
const gateB = new Promise(resolve => {
  releaseB = resolve
})

const world = {
  dir: 'meeting-a',
  text: 'alpha',
  calls: [],
  posts: [],
  translated: false,
  async fetchQueue() {
    return {
      dir: this.dir,
      status: 'recording',
      mode: 'live',
      maxSeq: 1,
      targets: ['en'],
      translateModel: 'translate-model',
      translateEffort: 'off',
      aiCorrect: false,
      aiSignature: 'signature',
      overlayLines: 3,
      captions: [
        {
          id: 's0001',
          seq: 1,
          lang: 'zh',
          text: this.text,
          rawText: this.text,
          missing: this.translated ? [] : ['en'],
          refresh: [],
          correct: false,
          aiRev: 0,
          context: [],
        },
      ],
    }
  },
  async request(url, options) {
    if (url !== '/translations') throw new Error(`unexpected request ${url}`)
    this.posts.push(options.body)
    if (options.body.dir !== this.dir) return { ok: true, status: 200, json: async () => ({ applied: 0, stale: true }) }
    this.translated = true
    return { ok: true, status: 200, json: async () => ({ applied: options.body.items.length, stale: false }) }
  },
  async api() {},
}
const client = {
  fetchQueue: (...args) => world.fetchQueue(...args),
  request: (...args) => world.request(...args),
  api: (...args) => world.api(...args),
}
const llm = {
  async askJson(prompt) {
    const text = prompt.includes('alpha') ? 'alpha' : 'beta'
    world.calls.push(text)
    if (text === 'alpha') {
      await gateA
      return { en: 'A translation' }
    }
    await gateB
    return { en: 'B translation' }
  },
}
const lifecycle = { disposed: false }
const loop = createTranslateLoop({
  port: 1,
  token: 'test-token',
  client,
  llm,
  lifecycle,
  log() {},
  logThrottled() {},
})
loop.start()
try {
  for (let i = 0; i < 50 && world.calls.length < 1; i++) await sleep(100)
  assert.deepEqual(world.calls, ['alpha'], 'meeting A translation is in flight')

  world.dir = 'meeting-b'
  world.text = 'beta'
  world.translated = false
  for (let i = 0; i < 50 && world.calls.length < 2; i++) await sleep(100)
  assert.deepEqual(world.calls, ['alpha', 'beta'], 'meeting B gets its own same-id work')

  releaseA()
  await sleep(900)
  assert.equal(world.posts.length, 0, 'the stale A answer is dropped before it can reach the engine')
  assert.equal(world.calls.length, 2, "A's finally must not delete B's in-flight ticket and duplicate it")

  releaseB()
  for (let i = 0; i < 50 && world.posts.length < 1; i++) await sleep(100)
  assert.equal(world.posts.length, 1)
  assert.equal(world.posts[0].dir, 'meeting-b')
  assert.equal(world.posts[0].items[0].baseText, 'beta')
  assert.equal(world.posts[0].items[0].text, 'B translation')
  console.log('translation binding: late responses keep their meeting, text version and ticket')
} finally {
  lifecycle.disposed = true
  loop.stop()
  loop.stopEvents()
  globalThis.WebSocket = OriginalWebSocket
}
