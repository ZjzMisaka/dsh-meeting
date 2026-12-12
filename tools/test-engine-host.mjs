/**
 * The host-to-engine contract: the engine is started the way the plugin starts
 * it, not the way a test finds convenient.
 *
 * Checks that the spawn arguments in `host/engine-process.js` actually boot the
 * engine, that `DSH_MEETING_DATA` is honoured, and that the engine the host gets
 * is the one answering on the expected port.
 *
 *   node tools/test-engine-host.mjs
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEngineProcess } from '../host/engine-process.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 41997
const BASE = `http://127.0.0.1:${PORT}`
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-meeting-host-'))
const models = join(sandbox, 'models')
const meetings = join(sandbox, 'meetings')
const data = join(sandbox, 'data')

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
})

try {
  engine.start()
  check('the engine the host spawns answers /health', await waitForHealth(), `port=${PORT}`)
  check(
    'it names the data directory it was given',
    engineLog.some(line => line.includes(`data=${data}`)),
  )

  const patched = await fetch(`${BASE}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedSpeakers: 4 }),
  })
  check('PATCH /settings answers 200', patched.status === 200, `status=${patched.status}`)
  const settingsFile = join(data, 'settings.json')
  check('settings.json landed under DSH_MEETING_DATA', existsSync(settingsFile), settingsFile)
  if (existsSync(settingsFile)) {
    check('the patch is what was written', JSON.parse(readFileSync(settingsFile, 'utf8')).expectedSpeakers === 4)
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
    const state = await (await fetch(`${BASE}/state`)).json()
    check(
      'the patched setting survived the restart',
      state.expectedSpeakers === 4,
      `expectedSpeakers=${state.expectedSpeakers}`,
    )
  }
} finally {
  engine.stop()
  rmSync(sandbox, { recursive: true, force: true })
  delete process.env.DSH_MEETING_DATA
  console.log(failed === 0 ? '\nhost-to-engine contract passed' : `\n${failed} check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}
