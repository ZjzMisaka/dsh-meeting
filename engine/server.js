/**
 * Meeting engine: mic PCM in, live captions/transcript out.
 *
 * The HTTP routes are declared in `handleRequest` below and nowhere else, so
 * there is no second list to drift from them. `/ingest` is the one WebSocket:
 * binary PCM16LE 16 kHz mono frames in, JSON control frames (start/stop/stats)
 * and caption events back.
 *
 * The engine owns one directory per meeting and launches the overlay sidecar
 * when a meeting starts. The files a meeting may contain are `MEETING_FILES`.
 */
import http from 'node:http'
import { Worker } from 'node:worker_threads'
import { spawn } from 'node:child_process'
import {
  mkdirSync,
  appendFileSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  copyFileSync,
  linkSync,
} from 'node:fs'
import { join, dirname, basename, resolve as resolvePath } from 'node:path'
import { createSegmenter, createRecognizer } from './lib/asr.js'
import { readWav, readWavClip, WavWriter } from './lib/wav.js'
import { diarizationAvailable, DIARIZE_DEFAULTS } from './lib/diarize.js'
import { assignRefined, whisperAvailable } from './lib/whisper.js'
import { transcribeByLanguage } from './lib/whisper-refine.js'
import { modelStatus, downloadModels } from './lib/models.js'
import { isMeaningfulText, segmentRms } from './lib/text-filter.js'
import { setHostModules, hostModulesDir, loadPackage } from './lib/deps.js'
import {
  speechRegions,
  findChangePoints,
  buildSegments,
  transcribeSegments,
  segmentationAvailable,
} from './lib/recut.js'
import { BACKFILL_WINDOW_MS, autoMode, autoMissing, epochsFor } from './lib/translate-gate.js'

const args = parseArgs(process.argv.slice(2))
setHostModules(args['host-modules'] ?? process.env.DSH_HOST_MODULES)
const { WebSocketServer, WebSocket } = loadPackage('ws')
const PORT = Number(args.port ?? 41871)
const MODELS = args.models
const TOKEN = args.token ?? ''
const OVERLAY = args.overlay ?? ''
const SYSTEM_AUDIO = args['system-audio'] ?? ''
const LANGUAGE = args.language ?? 'auto'
const SEGMENT_SECONDS = Number(args['segment-seconds'] ?? 12)
const ROOT = args.root ?? join(process.cwd(), 'meetings')

if (!MODELS) {
  console.error('meeting-engine: --models is required')
  process.exit(2)
}

/**
 * The on-disk contract of one meeting directory, and the only place these names
 * are spelled out. Every writer and reader below goes through it, so a rename
 * cannot leave one side reading an old file.
 */
const MEETING_FILES = {
  audio: 'audio.wav',
  transcript: 'transcript.jsonl',
  finalTranscript: 'transcript.final.jsonl',
  whisperTranscript: 'transcript.whisper.jsonl',
  meta: 'meta.json',
  translations: 'translations.json',
  speakers: 'speakers.json',
  speakerNames: 'speaker-names.json',
  minutes: 'minutes.md',
}

/**
 * sherpa-onnx-node and onnxruntime-node each bundle their own ONNX Runtime, and
 * whichever one loads second in a process fails to bind — "The operating system
 * cannot run %1." Recording loads sherpa, so a re-cut could only ever run in an
 * engine that had never recorded anything.
 *
 * Loading ours at start-up fixes the order. It costs the DLL in every engine, so
 * it only happens when the segmentation model is present; downloading the model
 * later therefore needs a restart, which /recut reports by name instead of
 * failing with a native-module error.
 */
const ortWanted = segmentationAvailable(MODELS)
let ortReady = false
if (ortWanted) {
  try {
    loadPackage('onnxruntime-node')
    ortReady = true
  } catch (error) {
    console.warn('[engine] onnxruntime-node is unusable, the re-cut will be disabled:', error.message)
  }
}

let segmenter = null
let recognizer = null

/** Speech models are loaded on first use so the engine can start before they exist. */
function ensureSpeech() {
  if (!modelStatus(MODELS).core) throw new Error('缺少语音识别模型')
  if (!segmenter) segmenter = createSegmenter({ models: MODELS, maxSegmentSeconds: SEGMENT_SECONDS })
  if (!recognizer) recognizer = createRecognizer({ models: MODELS, language: LANGUAGE })
  return { segmenter, recognizer }
}

/** Post-meeting switches; editable from the panel and persisted next to the models. */
const SETTINGS_PATH = join(dirname(MODELS), 'settings.json')
const DEFAULT_SETTINGS = {
  refine: false,
  refineMaxMinutes: 30,
  threads: 14,
  translateTo: [],
  autoMinutes: true,
  minRms: 0.002,
  expectedSpeakers: 0,
  overlayScale: 1,
  overlayDrag: false,
  overlayLines: 3,
  meetingLanguage: 'auto',
  minutesModel: 'auto',
  minutesLanguage: 'auto',
  minutesEffort: 'auto',
  minutesPrompt: '',
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  // Retranslation is a separate, manual pass: a thinking model is allowed here,
  // and the budget is the estimated output tokens of one request.
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  remoteMeeting: false,
}

const EFFORTS = ['auto', 'off', 'low', 'high', 'max']

function normalizeTargets(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  const allowed = list.filter(item => item === 'zh' || item === 'ja' || item === 'en')
  return [...new Set(allowed)]
}

/** An unknown or missing effort always falls back to the documented default. */
function normalizeEffort(value, fallback) {
  return EFFORTS.includes(value) ? value : fallback
}

/** Context is a small quality hint: keep it a whole number of lines, 0-5. */
function normalizeContext(value, fallback) {
  const count = Number(value)
  return Number.isInteger(count) && count >= 0 && count <= 5 ? count : fallback
}

/** One retranslation request: a few hundred tokens is pointless, a huge one truncates. */
function normalizeBudget(value, fallback) {
  const tokens = Math.trunc(Number(value))
  return Number.isFinite(tokens) && tokens >= 500 && tokens <= 32000 ? tokens : fallback
}

function loadSettings() {
  let stored
  try {
    stored = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'))
  } catch {
    stored = {}
  }
  const merged = { ...DEFAULT_SETTINGS, ...stored }
  merged.translateTo = normalizeTargets(merged.translateTo)
  merged.translateEffort = normalizeEffort(merged.translateEffort, 'off')
  merged.minutesEffort = normalizeEffort(merged.minutesEffort, 'auto')
  merged.retranslateEffort = normalizeEffort(merged.retranslateEffort, 'auto')
  merged.translateContext = normalizeContext(merged.translateContext, 2)
  merged.retranslateBudget = normalizeBudget(merged.retranslateBudget, 8000)
  merged.remoteMeeting = merged.remoteMeeting === true
  merged.expectedSpeakers = Math.max(0, Math.min(20, Math.trunc(Number(merged.expectedSpeakers) || 0)))
  return merged
}

let settings = loadSettings()

/**
 * When each target language was turned on. A line spoken before that never gets
 * the language automatically, which is what keeps "add a language in settings"
 * from turning a finished meeting into a backfill job.
 */
let targetEpoch = epochsFor([], settings.translateTo, new Map(), Date.now())

function saveSettings() {
  try {
    writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2))
  } catch (error) {
    console.error('[engine] cannot save settings:', error.message)
  }
}

/**
 * Live engine state.
 *
 * `status`, `dir`, `captions` and `seq` are the recording itself; the rest are
 * per-job progress and result fields that a running pass fills in (`progress`,
 * `modelError`, `download`, `clientStats` and friends are created on first use
 * rather than declared here, so this list is not the full key set).
 */
const state = {
  status: 'idle',
  dir: null,
  startedAt: null,
  captions: [],
  seq: 0,
  diarizing: false,
  refining: false,
  recutting: false,
  recutProgress: null,
  speakerCount: 0,
  speakerQuality: null,
  diarizationRev: 0,
  diarizeProgress: null,
  refineSkipped: null,
  llmRoutes: [],
  minutesRequest: 0,
  minutesRequestDir: null,
  minutesGenerating: false,
  minutesError: null,
  remoteAudioPort: null,
  translateRetry: 0,
  translateProgress: null,
  backfillUntil: null,
  retranslate: null,
  retranslateRev: 0,
}
/** The WAV writer for the recording in progress, or null when idle. */
let wavWriter = null
/** The overlay sidecar, or null when it is not running. */
let overlayProcess = null
/** Cross-meeting name book; suggestions only, nothing is joined automatically. */
const NAME_BOOK = join(MODELS, '..', 'speakers.json')

function loadNameBook() {
  try {
    const value = JSON.parse(readFileSync(NAME_BOOK, 'utf8'))
    return Array.isArray(value) ? value.filter(name => typeof name === 'string') : []
  } catch {
    return []
  }
}

function saveNameBook(names) {
  writeFileSync(NAME_BOOK, JSON.stringify(names.slice(0, 100), null, 2))
}

function rememberName(name) {
  const clean = String(name ?? '').trim()
  if (!clean) return
  const names = loadNameBook().filter(existing => existing.toLowerCase() !== clean.toLowerCase())
  names.unshift(clean)
  saveNameBook(names)
}

/** Names the user gave to diarized speakers, keyed by speaker number. */
function loadSpeakerNames(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, MEETING_FILES.speakerNames), 'utf8'))
  } catch {
    return {}
  }
}

