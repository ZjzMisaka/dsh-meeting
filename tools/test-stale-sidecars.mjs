/**
 * The stale-sidecar sweep must spare the engine that runs it.
 *
 * On macOS the sweep matches `ps` lines that name a helper executable and the
 * engine's own port. The engine's command line does both — the host passes the
 * helper paths as `--overlay` and `--system-audio` beside `--port` — so without
 * the pid exclusion the engine SIGTERM'd itself on start-up, before it had a
 * handler, and died with no code and no output. That is how a fresh install
 * never got an engine at all.
 *
 *   node tools/test-stale-sidecars.mjs
 */
import assert from 'node:assert/strict'
import { isStaleSidecarCommand } from '../engine/sidecars.js'

const PORT = 41871
const PLUGIN = '/Users/someone/Playground/Meeting/dsh-meeting'
const ENGINE =
  `/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness ${PLUGIN}/engine/server.js ` +
  `--models /m --root /r --port ${PORT} ` +
  `--overlay ${PLUGIN}/sidecar/macos/MeetingOverlay.app/Contents/MacOS/MeetingOverlay ` +
  `--system-audio ${PLUGIN}/sidecar/macos/SystemAudio.app/Contents/MacOS/SystemAudio ` +
  '--data /d --host-modules /h'
const OVERLAY = `${PLUGIN}/sidecar/macos/MeetingOverlay.app/Contents/MacOS/MeetingOverlay --engine-port ${PORT} --token t`
const SYSTEM_AUDIO = `${PLUGIN}/sidecar/macos/SystemAudio.app/Contents/MacOS/SystemAudio --engine-port ${PORT} --token t`

// The engine's line matches both patterns, which is the trap; only its pid saves it.
assert.equal(isStaleSidecarCommand(ENGINE, PORT, 4242, 4242), false, 'the engine never sweeps itself')
assert.equal(isStaleSidecarCommand(ENGINE, PORT, 4242, 7), true, 'the same line under another pid is still matched')

// Helpers left behind for this port are swept, bundle path or inner binary.
assert.equal(isStaleSidecarCommand(OVERLAY, PORT, 11, 4242), true)
assert.equal(isStaleSidecarCommand(SYSTEM_AUDIO, PORT, 12, 4242), true)
assert.equal(isStaleSidecarCommand(`/bin/sh -c exec ./MeetingOverlay --port ${PORT}`, PORT, 13, 4242), true)

// A helper on another port belongs to another engine and is left alone.
assert.equal(
  isStaleSidecarCommand(OVERLAY.replace(`--engine-port ${PORT}`, '--engine-port 43000'), PORT, 14, 4242),
  false,
)
// A port that merely starts with ours is not ours.
assert.equal(
  isStaleSidecarCommand(OVERLAY.replace(`--engine-port ${PORT}`, `--engine-port ${PORT}0`), PORT, 15, 4242),
  false,
)

// Anything that is not a helper is left alone, even on our port.
assert.equal(isStaleSidecarCommand(`node server.js --port ${PORT}`, PORT, 16, 4242), false)
assert.equal(
  isStaleSidecarCommand(`${PLUGIN}/sidecar/macos/MeetingOverlay.swift --port ${PORT}`, PORT, 17, 4242),
  false,
)
// A pid of 0 means "unknown" and is never treated as the engine.
assert.equal(isStaleSidecarCommand(OVERLAY, PORT, 0, 0), true)

console.log('stale sidecar sweep: all checks passed')
