/**
 * Recording: the speech models, the per-meeting lifecycle, and the caption pipeline.
 *
 * `start`/`stop` are called from both HTTP and the `/ingest` control frames, so
 * they are written to be no-ops when they do not apply rather than to throw.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSegmenter, createRecognizer } from './lib/asr.js'
import { captionId, normalizeLang } from './lib/caption.js'
import { modelStatus } from './lib/models.js'
import { isMeaningfulText, segmentRms } from './lib/text-filter.js'
import { assignRefined, whisperAvailable } from './lib/whisper.js'
import { transcribeByLanguage } from './lib/whisper-refine.js'
import { readWav, WavWriter } from './lib/wav.js'
import { createPreviewDecoder } from './lib/preview-decoder.js'
import { normalizeSource, pcm16Channels, speakerKey, TRACK_FILES, TRACK_IDS } from './lib/tracks.js'
import {
  MEETING_FILES,
  meetingAudioFile,
  meetingTrackIds,
  meetingTracks,
  readJsonl,
  readMeetingCaptions,
  writeFinalTranscript,
} from './meeting-files.js'
import { lockedMeetingLanguage } from './settings-store.js'

/** Caption times are seconds with two decimals; the page and the minutes use them as such. */
function roundToHundredths(n) {
  return Math.round(n * 100) / 100
}