function applySpeakerNames(dir, captions) {
  const names = loadSpeakerNames(dir)
  for (const caption of captions) {
    const name = names[String(caption.speaker)]
    if (name) caption.speakerName = name
  }
}

/** Merge translations.json back into the given captions. */
function applyTranslations(dir, captions) {
  try {
    const translations = JSON.parse(readFileSync(join(dir, MEETING_FILES.translations), 'utf8'))
    for (const caption of captions) {
      const item = translations[caption.id]
      if (!item) continue
      if (typeof item === 'string') caption.translations = { zh: item }
      else if (item.text) caption.translations = { [item.lang || 'zh']: item.text }
      else caption.translations = { ...item }
    }
  } catch {
    /* no translations yet */
  }
}

function saveSpeakerNames(dir, names) {
  writeFileSync(join(dir, MEETING_FILES.speakerNames), JSON.stringify(names, null, 2))
}

/** Targets one caption still needs; a caption without text is never translatable. */
function missingTargets(caption, targets) {
  if (!caption || !caption.text) return []
  const existing = caption.translations ?? {}
  return targets.filter(lang => lang !== caption.lang && !existing[lang])
}

/** The bounded slice of preceding captions the translator sends as context. */
function translationContext(captions, caption, count) {
  if (count <= 0) return []
  const picked = []
  let chars = 0
  for (let index = captions.length - 1; index >= 0 && picked.length < count; index--) {
    const item = captions[index]
    if (!item.text || item.seq >= caption.seq) continue
    if (picked.length > 0 && chars + item.text.length > 800) break
    picked.unshift(item.text)
    chars += item.text.length
  }
  return picked
}

/**
 * Translation progress over the whole meeting.
 *
 * `missing` counts every line that is short of a current target, because that is
 * what "retranslate" would fill. `pending` counts only the lines the host may
 * still translate by itself: a finished meeting outside its backfill window, or
 * a language added after a line was spoken, is missing but not pending — the
 * user has to ask for it.
 */
function translationView() {
  const targets = Array.isArray(settings.translateTo) ? settings.translateTo : []
  const progress = state.translateProgress && state.translateProgress.dir === state.dir ? state.translateProgress : null
  const failedById = new Map((progress?.failed ?? []).map(item => [item.id, item]))
  const mode = autoMode({ status: state.status, backfillUntil: state.backfillUntil, now: Date.now() })
  let missing = 0
  let pending = 0
  let waiting = 0
  const failed = []
  if (state.dir && targets.length > 0) {
    for (const caption of state.captions) {
      if (missingTargets(caption, targets).length === 0) continue
      missing++
      if (mode === 'off') continue
      if (autoMissing(caption, targets, targetEpoch).length === 0) continue
      pending++
      const entry = failedById.get(caption.id)
      if (entry) failed.push(entry)
      else waiting++
    }
  }
  return {
    dir: state.dir,
    targets,
    mode,
    backfillUntil: state.backfillUntil ?? null,
    pending,
    waiting,
    missing,
    failed: failed.length,
    failedItems: failed.slice(0, 20),
    retry: state.translateRetry ?? 0,
  }
}

/**
 * A manual retranslation of one meeting, with a model of its own.
 *
 * The engine owns the job because it is the only side that can write a meeting
 * directory, and because a finished meeting may not even be the current one. The
 * host polls it for work, calls the model and posts results back; the job keeps
 * its own copy of the captions, so it can run while the page looks at something
 * else, and a new recording cancels it outright.
 */
function retranslateView() {
  const job = state.retranslate
  if (!job) return { active: false, dir: null, total: 0, done: 0, failed: 0, rev: state.retranslateRev ?? 0 }
  return {
    active: job.active === true,
    canceled: job.canceled === true,
    error: job.error ?? null,
    dir: job.dir,
    meetingId: job.meetingId,
    langs: job.langs,
    model: job.model,
    effort: job.effort,
    budget: job.budget,
    total: job.total,
    done: job.done,
    failed: job.failed.length,
    failedItems: job.failed.slice(0, 20),
    rev: job.rev,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt ?? null,
  }
}

/**
 * Build the retranslation job for one meeting, or the reason it cannot be built.
 *
 * @param {{id?: string, langs?: string[]}} payload
 * @returns {{job: object} | {error: string, status?: number}}
 */
function buildRetranslateJob(payload) {
  const id = typeof payload.id === 'string' && payload.id ? payload.id : null
  const dir = id ? validatedMeetingDir(id) : state.dir
  if (!dir) return { error: 'no-such-meeting', status: 404 }
  if (dir === state.dir && state.status === 'recording') return { error: 'meeting-recording', status: 409 }
  const langs = normalizeTargets(payload.langs ?? settings.translateTo)
  if (langs.length === 0) return { error: 'no-targets', status: 400 }
  let captions
  if (dir === state.dir) {
    captions = state.captions
  } else {
    captions = readMeetingCaptions(dir)
    applyTranslations(dir, captions)
  }
  const items = new Map()
  const order = []
  for (const caption of captions) {
    if (!caption || !caption.text) continue
    const wanted = langs.filter(lang => lang !== caption.lang)
    if (wanted.length === 0) continue
    items.set(caption.id, {
      id: caption.id,
      seq: Number(caption.seq) || 0,
      caption,
      // What this item still owes; the host is asked for exactly this set.
      pending: new Set(wanted),
      status: 'open',
    })
    order.push(caption.id)
  }
  if (order.length === 0) return { error: 'nothing-to-translate', status: 400 }
  order.sort((a, b) => items.get(a).seq - items.get(b).seq || a.localeCompare(b))
  return {
    job: {
      active: true,
      canceled: false,
      error: null,
      dir,
      meetingId: basename(dir),
      langs,
      model: settings.retranslateModel ?? 'auto',
      effort: settings.retranslateEffort ?? 'auto',
      budget: normalizeBudget(settings.retranslateBudget, 8000),
      captions,
      items,
      order,
      total: order.length,
      done: 0,
      failed: [],
      rev: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      finishedAt: null,
    },
  }
}

/** Apply one batch of model output; a line only leaves the queue once all its languages landed. */
function applyRetranslateResults(entries) {
  const job = state.retranslate
  if (!job || !job.active) return { applied: 0, done: 0 }
  const applied = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = job?.items.get(entry?.id)
    if (!item || item.status !== 'open') continue
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (!text || !item.pending.has(entry.lang)) continue
    item.caption.translations = { ...(item.caption.translations ?? {}), [entry.lang]: text }
    item.pending.delete(entry.lang)
    applied.push({ id: item.id, lang: entry.lang, text })
    if (item.pending.size === 0) {
      item.status = 'done'
      job.done += 1
    }
  }
  if (applied.length === 0) return { applied: 0, done: job.done }
  job.updatedAt = Date.now()
  job.rev += 1
  state.retranslateRev = (state.retranslateRev ?? 0) + 1
  if (job.dir === state.dir) {
    // The live meeting: keep the overlay and the transcript in step.
    state.translationRev = (state.translationRev ?? 0) + 1
    for (const entry of applied) {
      const caption = state.captions.find(item => item.id === entry.id)
      if (caption) caption.trRev = state.translationRev
    }
    saveLiveTranslations()
    broadcast({ type: 'translations', items: applied })
  } else {
    try {
      saveTranslations(job.dir, job.captions)
    } catch (error) {
      console.error('[engine] cannot save retranslations:', error.message)
      job.error = 'cannot-save'
    }
  }
  broadcast({ type: 'retranslate', rev: job.rev })
  return { applied: applied.length, done: job.done }
}

/** Lines the host gave up on: they leave the queue and stay visible as failures. */
function reportRetranslateFailures(entries) {
  const job = state.retranslate
  if (!job || !job.active) return 0
  let count = 0
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = job?.items.get(entry?.id)
    if (!item || item.status !== 'open') continue
    item.status = 'failed'
    job.failed.push({
      id: item.id,
      langs: [...item.pending],
      reason: String(entry.reason ?? '').slice(0, 120),
    })
    count += 1
  }
  if (count > 0) {
    job.updatedAt = Date.now()
    job.rev += 1
    broadcast({ type: 'retranslate', rev: job.rev })
  }
  return count
}

function finishRetranslate() {
  const job = state.retranslate
  if (!job || !job.active) return false
  job.active = false
  job.finishedAt = Date.now()
  job.rev += 1
  broadcast({ type: 'retranslate', rev: job.rev })
  console.log(
    `[engine] retranslated ${job.done}/${job.total} captions of ${job.meetingId}` +
      (job.failed.length > 0 ? ` (${job.failed.length} failed)` : ''),
  )
  return true
}

function cancelRetranslate(reason) {
  const job = state.retranslate
  if (!job || !job.active) return false
  job.active = false
  job.canceled = true
  job.error = reason
  job.finishedAt = Date.now()
  job.rev += 1
  broadcast({ type: 'retranslate', rev: job.rev })
  console.log(`[engine] retranslation of ${job.meetingId} canceled: ${reason}`)
  return true
}

/** The next slice of work, oldest first; `pending` narrows to what the line still owes. */
function retranslateQueue(limit) {
  const job = state.retranslate
  if (!job || !job.active) return { ...retranslateView(), items: [] }
  // A host that died mid-call leaves the job active forever; stop crediting it.
  if (Date.now() - job.updatedAt > 10 * 60 * 1000) {
    cancelRetranslate('the translator stopped responding')
    return { ...retranslateView(), items: [] }
  }
  const view = retranslateView()
  const contextCount = normalizeContext(settings.translateContext, 2)
  const items = []
  for (const id of job.order) {
    const item = job.items.get(id)
    if (!item || item.status !== 'open') continue
    items.push({
      id,
      seq: item.seq,
      lang: item.caption.lang,
      text: item.caption.text,
      langs: [...item.pending],
      context: translationContext(job.captions, item.caption, contextCount),
    })
    if (items.length >= limit) break
  }
  return { ...view, items }
}

