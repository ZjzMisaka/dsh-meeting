/**
 * The system-audio sidecar's own DSP checks.
 *
 * The sidecar is a compiled Windows binary, so this runs the binary that ships
 * rather than the source: a change to SystemAudio.cs that was never rebuilt fails
 * here, which is the one thing the C# tests cannot see from JavaScript.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const exe = join(dirname(fileURLToPath(import.meta.url)), '..', 'sidecar', 'SystemAudio.exe')
if (!existsSync(exe)) {
  console.log(`skip: no ${exe}`)
  process.exit(0)
}

const child = spawnSync(exe, ['--selftest'], { encoding: 'utf8' })
process.stdout.write(child.stdout ?? '')
process.stderr.write(child.stderr ?? '')
if (child.error) throw child.error
if (child.status !== 0) {
  console.error(`sidecar selftest failed (exit ${child.status})`)
  process.exit(1)
}
