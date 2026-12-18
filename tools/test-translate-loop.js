/**
 * Drives the host translation loops against a fake engine and a fake LLM:
 * the automatic gate, give-up reporting, a translation the engine does not store,
 * a stalled stream, a manual retry, and the retranslation pass (separate model,
 * budgeted batches, a truncated reply split and retried).
 *
 *   node tools/test-translate-loop.js
 *
 * The host half runs from a throwaway copy with the engine port patched, so neither
 * the running plugin nor its logs are touched.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { captionId } from '../engine/lib/caption.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
// The host clamps the timeout to 2s, so the test uses the smallest value that sticks.
const LLM_TIMEOUT_MS = 2500
const THINK = 'think|think-model'
const THINK_MODEL = 'think-model'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const work = mkdtempSync(join(tmpdir(), 'dsh-meeting-loop-'))
const hostDir = join(work, 'host')
const logsDir = join(work, 'state', 'logs')
mkdirSync(hostDir, { recursive: true })
// The host resolves its data, cache and state roots from these, never from the
// directory the copied host code happens to sit in.
process.env.DSH_MEETING_DATA = work
process.env.DSH_MEETING_CACHE = join(work, 'cache')
process.env.DSH_MEETING_STATE = join(work, 'state')

// —— The fake meeting the fake engine serves ——
const world = {
  dir: join(work, 'meetings', '20261210-130000'),
  status: 'idle',
  /** What the engine's gate answers: `backfill` here, so the automatic path runs. */
  mode: 'backfill',
  seq: 0,
  captions: [],
  retry: 0,
  progress: null,
  drop: new Set(),
  calls: [],
  models: [],
  job: null,
  add(text) {
    this.seq += 1
    const caption = { id: captionId(this.seq), seq: this.seq, lang: 'en', text, translations: {} }
    this.captions.push(caption)
    return caption
  },
  pending() {
    if (this.mode === 'off') return []
    return this.captions.filter(caption => caption.text && !caption.translations.zh)
  },
  translated(id) {
    const caption = this.captions.find(item => item.id === id)
    return Boolean(caption && caption.translations.zh)
  },
  callsFor(text) {
    return this.calls.filter(prompt => prompt.includes(text)).length
  },
  failedIds() {
    return (this.progress?.failed ?? []).map(item => item.id)
  },
  jobView() {
    const job = this.job
    if (!job) return { active: false, total: 0, done: 0, failed: 0, items: [] }
    return {
      active: job.active,
      canceled: job.canceled === true,
      dir: this.dir,
      meetingId: 'test-meeting',
      langs: job.langs,
      model: job.model,
      effort: job.effort,
      budget: job.budget,
      total: job.total,
      done: job.done,
      failed: job.failed.length,
      rev: job.rev,
      startedAt: job.startedAt,
    }
  },
  jobQueue(limit) {
    const job = this.job
    if (!job || !job.active) return { ...this.jobView(), items: [] }
    const items = []
    for (const item of job.items.values()) {
      if (item.status !== 'open') continue
      items.push({
        id: item.id,
        seq: item.seq,
        lang: item.caption.lang,
        text: item.text,
        langs: [...item.pending],
        context: [],
      })
      if (items.length >= limit) break
    }
    return { ...this.jobView(), items }
  },
}

const readBody = req =>
  new Promise(resolve => {
    let body = ''
    req.on('data', chunk => {
      body += chunk
    })
    req.on('end', () => resolve(body))
  })

const send = (res, code, value) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