/**
 * Begin a meeting: fresh directory, fresh segmenter and WAV writer, a reset of
 * every per-meeting field, and the two sidecars.
 *
 * A no-op while already recording; a missing speech model records the reason in
 * `state.modelError` instead of throwing, because both /start and the WS control
 * frame call this.
 */
function startMeeting() {
  if (state.status === 'recording') return
  if (!modelStatus(MODELS).core) {
    state.modelError = '缺少语音识别模型'
    return
  }
  state.modelError = null
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  const dir = join(ROOT, stamp)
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
  if (state.retranslate?.active) cancelRetranslate('a new meeting started')
  state.receivedSamples = 0
  state.firstChunkLogged = false
  // Fresh segmenter per meeting: its sample counter and audio history are per-meeting,
  // otherwise caption timestamps inherit the previous meeting's audio offset.
  segmenter = null
  wavWriter = new WavWriter(join(dir, MEETING_FILES.audio))
  appendFileSync(join(dir, MEETING_FILES.transcript), '')
  // Spawn before the status broadcast so the first /state for this meeting
  // already carries remoteAudioPort for the page to connect to.
  ensureSystemAudio(settings.remoteMeeting === true)
  broadcast({ type: 'status', status: 'recording', dir })
  ensureOverlay(true)
  console.log(`[engine] meeting started → ${dir}`)
}

/**
 * Close the recording: flush the last segment, seal the WAV, write meta.json and
 * open the bounded backfill window.
 */
