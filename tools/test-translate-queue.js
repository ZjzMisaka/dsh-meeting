/**
 * Exercises the engine-side translation queue: what is pending, what the host is
 * told to translate, and how a give-up is reported back.
 *
 *   node tools/test-translate-queue.js
 *
 * Runs a throwaway engine in a temp directory; the real models and meetings are
 * never touched.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const STAMP = '20261210-120000'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

async function api(port, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, body === undefined
    ? undefined
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return response.json()
}

async function waitForHealth(port, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`engine exited early (${child.exitCode})`)
    try {
      const value = await api(port, '/health')
      if (value.ok) return
    } catch {}
    await sleep(100)
  }
  throw new Error('engine did not become healthy')
}

const captions = [
  { seq: 1, id: 's0001', t0: 0.5, t1: 3, text: '第一句', lang: 'zh' },
  { seq: 2, id: 's0002', t0: 4, t1: 6, text: 'Second line', lang: 'en' },
  { seq: 3, id: 's0003', t0: 7, t1: 9, text: '第三句', lang: 'zh' },
  { seq: 4, id: 's0004', t0: 10, t1: 12, text: 'Fourth line', lang: 'en' },
  { seq: 5, id: 's0005', t0: 13, t1: 15, text: '第五句', lang: 'zh' },
  { seq: 6, id: 's0006', t0: 16, t1: 17, text: '', lang: 'zh' },
  { seq: 7, id: 's0007', t0: 18, t1: 20, text: 'Seventh line', lang: 'en' },
]
// s0001, s0002, s0005 and s0007 are untranslated; s0006 has no text and is not
// translatable, so the queue skips it.
const pendingIds = ['s0001', 's0002', 's0005', 's0007']

const work = mkdtempSync(join(tmpdir(), 'dsh-meeting-queue-'))
const models = join(work, 'models')
const meetings = join(work, 'meetings')
const meeting = join(meetings, STAMP)
mkdirSync(models, { recursive: true })
mkdirSync(meeting, { recursive: true })
writeFileSync(join(work, 'settings.json'), JSON.stringify({
  translateTo: ['zh', 'en'],
  translateContext: 2,
  autoMinutes: false,
}, null, 2))
writeFileSync(join(meeting, 'transcript.jsonl'), captions.map(item => JSON.stringify(item)).join('\n') + '\n')
writeFileSync(join(meeting, 'translations.json'), JSON.stringify({
  s0003: { en: 'third' },
  s0004: { zh: '第四句' },
}, null, 2))

const port = await freePort()
const engine = spawn(process.execPath, [
  join(ROOT, 'engine', 'server.js'),
  '--models', models,
  '--root', meetings,
  '--port', String(port),
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })

let output = ''
engine.stdout.on('data', data => { output += data.toString() })
engine.stderr.on('data', data => { output += data.toString() })

const cleanup = () => {
  try { engine.kill() } catch {}
  try { rmSync(work, { recursive: true, force: true }) } catch {}
}

try {
  await waitForHealth(port, engine)

  const state = await api(port, '/state')
  assert.equal(state.dir, meeting, 'restored the newest meeting')
  assert.equal(state.captions.length, 7, 'all captions are in state')
  assert.deepEqual(state.translation.targets, ['zh', 'en'])
  assert.equal(state.translation.pending, 4, `pending counts every missing target (${JSON.stringify(state.translation)})`)
  assert.equal(state.translation.waiting, 4)
  assert.equal(state.translation.failed, 0)

  const queue = await api(port, '/translate/queue?limit=2&newest=2')
  assert.deepEqual(queue.captions.map(item => item.id), pendingIds, 'oldest batch plus the newest pending captions')
  assert.equal(queue.counts.pending, 4)
  assert.equal(queue.maxSeq, 7)
  const byId = new Map(queue.captions.map(item => [item.id, item]))
  assert.deepEqual(byId.get('s0002').missing, ['zh'], 'a missing target is computed per caption')
  assert.deepEqual(byId.get('s0001').missing, ['en'])
  assert.deepEqual(byId.get('s0007').context, ['Fourth line', '第五句'], 'context keeps the recorded order and skips empty text')

  const stored = await api(port, '/translations', { items: [{ id: 's0001', lang: 'en', text: 'First line' }] })
  assert.equal(stored.applied, 1)
  assert.deepEqual(stored.ids, ['s0001'], 'the caller learns which captions landed')
  let after = await api(port, '/state')
  assert.equal(after.translation.pending, 3, 'a stored translation leaves the queue')

  const unknown = await api(port, '/translations', { items: [{ id: 's9999', lang: 'en', text: 'nope' }] })
  assert.equal(unknown.applied, 0, 'an unknown caption is not counted as applied')
  assert.deepEqual(unknown.ids, [])

  const reported = await api(port, '/translate/progress', {
    dir: meeting,
    failed: [{ id: 's0002', langs: ['zh'], reason: 'model returned prose' }],
  })
  assert.equal(reported.failed, 1)
  after = await api(port, '/state')
  assert.equal(after.translation.failed, 1, 'a reported give-up shows up as failed')
  assert.equal(after.translation.waiting, 2, 'waiting excludes the failed caption')
  assert.equal(after.translation.pending, 3)
  assert.equal(after.translation.failedItems[0].reason, 'model returned prose')

  const retried = await api(port, '/translate/retry', {})
  assert.ok(retried.retry >= 1, 'retry token bumps')
  after = await api(port, '/state')
  assert.equal(after.translation.failed, 0, 'a retry clears the reported failures')
  assert.equal(after.translation.waiting, 3)
  const retriedQueue = await api(port, '/translate/queue?limit=10&newest=2')
  assert.equal(retriedQueue.retry, retried.retry, 'the queue carries the retry token')

  const foreign = await api(port, '/translate/progress', { dir: 'C:\\elsewhere', failed: [{ id: 's0001' }] })
  assert.equal(foreign.failed, 1)
  after = await api(port, '/state')
  assert.equal(after.translation.failed, 0, 'progress from another meeting is ignored')

  console.log('engine translation queue: all assertions passed')
} catch (error) {
  console.error('engine translation queue: FAILED')
  console.error(error.message)
  if (output.trim()) console.error(output.trim().split('\n').slice(-20).join('\n'))
  cleanup()
  process.exit(1)
}
cleanup()
