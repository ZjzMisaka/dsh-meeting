/** Unit check for the Windows-to-macOS tarball executable-bit repair. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { fixPackModes } from './fix-pack-modes.mjs'

function header(name, size, mode, type = '0') {
  const block = Buffer.alloc(512)
  block.write(name, 0, 100, 'utf8')
  block.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii')
  block.write('0000000\0', 108, 8, 'ascii')
  block.write('0000000\0', 116, 8, 'ascii')
  block.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  block.write('00000000000\0', 136, 12, 'ascii')
  block.write('        ', 148, 8, 'ascii')
  block.write(type, 156, 1, 'ascii')
  block.write('ustar\0', 257, 6, 'ascii')
  block.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const byte of block) sum += byte
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return block
}

function entry(name, content, mode, type = '0') {
  const data = Buffer.from(content, 'utf8')
  return Buffer.concat([header(name, data.length, mode, type), data, Buffer.alloc((512 - (data.length % 512)) % 512)])
}

const tar = Buffer.concat([
  entry('package/sidecar/macos/Test.app/', '', 0o644, '5'),
  entry('package/sidecar/macos/Test.app/Contents/MacOS/Test', 'macho', 0o644),
  entry('package/sidecar/macos/Test.app/Contents/Info.plist', 'plist', 0o644),
  entry('package/sidecar/macos/macos-manifest.json', '{}', 0o644),
  entry('package/client.js', 'js', 0o644),
  Buffer.alloc(1024),
])

const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-pack-modes-'))
try {
  const file = join(dir, 'sample.tgz')
  writeFileSync(file, gzipSync(tar))
  assert.equal(fixPackModes(file), 2, 'directory + inner executable are the only repaired headers')
  const fixed = gunzipSync(readFileSync(file))

  const modes = new Map()
  let offset = 0
  while (offset + 512 <= fixed.length) {
    const block = fixed[offset]
    if (fixed.subarray(offset, offset + 512).every(byte => byte === 0)) break
    const nameEnd = fixed.indexOf(0, offset)
    const name = fixed.subarray(offset, nameEnd).toString('utf8')
    const mode = parseInt(
      fixed
        .subarray(offset + 100, offset + 108)
        .toString('ascii')
        .trim(),
      8,
    )
    // The rewritten checksum must match the standard unsigned-byte sum.
    let sum = 0
    for (let index = 0; index < 512; index++) {
      sum += index >= 148 && index < 156 ? 0x20 : fixed[offset + index]
    }
    assert.equal(
      parseInt(
        fixed
          .subarray(offset + 148, offset + 156)
          .toString('ascii')
          .trim(),
        8,
      ),
      sum,
      `checksum of ${name}`,
    )
    modes.set(name, mode)
    const size = parseInt(
      fixed
        .subarray(offset + 124, offset + 136)
        .toString('ascii')
        .trim(),
      8,
    )
    offset += 512 + Math.ceil(size / 512) * 512
  }
  assert.equal(modes.get('package/sidecar/macos/Test.app/'), 0o755)
  assert.equal(modes.get('package/sidecar/macos/Test.app/Contents/MacOS/Test'), 0o755)
  assert.equal(modes.get('package/sidecar/macos/Test.app/Contents/Info.plist'), 0o644)
  assert.equal(modes.get('package/sidecar/macos/macos-manifest.json'), 0o644)
  assert.equal(modes.get('package/client.js'), 0o644)
  console.log('pack mode repair: all checks passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