function stopMeeting() {
  if (state.status !== 'recording') return
  if (segmenter) for (const segment of segmenter.flush()) emit(segment)
  wavWriter?.close()
  wavWriter = null
  writeFileSync(
    join(state.dir, MEETING_FILES.meta),
    JSON.stringify(
      {
        startedAt: new Date(state.startedAt).toISOString(),
        durationSeconds: (Date.now() - state.startedAt) / 1000,
        captions: state.captions.length,
        language: LANGUAGE,
        models: MODELS,
      },
      null,
      2,
    ),
  )
  if (state.startedAt) {
    const wall = (Date.now() - state.startedAt) / 1000
    const audio = (state.receivedSamples ?? 0) / 16000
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
  broadcast({ type: 'status', status: 'idle', dir: state.dir })
  console.log(`[engine] meeting stopped (${state.captions.length} captions)`)
  ensureOverlay(false)
  ensureSystemAudio(false)
  if (state.captions.length > 0) {
    state.refining = false
    const dir = state.dir
    const captions = state.captions.slice()
    // Speaker separation is a manual action now; only the optional Whisper pass runs here.
    setTimeout(() => void finalize(dir, captions), 50)
  }
}

/** Whisper rewrite of the current meeting, shared by the automatic pass and /refine. */
async function runWhisperRefine(dir, captions) {
  state.refining = true
  state.refineSkipped = null
  state.progress = { phase: 'refining', percent: 0, elapsed: 0 }
  broadcast({ type: 'status', status: 'idle', dir, refining: true, progress: state.progress })
  try {
    const { samples } = readWav(join(dir, MEETING_FILES.audio))
    const segments = await transcribeByLanguage({
      models: MODELS,
      samples,
      captions,
      dir,
      threads: Number(settings.threads ?? 14),
      onProgress: fraction => {
        const percent = Math.min(99, Math.round(fraction * 100))
        if (percent <= ((state.progress && state.progress.percent) ?? 0)) return
        state.progress = { phase: 'refining', percent }
        broadcast({ type: 'status', status: 'idle', dir, refining: true, progress: state.progress })
      },
    })
    writeFileSync(
      join(dir, MEETING_FILES.whisperTranscript),
      segments.map(item => JSON.stringify(item)).join('\n') + '\n',
    )
    const merged = assignRefined(captions, segments)
    writeFinalTranscript(dir, captions)
    console.log(`[engine] whisper ${segments.length} segments, refined ${merged.changed} captions`)
  } catch (error) {
    console.error('[engine] whisper refine failed:', error.message)
    state.refineSkipped = { code: 'failed' }
  } finally {
    state.refining = false
    state.progress = null
    broadcast({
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

/** The saved transcript the page reads back: the serialized subset of a caption. */
function writeFinalTranscript(dir, captions) {
  const lines = captions.map(caption =>
    JSON.stringify({
      id: caption.id,
      t0: caption.t0,
      t1: caption.t1,
      text: caption.text,
      lang: caption.lang,
      speaker: caption.speaker ?? null,
      speakerConfidence: caption.speakerConfidence ?? null,
      refined: caption.refined,
    }),
  )
  writeFileSync(join(dir, MEETING_FILES.finalTranscript), lines.join('\n') + '\n')
}

/**
 * Re-cut a finished meeting and write it out as a new one.
 *
 * The live pass cuts on silence alone, so short pauses split sentences and short
 * gaps merge speakers. Redoing the segmentation over the whole file fixes both
 * at once, and transcribing the new segments gives text that matches them. The
 * source meeting is never touched: the result is a sibling directory, so a
 * re-cut that reads worse can simply be deleted.
 *
 * @param {string} dir
 * @returns {Promise<{id: string, captions: number, seconds: number}>}
 */
async function runRecut(dir) {
  const id = basename(dir)
  // The meeting id has to stay a timestamp: the history lists nothing else, and
  // every lookup validates the shape. Provenance lives in meta.json instead.
  const { dir: outDir, at } = freshMeetingDir()
  if (resolvePath(outDir) === resolvePath(dir)) throw new Error('refusing to overwrite the source meeting')
  if (!segmentationAvailable(MODELS)) throw new Error('segmentation model missing')
  const outId = basename(outDir)

  state.recutting = true
  state.recutProgress = { phase: 'recut-segmenting', percent: 0 }
  const report = (phase, fraction) => {
    state.recutProgress = { phase, percent: Math.max(1, Math.min(99, Math.round(fraction * 100))) }
    broadcast({ type: 'status', status: state.status, dir: state.dir, recutting: true, progress: state.recutProgress })
  }
  const started = Date.now()
  try {
    const { samples } = readWav(join(dir, MEETING_FILES.audio))
    const regions = speechRegions(MODELS, samples)
    report('recut-segmenting', 0.04)
    const points = await findChangePoints({
      models: MODELS,
      samples,
      onProgress: fraction => report('recut-segmenting', 0.04 + fraction * 0.46),
    })
    const segments = buildSegments(regions, points)
    const captions = transcribeSegments({
      models: MODELS,
      samples,
      segments,
      onProgress: fraction => report('recut-transcribing', 0.5 + fraction * 0.48),
    })
    if (captions.length === 0) throw new Error('the re-cut produced no captions')

    mkdirSync(outDir, { recursive: true })
    writeFileSync(
      join(outDir, MEETING_FILES.transcript),
      captions.map(caption => JSON.stringify(caption)).join('\n') + '\n',
    )
    const audioTarget = join(outDir, MEETING_FILES.audio)
    if (!existsSync(audioTarget)) {
      try {
        linkSync(join(dir, MEETING_FILES.audio), audioTarget)
      } catch {
        copyFileSync(join(dir, MEETING_FILES.audio), audioTarget)
      }
    }
    writeFileSync(
      join(outDir, MEETING_FILES.meta),
      JSON.stringify(
        {
          // The id is a timestamp, so it should agree with what the list shows.
          startedAt: at.toISOString(),
          captions: captions.length,
          note: `Re-cut of ${id}: segmentation redone over the whole recording, then transcribed again.`,
          recutOf: id,
        },
        null,
        2,
      ) + '\n',
    )

    const seconds = Math.round((Date.now() - started) / 1000)
    console.log(
      `[engine] re-cut ${id} -> ${outId}: ${regions.length} regions, ${points.length} change points, ${captions.length} captions, ${seconds}s`,
    )
    return { id: outId, captions: captions.length, seconds }
  } finally {
    state.recutting = false
    state.recutProgress = null
    broadcast({ type: 'status', status: state.status, dir: state.dir, recutting: false, progress: null })
  }
}

/** Speech seconds per speaker, for the speaker panel and the saved report. */
function speakerGroups(captions) {
  const totals = new Map()
  for (const caption of captions) {
    if (caption.speaker == null) continue
    const bucket = totals.get(caption.speaker) ?? { speaker: caption.speaker, captions: 0, seconds: 0 }
    bucket.captions += 1
    bucket.seconds += Math.max(0, (caption.t1 ?? 0) - (caption.t0 ?? 0))
    totals.set(caption.speaker, bucket)
  }
  return [...totals.values()]
    .sort((a, b) => a.speaker - b.speaker)
    .map(item => ({ ...item, seconds: Number(item.seconds.toFixed(1)) }))
}

function meetingCaptions(dir) {
  return dir === state.dir ? state.captions : readMeetingCaptions(dir)
}

/**
 * Resolve a request's target: a meeting id, a directory directly under ROOT, or
 * the live meeting.
 *
 * Returns an absolute directory path, or null when the payload names something
 * that is not a meeting; a `dir` outside the meetings tree is refused instead of
 * trusted, so a payload cannot point the engine at an arbitrary path.
 *
 * @param {{id?: string, dir?: string}} payload
 * @returns {string|null}
 */
function resolveMeetingTarget(payload = {}) {
  if (typeof payload.id === 'string' && payload.id) return validatedMeetingDir(payload.id)
  if (typeof payload.dir === 'string' && payload.dir) {
    const target = resolvePath(payload.dir)
    return dirname(target) === resolvePath(ROOT) ? target : null
  }
  return state.dir
}

/** A free meeting directory named with the current local time. */
function freshMeetingDir() {
  const pad = value => String(value).padStart(2, '0')
  const now = new Date()
  const base = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  for (let offset = 0; offset < 120; offset++) {
    const at = new Date(now.getTime() + offset * 1000)
    const id = `${base}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
    const dir = join(ROOT, id)
    if (!existsSync(dir)) return { dir, at }
  }
  throw new Error('could not find a free meeting id')
}

/**
 * Write one meeting's speaker report and tell the page about it.
 *
 * The document schema, the revision counter and the broadcast live here so an
 * automatic diarization and a manual merge cannot drift apart.
 *
 * @param {string} dir
 * @param {{quality?: object|null, groups: Array<object>, manual?: boolean}} report
 * @returns {{count: number, groups: Array<object>}}
 */
function saveSpeakers(dir, { quality = null, groups, manual = false }) {
  const count = groups.length
  const document = { version: 2, count, quality, groups, generatedAt: new Date().toISOString() }
  if (manual) document.manual = true
  writeFileSync(join(dir, MEETING_FILES.speakers), JSON.stringify(document, null, 2))
  if (dir === state.dir) {
    state.speakerCount = count
    state.speakerQuality = quality
  }
  state.diarizationRev = (state.diarizationRev ?? 0) + 1
  broadcast({ type: 'speakers', dir, count, quality, rev: state.diarizationRev })
  return { count, groups }
}

/** Persist the labels of a finished diarization pass and refresh the saved transcript. */
function saveSpeakerResult(dir, captions, quality, groups) {
  writeFinalTranscript(dir, captions)
  applySpeakerNames(dir, captions)
  saveSpeakers(dir, { quality, groups })
}

/** Run the embedding + clustering pass on a worker so /state keeps answering. */
function runDiarizationWorker(dir, captions) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./lib/diarize-worker.js', import.meta.url), {
      workerData: {
        models: MODELS,
        wavPath: join(dir, MEETING_FILES.audio),
        captions: captions.map(caption => ({ id: caption.id, t0: caption.t0, t1: caption.t1 })),
        maxSpeakers: DIARIZE_DEFAULTS.maxSpeakers,
        forceSpeakers: Number(settings.expectedSpeakers ?? 0),
        minShare: DIARIZE_DEFAULTS.minShare,
        hostModules: hostModulesDir(),
      },
    })
    const cleanup = () => worker.terminate()
    worker.on('message', message => {
      if (message.type === 'progress') {
        state.diarizeProgress = { done: message.done, total: message.total }
        broadcast({ type: 'status', status: state.status, dir, diarizing: true, progress: state.diarizeProgress })
        return
      }
      if (message.type === 'done') {
        cleanup()
        resolve(message)
        return
      }
      if (message.type === 'error') {
        cleanup()
        reject(new Error(message.message))
      }
    })
    worker.on('error', error => {
      cleanup()
      reject(error)
    })
  })
}

/**
 * Manual speaker separation: embed every caption, cluster them, and either store
 * the labels or refuse to store a result the quality report calls unreliable.
 */
async function startDiarization(dir) {
  if (state.diarizing) return { error: 'busy' }
  if (!diarizationAvailable(MODELS)) return { error: 'models-missing' }
  const captions = meetingCaptions(dir)
  if (!captions.length) return { error: 'no-captions' }
  if (!existsSync(join(dir, MEETING_FILES.audio))) return { error: 'no-audio' }
  const started = Date.now()
  state.diarizing = true
  state.speakerQuality = null
  state.diarizeProgress = { done: 0, total: captions.length }
  broadcast({ type: 'status', status: state.status, dir, diarizing: true, progress: state.diarizeProgress })
  try {
    const result = await runDiarizationWorker(dir, captions)
    const forced = Number(settings.expectedSpeakers ?? 0) > 1
    if (result.quality.lowConfidence && !forced) {
      // Better to show nothing than to show a confident-looking wrong split.
      state.speakerQuality = { ...result.quality, rejected: true }
      console.log(`[engine] diarization rejected: ${JSON.stringify(result.quality)}`)
      broadcast({ type: 'diarization', dir, rejected: true, quality: state.speakerQuality })
      return { ok: false, rejected: true, quality: state.speakerQuality }
    }
    const byId = new Map(result.assignments.map(item => [item.id, item]))
    for (const caption of captions) {
      const assignment = byId.get(caption.id)
      if (!assignment) continue
      if (assignment.speaker == null) {
        delete caption.speaker
        // 0 means "we could not tell"; the page shows a faint “unknown” chip for it.
        caption.speakerConfidence = 0
      } else {
        caption.speaker = assignment.speaker
        caption.speakerConfidence = Number(assignment.confidence.toFixed(2))
      }
    }
    saveSpeakerResult(dir, captions, result.quality, result.groups)
    console.log(
      `[engine] diarized ${result.quality.units} captions / ${result.quality.speakers} speakers` +
        ` (silhouette ${result.quality.silhouette}, max share ${result.quality.maxShare})` +
        ` in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    )
    return { ok: true, quality: result.quality, groups: result.groups }
  } catch (error) {
    console.error('[engine] diarization failed:', error.message)
    state.speakerQuality = { failed: true }
    broadcast({ type: 'diarization', dir, failed: true })
    return { error: 'failed' }
  } finally {
    state.diarizing = false
    state.diarizeProgress = null
    broadcast({ type: 'status', status: state.status, dir, diarizing: false })
  }
}

/** Drop the speaker labels of a meeting (files and in-memory captions). */
function clearDiarization(dir) {
  const captions = meetingCaptions(dir)
  for (const caption of captions) {
    delete caption.speaker
    delete caption.speakerConfidence
    delete caption.speakerName
  }
  rmSync(join(dir, MEETING_FILES.speakers), { force: true })
  rmSync(join(dir, MEETING_FILES.speakerNames), { force: true })
  writeFinalTranscript(dir, captions)
  if (dir === state.dir) {
    state.speakerCount = 0
    state.speakerQuality = null
  }
  state.diarizationRev = (state.diarizationRev ?? 0) + 1
  broadcast({ type: 'speakers', dir, count: 0, quality: null, rev: state.diarizationRev })
}

/** Renumber 1..N in speaking order and carry the saved names along. */
function renumberSpeakers(dir, captions) {
  const order = []
  for (const caption of captions) {
    if (caption.speaker == null) continue
    if (!order.includes(caption.speaker)) order.push(caption.speaker)
  }
  const mapping = new Map(order.map((speaker, index) => [speaker, index + 1]))
  for (const caption of captions) {
    if (caption.speaker == null) continue
    caption.speaker = mapping.get(caption.speaker)
  }
  const names = loadSpeakerNames(dir)
  const next = {}
  for (const [speaker, name] of Object.entries(names)) {
    const mapped = mapping.get(Number(speaker))
    if (mapped) next[String(mapped)] = name
  }
  saveSpeakerNames(dir, next)
  for (const caption of captions) {
    const name = next[String(caption.speaker)]
    if (name) caption.speakerName = name
    else delete caption.speakerName
  }
  return mapping
}

/** Optional Whisper final pass, run after the meeting stops. */
async function finalize(dir, captions) {
  const started = Date.now()
  state.refineSkipped = null
  try {
    const duration = captions.length ? captions[captions.length - 1].t1 : 0
    const maxSeconds = Number(settings.refineMaxMinutes ?? 30) * 60
    if (settings.refine === false) state.refineSkipped = { code: 'off' }
    else if (!whisperAvailable(MODELS)) state.refineSkipped = { code: 'no-model' }
    else if (duration > maxSeconds) {
      state.refineSkipped = {
        code: 'too-long',
        minutes: Math.round(duration / 60),
        max: Number(settings.refineMaxMinutes),
      }
    }
    if (!state.refineSkipped) {
      // runWhisperRefine writes transcript.final.jsonl itself, from the refined
      // captions, so the skip path below is the only other writer.
      await runWhisperRefine(dir, captions)
    } else {
      writeFinalTranscript(dir, captions)
      console.log(`[engine] refine skipped: ${JSON.stringify(state.refineSkipped)}`)
    }
  } catch (error) {
    console.error('[engine] finalize failed:', error.message)
  } finally {
    state.refining = false
    broadcast({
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
 * Transcribe one VAD segment and, if it survives the noise and level gates,
 * append it to the meeting: memory, transcript.jsonl, and the page.
 *
 * @param {{samples: Float32Array, t0: number, t1: number}} segment
 */
function emit(segment) {
  if (!state.dir) return
  const lockedLanguage =
    settings.meetingLanguage && settings.meetingLanguage !== 'auto' ? String(settings.meetingLanguage) : null
  const result = recognizer.transcribe(segment.samples, lockedLanguage ?? LANGUAGE)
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
    id: `s${String(state.seq).padStart(4, '0')}`,
    t0: roundToHundredths(segment.t0),
    t1: roundToHundredths(segment.t1),
    text: result.text,
    lang: lockedLanguage ?? String(result.lang ?? LANGUAGE).replace(/^<\|(.+)\|>$/, '$1'),
    at: Date.now(),
  }
  state.captions.push(caption)
  if (state.captions.length > 5000) state.captions.shift()
  appendFileSync(join(state.dir, MEETING_FILES.transcript), JSON.stringify(caption) + '\n')
  broadcast({ type: 'caption', caption })
  console.log(`[caption ${caption.id}] ${formatTimestamp(caption.t0)} ${caption.text}`)
}

/** The one writer of a meeting's translations.json, live meeting or not. */
function saveTranslations(dir, captions) {
  if (!dir) return
  const map = {}
  for (const caption of captions) {
    if (caption.translations && Object.keys(caption.translations).length > 0) map[caption.id] = caption.translations
  }
  writeFileSync(join(dir, MEETING_FILES.translations), JSON.stringify(map, null, 2))
}

/** Save the live meeting's translations; a failure here must not stop the meeting. */
function saveLiveTranslations() {
  if (!state.dir) return
  try {
    saveTranslations(state.dir, state.captions)
  } catch (error) {
    console.error('[engine] cannot persist translations:', error.message)
  }
}

const sockets = new Set()

/**
 * Send one event to every connected viewer.
 *
 * The sockets in here are the `/ingest` connections; a recorder that has gone
 * away is skipped rather than treated as an error.
 *
 * @param {object} message
 */
function broadcast(message) {
  const data = JSON.stringify(message)
  for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.send(data)
}

/** The overlay's line count, clamped to what the sidecar can draw. */
function overlayLineCount() {
  return Math.max(2, Math.min(5, Number(settings.overlayLines ?? 3) || 3))
}

/**
 * Start or stop the overlay sidecar, which draws the live captions.
 *
 * @param {boolean} running true to run it, false to stop it
 */
function ensureOverlay(running) {
  if (!OVERLAY || !existsSync(OVERLAY)) return
  if (running && !overlayProcess) {
    const child = spawn(
      OVERLAY,
      [
        '--port',
        String(PORT),
        '--token',
        TOKEN,
        '--scale',
        String(Number(settings.overlayScale ?? 1) || 1),
        '--drag',
        settings.overlayDrag === true ? '1' : '0',
        '--lines',
        String(overlayLineCount()),
      ],
      { stdio: 'ignore', detached: false },
    )
    overlayProcess = child
    // A stale child's exit must not clear a newer overlay reference.
    child.on('exit', () => {
      if (overlayProcess === child) overlayProcess = null
    })
  } else if (!running && overlayProcess) {
    const child = overlayProcess
    overlayProcess = null
    child.kill()
  }
}

/** Remote-meeting system audio: a separate sidecar streams the default output. */
let systemAudioProcess = null

/**
 * Start or stop the system-audio sidecar.
 *
 * It is spawned only when the setting is on and the binary shipped; a missing
 * binary simply leaves remoteAudioPort null.
 *
 * @param {boolean} running true to run it, false to stop it
 */
function ensureSystemAudio(running) {
  if (!SYSTEM_AUDIO || !existsSync(SYSTEM_AUDIO)) {
    state.remoteAudioPort = null
    return
  }
  if (running && !systemAudioProcess) {
    const child = spawn(SYSTEM_AUDIO, ['--port', String(PORT + 1), '--engine-port', String(PORT)], {
      stdio: 'ignore',
      windowsHide: true,
    })
    systemAudioProcess = child
    state.remoteAudioPort = PORT + 1
    // A stale child's exit must not clear a newer sidecar reference.
    child.on('exit', code => {
      if (systemAudioProcess !== child) return
      systemAudioProcess = null
      state.remoteAudioPort = null
      if (code !== 0) console.error(`[engine] system audio exited (${code})`)
    })
  } else if (!running) {
    state.remoteAudioPort = null
    if (systemAudioProcess) {
      const child = systemAudioProcess
      systemAudioProcess = null
      try {
        child.kill()
      } catch {}
    }
  }
}

/** One saved meeting, described by the files it owns. */
function meetingSummary(id) {
  const dir = join(ROOT, id)
  let meta = {}
  try {
    meta = JSON.parse(readFileSync(join(dir, MEETING_FILES.meta), 'utf8'))
  } catch {}
  return {
    id,
    startedAt: meta.startedAt ?? id,
    durationSeconds: meta.durationSeconds ?? null,
    captions: readJsonl(join(dir, MEETING_FILES.transcript)).length,
    minutes: existsSync(join(dir, MEETING_FILES.minutes)),
    refined: existsSync(join(dir, MEETING_FILES.whisperTranscript)),
    diarization: existsSync(join(dir, MEETING_FILES.speakers)),
    // A re-cut is an ordinary meeting with a fresh id, so the page needs this to
    // tell it apart and to offer the original or the re-cut as a pair.
    recutOf: meta.recutOf ?? null,
  }
}

/** The saved speaker report (quality + per-speaker totals), when there is one. */
function readSpeakerReport(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, MEETING_FILES.speakers), 'utf8'))
  } catch {
    return null
  }
}

/** Meeting ids are directory names; reject anything that could escape ROOT. */
function validatedMeetingDir(id) {
  if (typeof id !== 'string' || !/^[0-9]{8}-[0-9]{6}$/.test(id)) return null
  const dir = join(ROOT, id)
  return existsSync(dir) ? dir : null
}

/** Decode one path segment; a malformed escape is a client error, not a crash. */
function decodeSegment(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/**
 * Parse a JSONL file into objects, skipping blank lines and a torn tail.
 *
 * A missing file is an empty list: every caller here treats "not written yet"
 * and "empty" the same way.
 *
 * @param {string} path
 * @returns {Array<object>}
 */
function readJsonl(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  const items = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      items.push(JSON.parse(line))
    } catch {
      /* a torn tail line from a crash mid-append */
    }
  }
  return items
}

/** Saved captions prefer the final transcript, which carries speaker/refined. */
function readMeetingCaptions(dir) {
  for (const name of [MEETING_FILES.finalTranscript, MEETING_FILES.transcript]) {
    const captions = readJsonl(join(dir, name))
    if (captions.length > 0) return captions
  }
  return []
}

/** How many items a translate queue may hand out per poll. */
const DEFAULT_QUEUE_LIMIT = 64
const MAX_QUEUE_LIMIT = 400

/**
 * `?limit=`, bounded so one poll cannot ask for the whole meeting.
 *
 * @param {URL} url
 * @returns {number}
 */
function paginationLimit(url) {
  const asked = Number(url.searchParams.get('limit') ?? DEFAULT_QUEUE_LIMIT) || DEFAULT_QUEUE_LIMIT
  return Math.max(1, Math.min(MAX_QUEUE_LIMIT, asked))
}

/**
 * The page runs on another loopback port, so it needs CORS. A page served from
 * the open internet does not, and must not be able to read transcripts from here.
 */
const LOOPBACK_ORIGIN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/
const EXTRA_ORIGIN = process.env.DSH_MEETING_ALLOW_ORIGIN ?? ''

/** The value to echo in `access-control-allow-origin`, or '' for a foreign caller. */
function allowedOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return ''
  return LOOPBACK_ORIGIN.test(origin) || origin === EXTRA_ORIGIN ? origin : ''
}

/** The CORS headers for one caller: the page's own loopback origin, or nothing. */
function corsHeadersFor(req) {
  const origin = allowedOrigin(req)
  return origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}
}

