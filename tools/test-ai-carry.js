/** AI correction carry-over across re-cut boundary and text changes (no model). */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { carryAiCorrections, projectAiCorrections } from '../engine/lib/ai-carry.js'
import { applyAiCorrections } from '../engine/lib/ai-correction.js'
import { MEETING_FILES } from '../lib/contracts.js'

const cap = (id, t0, t1, text, source) => ({ id, t0, t1, text, ...(source ? { source } : {}) })
const item = (text, model = 'vendor|model', at = 123) => ({ text, model, signature: 'sig', at })
const project = (oldCaptions, corrections, newCaptions) =>
  projectAiCorrections(oldCaptions, { version: 1, corrections }, newCaptions)

// One line survives new timing and trailing punctuation, with a new caption id.
{
  const out = project([cap('s0001', 0, 3, '下面测试悬界芯片')], { s0001: item('下面测试玄戒芯片') }, [
    cap('s0042', 0.1, 3.1, '下面测试悬界芯片。'),
  ])
  assert.deepEqual(out.corrections.s0042, {
    text: '下面测试玄戒芯片。',
    model: 'vendor|model',
    signature: 'sig',
    at: 123,
    carriedFrom: ['s0001'],
  })
  assert.deepEqual(out.stats, { source: 1, carried: 1, missed: 0 })
}

// One corrected old line split into two: the edit follows the words it fixes.
{
  const out = project(
    [cap('s0001', 0, 6, '今天讨论悬界芯片以及预算安排')],
    { s0001: item('今天讨论玄戒芯片以及预算安排') },
    [cap('s0101', 0, 3, '今天讨论悬界芯片'), cap('s0102', 3, 6, '以及预算安排')],
  )
  assert.equal(out.corrections.s0101.text, '今天讨论玄戒芯片')
  assert.equal(out.corrections.s0102, undefined, 'the half without the corrected words is left raw')
  assert.equal(out.stats.carried, 1)
}

// Two corrected old lines merged into one new line: both edits are applied in order.
{
  const out = project(
    [cap('s0001', 0, 2, '先看悬界芯片'), cap('s0002', 2, 4, '再讨论预算')],
    { s0001: item('先看玄戒芯片'), s0002: item('再讨论项目预算') },
    [cap('s0201', 0, 4, '先看悬界芯片再讨论预算')],
  )
  assert.equal(out.corrections.s0201.text, '先看玄戒芯片再讨论项目预算')
  assert.deepEqual(out.corrections.s0201.carriedFrom, ['s0001', 's0002'])
}

// A deletion and an insertion at the head/tail follow aligned anchor tokens.
{
  const deleted = project([cap('s0001', 0, 2, '我们啊要测试')], { s0001: item('我们要测试') }, [
    cap('s0301', 0.1, 2.1, '我们啊要测试。'),
  ])
  assert.equal(deleted.corrections.s0301.text, '我们要测试。')

  const inserted = project([cap('s0002', 0, 2, '今天开会')], { s0002: item('嗯今天开会') }, [
    cap('s0302', 0, 2, '早上好今天开会'),
  ])
  assert.equal(inserted.corrections.s0302.text, '早上好嗯今天开会')
}

// A head insertion cannot be duplicated into the second half of a split.
{
  const out = project([cap('s0001', 0, 6, '今天开会讨论项目')], { s0001: item('嗯今天开会讨论项目') }, [
    cap('s0311', 0, 2, '今天开会'),
    cap('s0312', 2, 6, '讨论项目'),
  ])
  assert.equal(out.corrections.s0311.text, '嗯今天开会')
  assert.equal(out.corrections.s0312, undefined)
}

// No invented revision when the raw re-cut already uses the corrected wording,
// when it is unrelated, or when the original correction did not change anything.
{
  const already = project([cap('s0001', 0, 2, '悬界芯片')], { s0001: item('玄戒芯片') }, [
    cap('s0401', 0, 2, '玄戒芯片'),
  ])
  assert.deepEqual(already.corrections, {})

  const unrelated = project([cap('s0001', 0, 2, '悬界芯片')], { s0001: item('玄戒芯片') }, [
    cap('s0401', 0, 2, '股票市场'),
  ])
  assert.deepEqual(unrelated.corrections, {})

  const noop = project([cap('s0001', 0, 2, '原样')], { s0001: item('原样') }, [cap('s0401', 0, 2, '原样')])
  assert.deepEqual(noop.stats, { source: 0, carried: 0, missed: 0 })
}

// A timing-neighbouring line on the other capture track never lends its edit.
{
  const out = project([cap('s0001', 0, 2, '悬界芯片', 'mic')], { s0001: item('玄戒芯片') }, [
    cap('s0501', 0, 2, '悬界芯片', 'remote'),
  ])
  assert.deepEqual(out.corrections, {})
}

// File bridge: original sidecar is read-only; projected revisions land in target,
// and the ordinary reader applies them to the new raw transcript.
{
  const root = mkdtempSync(join(tmpdir(), 'dsh-ai-carry-'))
  try {
    const sourceDir = join(root, 'source')
    const targetDir = join(root, 'target')
    mkdirSync(sourceDir)
    mkdirSync(targetDir)
    const sourceDocument = { version: 1, corrections: { s0001: item('玄戒芯片') } }
    const sourceText = JSON.stringify(sourceDocument, null, 2)
    writeFileSync(join(sourceDir, MEETING_FILES.aiCorrections), sourceText)
    const oldCaptions = [cap('s0001', 0, 2, '悬界芯片')]
    const newCaptions = [cap('s0901', 0, 2, '悬界芯片')]
    const stats = carryAiCorrections({
      sourceDir,
      targetDir,
      sourceCaptions: oldCaptions,
      targetCaptions: newCaptions,
    })
    assert.deepEqual(stats, { source: 1, carried: 1, missed: 0 })
    assert.equal(readFileSync(join(sourceDir, MEETING_FILES.aiCorrections), 'utf8'), sourceText)
    applyAiCorrections(targetDir, newCaptions)
    assert.equal(newCaptions[0].ai.text, '玄戒芯片')
    assert.equal(newCaptions[0].ai.changed, true)
    assert.equal(newCaptions[0].text, '悬界芯片', 'raw re-cut text remains untouched')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log('AI correction carry-over: ids, splits, merges, insertion anchors and file bridge pass')