const engine = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/state') {
    return send(res, 200, {
      status: world.status,
      dir: world.dir,
      count: world.captions.length,
      captions: [],
      minutesRequest: 0,
      diarizing: false,
      refining: false,
      translateTo: ['zh'],
      retranslate: world.jobView(),
    })
  }
  if (url.pathname === '/settings') {
    return send(res, 200, {
      autoMinutes: false,
      translateTo: ['zh'],
      retranslateModel: THINK,
      retranslateEffort: 'off',
      retranslateBudget: 60,
    })
  }
  if (url.pathname === '/health') return send(res, 200, { ok: true, status: world.status })
  if (url.pathname === '/minutes') return send(res, 200, { dir: world.dir, minutes: null })
  if (url.pathname === '/translate/queue') {
    const pending = world.pending()
    return send(res, 200, {
      dir: world.dir,
      status: world.status,
      mode: world.mode,
      maxSeq: world.seq,
      targets: ['zh'],
      translateModel: 'auto',
      translateEffort: 'off',
      overlayLines: 3,
      retry: world.retry,
      counts: { pending: pending.length, waiting: pending.length, failed: 0 },
      captions: pending.map(caption => ({
        id: caption.id,
        seq: caption.seq,
        lang: caption.lang,
        text: caption.text,
        missing: ['zh'],
        context: [],
      })),
    })
  }
  if (url.pathname === '/translate/retry' && req.method === 'POST') {
    world.retry += 1
    world.progress = null
    return send(res, 200, { retry: world.retry })
  }
  if (url.pathname === '/translate/progress' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    world.progress = { dir: body.dir, failed: Array.isArray(body.failed) ? body.failed : [] }
    return send(res, 200, { failed: world.progress.failed.length })
  }
  if (url.pathname === '/translations' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    const ids = new Set()
    let applied = 0
    for (const item of Array.isArray(body.items) ? body.items : []) {
      if (world.drop.has(item.id)) continue
      const caption = world.captions.find(entry => entry.id === item.id)
      if (!caption || typeof item.text !== 'string' || !item.text.trim()) continue
      caption.translations[item.lang] = item.text.trim()
      ids.add(caption.id)
      applied++
    }
    return send(res, 200, { applied, ids: [...ids] })
  }
  if (url.pathname === '/llm/routes' && req.method === 'POST') {
    await readBody(req)
    return send(res, 200, { routes: 2 })
  }
  // —— Retranslation job: the engine side of the contract, kept minimal. ——
  if (url.pathname === '/translate/retranslate/start' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    const langs = Array.isArray(body.langs) && body.langs.length > 0 ? body.langs : ['zh']
    const items = new Map()
    for (const caption of world.captions) {
      if (!caption.text) continue
      // Only the lines this section added: the earlier ones are already settled.
      if (!caption.text.startsWith('rt line')) continue
      const wanted = langs.filter(lang => lang !== caption.lang)
      if (wanted.length === 0) continue
      items.set(caption.id, {
        id: caption.id,
        seq: caption.seq,
        text: caption.text,
        caption,
        pending: new Set(wanted),
        status: 'open',
      })
    }
    world.job = {
      active: true,
      canceled: false,
      langs,
      items,
      total: items.size,
      done: 0,
      failed: [],
      rev: 0,
      startedAt: Date.now(),
      // Deliberately not the live model: the host must honour the job's own model.
      model: THINK,
      effort: 'off',
      budget: 60,
    }
    return send(res, 202, world.jobView())
  }
  if (url.pathname === '/translate/retranslate/queue') {
    const limit = Number(url.searchParams.get('limit') ?? 64) || 64
    return send(res, 200, world.jobQueue(limit))
  }
  if (url.pathname === '/translate/retranslate/results' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    let applied = 0
    for (const entry of Array.isArray(body.items) ? body.items : []) {
      const item = world.job?.items.get(entry.id)
      if (!item || item.status !== 'open' || !item.pending.has(entry.lang)) continue
      if (typeof entry.text !== 'string' || !entry.text.trim()) continue
      item.caption.translations[entry.lang] = entry.text.trim()
      item.pending.delete(entry.lang)
      applied++
      if (item.pending.size === 0) {
        item.status = 'done'
        world.job.done++
      }
    }
    world.job.rev++
    return send(res, 200, { applied, ...world.jobView() })
  }
  if (url.pathname === '/translate/retranslate/progress' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    for (const entry of Array.isArray(body.failed) ? body.failed : []) {
      const item = world.job?.items.get(entry.id)
      if (!item || item.status !== 'open') continue
      item.status = 'failed'
      world.job.failed.push(entry)
    }
    return send(res, 200, { failed: world.job.failed.length, ...world.jobView() })
  }
  if (url.pathname === '/translate/retranslate/finish' && req.method === 'POST') {
    if (world.job) world.job.active = false
    return send(res, 200, { finished: true, ...world.jobView() })
  }
  if (url.pathname === '/translate/retranslate/cancel' && req.method === 'POST') {
    if (world.job) {
      world.job.active = false
      world.job.canceled = true
    }
    return send(res, 200, { canceled: true, ...world.jobView() })
  }
  return send(res, 404, { error: 'not found' })
})
engine.on('upgrade', (req, socket) => socket.destroy())

const port = await new Promise(resolve => engine.listen(0, '127.0.0.1', () => resolve(engine.address().port)))

