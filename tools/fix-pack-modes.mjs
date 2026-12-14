/**
 * Restore executable bits in the npm tarball for the macOS sidecars.
 *
 * `pnpm pack` run on Windows writes every tar entry as 0644 (the Windows file
 * system has no executable bit), and pnpm ignores the git index mode. Installing
 * that tarball on macOS would leave both .app executables non-executable. This
 * rewrites only the tar headers inside the already-packed .tgz: directory entries
 * under package/sidecar/macos get 0755 and the files under
 * <name>.app/Contents/MacOS/ get 0755. All other entries stay byte-for-byte the
 * same apart from the gzip stream itself.
 *
 * Usage: node tools/fix-pack-modes.mjs <file.tgz>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

const MAC_ROOT = 'package/sidecar/macos/'

function cString(header, start, length) {
  const slice = header.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
}

function octal(header, start, length) {
  const text = cString(header, start, length).trim()
  return text ? parseInt(text, 8) : 0
}

function writeHeaderMode(header, mode) {
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii')
}

function writeChecksum(header) {
  let sum = 0
  for (let index = 0; index < 512; index++) sum += index >= 148 && index < 156 ? 0x20 : header[index]
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
}

/**
 * @param {string} tgzPath
 * @returns {number} how many tar headers were changed
 */
export function fixPackModes(tgzPath) {
  const archive = gunzipSync(readFileSync(tgzPath))
  let changed = 0
  let offset = 0
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const name = cString(header, 0, 100)
    const prefix = cString(header, 345, 155)
    const fullName = prefix ? `${prefix}/${name}` : name
    const size = octal(header, 124, 12)
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const dataStart = offset + 512
    const next = dataStart + Math.ceil(size / 512) * 512

    if (fullName.startsWith(MAC_ROOT) && (type === '0' || type === '5')) {
      const directory = type === '5' || fullName.endsWith('/')
      const executable = fullName.includes('.app/Contents/MacOS/')
      if (directory || executable) {
        writeHeaderMode(header, 0o755)
        writeChecksum(header)
        changed += 1
      }
    }
    offset = next
  }
  if (changed > 0) writeFileSync(tgzPath, gzipSync(archive))
  return changed
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const tgz = process.argv[2]
  if (!tgz) {
    console.error('usage: node tools/fix-pack-modes.mjs <file.tgz>')
    process.exit(2)
  }
  const changed = fixPackModes(tgz)
  console.log(`[fix-pack-modes] executable modes set on ${changed} tar header(s) in ${tgz}`)
  if (changed === 0) console.warn('[fix-pack-modes] no macOS sidecar entries found in the tarball')
}
