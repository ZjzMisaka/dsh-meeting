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
  overlayEnabled: true,
  overlayScale: 1,
  overlayDrag: false,
  overlayLines: 3,
  streamingPreview: false,
  expectedSpeakers: 0,
}

// The original owns a re-cut child, addressed as `<id>/recut`; the history list
// contains only the original, and the toolbar pair buttons carry the switch.
const originalId = '20261210-130000'
const recutId = `${originalId}/recut`
const meetingList = [
  {
    id: originalId,
    startedAt: '2026-12-10T05:00:00.000Z',
    durationSeconds: 9,
    captions: 3,
    minutes: false,
    recutMinutes: true,
    title: 'Weekly progress sync',
    refined: false,
    diarization: false,
    recutOf: null,
    recutId,
  },
]
const recutCaptions = [{ id: 'r0001', seq: 1, t0: 0, t1: 5, text: 'Re-cut first line', lang: 'en', translations: {} }]
const recutAudit = {
  schema: 1,
  status: 'partial',
  stale: false,
  counts: { total: 2, verified: 1, pending: 1, repaired: 1 },
  claims: [
    { id: 'c001', status: 'verified', text: 'Verified item' },
    {
      id: 'c002',
      status: 'pending',
      text: 'Pending budget claim',
      verdict: { status: 'partial', reason: 'reasonPending' },
    },
  ],
}
let recutMinutes =
  '# Recut minutes\n\n## Summary\n\n- Verified item [00:00](#r0001)\n- Pending budget claim [00:00](#r0001) 〔待核实：reasonPending〕\n'
let recutPreview = null
const detailFor = id =>
  id === recutId
    ? {
        meeting: { id, recutOf: originalId, recutId: null },
        captions: recutCaptions,
        minutes: recutMinutes,
        audit: recutAudit,
        preview: recutPreview,
      }
    : id === originalId
      ? { meeting: { id, recutOf: null, recutId }, captions: engineState.captions, minutes: '' }
      : null

