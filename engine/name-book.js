/**
 * The cross-meeting name book: suggestions for the speaker-rename menu.
 *
 * Nothing is joined automatically — a name here only pre-fills a suggestion, and
 * the file lives in the data directory (`--data`), not inside a meeting and not
 * inside the plugin install.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The one file name this module owns; the directory comes from the runtime. */
const NAME_BOOK_FILE = 'speakers.json'

/** The book keeps the most recent names; older ones fall off the end. */
const MAX_NAMES = 100

/**
 * Read the book, keeping only usable entries.
 *
 * @param {string} dataRoot
 * @returns {string[]}
 */
export function loadNameBook(dataRoot) {
  try {
    const value = JSON.parse(readFileSync(join(dataRoot, NAME_BOOK_FILE), 'utf8'))
    return Array.isArray(value) ? value.filter(name => typeof name === 'string') : []
  } catch {
    return []
  }
}

/**
 * Write the book, capped and space-indented.
 *
 * @param {string} dataRoot
 * @param {string[]} names
 */
export function saveNameBook(dataRoot, names) {
  writeFileSync(join(dataRoot, NAME_BOOK_FILE), JSON.stringify(names.slice(0, MAX_NAMES), null, 2))
}

/**
 * Remember one name, most recent first, case-insensitively de-duplicated.
 *
 * @param {string} dataRoot
 * @param {string} name
 */
export function rememberName(dataRoot, name) {
  const clean = String(name ?? '').trim()
  if (!clean) return
  const names = loadNameBook(dataRoot).filter(existing => existing.toLowerCase() !== clean.toLowerCase())
  names.unshift(clean)
  saveNameBook(dataRoot, names)
}
