/**
 * Engine supervision: a crashed engine comes back on its own, a stopped one stays
 * down, and a supervised restart tells the host to publish the catalogue again.
 *
 * Drives `createEngineProcess` directly, on its own port and in a throwaway
 * sandbox, with the `onSpawn`/`onRestart` hooks standing in for the crash the host
 * cannot cause from inside. The catalogue latch is checked separately, against a
 * fake provider list, because it has no process of its own.
 *
 *   node tools/test-engine-restart.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEngineProcess } from '../host/engine-process.js'
import { createLlm } from '../host/llm.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 41996
const BASE = `http://127.0.0.1:${PORT}`
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-restart-'))
const models = join(sandbox, 'models')
const meetings = join(sandbox, 'meetings')
const data = join(sandbox, 'data')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

const healthy = async () => {
  try {
    return (await fetch(`${BASE}/health`)).ok
  } catch {
    return false
  }
}

const waitFor = async (predicate, timeoutMs) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true
    await sleep(100)
  }
  return false
}

/**
 * `resetRoutes()` only clears a latch; the guarantee is that the 5 s catalogue tick
 * publishes again afterwards. Both halves are asserted here: the latch suppresses a
 * repeat, and the real timer posts a second time once the latch is cleared.
 */
const checkRouteLatch = async () => {
  const posts = []
  const client = {
    request: async (path, options) => {
      posts.push({ path, body: options?.body })
      return { ok: true, json: async () => ({}) }
    },
  }
  const ctx = {
    llm: {
      listProviders: () => [{ id: 'fake' }],
      listModels: async () => [{ id: 'one', name: 'One' }, { id: 'two' }],
    },
  }
  const llm = createLlm({ ctx, client, lifecycle: { disposed: false }, log: () => {}, logThrottled: () => {} })
  const published = () => posts.filter(post => post.path === '/llm/routes').length

  await llm.publishRoutes()
  check('the first catalogue publish posts once', published() === 1, `posts=${published()}`)
  await llm.publishRoutes()
  check('the latch keeps a second call from re-posting', published() === 1, `posts=${published()}`)

  llm.resetRoutes()
  llm.start()
  const republished = await waitFor(() => published() === 2, 8000)
  llm.stop()
  check('after resetRoutes() the 5s tick publishes the catalogue again', republished, `posts=${published()}`)
}

const engineLog = []
/** Every child the supervisor spawns, oldest first. */
const spawned = []
/** Supervised restarts the supervisor reported, not first spawns or `stop()`. */
let restartCalls = 0
let current = null

process.env.DSH_MEETING_DATA = data
const engine = createEngineProcess({
  root: ROOT,
  enginePath: join(ROOT, 'engine', 'server.js'),
  models,
  meetings,
  overlay: join(ROOT, 'sidecar', 'MeetingOverlay.exe'),
  systemAudio: join(ROOT, 'sidecar', 'SystemAudio.exe'),
  port: PORT,
  writeLog: line => engineLog.push(line),
  onSpawn: child => {
    spawned.push(child)
    current = child
  },
  onRestart: () => {
    restartCalls += 1
  },
})

try {
  await checkRouteLatch()

  engine.start()
  check('the first engine answers /health', await waitFor(healthy, 20000))
  check('the first spawn does not report a restart', restartCalls === 0, `calls=${restartCalls}`)

  // A crash is not a stop: the supervisor has to bring the engine back by itself.
  current.kill()
  const recovered = await waitFor(async () => spawned.length >= 2 && (await healthy()), 25000)
  check('a crashed engine is restarted and answers /health again', recovered, `spawns=${spawned.length}`)
  check(
    'the restart is logged with its attempt number',
    engineLog.some(line => line.includes('restart #1 in 1000ms')),
  )
  check('the supervised restart reports exactly once', restartCalls === 1, `calls=${restartCalls}`)

  // After stop() the process is gone and nothing may bring it back. stop() kills the
  // child itself, so this also proves that exit is not mistaken for a crash.
  const beforeStop = spawned.length
  engine.stop()
  await sleep(2500)
  check('no restart after stop()', spawned.length === beforeStop, `spawns=${spawned.length}`)
  check('the port stays closed after stop()', !(await healthy()))
  check('stop() does not report a restart', restartCalls === 1, `calls=${restartCalls}`)

  // The race that matters: stop() while a restart is already armed must cancel it.
  engine.start()
  check('a stopped supervisor can be started again', await waitFor(healthy, 20000))
  check('a manual start does not report a restart', restartCalls === 1, `calls=${restartCalls}`)
  current.kill()
  // Give the exit handler time to arm the 1 s restart before the unload arrives.
  await sleep(150)
  const beforeCancel = spawned.length
  engine.stop()
  await sleep(2500)
  check('stop() cancels an armed restart', spawned.length === beforeCancel, `spawns=${spawned.length}`)
  check('the cancelled restart is never reported', restartCalls === 1, `calls=${restartCalls}`)
} finally {
  engine.stop()
  rmSync(sandbox, { recursive: true, force: true })
  delete process.env.DSH_MEETING_DATA
  console.log(failed === 0 ? '\nengine supervision passed' : `\n${failed} check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}
