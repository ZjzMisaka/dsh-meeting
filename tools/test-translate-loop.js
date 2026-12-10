/**
 * Drives the host translation loop against a fake engine and a fake LLM:
 * give-up reporting, a translation the engine does not store, a stalled stream,
 * and a manual retry.
 *
 *   node tools/test-translate-loop.js
 *
 * The host half runs from a throwaway copy with the engine port patched, so neither
 * the running plugin nor its logs are touched.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
// The host clamps the timeout to 2s, so the test uses the smallest value that sticks.
const LLM_TIMEOUT_MS = 2500
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const work = mkdtempSync(join(tmpdir(), 'dsh-meeting-loop-'))
const hostDir = join(work, 'host')
const logsDir = join(hostDir, 'logs')
mkdirSync(logsDir, { recursive: true })

// —— The fake meeting the fake engine serves ——
const world = {
  dir: join(work, 'meetings', '20261210-130000'),
  status: 'idle',
  seq: 0,
  captions: [],
  retry: 0,
  progress: null,
  drop: new Set(),
  calls: [],
  add(text) {
    this.seq += 1
    const caption = { id: `s${String(this.seq).padStart(4, '0')}`, seq: this.seq, lang: 'en', text, translations: {} }
    this.captions.push(caption)
    return caption
  },
  pending() {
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
}

const readBody = req => new Promise(resolve => {
  let body = ''
  req.on('data', chunk => { body += chunk })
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
      status: world.status, dir: world.dir, count: world.captions.length, captions: [],
      minutesRequest: 0, diarizing: false, refining: false, translateTo: ['zh'],
    })
  }
  if (url.pathname === '/settings') {
    return send(res, 200, { autoMinutes: false, translateTo: ['zh'] })
  }
  if (url.pathname === '/health') return send(res, 200, { ok: true, status: world.status })
  if (url.pathname === '/minutes') return send(res, 200, { dir: world.dir, minutes: null })
  if (url.pathname === '/translate/queue') {
    const pending = world.pending()
    return send(res, 200, {
      dir: world.dir,
      status: world.status,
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
    const body = JSON.parse(await readBody(req) || '{}')
    world.progress = { dir: body.dir, failed: Array.isArray(body.failed) ? body.failed : [] }
    return send(res, 200, { failed: world.progress.failed.length })
  }
  if (url.pathname === '/translations' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req) || '{}')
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
    return send(res, 200, { routes: 1 })
  }
  return send(res, 404, { error: 'not found' })
})
engine.on('upgrade', (req, socket) => socket.destroy())

const port = await new Promise(resolve => engine.listen(0, '127.0.0.1', () => resolve(engine.address().port)))

// —— Host copy: same code, test port, no engine child ——
const hostSource = readFileSync(join(ROOT, 'index.js'), 'utf8')
const patched = hostSource.replace('const PORT = 41871', `const PORT = ${port}`)
assert.notEqual(patched, hostSource, 'the test port patch must apply')
writeFileSync(join(hostDir, 'package.json'), JSON.stringify({ name: 'dsh-meeting-host-test', private: true, type: 'module' }, null, 2))
writeFileSync(join(hostDir, 'index.js'), patched)
symlinkSync(join(ROOT, 'node_modules'), join(hostDir, 'node_modules'), 'junction')

const poisoned = new Map()

const ctx = {
  disposers: [],
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') this.disposers.push(dispose)
  },
  tools: { register() {} },
  llm: {
    listProviders: () => [{ id: 'fake' }],
    listModels: async () => [{ id: 'fake-model', name: 'Fake' }],
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }] } }),
    stream(options) {
      const prompt = options.messages?.[0]?.content?.[0]?.text ?? ''
      const caption = world.captions.find(item => item.text && prompt.includes(item.text))
      if (caption) world.calls.push(prompt)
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

  // A. the plain backfill path
  const first = world.add('normal one')
  const second = world.add('normal two')
  await waitFor(() => world.translated(first.id) && world.translated(second.id), 20000, 'the batch to be stored')
  assert.ok(hostLog().includes(`translated ${first.id},${second.id} (backfill)`), 'the batch is logged once')

  // B. three unparsable replies must end in a logged, reported give-up
  const poison = world.add('POISON line')
  poisoned.set(poison.id, 3)
  await waitFor(() => hostLog().includes(`giving up on ${poison.id} after 3 attempts`), 45000, 'the give-up')
  await waitFor(() => world.failedIds().includes(poison.id), 5000, 'the failure report')
  const callsBefore = world.callsFor('POISON line')
  await sleep(2500)
  assert.equal(world.callsFor('POISON line'), callsBefore, 'a caption that was given up on is not retried')
  assert.equal(world.translated(poison.id), false)

  // C. a manual retry gets a fresh budget and finishes the caption
  poisoned.delete(poison.id)
  world.retry += 1
  await waitFor(() => world.translated(poison.id), 20000, 'the retried caption')
  await waitFor(() => world.failedIds().length === 0, 5000, 'the failure list to clear')
  assert.ok(hostLog().includes('translation retry budget reset (manual retry)'))

  // D. a translation the engine does not store is reported as a failure
  const dropped = world.add('drop line')
  world.drop.add(dropped.id)
  await waitFor(() => hostLog().includes(`giving up on ${dropped.id} after 3 attempts: the engine did not store it`), 45000, 'the dropped translation to fail')
  assert.ok(!hostLog().includes(`translated ${dropped.id}`), 'a dropped translation is never logged as translated')

  // E. a stalled stream times out and the queue keeps moving
  const hung = world.add('HANG line')
  await waitFor(() => hostLog().includes(`llm timeout after ${LLM_TIMEOUT_MS}ms`), 20000, 'the llm timeout')
  const after = world.add('after hang')
  await waitFor(() => world.translated(after.id), 20000, 'the caption behind the stalled call')
  assert.equal(world.translated(hung.id), false)

  console.log('translation loop: all assertions passed')
} catch (error) {
  failure = error
} finally {
  for (const dispose of ctx.disposers) {
    try { dispose() } catch {}
  }
  engine.close()
  try { rmSync(work, { recursive: true, force: true }) } catch {}
}
if (failure) {
  console.error('translation loop: FAILED')
  console.error(failure.message)
  process.exit(1)
}
process.exit(0)