// —— Host copy: same code, test port, no engine child ——
const hostSource = readFileSync(join(ROOT, 'index.js'), 'utf8')
const patched = hostSource.replace('const PORT = DEFAULT_ENGINE_PORT', `const PORT = ${port}`)
assert.notEqual(patched, hostSource, 'the test port patch must apply')
writeFileSync(
  join(hostDir, 'package.json'),
  JSON.stringify({ name: 'dsh-meeting-host-test', private: true, type: 'module' }, null, 2),
)
writeFileSync(join(hostDir, 'index.js'), patched)
// The entry point is the only file imported, but it now wires the modules in host/,
// so the throwaway host needs that tree as well - and lib/, the vocabulary the host
// and the engine share.
cpSync(join(ROOT, 'host'), join(hostDir, 'host'), { recursive: true })
cpSync(join(ROOT, 'lib'), join(hostDir, 'lib'), { recursive: true })
symlinkSync(join(ROOT, 'node_modules'), join(hostDir, 'node_modules'), 'junction')

const poisoned = new Map()
let truncateNextBatch = false
const registeredRoutes = []

const ctx = {
  disposers: [],
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') this.disposers.push(dispose)
  },
  tools: { register() {} },
  webServer: {
    register(route) {
      registeredRoutes.push(route)
      return () => {}
    },
  },
  llm: {
    listProviders: () => [{ id: 'fake' }, { id: 'think' }],
    listModels: async provider =>
      provider === 'think' ? [{ id: 'think-model', name: 'Think' }] : [{ id: 'fake-model', name: 'Fake' }],
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }] } }),
    stream(options) {
      const prompt = options.messages?.[0]?.content?.[0]?.text ?? ''
      const caption = world.captions.find(item => item.text && prompt.includes(item.text))
      if (caption) world.calls.push(prompt)
      world.models.push(options.model)
      return (async function* () {
        if (!caption) return
        if (caption.text.includes('HANG')) {
          // A stalled provider: the iterator never settles, exactly like a dead socket.
          await new Promise(() => {})
          return
        }
        if ((poisoned.get(caption.id) ?? 0) > 0) {
          poisoned.set(caption.id, poisoned.get(caption.id) - 1)
          yield { type: 'text-delta', text: '抱歉，我无法完成这次翻译。' }
          return
        }
        const ids = [...prompt.matchAll(/\[(s\d{4})\]/g)].map(match => match[1])
        if (ids.length > 1 && truncateNextBatch) {
          // A reply cut off mid-object: unparsable, and only the batch is lost.
          truncateNextBatch = false
          yield { type: 'text-delta', text: `{"${ids[0]}": {"zh": "译 ${ids[0]}` }
          return
        }
        if (ids.length > 0) {
          const reply = {}
          for (const id of ids) reply[id] = { zh: `译 ${id}` }
          yield { type: 'text-delta', text: JSON.stringify(reply) }
        } else {
          yield { type: 'text-delta', text: JSON.stringify({ zh: `译 ${caption.id}` }) }
        }
        yield { type: 'usage', usage: { outputTokens: 8 } }
      })()
    },
  },
}

