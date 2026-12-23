/**
 * Streaming previews without loading a speech model.
 *
 * The capture service must: publish provisional lines separately from real
 * captions, send them to the overlay through the existing caption protocol
 * (same seq replaces, a final takes that seq), drop them when a segment is
 * rejected, and keep them out of captions/transcript so translation only sees
 * completed captions.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapture } from '../engine/capture.js'
import { createRuntimeState } from '../engine/runtime-state.js'
import { captionId } from '../engine/lib/caption.js'
import { captionRoutes } from '../engine/routes/captions.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-streaming-'))
try {
  const state = createRuntimeState()
  state.status = 'recording'
  state.dir = dir
  state.startedAt = Date.now()
  const events = []
  const calls = []
  let now = 0
  /** @type {{text: string, lang?: string|null}[]} */
  const replies = []
  const runtime = {
    root: dir,
    models: 'models',
    language: 'auto',
    settings: { minRms: 0, meetingLanguage: 'auto', streamingPreview: true },
    caps: { maxCaptions: 100 },
    state,
    recognizer: {
      transcribe(samples, lang) {
        calls.push({ stage: 'final', samples: samples.length, lang })
        return replies.shift() ?? { text: '', lang: null }
      },
    },
    broadcast(message) {
      events.push(message)
    },
    voiceprints: {
      offerLive() {},
    },
  }
  const capture = createCapture(runtime, {
    now: () => now,
    partialIntervalMs: 350,
    partialMinSeconds: 0.4,
    createPreviewDecoder: () => ({
      decode(samples, lang) {
        calls.push({ stage: 'preview', samples: samples.length, lang })
        return Promise.resolve(replies.shift() ?? { text: '', lang: null })
      },
      close() {},
    }),
  })
  const tone = length => Float32Array.from({ length }, (_, i) => Math.sin(i / 8) * 0.1)
  const segments = new Map()
  const segmenter = source => ({ draft: () => segments.get(source) ?? null })
  const settle = async () => {
    await Promise.resolve()
    await new Promise(resolve => setImmediate(resolve))
  }
  const previewCalls = () => calls.filter(call => call.stage === 'preview')
  const captionEvents = () => events.filter(event => event.type === 'caption')
  const overlayEvents = () => captionEvents().filter(event => event.partial === true)
  const finalEvents = () => captionEvents().filter(event => event.partial !== true)
  const catchup = () => {
    let body = ''
    captionRoutes[0].handler(
      { state, translate: { translationRevision: () => 0 } },
      { headers: {} },
      {
        writeHead() {},
        end(text) {
          body = text
        },
      },
      {},
      new URL('http://127.0.0.1/captions?since=0&rev=-1'),
    )
    return JSON.parse(body)
  }

  // 1. The first preview is provisional only: no caption, no seq increment, no transcript.
  segments.set('mic', { samples: tone(8000), t0: 0.2, t1: 0.7 })
  replies.push({ text: 'hello', lang: 'en' })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  assert.equal(previewCalls().length, 1)
  assert.deepEqual(state.captions, [], 'a preview never becomes a real caption')
  assert.equal(state.seq, 0, 'a preview never consumes a caption seq')
  assert.equal(state.partials.length, 1)
  assert.deepEqual(state.partials[0], {
    source: 'mic',
    t0: 0.2,
    t1: 0.7,
    text: 'hello',
    lang: 'en',
  })
  assert.equal(overlayEvents().at(-1).caption.seq, 1)
  assert.equal(overlayEvents().at(-1).caption.text, 'hello')
  assert.equal(overlayEvents().at(-1).partial, true)

  // 2. The cadence throttle suppresses a too-soon re-decode.
  now = 100
  segments.set('mic', { samples: tone(10000), t0: 0.2, t1: 0.8 })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  assert.equal(previewCalls().length, 1, 'a preview decoded again before its nextAt is skipped')

  // 3. The next preview replaces the same provisional line and its overlay row.
  now = 400
  replies.push({ text: 'hello world', lang: 'en' })
  segments.set('mic', { samples: tone(16000), t0: 0.2, t1: 1.2 })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  assert.equal(previewCalls().length, 2)
  assert.deepEqual(
    state.partials.map(item => item.text),
    ['hello world'],
  )
  assert.equal(overlayEvents().at(-1).caption.seq, 1, 'updates reuse the next caption seq')
  assert.equal(overlayEvents().at(-1).caption.text, 'hello world')
  // An overlay that reconnects mid-utterance catches up on the provisional row
  // as the synthetic next caption, without it becoming a persisted line.
  assert.deepEqual(
    catchup().captions.map(caption => ({
      seq: caption.seq,
      id: caption.id,
      text: caption.text,
      partial: caption.partial,
    })),
    [{ seq: 1, id: captionId(1), text: 'hello world', partial: true }],
  )

  // 4. No draft (between utterances/after a segment closed) clears the row.
  now = 900
  segments.set('mic', null)
  capture.preview(segmenter('mic'), 'mic')
  assert.deepEqual(state.partials, [])
  assert.equal(overlayEvents().at(-1).caption.text, '')
  assert.equal(overlayEvents().at(-1).caption.seq, 1)

  // 5. The final caption occupies the provisional seq; a late preview cannot replace it.
  now = 1000
  replies.push({ text: 'next', lang: 'en' })
  segments.set('mic', { samples: tone(8000), t0: 2, t1: 2.5 })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  now = 1100
  replies.push({ text: 'next final', lang: 'en' })
  assert.equal(capture.emit({ samples: tone(16000), t0: 2, t1: 3, source: 'mic' }), true)
  assert.equal(state.seq, 1)
  assert.deepEqual(
    state.captions.map(caption => [caption.seq, caption.id, caption.text]),
    [[1, captionId(1), 'next final']],
  )
  assert.deepEqual(state.partials, [])
  assert.equal(finalEvents().at(-1).caption.text, 'next final')
  assert.equal(finalEvents().at(-1).caption.seq, 1)
  assert.deepEqual(
    catchup().captions.map(caption => [caption.seq, caption.text, caption.partial]),
    [[1, 'next final', undefined]],
    'catch-up carries the final caption and no leftover provisional',
  )
  assert.match(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'), /"text":"next final"/)
  assert.doesNotMatch(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'), /next"/)

  // 6. Two speaking sources: one overlay row cannot show both, so the final takes
  //    the seq and the other draft is reissued at the new next seq.
  now = 2000
  replies.push({ text: 'mic draft', lang: 'en' })
  segments.set('mic', { samples: tone(8000), t0: 4, t1: 4.5 })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  now = 2400
  replies.push({ text: 'remote draft', lang: 'en' })
  segments.set('remote', { samples: tone(8000), t0: 4.1, t1: 4.6 })
  capture.preview(segmenter('remote'), 'remote')
  await settle()
  assert.deepEqual(
    state.partials.map(item => item.source),
    ['mic', 'remote'],
  )
  const beforeFinal = captionEvents().length
  now = 3000
  replies.push({ text: 'mic final', lang: 'en' })
  capture.emit({ samples: tone(16000), t0: 4, t1: 5, source: 'mic' })
  assert.deepEqual(
    state.partials.map(item => item.source),
    ['remote'],
  )
  const changed = captionEvents().slice(beforeFinal)
  assert.deepEqual(
    changed.map(event => [event.caption.seq, event.caption.text, event.partial]),
    [
      [2, 'mic final', undefined],
      [3, 'remote draft', true],
    ],
    'the final replaces row 2, then the other source is shown as provisional row 3',
  )
  now = 3400
  replies.push({ text: 'remote final', lang: 'en' })
  capture.emit({ samples: tone(16000), t0: 4.1, t1: 5.2, source: 'remote' })
  assert.equal(state.seq, 3)
  assert.deepEqual(state.partials, [])
  assert.deepEqual(
    state.captions.map(caption => caption.source),
    ['mic', 'mic', 'remote'],
  )

  // 7. A VAD false positive that the final noise gate rejects must remove its
  //    provisional line and must not consume a seq or write a transcript line.
  now = 5000
  replies.push({ text: 'is this noise', lang: 'en' })
  segments.set('mic', { samples: tone(8000), t0: 7, t1: 7.5 })
  capture.preview(segmenter('mic'), 'mic')
  await settle()
  assert.equal(state.partials.length, 1)
  now = 5100
  replies.push({ text: '', lang: null })
  capture.emit({ samples: tone(8000), t0: 7, t1: 7.5, source: 'mic' })
  assert.equal(state.seq, 3, 'a rejected final does not allocate a caption')
  assert.deepEqual(state.partials, [])
  assert.equal(overlayEvents().at(-1).caption.text, '', 'the stale provisional row is cleared')
  assert.equal(state.captions.length, 3)

  // 8. A preview still in flight is not awaited by final emission. If the final
  //    arrives first, the worker's late reply is ignored rather than reviving
  //    the provisional line or touching the finalized caption.
  const deferredState = createRuntimeState()
  deferredState.status = 'recording'
  deferredState.dir = dir
  deferredState.startedAt = Date.now()
  const deferredEvents = []
  const deferredSegments = new Map()
  let resolvePreview
  const deferredCapture = createCapture(
    {
      root: dir,
      models: 'models',
      language: 'auto',
      settings: { minRms: 0, meetingLanguage: 'auto', streamingPreview: true },
      caps: { maxCaptions: 100 },
      state: deferredState,
      recognizer: {
        transcribe() {
          return { text: 'final while preview pending', lang: 'en' }
        },
      },
      broadcast(message) {
        deferredEvents.push(message)
      },
      voiceprints: {
        offerLive() {},
      },
    },
    {
      now: () => 1000,
      partialIntervalMs: 350,
      createPreviewDecoder: () => ({
        decode() {
          return new Promise(resolve => {
            resolvePreview = resolve
          })
        },
        close() {},
      }),
    },
  )
  deferredSegments.set('mic', { samples: tone(8000), t0: 0, t1: 0.5 })
  deferredCapture.preview({ draft: () => deferredSegments.get('mic') }, 'mic')
  assert.equal(typeof resolvePreview, 'function', 'the preview worker request is in flight')
  assert.equal(
    deferredCapture.emit({ samples: tone(16000), t0: 0, t1: 1, source: 'mic' }),
    true,
    'final emission runs while the preview promise is still unresolved',
  )
  assert.equal(deferredState.captions.length, 1)
  assert.equal(deferredState.partials.length, 0)
  assert.equal(
    deferredEvents.filter(event => event.type === 'caption' && event.partial !== true).length,
    1,
    'the final caption is broadcast immediately',
  )
  resolvePreview({ text: 'stale preview', lang: 'en' })
  await settle()
  assert.equal(deferredState.partials.length, 0, 'a late preview reply after the final is ignored')
  assert.equal(deferredState.captions.length, 1)
  assert.equal(deferredState.captions[0].text, 'final while preview pending')
  assert.equal(
    deferredEvents.filter(event => event.type === 'partial').length,
    0,
    'the late stale reply broadcasts no provisional update',
  )

  // 9. The feature is explicit opt-in: off by default, no worker and no draft
  //    snapshot; enabling starts previews, disabling closes the worker and clears
  //    both the page state and the provisional overlay row.
  const optInState = createRuntimeState()
  optInState.status = 'recording'
  optInState.dir = dir
  optInState.startedAt = Date.now()
  const optInEvents = []
  const draftFlags = []
  let draftCalls = 0
  let draftEnabled = false
  let decoderClosed = 0
  let decoderCreates = 0
  let optInReply = { text: 'opt in preview', lang: 'en' }
  const optInSegments = new Map()
  const optInSegmenter = {
    draft() {
      draftCalls += 1
      return draftEnabled ? (optInSegments.get('mic') ?? null) : null
    },
    setDraftEnabled(enabled) {
      draftFlags.push(enabled)
      draftEnabled = enabled
    },
  }
  const optInRuntime = {
    root: dir,
    models: 'models',
    language: 'auto',
    settings: { minRms: 0, meetingLanguage: 'auto', streamingPreview: false },
    caps: { maxCaptions: 100 },
    state: optInState,
    segmenter: optInSegmenter,
    recognizer: {
      transcribe() {
        return { text: 'final is unaffected', lang: 'en' }
      },
    },
    broadcast(message) {
      optInEvents.push(message)
    },
    voiceprints: {
      offerLive() {},
    },
  }
  const optInCapture = createCapture(optInRuntime, {
    now: () => 10000,
    partialIntervalMs: 350,
    createPreviewDecoder: () => {
      decoderCreates += 1
      return {
        decode() {
          return Promise.resolve(optInReply)
        },
        close() {
          decoderClosed += 1
        },
      }
    },
  })
  optInSegments.set('mic', { samples: tone(8000), t0: 0, t1: 0.5 })
  optInCapture.preview(optInSegmenter, 'mic')
  await settle()
  assert.equal(decoderCreates, 0, 'the default-off switch never starts a preview worker')
  assert.equal(draftCalls, 0, 'the default-off switch never snapshots a VAD draft')
  assert.deepEqual(optInState.partials, [])
  assert.deepEqual(optInEvents, [])

  optInRuntime.settings.streamingPreview = true
  optInCapture.syncPreviewSetting()
  assert.deepEqual(draftFlags, [true], 'enabling turns on draft retention for the active VAD')
  optInCapture.preview(optInSegmenter, 'mic')
  await settle()
  assert.equal(decoderCreates, 1, 'enabling starts the preview worker lazily')
  assert.equal(optInState.partials[0].text, 'opt in preview')

  optInRuntime.settings.streamingPreview = false
  optInCapture.syncPreviewSetting()
  assert.equal(draftFlags.at(-1), false, 'disabling turns off draft retention')
  assert.equal(decoderClosed, 1, 'disabling closes the preview worker')
  assert.deepEqual(optInState.partials, [])
  assert.ok(
    optInEvents.some(event => event.type === 'partial'),
    'the page is told to remove the provisional line',
  )
  const cleared = optInEvents.filter(event => event.type === 'caption' && event.partial === true).at(-1)
  assert.equal(cleared?.caption.text, '', 'the overlay provisional row is cleared')
  const beforeDisabledPreview = draftCalls
  optInCapture.preview(optInSegmenter, 'mic')
  await settle()
  assert.equal(draftCalls, beforeDisabledPreview, 'a disabled preview does not snapshot later drafts')
  assert.equal(decoderCreates, 1, 'a disabled preview never recreates the worker')
  assert.deepEqual(optInState.partials, [])

  optInRuntime.settings.streamingPreview = true
  optInCapture.syncPreviewSetting()
  optInReply = { text: 'enabled again', lang: 'en' }
  optInCapture.preview(optInSegmenter, 'mic')
  await settle()
  assert.equal(decoderCreates, 2, 're-enabling starts a fresh worker')
  assert.equal(optInState.partials[0].text, 'enabled again')

  console.log('streaming previews: provisional protocol and final boundaries passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
