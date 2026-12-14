/** Unit checks for the macOS host wiring, version gates and sidecar contract. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { macOSAtLeast, parseMacOSVersion, sidecarPaths } from '../lib/platform.js'
import { recutSupported } from '../engine/lib/ort-runtime.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureRoot = '/plugin'

// Windows keeps the existing WPF binaries. macOS gets the app bundle paths.
const win = sidecarPaths(fixtureRoot, 'win32')
assert.equal(win.overlay, join(fixtureRoot, 'sidecar', 'MeetingOverlay.exe'))
assert.equal(win.systemAudio, join(fixtureRoot, 'sidecar', 'SystemAudio.exe'))
const mac = sidecarPaths(fixtureRoot, 'darwin')
assert.equal(
  mac.overlay,
  join(fixtureRoot, 'sidecar', 'macos', 'MeetingOverlay.app', 'Contents', 'MacOS', 'MeetingOverlay'),
)
assert.equal(mac.systemAudio, join(fixtureRoot, 'sidecar', 'macos', 'SystemAudio.app'))

assert.deepEqual(parseMacOSVersion('14.2'), [14, 2])
assert.deepEqual(parseMacOSVersion('15.1.1'), [15, 1])
assert.equal(parseMacOSVersion('nonsense'), null)
assert.equal(macOSAtLeast('14.2'), true)
assert.equal(macOSAtLeast('14.2.1'), true)
assert.equal(macOSAtLeast('14.10'), true, 'minor versions compare numerically, not as strings')
assert.equal(macOSAtLeast('15.0'), true)
assert.equal(macOSAtLeast('14.1.9'), false)
assert.equal(macOSAtLeast('13.7'), false)
assert.equal(macOSAtLeast(''), false)

// The onnxruntime-node release carried by the plugin has no darwin/x64 binding.
assert.equal(recutSupported('darwin', 'arm64'), true)
assert.equal(recutSupported('darwin', 'x64'), false)
assert.equal(recutSupported('win32', 'x64'), true)

// The two helpers must keep the protocol and arguments the engine passes today.
const overlay = readFileSync(join(ROOT, 'sidecar', 'macos', 'MeetingOverlay', 'MeetingOverlay.swift'), 'utf8')
for (const flag of ['--port', '--token', '--scale', '--drag', '--lines', '/ingest', '/captions']) {
  assert.ok(overlay.includes(flag), `the macOS overlay must understand ${flag}`)
}
const audio = readFileSync(join(ROOT, 'sidecar', 'macos', 'SystemAudio', 'SystemAudio.swift'), 'utf8')
for (const term of [
  'AudioHardwareCreateProcessTap',
  'kAudioTapPropertyFormat',
  '--engine-port',
  '--pid-file',
  '/state',
]) {
  assert.ok(audio.includes(term), `the macOS system-audio helper must use ${term}`)
}
const audioPlist = readFileSync(join(ROOT, 'sidecar', 'macos', 'SystemAudio', 'Info.plist'), 'utf8')
assert.ok(audioPlist.includes('NSAudioCaptureUsageDescription'), 'Core Audio taps need a usage description')
assert.ok(audioPlist.includes('<string>14.2</string>'), 'the system-audio helper is a macOS 14.2+ feature')
const overlayPlist = readFileSync(join(ROOT, 'sidecar', 'macos', 'MeetingOverlay', 'Info.plist'), 'utf8')
assert.ok(overlayPlist.includes('LSUIElement'), 'the overlay must not show a Dock icon')
assert.ok(overlayPlist.includes('NSAllowsLocalNetworking'), 'the overlay talks cleartext to loopback')
const releaseScript = readFileSync(join(ROOT, 'tools', 'release.ps1'), 'utf8')
assert.ok(
  !releaseScript.includes('Remove-Item -Recurse -Force $macDir'),
  'releasing macOS sidecars must keep the Swift sources needed by the next build',
)

console.log('macOS platform contract: all checks passed')
