/**
 * Replace a small JSON/text file without exposing a half-written document.
 *
 * The temporary name is unique per writer, so two callers that accidentally race
 * cannot truncate each other's temporary data. Callers still own the read/merge
 * side of a read-modify-write; this helper only makes the final replacement safe.
 */
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export function writeFileAtomic(path, text) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(temporary, 'w')
    writeSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, path)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
    rmSync(temporary, { force: true })
  }
}