/**
 * Answer one request with JSON, granting CORS only to an allowed origin.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {number} code
 * @param {object} body
 */
function sendJson(req, res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...corsHeadersFor(req) })
  res.end(JSON.stringify(body))
}

/** The largest request body the engine reads; the host posts caption batches, never more. */
const MAX_BODY_BYTES = 1024 * 1024

/**
 * Read one JSON request body and hand the parsed object to `handler`.
 *
 * A malformed body is a 400 and an oversized one a 413, answered here so that no
 * route repeats either. The body is capped so a bad client cannot grow the
 * engine's heap, and a handler that throws still answers instead of leaving the
 * caller waiting.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {(payload: object) => unknown} handler
 */
function readJsonBody(req, res, handler) {
  let body = ''
  let answered = false
  req.on('data', chunk => {
    if (answered) return
    body += chunk
    if (body.length > MAX_BODY_BYTES) {
      answered = true
      body = ''
      req.resume()
      sendJson(req, res, 413, { error: 'body-too-large' })
    }
  })
  req.on('error', error => {
    if (answered) return
    answered = true
    console.error('[engine] request body failed:', error.message)
    sendJson(req, res, 400, { error: 'bad-request' })
  })
  req.on('end', () => {
    if (answered) return
    let payload
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      return sendJson(req, res, 400, { error: 'bad-json' })
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return sendJson(req, res, 400, { error: 'bad-json' })
    }
    try {
      const result = handler(payload)
      if (result && typeof result.then === 'function') {
        result.catch(error => console.error('[engine] request handler failed:', error))
      }
    } catch (error) {
      console.error('[engine] request handler failed:', error?.stack ?? error)
      if (!res.headersSent) sendJson(req, res, 500, { error: 'internal' })
    }
  })
}