const hostLog = () => {
  try {
    return readdirSync(logsDir)
      .map(name => readFileSync(join(logsDir, name), 'utf8'))
      .join('')
  } catch {
    return ''
  }
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}\n--- host log ---\n${hostLog().split('\n').slice(-25).join('\n')}`)
}

let failure = null
try {
  process.env.DSH_MEETING_TRANSLATE_TIMEOUT_MS = String(LLM_TIMEOUT_MS)
  const mod = await import(pathToFileURL(join(hostDir, 'index.js')).href)
  mod.apply(ctx)
  const tokenRoute = registeredRoutes.find(route => route.path === '/dsh-meeting/token')
  assert.ok(tokenRoute, 'the host serves the browser capability after the page is already loaded')
  assert.equal(tokenRoute.auth, 'required', 'only an authenticated DSH peer may read the capability')
  let tokenBody = ''
  let tokenStatus = 0
  tokenRoute.handler(
    { method: 'GET' },
    {
      writeHead(status) {
        tokenStatus = status
      },
      end(chunk) {
        tokenBody += chunk
      },
    },
  )
  assert.equal(tokenStatus, 200)
  assert.equal(JSON.parse(tokenBody).token.length >= 32, true, 'the host route returns the per-launch capability')

  // A. the plain backfill path
  const first = world.add('normal one')
  const second = world.add('normal two')
  await waitFor(() => world.translated(first.id) && world.translated(second.id), 20000, 'the batch to be stored')
  assert.ok(hostLog().includes(`translated ${first.id},${second.id} (backfill)`), 'the batch is logged once')

  // B. the gate: `off` hands the host nothing, and it must not invent work
  world.mode = 'off'
  const gated = world.add('gated line')
  await sleep(2600)
  assert.equal(world.callsFor('gated line'), 0, 'a finished meeting outside its window is not translated')
  assert.equal(world.translated(gated.id), false)
  world.mode = 'backfill'
  await waitFor(() => world.translated(gated.id), 20000, 'the line once the window is open again')

  // C. three unparsable replies must end in a logged, reported give-up
  const poison = world.add('POISON line')
  poisoned.set(poison.id, 3)
  await waitFor(() => hostLog().includes(`giving up on ${poison.id} after 3 attempts`), 45000, 'the give-up')
  await waitFor(() => world.failedIds().includes(poison.id), 5000, 'the failure report')
  const callsBefore = world.callsFor('POISON line')
  await sleep(2500)
  assert.equal(world.callsFor('POISON line'), callsBefore, 'a caption that was given up on is not retried')
  assert.equal(world.translated(poison.id), false)

  // D. a manual retry gets a fresh budget and finishes the caption
  poisoned.delete(poison.id)
  world.retry += 1
  await waitFor(() => world.translated(poison.id), 20000, 'the retried caption')
  await waitFor(() => world.failedIds().length === 0, 5000, 'the failure list to clear')
  assert.ok(hostLog().includes('translation retry budget reset (manual retry)'))

  // E. a translation the engine does not store is reported as a failure
  const dropped = world.add('drop line')
  world.drop.add(dropped.id)
  await waitFor(
    () => hostLog().includes(`giving up on ${dropped.id} after 3 attempts: the engine did not store it`),
    45000,
    'the dropped translation to fail',
  )
  assert.ok(!hostLog().includes(`translated ${dropped.id}`), 'a dropped translation is never logged as translated')

  // F. a stalled stream times out and the queue keeps moving
  const hung = world.add('HANG line')
  await waitFor(() => hostLog().includes(`llm timeout after ${LLM_TIMEOUT_MS}ms`), 20000, 'the llm timeout')
  const after = world.add('after hang')
  await waitFor(() => world.translated(after.id), 20000, 'the caption behind the stalled call')
  assert.equal(world.translated(hung.id), false)

  // G. retranslation: its own model, batches sized by the token budget, and a
  // truncated reply that must be split instead of losing the whole batch.
  world.mode = 'off'
  await sleep(2600)
  const retranslated = []
  for (let index = 1; index <= 8; index++) retranslated.push(world.add(`rt line ${index}`))
  world.calls.length = 0
  world.models.length = 0
  const startResponse = await fetch(`http://127.0.0.1:${port}/translate/retranslate/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ langs: ['zh'] }),
  })
  assert.equal(startResponse.status, 202)
  truncateNextBatch = true
  await waitFor(
    () => world.job && world.job.active === false && world.job.done === retranslated.length,
    30000,
    'the retranslation job to finish',
  )
  assert.equal(world.job.failed.length, 0, 'nothing is given up on')
  for (const caption of retranslated) assert.equal(world.translated(caption.id), true, `${caption.id} is translated`)
  const retranslateCalls = world.calls.filter(prompt => prompt.includes('Retranslate these finished meeting subtitles'))
  assert.ok(retranslateCalls.length > 1, 'the meeting is translated in several calls')
  assert.ok(
    retranslateCalls.some(prompt => (prompt.match(/\[s\d{4}\]/g) ?? []).length >= 2),
    'a single call covers several subtitles',
  )
  const retranslateModels = new Set(world.models)
  assert.ok(
    retranslateModels.size > 0 && retranslateModels.has(THINK_MODEL),
    `the retranslation model is used (${[...retranslateModels].join(',')})`,
  )

  console.log('translation loop: all assertions passed')
} catch (error) {
  failure = error
} finally {
  for (const dispose of ctx.disposers) {
    try {
      dispose()
    } catch {}
  }
  engine.close()
  try {
    rmSync(work, { recursive: true, force: true })
  } catch {}
}
if (failure) {
  console.error('translation loop: FAILED')
  console.error(failure.message)
  process.exit(1)
}
process.exit(0)
