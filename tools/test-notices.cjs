/**
 * Browser-free check for the notice policy in client.js.
 *
 * The block between its `── notices ──` markers decides how long each kind of
 * message stays on screen. What it must guarantee: success and info fade after
 * their window, warnings linger longer, progress and confirmations never expire,
 * and an error stays until it is dismissed or its condition changes.
 *
 *   node tools/test-notices.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const match = source.match(/\/\/ ── notices ──[^\n]*\n([\s\S]*?)\/\/ ── \/notices ──/)
if (!match) throw new Error('notices block not found in client.js')
const policy = new Function(`${match[1]}\nreturn { NOTICE_TTL, noticeTtl, noticeExpired, noticeSignature }`)()

const { NOTICE_TTL, noticeTtl, noticeExpired, noticeSignature } = policy

// The lifetimes are the contract; changing a number must be a deliberate edit.
assert.equal(NOTICE_TTL.progress, 0, 'progress lives until its job ends')
assert.equal(NOTICE_TTL.success, 5000, 'success fades after five seconds')
assert.equal(NOTICE_TTL.info, 8000, 'info fades after eight seconds')
assert.equal(NOTICE_TTL.warning, 12000, 'a warning gets twelve seconds')
assert.equal(NOTICE_TTL.error, 0, 'an error stays until dismissed or changed')
assert.equal(NOTICE_TTL.confirm, 0, 'a confirmation waits for an answer')

// An explicit ttl wins over the tone's default.
assert.equal(noticeTtl({ tone: 'info', ttl: 1234 }), 1234)
assert.equal(noticeTtl({ tone: 'error' }), 0)
assert.equal(noticeTtl({ tone: 'warning' }), 12000)

// Expiry is a lower bound: a notice is hidden at its ttl, not one tick earlier.
const startedAt = 1000
assert.equal(noticeExpired({ tone: 'success' }, startedAt, startedAt + 4999), false)
assert.equal(noticeExpired({ tone: 'success' }, startedAt, startedAt + 5000), true)
assert.equal(noticeExpired({ tone: 'info' }, startedAt, startedAt + 8000), true)
assert.equal(noticeExpired({ tone: 'warning' }, startedAt, startedAt + 11999), false)
assert.equal(noticeExpired({ tone: 'warning' }, startedAt, startedAt + 12000), true)

// Sticky tones never expire on time alone.
for (const tone of ['progress', 'error', 'confirm']) {
  assert.equal(noticeExpired({ tone }, 0, Number.MAX_SAFE_INTEGER), false, `${tone} must not time out`)
}

// A condition notice keeps its identity until the condition changes; an event
// notice carries a serial so repeating the same text shows it again.
assert.equal(noticeSignature({ tone: 'info', text: 'same', signature: 'sig-1' }), 'sig-1')
assert.equal(noticeSignature({ tone: 'info', text: 'same' }), 'info:same')
assert.notEqual(noticeSignature({ tone: 'info', text: 'a' }), noticeSignature({ tone: 'warning', text: 'a' }))

console.log('notice policy: all assertions passed')
