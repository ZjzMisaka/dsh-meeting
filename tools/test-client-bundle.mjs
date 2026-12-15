/**
 * The DSH loader consumes the built root client.js. Its source lives under
 * src/client.js; fail if the committed bundle is stale or contains unresolved
 * module syntax from the new source split.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClient } from '../scripts/build-client.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const checkedIn = readFileSync(join(ROOT, 'client.js'), 'utf8')
const { code } = await buildClient({ write: false })

assert.equal(checkedIn, code, 'client.js must be rebuilt from src/client.js (run pnpm build:client)')
assert.match(code, /window\.__ModuleLoader__\.load\(/)
assert.doesNotMatch(code, /^\s*import\s/m, 'the loader expects a self-contained browser bundle')
assert.doesNotMatch(code, /^\s*export\s/m, 'the loader expects a self-contained browser bundle')

console.log('client bundle: root client.js matches its source modules')
