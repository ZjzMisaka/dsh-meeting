/** AI correction: pure diff/prompt contracts and the engine-side live queue/result guard. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diffText, normalizeRevisedText } from '../lib/ai-correction.js'
import { aiSettingsSignature, applyAiCorrections, saveAiCorrections } from '../engine/lib/ai-correction.js'
import { createTranslate } from '../engine/translate.js'
import { createRuntimeState } from '../engine/runtime-state.js'
import { buildCorrectionPrompt, parseCorrectionReply } from '../host/ai-correct.js'

// —— Diff: both sides reconstruct exactly, and a homophone shows as del + ins ——
{
  const before = '下面测试悬界芯片'
  const after = '下面测试玄戒芯片'
  const spans = diffText(before, after)
  assert.equal(
    spans
      .filter(span => span.op !== 'del')
      .map(span => span.text)
      .join(''),
    after,
  )
  assert.equal(
    spans
      .filter(span => span.op !== 'ins')
      .map(span => span.text)
      .join(''),
    before,
  )
  assert.ok(spans.some(span => span.op === 'del' && span.text.includes('悬')))
  assert.ok(spans.some(span => span.op === 'ins' && span.text.includes('玄')))
  assert.deepEqual(diffText('一模一样的句子', '一模一样的句子'), [{ op: 'eq', text: '一模一样的句子' }])
  const words = diffText('quarter error', 'quarters error')
  assert.equal(
    words
      .filter(span => span.op !== 'del')
      .map(span => span.text)
      .join(''),
    'quarters error',
  )
  assert.equal(normalizeRevisedText('  ', 'x'), null)
  assert.equal(normalizeRevisedText('x'.repeat(2000), 'x'), null)
  assert.equal(normalizeRevisedText('  revised  ', 'raw'), 'revised')
}

// —— Prompt and reply parser: custom instructions/context and strict language keys ——
{
  const prompt = buildCorrectionPrompt({
    text: '悬界芯片',
    targets: ['en'],
    context: ['上一句：测试芯片'],
    instructions: '统一写成“玄戒芯片”',
    lang: 'zh',
  })
  assert.ok(prompt.includes('统一写成“玄戒芯片”'))
  assert.ok(prompt.includes('上一句：测试芯片'))
  assert.ok(prompt.includes('"translations"'))
  assert.ok(prompt.includes('en (English)'))
  const reply = parseCorrectionReply(
    { text: ' 玄戒芯片 ', translations: { en: ' Xuanjie chip ', ja: 'ignored' } },
    '悬界芯片',
    ['en'],
  )
  assert.deepEqual(reply, { text: '玄戒芯片', translations: { en: 'Xuanjie chip' } })
  assert.deepEqual(parseCorrectionReply({ text: 'raw', translations: { en: 'raw' } }, 'raw', ['en']), {
    text: 'raw',
    translations: { en: 'raw' },
  })
  assert.deepEqual(parseCorrectionReply({ text: 'raw', translations: { fr: 'x' } }, 'raw', ['en']), {
    text: 'raw',
    translations: {},
  })
  assert.equal(parseCorrectionReply({ text: '' }, 'raw', []), null)
  assert.equal(parseCorrectionReply({ translations: { en: 'x' } }, 'raw', ['en']), null)
}

// —— Live queue and apply: raw stays intact, one combined reply stores both sides ——
const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-ai-'))
try {
  const dir = join(root, '20261217-120000')
  mkdirSync(dir)
  const state = createRuntimeState()
  state.dir = dir
  state.status = 'recording'
  const settings = {
    translateTo: ['en'],
    translateContext: 1,
    aiCorrect: false,
    aiCorrectModel: 'vendor|model',
    aiCorrectEffort: 'off',
    aiCorrectPrompt: '统一写成“玄戒芯片”',
  }
  const broadcasts = []
  const runtime = {
    root,
    state,
    settings,
    paginationLimit: () => 64,
    overlayLineCount: () => 3,
    broadcast: message => broadcasts.push(message),
  }
  const oldAt = Date.now() - 1000
  state.captions = [
    { id: 's0001', seq: 1, t0: 0, t1: 1, text: '旧字幕', lang: 'zh', at: oldAt, translations: { en: 'old line' } },
    {
      id: 's0002',
      seq: 2,
      t0: 1,
      t1: 2,
      text: '悬界芯片',
      lang: 'zh',
      at: oldAt + 1,
      translations: { en: 'stale raw translation' },
    },
  ]
  state.seq = 2
  const service = createTranslate(runtime)
  service.epoch.set('en', 0)
  settings.aiCorrect = true
  service.retarget(['en'], false)
  state.captions[1].at = Date.now() + 1
  const queue = service.autoQueue(new URL('http://127.0.0.1/translate/queue?limit=64&newest=8'), {})
  assert.equal(queue.aiCorrect, true)
  assert.equal(queue.aiCorrectModel, 'vendor|model')
  assert.equal(queue.aiSignature, aiSettingsSignature(settings))
  assert.deepEqual(
    queue.captions.map(item => item.id),
    ['s0002'],
    'lines spoken before enabling are skipped',
  )
  assert.deepEqual(queue.captions[0], {
    id: 's0002',
    seq: 2,
    lang: 'zh',
    text: '悬界芯片',
    rawText: '悬界芯片',
    missing: [],
    refresh: ['en'],
    correct: true,
    aiRev: 0,
    context: ['旧字幕'],
  })
  assert.deepEqual(
    queue.captions[0].refresh,
    ['en'],
    'a pending revision refreshes translations that already exist without turning them into missing work',
  )

  const signature = queue.aiSignature
  const wrong = service.applyAiResults({ dir, signature: 'wrong', items: [] })
  assert.equal(wrong.stale, true)
  assert.equal(wrong.applied, 0)
  assert.equal(service.applyAiResults({ dir: `${dir}-previous`, signature, items: [] }).stale, true)

  const applied = service.applyAiResults({
    dir,
    signature,
    model: 'vendor|model',
    items: [
      {
        id: 's0002',
        baseText: '悬界芯片',
        baseAiRevision: 0,
        text: '玄戒芯片',
        translations: { en: 'Xuanjie chip', ja: 'ignored' },
      },
    ],
  })
  assert.deepEqual(applied, { applied: 1, ids: ['s0002'], translations: 1, stale: false })
  const caption = state.captions[1]
  assert.equal(caption.text, '悬界芯片', 'raw ASR text is never overwritten')
  assert.equal(caption.ai.text, '玄戒芯片')
  assert.equal(caption.ai.changed, true)
  assert.equal(caption.ai.model, 'vendor|model')
  assert.equal(caption.ai.signature, signature)
  assert.equal(caption.aiRevision, 1)
  assert.equal(caption.translations.en, 'Xuanjie chip')
  assert.equal('ja' in caption.translations, false, 'a language no longer requested is not stored')
  assert.ok(caption.ai.diff.some(span => span.op === 'del'))
  assert.ok(caption.ai.diff.some(span => span.op === 'ins'))
  assert.equal(service.translationRevision(), 1)
  assert.ok(broadcasts.some(message => message.type === 'ai' && message.items[0].id === 's0002'))
  assert.equal(JSON.parse(readFileSync(join(dir, 'translations.json'), 'utf8')).s0002.en, 'Xuanjie chip')
  const saved = JSON.parse(readFileSync(join(dir, 'ai-corrections.json'), 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.corrections.s0002.text, '玄戒芯片')
  saveAiCorrections(dir, [])
  assert.equal(
    JSON.parse(readFileSync(join(dir, 'ai-corrections.json'), 'utf8')).corrections.s0002.text,
    '玄戒芯片',
    'writing the current in-memory window keeps revisions for older captions in the file',
  )

  const after = service.autoQueue(new URL('http://127.0.0.1/translate/queue?limit=64&newest=8'), {})
  assert.equal(after.captions.length, 0, 'a revised, translated line leaves the queue')
  const duplicate = service.applyAiResults({
    dir,
    signature,
    items: [{ id: 's0002', baseText: '悬界芯片', baseAiRevision: 0, text: '另一个结果' }],
  })
  assert.equal(duplicate.applied, 0, 'a late duplicate cannot overwrite the accepted revision')
  assert.equal(caption.ai.text, '玄戒芯片')

  const fresh = [{ id: 's0002', seq: 2, text: '悬界芯片', lang: 'zh', translations: {} }]
  applyAiCorrections(dir, fresh)
  assert.equal(fresh[0].text, '悬界芯片')
  assert.equal(fresh[0].ai.text, '玄戒芯片')
  assert.equal(fresh[0].aiRevision, 1)
  assert.ok(fresh[0].ai.diff.length > 0)

  settings.aiCorrect = false
  service.retarget(['en'], true)
  assert.equal(
    service.applyAiResults({
      dir,
      signature,
      items: [{ id: 's0002', baseText: '悬界芯片', baseAiRevision: 1, text: '迟到的旧响应' }],
    }).stale,
    true,
    'switching correction off rejects an answer still in flight',
  )
  assert.equal(caption.ai.text, '玄戒芯片')

  console.log('AI correction: diff, prompt validation, live queue and stale-result guards passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