/** `mm:ss.t`, for the engine log only. */
function formatTimestamp(s) {
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

/**
 * Convert one binary ingest frame from PCM16 little-endian to float samples.
 *
 * @param {Buffer} buf
 * @returns {Float32Array}
 */
export function pcm16ToFloat(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const samples = new Float32Array(Math.floor(buf.byteLength / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}

/** Mic audio is 16 kHz mono; the byte-to-second conversion lives here. */
const SAMPLE_RATE = 16000

/** The old worklet's limiter, kept for the compatibility mix written beside source tracks. */
function softLimit(value) {
  const magnitude = value < 0 ? -value : value
  if (magnitude <= 0.9) return value
  const limited = 0.9 + 0.1 * Math.tanh((magnitude - 0.9) / 0.1)
  return value < 0 ? -limited : limited
}

/**
 * Build the capture service for one runtime.
 *
 * @param {object} runtime
 * @param {{now?: () => number, partialIntervalMs?: number, partialMinSeconds?: number,
 *          createPreviewDecoder?: (options: object) => {decode: Function, close?: Function}}} [options]
 *   injectable clock/cadence and preview decoder for tests; production uses
 *   performance.now() and a dedicated worker thread.
 */
export function createCapture(runtime, options = {}) {
  const service = {}
  /** Set by the first tracked frame: independent writers, segmenters and counts. */
  let tracked = null
  let warnedTrackMismatch = false
  const clock = options.now ?? (() => performance.now())
  const partialIntervalMs = options.partialIntervalMs ?? 350
  const partialMinSamples = Math.round((options.partialMinSeconds ?? 0.4) * SAMPLE_RATE)
  const makePreviewDecoder =
    options.createPreviewDecoder ??
    (decoderOptions => createPreviewDecoder({ ...decoderOptions, threads: options.previewThreads ?? 1 }))
  const previewsEnabled = () => runtime.settings?.streamingPreview === true
  /**
   * Provisional lines keyed by capture source ('' for the legacy single stream).
   * The recognizer is still SenseVoice and still decodes a whole window: we
   * re-decode the growing VAD draft at a throttled cadence and treat the latest
   * non-empty text as a preview. Only `emit`, when the VAD closes the segment,
   * creates a real caption.
   */
  const partials = new Map()
  const partialSlots = new Map()
  const previewCandidates = new Map()
  /** Per-source invalidation counter; a result is dropped if its version is stale. */
  const previewVersions = new Map()
  /** Bumped at every meeting boundary so late worker replies can never leak across. */
  let previewEpoch = 0
  let previewInFlight = null
  let previewDecoder = null
  let previewFailureLogged = false
  /** What the native overlays were last told to show on their last (live) row. */
  let overlayPartialKey = null
  let overlayPartialSeq = 0
  let overlayPartialText = null

  /** The source key of an element from `state.captions` / a VAD segment. */
  const sourceKey = source => (source ? String(source) : '')

  /** Publish the transient array to `/state` subscribers without touching captions. */
  function publishPartials() {
    runtime.state.partials = [...partials.values()].map(item => ({ ...item }))
    runtime.broadcast({ type: 'partial' })
  }

  /**
   * Show one provisional line on the overlays' last row.
   *
   * The native overlays predate streaming and know only the caption protocol:
   * a caption whose `seq` equals their last `seq` replaces that row, a higher
   * one appends. We therefore send the provisional line as the caption the
   * next final will occupy (`state.seq + 1`); the final replacement then lands
   * on the same row. `partial: true` lets the page's translation socket and
   * host clients ignore it. Passing null clears a provisional row that has
   * not been replaced by a final, using an empty caption with the same seq.
   */
  function showOverlayPartial(partial) {
    const { state } = runtime
    if (partial) {
      const key = sourceKey(partial.source)
      const seq = state.seq + 1
      if (overlayPartialKey === key && overlayPartialSeq === seq && overlayPartialText === partial.text) return
      runtime.broadcast({
        type: 'caption',
        partial: true,
        caption: {
          seq,
          id: captionId(seq),
          t0: partial.t0,
          t1: partial.t1,
          text: partial.text,
          lang: partial.lang,
          partial: true,
          ...(partial.source ? { source: partial.source } : {}),
        },
      })
      overlayPartialKey = key
      overlayPartialSeq = seq
      overlayPartialText = partial.text
      return
    }
    if (overlayPartialKey === null) return
    const seq = state.seq + 1
    runtime.broadcast({
      type: 'caption',
      partial: true,
      caption: {
        seq,
        id: captionId(seq),
        t0: 0,
        t1: 0,
        text: '',
        lang: runtime.language,
        partial: true,
      },
    })
    overlayPartialKey = null
    overlayPartialSeq = 0
    overlayPartialText = null
  }

  /** Pick the most recently changed provisional line for the single overlay row. */
  function featuredPartial() {
    const entries = [...partials.entries()]
    return entries.length > 0 ? entries[entries.length - 1] : null
  }

  /** Replace a provisional line and notify the page and overlays. */
  function setPartial(key, partial) {
    const existing = partials.get(key)
    if (existing && existing.text === partial.text && existing.t0 === partial.t0 && existing.lang === partial.lang) {
      return false
    }
    partials.delete(key)
    partials.set(key, partial)
    publishPartials()
    showOverlayPartial(partial)
    return true
  }

  /** Remove one provisional line; if it was on screen, move or clear that row. */
  function dropPartial(key) {
    if (!partials.delete(key)) return false
    publishPartials()
    if (overlayPartialKey === key) {
      const next = featuredPartial()
      showOverlayPartial(next ? next[1] : null)
    }
    return true
  }

  /** Drop every provisional line at a meeting boundary. */
  function resetPartials() {
    // Invalidate before closing: a worker reply that arrives after this point
    // must not revive a line from the previous utterance or meeting.
    previewEpoch += 1
    previewInFlight = null
    previewCandidates.clear()
    previewVersions.clear()
    previewFailureLogged = false
    closePreviewDecoder()
    partials.clear()
    partialSlots.clear()
    runtime.state.partials = []
    overlayPartialKey = null
    overlayPartialSeq = 0
    overlayPartialText = null
  }

  /** Mark a source's in-flight/pending preview as stale (final, pause or reset). */
  function invalidatePreview(key) {
    previewCandidates.delete(key)
    previewVersions.set(key, (previewVersions.get(key) ?? 0) + 1)
  }

  /** Tear down the worker; its pending decode promise is rejected and ignored. */
  function closePreviewDecoder() {
    const decoder = previewDecoder
    previewDecoder = null
    if (!decoder) return
    try {
      decoder.close?.()
    } catch (error) {
      console.warn('[engine] could not close streaming preview worker:', error.message)
    }
  }

  /** Stop previews, drop their transient lines and clear a provisional overlay row. */
  function disablePreviews() {
    const hadVisible = partials.size > 0 || overlayPartialKey !== null
    previewEpoch += 1
    previewInFlight = null
    previewCandidates.clear()
    previewVersions.clear()
    previewFailureLogged = false
    closePreviewDecoder()
    partials.clear()
    partialSlots.clear()
    runtime.state.partials = []
    if (hadVisible && runtime.state.status === 'recording') {
      runtime.broadcast({ type: 'partial' })
      // The page has dropped the draft; replace the overlay's provisional row
      // with an empty caption at the same next seq so no stale text remains.
      showOverlayPartial(null)
    } else {
      overlayPartialKey = null
      overlayPartialSeq = 0
      overlayPartialText = null
    }
  }

  /**
   * Apply the `streamingPreview` switch to the active meeting. Disabling is
   * immediate: queued/in-flight previews are invalidated, transient rows are
   * cleared and the preview worker is closed. Enabling reuses the current VAD
   * and starts draft retention from the next audio chunk.
   */
  service.syncPreviewSetting = () => {
    const enabled = previewsEnabled()
    const apply = segmenter => segmenter?.setDraftEnabled?.(enabled)
    apply(runtime.segmenter)
    if (tracked) {
      for (const source of tracked.sources) apply(tracked.segmenters[source])
    }
    if (!enabled) disablePreviews()
  }

  /** Lazily start the preview worker; final decoding stays on the main thread. */
  function ensurePreviewDecoder() {
    if (previewDecoder) return previewDecoder
    previewDecoder = makePreviewDecoder({ models: runtime.models, language: runtime.language })
    return previewDecoder
  }

  /**
   * Hand at most one latest draft to the preview worker.
   *
   * Main-thread audio ingest never waits for this promise. A newer draft
   * replaces an older queued candidate for the same source, and replies are
   * applied only when their source is still speaking, still in the same
   * meeting and has not been superseded by a final caption.
   */
  function pumpPreview() {
    const { state } = runtime
    if (state.status !== 'recording' || !state.dir || previewInFlight) return
    const now = clock()
    for (const [key, candidate] of previewCandidates) {
      if (previewVersions.get(key) !== candidate.version) {
        previewCandidates.delete(key)
        continue
      }
      const slot = partialSlots.get(key) ?? { nextAt: 0 }
      if (now < slot.nextAt) continue
      previewCandidates.delete(key)
      let decoder
      try {
        decoder = ensurePreviewDecoder()
      } catch (error) {
        previewCandidates.set(key, candidate)
        if (!previewFailureLogged) {
          previewFailureLogged = true
          console.warn('[engine] streaming preview is unavailable:', error.message)
        }
        slot.nextAt = now + Math.max(partialIntervalMs, 1000)
        partialSlots.set(key, slot)
        return
      }
      const job = {
        key,
        version: candidate.version,
        epoch: previewEpoch,
        startedAt: now,
        candidate,
      }
      previewInFlight = job
      slot.nextAt = now + partialIntervalMs
      partialSlots.set(key, slot)
      let pending
      try {
        pending = Promise.resolve(decoder.decode(candidate.samples, candidate.language))
      } catch (error) {
        pending = Promise.reject(error)
      }
      pending.then(
        result => finishPreview(job, result),
        error => failPreview(job, error),
      )
      return
    }
  }

  /** Apply a preview only if it still belongs to the live utterance. */
  function finishPreview(job, result) {
    if (previewInFlight !== job) return
    previewInFlight = null
    const finished = clock()
    const slot = partialSlots.get(job.key) ?? { nextAt: 0 }
    // Keep the preview worker to roughly a quarter of wall time at most.
    slot.nextAt = finished + Math.max(partialIntervalMs, (finished - job.startedAt) * 3)
    partialSlots.set(job.key, slot)
    const { state } = runtime
    const current =
      job.epoch === previewEpoch &&
      state.status === 'recording' &&
      Boolean(state.dir) &&
      previewVersions.get(job.key) === job.version
    if (current) {
      const candidate = job.candidate
      const text = (result?.text ?? '').trim()
      if (text && isMeaningfulText(text)) {
        setPartial(job.key, {
          ...(candidate.source ? { source: candidate.source } : {}),
          t0: roundToHundredths(candidate.t0),
          t1: roundToHundredths(candidate.t1),
          text,
          lang: candidate.lockedLanguage ?? normalizeLang(result?.lang) ?? runtime.language,
        })
      }
    }
    pumpPreview()
  }

  /** A failed preview never fails the recording; retry later with the latest draft. */
  function failPreview(job, error) {
    if (previewInFlight !== job) return
    previewInFlight = null
    if (job.epoch === previewEpoch) {
      if (!previewFailureLogged) {
        previewFailureLogged = true
        console.warn('[engine] streaming preview failed:', error?.message ?? error)
      }
      const slot = partialSlots.get(job.key) ?? { nextAt: 0 }
      slot.nextAt = clock() + Math.max(partialIntervalMs, 1000)
      partialSlots.set(job.key, slot)
      pumpPreview()
    }
  }

  /** Speech models are loaded on first use so the engine can start before they exist. */
  service.ensureSpeech = () => {
    if (!modelStatus(runtime.models).core) throw new Error('缺少语音识别模型')
    if (!runtime.segmenter) {
      runtime.segmenter = createSegmenter({
        models: runtime.models,
        maxSegmentSeconds: runtime.segmentSeconds,
        drafts: previewsEnabled(),
      })
    }
    if (!runtime.recognizer) {
      runtime.recognizer = createRecognizer({ models: runtime.models, language: runtime.language })
    }
    return { segmenter: runtime.segmenter, recognizer: runtime.recognizer }
  }

  /**
   * Begin a meeting: fresh directory, fresh segmenter and WAV writer, a reset of
   * every per-meeting field, and the two sidecars.
   *
   * A no-op while already recording; a missing speech model records the reason in
   * `state.modelError` instead of throwing, because both /start and the WS control
   * frame call this.
   */
  service.start = () => {
    const { state, settings } = runtime
    if (state.status === 'recording') return
    // A post-meeting pass owns refinement/speaker separation; starting a recording now
    // would clear those flags while the job is still writing, so the HTTP route
    // refuses it first and this guard covers the WebSocket control frame too.
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) return
    if (!modelStatus(runtime.models).core) {
      state.modelError = '缺少语音识别模型'
      return
    }
    state.modelError = null
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
    const dir = join(runtime.root, stamp)
    mkdirSync(dir, { recursive: true })
    state.status = 'recording'
    state.dir = dir
    state.startedAt = Date.now()
    state.captions = []
    resetPartials()
    state.seq = 0
    runtime.diarization.resetJob()
    state.speakerCount = 0
    state.speakerQuality = null
    state.speakerTracks = null
    state.clientStats = null
    state.diarizationRev = 0
    state.speakerNamesRev = 0
    runtime.voiceprints?.resetLive()
    runtime.refinement.resetForNewMeeting()
    // A new recording closes the previous meeting's automatic backfill window and
    // cancels any manual retranslation still writing for that meeting.
    runtime.translate.resetForNewMeeting()
    state.receivedSamples = 0
    state.firstChunkLogged = false
    state.tracks = []
    tracked = null
    warnedTrackMismatch = false
    // Fresh segmenter per meeting: its sample counter and audio history are per-meeting,
    // otherwise caption timestamps inherit the previous meeting's audio offset.
    runtime.segmenter = null
    runtime.wavWriter = new WavWriter(join(dir, MEETING_FILES.audio))
    appendFileSync(join(dir, MEETING_FILES.transcript), '')
    // Spawn before the status broadcast so the first /state for this meeting
    // already carries remoteAudioPort for the page to connect to.
    if (process.platform === 'darwin' && runtime.sidecars.remoteAudioStatus() === 'failed') {
      // A previous helper may still be exiting after a reported failure. Start a
      // fresh one for this meeting rather than reusing the failed process.
      runtime.sidecars.ensureSystemAudio(false)
    }
    runtime.sidecars.ensureSystemAudio(settings.remoteMeeting === true)
    runtime.broadcast({ type: 'status', status: 'recording', dir })
    runtime.sidecars.ensureOverlay(true)
    console.log(`[engine] meeting started → ${dir}`)
  }

  /**
   * Close the recording: flush the last segment, seal the WAV, write meta.json and
   * open the bounded backfill window.
   */
  service.stop = () => {
    const { state } = runtime
    if (state.status !== 'recording') return
    const tail = []
    if (runtime.segmenter) for (const segment of runtime.segmenter.flush()) tail.push(segment)
    if (tracked) {
      for (const source of tracked.sources) {
        const segmenter = tracked.segmenters[source]
        if (!segmenter) continue
        for (const segment of segmenter.flush()) {
          segment.source = source
          tail.push(segment)
        }
      }
    }
    tail.sort((a, b) => a.t0 - b.t0)
    for (const segment of tail) service.emit(segment)
    resetPartials()
    runtime.wavWriter?.close()
    runtime.wavWriter = null
    if (tracked) {
      for (const source of tracked.sources) tracked.writers[source].close()
      writeTrackManifest(true)
    }
    tracked = null
    writeFileSync(
      join(state.dir, MEETING_FILES.meta),
      JSON.stringify(
        {
          startedAt: new Date(state.startedAt).toISOString(),
          durationSeconds: (Date.now() - state.startedAt) / 1000,
          captions: state.captions.length,
          language: runtime.language,
          models: runtime.models,
        },
        null,
        2,
      ),
    )
    if (state.startedAt) {
      const wall = (Date.now() - state.startedAt) / 1000
      const audio = (state.receivedSamples ?? 0) / SAMPLE_RATE
      const stats = state.clientStats
      const sent = stats ? Number(stats.sent).toFixed(1) : '?'
      const dropped = stats ? Number(stats.dropped).toFixed(1) : '?'
      const reconnects = stats ? stats.reconnects : '?'
      console.log(
        `[engine] received ${audio.toFixed(1)}s of audio over ${wall.toFixed(1)}s wall (client sent ${sent}s, dropped ${dropped}s, reconnects ${reconnects})`,
      )
    }
    state.status = 'idle'
    runtime.voiceprints?.resetLive()
    // The only window in which the host may still fill gaps on its own. It is
    // bounded, and it is not re-opened by a restart: a restored meeting has no
    // window, so opening an old one never starts spending tokens.
    runtime.translate.markStopped(state.captions.length > 0)
    runtime.broadcast({ type: 'status', status: 'idle', dir: state.dir })
    console.log(`[engine] meeting stopped (${state.captions.length} captions)`)
    runtime.sidecars.ensureOverlay(false)
    // On macOS the helper stays warm while the setting is enabled, so the next
    // meeting starts on two tracks immediately. Windows still starts/stops its
    // helper with the recording.
    if (process.platform !== 'darwin') runtime.sidecars.ensureSystemAudio(false)
    if (state.captions.length > 0) {
      // The finalize pass starts 50 ms from now; claiming the refine flag here
      // closes the window in which a manual /refine could race its writer.
      runtime.refinement.reserve()
      const dir = state.dir
      const captions = state.captions.slice()
      // Speaker separation is a manual action now; only the optional Whisper pass runs here.
      setTimeout(() => void service.finalize(dir, captions), 50)
    }
  }

  /**
   * Transcribe one VAD segment and, if it survives the noise and level gates,
   * append it to the meeting: memory, transcript.jsonl, and the page.
   *
   * Memory keeps the newest `caps.maxCaptions` captions; every line still goes to
   * transcript.jsonl, so a long meeting stays complete on disk while the live
   * arrays stay bounded. `state.seq` is the true number of captions recorded and
   * is what `/state` reports as `countTotal`; `captions.length` is only what is
   * still in memory. Nothing re-reads the dropped tail, so a truncated caption is
   * never re-queued for translation — it is already on disk and only a manual
   * retranslation of the saved meeting will see it.
   *
   * @param {{samples: Float32Array, t0: number, t1: number}} segment
   */
  service.emit = segment => {
    const { state, settings } = runtime
    const key = sourceKey(segment.source)
    // Any preview still decoding or queued for this source is stale now. Its
    // reply is ignored; the final caption is produced on the main thread as before.
    invalidatePreview(key)
    // The final supersedes this source's provisional line. Remove it before
    // the noise gates so a rejected final cannot leave a stale draft behind.
    const hadPartial = partials.delete(key)
    if (hadPartial) state.partials = [...partials.values()].map(item => ({ ...item }))
    if (!state.dir) return false
    const lockedLanguage = lockedMeetingLanguage(settings)
    const result = runtime.recognizer.transcribe(segment.samples, lockedLanguage ?? runtime.language)
    if (!result.text) return rejectedFinal(key, hadPartial)
    // The VAD can pass a noise burst; drop captions that carry no words or sit near silence.
    if (!isMeaningfulText(result.text)) {
      console.log(`[engine] dropped noise caption: ${JSON.stringify(result.text)}`)
      return rejectedFinal(key, hadPartial)
    }
    const rms = segmentRms(segment.samples)
    if (rms < Number(settings.minRms ?? 0.002)) {
      console.log(`[engine] dropped quiet caption (rms=${rms.toFixed(5)}): ${JSON.stringify(result.text)}`)
      return rejectedFinal(key, hadPartial)
    }
    state.seq += 1
    const caption = {
      seq: state.seq,
      id: captionId(state.seq),
      t0: roundToHundredths(segment.t0),
      t1: roundToHundredths(segment.t1),
      text: result.text,
      lang: lockedLanguage ?? normalizeLang(result.lang) ?? runtime.language,
      at: Date.now(),
      ...(segment.source ? { source: segment.source } : {}),
    }
    state.captions.push(caption)
    if (state.captions.length > runtime.caps.maxCaptions) state.captions.shift()
    appendFileSync(join(state.dir, MEETING_FILES.transcript), JSON.stringify(caption) + '\n')
    runtime.broadcast({ type: 'caption', caption })
    // The final now occupies the overlay row the provisional line used (even
    // when a concurrently speaking other source owned that provisional row).
    overlayPartialKey = null
    overlayPartialSeq = 0
    overlayPartialText = null
    if (hadPartial) publishPartials()
    if (partials.size > 0) {
      const next = featuredPartial()
      showOverlayPartial(next[1])
    }
    runtime.voiceprints?.offerLive(caption, segment.samples)
    console.log(`[caption ${caption.id}] ${formatTimestamp(caption.t0)} ${caption.text}`)
    return true
  }

  /**
   * A segment that produced no caption (empty, noise, or too quiet) must not
   * leave its provisional line on screen. The row is either handed to another
   * speaking source or cleared with an empty provisional at the next seq.
   */
  function rejectedFinal(key, hadPartial) {
    if (!hadPartial) return false
    publishPartials()
    if (overlayPartialKey === key) {
      const next = featuredPartial()
      showOverlayPartial(next ? next[1] : null)
    }
    return false
  }

  /**
   * Queue the live VAD draft for an independent preview worker.
   *
   * SenseVoice is an offline, non-autoregressive model, so there is no internal
   * token stream to subscribe to. Each preview is a complete transcription of
   * the in-progress utterance, replacing the previous one rather than appending
   * to it. That keeps the text self-consistent (no duplicate token prefixes)
   * and lets the final VAD segment remain the single source of truth.
   *
   * The main thread only snapshots the draft and returns. A dedicated worker
   * owns a second recognizer for previews; final captions in `emit` keep using
   * the main-thread recognizer. Thus preview decoding does not block audio
   * ingest, final caption emission or translation queue responses. Cadence is
   * adaptive and at most one preview decode runs at a time; queued candidates
   * keep only the newest draft per source.
   *
   * @param {{draft?: () => ({samples: Float32Array, t0: number, t1: number}|null)}} segmenter
   * @param {string} [source]
   */
  service.preview = (segmenter, source) => {
    const { state, settings } = runtime
    if (state.status !== 'recording' || !state.dir) return
    if (!previewsEnabled()) {
      // The settings route calls syncPreviewSetting; this defensive branch also
      // covers a settings object changed directly by a test or another caller.
      if (
        partials.size > 0 ||
        previewInFlight ||
        previewCandidates.size > 0 ||
        overlayPartialKey !== null ||
        previewDecoder !== null
      ) {
        disablePreviews()
      }
      return
    }
    if (!segmenter || typeof segmenter.draft !== 'function') return
    const key = sourceKey(source)
    const draft = segmenter.draft()
    // No draft means the VAD released the utterance (or has not confirmed
    // speech yet). Invalidate first so an in-flight preview cannot return and
    // revive the line after it was cleared by the final or by silence.
    if (!draft) {
      invalidatePreview(key)
      dropPartial(key)
      return
    }
    if (draft.samples.length < partialMinSamples) return
    const now = clock()
    if (segmentRms(draft.samples) < Number(settings.minRms ?? 0.002)) {
      const slot = partialSlots.get(key) ?? { nextAt: 0 }
      slot.nextAt = Math.max(slot.nextAt, now + partialIntervalMs)
      partialSlots.set(key, slot)
      return
    }
    let version = previewVersions.get(key)
    if (version === undefined) {
      version = 0
      previewVersions.set(key, version)
    }
    const lockedLanguage = lockedMeetingLanguage(settings)
    previewCandidates.set(key, {
      source,
      samples: draft.samples,
      t0: draft.t0,
      t1: draft.t1,
      language: lockedLanguage ?? runtime.language,
      lockedLanguage,
      version,
    })
    pumpPreview()
  }

  /**
   * One interleaved frame from a source-aware recorder.
   *
   * Each channel has the same number of frames and shares the capture worklet's
   * timeline. We store each source independently and feed a separate VAD stream;
   * the compatibility mix is derived here and never used for tracked captions.
   *
   * @param {string[]} sources channel order advertised by the WebSocket URL
   * @param {Buffer} data interleaved Pcm16LE
   */
  service.ingestTracks = (sources, data) => {
    const { state } = runtime
    if (state.status !== 'recording' || !state.dir) return
    const channels = pcm16Channels(data, sources.length)
    if (!channels) {
      console.warn(`[engine] dropped a ragged tracked frame (${data.byteLength} bytes, ${sources.length} channels)`)
      return
    }
    if (!tracked) {
      tracked = { sources: sources.slice(), writers: {}, segmenters: {}, samples: {} }
      for (const source of tracked.sources) {
        tracked.writers[source] = new WavWriter(join(state.dir, TRACK_FILES[source]))
        tracked.segmenters[source] = null
        tracked.samples[source] = 0
      }
      state.tracks = tracked.sources.slice()
      // Write an initial manifest immediately: a hard crash still leaves enough
      // information to find the source recordings beside the compatibility mix.
      writeTrackManifest(false)
      console.log(`[engine] tracked capture: ${tracked.sources.join(' + ')}`)
    } else if (tracked.sources.join(',') !== sources.join(',')) {
      if (!warnedTrackMismatch) {
        warnedTrackMismatch = true
        console.warn(`[engine] ignored a tracked frame with changed channels: ${sources.join(',')}`)
      }
      return
    }

    const frames = channels[0].length
    state.receivedSamples = (state.receivedSamples ?? 0) + frames
    for (let channel = 0; channel < tracked.sources.length; channel++) {
      const source = tracked.sources[channel]
      tracked.writers[source].write(channels[channel])
      tracked.samples[source] += frames
    }

    // Compatibility output for old actions (refine, re-cut fallback, downloads).
    // `0.7` and the limiter match what the browser mixer used to send.
    if (runtime.wavWriter) {
      const micIndex = tracked.sources.indexOf('mic')
      const remoteIndex = tracked.sources.indexOf('remote')
      const mixed = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        const remote = remoteIndex >= 0 ? channels[remoteIndex][i] * 0.7 : 0
        mixed[i] = softLimit((micIndex >= 0 ? channels[micIndex][i] : 0) + remote)
      }
      runtime.wavWriter.write(mixed)
    }

    // Each source has its own VAD clock: both start at worklet frame zero and
    // every frame carries both channels, so their timestamps share one timeline.
    const previews = []
    for (let channel = 0; channel < tracked.sources.length; channel++) {
      const source = tracked.sources[channel]
      if (!tracked.segmenters[source]) {
        tracked.segmenters[source] = createSegmenter({
          models: runtime.models,
          maxSegmentSeconds: runtime.segmentSeconds,
          drafts: previewsEnabled(),
        })
      }
      for (const segment of tracked.segmenters[source].feed(channels[channel])) {
        segment.source = source
        service.emit(segment)
      }
      previews.push([tracked.segmenters[source], source])
    }
    // Feed both VADs (and emit any closed finals) before previews: a final from
    // the second track must not be overwritten by a provisional allocated
    // before it advanced `state.seq`.
    for (const [segmenter, source] of previews) {
      service.preview(segmenter, source)
    }
  }

  /** Write/refresh tracks.json with the counts the engine actually received. */
  function writeTrackManifest(final) {
    const { state } = runtime
    if (!tracked || !state.dir) return
    const stats = state.clientStats ?? {}
    const remoteDropped = Math.max(0, Math.round(Number(stats.remoteDropped ?? 0) || 0))
    // An outgoing queue overflow loses whole interleaved frames, so both source
    // tracks are short by that many frames. Worklet overflow loses only remote.
    const outgoingDropped = Math.max(0, Math.round((Number(stats.dropped ?? 0) || 0) * SAMPLE_RATE))
    const manifest = {
      version: 1,
      sampleRate: SAMPLE_RATE,
      timeline: 'capture-worklet',
      tracks: TRACK_IDS.filter(source => tracked.sources.includes(source)).map(source => ({
        source,
        file: TRACK_FILES[source],
        samples: tracked.samples[source] ?? 0,
        droppedSamples: outgoingDropped + (source === 'remote' ? remoteDropped : 0),
      })),
    }
    try {
      writeFileSync(join(state.dir, MEETING_FILES.tracks), JSON.stringify(manifest, null, 2) + '\n')
    } catch (error) {
      if (final) console.error('[engine] cannot write track manifest:', error.message)
    }
  }

  /** Whisper rewrite of the current meeting, shared by the automatic pass and /refine. */
  service.runWhisperRefine = async (dir, captions) => {
    const { state, settings } = runtime
    const lease = runtime.meetingWork.acquire(dir, 'refine')
    if (!lease) throw new Error('meeting-busy')
    runtime.refinement.begin(dir)
    runtime.broadcast({
      type: 'status',
      status: 'idle',
      dir,
      refining: true,
      progress: runtime.refinement.view().progress,
    })
    try {
      const reportProgress = fraction => {
        const percent = Math.min(99, Math.round(fraction * 100))
        if (!runtime.refinement.setProgress(percent)) return
        runtime.broadcast({
          type: 'status',
          status: 'idle',
          dir,
          refining: true,
          progress: runtime.refinement.view().progress,
        })
      }
      const run = (samples, own, onProgress) =>
        transcribeByLanguage({
          models: runtime.models,
          samples,
          captions: own,
          dir,
          threads: Number(settings.threads ?? 14),
          onProgress,
        })
      const sourceTracks = meetingTracks(dir)
      const segments = []
      if (sourceTracks.length > 0) {
        // Refine each source from its own recording. Whisper segments stay
        // tagged with their source so overlapping tracks can never cross-attach.
        const share = 1 / sourceTracks.length
        for (const [index, track] of sourceTracks.entries()) {
          const own = captions.filter(caption => normalizeSource(caption.source) === track.source)
          if (own.length === 0) continue
          const { samples } = readWav(track.path)
          const ownSegments = await run(samples, own, fraction => reportProgress(index * share + fraction * share))
          for (const segment of ownSegments) segment.source = track.source
          segments.push(...ownSegments)
        }
        segments.sort((a, b) => a.t0 - b.t0)
      } else {
        // A re-cut has no audio.wav of its own; it reuses its original's recording.
        const { samples } = readWav(meetingAudioFile(dir))
        segments.push(...(await run(samples, captions, reportProgress)))
      }
      writeFileSync(
        join(dir, MEETING_FILES.whisperTranscript),
        segments.map(item => JSON.stringify(item)).join('\n') + '\n',
      )
      const merged = assignRefined(captions, segments)
      writeFinalTranscript(dir, captions)
      // The live meeting keeps its captions in memory; carry the refined text
      // over by id so the page shows it on the next poll, while the disk read
      // above keeps a long meeting's final transcript complete.
      if (dir === state.dir) {
        const refinedById = new Map(captions.filter(item => item.refined).map(item => [item.id, item.refined]))
        for (const caption of state.captions) {
          const refined = refinedById.get(caption.id)
          if (refined) caption.refined = refined
        }
      }
      console.log(`[engine] whisper ${segments.length} segments, refined ${merged.changed} captions`)
    } catch (error) {
      console.error('[engine] whisper refine failed:', error.message)
      runtime.refinement.fail(dir)
    } finally {
      runtime.refinement.finish()
      runtime.meetingWork.release(lease)
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: runtime.refinement.view().skipped,
        speakers: state.speakerCount,
        progress: null,
      })
    }
  }

  /** Optional Whisper final pass, run after the meeting stops. */
  service.finalize = async (dir, captions) => {
    const { state, settings } = runtime
    const started = Date.now()
    runtime.refinement.clearSkipped()
    try {
      // Memory is capped for a long meeting; the transcript on disk is complete,
      // so the final file must be written from it rather than from the window.
      const saved = readMeetingCaptions(dir)
      const source = saved.length > 0 ? saved : captions
      const duration = source.length ? source[source.length - 1].t1 : 0
      const maxSeconds = Number(settings.refineMaxMinutes ?? 30) * 60
      if (settings.refine === false) runtime.refinement.skip({ code: 'off', dir })
      else if (!whisperAvailable(runtime.models)) runtime.refinement.skip({ code: 'no-model', dir })
      else if (duration > maxSeconds) {
        runtime.refinement.skip({
          code: 'too-long',
          dir,
          minutes: Math.round(duration / 60),
          max: Number(settings.refineMaxMinutes),
        })
      }
      if (!runtime.refinement.view().skipped) {
        // runWhisperRefine writes transcript.final.jsonl itself, from the refined
        // captions, so the skip path below is the only other writer.
        await service.runWhisperRefine(dir, source)
      } else {
        writeFinalTranscript(dir, source)
        console.log(`[engine] refine skipped: ${JSON.stringify(runtime.refinement.view().skipped)}`)
      }
    } catch (error) {
      console.error('[engine] finalize failed:', error.message)
    } finally {
      runtime.refinement.release()
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: runtime.refinement.view().skipped,
        speakers: state.speakerCount,
      })
      console.log(`[engine] finalized in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    }
  }

  /**
   * Restore the newest meeting so the panel still shows it after a restart.
   *
   * The transcript is the source; speaker and refinement state comes from the
   * final transcript when one was written, and translations from their own file.
   */
  service.loadLatestMeeting = () => {
    const { state } = runtime
    try {
      const names = runtime.store.listDirNames()
      // A re-cut is a child of its original; an old top-level one must never be
      // restored as the current meeting.
      let index = names.length - 1
      while (index >= 0 && runtime.store.recutOf(names[index])) index--
      if (index < 0) return
      const name = names[index]
      const dir = join(runtime.root, name)
      const captions = readJsonl(join(dir, MEETING_FILES.transcript))
      if (!captions.length) return
      state.captions = captions
      state.seq = captions[captions.length - 1].seq
      state.dir = dir
      const report = runtime.store.readSpeakerReport(dir)
      state.speakerQuality = report?.quality ?? null
      state.speakerTracks = report?.tracks ?? null
      state.tracks = meetingTrackIds(dir)
      const finals = new Map(readJsonl(join(dir, MEETING_FILES.finalTranscript)).map(item => [item.id, item]))
      const speakers = new Set()
      for (const caption of captions) {
        const final = finals.get(caption.id)
        if (!final) continue
        if (final.source) caption.source = final.source
        if (final.speaker) {
          caption.speaker = final.speaker
          speakers.add(speakerKey(caption.source, final.speaker))
        }
        if (final.refined) caption.refined = final.refined
        if (final.speakerConfidence != null) caption.speakerConfidence = final.speakerConfidence
      }
      // The raw transcript has no speaker fields; they come from the final
      // transcript merged above. Apply names only now, or every lookup sees a
      // null key and the restored meeting loses its saved labels on restart.
      runtime.diarization.applyNames(dir, captions)
      state.speakerCount = speakers.size
      runtime.translate.applyTo(dir, captions)
      console.log(`[engine] restored ${name} (${captions.length} captions)`)
    } catch {
      /* no previous meeting */
    }
  }

  return service
}
