/**
 * Meeting engine: mic PCM in, live captions/transcript out.
 *
 * This file is the process, not the API: it parses the flags, loads the two
 * native packages, builds one runtime, mounts the route table and owns `/ingest`.
 * The routes themselves live in `routes/`, one module per resource, and their
 * order in `routeTable` is the order they are tried.
 *
 * `/ingest` is the one WebSocket: binary PCM16LE 16 kHz mono frames in, JSON
 * control frames (start/stop/stats) and caption events back.
 */
import http from 'node:http'
import { mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../lib/contracts.js'
import { setHostModules, hostModulesDir, loadPackage } from './lib/deps.js'
import { diarizationAvailable } from './lib/diarize-model.js'
import { segmentationAvailable } from './lib/recut.js'
import { loadOrt, ortInstalled } from './lib/ort-runtime.js'
import { pcm16ToFloat } from './capture.js'
import { parseTrackQuery } from './lib/tracks.js'
import { allowedOrigin, bearerToken, corsHeadersFor, flattenRoutes, matchPattern, sameToken, sendJson } from './http.js'
import { createRuntime } from './runtime.js'
import { killStaleSidecars } from './sidecars.js'
import { statusRoutes } from './routes/status.js'
import { captionRoutes } from './routes/captions.js'
import { translateRoutes } from './routes/translate.js'
import { meetingRoutes } from './routes/meetings.js'
import { speakerRoutes } from './routes/speakers.js'
import { minuteRoutes } from './routes/minutes.js'
import { settingsRoutes } from './routes/settings.js'
import { modelRoutes } from './routes/models.js'
import { recordingRoutes } from './routes/recording.js'
import { systemAudioRoutes } from './routes/system-audio.js'
import { voiceprintRoutes } from './routes/voiceprints.js'
import { migrateMinutes } from './recut-job.js'

const args = parseArgs(process.argv.slice(2))
setHostModules(args['host-modules'] ?? process.env.DSH_HOST_MODULES)
const { WebSocketServer, WebSocket } = loadPackage('ws')

const PORT = Number(args.port ?? DEFAULT_ENGINE_PORT)
const MODELS = args.models
const ROOT = args.root ?? join(process.cwd(), 'meetings')
const TOKEN = args.token ?? process.env.DSH_MEETING_TOKEN ?? ''

if (!MODELS) {
  console.error('meeting-engine: --models is required')
  process.exit(2)
}
if (!TOKEN) {
  console.error('meeting-engine: --token or DSH_MEETING_TOKEN is required')
  process.exit(2)
}

/**
 * Where the engine keeps its own files rather than meeting data: settings.json and
 * the cross-meeting speaker name book.
 *
 * Defaults to the models directory's parent, which is where both files have always
 * been; `--data` moves them out of a plugin install that the next install may wipe.
 * Both files are read and written through this one value.
 */
const DATA_ROOT = args.data ?? dirname(MODELS)
// `--data` may name a directory that does not exist yet; creating it here is what
// makes the flag work on a fresh path instead of failing on the first save.
mkdirSync(DATA_ROOT, { recursive: true })
// The downloaded ONNX Runtime is cache, not user state: `--cache` moves it out
// of the data directory so clearing the cache never touches settings or names.
// Unset keeps the pre-split layout for standalone engine callers.
const CACHE_ROOT = args.cache ?? DATA_ROOT
mkdirSync(CACHE_ROOT, { recursive: true })

/**
 * sherpa-onnx-node and onnxruntime-node each bundle their own ONNX Runtime, and
 * whichever one loads second in a process fails to bind — "The operating system
 * cannot run %1." Recording loads sherpa, so a re-cut could only ever run in an
 * engine that had never recorded anything.
 *
 * Loading ours at start-up fixes the order. It costs the DLL in every engine, so it
 * only happens when a model that needs it (re-cut or speaker separation) and the
 * runtime are present; the runtime is loaded again as soon as a download arrives.
 */
const ortWanted = segmentationAvailable(MODELS) || diarizationAvailable(MODELS)
let ortReady = false
if (ortWanted && ortInstalled(CACHE_ROOT)) {
  try {
    loadOrt(CACHE_ROOT)
    ortReady = true
  } catch (error) {
    console.warn(
      '[engine] onnxruntime-node is unusable, the re-cut and speaker separation will be disabled:',
      error.message,
    )
  }
}

const runtime = createRuntime({
  port: PORT,
  models: MODELS,
  root: ROOT,
  dataRoot: DATA_ROOT,
  cacheRoot: CACHE_ROOT,
  token: TOKEN,
  overlayPath: args.overlay ?? '',
  systemAudioPath: args['system-audio'] ?? '',
  language: args.language ?? 'auto',
  segmentSeconds: Number(args['segment-seconds'] ?? 12),
  ortReady,
  ortWanted,
  webSocket: WebSocket,
})

/**
 * The route table, in the order it is tried.
 *
 * Order is behaviour wherever two paths can match one request; within each module
 * the original order is kept, and the only cross-module overlap (`/meetings*`) is
 * resolved by method inside a single module.
 */
const routeTable = flattenRoutes([
  statusRoutes,
  captionRoutes,
  translateRoutes,
  meetingRoutes,
  speakerRoutes,
  minuteRoutes,
  settingsRoutes,
  modelRoutes,
  voiceprintRoutes,
  recordingRoutes,
  systemAudioRoutes,
])

/**
 * Dispatch one HTTP request: preflight, then the table, then 404.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', `http://${ENGINE_HOST}:${PORT}`)
  if (req.method === 'OPTIONS') {
    if (req.headers.origin && !allowedOrigin(req)) return sendJson(req, res, 403, { error: 'bad-origin' })
    res.writeHead(204, {
      ...corsHeadersFor(req),
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    })
    return res.end()
  }
  if (req.headers.origin && !allowedOrigin(req)) return sendJson(req, res, 403, { error: 'bad-origin' })
  // `/health` is the sidecar watchdog's liveness probe. The system-audio helper
  // reports through its own per-launch token in the body, not the engine token.
  // Every other route, including reads, needs the per-launch bearer capability.
  const publicRoute = url.pathname === '/health' || url.pathname === '/system-audio/status'
  if (!publicRoute) {
    const supplied = bearerToken(req) || url.searchParams.get('token') || ''
    if (!sameToken(TOKEN, supplied)) return sendJson(req, res, 401, { error: 'unauthorized' })
  }
  for (const route of routeTable) {
    if (route.method !== '*' && route.method !== req.method) continue
    const params = route.match ? route.match(url.pathname) : matchPattern(route.pattern, url.pathname)
    if (!params) continue
    return route.handler(runtime, req, res, params, url)
  }
  sendJson(req, res, 404, { error: 'not-found' })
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
  verifyClient: ({ req }) => {
    if (req.headers.origin && !allowedOrigin(req)) return false
    const url = new URL(req.url ?? '/', `http://${ENGINE_HOST}:${PORT}`)
    return sameToken(runtime.token, url.searchParams.get('token') || '')
  },
})
wss.on('connection', (socket, req) => {
  const url = new URL(req.url ?? '/', `http://${ENGINE_HOST}:${PORT}`)
  const trackInfo = parseTrackQuery(url.searchParams.has('tracks') ? url.searchParams.get('tracks') : null)
  if (!trackInfo.ok) return socket.close(1008, 'bad tracks')
  runtime.sockets.add(socket)
  socket.on('close', () => runtime.sockets.delete(socket))
  socket.on('message', (data, isBinary) => onIngestFrame(socket, data, isBinary, trackInfo))
})

/**
 * One frame from a recorder: a JSON control message, or audio to record.
 *
 * A control frame is best-effort — a malformed one is dropped rather than closing
 * the socket, because the same socket is carrying the audio.
 *
 * @param {import('ws').WebSocket} socket
 * @param {Buffer} data
 * @param {boolean} isBinary
 */
function onIngestFrame(socket, data, isBinary, trackInfo = { legacy: true, tracks: [] }) {
  const { state } = runtime
  if (!isBinary) {
    try {
      const message = JSON.parse(data.toString())
      if (message.type === 'stop') runtime.capture.stop()
      if (message.type === 'start') runtime.capture.start()
      if (message.type === 'stats') {
        state.clientStats = message
        console.log(
          `[engine] client stats sent=${Number(message.sent).toFixed(1)}s dropped=${Number(message.dropped).toFixed(1)}s reconnects=${message.reconnects} queue=${Number(message.queued).toFixed(1)}s state=${message.state} hidden=${message.hidden} focused=${message.focused ?? ''} rate=${message.rate ?? '?'} peak=${Number(message.peak ?? 0).toFixed(2)} remotePeak=${Number(message.remotePeak ?? 0).toFixed(2)} remoteDropped=${Number(message.remoteDropped ?? 0)} mic=${JSON.stringify(message.mic ?? '')}`,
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
    speech = runtime.capture.ensureSpeech()
  } catch (error) {
    if (state.modelError !== error.message) {
      state.modelError = error.message
      runtime.broadcast({ type: 'error', error: error.message })
    }
    return
  }
  if (!trackInfo.legacy) {
    if (!state.firstChunkLogged) {
      state.firstChunkLogged = true
      console.log(`[engine] first tracked audio chunk ${data.length} bytes (${trackInfo.tracks.join('+')})`)
    }
    runtime.capture.ingestTracks(trackInfo.tracks, data)
    return
  }
  const samples = pcm16ToFloat(data)
  if (!state.firstChunkLogged) {
    state.firstChunkLogged = true
    console.log(`[engine] first audio chunk ${data.length} bytes`)
  }
  state.receivedSamples = (state.receivedSamples ?? 0) + samples.length
  if (runtime.wavWriter) runtime.wavWriter.write(samples)
  for (const segment of speech.segmenter.feed(samples)) runtime.capture.emit(segment)
  runtime.capture.preview(speech.segmenter)
}

runtime.capture.loadLatestMeeting()
migrateMinutes(ROOT)
// An engine killed hard cannot run shutdown(), and Windows does not reap a child
// with its parent, so a previous overlay can still be on screen here.
killStaleSidecars(PORT)

server.listen(PORT, ENGINE_HOST, () => {
  console.log(
    `[engine] listening on http://${ENGINE_HOST}:${PORT} (models=${MODELS}, data=${DATA_ROOT}, cache=${CACHE_ROOT}, meetings=${ROOT}, host_modules=${hostModulesDir() || 'none'})`,
  )
  // macOS keeps the helper warm while the setting is on (it is opt-in there).
  // Then a meeting starts on two tracks without waiting for a cold helper or a
  // first-use permission prompt. Windows keeps its on-demand start at record time.
  if (process.platform === 'darwin' && runtime.settings.remoteMeeting === true) {
    runtime.sidecars.ensureSystemAudio(true)
  }
})

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

/** Close the recording properly, then exit; a signal must not leave a half-written WAV. */
function shutdown() {
  try {
    runtime.capture.stop()
  } catch {}
  // The sidecars are separate processes: without this they outlive the engine and
  // keep drawing captions nobody can stop, because the page that owned the stop
  // button is gone with us.
  try {
    runtime.sidecars.ensureOverlay(false)
    runtime.sidecars.ensureSystemAudio(false)
  } catch {}
  try {
    runtime.voiceprints?.close()
  } catch {}
  server.close()
  process.exit(0)
}

/**
 * Parse `--flag value` / `--flag` pairs into an object.
 *
 * A flag with no value becomes the string 'true', which is what makes `--refine`
 * work as a boolean; unknown flags are kept rather than rejected, because the
 * host passes its whole argv through.
 *
 * Options the engine reads:
 *
 *   --models <dir>          speech models (required; nothing works without it)
 *   --root <dir>            meeting directories          [default ./meetings]
 *   --data <dir>            settings.json and speakers.json live here
 *                           [default: the parent of --models]
 *   --cache <dir>           downloaded ONNX Runtime lives here [default: --data]
 *   --port <n>              loopback port                        [default 41871]
 *   --token <value>         per-launch capability for every HTTP route except
 *                           /health and the helper-token /system-audio/status,
 *                           plus /ingest (the environment variable is accepted)
 *   --overlay <exe>         caption overlay sidecar to launch
 *   --system-audio <exe>    remote-meeting audio sidecar to launch
 *   --language <code>       ASR language hint                    [default auto]
 *   --segment-seconds <n>   longest segment before a forced cut     [default 12]
 *   --host-modules <dir>    where ws / sherpa live when the plugin ships none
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
