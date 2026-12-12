/**
 * Renders the meeting page once with a minimal React stand-in, so a broken page
 * (a typo in a render path, a hook out of order, a missing element) fails here
 * instead of in the browser.
 *
 *   node tools/test-client-render.js
 *
 * It walks the element tree the page returns and clicks what a user would click:
 * the settings dialog, its translate tab, and the retranslate button. The engine
 * is a fake `/state` payload, so both new paths (a job in progress, and lines
 * that are missing a translation) are exercised.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

// —— A React small enough for one pass over the page ——
const hooks = { cursor: 0, states: [], refs: [], effects: [], ran: new Set(), cleanups: [] }
const React = {
  Fragment: 'Fragment',
  // Function components are rendered inline, so the tree this test walks is the
  // one React would have produced. `React.memo` wrappers ({ $$typeof, type })
  // are unwrapped first. Views hold no hooks, so invoking one leaves the hook
  // cursor alone; a view that called a hook would corrupt the caller's order.
  createElement: (type, props, ...children) => {
    const component = typeof type === 'function' ? type : type && type.$$typeof ? type.type : null
    if (typeof component === 'function') return component({ ...props, children })
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const index = hooks.cursor++
    if (!(index in hooks.states)) hooks.states[index] = typeof initial === 'function' ? initial() : initial
    return [
      hooks.states[index],
      next => {
        hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next
      },
    ]
  },
  useEffect(fn) {
    hooks.effects[hooks.cursor++] = fn
  },
  useCallback: fn => {
    hooks.cursor++
    return fn
  },
  useMemo: fn => {
    hooks.cursor++
    return fn()
  },
  useRef(initial) {
    const index = hooks.cursor++
    if (!(index in hooks.refs)) hooks.refs[index] = { current: initial }
    return hooks.refs[index]
  },
  useLayoutEffect: () => {
    hooks.cursor++
  },
}

const engineState = {
  status: 'idle',
  dir: 'C:\\meetings\\20261210-130000',
  count: 3,
  captions: [
    { id: 's0001', seq: 1, t0: 0, t1: 3, text: 'First line', lang: 'en', translations: { zh: '第一行' } },
    { id: 's0002', seq: 2, t0: 4, t1: 6, text: 'Second line', lang: 'en', translations: {} },
    { id: 's0003', seq: 3, t0: 7, t1: 9, text: 'Third line', lang: 'en', translations: { zh: '第三行' } },
  ],
  translateTo: ['zh'],
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  translation: { targets: ['zh'], mode: 'off', pending: 0, waiting: 0, missing: 1, failed: 0, failedItems: [] },
  retranslate: {
    active: false,
    dir: 'C:\\meetings\\20261210-130000',
    total: 3,
    done: 2,
    failed: 0,
    failedItems: [],
    langs: ['zh'],
    budget: 8000,
    rev: 4,
  },
  llmRoutes: [{ provider: 'fake', model: 'fake-model', name: 'Fake' }],
  diarizationRev: 0,
  transcript: true,
}

const settingsPayload = {
  translateTo: ['zh'],
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  minutesModel: 'auto',
  minutesEffort: 'auto',
  minutesLanguage: 'auto',
  autoMinutes: false,
  refine: false,
  refineMaxMinutes: 30,
  threads: 14,
  meetingLanguage: 'auto',
  overlayScale: 1,
  overlayDrag: false,
  overlayLines: 3,
  expectedSpeakers: 0,
}

const fetchCalls = []
const fakeFetch = async (url, options = {}) => {
  const path = String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, '')
  fetchCalls.push(`${options.method ?? 'GET'} ${path}`)
  const json = value => ({ ok: true, status: 200, json: async () => value })
  if (path.startsWith('/state') || path.startsWith('/captions')) return json(engineState)
  if (path.startsWith('/settings')) return json(settingsPayload)
  if (path.startsWith('/meetings')) return json({ meetings: [] })
  if (path.startsWith('/minutes')) return json({ minutes: '', dir: engineState.dir })
  if (path.startsWith('/speakers/registry')) return json({ names: [] })
  return json({})
}

globalThis.fetch = fakeFetch
globalThis.WebSocket = undefined
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      globalThis.__meetingModule = factory(name => (name === 'react' ? React : {}))
    },
  },
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1400,
  location: { href: 'http://127.0.0.1:9316' },
}
// Node already defines `navigator` (read-only), and it has no clipboard: that is
// only read inside click handlers this test does not exercise.
globalThis.document = { getElementById: () => null, createElement: () => ({}) }

// Load the bundle exactly as the page does.
const source = readFileSync(join(ROOT, 'client.js'), 'utf8')
new Function(source)()
const loaded = globalThis.__meetingModule
assert.ok(loaded, 'the bundle registered itself')

const registrations = []
const disposers = []
const ctx = {
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  slots: {
    register(spec, component) {
      registrations.push({ spec, component })
    },
  },
  locale: {
    register: () => () => {},
    bind: () => (key, params) => {
      const template = String(key)
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
    },
  },
}
loaded.apply(ctx)

const page = registrations.find(entry => entry.spec.name === 'main')
assert.ok(page && typeof page.component === 'function', 'the meeting page is registered')

const t = (key, params) => {
  if (!params) return key
  return String(key).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
}

const render = () => {
  hooks.cursor = 0
  return page.component({ t })
}

const walk = (node, visit) => {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

const textOf = node => {
  const parts = []
  walk(node, item => {
    for (const child of item.children ?? [])
      if (typeof child === 'string' || typeof child === 'number') parts.push(String(child))
  })
  return parts.join(' ')
}

const buttons = tree => {
  const found = []
  walk(tree, node => {
    if (node.type === 'button') found.push(node)
  })
  return found
}

const click = (tree, label) => {
  const all = buttons(tree)
  // An exact match first: "retranslate" must not pick "retranslateCancel".
  const button =
    all.find(item => textOf(item).trim() === label) ?? all.find(item => textOf(item).trim().includes(label))
  assert.ok(
    button,
    `expected a button labelled ${JSON.stringify(label)} (have: ${all.map(item => textOf(item).trim()).join(' | ')})`,
  )
  assert.equal(typeof button.props.onClick, 'function', `the ${label} button is clickable`)
  button.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) }, target: {} })
  return button
}

const settle = async () => {
  for (let pass = 0; pass < 3; pass++) {
    for (let index = 0; index < hooks.effects.length; index++) {
      if (hooks.ran.has(index)) continue
      hooks.ran.add(index)
      const cleanup = hooks.effects[index]?.()
      if (typeof cleanup === 'function') hooks.cleanups.push(cleanup)
    }
    await new Promise(resolve => setTimeout(resolve, 30))
  }
}

let failure = null
try {
  let tree = render()
  await settle()
  tree = render()

  // The transcript renders, including the lines and their translations.
  const transcriptText = textOf(tree)
  assert.ok(transcriptText.includes('First line'), 'the transcript shows the captions')
  assert.ok(transcriptText.includes('第一行'), 'the transcript shows the translations')

  // The gap is offered as a manual retranslation, not as silent work.
  assert.ok(transcriptText.includes('retranslate'), 'a missing translation offers the retranslate button')

  // The settings dialog opens on the models tab and the translate tab shows the
  // retranslation settings.
  click(tree, 'settings')
  tree = render()
  await settle()
  tree = render()
  click(tree, 'tabTranslate')
  tree = render()
  await settle()
  tree = render()
  const settingsText = textOf(tree)
  assert.ok(settingsText.includes('retranslateModel'), 'the retranslate model is selectable')
  assert.ok(settingsText.includes('retranslateEffort'), 'the retranslate effort is selectable')
  assert.ok(settingsText.includes('retranslateBudget'), 'the retranslate budget is editable')
  assert.ok(settingsText.includes('retranslateHint'), 'the page explains that a new language is not backfilled')

  // A running job shows progress and a cancel button.
  engineState.retranslate = { ...engineState.retranslate, active: true, done: 1, total: 3 }
  tree = render()
  await settle()
  tree = render()
  const busyText = textOf(tree)
  assert.ok(busyText.includes('retranslateRunning'), 'progress is shown while the job runs')
  click(tree, 'retranslateCancel')

  // Starting a retranslation posts to the engine with the current targets.
  engineState.retranslate = { ...engineState.retranslate, active: false, dir: 'other-meeting' }
  tree = render()
  await settle()
  tree = render()
  click(tree, 'retranslate')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(
    fetchCalls.some(call => call.startsWith('POST /translate/retranslate/start')),
    `the retranslate button starts a job (${fetchCalls.slice(-5).join(', ')})`,
  )

  console.log('client render: all assertions passed')
} catch (error) {
  failure = error
} finally {
  for (const cleanup of hooks.cleanups) {
    try {
      cleanup()
    } catch {}
  }
  for (const dispose of disposers) {
    try {
      dispose()
    } catch {}
  }
}
if (failure) {
  console.error('client render: FAILED')
  console.error(failure.message)
  process.exit(1)
}
process.exit(0)
