/**
 * Model-backed streaming check: the real Silero VAD draft and SenseVoice must
 * produce live provisional text while speech is in progress, then leave exactly
 * the final VAD segments as persisted captions (no previews in that list).
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createCapture } from '../engine/capture.js'
import { createRecognizer, createSegmenter } from '../engine/lib/asr.js'
import { captionId } from '../engine/lib/caption.js'
import { createPreviewDecoder } from '../engine/lib/preview-decoder.js'
import { createRuntimeState } from '../engine/runtime-state.js'
import { readWav } from '../engine/lib/wav.js'

const models = resolve(process.argv[2] ?? 'models')
const { samples } = readWav(join(process.cwd(), 'samples', 'zh.wav'))
const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-streaming-model-'))
let previewDecoder = null

try {
  const state = createRuntimeState()
  state.status = 'recording'
  state.dir = dir
  state.startedAt = Date.now()
  const events = []
  let now = 0
  previewDecoder = createPreviewDecoder({ models, language: 'auto', threads: 1 })
  let pendingPreviews = 0
  let lastPreview = null
  const trackedPreviewDecoder = {
    decode(samplesToDecode, decodeLanguage) {
      pendingPreviews += 1
      lastPreview = previewDecoder.decode(samplesToDecode, decodeLanguage)
      void lastPreview
        .finally(() => {
          pendingPreviews -= 1
        })
        .catch(() => {})
      return lastPreview
    },
    close() {
      previewDecoder?.close()
    },
  }
  const settlePreview = async () => {
    await new Promise(resolve => setImmediate(resolve))
    while (pendingPreviews > 0) {
      const pending = lastPreview
      try {
        await pending
      } catch {}
      await new Promise(resolve => setImmediate(resolve))
    }
    await new Promise(resolve => setImmediate(resolve))
  }
  const runtime = {
    root: dir,
    models,
    language: 'auto',
    settings: { minRms: 0, meetingLanguage: 'auto', streamingPreview: true },
    caps: { maxCaptions: 1000 },
    state,
    recognizer: createRecognizer({ models, language: 'auto' }),
    broadcast(message) {
      events.push(message)
    },
    voiceprints: {
      offerLive() {},
    },
  }
  const capture = createCapture(runtime, {
    now: () => now,
    partialIntervalMs: 300,
    createPreviewDecoder: () => trackedPreviewDecoder,
  })
  const segmenter = createSegmenter({ models })
  const chunk = 1600
  const seen = []
  for (let at = 0; at < samples.length; at += chunk) {
    for (const segment of segmenter.feed(samples.subarray(at, Math.min(samples.length, at + chunk)))) {
      capture.emit(segment)
    }
    now += 600
    const finalsBefore = state.captions.length
    capture.preview(segmenter)
    await settlePreview()
    assert.equal(state.captions.length, finalsBefore, 'a preview must never append a real caption')
    if (state.partials.length > 0) {
      const partial = state.partials.at(-1)
      assert.ok(partial.text.trim().length > 0)
      assert.ok(Number.isFinite(partial.t0) && Number.isFinite(partial.t1) && partial.t1 > partial.t0)
      if (seen.at(-1) !== partial.text) seen.push(partial.text)
    }
  }
  for (const segment of segmenter.flush()) capture.emit(segment)
  now += 600
  capture.preview(segmenter)
  await settlePreview()

  assert.ok(state.captions.length > 0, 'the sample produced final captions')
  assert.ok(seen.length >= 2, `the growing SenseVoice preview changed at least twice (saw ${JSON.stringify(seen)})`)
  assert.deepEqual(state.partials, [], 'no provisional line survives the last VAD final')
  assert.deepEqual(
    state.captions.map(caption => caption.seq),
    state.captions.map((_, index) => index + 1),
  )
  assert.deepEqual(
    state.captions.map(caption => caption.id),
    state.captions.map(caption => captionId(caption.seq)),
  )
  assert.ok(
    events.some(event => event.type === 'caption' && event.partial === true),
    'the overlay received provisional captions',
  )
  assert.ok(
    events.filter(event => event.type === 'caption' && event.partial !== true).length === state.captions.length,
    'one non-partial overlay caption was sent for each final caption',
  )
  const lines = readFileSync(join(dir, 'transcript.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, state.captions.length, 'only finals were persisted')
  assert.deepEqual(
    lines.map(line => JSON.parse(line).text),
    state.captions.map(caption => caption.text),
  )
  assert.ok(
    events.some(event => event.type === 'partial'),
    'the page was notified of preview updates',
  )

  // Draft retention itself can be disabled and enabled on the live VAD, so an
  // opt-out pays neither the ring buffer nor the preview copy.
  const toggleSegmenter = createSegmenter({ models, drafts: false })
  let disabledDraft = null
  for (let at = 0; at < 16000; at += 1600) {
    toggleSegmenter.feed(samples.subarray(at, Math.min(samples.length, at + 1600)))
    disabledDraft = disabledDraft ?? toggleSegmenter.draft()
  }
  assert.equal(disabledDraft, null, 'drafts:false never exposes a provisional window')
  toggleSegmenter.setDraftEnabled(true)
  let enabledDraft = null
  for (let at = 16000; at < samples.length && !enabledDraft; at += 1600) {
    toggleSegmenter.feed(samples.subarray(at, Math.min(samples.length, at + 1600)))
    enabledDraft = toggleSegmenter.draft()
  }
  assert.ok(enabledDraft, 'enabling draft retention mid-utterance yields the remaining window')
  toggleSegmenter.setDraftEnabled(false)
  assert.equal(toggleSegmenter.draft(), null, 'disabling draft retention immediately hides the window')

  console.log(`model streaming: ${state.captions.length} final captions, ${seen.length} preview steps`)
} finally {
  previewDecoder?.close()
  rmSync(dir, { recursive: true, force: true })
}
