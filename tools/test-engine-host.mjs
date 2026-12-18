/**
 * The host-to-engine contract: the engine is started the way the plugin starts
 * it, not the way a test finds convenient.
 *
 * Checks that the spawn arguments in `host/engine-process.js` actually boot the
 * engine, that the resolved data and cache roots are the ones the engine uses,
 * and that the engine the host gets is the one answering on the expected port.
 *
 *   node tools/test-engine-host.mjs
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEngineProcess } from '../host/engine-process.js'
import { SETTINGS_VERSION } from '../engine/settings-store.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 41997
const BASE = `http://127.0.0.1:${PORT}`
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-host-'))
const models = join(sandbox, 'models')
const meetings = join(sandbox, 'meetings')
const data = join(sandbox, 'data')
const cache = join(sandbox, 'cache')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failed++
}

const waitForHealth = async () => {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(`${BASE}/health`)
      if (response.ok) return true
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return false
}

const engineLog = []
const engine = createEngineProcess({
  root: ROOT,
  enginePath: join(ROOT, 'engine', 'server.js'),
  models,
  meetings,
  dataRoot: data,
  cacheRoot: cache,
  overlay: join(ROOT, 'sidecar', 'MeetingOverlay.exe'),
  systemAudio: join(ROOT, 'sidecar', 'SystemAudio.exe'),
  port: PORT,
  writeLog: line => engineLog.push(line),
})
const auth = { authorization: `Bearer ${engine.token}` }

try {
  engine.start()
  check('the engine the host spawns answers /health', await waitForHealth(), `port=${PORT}`)
  check(
    'it names the data directory it was given',
    engineLog.some(line => line.includes(`data=${data}`)),
  )
  check(
    'it names the cache directory it was given',
    engineLog.some(line => line.includes(`cache=${cache}`)),
  )

  const patched = await fetch(`${BASE}/settings`, {
    method: 'PATCH',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedSpeakers: 4 }),
  })
  check('PATCH /settings answers 200', patched.status === 200, `status=${patched.status}`)
  const settingsFile = join(data, 'settings.json')
  check('settings.json landed under the data root', existsSync(settingsFile), settingsFile)
  if (existsSync(settingsFile)) {
    const saved = JSON.parse(readFileSync(settingsFile, 'utf8'))
    check('the patch is what was written', saved.expectedSpeakers === 4)
    check('settings.json carries the settings format version', saved.settingsVersion === SETTINGS_VERSION)
  }
  check('nothing was written beside the models', !existsSync(join(models, 'settings.json')))

  // The engine reads what it wrote: a restart on the same data root must see it.
  engine.stop()
  await new Promise(resolve => setTimeout(resolve, 400))
  engineLog.length = 0
  engine.start()
  const restarted = await waitForHealth()
  check('the engine restarts on the same port', restarted)
  if (restarted) {
    const state = await (await fetch(`${BASE}/state`, { headers: auth })).json()
    check(
      'the patched setting survived the restart',
      state.expectedSpeakers === 4,
      `expectedSpeakers=${state.expectedSpeakers}`,
    )
  }
} finally {
  engine.stop()
  rmSync(sandbox, { recursive: true, force: true })
  console.log(failed === 0 ? '\nhost-to-engine contract passed' : `\n${failed} check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}
