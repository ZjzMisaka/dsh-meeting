/** Host AI-correction loop: one combined call, then correction-only without translation targets. */
import assert from 'node:assert/strict'
import { createTranslateLoop } from '../host/translate-loop.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const OriginalWebSocket = globalThis.WebSocket
globalThis.WebSocket = class {
  addEventListener() {}
  close() {}
}
let releaseFirst
const firstGate = new Promise(resolve => {
  releaseFirst = resolve
})

const world = {
  pending: [],
  targets: ['en'],
  maxSeq: 0,
  posts: [],
  prompts: [],
  models: [],
  async fetchQueue() {
    return {
      dir: 'fake-meeting',
      status: 'recording',
      mode: 'live',
      maxSeq: this.maxSeq,
      targets: [...this.targets],
      translateModel: 'translate-model',
      translateEffort: 'off',
      aiCorrect: true,
      aiCorrectModel: 'vendor|correction-model',
      aiCorrectEffort: 'off',
      aiCorrectPrompt: '把“悬界芯片”统一成“玄戒芯片”；把“公投安装”统一成“弓头安装”。',
      aiSignature: 'signature-1',
      overlayLines: 3,
      captions: this.pending.slice(),
    }
  },
  async request(url, options) {
    assert.equal(url, '/ai/corrections')
    const body = options.body
    this.posts.push(body)
    assert.equal(body.dir, 'fake-meeting')
    assert.equal(body.signature, 'signature-1')
    const accepted = body.items[0].id
    this.pending = this.pending.filter(item => item.id !== accepted)
    return {
      ok: true,
      status: 200,
      json: async () => ({ applied: 1, ids: [accepted], translations: Object.keys(body.items[0].translations).length }),
    }
  },
  async api() {},
}

const client = {
  fetchQueue: (...args) => world.fetchQueue(...args),
  request: (...args) => world.request(...args),
  api: (...args) => world.api(...args),
}

const llm = {
  async askJson(prompt, preferred, options) {
    world.prompts.push(prompt)
    world.models.push(preferred)
    assert.equal(preferred, 'vendor|correction-model')
    assert.equal(options.effort, 'off')
    if (prompt.includes('Raw ASR subtitle:\n悬界芯片')) {
      await firstGate
      return { text: '玄戒芯片', translations: { en: 'Xuanjie chip', ja: 'ignored' } }
    }
    if (prompt.includes('Raw ASR subtitle:\n公投安装')) return { text: '弓头安装', translations: {} }
    return null
  },
}

const logs = []
const lifecycle = { disposed: false }
world.pending = [
  {
    id: 's0001',
    seq: 1,
    lang: 'zh',
    text: '悬界芯片',
    rawText: '悬界芯片',
    missing: ['en'],
    correct: true,
    aiRev: 0,
    context: ['上一句：讨论芯片'],
  },
]
world.maxSeq = 1

const loop = createTranslateLoop({
  port: 1,
  client,
  llm,
  lifecycle,
  log: message => logs.push(message),
  logThrottled: message => logs.push(message),
})
loop.start()
try {
  for (let attempt = 0; attempt < 40 && world.prompts.length < 1; attempt++) await sleep(100)
  assert.equal(loop.isCorrecting(), true, 'an in-flight AI revision is visible to the minutes snapshot gate')
  releaseFirst()
  for (let attempt = 0; attempt < 40 && world.posts.length < 1; attempt++) await sleep(100)
  assert.equal(world.posts.length, 1, 'the combined correction+translation result is posted')
  const first = world.posts[0]
  assert.equal(first.model, 'vendor|correction-model')
  assert.equal(first.items[0].id, 's0001')
  assert.equal(first.items[0].baseText, '悬界芯片')
  assert.equal(first.items[0].text, '玄戒芯片')
  assert.deepEqual(first.items[0].translations, { en: 'Xuanjie chip' })
  assert.ok(world.prompts[0].includes('上一句：讨论芯片'))
  assert.ok(world.prompts[0].includes('玄戒芯片'))
  assert.ok(world.prompts[0].includes('en (English)'))
  for (let attempt = 0; attempt < 20 && loop.isCorrecting(); attempt++) await sleep(50)
  assert.equal(loop.isCorrecting(), false)

  // With no translation targets, the same loop still corrects because aiCorrect is on.
  world.targets = []
  world.maxSeq = 2
  world.pending = [
    {
      id: 's0002',
      seq: 2,
      lang: 'zh',
      text: '公投安装',
      rawText: '公投安装',
      missing: [],
      correct: true,
      aiRev: 0,
      context: ['玄戒芯片'],
    },
  ]
  for (let attempt = 0; attempt < 40 && world.posts.length < 2; attempt++) await sleep(100)
  assert.equal(world.posts.length, 2, 'correction-only work still runs without translation targets')
  const second = world.posts[1]
  assert.equal(second.items[0].text, '弓头安装')
  assert.deepEqual(second.items[0].translations, {})
  assert.ok(!world.prompts[1].includes('Translate the FINAL revised subtitle'))
  assert.ok(logs.some(line => line.includes('AI corrected s0001')))
  assert.ok(logs.some(line => line.includes('AI corrected s0002')))
  console.log('AI correction loop: combined and correction-only paths passed')
} finally {
  lifecycle.disposed = true
  loop.stop()
  loop.stopEvents()
  globalThis.WebSocket = OriginalWebSocket
}
