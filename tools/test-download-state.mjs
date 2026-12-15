/** Model-download job state projected into `/state`. */
import assert from 'node:assert/strict'
import { createDownloadService } from '../engine/download-state.js'

const service = createDownloadService()
assert.equal(service.view(), null)
assert.equal(service.isActive(), false)

service.begin()
assert.equal(service.isActive(), true)
assert.deepEqual(service.view(), { active: true, label: '准备中', received: 0, total: 0 })
assert.equal(service.begin(), false, 'a second job cannot start while one is active')
assert.deepEqual(service.view(), { active: true, label: '准备中', received: 0, total: 0 })

service.progress({ label: '语音识别', received: 1024, total: 4096 })
assert.deepEqual(service.view(), { active: true, label: '语音识别', received: 1024, total: 4096 })
service.complete()
assert.equal(service.isActive(), false)
assert.deepEqual(service.view(), { active: false, label: '完成', received: 0, total: 0, done: true })
assert.equal(service.begin(), true, 'a completed job releases the busy flag')
assert.equal(service.isActive(), true)

service.fail('network down')
assert.equal(service.isActive(), false)
assert.deepEqual(service.view(), { active: false, label: 'network down', received: 0, total: 0, failed: true })
assert.equal(service.begin(), true)
assert.equal(service.isActive(), true)

const another = createDownloadService()
assert.equal(another.view(), null)
assert.equal(another.isActive(), false, 'independent runtime download state')

console.log('model download service state: busy, progress, completion and failure passed')