/**
 * Dispatch one HTTP request. Every route lives here and nowhere else.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
const handleRequest = (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
  const corsHeaders = corsHeadersFor(req)
  const send = (code, body) => sendJson(req, res, code, body)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...corsHeaders,
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    })
    return res.end()
  }
  if (url.pathname === '/health') return send(200, { ok: true, status: state.status })
  if (url.pathname === '/state') {
    return send(200, {
      status: state.status,
      dir: state.dir,
      startedAt: state.startedAt,
      count: state.captions.length,
      diarizing: state.diarizing,
      diarizeProgress: state.diarizeProgress ?? null,
      speakerQuality: state.speakerQuality,
      diarizationRev: state.diarizationRev ?? 0,
      recutting: state.recutting,
      recutProgress: state.recutProgress ?? null,
      refining: state.refining,
      progress: state.progress ?? null,
      skipped: state.refineSkipped,
      whisper: whisperAvailable(MODELS),
      diarization: diarizationAvailable(MODELS),
      models: modelStatus(MODELS),
      download: state.download ?? null,
      translateTo: settings.translateTo ?? 'off',
      overlayLines: overlayLineCount(),
      minutesModel: settings.minutesModel ?? 'auto',
      minutesLanguage: settings.minutesLanguage ?? 'auto',
      minutesEffort: settings.minutesEffort ?? 'auto',
      expectedSpeakers: Number(settings.expectedSpeakers ?? 0),
      minutesRequest: state.minutesRequest ?? 0,
      minutesGenerating: state.minutesGenerating === true,
      minutesError: state.minutesError ?? null,
      minutesRequestDir: state.minutesRequestDir ?? null,
      translateModel: settings.translateModel ?? 'auto',
      translateEffort: settings.translateEffort ?? 'off',
      translateContext: Number(settings.translateContext ?? 2),
      translateRetry: state.translateRetry ?? 0,
      translation: translationView(),
      retranslateModel: settings.retranslateModel ?? 'auto',
      retranslateEffort: settings.retranslateEffort ?? 'auto',
      retranslateBudget: settings.retranslateBudget ?? 8000,
      retranslate: retranslateView(),
      remoteMeeting: settings.remoteMeeting === true,
      remoteAudioPort: state.remoteAudioPort ?? null,
      llmRoutes: state.llmRoutes,
      speakers: state.speakerCount,
      captions: state.captions.slice(-300),
    })
  }
  if (url.pathname === '/captions') {
    // `since` is inclusive (seq >= N), so a poller can pass back the last seq it
    // saw and never miss a line. `rev` is exclusive and re-sends what changed.
    const since = Number(url.searchParams.get('since') ?? 0)
    const rev = Number(url.searchParams.get('rev') ?? -1)
    const updated = rev >= 0 ? state.captions.filter(c => (c.trRev ?? 0) > rev) : []
    return send(200, {
      status: state.status,
      captions: state.captions.filter(c => c.seq >= since).slice(0, 50),
      rev: state.translationRev ?? 0,
      updated: updated.map(c => ({ id: c.id, translations: c.translations })),
    })
  }
  if (url.pathname === '/minutes') {
    let minutes = null
    if (state.dir) {
      try {
        minutes = readFileSync(join(state.dir, MEETING_FILES.minutes), 'utf8')
      } catch {
        minutes = null
      }
    }
    return send(200, { dir: state.dir, minutes })
  }
  if (url.pathname === '/translations' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const items = Array.isArray(payload.items) ? payload.items : []
      const byId = new Map(state.captions.map(caption => [caption.id, caption]))
      const touched = new Set()
      const ids = new Set()
      let applied = 0
      for (const item of items) {
        const caption = byId.get(item.id)
        const text = typeof item.text === 'string' ? item.text.trim() : ''
        if (!caption || !text) continue
        const lang = String(item.lang ?? item.target ?? '')
        if (!lang) continue
        caption.translations = { ...(caption.translations ?? {}), [lang]: text }
        touched.add(caption)
        ids.add(caption.id)
        applied++
      }
      if (applied > 0) {
        state.translationRev = (state.translationRev ?? 0) + 1
        for (const caption of touched) caption.trRev = state.translationRev
      }
      if (state.dir && applied > 0) saveLiveTranslations()
      broadcast({ type: 'translations', items })
      send(200, { applied, ids: [...ids] })
    })
    return
  }
  if (url.pathname === '/translate/queue') {
    const limit = paginationLimit(url)
    const newest = Math.max(1, Math.min(40, Number(url.searchParams.get('newest') ?? 8) || 8))
    const targets = Array.isArray(settings.translateTo) ? settings.translateTo : []
    const contextCount = normalizeContext(settings.translateContext, 2)
    const view = translationView()
    const captions = state.captions
    const pending = []
    // `off` is the whole point of the gate: a finished meeting outside its
    // window, or one restored from disk, hands the host nothing to translate.
    if (view.mode !== 'off') {
      for (const caption of captions) {
        const missing = autoMissing(caption, targets, targetEpoch)
        if (missing.length > 0) pending.push({ caption, missing })
      }
    }
    // Oldest first for the backfill, but always keep the newest ones: those are the
    // captions the overlay is showing while the meeting is recorded.
    const picked = new Map()
    for (const item of pending.slice(0, limit)) picked.set(item.caption.id, item)
    for (const item of pending.slice(-newest)) picked.set(item.caption.id, item)
    return send(200, {
      dir: state.dir,
      status: state.status,
      mode: view.mode,
      maxSeq: captions.length > 0 ? captions[captions.length - 1].seq : 0,
      targets,
      translateModel: settings.translateModel ?? 'auto',
      translateEffort: settings.translateEffort ?? 'off',
      overlayLines: overlayLineCount(),
      retry: state.translateRetry ?? 0,
      counts: { pending: view.pending, waiting: view.waiting, failed: view.failed, missing: view.missing },
      captions: [...picked.values()]
        .sort((a, b) => a.caption.seq - b.caption.seq)
        .map(item => ({
          id: item.caption.id,
          seq: item.caption.seq,
          lang: item.caption.lang,
          text: item.caption.text,
          missing: item.missing,
          context: translationContext(captions, item.caption, contextCount),
        })),
    })
  }
  if (url.pathname === '/translate/retry' && req.method === 'POST') {
    // The host watches this token and clears its attempt bookkeeping on the next tick.
    state.translateRetry = (state.translateRetry ?? 0) + 1
    state.translateProgress = null
    return send(200, { retry: state.translateRetry })
  }
  // —— Manual retranslation: the engine owns the job, the host owns the model ——
  if (url.pathname === '/translate/retranslate/queue') {
    return send(200, retranslateQueue(paginationLimit(url)))
  }
  if (url.pathname === '/translate/retranslate/start' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      if (state.retranslate?.active) return send(409, { error: 'already-running' })
      const built = buildRetranslateJob(payload)
      if (built.error) return send(built.status ?? 400, { error: built.error })
      state.retranslate = built.job
      // The manual pass supersedes the automatic one for this meeting: its
      // failure list is what the page was showing, and it is about to be redone.
      if (built.job.dir === state.dir) {
        state.backfillUntil = null
        state.translateProgress = null
      }
      state.retranslateRev = (state.retranslateRev ?? 0) + 1
      console.log(
        `[engine] retranslating ${built.job.meetingId}: ${built.job.total} captions → ${built.job.langs.join(',')}`,
      )
      broadcast({ type: 'retranslate', rev: 0 })
      return send(202, retranslateView())
    })
    return
  }
  if (url.pathname === '/translate/retranslate/results' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const applied = applyRetranslateResults(payload.items)
      return send(200, { ...applied, ...retranslateView() })
    })
    return
  }
  if (url.pathname === '/translate/retranslate/progress' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const failed = reportRetranslateFailures(payload.failed)
      return send(200, { failed, ...retranslateView() })
    })
    return
  }
  if (url.pathname === '/translate/retranslate/finish' && req.method === 'POST') {
    return send(200, { finished: finishRetranslate(), ...retranslateView() })
  }
  if (url.pathname === '/translate/retranslate/cancel' && req.method === 'POST') {
    return send(200, { canceled: cancelRetranslate('canceled by the page'), ...retranslateView() })
  }
  if (url.pathname === '/translate/progress' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const failed = Array.isArray(payload.failed)
        ? payload.failed
            .filter(item => item && typeof item.id === 'string')
            .slice(0, 500)
            .map(item => ({
              id: item.id,
              langs: Array.isArray(item.langs) ? item.langs.filter(lang => typeof lang === 'string') : [],
              reason: String(item.reason ?? '').slice(0, 120),
            }))
        : []
      state.translateProgress = {
        dir: typeof payload.dir === 'string' ? payload.dir : state.dir,
        failed,
        at: Date.now(),
      }
      return send(200, { failed: failed.length })
    })
    return
  }
  if (url.pathname === '/llm/routes' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const routes = Array.isArray(payload.routes) ? payload.routes : []
      state.llmRoutes = routes
        .filter(route => typeof route?.provider === 'string' && typeof route?.model === 'string')
        .map(route => ({ provider: route.provider, model: route.model, name: String(route.name ?? route.model) }))
      send(200, { routes: state.llmRoutes.length })
    })
    return
  }
  if (url.pathname === '/meetings') {
    let ids = []
    try {
      ids = readdirSync(ROOT, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^[0-9]{8}-[0-9]{6}$/.test(entry.name))
        .map(entry => entry.name)
    } catch {}
    return send(200, { meetings: ids.sort().reverse().map(meetingSummary) })
  }
  if (url.pathname.startsWith('/meetings/') && url.pathname.endsWith('/clip') && req.method === 'GET') {
    const id = decodeSegment(url.pathname.slice('/meetings/'.length, -'/clip'.length))
    if (!id) return send(400, { error: 'bad-meeting-id' })
    const dir = validatedMeetingDir(id)
    if (!dir) return send(404, { error: 'no-such-meeting' })
    const audio = join(dir, MEETING_FILES.audio)
    if (!existsSync(audio)) return send(404, { error: 'no-audio' })
    const t0 = Number(url.searchParams.get('t0') ?? 0)
    const t1 = Number(url.searchParams.get('t1') ?? t0)
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) return send(400, { error: 'bad-range' })
    // Half a second of lead-in and tail so the line does not start or end clipped.
    const start = Math.max(0, Math.min(t0, t1) - 0.5)
    const end = Math.max(t0, t1) + 0.5
    try {
      const clip = readWavClip(audio, start, end)
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': clip.buffer.length,
        ...corsHeaders,
        'cache-control': 'no-store',
      })
      return res.end(clip.buffer)
    } catch (error) {
      console.error('[engine] clip failed:', error.message)
      return send(400, { error: 'cannot-read-audio' })
    }
  }
  if (url.pathname.startsWith('/meetings/') && req.method === 'GET') {
    const id = decodeSegment(url.pathname.slice('/meetings/'.length))
    if (!id) return send(400, { error: 'bad-meeting-id' })
    const dir = validatedMeetingDir(id)
    if (!dir) return send(404, { error: 'no-such-meeting' })
    let minutes = null
    try {
      minutes = readFileSync(join(dir, MEETING_FILES.minutes), 'utf8')
    } catch {}
    const captions = readMeetingCaptions(dir)
    applySpeakerNames(dir, captions)
    applyTranslations(dir, captions)
    const report = readSpeakerReport(dir)
    return send(200, {
      meeting: meetingSummary(id),
      captions,
      minutes,
      speakers: report
        ? { count: report.count ?? 0, quality: report.quality ?? null, groups: report.groups ?? [] }
        : null,
    })
  }
  if (url.pathname === '/speakers/registry' && req.method === 'GET') {
    return send(200, { names: loadNameBook() })
  }
  if (url.pathname === '/speakers/registry/remove' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const target = String(payload.name ?? '')
        .trim()
        .toLowerCase()
      const names = loadNameBook().filter(name => name.toLowerCase() !== target)
      saveNameBook(names)
      return send(200, { names })
    })
    return
  }
  if (url.pathname === '/speakers/rename' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const dir = payload.id ? validatedMeetingDir(String(payload.id)) : state.dir
      if (!dir) return send(404, { error: 'no-such-meeting' })
      const speaker = Number(payload.speaker)
      const name = String(payload.name ?? '').trim()
      if (!Number.isInteger(speaker) || speaker <= 0) return send(400, { error: 'bad-speaker' })
      const names = loadSpeakerNames(dir)
      if (name) names[String(speaker)] = name
      else delete names[String(speaker)]
      saveSpeakerNames(dir, names)
      if (name) rememberName(name)
      for (const caption of state.captions) {
        if (caption.speaker !== speaker) continue
        if (name) caption.speakerName = name
        else delete caption.speakerName
      }
      broadcast({ type: 'speakers', names })
      return send(200, { names })
    })
    return
  }
  if (url.pathname === '/minutes/generating' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      state.minutesGenerating = payload.generating === true
      return send(200, { generating: state.minutesGenerating })
    })
    return
  }
  if (url.pathname === '/minutes/generate' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      if (state.minutesGenerating) return send(409, { error: 'already-generating' })
      const id = payload.id ? String(payload.id) : null
      const dir = id ? validatedMeetingDir(id) : state.dir
      if (!dir) return send(404, { error: 'no-such-meeting' })
      state.minutesRequest = (state.minutesRequest ?? 0) + 1
      state.minutesRequestDir = dir
      state.minutesError = null
      return send(202, { requested: true, dir })
    })
    return
  }
  if (url.pathname === '/minutes/generated' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      if (!payload.dir || payload.dir === state.minutesRequestDir) state.minutesRequestDir = null
      if (typeof payload.error === 'string' && payload.error) {
        state.minutesError = { dir: payload.dir ?? state.dir, message: payload.error.slice(0, 300), at: Date.now() }
      } else if (!payload.dir || state.minutesError?.dir === payload.dir) {
        state.minutesError = null
      }
      return send(200, { ok: true })
    })
    return
  }
  if (url.pathname === '/recut' && req.method === 'POST') {
    readJsonBody(req, res, async payload => {
      if (state.recutting) return send(409, { error: 'already-recutting' })
      const dir = resolveMeetingTarget(payload)
      if (!dir) return send(400, { error: 'no-meeting' })
      if (!existsSync(join(dir, MEETING_FILES.audio))) return send(400, { error: 'no-audio' })
      if (!segmentationAvailable(MODELS)) return send(200, { available: false, reason: 'no-model' })
      // The package loads once at start-up, so a model that arrived afterwards
      // cannot be served until the engine restarts; a package that failed to
      // load is a different problem and says so.
      if (!ortReady) return send(200, { available: false, reason: ortWanted ? 'no-engine' : 'restart' })
      try {
        const result = await runRecut(dir)
        return send(200, { available: true, ok: true, ...result })
      } catch (error) {
        console.error('[engine] re-cut failed:', error.message)
        return send(500, { error: error.message })
      }
    })
    return
  }
  if (url.pathname === '/meetings/delete' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const ids = payload.ids ?? []
      if (!Array.isArray(ids) || ids.length === 0) return send(400, { error: 'nothing-to-delete' })
      if (state.status === 'recording') return send(409, { error: 'stop the meeting first' })
      const deleted = []
      const failed = []
      for (const id of ids) {
        const dir = validatedMeetingDir(id)
        if (!dir) {
          failed.push(id)
          continue
        }
        try {
          rmSync(dir, { recursive: true, force: true })
          deleted.push(id)
          // A job writing into a deleted directory would fail on every batch.
          if (state.retranslate?.dir === dir) cancelRetranslate('the meeting was deleted')
          if (state.dir === dir) {
            state.dir = null
            state.captions = []
            state.seq = 0
            state.speakerCount = 0
          }
        } catch {
          failed.push(id)
        }
      }
      console.log(`[engine] deleted ${deleted.length} meetings, ${failed.length} failed`)
      return send(200, { deleted, failed })
    })
    return
  }
  if (url.pathname === '/settings') {
    if (req.method === 'GET') return send(200, settings)
    readJsonBody(req, res, patch => {
      const previousTargets = Array.isArray(settings.translateTo) ? [...settings.translateTo] : []
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (key in patch) settings[key] = patch[key]
      }
      settings.translateTo = normalizeTargets(settings.translateTo)
      settings.translateEffort = normalizeEffort(settings.translateEffort, 'off')
      settings.minutesEffort = normalizeEffort(settings.minutesEffort, 'auto')
      settings.retranslateEffort = normalizeEffort(settings.retranslateEffort, 'auto')
      settings.translateContext = normalizeContext(settings.translateContext, 2)
      settings.retranslateBudget = normalizeBudget(settings.retranslateBudget, 8000)
      settings.remoteMeeting = settings.remoteMeeting === true
      // A language turned on from now on only covers lines spoken from now on.
      // That is what keeps a settings change from turning a finished meeting
      // (or its earlier lines) into automatic work.
      targetEpoch = epochsFor(previousTargets, settings.translateTo, targetEpoch, Date.now())
      saveSettings()
      if (('overlayScale' in patch || 'overlayDrag' in patch || 'overlayLines' in patch) && overlayProcess) {
        const wasRecording = state.status === 'recording'
        overlayProcess.kill()
        overlayProcess = null
        if (wasRecording) ensureOverlay(true)
      }
      send(200, settings)
    })
    return
  }
  if (url.pathname === '/models/download' && req.method === 'POST') {
    if (state.download && state.download.active) return send(409, { error: 'busy' })
    readJsonBody(req, res, want => {
      const installed = modelStatus(MODELS)
      const plan = {
        core: want.core === true && !installed.core,
        diarization: want.diarization === true && !installed.diarization,
        whisper: want.whisper === true && !installed.whisper,
        segmentation: want.segmentation === true && !installed.segmentation,
      }
      if (!plan.core && !plan.diarization && !plan.whisper && !plan.segmentation)
        return send(400, { error: 'nothing-to-download' })
      state.download = { active: true, label: '准备中', received: 0, total: 0 }
      send(202, { started: true })
      downloadModels({
        models: MODELS,
        want: plan,
        onProgress: progress => {
          state.download = { active: true, ...progress }
        },
      })
        .then(() => {
          state.download = { active: false, label: '完成', received: 0, total: 0, done: true }
          console.log('[engine] models downloaded:', JSON.stringify(modelStatus(MODELS)))
        })
        .catch(error => {
          state.download = { active: false, label: error.message, received: 0, total: 0, failed: true }
          console.error('[engine] model download failed:', error.message)
        })
    })
    return
  }
  if (url.pathname === '/refine' && req.method === 'POST') {
    if (state.refining) return send(409, { error: 'already-refining' })
    if (!whisperAvailable(MODELS)) return send(400, { error: 'whisper-missing' })
    if (!state.dir || state.captions.length === 0) return send(400, { error: 'no-meeting' })
    void runWhisperRefine(state.dir, state.captions)
    return send(202, { started: true })
  }
  if (url.pathname === '/diarize' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      if (state.diarizing) return send(409, { error: 'already-diarizing' })
      if (state.refining) return send(409, { error: 'already-refining' })
      if (state.status === 'recording') return send(409, { error: 'stop the meeting first' })
      if (!diarizationAvailable(MODELS)) return send(400, { error: 'diarization-model-missing' })
      const dir = payload.id ? validatedMeetingDir(String(payload.id)) : state.dir
      if (!dir) return send(404, { error: 'no-such-meeting' })
      if (!existsSync(join(dir, MEETING_FILES.audio))) return send(400, { error: 'no-audio' })
      void startDiarization(dir)
      return send(202, { started: true })
    })
    return
  }
  if (url.pathname === '/diarize/delete' && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      if (state.diarizing) return send(409, { error: 'already-diarizing' })
      const dir = payload.id ? validatedMeetingDir(String(payload.id)) : state.dir
      if (!dir) return send(404, { error: 'no-such-meeting' })
      clearDiarization(dir)
      return send(200, { ok: true })
    })
    return
  }
  if ((url.pathname === '/speakers/assign' || url.pathname === '/speakers/merge') && req.method === 'POST') {
    readJsonBody(req, res, payload => {
      const dir = payload.id ? validatedMeetingDir(String(payload.id)) : state.dir
      if (!dir) return send(404, { error: 'no-such-meeting' })
      const captions = meetingCaptions(dir)
      const report = readSpeakerReport(dir)
      const quality = report?.quality ?? null

      if (url.pathname === '/speakers/merge') {
        const from = Number(payload.from)
        const to = Number(payload.to)
        if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0 || from === to) {
          return send(400, { error: 'bad-speakers' })
        }
        let touched = 0
        for (const caption of captions) {
          if (caption.speaker !== from) continue
          caption.speaker = to
          caption.speakerConfidence = 1
          touched += 1
        }
        if (touched === 0) return send(400, { error: 'nothing-to-merge' })
        renumberSpeakers(dir, captions)
        const groups = speakerGroups(captions)
        writeFinalTranscript(dir, captions)
        saveSpeakers(dir, { quality, groups, manual: true })
        return send(200, { ok: true, count: groups.length, groups })
      }

      const caption = captions.find(item => item.id === payload.captionId)
      if (!caption) return send(404, { error: 'no-such-caption' })
      const target = payload.speaker
      if (target === 'none') {
        delete caption.speaker
        delete caption.speakerConfidence
      } else {
        let number
        if (target === 'new') {
          const used = captions.map(item => Number(item.speaker) || 0)
          number = Math.max(0, ...used) + 1
        } else {
          number = Number(target)
        }
        if (!Number.isInteger(number) || number <= 0 || number > 99) return send(400, { error: 'bad-speaker' })
        caption.speaker = number
        caption.speakerConfidence = 1
      }
      const groups = speakerGroups(captions)
      writeFinalTranscript(dir, captions)
      saveSpeakers(dir, { quality, groups, manual: true })
      return send(200, { ok: true, count: groups.length, groups })
    })
    return
  }
  if (url.pathname === '/start' || url.pathname === '/stop') {
    if (TOKEN && url.searchParams.get('token') !== TOKEN) return send(403, { error: 'bad-token' })
    if (url.pathname === '/start') {
      if (!modelStatus(MODELS).core) return send(400, { error: 'models-missing' })
      startMeeting()
    } else {
      stopMeeting()
    }
    return send(200, { status: state.status, dir: state.dir })
  }
  send(404, { error: 'not-found' })
}

const server = http.createServer((req, res) => {
  try {
    handleRequest(req, res)
  } catch (error) {
    // One bad request must never take down a recording in progress.
    console.error('[engine] request failed:', error?.stack ?? error)
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'internal', message: String(error?.message ?? error) }))
  }
})
server.on('error', error => {
  console.error('[engine] cannot serve:', error.message)
  process.exit(1)
})

// A failed background job loses one meeting's work; an unhandled rejection would
// take the whole engine, and the recording in progress, with it.
process.on('unhandledRejection', error => console.error('[engine] unhandled rejection:', error))

const wss = new WebSocketServer({
  server,
  path: '/ingest',
  // A browser always sends Origin; the native overlay does not. Refusing only a
  // present, foreign Origin at the handshake keeps the overlay working while a
  // web page cannot open this socket — WebSocket upgrades are not subject to CORS.
  verifyClient: ({ req }) => !req.headers.origin || Boolean(allowedOrigin(req)),
})
wss.on('connection', (socket, req) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
  if (TOKEN && url.searchParams.get('token') !== TOKEN) return socket.close(1008, 'bad token')
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  socket.on('message', (data, isBinary) => {
    if (!isBinary) {
      try {
        const message = JSON.parse(data.toString())
        if (message.type === 'stop') stopMeeting()
        if (message.type === 'start') startMeeting()
        if (message.type === 'stats') {
          state.clientStats = message
          console.log(
            `[engine] client stats sent=${Number(message.sent).toFixed(1)}s dropped=${Number(message.dropped).toFixed(1)}s reconnects=${message.reconnects} queue=${Number(message.queued).toFixed(1)}s state=${message.state} hidden=${message.hidden} focused=${message.focused ?? ''}`,
          )
        }
      } catch {
        /* ignore malformed control frames */
      }
      return
    }
    if (state.status !== 'recording') return
    let speech
    try {
      speech = ensureSpeech()
    } catch (error) {
      if (state.modelError !== error.message) {
        state.modelError = error.message
        broadcast({ type: 'error', error: error.message })
      }
      return
    }
    const samples = pcm16ToFloat(data)
    if (!state.firstChunkLogged) {
      state.firstChunkLogged = true
      console.log(`[engine] first audio chunk ${data.length} bytes`)
    }
    state.receivedSamples = (state.receivedSamples ?? 0) + samples.length
    if (wavWriter) wavWriter.write(samples)
    for (const segment of speech.segmenter.feed(samples)) emit(segment)
  })
})

