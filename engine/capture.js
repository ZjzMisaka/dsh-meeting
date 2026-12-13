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
import { BACKFILL_WINDOW_MS } from './lib/translate-gate.js'
import {
  MEETING_FILES,
  meetingAudioFile,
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

/**
 * Build the capture service for one runtime.
 *
 * @param {object} runtime
 */
export function createCapture(runtime) {
  const service = {}

  /** Speech models are loaded on first use so the engine can start before they exist. */
  service.ensureSpeech = () => {
    if (!modelStatus(runtime.models).core) throw new Error('缺少语音识别模型')
    if (!runtime.segmenter) {
      runtime.segmenter = createSegmenter({ models: runtime.models, maxSegmentSeconds: runtime.segmentSeconds })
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
    // A post-meeting pass owns `refining`/`diarizing`; starting a recording now
    // would clear those flags while the job is still writing, so the HTTP route
    // refuses it first and this guard covers the WebSocket control frame too.
    if (state.refining || state.diarizing) return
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
    state.seq = 0
    state.diarizing = false
    state.refining = false
    state.refineSkipped = null
    state.speakerCount = 0
    state.speakerQuality = null
    state.diarizationRev = 0
    state.diarizeProgress = null
    state.translationRev = 0
    state.translateProgress = null
    state.progress = null
    // The previous meeting's backfill window belongs to the previous meeting, and a
    // retranslation of it would be writing while a new one is being recorded.
    state.backfillUntil = null
    if (state.retranslate?.active) runtime.translate.cancel('a new meeting started')
    state.receivedSamples = 0
    state.firstChunkLogged = false
    // Fresh segmenter per meeting: its sample counter and audio history are per-meeting,
    // otherwise caption timestamps inherit the previous meeting's audio offset.
    runtime.segmenter = null
    runtime.wavWriter = new WavWriter(join(dir, MEETING_FILES.audio))
    appendFileSync(join(dir, MEETING_FILES.transcript), '')
    // Spawn before the status broadcast so the first /state for this meeting
    // already carries remoteAudioPort for the page to connect to.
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
    if (runtime.segmenter) for (const segment of runtime.segmenter.flush()) service.emit(segment)
    runtime.wavWriter?.close()
    runtime.wavWriter = null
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
    // The only window in which the host may still fill gaps on its own. It is
    // bounded, and it is not re-opened by a restart: a restored meeting has no
    // window, so opening an old one never starts spending tokens.
    state.backfillUntil = state.captions.length > 0 ? Date.now() + BACKFILL_WINDOW_MS : null
    runtime.broadcast({ type: 'status', status: 'idle', dir: state.dir })
    console.log(`[engine] meeting stopped (${state.captions.length} captions)`)
    runtime.sidecars.ensureOverlay(false)
    runtime.sidecars.ensureSystemAudio(false)
    if (state.captions.length > 0) {
      // The finalize pass starts 50 ms from now; claiming the refine flag here
      // closes the window in which a manual /refine could race its writer.
      state.refining = true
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
    if (!state.dir) return
    const lockedLanguage = lockedMeetingLanguage(settings)
    const result = runtime.recognizer.transcribe(segment.samples, lockedLanguage ?? runtime.language)
    if (!result.text) return
    // The VAD can pass a noise burst; drop captions that carry no words or sit near silence.
    if (!isMeaningfulText(result.text)) {
      console.log(`[engine] dropped noise caption: ${JSON.stringify(result.text)}`)
      return
    }
    const rms = segmentRms(segment.samples)
    if (rms < Number(settings.minRms ?? 0.002)) {
      console.log(`[engine] dropped quiet caption (rms=${rms.toFixed(5)}): ${JSON.stringify(result.text)}`)
      return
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
    }
    state.captions.push(caption)
    if (state.captions.length > runtime.caps.maxCaptions) state.captions.shift()
    appendFileSync(join(state.dir, MEETING_FILES.transcript), JSON.stringify(caption) + '\n')
    runtime.broadcast({ type: 'caption', caption })
    console.log(`[caption ${caption.id}] ${formatTimestamp(caption.t0)} ${caption.text}`)
  }

  /** Whisper rewrite of the current meeting, shared by the automatic pass and /refine. */
  service.runWhisperRefine = async (dir, captions) => {
    const { state, settings } = runtime
    state.refining = true
    state.refineDir = dir
    state.refineSkipped = null
    state.progress = { phase: 'refining', percent: 0, elapsed: 0 }
    runtime.broadcast({ type: 'status', status: 'idle', dir, refining: true, progress: state.progress })
    try {
      // A re-cut has no audio.wav of its own; it reuses its original's recording.
      const { samples } = readWav(meetingAudioFile(dir))
      const segments = await transcribeByLanguage({
        models: runtime.models,
        samples,
        captions,
        dir,
        threads: Number(settings.threads ?? 14),
        onProgress: fraction => {
          const percent = Math.min(99, Math.round(fraction * 100))
          if (percent <= ((state.progress && state.progress.percent) ?? 0)) return
          state.progress = { phase: 'refining', percent }
          runtime.broadcast({ type: 'status', status: 'idle', dir, refining: true, progress: state.progress })
        },
      })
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
      state.refineSkipped = { code: 'failed', dir }
    } finally {
      state.refining = false
      state.refineDir = null
      state.refineRev = (state.refineRev ?? 0) + 1
      state.progress = null
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: state.refineSkipped,
        speakers: state.speakerCount,
        progress: null,
      })
    }
  }

  /** Optional Whisper final pass, run after the meeting stops. */
  service.finalize = async (dir, captions) => {
    const { state, settings } = runtime
    const started = Date.now()
    state.refineSkipped = null
    try {
      // Memory is capped for a long meeting; the transcript on disk is complete,
      // so the final file must be written from it rather than from the window.
      const saved = readMeetingCaptions(dir)
      const source = saved.length > 0 ? saved : captions
      const duration = source.length ? source[source.length - 1].t1 : 0
      const maxSeconds = Number(settings.refineMaxMinutes ?? 30) * 60
      if (settings.refine === false) state.refineSkipped = { code: 'off', dir }
      else if (!whisperAvailable(runtime.models)) state.refineSkipped = { code: 'no-model', dir }
      else if (duration > maxSeconds) {
        state.refineSkipped = {
          code: 'too-long',
          dir,
          minutes: Math.round(duration / 60),
          max: Number(settings.refineMaxMinutes),
        }
      }
      if (!state.refineSkipped) {
        // runWhisperRefine writes transcript.final.jsonl itself, from the refined
        // captions, so the skip path below is the only other writer.
        await service.runWhisperRefine(dir, source)
      } else {
        writeFinalTranscript(dir, source)
        console.log(`[engine] refine skipped: ${JSON.stringify(state.refineSkipped)}`)
      }
    } catch (error) {
      console.error('[engine] finalize failed:', error.message)
    } finally {
      state.refining = false
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: state.refineSkipped,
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
      state.speakerQuality = runtime.store.readSpeakerReport(dir)?.quality ?? null
      runtime.diarization.applyNames(dir, captions)
      const finals = new Map(readJsonl(join(dir, MEETING_FILES.finalTranscript)).map(item => [item.id, item]))
      const speakers = new Set()
      for (const caption of captions) {
        const final = finals.get(caption.id)
        if (!final) continue
        if (final.speaker) {
          caption.speaker = final.speaker
          speakers.add(final.speaker)
        }
        if (final.refined) caption.refined = final.refined
        if (final.speakerConfidence != null) caption.speakerConfidence = final.speakerConfidence
      }
      state.speakerCount = speakers.size
      runtime.translate.applyTo(dir, captions)
      console.log(`[engine] restored ${name} (${captions.length} captions)`)
    } catch {
      /* no previous meeting */
    }
  }

  return service
}
