/**
 * The cross-meeting name book: suggestions for the speaker-rename menu.
 *
 * Nothing is joined automatically — a name here only pre-fills a suggestion, and
 * the file lives beside the models, not inside a meeting.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The book keeps the most recent names; older ones fall off the end. */
const MAX_NAMES = 100

/**
 * Read the book, keeping only usable entries.
 *
 * @param {string} models
 * @returns {string[]}
 */
export function loadNameBook(models) {
  try {
    const value = JSON.parse(readFileSync(join(models, '..', 'speakers.json'), 'utf8'))
    return Array.isArray(value) ? value.filter(name => typeof name === 'string') : []
  } catch {
    return []
  }
}

/**
 * Write the book, capped and space-indented.
 *
 * @param {string} models
 * @param {string[]} names
 */
export function saveNameBook(models, names) {
  writeFileSync(join(models, '..', 'speakers.json'), JSON.stringify(names.slice(0, MAX_NAMES), null, 2))
}

/**
 * Remember one name, most recent first, case-insensitively de-duplicated.
 *
 * @param {string} models
 * @param {string} name
 */
export function rememberName(models, name) {
  const clean = String(name ?? '').trim()
  if (!clean) return
  const names = loadNameBook(models).filter(existing => existing.toLowerCase() !== clean.toLowerCase())
  names.unshift(clean)
  saveNameBook(models, names)
}