/**
 * Restore the newest meeting so the panel still shows it after a restart.
 *
 * The transcript is the source; speaker and refinement state comes from the
 * final transcript when one was written, and translations from their own file.
 */
function loadLatestMeeting() {
  try {
    const names = readdirSync(ROOT, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
    const name = names[names.length - 1]
    if (!name) return
    const dir = join(ROOT, name)
    const captions = readJsonl(join(dir, MEETING_FILES.transcript))
    if (!captions.length) return
    state.captions = captions
    state.seq = captions[captions.length - 1].seq
    state.dir = dir
    state.speakerQuality = readSpeakerReport(dir)?.quality ?? null
    applySpeakerNames(dir, captions)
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
    applyTranslations(dir, captions)
    console.log(`[engine] restored ${name} (${captions.length} captions)`)
  } catch {
    /* no previous meeting */
  }
}

/**
 * Older minutes ended with a transcript block the engine appended itself.
 * New minutes are text only, so drop that block where it is provably ours:
 * the legacy heading immediately followed by our `<a id="sNNNN">` lines.
 */
function stripLegacyTranscriptBlock(text) {
  const headings = ['## 全文转写', '## 全文文字起こし', '## Full transcript']
  for (const heading of headings) {
    const marker = `\n${heading}\n`
    const at = text.indexOf(marker)
    if (at < 0) continue
    const rest = text.slice(at + marker.length).replace(/^\s*\n/, '')
    if (!/^<a id="s\d{4}"><\/a>/.test(rest)) continue
    return `${text.slice(0, at).replace(/\s+$/, '')}\n`
  }
  return null
}

/** One-time cleanup of the minutes files written by older versions. */
function migrateMinutes() {
  let changed = 0
  try {
    for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9]{8}-[0-9]{6}$/.test(entry.name)) continue
      const file = join(ROOT, entry.name, MEETING_FILES.minutes)
      if (!existsSync(file)) continue
      try {
        const text = readFileSync(file, 'utf8')
        const stripped = stripLegacyTranscriptBlock(text)
        if (stripped === null) continue
        writeFileSync(file, stripped)
        changed += 1
      } catch {}
    }
  } catch {}
  if (changed > 0) console.log(`[engine] removed the legacy transcript block from ${changed} minutes file(s)`)
}