const fetchCalls = []
const fetchBodies = []
let heldRecut = null
const voiceprintFixture = [
  {
    id: 'profile-1',
    name: 'Alice',
    createdAt: 1,
    updatedAt: 2,
    templates: [
      {
        id: 'template-1',
        source: 'mic',
        seconds: 6,
        createdAt: 1,
        updatedAt: 2,
        origins: [{ meetingId: originalId, at: 2, seconds: 6 }],
        sample: { meetingId: originalId, source: 'mic', t0: 0, t1: 6, seconds: 6, at: 2 },
        hasSample: true,
      },
    ],
  },
  {
    id: 'profile-2',
    name: 'Bob',
    createdAt: 3,
    updatedAt: 4,
    templates: [
      {
        id: 'template-2',
        source: 'mic',
        seconds: 4,
        createdAt: 3,
        updatedAt: 4,
        origins: [{ meetingId: originalId, at: 4, seconds: 4 }],
        sample: null,
        hasSample: false,
      },
    ],
  },
]
let learnOverride = null
let previewSequence = 0
let previewToken = ''
let planOverride = null
const previewClips = [
  { index: 0, t0: 0, t1: 5.5, seconds: 5.5, text: 'Alice first preview clip', captionId: 's0001' },
  { index: 1, t0: 6, t1: 10, seconds: 4, text: 'Alice second preview clip', captionId: 's0002' },
]
const previewPlanFor = body => {
  const exclude = Array.isArray(body.exclude) ? body.exclude : []
  const included = previewClips.filter(clip => !exclude.includes(clip.index))
  const seconds = included.reduce((sum, clip) => sum + clip.seconds, 0)
  const common = {
    ok: true,
    exclude,
    selected: included.map(clip => clip.index),
    clipCount: included.length,
    seconds: Number(seconds.toFixed(1)),
    newSeconds: Number(seconds.toFixed(1)),
    sameSourceCount: 1,
    maxPerSource: 5,
    canAddNew: true,
    creatingProfile: false,
    profile: { id: body.profileId ?? 'profile-1', name: body.name || 'Alice' },
    replacedTemplate: null,
    merge: null,
    similarity: null,
  }
  if (body.replaceTemplateId) {
    return {
      ...common,
      action: 'replaced',
      replacedTemplate: { id: body.replaceTemplateId, source: 'mic', seconds: 6 },
    }
  }
  if (body.newProfile === true) {
    return {
      ...common,
      action: 'added',
      creatingProfile: true,
      profile: { id: null, name: body.name || 'Carol' },
      sameSourceCount: 0,
    }
  }
  if (body.newTemplate === true) {
    return { ...common, action: 'added' }
  }
  const oldWeight = 6
  return {
    ...common,
    action: 'merged',
    similarity: 0.91,
    merge: {
      templateId: 'template-1',
      oldSeconds: 6,
      newSeconds: Number(seconds.toFixed(1)),
      oldWeight,
      newWeight: Number(seconds.toFixed(1)),
      resultSeconds: Number((oldWeight + seconds).toFixed(1)),
      newShare: Number((seconds / (oldWeight + seconds)).toFixed(4)),
    },
  }
}
const fakeFetch = async (url, options = {}) => {
  const path = String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, '')
  fetchCalls.push(`${options.method ?? 'GET'} ${path}`)
  if (options.body) fetchBodies.push({ path, body: options.body })
  const json = value => ({ ok: true, status: 200, json: async () => value })
  if (path === '/dsh-meeting/token') return json({ token: 'render-token' })
  if (path === '/recut' && heldRecut) {
    const hold = heldRecut
    await hold.promise
    return json(hold.payload)
  }
  if (path.startsWith('/state') || path.startsWith('/captions')) return json(engineState)
  if (path.startsWith('/settings')) {
    if ((options.method ?? 'GET') !== 'GET' && options.body) Object.assign(settingsPayload, JSON.parse(options.body))
    return json(settingsPayload)
  }
  if (path === '/voiceprints') {
    return json({ profiles: voiceprintFixture })
  }
  if (path === '/voiceprints/learn') {
    if (learnOverride) {
      const reply = learnOverride
      learnOverride = null
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body }
    }
    return json({
      ok: true,
      action: 'added',
      change: 'added',
      profile: { id: 'profile-1', name: 'Alice' },
      profiles: voiceprintFixture,
    })
  }
  if (path === '/voiceprints/preview') {
    previewSequence += 1
    previewToken = `preview-${previewSequence}`
    return json({
      ok: true,
      token: previewToken,
      expiresAt: Date.now() + 600000,
      clips: previewClips,
      totalSeconds: 9.5,
      minEnrollSeconds: 3,
    })
  }
  if (path === '/voiceprints/preview/plan') {
    if (planOverride) {
      const reply = planOverride
      planOverride = null
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body }
    }
    const body = JSON.parse(options.body || '{}')
    if (body.token !== previewToken) {
      return { ok: false, status: 409, json: async () => ({ error: 'preview-missing' }) }
    }
    if (Array.isArray(body.exclude) && body.exclude.length === 2) {
      return { ok: false, status: 400, json: async () => ({ error: 'not-enough-speech' }) }
    }
    return json(previewPlanFor(body))
  }
  if (path === '/voiceprints/preview/commit') {
    const body = JSON.parse(options.body || '{}')
    if (body.token !== previewToken) {
      return { ok: false, status: 409, json: async () => ({ error: 'preview-missing' }) }
    }
    const change = body.replaceTemplateId
      ? 'replaced'
      : body.newProfile === true || body.newTemplate === true
        ? 'added'
        : 'updated'
    return json({
      ok: true,
      action: change === 'updated' ? 'merged' : change,
      change,
      profile: { id: body.profileId ?? 'profile-1', name: body.name || 'Alice' },
      profiles: voiceprintFixture,
    })
  }
  if (path === '/meetings') return json({ meetings: meetingList })
  if (path === '/meetings/delete') {
    const body = JSON.parse(options.body || '{}')
    return json({ deleted: body.ids ?? [], failed: [], voiceprintsRemoved: body.deleteVoiceprints === true ? 2 : 0 })
  }
  if (path.startsWith('/meetings/')) {
    const detail = detailFor(decodeURIComponent(path.slice('/meetings/'.length)))
    return detail ? json(detail) : { ok: false, status: 404, json: async () => ({ error: 'no-such-meeting' }) }
  }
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
// Capture what "Copy minutes" writes so the test can check that inline
// annotations and transcript links survive the clipboard round trip.
const copied = []
Object.defineProperty(globalThis, 'navigator', {
  value: {
    clipboard: {
      writeText: async text => {
        copied.push(text)
      },
    },
  },
  configurable: true,
})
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
  const collect = value => {
    if (value === null || value === undefined || typeof value === 'boolean') return
    if (Array.isArray(value)) {
      for (const child of value) collect(child)
      return
    }
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value))
      return
    }
    if (typeof value !== 'object') return
    for (const child of value.children ?? []) collect(child)
  }
  collect(node)
  return parts.join(' ')
}

const buttons = tree => {
  const found = []
  walk(tree, node => {
    if (node.type === 'button') found.push(node)
  })
  return found
}

