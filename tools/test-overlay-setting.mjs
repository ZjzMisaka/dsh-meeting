/**
 * The overlay visibility setting drives the sidecar lifecycle, and only that
 * lifecycle: a recording with the window switched off still runs normally.
 *
 *   node tools/test-overlay-setting.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { DEFAULT_SETTINGS, applySettingsPatch } from '../engine/settings-store.js'
import { createSidecars } from '../engine/sidecars.js'
import { settingsRoutes } from '../engine/routes/settings.js'

const overlayPath = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-overlay-setting-')), 'overlay.exe')
writeFileSync(overlayPath, '')

const spawned = []
const spawnProcess = (path, args) => {
  const child = new EventEmitter()
  child.killed = 0
  child.kill = () => {
    child.killed += 1
  }
  spawned.push({ path, args, child })
  return child
}

const state = { status: 'idle', dir: null }
const settings = { ...DEFAULT_SETTINGS }
const runtime = {
  port: 43123,
  token: 'overlay-test-token',
  state,
  settings,
  overlayPath,
  overlayProcess: null,
  overlayLineCount: () => 3,
  settingsStore: {
    patch: patch => applySettingsPatch(settings, patch),
    save: () => {},
  },
  translate: { retarget: () => {} },
}
runtime.sidecars = createSidecars(runtime, { spawnProcess })

const patchRoute = settingsRoutes.find(route => route.method === '*')
const patch = payload =>
  new Promise(resolve => {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))])
    req.headers = {}
    const res = {
      statusCode: 0,
      writeHead(code) {
        this.statusCode = code
      },
      end(text) {
        resolve({ status: this.statusCode, body: JSON.parse(text) })
      },
    }
    patchRoute.handler(runtime, req, res)
  })

// A fresh install records with the window on.
assert.equal(settings.overlayEnabled, true, 'the fresh-install default is on')
state.status = 'recording'
runtime.sidecars.ensureOverlay(true)
assert.equal(spawned.length, 1, 'a recording starts the overlay when the setting is on')
assert.ok(runtime.overlayProcess, 'the running sidecar is tracked')

// Switching the setting off mid-recording closes the window and does not reopen it.
assert.equal((await patch({ overlayEnabled: false })).status, 200)
assert.equal(settings.overlayEnabled, false)
assert.equal(spawned[0].child.killed, 1, 'turning the setting off kills the running overlay')
assert.equal(runtime.overlayProcess, null, 'the stopped overlay is forgotten')
runtime.sidecars.ensureOverlay(true)
assert.equal(spawned.length, 1, 'a disabled overlay is never respawned while recording')
assert.equal(state.status, 'recording', 'the meeting itself keeps recording')

// Switching it back on mid-recording brings the window back immediately.
assert.equal((await patch({ overlayEnabled: true })).status, 200)
assert.equal(spawned.length, 2, 'turning the setting on starts the overlay during a recording')
assert.equal(spawned[1].path, overlayPath)
assert.ok(spawned[1].args.includes('--port') && spawned[1].args.includes('--token'))

// Geometry changes while it is visible still restart the sidecar.
assert.equal((await patch({ overlayScale: 1.2 })).status, 200)
assert.equal(spawned[1].child.killed, 1, 'a geometry change kills the old overlay')
assert.equal(spawned.length, 3, 'a geometry change spawns the replacement')

// Idle toggles are persisted and take effect at the next meeting, not immediately.
state.status = 'idle'
assert.equal((await patch({ overlayEnabled: false })).status, 200)
assert.equal(spawned[2].child.killed, 1, 'turning the setting off after a meeting still closes it')
assert.equal(spawned.length, 3, 'no overlay is spawned while idle')
assert.equal((await patch({ overlayEnabled: true })).status, 200)
assert.equal(spawned.length, 3, 'enabling while idle waits for the next recording')
state.status = 'recording'
runtime.sidecars.ensureOverlay(true)
assert.equal(spawned.length, 4, 'the next recording honours the persisted opt-in')

console.log('overlay setting: all assertions passed')