loadLatestMeeting()
migrateMinutes()

server.listen(PORT, '127.0.0.1', () => {
  console.log(
    `[engine] listening on http://127.0.0.1:${PORT} (models=${MODELS}, host_modules=${hostModulesDir() || 'none'})`,
  )
})

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

/** Close the recording properly, then exit; a signal must not leave a half-written WAV. */
function shutdown() {
  try {
    stopMeeting()
  } catch {}
  server.close()
  process.exit(0)
}

/**
 * Convert one binary ingest frame from PCM16 little-endian to float samples.
 *
 * @param {Buffer} buf
 * @returns {Float32Array}
 */
function pcm16ToFloat(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const samples = new Float32Array(Math.floor(buf.byteLength / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}

/**
 * Parse `--flag value` / `--flag` pairs into an object.
 *
 * A flag with no value becomes the string 'true', which is what makes `--refine`
 * work as a boolean; unknown flags are kept rather than rejected, because the
 * host passes its whole argv through.
 *
 * @param {string[]} list
 * @returns {Record<string, string>}
 */
function parseArgs(list) {
  const out = {}
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item.startsWith('--')) continue
    const key = item.slice(2)
    const value = list[i + 1] !== undefined && !list[i + 1].startsWith('--') ? list[++i] : 'true'
    out[key] = value
  }
  return out
}