const meetingCheckboxes = tree => {
  const found = []
  walk(tree, node => {
    if (node.type === 'input' && node.props?.['aria-label'] === 'selectMeeting') found.push(node)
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

  // A re-cut is a child of its original, not a history row. The toolbar pair
  // carries the switch, and the re-cut is addressed by its composite id.
  assert.ok(transcriptText.includes('openRecut'), 'the current meeting offers its re-cut version')
  click(tree, 'openRecut')
  tree = render()
  await settle()
  tree = render()
  const recutText = textOf(tree)
  assert.ok(recutText.includes('Re-cut first line'), 'opening the re-cut loads its own transcript')
  assert.ok(recutText.includes('openOriginal'), 'the re-cut offers the original')
  // A saved meeting is a meeting too: refine is offered and names its id.
  assert.ok(recutText.includes('refine'), 'a saved meeting offers refine')
  assert.ok(recutText.includes('start'), 'the recorder stays available while a saved meeting is open')
  click(tree, 'refine')
  await new Promise(resolve => setTimeout(resolve, 30))
  const refineRequest = fetchBodies.find(call => call.path === '/refine')
  assert.ok(refineRequest, 'the refine button posts a request')
  assert.equal(JSON.parse(refineRequest.body).id, recutId, 'the refine request names the saved meeting')

  // An action that cannot run keeps its slot, disabled with the reason on hover.
  engineState.whisper = false
  tree = render()
  await settle()
  tree = render()
  const refineButton = buttons(tree).find(item => textOf(item).trim() === 'refine')
  assert.ok(refineButton, 'the refine slot survives a missing model')
  assert.equal(refineButton.props['aria-disabled'], 'true', 'the refine slot is disabled')
  assert.equal(refineButton.props.title, 'reasonNoWhisper', 'the disabled slot explains itself')
  assert.equal(refineButton.props.onClick, undefined, 'a disabled slot does nothing')
  engineState.whisper = true

  // Minutes requested while viewing the re-cut must name the re-cut, not the
  // original meeting, or the host writes the wrong directory.
  click(tree, 'minutes')
  tree = render()
  await settle()
  tree = render()
  const recutMinutesText = textOf(tree)
  assert.ok(recutMinutesText.includes('minutesPartial'), 'the verification summary distinguishes verified and pending')
  assert.ok(recutMinutesText.includes('minutesRepaired'), 'the page reports automatic citation repairs')
  assert.ok(recutMinutesText.includes('Pending budget claim'), 'pending claims remain in the minutes body')
  assert.ok(recutMinutesText.includes('reasonPending'), 'a pending claim shows its inline annotation')
  assert.ok(
    recutMinutesText.includes('Pending budget claim') && recutMinutesText.includes('〔待核实：reasonPending〕'),
    'the annotation is attached to the item in place',
  )
  click(tree, 'copyMinutes')
  await new Promise(resolve => setTimeout(resolve, 0))
  const copiedMinutes = copied.at(-1) ?? ''
  assert.ok(copiedMinutes.includes('Pending budget claim'), 'Copy minutes includes pending claims')
  assert.ok(copiedMinutes.includes('〔待核实：reasonPending〕'), 'Copy minutes includes the inline annotation')
  assert.ok(copiedMinutes.includes('](#r0001)'), 'Copy minutes keeps the listening links')
  click(tree, 'generateMinutes')
  await new Promise(resolve => setTimeout(resolve, 30))
  const minutesRequest = fetchBodies.find(call => call.path === '/minutes/generate')
  assert.ok(minutesRequest, 'the minutes button posts a request')
  assert.equal(JSON.parse(minutesRequest.body).id, recutId, 'the minutes request names the re-cut')
  tree = render()
  const pendingMinutesButton = buttons(tree).find(item => textOf(item).trim() === 'minutesGenerating')
  assert.ok(pendingMinutesButton, 'the clicked minutes button switches label before the engine poll catches up')
  assert.equal(pendingMinutesButton.props['aria-disabled'], 'true', 'local pending disables it immediately')
  assert.equal(pendingMinutesButton.props.onClick, undefined)

  // The first model result is shown while its independent check runs. It is a
  // draft, not the old final document and not an amber "needs review" verdict.
  recutPreview = {
    id: 7,
    dir: 'C:\\meetings\\20261210-130000\\recut',
    text: '# Recut draft\n\n## Summary\n\n- First-pass budget item [00:00](#r0001)\n',
    title: 'Recut draft',
    language: 'en',
    writer: 'automatic',
    at: 1,
  }
  engineState.minutesGenerating = true
  engineState.minutesPreview = recutPreview
  tree = render()
  click(tree, 'refresh')
  await settle()
  tree = render()
  const previewText = textOf(tree)
  assert.ok(previewText.includes('minutesVerifying'), 'the page says verification is still running')
  assert.ok(previewText.includes('minutesVerifyingHint'), 'the page explains that this is a draft')
  assert.ok(previewText.includes('First-pass budget item'), 'the first-pass minutes body is visible')
  assert.ok(!previewText.includes('Pending budget claim'), 'the previous final document is replaced')
  assert.ok(!previewText.includes('minutesPartial'), 'a checking draft is not shown as a completed review')
  const previewCopyButton = buttons(tree).find(item => textOf(item).trim() === 'copyMinutes')
  assert.ok(previewCopyButton)
  assert.equal(previewCopyButton.props['aria-disabled'], 'true', 'copy is disabled before verification')
  assert.equal(previewCopyButton.props.title, 'reasonMinutesVerifying')
  assert.equal(previewCopyButton.props.onClick, undefined)

  // Once the check has run, the final document and its normal audit state
  // replace the draft and the copy action becomes available again.
  recutMinutes = '# Recut minutes\n\n## Summary\n\n- Freshly verified claim [00:00](#r0001)\n'
  recutPreview = null
  engineState.minutesGenerating = false
  engineState.minutesPreview = null
  tree = render()
  click(tree, 'refresh')
  await settle()
  tree = render()
  const verifiedText = textOf(tree)
  assert.ok(verifiedText.includes('Freshly verified claim'), 'the verified replacement is shown')
  assert.ok(!verifiedText.includes('First-pass budget item'), 'the draft text is gone after replacement')
  assert.ok(!verifiedText.includes('minutesVerifying'), 'the draft warning is gone after replacement')
  assert.ok(verifiedText.includes('minutesPartial'), 'the final audit state replaces the checking warning')
  const verifiedCopyButton = buttons(tree).find(item => textOf(item).trim() === 'copyMinutes')
  assert.ok(verifiedCopyButton && typeof verifiedCopyButton.props.onClick === 'function')

  click(tree, 'openOriginal')
  tree = render()
  await settle()
  tree = render()
  click(tree, 'transcript')
  tree = render()
  await settle()
  tree = render()
  const originalText = textOf(tree)
  assert.ok(originalText.includes('First line'), 'opening the original loads its transcript')
  assert.ok(originalText.includes('openRecut'), 'the original offers the re-cut again')

  click(tree, 'history')
  tree = render()
  await settle()
  tree = render()
  assert.equal(meetingCheckboxes(tree).length, 1, 'history lists the original only, not its re-cut')
  assert.ok(
    textOf(tree).includes('Weekly progress sync'),
    'the history row shows the minutes title after the timestamp',
  )
  assert.ok(textOf(tree).includes('badgeMinutes'), 'the minutes badge lights when only the re-cut has minutes')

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

  // Back to the transcript: the meeting actions live in the second row.
  click(tree, 'transcript')
  tree = render()
  await settle()
  tree = render()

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

  // The audio tab carries the capture settings: the input device, what the browser
  // may process, and the remote-meeting switch that used to sit on the models tab.
  click(tree, 'tabAudio')
  tree = render()
  await settle()
  tree = render()
  const audioText = textOf(tree)
  assert.ok(audioText.includes('micDeviceLabel'), 'the input device is selectable')
  assert.ok(audioText.includes('micProcessingLabel'), 'the microphone processing mode is selectable')
  assert.ok(audioText.includes('micProcessingClean'), 'the clean mode is offered')
  assert.ok(audioText.includes('remoteMeetingLabel'), 'the remote meeting switch lives in the audio tab')

  // Tracked captions use source-prefixed labels and source-local speaker
  // namespaces. Closing the saved meeting returns to the live captions.
  click(tree, 'backToCurrent')
  engineState.captions = [
    { id: 's0001', seq: 1, t0: 0, t1: 1, source: 'mic', speaker: 1, text: '本机说话', lang: 'zh', translations: {} },
    {
      id: 's0002',
      seq: 2,
      t0: 0.5,
      t1: 1.5,
      source: 'remote',
      speaker: 1,
      text: '远端说话',
      lang: 'zh',
      translations: {},
    },
    { id: 's0003', seq: 3, t0: 2, t1: 3, source: 'mic', speaker: 2, text: '本机第二人', lang: 'zh', translations: {} },
  ]
  engineState.diarizationRev = 2
  engineState.speakerTracks = {
    mic: { count: 2, quality: { silhouette: 0.6, lowConfidence: false }, groups: [] },
    remote: { count: 1, quality: { silhouette: 0.6, lowConfidence: false }, groups: [] },
  }
  tree = render()
  await settle()
  tree = render()
  const trackedText = textOf(tree)
  // The stub t() returns the key itself (placeholders live in the real locale
  // dictionary), so these assertions check the source-specific key chosen.
  assert.ok(trackedText.includes('micSpeaker'), 'microphone speakers carry the microphone prefix')
  assert.ok(trackedText.includes('remoteSpeaker'), 'remote speakers carry the remote prefix')
  engineState.speakerTracks.mic.quality = {
    lowConfidence: false,
    units: 4,
    assigned: 3,
    ambiguous: 1,
    mixed: 1,
    speakers: 2,
    requestedSpeakers: 3,
    speakerCountMatches: false,
  }
  tree = render()
  await settle()
  tree = render()
  const diagnosticText = textOf(tree)
  assert.ok(diagnosticText.includes('diarizeDetailHint'), 'unassigned/mixed caption diagnostics are shown')
  assert.ok(diagnosticText.includes('diarizeCountMismatch'), 'a requested-count mismatch is surfaced')
  click(tree, 'micSpeaker')
  tree = render()
  let popover = null
  walk(tree, node => {
    if (node.props?.style?.zIndex === 31) popover = node
  })
  assert.ok(popover, 'clicking a speaker chip opens its menu')
  const menuLabels = buttons(popover).map(item => textOf(item).trim())
  assert.equal(
    menuLabels.filter(label => label === 'micSpeaker').length,
    2,
    'the microphone menu lists both microphone speakers',
  )
  assert.ok(!textOf(popover).includes('remoteSpeaker'), 'the microphone menu does not mix in remote speakers')
  click(popover, 'renameSpeaker')
  tree = render()
  await settle()
  let renameInput = null
  walk(tree, node => {
    if (node.type === 'input' && node.props?.placeholder === 'speakerPlaceholder') renameInput = node
  })
  assert.ok(renameInput, 'rename opens an input')
  renameInput.props.onChange({ target: { value: '本地甲' } })
  tree = render()
  await settle()
  renameInput = null
  walk(tree, node => {
    if (node.type === 'input' && node.props?.placeholder === 'speakerPlaceholder') renameInput = node
  })
  assert.equal(renameInput.props.value, '本地甲', 'the rename input follows what the user typed')
  renameInput.props.onKeyDown({ key: 'Escape' })
  tree = render()
  await settle()
  engineState.captions[0].speakerName = 'Alice'

  click(tree, 'tabSpeakers')
  tree = render()
  await settle()
  tree = render()
  const speakerSettingsText = textOf(tree)
  assert.ok(speakerSettingsText.includes('micExpectedSpeakers'), 'microphone expected count has its own setting')
  assert.ok(speakerSettingsText.includes('remoteExpectedSpeakers'), 'remote expected count has its own setting')
  assert.equal(
    speakerSettingsText.includes('voiceprintMatchingLabel'),
    false,
    'the live matching switch lives with the voiceprint library, not the meeting-scoped speakers tab',
  )
  assert.ok(speakerSettingsText.includes('voiceprintSaved'), 'a speaker with a saved template shows its badge')
  const previewVoice = buttons(tree).find(item => item.props?.key === 'previewVoice-mic:1')
  assert.ok(previewVoice, 'a named speaker has one entry button for audition and remembering')
  assert.equal(
    buttons(tree).some(item => item.props?.key === 'rememberVoice-mic:1'),
    false,
    'the old duplicate Remember button is gone',
  )
  previewVoice.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  const previewSettingsText = textOf(tree)
  assert.ok(
    previewSettingsText.includes('voiceprintPreviewTitle'),
    'Remember starts the audition panel instead of saving',
  )
  assert.ok(previewSettingsText.includes('Alice first preview clip'), 'each enrolled clip shows its transcript text')
  assert.ok(previewSettingsText.includes('Alice second preview clip'))
  assert.equal(
    buttons(tree).filter(item => item.props?.key === 'playPreviewClip').length,
    2,
    'each clip that goes into the vector has its own play button',
  )
  assert.ok(
    previewSettingsText.includes('voiceprintPreviewMergeImpact'),
    'a merge shows its impact before it is committed',
  )
  assert.ok(previewSettingsText.includes('voiceprintPreviewConfirmMerge'), 'the merge has its own confirmation action')
  assert.ok(
    previewSettingsText.includes('voiceprintPreviewAddInstead'),
    'adding only a new template is an explicit choice',
  )
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/learn').length,
    0,
    'the page no longer uses the old immediate-enroll route',
  )
  const firstPlan = JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/preview/plan').at(-1).body)
  assert.equal(firstPlan.profileId, 'profile-1', 'a unique same-name profile is the default enrollment target')
  assert.equal(firstPlan.token, previewToken, 'the plan is bound to the preview token')
  assert.deepEqual(firstPlan.exclude, [], 'the plan initially includes every previewed clip')

  // Exclude one clip: the page has to plan again for the remaining subset, and
  // the final commit must name that subset on the same preview token.
  let includeBoxes = []
  walk(tree, node => {
    if (node.type === 'input' && node.props?.['aria-label'] === 'voiceprintPreviewInclude') includeBoxes.push(node)
  })
  assert.equal(includeBoxes.length, 2, 'every preview clip can be excluded')
  includeBoxes[1].props.onChange()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  const excludedPlan = JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/preview/plan').at(-1).body)
  assert.deepEqual(excludedPlan.exclude, [1], 'excluding a clip recalculates the plan from the kept clips')
  const confirmPreview = buttons(tree).find(item => item.props?.key === 'confirmVoiceprintPreview')
  assert.ok(confirmPreview, 'the merge only runs after an explicit confirmation')
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/preview/commit').length,
    0,
    'planning alone writes nothing',
  )
  confirmPreview.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  assert.ok(
    textOf(tree).includes('voiceprintRememberUpdated'),
    'the confirmed merge reports the existing template update',
  )
  const commitRequest = JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/preview/commit').at(-1).body)
  assert.equal(commitRequest.token, previewToken)
  assert.equal(commitRequest.profileId, 'profile-1')
  assert.deepEqual(commitRequest.exclude, [1], 'the commit uses the clips the user auditioned and kept')
  assert.equal(
    fetchCalls.filter(call => call === 'POST /speakers/registry/remove').length,
    0,
    'enrollment is explicit and does not touch the name book',
  )
  await new Promise(resolve => setTimeout(resolve, 4200))
  tree = render()
  await settle()
  tree = render()
  assert.equal(
    textOf(tree).includes('voiceprintRememberUpdated'),
    false,
    'the inline feedback disappears after a while',
  )

  // No same-name profile: the page asks which profile to use instead of
  // silently creating one. "Create new" is an explicit request.
  engineState.captions[2].speakerName = 'Carol'
  tree = render()
  await settle()
  tree = render()
  const previewCarol = buttons(tree).find(item => item.props?.key === 'previewVoice-mic:2')
  assert.ok(previewCarol, 'a second named speaker has the same single entry button')
  previewCarol.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintChooseTitle'), 'an unknown name asks for the target profile')
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/preview/commit').length,
    1,
    'opening the preview has not committed anything yet',
  )
  click(tree, 'voiceprintChooseNew')
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintPreviewAddedImpact'), 'a new profile shows its added-template impact')
  const newProfilePlan = JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/preview/plan').at(-1).body)
  assert.equal(newProfilePlan.newProfile, true, 'creating a profile is an explicit plan flag')
  assert.equal(newProfilePlan.name, 'Carol')
  assert.equal('profileId' in newProfilePlan, false)
  const confirmCarol = buttons(tree).find(item => item.props?.key === 'confirmVoiceprintPreview')
  assert.ok(confirmCarol, 'the new-template plan still needs a final confirmation')
  confirmCarol.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  const newProfileRequest = JSON.parse(
    fetchBodies.filter(item => item.path === '/voiceprints/preview/commit').at(-1).body,
  )
  assert.equal(newProfileRequest.newProfile, true, 'creating a profile is an explicit flag')
  assert.equal(newProfileRequest.name, 'Carol')
  assert.equal('profileId' in newProfileRequest, false)
  assert.ok(textOf(tree).includes('voiceprintRememberAdded'), 'the new profile template is reported as added')
  delete engineState.captions[2].speakerName

  // Five templates on the track: the plan answers 409 and the dialog offers
  // each existing template (metadata and audition) plus a replace action.
  planOverride = {
    status: 409,
    body: { error: 'template-limit', profileId: 'profile-1', source: 'mic' },
  }
  tree = render()
  await settle()
  tree = render()
  buttons(tree)
    .find(item => item.props?.key === 'previewVoice-mic:1')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  const limitText = textOf(tree)
  assert.ok(limitText.includes('voiceprintTemplateLimit'), 'a full source explains the limit')
  assert.ok(limitText.includes('voiceprintReplace'), 'each candidate has a replace action')
  assert.ok(limitText.includes('voiceprintPlaySample'), 'candidate templates can still be auditioned')
  const replaceButton = buttons(tree).find(item => item.props?.key === 'replaceTemplate')
  assert.ok(replaceButton, 'a replacement candidate is rendered')
  replaceButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintPreviewReplaceImpact'), 'replacing a template shows what will be lost')
  assert.ok(textOf(tree).includes('voiceprintPreviewConfirmReplace'), 'replacement needs its own confirmation')
  const replacementPlan = JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/preview/plan').at(-1).body)
  assert.equal(replacementPlan.profileId, 'profile-1')
  assert.equal(replacementPlan.replaceTemplateId, 'template-1')
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/preview/commit').length,
    2,
    'choosing a replacement only plans, it does not overwrite anything yet',
  )
  const confirmReplace = buttons(tree).find(item => item.props?.key === 'confirmVoiceprintPreview')
  assert.ok(confirmReplace, 'the replacement confirmation is rendered')
  confirmReplace.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))
  tree = render()
  await settle()
  tree = render()
  const replacementRequest = JSON.parse(
    fetchBodies.filter(item => item.path === '/voiceprints/preview/commit').at(-1).body,
  )
  assert.equal(replacementRequest.profileId, 'profile-1')
  assert.equal(replacementRequest.replaceTemplateId, 'template-1')
  assert.ok(textOf(tree).includes('voiceprintRememberReplaced'), 'the replacement reports success')

  // The global voiceprint library has its own tab: templates with provenance,
  // audition and management actions. The live matching switch sits beside it.
  click(tree, 'tabVoiceprints')
  tree = render()
  await settle()
  tree = render()
  const voiceprintSettingsText = textOf(tree)
  assert.ok(voiceprintSettingsText.includes('voiceprintMatchingLabel'), 'live voiceprint matching has its own switch')
  assert.ok(voiceprintSettingsText.includes('voiceprintTabHint'), 'the tab explains local storage and deletion')
  assert.ok(voiceprintSettingsText.includes('voiceprintProfileMeta'), 'the profile summary is shown')
  assert.ok(
    voiceprintSettingsText.includes('voiceprintTemplateMeta'),
    'each template shows source, speech seconds and time',
  )
  assert.ok(
    voiceprintSettingsText.includes('voiceprintTemplateOrigins'),
    'each template shows the meetings it came from',
  )
  assert.ok(voiceprintSettingsText.includes('voiceprintPlaySample'), 'a template with a stored clip offers audition')
  assert.ok(voiceprintSettingsText.includes('voiceprintNoSample'), 'an old template without a clip says so')
  assert.ok(
    buttons(tree).some(item => item.props?.key === 'rename-profile-1'),
    'a profile can be renamed',
  )
  assert.ok(
    buttons(tree).some(item => item.props?.key === 'delete-template-template-1'),
    'a single template can be deleted',
  )
  assert.ok(
    buttons(tree).some(item => item.props?.key === 'delete-profile-profile-1'),
    'a whole profile can be deleted',
  )
  assert.ok(
    buttons(tree).some(item => item.props?.key === 'clearVoiceprints'),
    'all voiceprints can be cleared',
  )
  let voiceprintToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('voiceprintMatchingLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') voiceprintToggle = child
    })
  })
  assert.ok(voiceprintToggle, 'the live voiceprint matching checkbox is rendered')
  voiceprintToggle.props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.voiceprintMatching, true, 'enabling live voiceprint matching posts its setting')

  // Management requests: rename, delete one template, merge two profiles, clear.
  buttons(tree)
    .find(item => item.props?.key === 'rename-profile-1')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  let profileNameInput = null
  walk(tree, node => {
    if (node.type === 'input' && node.props?.value === 'Alice') profileNameInput = node
  })
  assert.ok(profileNameInput, 'rename opens an input with the current name')
  profileNameInput.props.onChange({ target: { value: 'Alice Renamed' } })
  tree = render()
  await settle()
  tree = render()
  click(tree, 'voiceprintSave')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(
    JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/rename').at(-1).body).name,
    'Alice Renamed',
  )

  buttons(tree)
    .find(item => item.props?.key === 'delete-template-template-1')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintConfirmDeleteTemplate'), 'deleting one template asks first')
  buttons(tree)
    .find(item => item.props?.key === 'confirm-delete-template-template-1')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.deepEqual(JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/remove-template').at(-1).body), {
    profileId: 'profile-1',
    templateId: 'template-1',
  })

  buttons(tree)
    .find(item => item.props?.key === 'merge-profile-1')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintMergeHint'), 'merge explains what will happen')
  buttons(tree)
    .find(item => item.props?.key === 'confirmMerge')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.deepEqual(JSON.parse(fetchBodies.filter(item => item.path === '/voiceprints/merge').at(-1).body), {
    fromId: 'profile-1',
    intoId: 'profile-2',
    name: 'Bob',
  })

  buttons(tree)
    .find(item => item.props?.key === 'clearVoiceprints')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintConfirmClear'), 'clearing everything asks first')
  buttons(tree)
    .find(item => item.props?.key === 'confirmClearVoiceprints')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.ok(
    fetchBodies.some(item => item.path === '/voiceprints/clear'),
    'the clear action posts to the engine',
  )

  // Matching saved voiceprints is a separate button, disabled until speaker
  // separation has produced speaker labels; diarization itself posts directly.
  const captionsWithSpeakers = engineState.captions
  engineState.captions = captionsWithSpeakers.map(caption => {
    const copy = { ...caption }
    delete copy.speaker
    delete copy.speakerName
    return copy
  })
  tree = render()
  await settle()
  tree = render()
  let matchButton = buttons(tree).find(item => item.props?.key === 'matchVoiceprints')
  assert.ok(matchButton, 'the voiceprint matching button is rendered')
  assert.equal(matchButton.props['aria-disabled'], 'true', 'matching waits for speaker separation')
  assert.equal(matchButton.props.title, 'reasonNeedSpeakers', 'the disabled reason points to separation first')
  engineState.captions = captionsWithSpeakers
  tree = render()
  await settle()
  tree = render()
  matchButton = buttons(tree).find(item => item.props?.key === 'matchVoiceprints')
  assert.equal(matchButton.props['aria-disabled'], undefined, 'matching activates once speakers are separated')
  const beforeMatchCalls = fetchCalls.filter(call => call === 'POST /voiceprints/match').length
  matchButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/match').length,
    beforeMatchCalls + 1,
    'the separate button posts a voiceprint match request',
  )
  tree = render()
  await settle()
  tree = render()
  const diarizeButton = buttons(tree).find(item => item.props?.key === 'diarize')
  const beforeDiarizeCalls = fetchCalls.filter(call => call === 'POST /diarize').length
  diarizeButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /diarize').length,
    beforeDiarizeCalls + 1,
    'the diarization button posts immediately without a dialog',
  )
  const diarizeRequest = fetchBodies.filter(item => item.path === '/diarize').at(-1)
  assert.equal('matchVoiceprints' in JSON.parse(diarizeRequest.body), false)
  tree = render()
  await settle()
  tree = render()

  // A long clustering pass names its stage and offers an immediate cancel.
  engineState.diarizing = true
  engineState.diarizeDir = engineState.dir
  engineState.diarizeProgress = { done: 947, total: 1000, stage: 'clustering' }
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('diarizingStage'), 'the progress notice names the active stage')
  const cancelDiarize = buttons(tree).find(item => item.props?.key === 'cancelDiarize')
  assert.ok(cancelDiarize, 'the progress notice offers cancel')
  const beforeCancel = fetchCalls.filter(call => call === 'POST /diarize/cancel').length
  cancelDiarize.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /diarize/cancel').length,
    beforeCancel + 1,
    'the cancel action posts the cancel request',
  )
  engineState.diarizing = false
  engineState.diarizeDir = null
  engineState.diarizeProgress = null
  tree = render()
  await settle()
  tree = render()
  engineState.speakerQuality = { failed: true, timedOut: true }
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('diarizeTimedOut'), 'an idle-timeout stop is explained in the page')
  engineState.speakerQuality = null
  tree = render()
  await settle()
  tree = render()

  // The overlay tab switches the window off without touching the meeting pipeline.
  click(tree, 'tabOverlay')
  tree = render()
  await settle()
  tree = render()
  const overlayText = textOf(tree)
  assert.ok(overlayText.includes('overlayEnabledLabel'), 'the overlay tab offers a visibility switch')
  assert.ok(overlayText.includes('overlayEnabledHint'), 'the switch explains that the meeting keeps running')
  assert.ok(overlayText.includes('overlayOn'), 'the footer reflects the enabled overlay')
  let overlayToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('overlayEnabledLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') overlayToggle = child
    })
  })
  assert.ok(overlayToggle, 'the visibility checkbox is rendered')
  assert.equal(overlayToggle.props.checked, true, 'the checkbox follows the default-on setting')
  overlayToggle.props.onChange({ target: { checked: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.overlayEnabled, false, 'unchecking posts the opt-out setting')
  assert.ok(textOf(tree).includes('overlayOff'), 'the footer reflects the disabled overlay')
  overlayToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('overlayEnabledLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') overlayToggle = child
    })
  })
  assert.equal(overlayToggle.props.checked, false, 'the checkbox stays unchecked after the round trip')
  overlayToggle.props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.overlayEnabled, true, 'checking posts the opt-in setting')
  assert.ok(textOf(tree).includes('overlayOn'), 'the footer reflects the re-enabled overlay')
  // Streaming provisional captions are a separate opt-in, off by default.
  let streamingToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('streamingPreviewLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') streamingToggle = child
    })
  })
  assert.ok(streamingToggle, 'the overlay tab renders the streaming-preview checkbox')
  assert.equal(streamingToggle.props.checked, false, 'streaming previews are off by default')
  streamingToggle.props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.streamingPreview, true, 'checking posts the streaming-preview opt-in')
  streamingToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('streamingPreviewLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') streamingToggle = child
    })
  })
  assert.equal(streamingToggle.props.checked, true, 'the streaming-preview checkbox follows the round trip')

  // A re-cut acknowledges only when the whole job ends. The click still has to
  // show the busy label immediately and keep a second click from queuing another
  // request while the first POST is unanswered.
  let releaseRecut
  heldRecut = {
    promise: new Promise(resolve => {
      releaseRecut = resolve
    }),
    payload: { available: false, reason: 'no-model' },
  }
  tree = render()
  await settle()
  tree = render()
  let recutButton = buttons(tree).find(item => item.props?.key === 'recut')
  assert.ok(recutButton, 'the re-cut button is rendered')
  assert.equal(typeof recutButton.props.onClick, 'function', 'the re-cut button starts clickable')
  const beforeRecutCalls = fetchCalls.filter(call => call === 'POST /recut').length
  const startRecut = recutButton.props.onClick
  startRecut()
  startRecut()
  tree = render()
  await settle()
  tree = render()
  recutButton = buttons(tree).find(item => item.props?.key === 'recut')
  assert.equal(textOf(recutButton).trim(), 'recutting', 'the busy label shows before the engine answers')
  assert.equal(recutButton.props['aria-disabled'], 'true', 'the re-cut button locks while the POST is in flight')
  assert.equal(recutButton.props.onClick, undefined, 'a busy re-cut button does not start another request')
  assert.equal(
    fetchCalls.filter(call => call === 'POST /recut').length - beforeRecutCalls,
    1,
    'a double click queues only one re-cut request',
  )
  releaseRecut()
  heldRecut = null
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  recutButton = buttons(tree).find(item => item.props?.key === 'recut')
  assert.equal(typeof recutButton.props.onClick, 'function', 'the re-cut button unlocks after the answer')

  // A successful re-cut may report that some original AI edits could not be
  // projected; the status strip explains that the original still has them.
  heldRecut = {
    promise: Promise.resolve(),
    payload: {
      available: true,
      ok: true,
      id: recutId,
      captions: 1,
      seconds: 1,
      aiCorrections: { source: 2, carried: 1, missed: 1 },
    },
  }
  tree = render()
  await settle()
  tree = render()
  recutButton = buttons(tree).find(item => item.props?.key === 'recut')
  recutButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('recutAiMissed'), 'partially carried AI corrections are reported')
  heldRecut = null

  // Deleting a meeting asks what to do with voiceprints that cite it. Keeping
  // them is its own action; removing them requires choosing the second action.
  click(tree, 'history')
  tree = render()
  await settle()
  tree = render()
  let meetingBoxes = meetingCheckboxes(tree)
  assert.equal(meetingBoxes.length, 1, 'the history list still offers its meeting checkbox')
  meetingBoxes[0].props.onChange({ target: { checked: true } })
  tree = render()
  await settle()
  tree = render()
  buttons(tree)
    .find(item => item.props?.key === 'deleteSelected')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  assert.ok(
    textOf(tree).includes('deleteConfirmVoiceprints'),
    'the delete confirmation mentions voiceprints that cite the selected meetings',
  )
  const keepVoiceprints = buttons(tree).find(item => textOf(item).trim() === 'deleteMeetingsKeepVoiceprints')
  assert.ok(keepVoiceprints, 'one action keeps the voiceprints')
  assert.ok(
    buttons(tree).some(item => textOf(item).trim() === 'deleteMeetingsAndVoiceprints'),
    'another action offers to delete the related voiceprints too',
  )
  keepVoiceprints.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  const keptBody = JSON.parse(fetchBodies.filter(item => item.path === '/meetings/delete').at(-1).body)
  assert.deepEqual(keptBody, { ids: [originalId] }, 'keeping voiceprints sends only the meeting ids')

  meetingBoxes = meetingCheckboxes(tree)
  meetingBoxes[0].props.onChange({ target: { checked: true } })
  tree = render()
  await settle()
  tree = render()
  buttons(tree)
    .find(item => item.props?.key === 'deleteSelected')
    .props.onClick()
  tree = render()
  await settle()
  tree = render()
  buttons(tree)
    .find(item => textOf(item).trim() === 'deleteMeetingsAndVoiceprints')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  const removedBody = JSON.parse(fetchBodies.filter(item => item.path === '/meetings/delete').at(-1).body)
  assert.deepEqual(
    removedBody,
    { ids: [originalId], deleteVoiceprints: true },
    'deleting linked voiceprints is explicit',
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
