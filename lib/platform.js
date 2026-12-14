/** Platform-specific resource locations and OS-version helpers for the host half. */
import { join } from 'node:path'

/**
 * Where the two native sidecars live for a platform.
 *
 * Windows keeps the WPF binaries next to their C# sources; macOS ships signed
 * AppKit/Core Audio bundles under sidecar/macos. The overlay entry is the inner
 * executable (it is spawned directly); the system-audio entry is the .app bundle
 * (the engine launches it through LaunchServices for its own TCC identity).
 *
 * @param {string} root plugin root
 * @param {NodeJS.Platform} [platform]
 */
export function sidecarPaths(root, platform = process.platform) {
  if (platform === 'darwin') {
    return {
      overlay: join(root, 'sidecar', 'macos', 'MeetingOverlay.app', 'Contents', 'MacOS', 'MeetingOverlay'),
      systemAudio: join(root, 'sidecar', 'macos', 'SystemAudio.app'),
    }
  }
  return {
    overlay: join(root, 'sidecar', 'MeetingOverlay.exe'),
    systemAudio: join(root, 'sidecar', 'SystemAudio.exe'),
  }
}

/**
 * Parse `sw_vers -productVersion` ("14.2", "15.1.1") into [major, minor].
 * Returns null for an empty or malformed answer.
 *
 * @param {string} text
 * @returns {[number, number] | null}
 */
export function parseMacOSVersion(text) {
  const match = String(text ?? '')
    .trim()
    .match(/^(\d+)(?:\.(\d+))?/)
  if (!match) return null
  return [Number(match[1]), Number(match[2] ?? 0)]
}

/**
 * True when a macOS product version is at least major.minor.
 *
 * @param {string} text
 * @param {number} [major]
 * @param {number} [minor]
 */
export function macOSAtLeast(text, major = 14, minor = 2) {
  const version = parseMacOSVersion(text)
  if (!version) return false
  return version[0] > major || (version[0] === major && version[1] >= minor)
}

/**
 * Whether a macOS sidecar manifest proves its helper uses the authenticated
 * loopback handshake. Fail closed: a missing, non-numeric or outdated protocol
 * must never enable a helper that may still listen on every interface.
 *
 * @param {unknown} manifest
 * @param {number} [required]
 */
export function systemAudioProtocolSafe(manifest, required = 2) {
  const protocol = Number(manifest && typeof manifest === 'object' ? manifest.protocol : undefined)
  return Number.isFinite(protocol) && protocol >= required
}
