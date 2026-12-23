// The loader identifies this browser module by its package name, so the id must
// equal package.json's name; a mismatch leaves the sidebar entry unloadable.
// HMR invalidates the old factory before it re-evaluates this bundle, so the
// registration below must run again on every evaluation and must not be guarded.
//
// The file is layered, top to bottom:
//   i18n      — the zh/en/ja dictionary, its style constants and small helpers
//   transport — the shared /state store, its poller, its socket, the microphone
//   page      — MeetingPage: state, derived data, effects, actions, view
//   wiring    — the slot and locale registrations at the very bottom
//
// Contract with the engine, which listens on 127.0.0.1:41871 (PORT): a JSON
// /state snapshot every 5 s plus a WebSocket push on /ingest that only triggers
// an early refresh, so the page never depends on the socket being up. Every
// other call goes out over fetch; the engine owns all meeting files on disk.
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../lib/contracts.js'
import { createEngineApi } from './client/api.js'
import { LANGS, LANG_TAGS, NAME_LIST_ID, displayText, domKey, fmtTime, stripAnchors } from './client/format.js'
import { DICT, tr } from './client/i18n.js'
import { initialClientSettings } from './client/initial-settings.js'
import { createTextView } from './client/text-view.js'
import { CAPTURE_WORKLET_SOURCE } from './client/capture-worklet.js'
import {
  MIC_RECOVERY_IDLE,
  findPhysicalMicrophone,
  isMicRecoveryActive,
  isPhysicalMicDeviceId,
  micErrorName,
  micRecoveryReducer,
} from './client/mic-recovery.js'
import { noticeExpired, noticeSignature, noticeTtl } from './client/notice-policy.js'
import { createResampler } from './client/resampler.js'
import { fullCaptionsStale } from './client/caption-cache.js'
import {
  captionSpeakerLabel,
  hasVoiceprintFor,
  parseSpeakerRef,
  sourceOfCaption,
  speakerKeyOf,
  speakerRefLabel,
} from './client/speakers.js'

window.__ModuleLoader__.load({
  id: 'dsh-meeting-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = DEFAULT_ENGINE_PORT
    const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
    const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
    const NS = 'meeting'

    // ── styles and shared helpers ──
    const buttonStyle = {
      height: 28,
      padding: '0 12px',
      borderRadius: 8,
      cursor: 'pointer',
      fontSize: 12.5,
      border: '1px solid rgba(127,127,127,.3)',
      background: 'transparent',
      color: 'inherit',
    }
    /** The one 26 px control style used by every select and number field. */
    const selectStyle = {
      height: 26,
      borderRadius: 7,
      fontSize: 12,
      colorScheme: 'dark',
      background: 'rgba(255,255,255,.06)',
      color: '#f2f3f5',
      border: '1px solid rgba(255,255,255,.22)',
    }
    /** `<option>`s are painted by the OS, so they need the panel colours inline. */
    const optionStyle = { background: '#1e222c', color: '#f2f3f5' }
    /** Compact variant for the speaker menu. */
    const smallButtonStyle = { height: 22, padding: '0 8px', borderRadius: 7, fontSize: 11 }
    const ACCENT = 'var(--dsw-alias-accent, #4c6fff)'
    /**
     * Translation text uses the theme's link blue, pulled toward the primary label
     * colour so the same value stays readable on a white page and on the dark
     * palette. Without `color-mix` the semantic link colour is the fallback.
     */
    const SUPPORTS_COLOR_MIX =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('color', 'color-mix(in srgb, red 50%, blue)')
    const TRANSLATION_COLOR = SUPPORTS_COLOR_MIX
      ? 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 80%, var(--dsw-alias-label-primary, #0f1115))'
      : 'var(--dsw-alias-link, #4176e6)'
    const { skippedReason, translationLines, renderCaptionText, renderMarkdown } = createTextView({
      h,
      LANGS,
      LANG_TAGS,
      domKey,
      stripAnchors,
      ACCENT,
      TRANSLATION_COLOR,
    })

    /** `React.memo` when the host has it; the test stubs do not. */
    const memo = component => (React.memo ? React.memo(component) : component)

    const {
      getJson,
      postAction,
      postJson,
      postControl,
      request: engineRequest,
      getToken: getEngineToken,
    } = createEngineApi()

    // ── notices ──
    /**
     * Track when each notice first appeared, and which ones the user dismissed.
     *
     * The page builds the notices; this hook only decides what is visible, so the
     * strip itself stays a pure view (the offline render test relies on that).
     * A condition notice that disappears and comes back starts its timer again,
     * while a dismissed notice stays hidden until its signature changes.
     */
    function useNoticeLifecycle(entries, onScreenId) {
      const [hidden, setHidden] = React.useState({})
      const [, tick] = React.useState(0)
      const seen = React.useRef(null)
      const present = React.useRef(null)
      // A host React initialises these; the offline render stub does not.
      if (!seen.current) seen.current = new Map()
      if (!present.current) present.current = new Set()
      const now = Date.now()
      const visible = []
      const current = new Set()
      let expiring = false
      for (const entry of entries) {
        // Scoped notices only belong to the meeting on screen; job progress is
        // built without a meeting id so it stays reachable from any tab.
        if (entry.meetingId && entry.meetingId !== onScreenId) continue
        current.add(entry.key)
        const signature = noticeSignature(entry)
        const previous = seen.current.get(entry.key)
        if (!previous || previous.signature !== signature) seen.current.set(entry.key, { signature, at: now })
        const at = seen.current.get(entry.key).at
        if (hidden[entry.key] === signature) continue
        if (noticeExpired(entry, at, now)) continue
        if (noticeTtl(entry) > 0) expiring = true
        visible.push(entry)
      }
      for (const key of present.current) if (!current.has(key)) seen.current.delete(key)
      present.current = current
      React.useEffect(() => {
        if (!expiring) return undefined
        const id = setInterval(() => tick(value => value + 1), 500)
        return () => clearInterval(id)
      }, [expiring])
      const dismiss = React.useCallback(entry => {
        const signature = noticeSignature(entry)
        setHidden(previous => ({ ...previous, [entry.key]: signature }))
      }, [])
      return { notices: visible, dismiss }
    }
    // ── /notices ──

    /** The meeting id a directory names: `<id>` or `<id>/recut`. */
    const meetingKeyOf = dir => {
      if (!dir) return null
      const parts = String(dir).split(/[\\/]/).filter(Boolean)
      const last = parts[parts.length - 1]
      return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
    }

    /** Event notices get a serial, so setting the same text again shows it again. */
    let noticeSerial = 0
    const eventNotice = (key, text, tone, options = {}) => ({
      key,
      text,
      tone,
      meetingId: options.meetingId ?? null,
      signature: `e${++noticeSerial}`,
      title: options.title,
      actions: options.actions,
      ttl: options.ttl,
    })

    // ── transport ──
    // One shared /state store for the whole page: the microphone keeper and the
    // meeting page subscribe to the same poller, requests never overlap, engine
    // broadcasts trigger an early refresh, and long meetings read their full
    // transcript from /meetings/:id instead of the 300-caption /state window.
    const engineStore = {
      state: { status: 'offline', captions: [], count: 0 },
      listeners: new Set(),
      started: false,
      closed: false,
      inFlight: false,
      timer: null,
      refreshTimer: null,
      reconnectTimer: null,
      socket: null,
      session: 0,
      snapshot: '',
      fullDir: null,
      fullCaptions: [],
    }

    /** Hand the current snapshot to every subscriber; one bad listener is isolated. */
    const engineNotify = () => {
      for (const listener of engineStore.listeners) {
        try {
          listener(engineStore.state)
        } catch {}
      }
    }

    /** The full meeting from disk, overlaid with the live `/state` entries. */
    const mergeCaptions = (fresh, full) => {
      if (!Array.isArray(full) || full.length === 0) return fresh
      if (!Array.isArray(fresh) || fresh.length === 0) return full
      const merged = new Map(full.map(caption => [caption.id, caption]))
      for (const caption of fresh) merged.set(caption.id, caption)
      return [...merged.values()]
    }

    /** Poll `/state` once, merge the full transcript in, and notify subscribers. */
    const engineFetch = async () => {
      if (engineStore.inFlight) return
      engineStore.inFlight = true
      try {
        const response = await engineRequest('/state', {
          cache: 'no-store',
          // A hung request must not latch `inFlight` forever and stop the poll.
          signal: AbortSignal.timeout(4000),
        })
        // A live engine answering 4xx/5xx is not an unreachable engine, so keep
        // the last good snapshot instead of blanking the page.
        if (!response.ok) return
        const value = await response.json()
        // Speaker labels/names and refinement text each rewrite the saved
        // transcript; any revision change invalidates the cached full copy.
        if (fullCaptionsStale(engineStore.state, value)) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // Re-read the full meeting once the recording stops.
        if (engineStore.state.status === 'recording' && value.status !== 'recording') {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // `/state` carries a capped window, so compare the recorded total: only then
        // does "fewer captions than the meeting has" mean the full transcript is needed.
        const recorded = value.countTotal ?? value.count ?? 0
        const missing = value.dir && recorded > (value.captions || []).length
        if (missing && value.dir !== engineStore.fullDir) {
          const id = String(value.dir).split(/[\\/]/).pop()
          try {
            const detail = await (
              await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
                cache: 'no-store',
              })
            ).json()
            if (Array.isArray(detail.captions)) {
              engineStore.fullDir = value.dir
              engineStore.fullCaptions = detail.captions
            }
          } catch {}
        }
        if (engineStore.fullDir === value.dir && engineStore.fullCaptions.length > 0) {
          value.captions = mergeCaptions(value.captions, engineStore.fullCaptions)
        }
        // An idle 5 s poll must not re-render the page: compare the snapshot first.
        const snapshot = JSON.stringify(value)
        if (snapshot === engineStore.snapshot) return
        engineStore.snapshot = snapshot
        engineStore.state = value
      } catch {
        if (engineStore.state.status !== 'offline') {
          engineStore.snapshot = ''
          engineStore.state = { status: 'offline', captions: [], count: 0 }
        }
      } finally {
        engineStore.inFlight = false
      }
      engineNotify()
    }

    /** Coalesce the socket bursts into one refresh at most every 250 ms. */
    const engineRefreshSoon = () => {
      if (engineStore.refreshTimer) return
      engineStore.refreshTimer = setTimeout(() => {
        engineStore.refreshTimer = null
        void engineFetch()
      }, 250)
    }

    /** Open the push socket; a close schedules exactly one stored reconnect. */
    const engineConnect = () => {
      if (engineStore.closed) return
      const SocketImpl = globalThis.WebSocket
      if (!SocketImpl) return
      const session = engineStore.session
      void getEngineToken()
        .then(token => {
          if (engineStore.closed || engineStore.session !== session) return
          let socket
          try {
            socket = new SocketImpl(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
          } catch {
            engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
            return
          }
          engineStore.socket = socket
          socket.addEventListener('message', event => {
            try {
              const message = JSON.parse(String(event.data))
              if (
                message &&
                (message.type === 'caption' ||
                  message.type === 'partial' ||
                  message.type === 'status' ||
                  message.type === 'translations' ||
                  message.type === 'ai' ||
                  message.type === 'minutes' ||
                  message.type === 'speakers' ||
                  message.type === 'voiceprints' ||
                  message.type === 'diarization' ||
                  message.type === 'retranslate')
              ) {
                engineRefreshSoon()
              }
            } catch {}
          })
          socket.addEventListener('error', () => {
            try {
              socket.close()
            } catch {}
          })
          socket.addEventListener('close', () => {
            if (engineStore.socket === socket) engineStore.socket = null
            if (!engineStore.closed && engineStore.session === session) {
              engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
            }
          })
        })
        .catch(() => {
          if (!engineStore.closed && engineStore.session === session) {
            engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
          }
        })
    }

    /** First subscriber starts the 5 s poll and the socket. */
    const engineStart = () => {
      if (engineStore.started) return
      engineStore.started = true
      engineStore.closed = false
      engineStore.session += 1
      void engineFetch()
      engineStore.timer = setInterval(() => void engineFetch(), 5000)
      engineConnect()
    }

    /** Last unsubscribe stops every timer, including a pending reconnect. */
    const engineStop = () => {
      engineStore.started = false
      engineStore.closed = true
      engineStore.session += 1
      if (engineStore.timer) clearInterval(engineStore.timer)
      engineStore.timer = null
      if (engineStore.refreshTimer) clearTimeout(engineStore.refreshTimer)
      engineStore.refreshTimer = null
      if (engineStore.reconnectTimer) clearTimeout(engineStore.reconnectTimer)
      engineStore.reconnectTimer = null
      try {
        engineStore.socket && engineStore.socket.close()
      } catch {}
      engineStore.socket = null
    }

    /** Subscribe to the store; the returned function also stops the poller. */
    const engineSubscribe = listener => {
      engineStore.listeners.add(listener)
      engineStart()
      listener(engineStore.state)
      return () => {
        engineStore.listeners.delete(listener)
        if (engineStore.listeners.size === 0) engineStop()
      }
    }

    /** The engine snapshot, re-rendering the caller whenever a poll changes it. */
    function useEngineState() {
      const [state, setState] = React.useState(engineStore.state)
      React.useEffect(() => engineSubscribe(setState), [])
      return state
    }

    /** Start or stop the recording; the only fire-and-forget POST left. */
    function control(action) {
      void postControl(`/${action}`)
    }

    /**
     * What the browser may do to the microphone before we see it.
     *
     * `clean` keeps the echo canceller — it subtracts the system audio when speakers
     * are in use — and turns the noise suppressor off: that suppressor is built for
     * calls and gates quiet speech to digital silence. Automatic gain stays on so a
     * quiet room still reaches the engine's level gate; `raw` is for a microphone
     * whose gain is set by hand.
     */
    const MIC_MODES = {
      clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }

    /** The constraints for one capture mode and one chosen device. */
    const micConstraints = (mode, deviceId) => ({
      audio: {
        channelCount: 1,
        sampleRate: { ideal: 48000 },
        ...(MIC_MODES[mode] ?? MIC_MODES.clean),
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    })

    /**
     * Open the chosen microphone, falling back to the system default when the saved
     * device is gone: unplugging a headset must not leave the next meeting silent.
     *
     * @param {string} mode
     * @param {string} deviceId
     * @param {boolean} [allowFallback] Recovery attempts must never open a
     *   different microphone silently when the requested one is still missing.
     * @returns {Promise<MediaStream>}
     */
    const openMicrophone = async (mode, deviceId, allowFallback = true) => {
      try {
        return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
      } catch (error) {
        const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
        if (!allowFallback || !deviceId || !gone) throw error
        console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
        return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
      }
    }

    /**
     * One recovery snapshot shared by the invisible capture keeper and the page.
     * The capture effect is the only owner of an attempt; the page can only ask
     * for a user choice or show/hide the prompt while that owner stays alive.
     */
    const micRecovery = {
      state: MIC_RECOVERY_IDLE,
      listeners: new Set(),
      controller: null,
      dispatch(action) {
        const next = micRecoveryReducer(micRecovery.state, action)
        if (next === micRecovery.state) return next
        micRecovery.state = next
        for (const listener of micRecovery.listeners) {
          try {
            listener(next)
          } catch {}
        }
        return next
      },
      subscribe(listener) {
        micRecovery.listeners.add(listener)
        listener(micRecovery.state)
        return () => micRecovery.listeners.delete(listener)
      },
      choose(device) {
        const controller = micRecovery.controller
        return controller ? controller.choose(device) : Promise.resolve(false)
      },
      dismissPrompt() {
        micRecovery.dispatch({ type: 'dismissPrompt' })
      },
      openPrompt() {
        micRecovery.dispatch({ type: 'openPrompt' })
      },
    }

    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */
    function useMicrophone(recording) {
      React.useEffect(() => {
        if (!recording) return undefined
        let stream = null
        let activeTrack = null
        let source = null
        let pendingAttach = null
        let micEpoch = 0
        let acceptingFrames = false
        let micMode = 'clean'
        let audio = null
        let node = null
        let gain = null
        let socket = null
        let disposed = false
        let reconnectTimer = null
        let statsTimer = null
        const queue = []
        let queued = 0
        let carry = new Int16Array(0)
        // The AudioWorklet path always sends named source tracks. The old
        // ScriptProcessor fallback keeps the legacy single-stream contract.
        let tracked = false
        let channels = 1
        let sentSamples = 0
        let droppedSamples = 0
        let reconnects = 0
        let keepAlive = null
        let keepAliveGain = null
        /** The capture device's own label, for the stats line in the engine log. */
        let micLabel = ''
        /** The loudest sample since the last stats frame: proves the level is healthy. */
        let peak = 0
        let remotePeak = 0
        /** Remote chunks the worklet discarded because its bounded queue was full. */
        let remoteDropped = 0
        let lastDropStatsAt = 0
        // Set by startFallback: the audio element and the document own listeners
        // that the disposer below has to remove again.
        let detachAudio = null
        // Optional second socket: the system audio of a remote meeting. Only
        // connect once the engine reports the helper is actually capturing; a
        // failed or still-starting helper must fall back to microphone only.
        const remoteAudioState = engineStore.state.remoteAudio
        const remoteReady =
          remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
        const remotePort =
          engineStore.state.remoteMeeting === true && remoteReady ? engineStore.state.remoteAudioPort : null
        let remoteSocket = null
        let remoteTimer = null
        let probeTimer = null
        let deviceCheckTimer = null
        let autoFailures = 0

        const MAX_QUEUED = 16000 * 20
        const FLUSH_SAMPLES = 640
        const MIC_CONFIRM_TIMEOUT_MS = 2000
        const DEVICE_DEBOUNCE_MS = 250
        const AUTO_POLL_MS = 1500
        const AUTO_RETRY_BASE_MS = 500
        const AUTO_RETRY_MAX_MS = 8000
        /** Queues hold interleaved Int16 values, so the frame budget scales with channel count. */
        const maxQueuedValues = () => MAX_QUEUED * channels
        const flushValues = () => FLUSH_SAMPLES * channels

        const flush = () => {
          if (!socket || socket.readyState !== 1) return
          while (queue.length > 0) {
            const chunk = queue.shift()
            queued -= chunk.length
            try {
              socket.send(chunk.buffer)
              sentSamples += chunk.length / channels
            } catch {
              return
            }
          }
        }

        /** Send the same counters the five-second timer reports, sooner after a loss. */
        const sendStats = () => {
          if (!socket || socket.readyState !== 1 || !audio) return
          const payload = {
            type: 'stats',
            sent: sentSamples / 16000,
            dropped: droppedSamples / 16000,
            reconnects,
            queued: queued / channels / 16000,
            state: audio.state,
            hidden: document.hidden,
            focused: document.hasFocus(),
            // What the capture actually costs, so a silent quality problem is
            // visible in the engine log instead of only in the WAV: the device and
            // the graph rate, plus the loudest sample since the last frame.
            mic: micLabel,
            rate: audio.sampleRate,
            peak,
            remotePeak,
            remoteDropped,
          }
          peak = 0
          remotePeak = 0
          try {
            socket.send(JSON.stringify(payload))
          } catch {}
        }

        /** Remote loss is rare; tell the engine promptly without flooding on one stall. */
        const reportDrop = () => {
          const now = Date.now()
          if (now - lastDropStatsAt < 500) return
          lastDropStatsAt = now
          sendStats()
        }

        const enqueue = pcm => {
          queue.push(pcm)
          queued += pcm.length
          let lost = false
          while (queued > maxQueuedValues() && queue.length > 1) {
            const dropped = queue.shift()
            queued -= dropped.length
            droppedSamples += dropped.length / channels
            lost = true
          }
          flush()
          if (lost) reportDrop()
        }

        const stopStream = value => {
          try {
            if (value) value.getTracks().forEach(track => track.stop())
          } catch {}
        }

        const clearProbeTimer = () => {
          if (probeTimer) clearTimeout(probeTimer)
          probeTimer = null
        }

        const readMicIdentity = track => {
          let settings = {}
          try {
            settings = track.getSettings() || {}
          } catch {}
          return {
            deviceId: typeof settings.deviceId === 'string' ? settings.deviceId : '',
            groupId: typeof settings.groupId === 'string' ? settings.groupId : '',
            label: track.label || '',
          }
        }

        /**
         * A capture opened without a concrete deviceId follows the OS default:
         * Chromium reports deviceId "default" and swaps hardware underneath the
         * same track. Pin the meeting to the physical device selected now, so a
         * later switch to another default is visible instead of silent, and the
         * original hardware has an identity that can be recognised on replug.
         */
        const pinDefaultMicrophone = async (mode, inputStream, inputTrack, identity) => {
          if (isPhysicalMicDeviceId(identity.deviceId)) {
            return { stream: inputStream, track: inputTrack, deviceId: identity.deviceId, label: identity.label }
          }
          let inputs = []
          try {
            inputs = await navigator.mediaDevices.enumerateDevices()
          } catch {}
          if (disposed) {
            return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
          }
          const candidate = findPhysicalMicrophone(inputs, { groupId: identity.groupId, label: identity.label })
          if (!candidate) {
            console.warn(
              '[dsh-meeting] could not identify the physical microphone behind the system default; automatic recovery is disabled for this meeting',
            )
            return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
          }
          let pinnedStream = null
          try {
            pinnedStream = await openMicrophone(mode, candidate.deviceId, false)
            if (disposed) {
              stopStream(pinnedStream)
              return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
            }
            const pinnedTrack = pinnedStream.getAudioTracks()[0]
            if (!pinnedTrack || pinnedTrack.readyState !== 'live') {
              const error = new Error('the pinned microphone track is not live')
              error.name = 'NotReadableError'
              throw error
            }
            const pinnedIdentity = readMicIdentity(pinnedTrack)
            if (
              (pinnedIdentity.deviceId && !isPhysicalMicDeviceId(pinnedIdentity.deviceId)) ||
              (pinnedIdentity.deviceId && pinnedIdentity.deviceId !== candidate.deviceId)
            ) {
              const error = new Error('the microphone could not be pinned to physical hardware')
              error.name = 'DeviceMismatch'
              throw error
            }
            stopStream(inputStream)
            return {
              stream: pinnedStream,
              track: pinnedTrack,
              deviceId: isPhysicalMicDeviceId(pinnedIdentity.deviceId) ? pinnedIdentity.deviceId : candidate.deviceId,
              label: pinnedTrack.label || candidate.label || identity.label,
            }
          } catch (error) {
            if (pinnedStream) stopStream(pinnedStream)
            if (!disposed) {
              console.warn(
                '[dsh-meeting] could not pin the system-default microphone; automatic recovery is disabled for this meeting:',
                error,
              )
            }
            return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
          }
        }

        /** Stop a source that is still waiting for its first real frame. */
        const cancelPendingAttach = () => {
          const pending = pendingAttach
          if (!pending) return
          pendingAttach = null
          clearTimeout(pending.timer)
          try {
            pending.source.disconnect()
          } catch {}
          stopStream(pending.stream)
          const error = new Error('microphone attachment superseded')
          error.name = 'AbortError'
          pending.reject(error)
        }

        /**
         * Connect a new MediaStream to the graph that is already running. The
         * AudioContext, worklet, upload socket and meeting file are never rebuilt,
         * so absent frames stay silent on the same timeline. The worklet stamps
         * frames with `epoch`; only an input frame from this attachment confirms it.
         */
        const installMicrophone = (nextStream, attempt) => {
          if (!tracked) {
            const nextSource = audio.createMediaStreamSource(nextStream)
            nextSource.connect(node)
            acceptingFrames = true
            return Promise.resolve(nextSource)
          }
          const epoch = ++micEpoch
          const nextSource = audio.createMediaStreamSource(nextStream)
          return new Promise((resolve, reject) => {
            const pending = {
              attempt,
              source: nextSource,
              stream: nextStream,
              epoch,
              resolve,
              reject,
              timer: null,
            }
            pending.timer = setTimeout(() => {
              if (pendingAttach !== pending) return
              pendingAttach = null
              try {
                nextSource.disconnect()
              } catch {}
              const error = new Error('the microphone produced no input frames')
              error.name = 'MicInputTimeout'
              reject(error)
            }, MIC_CONFIRM_TIMEOUT_MS)
            pendingAttach = pending
            node.port.postMessage({ type: 'micEpoch', epoch })
            nextSource.connect(node)
          })
        }

        const scheduleProbe = delay => {
          clearProbeTimer()
          if (disposed) return
          probeTimer = setTimeout(() => {
            probeTimer = null
            void probeRecovery()
          }, delay)
        }

        const scheduleAutoRetry = () => {
          const state = micRecovery.state
          if (disposed || state.phase !== 'waiting' || state.choice) return
          const delay = Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_BASE_MS * 2 ** Math.min(autoFailures, 5))
          autoFailures += 1
          scheduleProbe(delay)
        }

        const handleTrackEnded = lostTrack => {
          if (disposed || !lostTrack || lostTrack !== activeTrack) return
          if (source) {
            try {
              source.disconnect()
            } catch {}
          }
          source = null
          activeTrack = null
          stopStream(stream)
          stream = null
          micLabel = ''
          micRecovery.dispatch({ type: 'lost' })
          if (micRecovery.state.phase === 'waiting') {
            autoFailures = 0
            scheduleProbe(0)
          }
        }

        /**
         * Open one target and attach it to the live graph. The serial is checked
         * after every await: a manual selection or meeting stop supersedes both
         * the late getUserMedia result and the frame-confirmation timer.
         */
        const attemptMicrophone = async (target, mode) => {
          const before = micRecovery.state
          const action = mode === 'manual' ? { type: 'requestManual', device: target } : { type: 'requestAuto' }
          const next = micRecovery.dispatch(action)
          if (next === before || next.phase !== 'connecting') return false
          cancelPendingAttach()
          clearProbeTimer()
          const attempt = next.attempt
          let nextStream = null
          let nextSource = null
          let installed = false
          try {
            nextStream = await openMicrophone(micMode, target.deviceId, false)
            if (disposed || micRecovery.state.phase !== 'connecting' || micRecovery.state.attempt !== attempt) {
              stopStream(nextStream)
              return false
            }
            const nextTrack = nextStream.getAudioTracks()[0]
            if (!nextTrack || nextTrack.readyState !== 'live') {
              const error = new Error('the reopened microphone track is not live')
              error.name = 'NotReadableError'
              throw error
            }
            const reportedId = readMicIdentity(nextTrack).deviceId
            if (
              reportedId &&
              (!isPhysicalMicDeviceId(reportedId) || (target.deviceId && reportedId !== target.deviceId))
            ) {
              const error = new Error('the reopened microphone is a different device')
              error.name = 'DeviceMismatch'
              throw error
            }
            const resolved = {
              deviceId: reportedId || target.deviceId,
              label: nextTrack.label || target.label || '',
            }
            nextSource = await installMicrophone(nextStream, attempt)
            if (disposed || micRecovery.state.phase !== 'connecting' || micRecovery.state.attempt !== attempt) {
              try {
                nextSource.disconnect()
              } catch {}
              stopStream(nextStream)
              return false
            }
            installed = true
            stream = nextStream
            activeTrack = nextTrack
            source = nextSource
            micLabel = resolved.label
            nextTrack.addEventListener('ended', () => handleTrackEnded(nextTrack))
            micRecovery.dispatch({ type: 'attemptSucceeded', attempt, device: resolved })
            autoFailures = 0
            if (nextTrack.readyState === 'ended') handleTrackEnded(nextTrack)
            return true
          } catch (error) {
            if (!installed) {
              if (nextSource) {
                try {
                  nextSource.disconnect()
                } catch {}
              }
              if (nextStream) stopStream(nextStream)
            }
            if (disposed) return false
            if (micRecovery.state.phase === 'connecting' && micRecovery.state.attempt === attempt) {
              console.warn('[dsh-meeting] microphone recovery failed:', error)
              micRecovery.dispatch({ type: 'attemptFailed', attempt, error: micErrorName(error) })
              if (mode === 'auto') scheduleAutoRetry()
            }
            return false
          }
        }

        /** The only automatic target is the device that was lost, never a new one. */
        const probeRecovery = async () => {
          if (disposed) return
          const state = micRecovery.state
          if (
            state.phase !== 'waiting' ||
            state.choice ||
            !state.device ||
            !isPhysicalMicDeviceId(state.device.deviceId)
          )
            return
          clearProbeTimer()
          let inputs = []
          try {
            inputs = await navigator.mediaDevices.enumerateDevices()
          } catch {}
          if (disposed) return
          const current = micRecovery.state
          if (current.phase !== 'waiting' || current.choice) return
          if (!current.device || current.device.deviceId !== state.device.deviceId) return
          const present = inputs.some(item => item.kind === 'audioinput' && item.deviceId === state.device.deviceId)
          if (!present) {
            scheduleProbe(AUTO_POLL_MS)
            return
          }
          await attemptMicrophone(state.device, 'auto')
        }

        const onDeviceChange = () => {
          if (disposed) return
          if (activeTrack && activeTrack.readyState === 'ended') handleTrackEnded(activeTrack)
          const state = micRecovery.state
          if (state.phase !== 'waiting' || state.choice) return
          if (deviceCheckTimer) clearTimeout(deviceCheckTimer)
          deviceCheckTimer = setTimeout(() => {
            deviceCheckTimer = null
            void probeRecovery()
          }, DEVICE_DEBOUNCE_MS)
        }

        const connect = async () => {
          if (disposed) return
          const token = await getEngineToken()
          if (disposed) return
          const trackQuery = tracked ? `?tracks=${channels === 2 ? 'mic,remote' : 'mic'}` : ''
          const separator = trackQuery ? '&' : '?'
          const ws = new WebSocket(`${WS_ORIGIN}/ingest${trackQuery}${separator}token=${encodeURIComponent(token)}`)
          socket = ws
          ws.onopen = () => flush()
          ws.onerror = () => {
            try {
              ws.close()
            } catch {}
          }
          ws.onclose = () => {
            if (socket === ws) socket = null
            if (disposed) return
            reconnects += 1
            reconnectTimer = setTimeout(() => void connect(), 1500)
          }
        }

        const startFallback = async () => {
          audio = new AudioContext({ sampleRate: 16000 })
          const resumeAudio = () => {
            if (audio && audio.state === 'suspended') void audio.resume()
          }
          document.addEventListener('visibilitychange', resumeAudio)
          audio.addEventListener('statechange', resumeAudio)
          detachAudio = () => {
            document.removeEventListener('visibilitychange', resumeAudio)
            audio.removeEventListener('statechange', resumeAudio)
          }
          resumeAudio()
          // A source-aware capture always runs through AudioWorklet: it owns the
          // shared timeline for the microphone and the computer output. The old
          // ScriptProcessor path stays as a microphone-only compatibility fallback.
          tracked = Boolean(audio.audioWorklet)
          channels = tracked && remotePort ? 2 : 1
          void connect()
          // At 16 kHz the graph already gives us the rate the engine wants; any other
          // rate is filtered down on each channel with its own filter history.
          const micResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          const remoteResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          // The sidecar always emits 16 kHz. When the graph runs at another rate,
          // expand the remote stream before the worklet so one queued sample still
          // lasts 1/16000 s; the output is resampled back down with the mic below.
          const remoteUpsampler = audio.sampleRate === 16000 ? null : createResampler(16000, audio.sampleRate)

          /** Convert one channel to PCM16 and update its visible capture stats. */
          const toPcm = (float32, resampler, which) => {
            const float = resampler ? resampler.push(float32) : float32
            if (!float || float.length === 0) return new Int16Array(0)
            const pcm = new Int16Array(float.length)
            let loudest = 0
            for (let i = 0; i < float.length; i++) {
              const value = Math.max(-1, Math.min(1, float[i] || 0))
              pcm[i] = Math.round(value * 32767)
              const level = value < 0 ? -value : value
              if (level > loudest) loudest = level
            }
            if (which === 'remote') {
              if (loudest > remotePeak) remotePeak = loudest
            } else if (loudest > peak) {
              peak = loudest
            }
            return pcm
          }

          /** Queue interleaved PCM so each flush is a whole number of frames. */
          const pushFrame = (micPcm, remotePcm) => {
            const frames = Math.max(micPcm ? micPcm.length : 0, remotePcm ? remotePcm.length : 0)
            if (frames === 0) return
            let pcm
            if (channels === 1) {
              pcm = micPcm && micPcm.length === frames ? micPcm : new Int16Array(frames)
            } else {
              pcm = new Int16Array(frames * channels)
              for (let i = 0; i < frames; i++) {
                pcm[i * channels] = micPcm && i < micPcm.length ? micPcm[i] : 0
                pcm[i * channels + 1] = remotePcm && i < remotePcm.length ? remotePcm[i] : 0
              }
            }
            const merged = new Int16Array(carry.length + pcm.length)
            merged.set(carry)
            merged.set(pcm, carry.length)
            let offset = 0
            while (merged.length - offset >= flushValues()) {
              enqueue(merged.slice(offset, offset + flushValues()))
              offset += flushValues()
            }
            carry = merged.slice(offset)
          }

          if (audio.audioWorklet) {
            const code = CAPTURE_WORKLET_SOURCE
            const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
            await audio.audioWorklet.addModule(url)
            URL.revokeObjectURL(url)
            node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [1],
              processorOptions: { sampleRate: audio.sampleRate },
            })
            node.port.onmessage = event => {
              const message = event.data
              if (!message) return
              if (message.type === 'dropped') {
                remoteDropped += Math.round(((Number(message.samples) || 0) * 16000) / audio.sampleRate)
                reportDrop()
                return
              }
              if (!message.mic) return
              if (message.micInput) {
                const pending = pendingAttach
                if (pending && message.epoch === pending.epoch) {
                  pendingAttach = null
                  clearTimeout(pending.timer)
                  acceptingFrames = true
                  pending.resolve(pending.source)
                }
              }
              // Before the first real input frame arrives, startup silence from
              // the free-running worklet must not become the meeting's first audio.
              if (!acceptingFrames) return
              pushFrame(
                toPcm(message.mic, micResampler, 'mic'),
                channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
              )
            }
          } else {
            node = audio.createScriptProcessor(4096, 1, 1)
            node.onaudioprocess = event => {
              if (!acceptingFrames) return
              pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
            }
          }

          // Feed the worklet the raw computer-output samples. It places them on
          // the microphone's timeline; the engine stores both independently.
          if (remotePort) {
            const remoteStillReady = () => {
              const current = engineStore.state
              if (current.remoteAudioPort !== remotePort) return false
              return !current.remoteAudio || current.remoteAudio.status === 'ready'
            }
            const connectRemote = () => {
              if (disposed) return
              // Keep checking state, but never open a socket to a dead helper.
              // A successful retry rotates the token and makes it ready again.
              if (!remoteStillReady()) {
                remoteTimer = setTimeout(connectRemote, 1500)
                return
              }
              let ws
              try {
                const token = engineStore.state.remoteAudioToken || ''
                ws = new WebSocket(
                  `ws://${ENGINE_HOST}:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
                )
              } catch {
                remoteTimer = setTimeout(connectRemote, 1500)
                return
              }
              remoteSocket = ws
              ws.binaryType = 'arraybuffer'
              ws.onmessage = event => {
                if (!node || !event.data || !event.data.byteLength) return
                try {
                  const pcm = new Int16Array(event.data)
                  let float = new Float32Array(pcm.length)
                  for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
                  if (remoteUpsampler) float = remoteUpsampler.push(float)
                  if (float.length > 0) node.port.postMessage({ pcmFloat: float }, [float.buffer])
                } catch {}
              }
              ws.onerror = () => {
                try {
                  ws.close()
                } catch {}
              }
              ws.onclose = () => {
                if (remoteSocket === ws) remoteSocket = null
                if (!disposed) remoteTimer = setTimeout(connectRemote, 1500)
              }
            }
            connectRemote()
          }

          statsTimer = setInterval(sendStats, 5000)

          gain = audio.createGain()
          gain.gain.value = 0
          node.connect(gain)
          gain.connect(audio.destination)

          // A hidden renderer throttles audio work; a quietly playing graph keeps it
          // at full rate without anything audible (20 Hz at about -80 dB).
          keepAlive = audio.createOscillator()
          keepAlive.frequency.value = 20
          keepAliveGain = audio.createGain()
          keepAliveGain.gain.value = 0.0001
          keepAlive.connect(keepAliveGain)
          keepAliveGain.connect(audio.destination)
          keepAlive.start()
          if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
            navigator.mediaDevices.addEventListener('devicechange', onDeviceChange)
          }
        }

        const controller = {
          choose: device => {
            if (disposed || !isMicRecoveryActive(micRecovery.state)) return Promise.resolve(false)
            return attemptMicrophone(device, 'manual')
          },
        }
        micRecovery.controller = controller

        const start = async () => {
          // Read at capture start, not at render: a changed device or mode reaches the
          // microphone with the next meeting rather than restarting this one. Recovery
          // reuses this same mode, and a chosen replacement is not saved to settings.
          const { micProcessing, micDeviceId } = engineStore.state
          micMode = micProcessing
          const requestedId = isPhysicalMicDeviceId(micDeviceId) ? micDeviceId : ''
          const initialStream = await openMicrophone(micMode, requestedId)
          if (disposed) {
            stopStream(initialStream)
            return
          }
          const initialTrack = initialStream.getAudioTracks()[0]
          if (!initialTrack || initialTrack.readyState !== 'live') {
            stopStream(initialStream)
            const error = new Error('microphone track is not live')
            error.name = 'NotReadableError'
            throw error
          }
          const pinned = await pinDefaultMicrophone(micMode, initialStream, initialTrack, readMicIdentity(initialTrack))
          const firstStream = pinned.stream
          const firstTrack = pinned.track
          micLabel = pinned.label || firstTrack.label || ''
          if (disposed) {
            stopStream(firstStream)
            return
          }
          await startFallback()
          const firstSource = await installMicrophone(firstStream, null)
          if (disposed) {
            try {
              firstSource.disconnect()
            } catch {}
            stopStream(firstStream)
            return
          }
          stream = firstStream
          activeTrack = firstTrack
          source = firstSource
          firstTrack.addEventListener('ended', () => handleTrackEnded(firstTrack))
          micRecovery.dispatch({
            type: 'start',
            device: {
              deviceId: isPhysicalMicDeviceId(pinned.deviceId) ? pinned.deviceId : '',
              label: pinned.label || firstTrack.label || '',
            },
          })
          if (firstTrack.readyState === 'ended') handleTrackEnded(firstTrack)
        }

        start().catch(error => {
          console.error('[dsh-meeting] microphone unavailable:', error)
          micRecovery.dispatch({ type: 'stop' })
        })
        return () => {
          disposed = true
          cancelPendingAttach()
          micRecovery.dispatch({ type: 'stop' })
          if (micRecovery.controller === controller) micRecovery.controller = null
          if (detachAudio) detachAudio()
          if (reconnectTimer) clearTimeout(reconnectTimer)
          if (statsTimer) clearInterval(statsTimer)
          clearProbeTimer()
          if (deviceCheckTimer) clearTimeout(deviceCheckTimer)
          if (navigator.mediaDevices && navigator.mediaDevices.removeEventListener) {
            navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange)
          }
          try {
            remoteSocket && remoteSocket.close()
          } catch {}
          if (remoteTimer) clearTimeout(remoteTimer)
          try {
            keepAlive && keepAlive.stop()
          } catch {}
          try {
            keepAlive && keepAlive.disconnect()
          } catch {}
          try {
            keepAliveGain && keepAliveGain.disconnect()
          } catch {}
          try {
            node && node.disconnect()
          } catch {}
          try {
            gain && gain.disconnect()
          } catch {}
          try {
            source && source.disconnect()
          } catch {}
          try {
            stream && stream.getTracks().forEach(track => track.stop())
          } catch {}
          try {
            socket && socket.close()
          } catch {}
          try {
            audio && audio.close()
          } catch {}
        }
      }, [recording])
    }

    /** Invisible keeper: keeps the microphone streaming even when the page is closed. */
    function MicrophoneKeeper() {
      const state = useEngineState()
      useMicrophone(state.status === 'recording')
      return null
    }

    /** Recovery state for the page, plus the live input list for the device buttons. */
    function useMicRecoveryUi() {
      const [recovery, setRecovery] = React.useState(micRecovery.state)
      const [devices, setDevices] = React.useState([])
      React.useEffect(() => {
        let live = true
        const unsubscribe = micRecovery.subscribe(setRecovery)
        const media = navigator.mediaDevices
        const refresh = () => {
          if (!media || !media.enumerateDevices) return
          media
            .enumerateDevices()
            .then(list => {
              if (live) {
                setDevices(list.filter(item => item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId)))
              }
            })
            .catch(() => {})
        }
        refresh()
        if (media && media.addEventListener) media.addEventListener('devicechange', refresh)
        return () => {
          live = false
          unsubscribe()
          if (media && media.removeEventListener) media.removeEventListener('devicechange', refresh)
        }
      }, [])
      return {
        state: recovery,
        active: isMicRecoveryActive(recovery),
        devices,
        chooseDevice: device => void micRecovery.choose(device),
        dismissPrompt: micRecovery.dismissPrompt,
        openPrompt: micRecovery.openPrompt,
      }
    }

    function MeetingIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 18,
          height: 18,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
        h('path', {
          d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
        }),
        h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
      )
    }

    // ── ui helpers ──
    // Props in, elements out, at module scope: these were rebuilt as closures on
    // every render of the page, and they never needed anything but their props.
    const section = label => h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 6px' } }, label)
    const field = (label, control) =>
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
        h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
        control,
      )
    const divider = () =>
      h('span', {
        style: { width: 1, height: 18, background: 'rgba(127,127,127,.28)', flex: '0 0 auto' },
      })

    /**
     * One toolbar/menu button. `size: 'small'` is the speaker-menu variant;
     * `ariaLabel` is for glyph-only labels, where `title` is not announced.
     */
    const actionButton = (label, onClick, options = {}) => {
      // A blocked action keeps its hover title: native `disabled` suppresses the
      // pointer events some engines need for a tooltip, so the reason is carried
      // by `aria-disabled` and the button simply does nothing when activated.
      const blocked = options.disabled === true
      return h(
        'button',
        {
          key: options.key,
          type: 'button',
          onClick: blocked ? undefined : onClick,
          'aria-disabled': blocked ? 'true' : undefined,
          title: options.reason ?? options.title ?? options.ariaLabel,
          'aria-label': options.ariaLabel,
          style: {
            ...buttonStyle,
            ...(options.size === 'small' ? smallButtonStyle : null),
            ...(blocked ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
          },
        },
        label,
      )
    }
    const smallButton = (label, onClick, key) => actionButton(label, onClick, { key, size: 'small' })

    /** One tab of the page toolbar (transcript / minutes / history). */
    const pageTabButton = ({ label, value, active, onSelect }) =>
      h(
        'button',
        {
          key: value,
          type: 'button',
          onClick: () => onSelect(value),
          style: {
            ...buttonStyle,
            border: `1px solid ${active ? ACCENT : 'rgba(127,127,127,.3)'}`,
            background: active ? 'rgba(76,111,255,.14)' : 'transparent',
            fontWeight: active ? 600 : 400,
          },
        },
        label,
      )

    /** One tab of the settings dialog. */
    const settingsTabButton = ({ id, label, active, onSelect }) =>
      h(
        'button',
        {
          key: id,
          type: 'button',
          onClick: () => onSelect(id),
          style: {
            ...buttonStyle,
            border: 'none',
            borderRadius: 0,
            padding: '5px 10px',
            borderBottom: `2px solid ${active ? ACCENT : 'transparent'}`,
            fontWeight: active ? 600 : 400,
            opacity: active ? 1 : 0.7,
          },
        },
        label,
      )

    /** The auto option plus one entry per supported language. */
    const languageOptions = autoLabel => [
      h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
      ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
    ]

    /**
     * A number field. `commitOnBlur` is for values that are typed digit by
     * digit: saving on every keystroke would send "1" and clamp it back,
     * fighting the user.
     */
    const numberInput = (value, step, min, max, onchange, commitOnBlur = false) =>
      h('input', {
        type: 'number',
        step,
        min,
        max,
        ...(commitOnBlur
          ? { defaultValue: value, onBlur: event => onchange(Number(event.target.value)) }
          : { value, onChange: event => onchange(Number(event.target.value)) }),
        style: { ...selectStyle, width: 78 },
      })

    /** One row of the model list: name, installed state, download button. */
    const modelRow = ({ t, modelKey, label, size, installed, offline, onDownload }) =>
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '7px 0',
            borderBottom: '1px solid rgba(255,255,255,.08)',
          },
        },
        h('span', { style: { flex: 1 } }, label),
        h(
          'span',
          { style: { fontSize: 12, color: installed ? '#86efac' : '#fbbf24' } },
          installed ? t('installed') : t('missing'),
        ),
        installed
          ? null
          : h(
              'button',
              {
                type: 'button',
                style: { ...buttonStyle, opacity: offline ? 0.5 : 1 },
                disabled: offline,
                title: offline ? t('engineOfflineHint') : undefined,
                onClick: () => onDownload(modelKey),
              },
              `${t('download')} ${size}`,
            ),
      )

    const EFFORT_LEVELS = [
      ['auto', 'effortAuto'],
      ['off', 'effortOff'],
      ['low', 'effortLow'],
      ['high', 'effortHigh'],
      ['max', 'effortMax'],
    ]
    const CONTEXT_LEVELS = [0, 1, 2, 3, 4, 5]

    /** Model picker over the routes the host advertises. */
    const modelSelect = ({ t, value, settingKey, routes, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          style: { ...selectStyle, maxWidth: 160 },
        },
        h('option', { value: 'auto', style: optionStyle }, t('autoModel')),
        (routes || []).map(item =>
          h(
            'option',
            {
              key: `${item.provider}|${item.model}`,
              value: `${item.provider}|${item.model}`,
              style: optionStyle,
            },
            item.name || item.model,
          ),
        ),
      )

    /** Reasoning-level picker; the same five levels for every model. */
    const effortSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          style: { ...selectStyle, maxWidth: 160 },
        },
        EFFORT_LEVELS.map(([level, label]) => h('option', { key: level, value: level, style: optionStyle }, t(label))),
      )

    /** How many preceding captions go along as translation context. */
    const contextSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value: String(value),
          onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
          title: t(settingKey),
          style: { ...selectStyle, maxWidth: 160 },
        },
        CONTEXT_LEVELS.map(n =>
          h(
            'option',
            { key: n, value: String(n), style: optionStyle },
            n === 0 ? t('contextOff') : t('contextLines', { n }),
          ),
        ),
      )

    /** Label, level and a one-line note on the latency/quality tradeoff. */
    const effortRow = ({ t, label, hint, settingKey, value, onPatch }) =>
      h(
        'div',
        { style: { marginBottom: 10 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
          effortSelect({ t, value, settingKey, onPatch }),
        ),
        h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: 3 } }, hint),
      )

    /** Same layout as the effort rows: label, control, one-line note. */
    const contextRow = ({ t, label, hint, settingKey, value, onPatch }) =>
      h(
        'div',
        { style: { marginBottom: 10 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
          contextSelect({ t, value, settingKey, onPatch }),
        ),
        h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: 3 } }, hint),
      )

    // ── views ──
    // A view is a hook-free function component: it takes props and returns
    // elements, so it owns no state and reacts only to what it is handed.
    /** One caption row: play button, id, speaker chip, text, translations, refined. */
    function CaptionRow({
      t,
      caption,
      query,
      highlight,
      currentMatchId,
      playingId,
      speakerIds,
      isRenaming,
      renameValue,
      refinedOpen,
      onPlay,
      onRenameInput,
      onRenameCommit,
      onRenameCancel,
      onOpenSpeakerMenu,
      onToggleRefined,
    }) {
      const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
      return h(
        'div',
        {
          key: caption.id,
          id: domKey('mtg', caption.id),
          style: {
            display: 'flex',
            gap: 10,
            padding: '3px 6px',
            borderRadius: 6,
            alignItems: 'baseline',
            background:
              highlight === caption.id
                ? 'rgba(76,111,255,.22)'
                : currentMatchId === caption.id
                  ? 'rgba(250,204,21,.12)'
                  : 'transparent',
            transition: 'background .2s',
          },
        },
        h(
          'button',
          {
            type: 'button',
            title: playingId === caption.id ? t('stopClip') : t('playClip'),
            'aria-label': playingId === caption.id ? t('stopClip') : t('playClip'),
            onClick: () => onPlay(caption),
            style: {
              flex: '0 0 auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              font: 'inherit',
              padding: 0,
              cursor: 'pointer',
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              opacity: playingId === caption.id ? 0.95 : 0.55,
            },
          },
          h('span', { style: { fontSize: 9, opacity: 0.8 } }, playingId === caption.id ? '■' : '▶'),
          fmtTime(caption.t0),
        ),
        h(
          'span',
          { style: { flex: '0 0 auto', fontSize: 10, opacity: 0.35, fontFamily: 'ui-monospace, monospace' } },
          caption.id,
        ),
        caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0 || liveMatchName
          ? liveMatchName
            ? h(
                'span',
                {
                  title: t('voiceprintLiveHint'),
                  style: {
                    flex: '0 0 auto',
                    fontSize: 11,
                    padding: '0 7px',
                    borderRadius: 9,
                    background: 'rgba(127,127,127,.18)',
                    opacity: 0.85,
                  },
                },
                liveMatchName,
              )
            : isRenaming
              ? h('input', {
                  autoFocus: true,
                  list: NAME_LIST_ID,
                  value: renameValue,
                  placeholder: t('speakerPlaceholder'),
                  onChange: event => onRenameInput(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter') void onRenameCommit()
                    if (event.key === 'Escape') onRenameCancel()
                  },
                  onBlur: () => void onRenameCommit(),
                  style: {
                    width: 96,
                    height: 22,
                    borderRadius: 7,
                    fontSize: 11,
                    padding: '0 6px',
                    background: 'rgba(127,127,127,.12)',
                    color: 'inherit',
                    border: '1px solid rgba(127,127,127,.35)',
                  },
                })
              : h(
                  'button',
                  {
                    type: 'button',
                    title: t('speakerHint'),
                    onClick: event => onOpenSpeakerMenu(caption, event),
                    style: {
                      flex: '0 0 auto',
                      fontSize: 11,
                      padding: '0 7px',
                      borderRadius: 9,
                      cursor: 'pointer',
                      background: 'rgba(127,127,127,.18)',
                      border: 'none',
                      color: 'inherit',
                      font: 'inherit',
                      opacity: caption.speaker == null ? 0.55 : 0.85,
                    },
                  },
                  caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption),
                )
          : null,
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h('div', null, renderCaptionText(caption, query)),
          ...translationLines(caption),
          caption.refined
            ? h(
                'div',
                { style: { display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 3 } },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => onToggleRefined(caption.id),
                    title: t('showRefined'),
                    'aria-label': t('showRefined'),
                    'aria-expanded': refinedOpen,
                    style: {
                      ...buttonStyle,
                      height: 19,
                      minWidth: 22,
                      padding: '0 5px',
                      fontSize: 10.5,
                      opacity: 0.7,
                      borderColor: 'rgba(127,127,127,.25)',
                    },
                  },
                  t('refinedShort'),
                ),
                refinedOpen
                  ? h('div', { style: { fontSize: 13, color: '#a7f3d0', opacity: 0.95 } }, caption.refined)
                  : null,
              )
            : null,
        ),
      )
    }

    /** Rows are props-only, so a tick that changes nothing re-renders nothing. */
    const MemoCaptionRow = memo(CaptionRow)

    /**
     * A VAD segment that is still being spoken. SenseVoice is offline, so the
     * text is re-decoded from the growing window and replaced as it gets more
     * complete; it has no sequence number, translations, speaker or play clip
     * until the engine closes the segment and emits the final caption.
     */
    function PartialCaptionRow({ t, partial }) {
      const source = partial.source === 'remote' ? t('sourceRemote') : partial.source === 'mic' ? t('sourceMic') : null
      return h(
        'div',
        {
          key: `partial:${partial.source || 'mic'}`,
          style: { display: 'flex', gap: 10, padding: '3px 6px', alignItems: 'baseline', opacity: 0.78 },
        },
        h(
          'span',
          {
            style: {
              flex: '0 0 auto',
              fontSize: 11,
              opacity: 0.6,
              fontVariantNumeric: 'tabular-nums',
            },
          },
          fmtTime(partial.t0),
        ),
        source ? h('span', { style: { flex: '0 0 auto', fontSize: 11, opacity: 0.55 } }, source) : null,
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h('span', { style: { fontStyle: 'italic' } }, partial.text),
          h('span', { style: { marginLeft: 8, fontSize: 11, fontStyle: 'normal', opacity: 0.5 } }, t('recognizing')),
        ),
      )
    }

    /** The caption list, or the reason there is none. */
    function TranscriptView({ t, captions, partials = [], status, renaming, showRefined, openRefined, ...row }) {
      if (captions.length === 0 && partials.length === 0) {
        return h(
          'div',
          { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } },
          status === 'offline' ? t('engineDown') : t('emptyTranscript'),
        )
      }
      return [
        ...captions.map(caption => {
          const isRenaming = Boolean(renaming && renaming.id === caption.id)
          return h(MemoCaptionRow, {
            key: caption.id,
            t,
            caption,
            ...row,
            isRenaming,
            renameValue: isRenaming ? renaming.value : '',
            refinedOpen: Boolean(showRefined || openRefined[caption.id]),
          })
        }),
        ...partials.map(partial => h(PartialCaptionRow, { t, partial })),
      ]
    }

    /** Document-level verification state; per-claim annotations live in the minutes body. */
    function MinutesAuditNotice({ t, audit }) {
      const counts = (audit && audit.counts) || {}
      const stale = Boolean(audit && audit.stale)
      const status = audit && !stale ? audit.status : 'unverified'
      const text =
        status === 'verified'
          ? t('minutesVerified', { n: counts.verified ?? 0 })
          : status === 'partial'
            ? t('minutesPartial', { n: counts.verified ?? 0, pending: counts.pending ?? 0 })
            : status === 'review'
              ? t('minutesReview', { n: counts.pending ?? 0 })
              : stale
                ? t('minutesStale')
                : t('minutesUnverified')
      const verified = status === 'verified'
      return h(
        'div',
        {
          role: 'status',
          style: {
            margin: '0 0 12px',
            padding: '8px 10px',
            borderRadius: 8,
            background: verified ? 'rgba(22,163,74,.10)' : 'rgba(245,158,11,.13)',
            border: `1px solid ${verified ? 'rgba(22,163,74,.28)' : 'rgba(217,119,6,.30)'}`,
            fontSize: 12,
            lineHeight: 1.6,
          },
        },
        h('div', { style: { fontWeight: 600, color: verified ? '#15803d' : '#b45309' } }, text),
        (counts.repaired ?? 0) > 0 && !stale
          ? h('div', { style: { opacity: 0.8 } }, t('minutesRepaired', { n: counts.repaired }))
          : null,
      )
    }

    /**
     * The first model result is visible, but no verification verdict exists yet.
     * Keep this distinct from both the green verified state and the amber
     * "needs review" state, which means an independent check has run.
     */
    function MinutesPreviewNotice({ t }) {
      return h(
        'div',
        {
          role: 'status',
          'data-minutes-state': 'verifying',
          style: {
            margin: '0 0 12px',
            padding: '8px 10px',
            borderRadius: 8,
            background: 'rgba(37,99,235,.12)',
            border: '1px solid rgba(37,99,235,.35)',
            fontSize: 12,
            lineHeight: 1.6,
          },
        },
        h('div', { style: { fontWeight: 600, color: '#1d4ed8' } }, t('minutesVerifying')),
        h('div', { style: { opacity: 0.85 } }, t('minutesVerifyingHint')),
      )
    }

    /** The minutes of the meeting on screen, rendered from markdown. */
    function MinutesPane({ t, minutes, audit, viewing, onJump, preview }) {
      const provisional =
        preview && typeof preview.text === 'string' && preview.text.trim().length > 0 ? preview.text : null
      const source = provisional !== null ? provisional : viewing ? viewing.minutes : minutes
      if (source === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
      if (!source.trim()) {
        return h(
          'div',
          { style: { padding: 24, fontSize: 13, lineHeight: 1.9 } },
          h('div', { style: { opacity: 0.7, marginBottom: 8 } }, t('minutesEmpty')),
          h(
            'code',
            {
              style: {
                display: 'block',
                padding: '10px 12px',
                borderRadius: 8,
                background: 'rgba(127,127,127,.12)',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
              },
            },
            t('minutesHint'),
          ),
        )
      }
      return h(
        'div',
        null,
        provisional !== null ? h(MinutesPreviewNotice, { t }) : h(MinutesAuditNotice, { t, audit }),
        renderMarkdown(source, onJump),
      )
    }

    /** Saved meetings: the list only; batch actions live in the meeting row. */
    function HistoryPane({ t, history, viewing, selected, setSelected, onOpen }) {
      if (history === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
      // A re-cut lives inside its original's directory and is reached through the
      // action bar's pair buttons, so the history needs no filter or extra entry.
      if (history.length === 0)
        return h('div', { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } }, t('historyEmpty'))
      return h(
        'div',
        null,
        history.map(item => {
          const when = item.startedAt ? new Date(item.startedAt) : null
          const dateLabel =
            when && !Number.isNaN(when.getTime())
              ? when.toLocaleString()
              : item.id.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5')
          return h(
            'div',
            {
              key: item.id,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '7px 8px',
                borderRadius: 8,
                borderBottom: '1px solid rgba(127,127,127,.12)',
                background: viewing && viewing.id === item.id ? 'rgba(76,111,255,.16)' : 'transparent',
              },
            },
            h('input', {
              type: 'checkbox',
              checked: !!selected[item.id],
              'aria-label': t('selectMeeting'),
              onChange: event => setSelected(previous => ({ ...previous, [item.id]: event.target.checked })),
            }),
            h(
              'button',
              {
                type: 'button',
                onClick: () => onOpen(item.id),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  textAlign: 'left',
                  font: 'inherit',
                  flex: 1,
                  minWidth: 0,
                  padding: 0,
                },
              },
              h(
                'div',
                { style: { fontSize: 13, display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 } },
                h('span', { style: { flex: '0 0 auto' } }, dateLabel),
                // The minutes' own H1, shown after the timestamp so a long list is
                // identifiable by topic rather than by date alone.
                item.title ? h('span', { style: { flex: '0 0 auto', opacity: 0.35 } }, '·') : null,
                item.title
                  ? h(
                      'span',
                      {
                        title: item.title,
                        style: {
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontSize: 12.5,
                          color: 'var(--dsw-alias-label-secondary, #61666b)',
                        },
                      },
                      item.title,
                    )
                  : null,
              ),
              h(
                'div',
                { style: { fontSize: 11, opacity: 0.6, marginTop: 1 } },
                t('segments', { n: item.captions }) +
                  (item.durationSeconds ? ` · ${fmtTime(item.durationSeconds)}` : ''),
              ),
            ),
            h(
              'span',
              { style: { display: 'flex', gap: 6, fontSize: 11, opacity: 0.75 } },
              item.minutes || item.recutMinutes
                ? h(
                    'span',
                    {
                      // When only the re-cut has minutes, say where they live so the
                      // badge does not promise minutes on the original's tab.
                      title: !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : undefined,
                      style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' },
                    },
                    t('badgeMinutes'),
                  )
                : null,
              item.refined
                ? h(
                    'span',
                    { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } },
                    t('badgeRefined'),
                  )
                : null,
              item.diarization
                ? h(
                    'span',
                    { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } },
                    t('badgeSpeaker'),
                  )
                : null,
            ),
          )
        }),
      )
    }

    /** The speaker popover: rename, reassign this caption, or merge speakers. */
    function SpeakerMenu({ t, menu, speakerIds, lookupSpeakerName, onClose, onAssign, onMerge, onRename }) {
      if (!menu) return null
      const current = menu.key
      // A person may not be merged across capture sources: those are separate
      // speaker namespaces, even when their local numbers happen to match.
      const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
      const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id))
      const close = onClose
      const menuRow = (label, children) =>
        h(
          'div',
          {
            style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 },
          },
          h('span', { style: { fontSize: 11, color: '#9aa4b2' } }, label),
          ...children,
        )
      const chips = menuSpeakerIds.map(id =>
        smallButton(
          id === current ? `[${labelFor(id)}]` : labelFor(id),
          () => onAssign(menu.id, parseSpeakerRef(id).speaker, menu.source),
          domKey('assign', id),
        ),
      )
      return h(
        React.Fragment,
        null,
        h('div', { style: { position: 'fixed', inset: 0, zIndex: 30 }, onMouseDown: close }),
        h(
          'div',
          {
            style: {
              position: 'fixed',
              left: menu.x,
              top: menu.y,
              zIndex: 31,
              width: 250,
              padding: '8px 10px 10px',
              borderRadius: 10,
              fontSize: 12,
              color: '#f2f3f5',
              background: '#1e222c',
              border: '1px solid rgba(255,255,255,.16)',
              boxShadow: '0 16px 40px rgba(0,0,0,.5)',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h(
              'span',
              { style: { fontSize: 12, fontWeight: 600 } },
              current == null ? t('speakerUnknown') : labelFor(current),
            ),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                title: t('close'),
                'aria-label': t('close'),
                onClick: close,
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: '#9aa4b2',
                  cursor: 'pointer',
                  fontSize: 14,
                  padding: 0,
                  lineHeight: 1,
                },
              },
              '×',
            ),
          ),
          current != null
            ? h(
                'div',
                { style: { marginTop: 6 } },
                smallButton(t('renameSpeaker'), () => onRename(menu.id, current, lookupSpeakerName(current)), 'rename'),
              )
            : null,
          menuRow(t('speakerAssign'), [
            ...chips,
            smallButton(t('speakerNew'), () => onAssign(menu.id, 'new', menu.source), 'new'),
            current != null
              ? smallButton(t('speakerClear'), () => onAssign(menu.id, 'none', menu.source), 'clear')
              : null,
          ]),
          current != null && menuSpeakerIds.filter(id => id !== current).length > 0
            ? menuRow(
                t('speakerMerge', { name: labelFor(current) }),
                menuSpeakerIds
                  .filter(id => id !== current)
                  .map(id => smallButton(labelFor(id), () => onMerge(current, id, menu.source), domKey('merge', id))),
              )
            : null,
        ),
      )
    }

    /**
     * The per-meeting actions for the tab on screen: fixed slots, fixed order, so
     * the bar does not reflow between the live meeting and a saved one. An action
     * that cannot run keeps its slot, disabled, with the reason in its tooltip.
     */
    function MeetingActions({
      t,
      tab,
      state,
      captions,
      recording,
      hasRecut,
      supportsDiarize,
      speakerIds,
      voiceprintCount,
      retranslate,
      retranslateActive,
      targets,
      hasMinutes,
      minutesBusy,
      minutesVerifying,
      onDiarize,
      onMatchVoiceprints,
      onAskDeleteDiarization,
      onRefine,
      onRecut,
      recutting,
      onStartRetranslate,
      onCopyTranscript,
      onRequestMinutes,
      onRefreshMinutes,
      onCopyMinutes,
    }) {
      const buttons = []
      if (tab === 'transcript') {
        const diarizeReason = recording
          ? t('reasonRecording')
          : !supportsDiarize
            ? t('reasonNoDiarization')
            : state.diarizing
              ? t('reasonDiarizing')
              : state.refining
                ? t('reasonRefining')
                : null
        buttons.push(
          actionButton(speakerIds.length > 0 ? t('diarizeAgain') : t('diarizeNow'), onDiarize, {
            key: 'diarize',
            disabled: diarizeReason !== null,
            reason: diarizeReason,
          }),
        )
        const voiceprintReason = !supportsDiarize
          ? t('reasonNoDiarization')
          : speakerIds.length === 0
            ? t('reasonNeedSpeakers')
            : voiceprintCount === 0
              ? t('voiceprintNoProfiles')
              : recording
                ? t('reasonRecording')
                : state.diarizing
                  ? t('reasonDiarizing')
                  : state.refining
                    ? t('reasonRefining')
                    : recutting
                      ? t('reasonRecutting')
                      : null
        buttons.push(
          actionButton(t('matchVoiceprints'), onMatchVoiceprints, {
            key: 'matchVoiceprints',
            disabled: voiceprintReason !== null,
            reason: voiceprintReason,
            title: t('matchVoiceprintsHint'),
          }),
        )
        // Deleting labels cleans up an existing result; it appears once there is
        // one, and is not one of the fixed slots.
        if (!recording && supportsDiarize && speakerIds.length > 0) {
          buttons.push(
            actionButton(t('diarizeDelete'), onAskDeleteDiarization, {
              key: 'diarizeDelete',
              disabled: state.diarizing,
              reason: state.diarizing ? t('reasonDiarizing') : undefined,
            }),
          )
        }
        const refineReason = recording
          ? t('reasonRecording')
          : state.refining
            ? t('reasonRefining')
            : state.diarizing
              ? t('reasonDiarizing')
              : recutting
                ? t('reasonRecutting')
                : state.whisper === false
                  ? t('reasonNoWhisper')
                  : captions.length === 0
                    ? t('reasonNoCaptions')
                    : null
        buttons.push(
          actionButton(t('refine'), onRefine, {
            key: 'refine',
            disabled: refineReason !== null,
            reason: refineReason,
            title: t('refineHint'),
          }),
        )
        // A re-cut reads the saved recording and writes the meeting's recut/
        // child, so it only makes sense once the recording has stopped.
        const recutReason = recording
          ? t('reasonRecording')
          : recutting
            ? t('reasonRecutting')
            : state.diarizing
              ? t('reasonDiarizing')
              : state.refining
                ? t('reasonRefining')
                : null
        buttons.push(
          actionButton(recutting ? t('recutting') : hasRecut ? t('recut') : t('recutCreate'), onRecut, {
            key: 'recut',
            disabled: recutReason !== null,
            reason: recutReason,
            title: t('recutHint'),
          }),
        )
        // Retranslation is manual by design: it is the only way a finished
        // meeting gains a language added later, or gets a better pass.
        const retranslateReason = retranslateActive
          ? t('retranslateAlready')
          : recording
            ? t('reasonRecording')
            : (targets || []).length === 0
              ? t('retranslateNoTargets')
              : null
        buttons.push(
          actionButton(
            retranslateActive
              ? t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 })
              : t('retranslate'),
            () => void onStartRetranslate(),
            {
              key: 'retranslate',
              disabled: retranslateReason !== null,
              reason: retranslateReason,
              title: t('retranslateHint'),
            },
          ),
        )
        buttons.push(
          actionButton(t('copyTranscript'), onCopyTranscript, {
            key: 'copyTranscript',
            disabled: captions.length === 0,
            reason: captions.length === 0 ? t('reasonNoCaptions') : undefined,
          }),
        )
      } else if (tab === 'minutes') {
        const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
        buttons.push(
          actionButton(generatingMinutes ? t('minutesGenerating') : t('generateMinutes'), onRequestMinutes, {
            key: 'generate',
            disabled: generatingMinutes,
            reason: generatingMinutes ? t('reasonGenerating') : undefined,
          }),
        )
        buttons.push(actionButton(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
        buttons.push(
          actionButton(t('copyMinutes'), onCopyMinutes, {
            key: 'copyMinutes',
            disabled: !hasMinutes || minutesVerifying === true,
            reason: minutesVerifying ? t('reasonMinutesVerifying') : !hasMinutes ? t('reasonNoMinutes') : undefined,
          }),
        )
      }
      return buttons
    }

    /** One tone's colour and emphasis, shared by every notice. */
    const NOTICE_STYLE = {
      progress: { color: '#38bdf8' },
      success: { color: '#86efac' },
      info: { color: 'inherit', opacity: 0.65 },
      warning: { color: '#fbbf24' },
      error: { color: '#f87171' },
      confirm: {
        color: '#f87171',
        padding: '6px 10px',
        borderRadius: 8,
        background: 'rgba(248,113,113,.12)',
        border: '1px solid rgba(248,113,113,.35)',
      },
    }

    /** One notice: text, its notice-scoped actions, and a dismiss control. */
    function NoticeItem({ t, notice, onDismiss }) {
      // A progress notice has no ×: it would hide the only cancel. A confirmation
      // has its own cancel action, so it needs none either.
      const canDismiss = notice.dismissible !== false && notice.tone !== 'progress' && notice.tone !== 'confirm'
      return h(
        'span',
        {
          key: notice.key,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            maxWidth: 520,
            ...NOTICE_STYLE[notice.tone],
          },
        },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, title: notice.title }, notice.text),
        ...(notice.actions || []).map(action =>
          actionButton(action.label, action.onClick, { key: action.key ?? action.label, size: 'small' }),
        ),
        canDismiss
          ? h(
              'button',
              {
                type: 'button',
                title: t('dismissNotice'),
                'aria-label': t('dismissNotice'),
                onClick: () => onDismiss(notice),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontSize: 14,
                  lineHeight: 1,
                  padding: 0,
                  opacity: 0.7,
                },
              },
              '×',
            )
          : null,
      )
    }

    /** The one temporary row: progress, results, warnings, errors, confirmations. */
    function StatusStrip({ t, notices, onDismiss }) {
      if (notices.length === 0) return null
      return h(
        'div',
        {
          role: 'status',
          'aria-live': 'polite',
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            rowGap: 4,
            flexWrap: 'wrap',
            padding: '6px 20px',
            borderBottom: '1px solid rgba(127,127,127,.12)',
            background: 'rgba(127,127,127,.04)',
            fontSize: 12,
          },
        },
        ...notices.map(notice => h(NoticeItem, { key: notice.key, t, notice, onDismiss })),
      )
    }

    /**
     * Non-blocking microphone recovery prompt. It never covers the meeting page
     * or stops the recording; choosing is optional while the original device is
     * awaited, and the collapsed row keeps the way back to this list visible.
     */
    function MicrophoneRecoveryPanel({ t, ui, onChoose, onDismiss }) {
      const state = ui.state
      if (!ui.active || !state.promptOpen) return null
      const target = state.pending || state.choice || state.device
      const name = target && target.label ? target.label : t('micRecoveryUnnamed')
      const canIdentify = Boolean(state.device && state.device.deviceId)
      let message
      if (state.phase === 'connecting') {
        message = t(state.mode === 'manual' ? 'micRecoveringManual' : 'micRecoveringAuto', { device: name })
      } else if (state.error) {
        message = t(state.mode === 'manual' || state.choice ? 'micRecoveryFailedManual' : 'micRecoveryFailedAuto', {
          device: name,
          reason: state.error,
        })
      } else {
        message = canIdentify ? t('micRecoveryBody', { device: name }) : t('micRecoveryBodyUnknown')
      }
      const deviceButtons = ui.devices.map((item, index) => {
        const label = item.label || t('micDeviceFallback', { n: index + 1 })
        const busy =
          state.phase === 'connecting' &&
          state.mode === 'manual' &&
          state.pending &&
          state.pending.deviceId === item.deviceId
        return actionButton(label, () => onChoose({ deviceId: item.deviceId, label: item.label || '' }), {
          key: `mic-${item.deviceId}`,
          size: 'small',
          disabled: busy,
        })
      })
      return h(
        'div',
        {
          role: 'alert',
          'aria-live': 'assertive',
          style: {
            margin: '10px 20px 0',
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid rgba(245,158,11,.45)',
            background: 'rgba(245,158,11,.1)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 13,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h(
              'div',
              { style: { fontWeight: 600, fontSize: 13 } },
              t(
                state.phase === 'connecting'
                  ? 'micRecoveryReconnectingTitle'
                  : state.error
                    ? 'micRecoveryFailedTitle'
                    : 'micRecoveryTitle',
              ),
            ),
            h('div', { style: { fontSize: 12.5, lineHeight: 1.55, marginTop: 2 } }, message),
          ),
          actionButton(t('micRecoveryCollapse'), onDismiss, {
            key: 'collapseMicRecovery',
            size: 'small',
            title: t('micRecoveryCollapse'),
          }),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, opacity: 0.8 } }, t('micRecoveryChoose')),
          deviceButtons.length > 0
            ? deviceButtons
            : h('span', { style: { fontSize: 12, opacity: 0.75 } }, t('micRecoveryNoDevices')),
        ),
        state.phase === 'waiting' && state.choice && state.error
          ? actionButton(t('micRecoveryRetry', { device: name }), () => onChoose(state.choice), {
              key: 'retryMicRecovery',
              size: 'small',
            })
          : null,
      )
    }

    /** Second row: the meeting on screen, its actions, and the transcript search. */
    function MeetingActionBar({ context, actions, search }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '8px 20px',
            borderBottom: '1px solid rgba(127,127,127,.12)',
            background: 'rgba(127,127,127,.03)',
          },
        },
        ...context,
        // `actions` is one element (a tab's action component) or an array (the
        // history batch), so it is rendered as a child rather than spread.
        context.length > 0 && actions ? divider() : null,
        actions,
        h('span', { style: { flex: 1 } }),
        search,
      )
    }

    /** The transcript search, right-aligned in the meeting row. */
    function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
      return h(
        React.Fragment,
        null,
        h('input', {
          type: 'text',
          value: search,
          placeholder: t('searchPlaceholder'),
          onChange: event => onSearch(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent && event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              onStep(event.shiftKey ? -1 : 1)
            }
            if (event.key === 'Escape') onSearch('')
          },
          style: {
            width: 220,
            height: 26,
            borderRadius: 7,
            fontSize: 12,
            padding: '0 8px',
            background: 'rgba(127,127,127,.10)',
            color: 'inherit',
            border: '1px solid rgba(127,127,127,.3)',
          },
        }),
        query
          ? h(
              'span',
              { style: { fontSize: 11, opacity: 0.65, fontVariantNumeric: 'tabular-nums' } },
              occurrences.length > 0 ? `${safeMatchIndex + 1}/${occurrences.length}` : t('searchNoMatch'),
            )
          : null,
        query
          ? actionButton('◀', () => onStep(-1), { key: 'prev', title: t('searchPrev'), ariaLabel: t('searchPrev') })
          : null,
        query
          ? actionButton('▶', () => onStep(1), { key: 'next', title: t('searchNext'), ariaLabel: t('searchNext') })
          : null,
        query
          ? actionButton('×', () => onSearch(''), {
              key: 'clear',
              title: t('searchClear'),
              ariaLabel: t('searchClear'),
            })
          : null,
      )
    }

    /** Plugin-level row: identity, page tabs, display preference, recorder, settings. */
    function MeetingToolbar({
      t,
      tab,
      onSelectTab,
      recording,
      captions,
      showRefined,
      onSetShowRefined,
      onStart,
      onStop,
      startReason,
      stopReason,
      onOpenSettings,
    }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 20px',
            borderBottom: '1px solid rgba(127,127,127,.2)',
            flexWrap: 'wrap',
          },
        },
        h('span', {
          style: {
            width: 8,
            height: 8,
            borderRadius: 4,
            flex: '0 0 auto',
            background: recording ? '#22c55e' : '#94a3b8',
          },
        }),
        h('span', { style: { fontWeight: 600, fontSize: 15 } }, recording ? t('recording') : t('meetingTitle')),
        h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('segments', { n: captions.length })),
        divider(),
        pageTabButton({
          label: t('transcript'),
          value: 'transcript',
          active: tab === 'transcript',
          onSelect: onSelectTab,
        }),
        pageTabButton({ label: t('minutes'), value: 'minutes', active: tab === 'minutes', onSelect: onSelectTab }),
        pageTabButton({ label: t('history'), value: 'history', active: tab === 'history', onSelect: onSelectTab }),
        h('span', { style: { flex: 1 } }),
        h(
          'label',
          {
            style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', opacity: 0.85 },
          },
          h('input', {
            type: 'checkbox',
            checked: showRefined,
            onChange: event => onSetShowRefined(event.target.checked),
          }),
          t('showRefined'),
        ),
        actionButton(t(recording ? 'stop' : 'start'), recording ? onStop : onStart, {
          key: 'record',
          disabled: recording ? stopReason !== null : startReason !== null,
          reason: recording ? stopReason : startReason,
        }),
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle,
            title: t('settings'),
            onClick: onOpenSettings,
          },
          `⚙ ${t('settings')}`,
        ),
      )
    }

    /** Footer: the engine address, the open folder and the overlay state. */
    function PageFooter({ t, state, settings }) {
      return h(
        'div',
        {
          style: {
            padding: '6px 20px',
            borderTop: '1px solid rgba(127,127,127,.2)',
            fontSize: 11,
            opacity: 0.55,
            display: 'flex',
            gap: 14,
          },
        },
        h('span', null, t('engineLabel', { port: PORT })),
        state.dir ? h('span', null, String(state.dir).split(/[\\/]/).pop()) : null,
        h('span', null, t(settings?.overlayEnabled === false ? 'overlayOff' : 'overlayOn')),
      )
    }

    /** Settings dialog shell: backdrop, panel, header, tab bar and the active tab. */
    function SettingsDialog({
      t,
      settings,
      settingsTab,
      onSelectTab,
      onClose,
      state,
      targets,
      onToggleTarget,
      onPatch,
      downloadNote,
      onDownload,
      nameBook,
      onRemoveName,
      speakerIds,
      lookupSpeakerName,
      speakerCountText,
      onMergeSpeaker,
      onVoiceprintRequest,
      voiceprintProfiles,
      voiceprintLibrary,
      modelInstalled,
    }) {
      return h(
        'div',
        {
          style: {
            position: 'absolute',
            inset: 0,
            zIndex: 20,
            background: 'rgba(8,10,16,.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
          onMouseDown: event => {
            if (event.target === event.currentTarget) onClose()
          },
          role: 'presentation',
        },
        h(
          'div',
          {
            style: {
              width: 'min(600px, 92%)',
              maxHeight: '84%',
              display: 'flex',
              flexDirection: 'column',
              background: '#1e222c',
              color: '#f2f3f5',
              border: '1px solid rgba(255,255,255,.16)',
              borderRadius: 14,
              boxShadow: '0 24px 70px rgba(0,0,0,.55)',
            },
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('settings'),
            onKeyDown: event => {
              if (event.key === 'Escape') onClose()
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', padding: '14px 20px 6px' } },
            h('span', { style: { fontWeight: 600, fontSize: 15 } }, t('settings')),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, autoFocus: true, onClick: onClose }, t('close')),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                gap: 2,
                padding: '0 16px',
                borderBottom: '1px solid rgba(255,255,255,.1)',
              },
            },
            settingsTabButton({
              id: 'models',
              label: t('tabModels'),
              active: settingsTab === 'models',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'audio',
              label: t('tabAudio'),
              active: settingsTab === 'audio',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'minutes',
              label: t('tabMinutes'),
              active: settingsTab === 'minutes',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'translate',
              label: t('tabTranslate'),
              active: settingsTab === 'translate',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'ai',
              label: t('tabAi'),
              active: settingsTab === 'ai',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'speakers',
              label: t('tabSpeakers'),
              active: settingsTab === 'speakers',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'voiceprints',
              label: t('tabVoiceprints'),
              active: settingsTab === 'voiceprints',
              onSelect: onSelectTab,
            }),
            settingsTabButton({
              id: 'overlay',
              label: t('tabOverlay'),
              active: settingsTab === 'overlay',
              onSelect: onSelectTab,
            }),
          ),
          h(
            'div',
            { style: { padding: '4px 20px 20px', overflowY: 'auto', minHeight: 280 } },
            settingsTab === 'models'
              ? h(SettingsModels, { t, settings, state, onPatch, downloadNote, onDownload, modelInstalled })
              : null,
            settingsTab === 'audio' ? h(SettingsAudio, { t, settings, state, onPatch }) : null,
            settingsTab === 'minutes' ? h(SettingsMinutes, { t, settings, state, onPatch }) : null,
            settingsTab === 'translate'
              ? h(SettingsTranslate, { t, settings, state, targets, onToggleTarget, onPatch })
              : null,
            settingsTab === 'ai' ? h(SettingsAi, { t, settings, state, onPatch }) : null,
            settingsTab === 'overlay' ? h(SettingsOverlay, { t, settings, onPatch }) : null,
            settingsTab === 'voiceprints' ? h(SettingsVoiceprints, { t, settings, onPatch, voiceprintLibrary }) : null,
            settingsTab === 'speakers'
              ? h(SettingsSpeakers, {
                  t,
                  settings,
                  onPatch,
                  nameBook,
                  onRemoveName,
                  speakerIds,
                  lookupSpeakerName,
                  speakerCountText,
                  onMergeSpeaker,
                  onVoiceprintRequest,
                  voiceprintProfiles,
                })
              : null,
          ),
        ),
      )
    }

    /** The models tab: download state and the four local models. */
    function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
      const progress =
        state.download && state.download.active
          ? state.download.total > 0
            ? Math.round((state.download.received / state.download.total) * 100) + '%'
            : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
          : null
      const offline = state.status === 'offline'
      // Optional pieces that this host cannot run are left out instead of offering
      // a download that would fail (for example Whisper on macOS, or the re-cut on
      // Intel Macs where onnxruntime-node has no darwin/x64 binary).
      const canRecut = !state.support || state.support.recut !== false
      const canDiarize = !state.support || state.support.recut !== false
      const canWhisper = !state.support || state.support.whisper !== false
      return h(
        React.Fragment,
        null,
        section(t('modelsTitle')),
        modelRow({
          t,
          modelKey: 'core',
          label: t('modelCore'),
          size: '232 MB',
          installed: modelInstalled('core'),
          offline,
          onDownload,
        }),
        canDiarize
          ? modelRow({
              t,
              modelKey: 'diarization',
              label: t('modelDiarization'),
              size: '34 MB + ONNX Runtime',
              installed: modelInstalled('diarization'),
              offline,
              onDownload,
            })
          : null,
        canRecut
          ? modelRow({
              t,
              modelKey: 'segmentation',
              label: t('modelSegmentation'),
              size: '116 MB',
              installed: modelInstalled('segmentation'),
              offline,
              onDownload,
            })
          : null,
        canWhisper
          ? modelRow({
              t,
              modelKey: 'whisper',
              label: t('modelWhisper'),
              size: '570 MB',
              installed: modelInstalled('whisper'),
              offline,
              onDownload,
            })
          : null,
        progress !== null
          ? h(
              'div',
              { style: { fontSize: 12, marginTop: 8 } },
              `${t('downloading')} ${state.download.label || ''} ${progress}`,
            )
          : null,
        downloadNote ? h('div', { style: { fontSize: 12, color: '#f87171', marginTop: 6 } }, downloadNote) : null,
        section(t('meetingLanguage')),
        field(
          t('meetingLanguage'),
          h(
            'select',
            {
              value: settings.meetingLanguage || 'auto',
              onChange: event => void onPatch({ meetingLanguage: event.target.value }),
              style: selectStyle,
            },
            languageOptions(t('meetingLanguageAuto')),
          ),
        ),
        section(t('behavior')),
        field(
          t('refineMax'),
          numberInput(settings.refineMaxMinutes ?? 30, 1, 5, 240, value => void onPatch({ refineMaxMinutes: value })),
        ),
        field(
          t('threadsLabel'),
          numberInput(settings.threads ?? 14, 1, 1, 32, value => void onPatch({ threads: value })),
        ),
      )
    }

    /** The minutes tab: auto-generation, language, model and the extra prompt. */
    function SettingsMinutes({ t, settings, state, onPatch }) {
      return h(
        React.Fragment,
        null,
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 10px' } },
          h('input', {
            type: 'checkbox',
            checked: settings.autoMinutes !== false,
            onChange: event => void onPatch({ autoMinutes: event.target.checked }),
          }),
          t('autoMinutes'),
        ),
        field(
          t('minutesLanguage'),
          h(
            'select',
            {
              value: settings.minutesLanguage || 'auto',
              onChange: event => void onPatch({ minutesLanguage: event.target.value }),
              style: selectStyle,
            },
            languageOptions(t('autoLanguage')),
          ),
        ),
        state.llmRoutes && state.llmRoutes.length > 0
          ? h(
              React.Fragment,
              null,
              field(
                t('minutesModel'),
                modelSelect({
                  t,
                  value: settings.minutesModel || 'auto',
                  settingKey: 'minutesModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('minutesEffort'),
                hint: t('minutesEffortHint'),
                settingKey: 'minutesEffort',
                value: settings.minutesEffort || 'auto',
                onPatch,
              }),
            )
          : null,
        h(
          'div',
          { style: { marginTop: 10 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2' } }, t('minutesPromptLabel')),
            h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('minutesPromptHint')),
          ),
          h('textarea', {
            defaultValue: settings.minutesPrompt ?? '',
            placeholder: t('minutesPromptPlaceholder'),
            rows: 8,
            onBlur: event => void onPatch({ minutesPrompt: event.target.value }),
            style: {
              width: '100%',
              boxSizing: 'border-box',
              resize: 'vertical',
              minHeight: 120,
              borderRadius: 7,
              fontSize: 12,
              padding: '6px 8px',
              lineHeight: 1.5,
              background: 'rgba(255,255,255,.06)',
              color: '#f2f3f5',
              border: '1px solid rgba(255,255,255,.22)',
            },
          }),
        ),
      )
    }

    /** The AI correction tab: opt-in switch, model, thinking and the meeting prompt. */
    function SettingsAi({ t, settings, state, onPatch }) {
      const routes = state.llmRoutes && state.llmRoutes.length > 0
      return h(
        React.Fragment,
        null,
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 4px' } },
          h('input', {
            type: 'checkbox',
            checked: settings.aiCorrect === true,
            onChange: event => void onPatch({ aiCorrect: event.target.checked }),
          }),
          t('aiCorrectLabel'),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, lineHeight: 1.6, marginBottom: 14 } },
          t('aiCorrectHint'),
        ),
        routes
          ? h(
              React.Fragment,
              null,
              field(
                t('aiCorrectModel'),
                modelSelect({
                  t,
                  value: settings.aiCorrectModel || 'auto',
                  settingKey: 'aiCorrectModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('aiCorrectEffort'),
                hint: t('aiCorrectEffortHint'),
                settingKey: 'aiCorrectEffort',
                value: settings.aiCorrectEffort || 'off',
                onPatch,
              }),
            )
          : null,
        h(
          'div',
          { style: { marginTop: 10 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2' } }, t('aiCorrectPromptLabel')),
            h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('aiCorrectPromptHint')),
          ),
          h('textarea', {
            defaultValue: settings.aiCorrectPrompt ?? '',
            placeholder: t('aiCorrectPromptPlaceholder'),
            rows: 8,
            onBlur: event => void onPatch({ aiCorrectPrompt: event.target.value }),
            style: {
              width: '100%',
              boxSizing: 'border-box',
              resize: 'vertical',
              minHeight: 120,
              borderRadius: 7,
              fontSize: 12,
              padding: '6px 8px',
              lineHeight: 1.5,
              background: 'rgba(255,255,255,.06)',
              color: '#f2f3f5',
              border: '1px solid rgba(255,255,255,.22)',
            },
          }),
        ),
      )
    }

    /** The translation tab: targets, the live model, and the retranslation job. */
    function SettingsTranslate({ t, settings, state, targets, onToggleTarget, onPatch }) {
      return h(
        React.Fragment,
        null,
        section(t('translateTargets')),
        h(
          'div',
          { style: { display: 'flex', gap: 6 } },
          ...LANGS.map(lang =>
            h(
              'button',
              {
                key: lang.code,
                type: 'button',
                onClick: () => onToggleTarget(lang.code),
                style: {
                  ...buttonStyle,
                  minWidth: 40,
                  border: `1px solid ${targets.includes(lang.code) ? ACCENT : 'rgba(127,127,127,.3)'}`,
                  background: targets.includes(lang.code) ? 'rgba(76,111,255,.18)' : 'transparent',
                },
              },
              lang.short,
            ),
          ),
        ),
        state.llmRoutes && state.llmRoutes.length > 0
          ? h(
              React.Fragment,
              null,
              section(t('tabTranslate')),
              field(
                t('translateModel'),
                modelSelect({
                  t,
                  value: settings.translateModel || 'auto',
                  settingKey: 'translateModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('translateEffort'),
                hint: t('translateEffortHint'),
                settingKey: 'translateEffort',
                value: settings.translateEffort || 'off',
                onPatch,
              }),
              contextRow({
                t,
                label: t('translateContext'),
                hint: t('translateContextHint'),
                settingKey: 'translateContext',
                value: settings.translateContext ?? 2,
                onPatch,
              }),
              // A language added here is not backfilled: the lines spoken
              // before it existed are left to the retranslation button.
              section(t('retranslate')),
              h('div', { style: { fontSize: 11, color: '#7f8896', marginBottom: 8 } }, t('retranslateHint')),
              field(
                t('retranslateModel'),
                modelSelect({
                  t,
                  value: settings.retranslateModel || 'auto',
                  settingKey: 'retranslateModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('retranslateEffort'),
                hint: t('retranslateEffortHint'),
                settingKey: 'retranslateEffort',
                value: settings.retranslateEffort || 'auto',
                onPatch,
              }),
              field(
                t('retranslateBudget'),
                numberInput(
                  settings.retranslateBudget ?? 8000,
                  500,
                  500,
                  32000,
                  value => void onPatch({ retranslateBudget: value }),
                  true,
                ),
              ),
              h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158 } }, t('retranslateBudgetHint')),
            )
          : null,
      )
    }

    /** The overlay tab: provisional captions, visibility, size, line count and dragging. */
    function SettingsOverlay({ t, settings, onPatch }) {
      return h(
        React.Fragment,
        null,
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
          h('input', {
            type: 'checkbox',
            checked: settings.streamingPreview === true,
            onChange: event => void onPatch({ streamingPreview: event.target.checked }),
          }),
          t('streamingPreviewLabel'),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, marginBottom: 14 } },
          t('streamingPreviewHint'),
        ),
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
          h('input', {
            type: 'checkbox',
            checked: settings.overlayEnabled !== false,
            onChange: event => void onPatch({ overlayEnabled: event.target.checked }),
          }),
          t('overlayEnabledLabel'),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, marginBottom: 12 } },
          t('overlayEnabledHint'),
        ),
        field(
          t('overlayScaleLabel'),
          numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void onPatch({ overlayScale: value })),
        ),
        field(
          t('overlayLinesLabel'),
          numberInput(settings.overlayLines ?? 3, 1, 2, 5, value => void onPatch({ overlayLines: value })),
        ),
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 8 } },
          h('input', {
            type: 'checkbox',
            checked: settings.overlayDrag === true,
            onChange: event => void onPatch({ overlayDrag: event.target.checked }),
          }),
          t('overlayDragLabel'),
        ),
        h('div', { style: { fontSize: 11, color: '#7f8896' } }, t('overlayHint')),
      )
    }

    /** The audio tab: input device, what the browser may process, system audio. */
    function SettingsAudio({ t, settings, state, onPatch }) {
      const [devices, setDevices] = React.useState([])
      React.useEffect(() => {
        const media = navigator.mediaDevices
        if (!media || !media.enumerateDevices) return undefined
        let live = true
        const refresh = () => {
          media
            .enumerateDevices()
            .then(list => {
              if (live) {
                setDevices(list.filter(item => item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId)))
              }
            })
            .catch(() => {})
        }
        refresh()
        // A microphone plugged in while the dialog is open should appear here too.
        if (media.addEventListener) media.addEventListener('devicechange', refresh)
        return () => {
          live = false
          if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
        }
      }, [])
      // Labels stay blank until the page has held the microphone once; number a blank
      // entry instead of showing an empty option.
      const deviceName = (item, index) => item.label || t('micDeviceFallback', { n: index + 1 })
      const note = text =>
        h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: -4, marginBottom: 12 } }, text)
      const systemAudioSupported = !state.support || state.support.systemAudio !== false
      const remoteAudio = state.remoteAudio || null
      const remoteStatus = remoteAudio && remoteAudio.status
      let remoteStatusLine = null
      if (
        remoteStatus &&
        remoteStatus !== 'off' &&
        (settings.remoteMeeting === true || remoteStatus === 'unavailable')
      ) {
        let text
        if (remoteStatus === 'ready') text = t('remoteAudioReady')
        else if (remoteStatus === 'starting') text = t('remoteAudioStarting')
        else if (
          remoteStatus === 'unavailable' &&
          state.support &&
          state.support.platform === 'darwin' &&
          state.support.systemAudio === false
        ) {
          text = t('remoteAudioUnavailable')
        } else if (remoteStatus === 'unavailable') {
          text = t('remoteAudioMissing')
        } else {
          text = t('remoteAudioFailed', { reason: remoteAudio.reason || 'unknown' })
        }
        const color = remoteStatus === 'ready' ? '#4ade80' : remoteStatus === 'starting' ? '#facc15' : '#f87171'
        remoteStatusLine = h('div', { style: { fontSize: 11, color, marginLeft: 22, marginTop: 4 } }, text)
      }
      const retryRemoteAudio = () => {
        void engineRequest('/system-audio/retry', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }).catch(() => {})
      }
      return h(
        React.Fragment,
        null,
        section(t('audioMic')),
        field(
          t('micDeviceLabel'),
          h(
            'select',
            {
              value: isPhysicalMicDeviceId(settings.micDeviceId) ? settings.micDeviceId : '',
              onChange: event => void onPatch({ micDeviceId: event.target.value }),
              style: { ...selectStyle, maxWidth: 240 },
            },
            h('option', { value: '', style: optionStyle }, t('micDeviceDefault')),
            devices.map((item, index) =>
              h(
                'option',
                { key: item.deviceId || String(index), value: item.deviceId, style: optionStyle },
                deviceName(item, index),
              ),
            ),
          ),
        ),
        note(t('micDeviceHint')),
        field(
          t('micProcessingLabel'),
          h(
            'select',
            {
              value: settings.micProcessing || 'clean',
              onChange: event => void onPatch({ micProcessing: event.target.value }),
              style: { ...selectStyle, maxWidth: 240 },
            },
            h('option', { value: 'clean', style: optionStyle }, t('micProcessingClean')),
            h('option', { value: 'raw', style: optionStyle }, t('micProcessingRaw')),
            h('option', { value: 'call', style: optionStyle }, t('micProcessingCall')),
          ),
        ),
        note(t('micProcessingHint')),
        section(t('audioSystem')),
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
          h('input', {
            type: 'checkbox',
            checked: settings.remoteMeeting === true,
            onChange: event => void onPatch({ remoteMeeting: event.target.checked }),
          }),
          t('remoteMeetingLabel'),
        ),
        h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 22 } }, t('remoteMeetingHint')),
        remoteStatusLine,
        remoteStatus &&
          (remoteStatus === 'failed' || remoteStatus === 'unavailable') &&
          systemAudioSupported &&
          settings.remoteMeeting === true
          ? h(
              'button',
              {
                type: 'button',
                onClick: retryRemoteAudio,
                style: { ...buttonStyle, marginLeft: 22, marginTop: 6 },
              },
              t('remoteAudioRetry'),
            )
          : null,
      )
    }

    /** The speakers tab: expected count, per-speaker merge, and the name book. */
    const voiceprintBoxStyle = {
      border: '1px solid rgba(127,127,127,.3)',
      borderRadius: 8,
      padding: 10,
      marginBottom: 10,
      fontSize: 12,
    }
    const formatVoiceprintDate = value => {
      const time = Number(value)
      if (!Number.isFinite(time) || time <= 0) return ''
      try {
        return new Date(time).toLocaleDateString()
      } catch {
        return ''
      }
    }
    const voiceprintSourceLabel = (t, source) =>
      source === 'remote' ? t('sourceRemote') : source === 'mic' ? t('sourceMic') : t('voiceprintSourceLegacy')
    const voiceprintTemplateMetaText = (t, template) =>
      t('voiceprintTemplateMeta', {
        source: voiceprintSourceLabel(t, template.source),
        seconds: Number(template.seconds ?? 0).toFixed(1),
        at: formatVoiceprintDate(template.updatedAt ?? template.createdAt),
      })
    const voiceprintOriginsText = (t, template) => {
      const ids = [...new Set((template.origins ?? []).map(origin => origin.meetingId).filter(Boolean))]
      return ids.length ? t('voiceprintTemplateOrigins', { ids: ids.join(', ') }) : ''
    }
    const sameVoiceprintName = (left, right) =>
      String(left ?? '')
        .trim()
        .toLocaleLowerCase() ===
      String(right ?? '')
        .trim()
        .toLocaleLowerCase()

    /** Play one saved template sample at a time; stopping is local to the caller. */
    function useTemplatePlayer() {
      const [playingTemplateId, setPlayingTemplateId] = React.useState(null)
      const audioRef = React.useRef(null)
      const stopTemplate = React.useCallback(() => {
        const audio = audioRef.current
        audioRef.current = null
        setPlayingTemplateId(null)
        if (!audio) return
        try {
          audio.pause?.()
        } catch {}
        try {
          audio.removeAttribute?.('src')
          audio.load?.()
        } catch {}
      }, [])
      React.useEffect(
        () => () => {
          const audio = audioRef.current
          audioRef.current = null
          if (!audio) return
          try {
            audio.pause?.()
          } catch {}
        },
        [],
      )
      const playTemplate = React.useCallback(
        async templateId => {
          if (playingTemplateId === templateId) {
            stopTemplate()
            return
          }
          stopTemplate()
          if (typeof Audio === 'undefined') return
          try {
            const token = await getEngineToken()
            const url =
              `${HTTP_ORIGIN}/voiceprints/sample?id=${encodeURIComponent(templateId)}` +
              `&token=${encodeURIComponent(token)}`
            const audio = new Audio(url)
            audioRef.current = audio
            audio.onended = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingTemplateId(null)
              }
            }
            audio.onerror = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingTemplateId(null)
              }
            }
            setPlayingTemplateId(templateId)
            const started = audio.play()
            if (started && typeof started.catch === 'function') {
              started.catch(() => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingTemplateId(null)
                }
              })
            }
          } catch {}
        },
        [playingTemplateId, stopTemplate],
      )
      const playPreviewClip = async (previewToken, index) => {
        const key = `preview:${previewToken}:${index}`
        if (playingTemplateId === key) {
          stopTemplate()
          return
        }
        stopTemplate()
        if (typeof Audio === 'undefined') return
        try {
          const token = await getEngineToken()
          const url =
            `${HTTP_ORIGIN}/voiceprints/preview/clip?preview=${encodeURIComponent(previewToken)}` +
            `&index=${encodeURIComponent(index)}&token=${encodeURIComponent(token)}`
          const audio = new Audio(url)
          audioRef.current = audio
          audio.onended = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingTemplateId(null)
            }
          }
          audio.onerror = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingTemplateId(null)
            }
          }
          setPlayingTemplateId(key)
          const started = audio.play()
          if (started && typeof started.catch === 'function') {
            started.catch(() => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingTemplateId(null)
              }
            })
          }
        } catch {}
      }
      return { playingTemplateId, playTemplate, playPreviewClip, stopTemplate }
    }

    function SettingsSpeakers({
      t,
      settings,
      onPatch,
      nameBook,
      onRemoveName,
      speakerIds,
      lookupSpeakerName,
      speakerCountText,
      onMergeSpeaker,
      onVoiceprintRequest,
      voiceprintProfiles,
    }) {
      const [voiceprintNotice, setVoiceprintNotice] = React.useState(null)
      const voiceprintTimer = React.useRef(null)
      const [preview, setPreview] = React.useState(null)
      const [chosenProfileId, setChosenProfileId] = React.useState('')
      const [replaceChoice, setReplaceChoice] = React.useState(null)
      const player = useTemplatePlayer()
      React.useEffect(
        () => () => {
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        },
        [],
      )
      const flashVoiceprint = (text, tone = '#86efac', ttl = 4000) => {
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        setVoiceprintNotice({ text, tone })
        voiceprintTimer.current = setTimeout(() => setVoiceprintNotice(null), ttl)
      }
      const cancelPreview = () => {
        player.stopTemplate()
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        setVoiceprintNotice(null)
        setPreview(null)
        setReplaceChoice(null)
        setChosenProfileId('')
      }
      const runPlan = async (draft, target = {}) => {
        if (!draft?.token || !onVoiceprintRequest) return
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        setVoiceprintNotice(null)
        setReplaceChoice(null)
        const targetMode = target.newProfile === true ? 'new' : 'profile'
        const targetProfileId =
          target.newProfile === true
            ? null
            : target.profileId
              ? String(target.profileId)
              : (draft.targetProfileId ?? null)
        setPreview(previous =>
          previous && previous.token === draft.token
            ? {
                ...previous,
                status: 'planning',
                plan: null,
                error: null,
                excluded: draft.excluded,
                targetMode,
                targetProfileId,
                newTemplate: target.newTemplate === true,
                replaceTemplateId: target.replaceTemplateId ? String(target.replaceTemplateId) : null,
              }
            : previous,
        )
        const result = await onVoiceprintRequest(draft.speaker, 'plan', {
          token: draft.token,
          exclude: draft.excluded,
          name: draft.name,
          ...(target.profileId ? { profileId: String(target.profileId) } : {}),
          ...(target.newProfile === true ? { newProfile: true } : {}),
          ...(target.replaceTemplateId ? { replaceTemplateId: String(target.replaceTemplateId) } : {}),
          ...(target.newTemplate === true ? { newTemplate: true } : {}),
        })
        const data = result?.data ?? {}
        if (result?.ok) {
          setPreview(previous =>
            previous && previous.token === draft.token
              ? { ...previous, status: 'ready', plan: data, error: null }
              : previous,
          )
          return
        }
        if (data.error === 'template-limit') {
          const profiles = Array.isArray(data.profiles) ? data.profiles : voiceprintProfiles
          const profile = (profiles ?? []).find(item => item.id === data.profileId)
          const candidates = profile
            ? (profile.templates ?? []).filter(template => template.source === (data.source || 'legacy'))
            : []
          if (data.profileId) setChosenProfileId(String(data.profileId))
          setPreview(previous =>
            previous && previous.token === draft.token
              ? {
                  ...previous,
                  status: 'ready',
                  plan: null,
                  error: null,
                  targetMode: 'profile',
                  targetProfileId: data.profileId ?? targetProfileId,
                  newTemplate: target.newTemplate === true,
                }
              : previous,
          )
          setReplaceChoice({
            speaker: draft.speaker,
            name: draft.name,
            token: draft.token,
            profileId: data.profileId,
            source: data.source,
            templates: candidates,
            newTemplate: target.newTemplate === true,
          })
          return
        }
        if (data.error === 'ambiguous-profile') {
          setPreview(previous =>
            previous && previous.token === draft.token
              ? { ...previous, status: 'ready', plan: null, error: null, targetMode: null, targetProfileId: null }
              : previous,
          )
          return
        }
        if (data.error === 'not-enough-speech') {
          setPreview(previous =>
            previous && previous.token === draft.token
              ? { ...previous, status: 'ready', plan: null, error: 'not-enough-speech' }
              : previous,
          )
          return
        }
        if (data.error === 'preview-expired' || data.error === 'preview-missing') {
          cancelPreview()
          flashVoiceprint(t('voiceprintPreviewExpired'), '#fbbf24')
          return
        }
        setPreview(previous =>
          previous && previous.token === draft.token
            ? { ...previous, status: 'ready', plan: null, error: 'plan-failed' }
            : previous,
        )
        flashVoiceprint(t('voiceprintRememberFailed', { name: draft.name }), '#fbbf24')
      }
      const startPreview = async speaker => {
        const name = lookupSpeakerName(speaker)
        if (!name || !onVoiceprintRequest) return
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        player.stopTemplate()
        setVoiceprintNotice(null)
        setReplaceChoice(null)
        setChosenProfileId('')
        setPreview({
          speaker,
          name,
          status: 'loading',
          clips: [],
          excluded: [],
          plan: null,
          targetMode: null,
          targetProfileId: null,
          newTemplate: false,
        })
        const result = await onVoiceprintRequest(speaker, 'start', {})
        const data = result?.data ?? {}
        if (!result?.ok || !data.token || !Array.isArray(data.clips)) {
          setPreview(null)
          flashVoiceprint(t('voiceprintRememberFailed', { name }), '#fbbf24')
          return
        }
        const matches = (voiceprintProfiles ?? []).filter(item => sameVoiceprintName(item.name, name))
        const targetProfileId = matches.length === 1 ? matches[0].id : null
        setChosenProfileId(targetProfileId ?? matches[0]?.id ?? '')
        const draft = {
          speaker,
          name,
          status: 'ready',
          token: data.token,
          expiresAt: data.expiresAt,
          clips: data.clips,
          totalSeconds: Number(data.totalSeconds ?? 0),
          minEnrollSeconds: Number(data.minEnrollSeconds ?? 3),
          excluded: [],
          plan: null,
          targetMode: targetProfileId ? 'profile' : null,
          targetProfileId,
          newTemplate: false,
          error: null,
        }
        setPreview(draft)
        if (targetProfileId) await runPlan(draft, { profileId: targetProfileId })
      }
      const toggleClip = async index => {
        if (!preview || preview.status !== 'ready') return
        const excluded = preview.excluded.includes(index)
          ? preview.excluded.filter(item => item !== index)
          : [...preview.excluded, index].sort((left, right) => left - right)
        const next = { ...preview, excluded, plan: null, error: null }
        if (next.targetMode !== 'new' && !next.targetProfileId) {
          setPreview(next)
          return
        }
        const target = next.targetMode === 'new' ? { newProfile: true } : { profileId: next.targetProfileId }
        if (next.newTemplate) target.newTemplate = true
        if (next.replaceTemplateId) target.replaceTemplateId = next.replaceTemplateId
        await runPlan(next, target)
      }
      const chooseAddInstead = () => {
        if (!preview) return
        const target = preview.targetMode === 'new' ? { newProfile: true } : { profileId: preview.targetProfileId }
        if (target.newProfile !== true && !target.profileId) target.profileId = chosenProfileId
        if (target.newProfile !== true && !target.profileId) return
        target.newTemplate = true
        void runPlan(preview, target)
      }
      const chooseReplacement = template => {
        if (!preview || !replaceChoice) return
        player.stopTemplate()
        if (replaceChoice.profileId) setChosenProfileId(replaceChoice.profileId)
        void runPlan(preview, {
          profileId: replaceChoice.profileId,
          replaceTemplateId: template.id,
          ...(replaceChoice.newTemplate === true ? { newTemplate: true } : {}),
        })
      }
      const confirmPreview = async () => {
        if (!preview || !preview.plan || preview.status !== 'ready' || !onVoiceprintRequest) return
        const draft = preview
        const target =
          draft.targetMode === 'new'
            ? { newProfile: true }
            : draft.targetProfileId
              ? { profileId: draft.targetProfileId }
              : null
        if (!target) return
        if (draft.newTemplate) target.newTemplate = true
        if (draft.replaceTemplateId) target.replaceTemplateId = draft.replaceTemplateId
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        setVoiceprintNotice(null)
        setPreview(previous =>
          previous && previous.token === draft.token ? { ...previous, status: 'committing' } : previous,
        )
        const result = await onVoiceprintRequest(draft.speaker, 'commit', {
          token: draft.token,
          exclude: draft.excluded,
          name: draft.name,
          ...target,
        })
        const data = result?.data ?? {}
        if (result?.ok) {
          player.stopTemplate()
          setPreview(null)
          setReplaceChoice(null)
          setChosenProfileId('')
          const change = data.change
          const key =
            change === 'updated'
              ? 'voiceprintRememberUpdated'
              : change === 'replaced'
                ? 'voiceprintRememberReplaced'
                : 'voiceprintRememberAdded'
          flashVoiceprint(t(key, { name: draft.name }))
          return
        }
        if (data.error === 'preview-stale') {
          setPreview(previous =>
            previous && previous.token === draft.token ? { ...previous, status: 'ready' } : previous,
          )
          flashVoiceprint(t('voiceprintPreviewStale'), '#fbbf24')
          await runPlan(draft, target)
          return
        }
        if (data.error === 'preview-expired' || data.error === 'preview-missing') {
          cancelPreview()
          flashVoiceprint(t('voiceprintPreviewExpired'), '#fbbf24')
          return
        }
        setPreview(previous =>
          previous && previous.token === draft.token ? { ...previous, status: 'ready' } : previous,
        )
        if (data.error === 'template-limit' || data.error === 'ambiguous-profile') {
          await runPlan(draft, target)
          return
        }
        flashVoiceprint(t('voiceprintRememberFailed', { name: draft.name }), '#fbbf24')
      }
      const includedClips = preview ? (preview.clips ?? []).filter(clip => !preview.excluded.includes(clip.index)) : []
      const includedSeconds = includedClips.reduce((sum, clip) => sum + Number(clip.seconds || 0), 0)
      const previewBusy = preview ? preview.status === 'planning' || preview.status === 'committing' : false
      const showTargetChooser = Boolean(
        preview && preview.status === 'ready' && !preview.plan && !replaceChoice && preview.targetMode === null,
      )
      const plan = preview?.plan ?? null
      let planImpact = null
      let planExtra = null
      let planConfirmLabel = null
      if (plan) {
        const targetName = plan.profile?.name ?? preview.name
        const newSeconds = Number(plan.newSeconds ?? includedSeconds).toFixed(1)
        if (plan.merge) {
          planImpact = t('voiceprintPreviewMergeImpact', {
            name: targetName,
            old: Number(plan.merge.oldSeconds).toFixed(1),
            add: Number(plan.merge.newSeconds).toFixed(1),
            total: Number(plan.merge.resultSeconds).toFixed(1),
            share: Math.round(Number(plan.merge.newShare) * 100),
          })
        } else if (plan.action === 'replaced') {
          planImpact = t('voiceprintPreviewReplaceImpact', {
            name: targetName,
            seconds: newSeconds,
            old: Number(plan.replacedTemplate?.seconds ?? 0).toFixed(1),
          })
        } else {
          planImpact = t('voiceprintPreviewAddedImpact', { name: targetName, seconds: newSeconds })
        }
        if (plan.action === 'replaced' && plan.replacedTemplate) {
          planExtra = t('voiceprintPreviewAlsoReplaces', {
            old: Number(plan.replacedTemplate.seconds ?? 0).toFixed(1),
          })
        } else if (plan.action === 'merged' && plan.canAddNew === false) {
          planExtra = t('voiceprintPreviewNoNewSlot')
        }
        planConfirmLabel =
          plan.action === 'merged'
            ? t('voiceprintPreviewConfirmMerge')
            : plan.action === 'replaced'
              ? t('voiceprintPreviewConfirmReplace')
              : t('voiceprintPreviewConfirmAdd')
      }
      const previewBox = preview
        ? h('div', { key: 'voiceprintPreview', style: voiceprintBoxStyle }, [
            h(
              'div',
              { key: 'title', style: { fontSize: 12.5, fontWeight: 600, marginBottom: 4 } },
              t('voiceprintPreviewTitle', { name: preview.name }),
            ),
            h(
              'div',
              { key: 'hint', style: { fontSize: 11, color: '#9aa4b2', lineHeight: 1.5, marginBottom: 8 } },
              t('voiceprintPreviewHint', {
                count: preview.clips?.length ?? 0,
                seconds: Number(preview.totalSeconds ?? 0).toFixed(1),
              }),
            ),
            preview.status === 'loading'
              ? h('div', { key: 'loading', style: { fontSize: 12, color: '#9aa4b2' } }, t('voiceprintPreviewLoading'))
              : [
                  h(
                    'div',
                    {
                      key: 'clips',
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        maxHeight: 260,
                        overflowY: 'auto',
                        marginBottom: 8,
                      },
                    },
                    (preview.clips ?? []).map(clip => {
                      const clipKey = `preview:${preview.token}:${clip.index}`
                      const checked = !preview.excluded.includes(clip.index)
                      return h(
                        'div',
                        {
                          key: clip.index,
                          style: {
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 6,
                            fontSize: 11.5,
                            lineHeight: 1.45,
                          },
                        },
                        [
                          h('input', {
                            key: 'include',
                            type: 'checkbox',
                            checked,
                            disabled: previewBusy || preview.status !== 'ready',
                            'aria-label': t('voiceprintPreviewInclude', { index: clip.index + 1 }),
                            onChange: () => void toggleClip(clip.index),
                          }),
                          h(
                            'span',
                            {
                              key: 'meta',
                              style: { flex: '0 0 auto', color: '#9aa4b2', fontVariantNumeric: 'tabular-nums' },
                            },
                            `${fmtTime(clip.t0)}–${fmtTime(clip.t1)} · ${Number(clip.seconds).toFixed(1)}s`,
                          ),
                          h(
                            'span',
                            { key: 'text', style: { flex: 1, minWidth: 120, overflowWrap: 'anywhere' } },
                            clip.text || '…',
                          ),
                          actionButton(
                            player.playingTemplateId === clipKey
                              ? t('voiceprintStopSample')
                              : t('voiceprintPlaySample'),
                            () => void player.playPreviewClip(preview.token, clip.index),
                            { key: 'playPreviewClip', size: 'small' },
                          ),
                        ],
                      )
                    }),
                  ),
                  h(
                    'div',
                    { key: 'selected', style: { fontSize: 11.5, color: '#9aa4b2', marginBottom: 8 } },
                    t('voiceprintPreviewSelected', {
                      count: includedClips.length,
                      seconds: includedSeconds.toFixed(1),
                    }),
                  ),
                  preview.error === 'not-enough-speech'
                    ? h(
                        'div',
                        {
                          key: 'tooShort',
                          role: 'status',
                          style: { fontSize: 11.5, color: '#fbbf24', marginBottom: 8 },
                        },
                        t('voiceprintPreviewTooShort', {
                          seconds: Number(preview.minEnrollSeconds ?? 3).toFixed(0),
                        }),
                      )
                    : null,
                  showTargetChooser
                    ? h(
                        'div',
                        {
                          key: 'choose',
                          style: {
                            borderTop: '1px solid rgba(255,255,255,.1)',
                            paddingTop: 8,
                            marginBottom: 6,
                          },
                        },
                        [
                          h(
                            'div',
                            { key: 'chooseTitle', style: { fontSize: 12, marginBottom: 6 } },
                            t('voiceprintChooseTitle', { name: preview.name }),
                          ),
                          voiceprintProfiles.length > 0
                            ? h(
                                'div',
                                {
                                  key: 'existing',
                                  style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 },
                                },
                                [
                                  h(
                                    'select',
                                    {
                                      key: 'profileSelect',
                                      value: chosenProfileId,
                                      onChange: event => setChosenProfileId(event.target.value),
                                      style: { ...selectStyle, flex: 1 },
                                    },
                                    [
                                      h('option', { key: 'none', value: '', style: optionStyle }, '—'),
                                      ...voiceprintProfiles.map(profile =>
                                        h(
                                          'option',
                                          { key: profile.id, value: profile.id, style: optionStyle },
                                          t('voiceprintProfileOption', {
                                            name: profile.name,
                                            n: (profile.templates ?? []).length,
                                          }),
                                        ),
                                      ),
                                    ],
                                  ),
                                  actionButton(
                                    t('voiceprintChooseExisting'),
                                    () => void runPlan(preview, { profileId: chosenProfileId }),
                                    { key: 'chooseExisting', size: 'small', disabled: !chosenProfileId || previewBusy },
                                  ),
                                ],
                              )
                            : null,
                          h('div', { key: 'actions', style: { display: 'flex', gap: 6 } }, [
                            actionButton(
                              t('voiceprintChooseNew', { name: preview.name }),
                              () => void runPlan(preview, { newProfile: true }),
                              { key: 'chooseNew', size: 'small', disabled: previewBusy },
                            ),
                            actionButton(t('cancel'), cancelPreview, {
                              key: 'cancelVoiceprintPreview',
                              size: 'small',
                            }),
                          ]),
                        ],
                      )
                    : null,
                  preview.status === 'planning'
                    ? h(
                        'div',
                        {
                          key: 'planning',
                          role: 'status',
                          style: { fontSize: 11.5, color: '#9aa4b2', marginBottom: 6 },
                        },
                        t('voiceprintPreviewPlanning'),
                      )
                    : null,
                  preview.plan
                    ? h(
                        'div',
                        {
                          key: 'plan',
                          style: {
                            borderTop: '1px solid rgba(255,255,255,.1)',
                            paddingTop: 8,
                            marginBottom: 2,
                          },
                        },
                        [
                          h(
                            'div',
                            {
                              key: 'impact',
                              style: {
                                fontSize: 12,
                                lineHeight: 1.55,
                                marginBottom: 6,
                                color: plan?.merge ? '#fbbf24' : undefined,
                              },
                            },
                            planImpact,
                          ),
                          planExtra
                            ? h(
                                'div',
                                {
                                  key: 'extra',
                                  style: { fontSize: 11.5, lineHeight: 1.5, color: '#9aa4b2', marginBottom: 6 },
                                },
                                planExtra,
                              )
                            : null,
                          h('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, [
                            actionButton(planConfirmLabel, () => void confirmPreview(), {
                              key: 'confirmVoiceprintPreview',
                              size: 'small',
                              disabled: preview.status !== 'ready',
                            }),
                            plan.action === 'merged' && plan.canAddNew
                              ? actionButton(t('voiceprintPreviewAddInstead'), chooseAddInstead, {
                                  key: 'addVoiceprintInstead',
                                  size: 'small',
                                  disabled: preview.status !== 'ready',
                                })
                              : null,
                            actionButton(t('cancel'), cancelPreview, {
                              key: 'cancelPreviewPlan',
                              size: 'small',
                              disabled: preview.status === 'committing',
                            }),
                          ]),
                        ],
                      )
                    : null,
                  !preview.plan && preview.status === 'planning'
                    ? h('div', { key: 'cancelPlanning', style: { display: 'flex', gap: 6 } }, [
                        actionButton(t('cancel'), cancelPreview, {
                          key: 'cancelVoiceprintPlanning',
                          size: 'small',
                        }),
                      ])
                    : null,
                  !preview.plan && !showTargetChooser && !replaceChoice && preview.status === 'ready'
                    ? h('div', { key: 'cancelReady', style: { display: 'flex', gap: 6 } }, [
                        actionButton(t('cancel'), cancelPreview, { key: 'cancelVoiceprintReady', size: 'small' }),
                      ])
                    : null,
                ],
          ])
        : null
      const replaceBox =
        replaceChoice && preview
          ? h('div', { key: 'voiceprintReplaceChoice', style: voiceprintBoxStyle }, [
              h(
                'div',
                { key: 'title', style: { fontSize: 12, marginBottom: 6 } },
                t('voiceprintTemplateLimit', { name: replaceChoice.name, n: replaceChoice.templates.length }),
              ),
              ...replaceChoice.templates.map(template =>
                h(
                  'div',
                  {
                    key: template.id,
                    style: { display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0', fontSize: 11.5 },
                  },
                  [
                    h('span', { key: 'meta', style: { flex: 1 } }, voiceprintTemplateMetaText(t, template)),
                    template.hasSample
                      ? actionButton(
                          player.playingTemplateId === template.id
                            ? t('voiceprintStopSample')
                            : t('voiceprintPlaySample'),
                          () => void player.playTemplate(template.id),
                          { key: 'playTemplate', size: 'small' },
                        )
                      : h(
                          'span',
                          { key: 'noSample', title: t('voiceprintNoSampleHint'), style: { color: '#9aa4b2' } },
                          t('voiceprintNoSample'),
                        ),
                    actionButton(t('voiceprintReplace'), () => chooseReplacement(template), {
                      key: 'replaceTemplate',
                      size: 'small',
                      disabled: previewBusy,
                    }),
                  ],
                ),
              ),
              actionButton(t('cancel'), cancelPreview, { key: 'cancelReplace', size: 'small' }),
            ])
          : null
      return h(
        React.Fragment,
        null,
        voiceprintNotice
          ? h(
              'div',
              {
                role: 'status',
                'aria-live': 'polite',
                style: { fontSize: 12, color: voiceprintNotice.tone, marginBottom: 10 },
              },
              voiceprintNotice.text,
            )
          : null,
        previewBox,
        replaceBox,
        h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 8px' } }, t('speakerHint')),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('micExpectedSpeakers')),
          numberInput(
            settings.micExpectedSpeakers ?? 0,
            1,
            0,
            20,
            value => void onPatch({ micExpectedSpeakers: value }),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('remoteExpectedSpeakers')),
          numberInput(
            settings.remoteExpectedSpeakers ?? 0,
            1,
            0,
            20,
            value => void onPatch({ remoteExpectedSpeakers: value }),
          ),
        ),
        h('div', { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5 } }, t('speakerTrackHint')),
        section(t('tabSpeakers')),
        speakerIds.length === 0
          ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('speakerEmpty'))
          : speakerIds.map(speaker =>
              h(
                'div',
                {
                  key: domKey('sp', speaker),
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 0',
                    fontSize: 12.5,
                  },
                },
                h('span', { style: { minWidth: 120 } }, speakerRefLabel(t, speaker, lookupSpeakerName(speaker))),
                h('span', { style: { fontSize: 11, opacity: 0.6 } }, speakerCountText(speaker)),
                h('span', { style: { flex: 1 } }),
                lookupSpeakerName(speaker) &&
                  hasVoiceprintFor(voiceprintProfiles, lookupSpeakerName(speaker), parseSpeakerRef(speaker).source)
                  ? h(
                      'span',
                      { title: t('voiceprintSavedHint'), style: { fontSize: 11, color: '#86efac' } },
                      t('voiceprintSaved'),
                    )
                  : null,
                lookupSpeakerName(speaker)
                  ? actionButton(t('previewVoiceprint'), () => void startPreview(speaker), {
                      key: domKey('previewVoice', speaker),
                      size: 'small',
                      title: t('previewVoiceprintHint'),
                    })
                  : null,
                speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length > 1
                  ? h(
                      'select',
                      {
                        value: '',
                        onChange: event => {
                          if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                        },
                        style: { ...selectStyle, height: 24, fontSize: 11 },
                      },
                      h(
                        'option',
                        { value: '', style: { background: '#1e222c' } },
                        t('speakerMerge', { name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)) }),
                      ),
                      speakerIds
                        .filter(
                          other =>
                            other !== speaker && parseSpeakerRef(other).source === parseSpeakerRef(speaker).source,
                        )
                        .map(other =>
                          h(
                            'option',
                            {
                              key: other,
                              value: other,
                              style: { background: '#1e222c' },
                            },
                            speakerRefLabel(t, other, lookupSpeakerName(other)),
                          ),
                        ),
                    )
                  : null,
              ),
            ),
        section(t('nameBook')),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
          nameBook.length === 0
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('nameBookEmpty'))
            : nameBook.map(name =>
                h(
                  'span',
                  {
                    key: name,
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 12,
                      padding: '2px 8px',
                      borderRadius: 9,
                      background: 'rgba(255,255,255,.08)',
                    },
                  },
                  name,
                  h(
                    'button',
                    {
                      type: 'button',
                      title: t('removeName'),
                      'aria-label': t('removeName'),
                      onClick: () => void onRemoveName(name),
                      style: {
                        border: 'none',
                        background: 'transparent',
                        color: '#9aa4b2',
                        cursor: 'pointer',
                        fontSize: 13,
                        lineHeight: 1,
                        padding: 0,
                      },
                    },
                    '×',
                  ),
                ),
              ),
        ),
      )
    }

    /** The global voiceprint library: list, rename, merge, delete, audition. */
    function SettingsVoiceprints({ t, settings, onPatch, voiceprintLibrary }) {
      const profiles = voiceprintLibrary.voiceprintProfiles ?? []
      const setProfiles = voiceprintLibrary.setVoiceprintProfiles
      const [notice, setNotice] = React.useState(null)
      const [editingId, setEditingId] = React.useState(null)
      const [editName, setEditName] = React.useState('')
      const [confirming, setConfirming] = React.useState(null)
      const [mergeFromId, setMergeFromId] = React.useState(null)
      const [mergeIntoId, setMergeIntoId] = React.useState('')
      const [mergeName, setMergeName] = React.useState('')
      const player = useTemplatePlayer()

      const applyResult = result => {
        if (result?.data && Array.isArray(result.data.profiles)) setProfiles(result.data.profiles)
        if (result?.ok) {
          setNotice(null)
          return true
        }
        setNotice(t('voiceprintManageFailed'))
        return false
      }
      const post = async (path, body) => applyResult(await postJson(path, body))
      const startRename = profile => {
        setNotice(null)
        setConfirming(null)
        setEditingId(profile.id)
        setEditName(profile.name)
      }
      const commitRename = async () => {
        const name = editName.trim()
        if (!editingId || !name) return
        if (await post('/voiceprints/rename', { id: editingId, name })) setEditingId(null)
      }
      const removeProfile = async id => {
        player.stopTemplate()
        if (await post('/voiceprints/remove', { id })) {
          setConfirming(null)
          if (editingId === id) setEditingId(null)
          if (mergeFromId === id) setMergeFromId(null)
        }
      }
      const removeTemplate = async (profileId, templateId) => {
        player.stopTemplate()
        if (await post('/voiceprints/remove-template', { profileId, templateId })) setConfirming(null)
      }
      const clearAll = async () => {
        if (await post('/voiceprints/clear', {})) {
          setConfirming(null)
          setEditingId(null)
          setMergeFromId(null)
          player.stopTemplate()
        }
      }
      const beginMerge = profile => {
        const target = profiles.find(item => item.id !== profile.id)
        setNotice(null)
        setEditingId(null)
        setConfirming(null)
        setMergeFromId(profile.id)
        setMergeIntoId(target?.id ?? '')
        setMergeName(target?.name ?? '')
      }
      const confirmMerge = async () => {
        if (!mergeFromId || !mergeIntoId) return
        const name = mergeName.trim()
        if (!name) return
        player.stopTemplate()
        if (await post('/voiceprints/merge', { fromId: mergeFromId, intoId: mergeIntoId, name })) {
          setMergeFromId(null)
          setMergeIntoId('')
          setMergeName('')
        }
      }
      const templateRow = (profile, template) =>
        h(
          React.Fragment,
          { key: template.id },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                padding: '3px 0 3px 12px',
                fontSize: 11.5,
              },
            },
            h('span', { style: { flex: '1 1 200px' } }, voiceprintTemplateMetaText(t, template)),
            voiceprintOriginsText(t, template)
              ? h('span', { style: { color: '#9aa4b2' } }, voiceprintOriginsText(t, template))
              : null,
            template.hasSample
              ? actionButton(
                  player.playingTemplateId === template.id ? t('voiceprintStopSample') : t('voiceprintPlaySample'),
                  () => void player.playTemplate(template.id),
                  { key: `play-${template.id}`, size: 'small' },
                )
              : h(
                  'span',
                  { title: t('voiceprintNoSampleHint'), style: { color: '#9aa4b2', fontSize: 11 } },
                  t('voiceprintNoSample'),
                ),
            actionButton(
              t('voiceprintDeleteTemplate'),
              () => setConfirming({ kind: 'template', profileId: profile.id, templateId: template.id }),
              { key: `delete-template-${template.id}`, size: 'small' },
            ),
          ),
          confirming?.kind === 'template' && confirming.templateId === template.id
            ? h(
                'div',
                { style: { ...voiceprintBoxStyle, marginLeft: 12 } },
                h('div', { style: { marginBottom: 6 } }, t('voiceprintConfirmDeleteTemplate')),
                actionButton(t('confirm'), () => void removeTemplate(profile.id, template.id), {
                  key: `confirm-delete-template-${template.id}`,
                  size: 'small',
                }),
                ' ',
                actionButton(t('cancel'), () => setConfirming(null), {
                  key: `cancel-delete-template-${template.id}`,
                  size: 'small',
                }),
              )
            : null,
        )
      const mergePanel = profile =>
        mergeFromId === profile.id
          ? h('div', { style: voiceprintBoxStyle }, [
              h(
                'div',
                { key: 'title', style: { fontSize: 12, marginBottom: 6 } },
                t('voiceprintMergeFrom', { name: profile.name }),
              ),
              h('div', { key: 'target', style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 } }, [
                h('span', { key: 'label', style: { fontSize: 11, color: '#9aa4b2' } }, t('voiceprintMergeTarget')),
                h(
                  'select',
                  {
                    key: 'select',
                    value: mergeIntoId,
                    onChange: event => {
                      const id = event.target.value
                      setMergeIntoId(id)
                      const target = profiles.find(item => item.id === id)
                      if (target) setMergeName(target.name)
                    },
                    style: { ...selectStyle, flex: 1 },
                  },
                  profiles
                    .filter(item => item.id !== profile.id)
                    .map(item => h('option', { key: item.id, value: item.id, style: optionStyle }, item.name)),
                ),
              ]),
              h('div', { key: 'name', style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 } }, [
                h('span', { key: 'label', style: { fontSize: 11, color: '#9aa4b2' } }, t('voiceprintMergeNameLabel')),
                h('input', {
                  key: 'input',
                  value: mergeName,
                  onChange: event => setMergeName(event.target.value),
                  style: { ...selectStyle, flex: 1, padding: '0 6px' },
                }),
              ]),
              h(
                'div',
                { key: 'hint', style: { fontSize: 11, color: '#9aa4b2', marginBottom: 6 } },
                t('voiceprintMergeHint'),
              ),
              h('div', { key: 'actions', style: { display: 'flex', gap: 6 } }, [
                actionButton(t('voiceprintMergeConfirm'), () => void confirmMerge(), {
                  key: 'confirmMerge',
                  size: 'small',
                  disabled: !mergeIntoId || !mergeName.trim(),
                }),
                actionButton(t('cancel'), () => setMergeFromId(null), { key: 'cancelMerge', size: 'small' }),
              ]),
            ])
          : null
      return h(
        React.Fragment,
        null,
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, margin: '14px 0 4px' } },
          h('input', {
            type: 'checkbox',
            checked: settings.voiceprintMatching === true,
            onChange: event => void onPatch({ voiceprintMatching: event.target.checked }),
          }),
          h('span', null, t('voiceprintMatchingLabel')),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5, marginBottom: 10 } },
          t('voiceprintMatchingHint'),
        ),
        h(
          'div',
          { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5, marginBottom: 10 } },
          t('voiceprintTabHint'),
        ),
        notice
          ? h(
              'div',
              { role: 'status', 'aria-live': 'polite', style: { fontSize: 12, color: '#fbbf24', marginBottom: 10 } },
              notice,
            )
          : null,
        profiles.length === 0
          ? h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '12px 0' } }, t('voiceprintEmpty'))
          : null,
        profiles.map(profile =>
          h(
            'div',
            {
              key: profile.id,
              style: { borderBottom: '1px solid rgba(127,127,127,.18)', padding: '8px 0' },
            },
            editingId === profile.id
              ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
                  h('input', {
                    key: 'name',
                    value: editName,
                    onChange: event => setEditName(event.target.value),
                    style: { ...selectStyle, flex: 1, padding: '0 6px' },
                    onKeyDown: event => {
                      if (event.key === 'Enter') void commitRename()
                      if (event.key === 'Escape') setEditingId(null)
                    },
                  }),
                  actionButton(t('voiceprintSave'), () => void commitRename(), { key: 'saveRename', size: 'small' }),
                  actionButton(t('cancel'), () => setEditingId(null), { key: 'cancelRename', size: 'small' }),
                ])
              : h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
                  h('strong', { style: { fontSize: 13 } }, profile.name),
                  h(
                    'span',
                    { style: { fontSize: 11, color: '#9aa4b2' } },
                    t('voiceprintProfileMeta', {
                      n: (profile.templates ?? []).length,
                      at: formatVoiceprintDate(profile.updatedAt),
                    }),
                  ),
                  h('span', { style: { flex: 1 } }),
                  actionButton(t('voiceprintRename'), () => startRename(profile), {
                    key: `rename-${profile.id}`,
                    size: 'small',
                  }),
                  profiles.length > 1
                    ? actionButton(t('voiceprintMerge'), () => beginMerge(profile), {
                        key: `merge-${profile.id}`,
                        size: 'small',
                      })
                    : null,
                  actionButton(
                    t('voiceprintDeleteProfile'),
                    () =>
                      setConfirming({
                        kind: 'profile',
                        profileId: profile.id,
                        name: profile.name,
                        n: (profile.templates ?? []).length,
                      }),
                    { key: `delete-profile-${profile.id}`, size: 'small' },
                  ),
                ),
            confirming?.kind === 'profile' && confirming.profileId === profile.id
              ? h(
                  'div',
                  { style: voiceprintBoxStyle },
                  h(
                    'div',
                    { style: { marginBottom: 6 } },
                    t('voiceprintConfirmDeleteProfile', { name: profile.name, n: (profile.templates ?? []).length }),
                  ),
                  actionButton(t('confirm'), () => void removeProfile(profile.id), {
                    key: `confirm-delete-profile-${profile.id}`,
                    size: 'small',
                  }),
                  ' ',
                  actionButton(t('cancel'), () => setConfirming(null), {
                    key: `cancel-delete-profile-${profile.id}`,
                    size: 'small',
                  }),
                )
              : null,
            mergePanel(profile),
            ...(profile.templates ?? []).map(template => templateRow(profile, template)),
          ),
        ),
        profiles.length > 0
          ? h('div', { style: { marginTop: 12 } }, [
              actionButton(t('voiceprintClear'), () => setConfirming({ kind: 'clear' }), {
                key: 'clearVoiceprints',
                size: 'small',
              }),
              confirming?.kind === 'clear'
                ? h(
                    'div',
                    { key: 'confirmClearBox', style: voiceprintBoxStyle },
                    h('div', { style: { marginBottom: 6 } }, t('voiceprintConfirmClear')),
                    actionButton(t('confirm'), () => void clearAll(), {
                      key: 'confirmClearVoiceprints',
                      size: 'small',
                    }),
                    ' ',
                    actionButton(t('cancel'), () => setConfirming(null), {
                      key: 'cancelClearVoiceprints',
                      size: 'small',
                    }),
                  )
                : null,
            ])
          : null,
      )
    }

    // ── hooks ──
    // Every hook below is called unconditionally, in a fixed order: the offline
    // render test drives one render pass with a React stub that indexes hooks by
    // call order, so a conditional or reordered hook breaks it.

    /** Copy text; resolves false when the clipboard refuses (no permission, no API). */
    const writeClipboard = async text => {
      if (!text || !navigator.clipboard) return false
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }

    /**
     * Event notices raised by an action. Condition notices are rebuilt on every
     * render from `/state`; both streams meet in `useNoticeLifecycle`, which owns
     * the timers and the dismissals. Keyed, so a repeat replaces its predecessor.
     */
    function useNoticeBoard() {
      const [events, setEvents] = React.useState([])
      const push = React.useCallback(notice => {
        setEvents(previous => {
          const next = previous.filter(item => item.key !== notice.key)
          next.push(notice)
          return next.slice(-20)
        })
      }, [])
      const clear = React.useCallback(key => setEvents(previous => previous.filter(item => item.key !== key)), [])
      // Stable while no event changes: the effects that push notices depend on
      // `push`/`clear`, not on this wrapper.
      return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
    }

    /** Engine settings, the derived translation targets, and the one writer. */
    function useSettings() {
      const [settings, setSettings] = React.useState(initialClientSettings)
      React.useEffect(() => {
        void getJson('/settings').then(value => {
          if (value) setSettings(value)
        })
      }, [])
      const targets = Array.isArray(settings.translateTo)
        ? settings.translateTo
        : settings.translateTo && settings.translateTo !== 'off'
          ? [settings.translateTo]
          : []
      const patchSettings = async patch => {
        setSettings(previous => ({ ...previous, ...patch }))
        try {
          const response = await engineRequest('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          setSettings(await response.json())
        } catch {}
      }
      const toggleTarget = lang => {
        const next = targets.includes(lang) ? targets.filter(item => item !== lang) : [...targets, lang]
        void patchSettings({ translateTo: next })
      }
      return { settings, targets, patchSettings, toggleTarget }
    }

    /** The cross-meeting voiceprint library, shared by settings and meeting deletion. */
    function useVoiceprintLibrary() {
      const [voiceprintProfiles, setVoiceprintProfiles] = React.useState([])
      const loadVoiceprints = React.useCallback(async () => {
        const value = await getJson('/voiceprints')
        if (value) setVoiceprintProfiles(Array.isArray(value.profiles) ? value.profiles : [])
      }, [])
      React.useEffect(() => {
        void loadVoiceprints()
      }, [loadVoiceprints])
      return { voiceprintProfiles, setVoiceprintProfiles, loadVoiceprints }
    }

    /** Saved-meeting ids that contributed templates, including an original's re-cut. */
    function relatedVoiceprintCount(profiles, selectedIds) {
      const ids = (selectedIds ?? []).filter(Boolean)
      if (ids.length === 0) return 0
      let count = 0
      for (const profile of profiles ?? []) {
        for (const template of profile.templates ?? []) {
          const hit = (template.origins ?? []).some(origin => {
            const meetingId = origin?.meetingId
            return typeof meetingId === 'string' && ids.some(id => meetingId === id || meetingId.startsWith(`${id}/`))
          })
          if (hit) count += 1
        }
      }
      return count
    }

    /** The saved-meeting book: the list, the one on screen, its selection, loaders. */
    function useMeetingBook(t, tab, setTab, notices, voiceprints) {
      const [history, setHistory] = React.useState(null)
      const [viewing, setViewing] = React.useState(null)
      const [selected, setSelected] = React.useState({})
      const [confirming, setConfirming] = React.useState(false)

      const loadHistory = React.useCallback(async () => {
        const value = await getJson('/meetings')
        setHistory(value ? (value.meetings ?? []) : [])
      }, [])

      /**
       * Load one saved meeting into `viewing`. `open` also switches to the
       * transcript tab; the return value is its minutes, so a caller can wait
       * for the text to change.
       */
      const loadMeeting = React.useCallback(
        async (id, options = {}) => {
          try {
            const response = await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
              cache: 'no-store',
            })
            if (!response.ok) return null
            const value = await response.json()
            const next = {
              id,
              captions: value.captions ?? [],
              minutes: value.minutes ?? '',
              audit: value.audit ?? null,
              // The engine's transient first-pass preview for this meeting, if
              // its independent verification is still running.
              preview: value.preview ?? null,
              // A re-cut knows the original it came from; an original knows the
              // re-cut inside its directory, if one exists.
              recutOf: (value.meeting && value.meeting.recutOf) || null,
              recutId: (value.meeting && value.meeting.recutId) || null,
            }
            setViewing(next)
            if (options.open === true) setTab('transcript')
            return next.minutes
          } catch {
            return null
          }
        },
        [setTab],
      )

      const deleteSelected = async removeVoiceprints => {
        const ids = Object.keys(selected).filter(id => selected[id])
        if (ids.length === 0) return
        const result = await postJson(
          '/meetings/delete',
          removeVoiceprints ? { ids, deleteVoiceprints: true } : { ids },
        )
        if (!result.ok) {
          const code = String((result.data && result.data.error) || '')
          const reason = /^stop the /.test(code) ? t('reasonBusy') : code || t('reasonBusy')
          notices.push(eventNotice('deleteNotice', t('deleteFailed', { reason }), 'error'))
          setConfirming(false)
          return
        }
        setSelected({})
        setConfirming(false)
        // Deleting an original removes its re-cut child too, so a page sitting on
        // that child must not keep showing it.
        const deleted = new Set(result.data.deleted || ids)
        if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf)))) setViewing(null)
        void loadHistory()
        void voiceprints?.loadVoiceprints()
      }

      /** Select every listed meeting, or clear the selection when all are picked. */
      const toggleAll = () => {
        const ids = (history || []).map(item => item.id)
        const picked = ids.filter(id => selected[id])
        if (picked.length === ids.length) {
          setSelected({})
          return
        }
        const next = {}
        for (const id of ids) next[id] = true
        setSelected(next)
      }

      /** Open a saved meeting from the history list. */
      const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])

      // The list feeds two things: the history pane, and the re-cut pair the
      // toolbar offers for the meeting on screen. Load it at mount as well, so a
      // meeting that was never opened from the list still gets its
      // "open re-cut" / "open original" button, then refresh it whenever the
      // history tab opens.
      React.useEffect(() => {
        void loadHistory()
      }, [loadHistory])

      React.useEffect(() => {
        if (tab === 'history') void loadHistory()
      }, [tab, loadHistory])

      return {
        history,
        viewing,
        setViewing,
        selected,
        setSelected,
        confirming,
        setConfirming,
        loadHistory,
        loadMeeting,
        openMeeting,
        toggleAll,
        deleteSelected,
      }
    }

    /** A manual minutes request may wait this long before the page gives up on it. */
    const MINUTES_TIMEOUT_MS = 20 * 60 * 1000

    /**
     * The minutes of the meeting on screen, and the one big generation call.
     *
     * A manual request is a three-state machine (idle → pending → idle) driven by
     * the shared `/state` poll, not by a loop of its own: the engine reports
     * `minutesGenerating`, `minutesError` and `minutesRequest`, so the page only
     * has to notice the transitions and pull the finished file.
     */
    function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
      const [minutes, setMinutes] = React.useState(null)
      const [audit, setAudit] = React.useState(null)
      const pushNotice = notices.push
      const clearNotice = notices.clear
      /**
       * The manual request in flight: `at` is the click time, `before` the text
       * already on screen, `seen` whether the engine has reported generating.
       */
      const [pending, setPending] = React.useState(null)
      /** Synchronous guard for the gap before React renders the disabled button. */
      const requestLock = React.useRef(false)
      const pendingAt = pending ? pending.at : null

      const loadMinutes = React.useCallback(async () => {
        const value = await getJson('/minutes')
        const text = (value && value.minutes) || ''
        setMinutes(text)
        setAudit((value && value.audit) || null)
        return text
      }, [])

      /** Pull the finished file: the meeting on screen may be a saved one. */
      const refreshMinutes = React.useCallback(() => {
        if (viewing) void loadMeeting(viewing.id)
        else void loadMinutes()
      }, [viewing, loadMeeting, loadMinutes])
      const previewId = state.minutesPreview ? state.minutesPreview.id : null
      const seenPreview = React.useRef(null)

      // The engine withdraws the preview only after the final minutes and audit
      // have been written. Pull the replacement immediately so the page never
      // falls back to an older document while waiting for the next poll.
      React.useEffect(() => {
        const previous = seenPreview.current
        seenPreview.current = previewId
        if (previous !== null && previewId === null) refreshMinutes()
      }, [previewId, refreshMinutes])

      const requestMinutes = React.useCallback(async () => {
        if (requestLock.current) return
        const before = viewing ? viewing.minutes : minutes
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const at = Date.now()
        // Local pending drives the button immediately. The engine will announce
        // the durable generating state over WebSocket, but the page must not look
        // clickable during even a localhost round trip or the host's polling tick.
        requestLock.current = true
        clearNotice('minutesHint')
        setPending({ at, before, seen: false })
        try {
          const response = await engineRequest('/minutes/generate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          // A job is already running for this meeting: follow it rather than fail.
          if (response.status === 409) {
            setPending({ at, before, seen: true })
            return
          }
          if (!response.ok) {
            let detail = ''
            try {
              detail = (await response.json()).error || ''
            } catch {}
            setPending(null)
            pushNotice(eventNotice('minutesHint', detail || 'HTTP ' + response.status, 'error', { meetingId }))
            return
          }
          // The accepted request keeps `pending` until the engine reports the
          // matching generating/done state; 409 follows an already running job.
        } catch (error) {
          setPending(null)
          pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
        } finally {
          requestLock.current = false
        }
      }, [viewing, minutes, state.dir, pushNotice, clearNotice])

      const copyMinutes = () => {
        const source = viewing ? viewing.minutes : minutes
        void writeClipboard(String(source || ''))
      }

      // The shared poll ends the request: an error, a finished job, or a file
      // that has changed since the click. This hook never fetches /state itself.
      React.useEffect(() => {
        if (!pending) return
        const error = state.minutesError
        if (error && (error.at ?? 0) >= pending.at) {
          pushNotice(
            eventNotice('minutesHint', t('minutesFailed'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
          setPending(null)
          return
        }
        if (state.minutesGenerating) {
          if (!pending.seen) setPending({ ...pending, seen: true })
          return
        }
        const source = viewing ? viewing.minutes : minutes
        if (pending.seen || (source !== null && source !== pending.before)) {
          setPending(null)
          clearNotice('minutesHint')
          refreshMinutes()
        }
      }, [
        state.minutesGenerating,
        state.minutesError,
        pending,
        minutes,
        viewing,
        state.dir,
        refreshMinutes,
        pushNotice,
        clearNotice,
      ])

      // A bounded wait from the click: the poll normally ends the request first.
      React.useEffect(() => {
        if (pendingAt === null) return undefined
        const id = setTimeout(() => {
          pushNotice(
            eventNotice('minutesHint', t('minutesTimeout'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
          setPending(null)
        }, MINUTES_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [pendingAt, viewing, state.dir, t, pushNotice])

      // A viewed meeting keeps refreshing while the engine generates its minutes.
      React.useEffect(() => {
        if (tab !== 'minutes' || !viewing) return undefined
        void loadMeeting(viewing.id)
        if (!state.minutesGenerating) return undefined
        const id = setInterval(() => {
          void loadMeeting(viewing.id)
        }, 2000)
        return () => clearInterval(id)
      }, [tab, viewing && viewing.id, state.minutesGenerating, previewId, loadMeeting])

      // Keep the minutes tab live while auto-generation runs.
      React.useEffect(() => {
        if (tab !== 'minutes' || viewing) return undefined
        void loadMinutes()
        const id = setInterval(() => {
          void loadMinutes()
        }, 3000)
        return () => clearInterval(id)
      }, [tab, loadMinutes])

      return {
        minutes,
        audit,
        loadMinutes,
        requestMinutes,
        refreshMinutes,
        copyMinutes,
        busy: Boolean(pending) || state.minutesGenerating === true,
      }
    }

    /** Speaker names, the speaker menu, and every way of rewriting a speaker. */
    function useSpeakers(t, viewing, loadMeeting, notices, state, voiceprints) {
      const [nameBook, setNameBook] = React.useState([])
      const [speakerMenu, setSpeakerMenu] = React.useState(null)
      const [renaming, setRenaming] = React.useState(null)
      const [confirmDiarizeDelete, setConfirmDiarizeDelete] = React.useState(false)
      const voiceprintProfiles = voiceprints.voiceprintProfiles
      const setVoiceprintProfiles = voiceprints.setVoiceprintProfiles
      const pushNotice = notices.push
      const clearNotice = notices.clear

      const loadRegistry = React.useCallback(async () => {
        const value = await getJson('/speakers/registry')
        if (value) setNameBook(value.names ?? [])
      }, [])

      // The name book feeds the rename datalist; it is fetched once per page.
      React.useEffect(() => {
        void loadRegistry()
      }, [loadRegistry])

      const removeName = async name => {
        const value = await postAction('/speakers/registry/remove', { name })
        if (value) {
          setNameBook(value.names ?? [])
          pushNotice(eventNotice('voiceprintNotice', t('voiceprintRemoved', { name }), 'info'))
        }
      }

      const voiceprintRequest = async (speakerRef, phase, options = {}) => {
        const parsed = parseSpeakerRef(speakerRef)
        const path =
          phase === 'plan'
            ? '/voiceprints/preview/plan'
            : phase === 'commit'
              ? '/voiceprints/preview/commit'
              : '/voiceprints/preview'
        const result = await postJson(path, {
          ...(viewing ? { id: viewing.id } : {}),
          speaker: parsed.speaker,
          source: parsed.source,
          ...(options.token ? { token: options.token } : {}),
          ...(options.name != null ? { name: options.name } : {}),
          ...(options.exclude != null ? { exclude: options.exclude } : {}),
          ...(options.profileId ? { profileId: options.profileId } : {}),
          ...(options.newProfile ? { newProfile: true } : {}),
          ...(options.replaceTemplateId ? { replaceTemplateId: options.replaceTemplateId } : {}),
          ...(options.newTemplate ? { newTemplate: true } : {}),
        })
        if (result.data && Array.isArray(result.data.profiles)) setVoiceprintProfiles(result.data.profiles)
        return result
      }

      /**
       * Latest rename target, kept out of `commitRename`'s dependencies: a
       * keystroke replaces `renaming` on every render, and a changing callback
       * would rebuild every caption row with it.
       */
      const renamingRef = React.useRef(null)
      React.useEffect(() => {
        renamingRef.current = renaming
      }, [renaming])

      const commitRename = React.useCallback(async () => {
        const target = renamingRef.current
        if (!target) return
        await postAction('/speakers/rename', {
          id: viewing ? viewing.id : undefined,
          speaker: target.speaker,
          source: target.source,
          name: target.value,
        })
        setRenaming(null)
        void loadRegistry()
        if (viewing) void loadMeeting(viewing.id, { open: true })
      }, [viewing, loadRegistry, loadMeeting])

      /** Typing in the rename field; stable so caption rows can skip a re-render. */
      const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
      const cancelRename = React.useCallback(() => setRenaming(null), [])

      /** Open the popover under the chip that was pressed, inside the viewport. */
      const openSpeakerMenu = React.useCallback((caption, event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const width = 250
        const height = 200
        setSpeakerMenu({
          id: caption.id,
          key: speakerKeyOf(caption),
          source: sourceOfCaption(caption),
          x: Math.max(8, Math.min(rect.left, (window.innerWidth || 1200) - width - 8)),
          y: Math.max(8, Math.min(rect.bottom + 4, (window.innerHeight || 800) - height - 8)),
        })
      }, [])

      /** Speaker separation is explicit: run it, re-run it, or delete the result. */
      const diarizeNow = async () => {
        setConfirmDiarizeDelete(false)
        setSpeakerMenu(null)
        clearNotice('speakerNotice')
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        try {
          const response = await engineRequest('/diarize', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          if (!response.ok) {
            let code = ''
            try {
              code = (await response.json()).error || ''
            } catch {}
            if (code === 'diarization-model-missing') {
              pushNotice(eventNotice('speakerNotice', t('diarizeNoModel'), 'warning', { meetingId }))
            }
            // The engine still answers with a sentence here; accept a code too.
            else if (code === 'meeting-recording' || code === 'stop the meeting first') {
              pushNotice(eventNotice('speakerNotice', t('reasonRecording'), 'warning', { meetingId }))
            } else {
              pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
            }
          }
        } catch {
          pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
        }
      }

      const matchVoiceprints = async () => {
        clearNotice('speakerNotice')
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const result = await postJson('/voiceprints/match', viewing ? { id: viewing.id } : {})
        if (!result.ok) {
          pushNotice(eventNotice('speakerNotice', t('voiceprintMatchFailed'), 'warning', { meetingId }))
          return
        }
        if ((result.data.profiles ?? 0) === 0) {
          pushNotice(eventNotice('speakerNotice', t('voiceprintNoProfiles'), 'info', { meetingId }))
          return
        }
        pushNotice(
          eventNotice(
            'speakerNotice',
            t('voiceprintMatchDone', { matched: result.data.matched ?? 0, total: result.data.total ?? 0 }),
            result.data.matched > 0 ? 'success' : 'info',
            { meetingId },
          ),
        )
        if (viewing) void loadMeeting(viewing.id, { open: true })
      }

      const deleteDiarization = async () => {
        setConfirmDiarizeDelete(false)
        setSpeakerMenu(null)
        await postAction('/diarize/delete', viewing ? { id: viewing.id } : {})
        if (viewing) void loadMeeting(viewing.id)
      }

      const assignSpeaker = async (captionId, speaker, source = null) => {
        setSpeakerMenu(null)
        await postAction('/speakers/assign', {
          ...(viewing ? { id: viewing.id } : {}),
          captionId,
          speaker,
          source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }

      const mergeSpeaker = async (from, to, sourceHint = null) => {
        setSpeakerMenu(null)
        const left = typeof from === 'string' ? parseSpeakerRef(from) : { source: sourceHint, speaker: Number(from) }
        const right = typeof to === 'string' ? parseSpeakerRef(to) : { source: left.source, speaker: Number(to) }
        // A manual merge must stay inside one source: the canonical IDs are
        // namespaced and crossing them would combine unrelated rows.
        if (left.source !== right.source) return
        await postAction('/speakers/merge', {
          ...(viewing ? { id: viewing.id } : {}),
          from: left.speaker,
          to: right.speaker,
          source: left.source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }

      /** Start editing a speaker name from the menu. */
      const startRename = (captionId, key, value) => {
        setSpeakerMenu(null)
        const { source, speaker } = parseSpeakerRef(key)
        setRenaming({ id: captionId, speaker, source, value })
      }

      return {
        nameBook,
        speakerMenu,
        setSpeakerMenu,
        renaming,
        setRenaming,
        confirmDiarizeDelete,
        setConfirmDiarizeDelete,
        removeName,
        commitRename,
        renameInput,
        cancelRename,
        openSpeakerMenu,
        voiceprintRequest,
        voiceprintCount: voiceprintProfiles.length,
        voiceprintProfiles,
        matchVoiceprints,
        diarizeNow,
        deleteDiarization,
        assignSpeaker,
        mergeSpeaker,
        startRename,
      }
    }

    /** A manual refine may run this long before the page stops waiting for it. */
    const REFINE_TIMEOUT_MS = 60 * 60 * 1000

    /** Engine jobs the page only starts, cancels or retries: refine, re-cut, retranslate. */
    function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
      const [refinePending, setRefinePending] = React.useState(null)
      // The `/recut` response arrives only after the whole job finishes. Keep a
      // local pending flag so the click immediately reads as busy and cannot
      // queue a second request while the engine has not reported back yet.
      const [recutPending, setRecutPending] = React.useState(false)
      const recutInFlight = React.useRef(false)
      const recutting = state.recutting === true || recutPending
      const refinePendingAt = refinePending ? refinePending.at : null
      const refinePendingId = refinePending ? refinePending.id : null
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)

      /** Engine error codes, said in the page's language. */
      const refineErrorText = code =>
        ({
          'already-refining': t('refineAlready'),
          'already-diarizing': t('reasonDiarizing'),
          'already-recutting': t('reasonRecutting'),
          'meeting-recording': t('refineRecording'),
          'whisper-missing': t('refineNoModel'),
          'no-meeting': t('refineNoCaptions'),
          'no-audio': t('refineNoAudio'),
          'no-such-meeting': t('refineNoMeeting'),
        })[code] ?? String(code || 'engine error')

      /** Refine the meeting on screen; a saved meeting is named by its id. */
      const refineNow = async () => {
        clearNotice('refineNotice')
        const target = viewing ? viewing.id : null
        const result = await postJson('/refine', target ? { id: target } : {})
        if (!result.ok) {
          pushNotice(
            eventNotice('refineNotice', t('refineNote', { reason: refineErrorText(result.data.error) }), 'error', {
              meetingId: target,
            }),
          )
          return
        }
        setRefinePending({ id: target, revAt: state.refineRev ?? 0, at: Date.now() })
      }

      // The engine bumps refineRev when the pass ends, whether it wrote text or
      // failed, so the page follows the job instead of guessing from `refining`.
      React.useEffect(() => {
        if (!refinePending) return
        if ((state.refineRev ?? 0) <= refinePending.revAt) return
        const target = refinePending.id
        const skipped = state.skipped
        const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
        setRefinePending(null)
        // A failed pass is already reported by the `skipped` condition notice;
        // pushing a second error here would say the same thing twice.
        if (failed) return
        pushNotice(
          eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
            meetingId: target,
          }),
        )
        if (target) void loadMeeting(target)
        void loadHistory()
      }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])

      // A page that outlives a wedged job must not keep a pending refine forever.
      React.useEffect(() => {
        if (refinePendingAt === null) return undefined
        const id = setTimeout(() => {
          setRefinePending(null)
          pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
        }, REFINE_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [refinePendingAt, refinePendingId, t, pushNotice])

      /** Clears the failure list and retries the captions it lists. */
      const retryTranslations = () => {
        void engineRequest('/translate/retry', { method: 'POST' })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }

      /** Engine error codes for a retranslation, said in the page's language. */
      const retranslateErrorText = code =>
        ({
          'meeting-recording': t('retranslateRecording'),
          'nothing-to-translate': t('retranslateNothing'),
          'no-targets': t('retranslateNoTargets'),
          'already-running': t('retranslateAlready'),
        })[code] ?? String(code || 'engine error')

      /**
       * Retranslate the meeting on screen with the retranslation model. This is
       * the only path that fills a language added after the meeting, or redoes a
       * translation; nothing about it is automatic.
       */
      const startRetranslate = async () => {
        clearNotice('retranslateNote')
        const body = viewing ? { id: viewing.id, langs: targets } : { langs: targets }
        const result = await postJson('/translate/retranslate/start', body)
        if (!result.ok) {
          pushNotice(
            eventNotice(
              'retranslateNote',
              t('retranslateNote', { reason: retranslateErrorText(result.data.error) }),
              'warning',
              { meetingId },
            ),
          )
          return
        }
        engineRefreshSoon()
      }

      const cancelRetranslate = () => {
        const jobId = state.retranslate?.jobId
        void engineRequest('/translate/retranslate/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(jobId ? { jobId } : {}),
        })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }

      /**
       * Re-cut the whole recording in the engine and open the result.
       *
       * Nothing is decided here: the engine re-segments, re-transcribes and
       * writes a new meeting beside the original, and the page just waits for it
       * (progress arrives through /state) and then jumps to the new meeting.
       */
      const recutNow = async () => {
        if (recutInFlight.current) return
        recutInFlight.current = true
        setRecutPending(true)
        clearNotice('recutNote')
        try {
          const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
          // A refused re-cut carries the reason in the body, so a non-2xx answer
          // is reported as a failure rather than parsed as a success.
          if (!result.ok) {
            if (result.data && result.data.error === 'already-recutting') {
              pushNotice(eventNotice('recutNote', t('reasonRecutting'), 'info', { meetingId }))
              engineRefreshSoon()
              return
            }
            pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
            return
          }
          const payload = result.data
          if (payload.available === false) {
            const why = { restart: 'recutNeedsRestart', 'no-engine': 'recutNoEngine' }
            pushNotice(eventNotice('recutNote', t(why[payload.reason] ?? 'recutNoModel'), 'warning', { meetingId }))
            return
          }
          if (!payload.id) {
            pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
            return
          }
          // The page jumps to the new meeting, so the success note is not scoped to
          // the original or it would be filtered out before it could be read.
          pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
          const ai = payload.aiCorrections
          if (ai && Number(ai.missed) > 0) {
            pushNotice(eventNotice('recutAiMissed', t('recutAiMissed', { n: ai.missed }), 'info', { ttl: 20000 }))
          }
          void loadHistory()
          // Show the result rather than leaving the user to find it in history.
          void loadMeeting(payload.id)
        } finally {
          setRecutPending(false)
          recutInFlight.current = false
        }
      }

      return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
    }

    /** Transcript search, playback, refined rows, and the scroll that follows them. */
    function useTranscriptView(t, tab, state, viewing, captions, setTab) {
      const [search, setSearch] = React.useState('')
      const [matchIndex, setMatchIndex] = React.useState(0)
      const [highlight, setHighlight] = React.useState(null)
      const [showRefined, setShowRefined] = React.useState(false)
      const [openRefined, setOpenRefined] = React.useState({})
      const [playingId, setPlayingId] = React.useState(null)
      const audioRef = React.useRef(null)
      /** Pending `jump()` timers, cleared when the page goes away. */
      const jumpTimers = React.useRef([])

      /** Transcript search: one entry per occurrence, in reading order. */
      const query = search.trim().toLowerCase()
      const occurrences = []
      if (query) {
        for (const caption of captions) {
          const text = displayText(caption).toLowerCase()
          let at = text.indexOf(query)
          while (at >= 0) {
            occurrences.push({ id: caption.id, at })
            at = text.indexOf(query, at + query.length)
          }
        }
      }
      const safeMatchIndex = occurrences.length > 0 ? Math.min(matchIndex, occurrences.length - 1) : 0
      const currentMatchId = occurrences.length > 0 ? occurrences[safeMatchIndex].id : null
      const showSearch = tab === 'transcript' && captions.length > 0

      /** The meeting folder id: the one being viewed, or the current one. */
      const clipMeetingId = () => {
        if (viewing) return viewing.id
        if (!state.dir) return null
        return String(state.dir).split(/[\\/]/).pop() || null
      }

      const stopPlayback = () => {
        const audio = audioRef.current
        if (audio) {
          audio.onended = null
          audio.onerror = null
          try {
            audio.pause()
          } catch {}
          audio.removeAttribute?.('src')
          try {
            audio.load()
          } catch {}
        }
        audioRef.current = null
        setPlayingId(null)
      }

      /** Play one caption; the engine slices the recording so the line ends by itself. */
      const playCaption = React.useCallback(
        async caption => {
          if (playingId === caption.id) {
            stopPlayback()
            return
          }
          const id = clipMeetingId()
          if (!id) return
          stopPlayback()
          const token = await getEngineToken()
          const url =
            `${HTTP_ORIGIN}/meetings/${encodeURIComponent(id)}/clip` +
            `?t0=${encodeURIComponent(caption.t0)}&t1=${encodeURIComponent(caption.t1)}` +
            (sourceOfCaption(caption) ? `&source=${encodeURIComponent(sourceOfCaption(caption))}` : '') +
            `&token=${encodeURIComponent(token)}`
          const audio = new Audio(url)
          audioRef.current = audio
          audio.onended = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingId(null)
            }
          }
          audio.onerror = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingId(null)
            }
          }
          setPlayingId(caption.id)
          const started = audio.play()
          if (started && typeof started.catch === 'function') {
            started.catch(() => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            })
          }
        },
        [playingId, viewing, state.dir],
      )

      /** Scroll to a segment and flash it; the timers die with the page. */
      const jump = segmentId => {
        setTab('transcript')
        setHighlight(segmentId)
        jumpTimers.current.push(
          setTimeout(() => {
            const node = document.getElementById(domKey('mtg', segmentId))
            if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
          }, 60),
          setTimeout(() => setHighlight(null), 2200),
        )
      }

      const stepMatch = delta => {
        if (occurrences.length === 0) return
        setMatchIndex((safeMatchIndex + delta + occurrences.length) % occurrences.length)
      }

      const updateSearch = value => {
        setSearch(value)
        setMatchIndex(0)
      }

      const toggleRefined = React.useCallback(
        id => setOpenRefined(previous => ({ ...previous, [id]: !previous[id] })),
        [],
      )

      const copyTranscript = () =>
        void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))

      // A different meeting starts from a clean slate: no clip, no open refined rows.
      React.useEffect(() => {
        setOpenRefined({})
        stopPlayback()
        return () => {
          const audio = audioRef.current
          if (audio) {
            try {
              audio.pause()
            } catch {}
          }
          audioRef.current = null
        }
      }, [viewing && viewing.id, state.dir])

      React.useEffect(() => {
        const timers = jumpTimers.current
        return () => {
          for (const timer of timers) clearTimeout(timer)
        }
      }, [])

      React.useEffect(() => {
        if (!query || occurrences.length === 0) return
        const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
        if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, [matchIndex, query])

      return {
        query,
        occurrences,
        safeMatchIndex,
        currentMatchId,
        showSearch,
        search,
        updateSearch,
        stepMatch,
        highlight,
        jump,
        playingId,
        playCaption,
        showRefined,
        setShowRefined,
        openRefined,
        toggleRefined,
        copyTranscript,
      }
    }

    /** The settings dialog: open state, active tab, and model downloads. */
    function usePanel(t, state) {
      const [showSettings, setShowSettings] = React.useState(false)
      const [settingsTab, setSettingsTab] = React.useState('models')
      const [downloadNote, setDownloadNote] = React.useState(null)

      const downloadPart = async part => {
        if (state.status === 'offline') {
          setDownloadNote(t('engineOfflineHint'))
          return
        }
        try {
          const response = await engineRequest('/models/download', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ [part]: true }),
          })
          if (!response.ok) setDownloadNote(`HTTP ${response.status}`)
        } catch (error) {
          setDownloadNote(String(error))
        }
      }

      return { showSettings, setShowSettings, settingsTab, setSettingsTab, downloadNote, downloadPart }
    }

    /**
     * The whole page session: one hook per concern, plus the derived view data
     * they need. Views get values and callbacks from here, never raw setters.
     */
    function useMeetingSession(t, state) {
      const [tab, setTab] = React.useState('transcript')
      const microphones = useMicRecoveryUi()
      const noticeBoard = useNoticeBoard()
      const voiceprints = useVoiceprintLibrary()
      const book = useMeetingBook(t, tab, setTab, noticeBoard, voiceprints)
      const config = useSettings()
      const captions = book.viewing ? book.viewing.captions : state.captions || []
      // Draft lines belong only to the live meeting being recorded; a viewed
      // saved meeting never shows them and the engine drops them on stop.
      const partials =
        !book.viewing && state.status === 'recording' && Array.isArray(state.partials) ? state.partials : []
      const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state, voiceprints)
      const minutes = useMinutes(t, tab, state, book.viewing, book.loadMeeting, noticeBoard)
      const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
      const view = useTranscriptView(t, tab, state, book.viewing, captions, setTab)
      const panel = usePanel(t, state)

      // ── derived view data ──
      const recording = state.status === 'recording'
      // A re-cut is a subdirectory of its original and is addressed as
      // `<original>/recut`, so the pair is a switch between two meeting ids.
      const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
      const onScreenId = currentMeetingId
      const liveId = meetingKeyOf(state.dir)
      // Whether the panel is showing the live meeting (no saved meeting is open,
      // or the open one is the live one), which is what the live counters describe.
      const onLiveMeeting = !book.viewing || book.viewing.id === liveId
      // A viewed meeting carries its own pair ids; the live one is read from the
      // history summary (loaded when the page mounts and refreshed on that tab).
      const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
      const recutPair =
        book.viewing && book.viewing.recutOf
          ? { id: book.viewing.recutOf, label: t('openOriginal') }
          : currentSummary && currentSummary.recutId
            ? { id: currentSummary.recutId, label: t('openRecut') }
            : null
      // "Generate" when there is no re-cut yet, "re-cut" when there is one to
      // replace; a re-cut on screen is itself the version that would be replaced.
      const hasRecut = Boolean(
        book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
      )
      // Stable across an idle poll, so a memoised caption row can skip the render.
      const speakerIds = React.useMemo(() => {
        const ids = new Set()
        for (const caption of captions) {
          const key = speakerKeyOf(caption)
          if (key) ids.add(key)
        }
        const rank = source => (source === 'mic' ? 0 : source === 'remote' ? 1 : 0)
        return [...ids].sort((a, b) => {
          const left = parseSpeakerRef(a)
          const right = parseSpeakerRef(b)
          return rank(left.source) - rank(right.source) || left.speaker - right.speaker
        })
      }, [captions])
      /**
       * One scan per render instead of one per caption row: the first name given
       * to a speaker, and how many captions that speaker owns.
       */
      const speakerIndex = new Map()
      for (const caption of captions) {
        if (caption.speaker == null) continue
        const key = speakerKeyOf(caption)
        const entry = speakerIndex.get(key) ?? { name: '', count: 0 }
        entry.count += 1
        if (!entry.name && caption.speakerName) entry.name = caption.speakerName
        speakerIndex.set(key, entry)
      }
      const lookupSpeakerName = speaker => speakerIndex.get(speaker)?.name ?? ''
      const speakerCountText = speaker => t('segments', { n: speakerIndex.get(speaker)?.count ?? 0 })
      // An engine from before the manual-separation change has no /diarize route,
      // and one built without the model reports diarization: false.
      const supportsDiarize = state.diarizationRev !== undefined && state.diarization !== false
      /** Whether the engine reports a downloaded model for `name`. */
      const modelInstalled = name => state.models?.[name] === true

      // Translation progress over the whole meeting, as reported by the engine.
      const translation = state.translation && typeof state.translation === 'object' ? state.translation : null
      const failedTranslations = translation && typeof translation.failed === 'number' ? translation.failed : 0
      const failedDetail = translation && Array.isArray(translation.failedItems) ? translation.failedItems : []
      const statusTargets = Array.isArray(state.translateTo) ? state.translateTo : config.targets

      const pendingTranslations =
        !recording && !book.viewing && statusTargets.length > 0
          ? translation && typeof translation.waiting === 'number'
            ? translation.waiting
            : (state.captions || []).reduce((count, caption) => {
                const map = caption.translations || {}
                const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
                return count + (missing ? 1 : 0)
              }, 0)
          : 0

      // Manual retranslation: its own job, model and progress. The engine owns the
      // state so a page reload does not lose the run.
      const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
      const retranslateActive = Boolean(retranslate && retranslate.active)
      /**
       * What the retranslation button would cover: a line is missing when any
       * current target is absent, whichever language was added when. Counted on
       * the meeting on screen, which may be a saved one rather than the live one.
       */
      const countMissing = list =>
        (Array.isArray(list) ? list : []).reduce((count, caption) => {
          const map = caption.translations || {}
          const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
          return count + (missing ? 1 : 0)
        }, 0)
      const missingTranslations =
        book.viewing || !translation
          ? countMissing(captions)
          : typeof translation.missing === 'number'
            ? translation.missing
            : countMissing(captions)

      // ── recording control (plugin-level, works whatever is on screen) ──
      const startMeeting = async () => {
        noticeBoard.clear('startNotice')
        const result = await postControl('/start')
        if (!result.ok) {
          const code = String((result.data && result.data.error) || '')
          const reason =
            code === 'models-missing'
              ? t('reasonNoCoreModel')
              : code === 'refining'
                ? t('reasonRefining')
                : code === 'diarizing'
                  ? t('reasonDiarizing')
                  : code || t('reasonOffline')
          noticeBoard.push(eventNotice('startNotice', t('startFailed', { reason }), 'error'))
          return
        }
        // A new recording is the live meeting now: leave the saved-meeting view and
        // show it, which is what "start" means from the history tab.
        book.setViewing(null)
        setTab('transcript')
      }
      const stopMeeting = () => {
        noticeBoard.clear('startNotice')
        void control('stop')
      }
      const startReason =
        state.status === 'offline'
          ? t('reasonOffline')
          : state.models && state.models.core === false
            ? t('reasonNoCoreModel')
            : state.refining
              ? t('reasonRefining')
              : state.diarizing
                ? t('reasonDiarizing')
                : null
      const stopReason = state.status === 'offline' ? t('reasonOffline') : null

      // A retranslation of a viewed meeting writes that meeting's own file, so the
      // page follows the job instead of waiting for the next manual refresh.
      React.useEffect(() => {
        if (!book.viewing || !retranslate) return
        if (retranslate.meetingId !== book.viewing.id) return
        void book.loadMeeting(book.viewing.id)
      }, [
        retranslate && retranslate.rev,
        retranslate && retranslate.active,
        book.viewing && book.viewing.id,
        book.loadMeeting,
      ])

      // A speaker pass on a viewed meeting writes that meeting's transcript; the
      // engine bumps diarizationRev, which is the page's cue to read it again.
      const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
      React.useEffect(() => {
        const rev = state.diarizationRev ?? 0
        if (rev === lastDiarizationRev.current) return
        lastDiarizationRev.current = rev
        if (book.viewing) void book.loadMeeting(book.viewing.id)
        void book.loadHistory()
      }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])

      // A confirmation belongs to the screen that raised it; navigating away is
      // the same as cancelling, so it cannot delete something no longer shown.
      React.useEffect(() => {
        book.setConfirming(false)
        speakers.setConfirmDiarizeDelete(false)
      }, [tab, onScreenId])

      // A finished minutes pass gives the meeting its history title; refresh the
      // list on the falling edge so it appears without reopening the tab.
      const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
      React.useEffect(() => {
        const generating = state.minutesGenerating === true
        if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
        wasGeneratingMinutes.current = generating
      }, [state.minutesGenerating, book.loadHistory])

      // ── notices: jobs in progress, conditions, events, confirmations ──
      const entries = []
      if (microphones.active && !microphones.state.promptOpen) {
        const recovery = microphones.state
        const target = recovery.pending || recovery.choice || recovery.device
        const device = target && target.label ? target.label : t('micRecoveryUnnamed')
        let text
        if (recovery.phase === 'connecting') {
          text = t('micRecoveryCompactConnecting', { device })
        } else if (recovery.error) {
          text = t(
            recovery.choice || recovery.mode === 'manual' ? 'micRecoveryFailedManual' : 'micRecoveryFailedAuto',
            {
              device,
              reason: recovery.error,
            },
          )
        } else {
          text =
            recovery.device && recovery.device.deviceId
              ? t('micRecoveryCompactWaiting', { device })
              : t('micRecoveryBodyUnknown')
        }
        entries.push({
          key: 'micRecoveryCollapsed',
          tone: 'warning',
          dismissible: false,
          text,
          actions: [{ key: 'openMicRecovery', label: t('micRecoveryShow'), onClick: microphones.openPrompt }],
          signature: `mic-recovery:${recovery.phase}:${recovery.attempt}:${recovery.error || ''}:${device}`,
        })
      }
      const diarizeId = meetingKeyOf(state.diarizeDir)
      const refineId = meetingKeyOf(state.refineDir)
      const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
      if (state.diarizing) {
        const progress = state.diarizeProgress
        const percent =
          progress && progress.total > 0 ? Math.min(99, Math.round((progress.done / progress.total) * 100)) : null
        const stageKeys = {
          segmentation: 'diarizeStageSegmentation',
          features: 'diarizeStageFeatures',
          embedding: 'diarizeStageEmbedding',
          clustering: 'diarizeStageClustering',
          reconstruction: 'diarizeStageReconstruction',
          done: 'diarizeStageDone',
        }
        const stageKey = stageKeys[progress?.stage]
        const progressText =
          percent === null
            ? t('diarizing')
            : stageKey
              ? t('diarizingStage', { n: percent, stage: t(stageKey) })
              : t('diarizingProgress', { n: percent })
        entries.push({
          key: 'diarizing',
          tone: 'progress',
          text: progressText + (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
          actions: [
            {
              key: 'cancelDiarize',
              label: t('cancel'),
              onClick: async () => {
                const result = await postJson('/diarize/cancel', {})
                if (result.ok && result.data.stopped) {
                  noticeBoard.push(eventNotice('speakerNotice', t('diarizeCancelled'), 'info'))
                }
              },
            },
          ],
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.rejected &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'rejected',
          tone: 'warning',
          text: t('diarizeRejected'),
          signature: `rejected:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(state.speakerQuality)}`,
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.timedOut &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'diarizeTimeout',
          tone: 'warning',
          text: t('diarizeTimedOut'),
          signature: `timeout:${state.diarizeRev ?? 0}:${diarizeId || ''}`,
        })
      }
      if (!state.diarizing && state.speakerTracks && (!diarizeId || diarizeId === onScreenId)) {
        for (const source of ['mic', 'remote']) {
          const quality = state.speakerTracks[source]?.quality
          if (!quality || !quality.rejected) continue
          entries.push({
            key: `rejected-${source}`,
            tone: 'warning',
            text: t('diarizeRejectedTrack', { track: t(source === 'mic' ? 'sourceMic' : 'sourceRemote') }),
            signature: `rejected:${source}:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(quality)}`,
          })
        }
      }
      if (!state.diarizing && (!diarizeId || diarizeId === onScreenId)) {
        const addDiarizeDetail = (key, quality, source) => {
          if (!quality || quality.rejected) return
          const units = Math.max(0, Number(quality.units) || 0)
          const hasAssigned = typeof quality.assigned === 'number' && Number.isFinite(quality.assigned)
          const assigned = hasAssigned ? Math.max(0, Math.min(units, quality.assigned)) : units
          const unknown = hasAssigned ? Math.max(0, units - assigned) : 0
          const mixed = Math.max(0, Number(quality.mixed) || 0)
          const track = source ? `${t(source === 'mic' ? 'sourceMic' : 'sourceRemote')} · ` : ''
          if (unknown > 0 || mixed > 0) {
            entries.push({
              key: `diarizeDetail-${key}`,
              tone: 'info',
              text: t('diarizeDetailHint', { track, assigned, units, unknown, mixed }),
              title: t('diarizeDetailTitle'),
              ttl: 20000,
              signature: `diarize-detail:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${assigned}:${units}:${unknown}:${mixed}`,
            })
          }
          if (quality.speakerCountMatches === false && Number(quality.requestedSpeakers) > 1) {
            entries.push({
              key: `diarizeCount-${key}`,
              tone: 'info',
              text: t('diarizeCountMismatch', {
                track,
                actual: quality.speakers,
                requested: quality.requestedSpeakers,
              }),
              ttl: 20000,
              signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
            })
          }
        }
        if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
        if (state.speakerTracks) {
          for (const source of ['mic', 'remote']) addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
        }
      }
      if (jobs.recutting) {
        const percent = (state.recutProgress && state.recutProgress.percent) || 0
        entries.push({ key: 'recutting', tone: 'progress', text: `${t('recutting')} ${percent}%` })
      }
      if (state.refining) {
        const percent = (state.progress && state.progress.percent) || 0
        entries.push({
          key: 'refining',
          tone: 'progress',
          text:
            refineId && refineId !== onScreenId
              ? t('refiningOn', { id: refineId, n: percent })
              : t('refiningProgress', { n: percent }),
        })
      }
      const skipped = state.skipped && state.skipped.code !== 'off' ? state.skipped : null
      if (skipped && (!skipped.dir || meetingKeyOf(skipped.dir) === onScreenId)) {
        entries.push({
          key: 'skipped',
          tone: skipped.code === 'failed' ? 'error' : 'info',
          text: t('skipped', { reason: skippedReason(t, skipped) }),
          signature: `skipped:${skipped.code}:${skipped.minutes ?? ''}:${skipped.max ?? ''}:${skipped.dir ?? ''}:${state.refineRev ?? 0}`,
        })
      }
      if (!recording && onLiveMeeting && failedTranslations > 0) {
        entries.push({
          key: 'failedTranslations',
          tone: 'error',
          text: t('translatingFailed', { n: failedTranslations }),
          title: failedDetail
            .map(
              item =>
                `${item.id}${item.langs && item.langs.length ? ` (${item.langs.join('/')})` : ''}: ${item.reason || ''}`,
            )
            .join('\n'),
          actions: [{ label: t('retryTranslate'), onClick: jobs.retryTranslations }],
          signature: `failed-translations:${failedTranslations}:${translation.retry ?? 0}:${onScreenId || ''}`,
        })
      }
      if (!recording && onLiveMeeting && pendingTranslations > 0) {
        entries.push({
          key: 'pendingTranslations',
          tone: 'progress',
          text: t('translatingPending', { n: pendingTranslations }),
        })
      }
      if (retranslateActive) {
        entries.push({
          key: 'retranslateRunning',
          tone: 'progress',
          text:
            t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 }) +
            (retranslateId && retranslateId !== onScreenId ? ` · ${retranslateId}` : ''),
          actions: [{ label: t('retranslateCancel'), onClick: jobs.cancelRetranslate }],
        })
      }
      if (!retranslateActive && missingTranslations > 0) {
        entries.push({
          key: 'missingTranslations',
          tone: 'info',
          text: t('retranslateMissing', { n: missingTranslations }),
          signature: `missing-translations:${missingTranslations}:${onScreenId || ''}`,
        })
      }
      if (
        !retranslateActive &&
        retranslate &&
        (retranslate.failed || 0) > 0 &&
        (!retranslateId || retranslateId === onScreenId)
      ) {
        entries.push({
          key: 'retranslateFailed',
          tone: 'error',
          text: t('retranslateFailed', { n: retranslate.failed }),
          title: (retranslate.failedItems || []).map(item => `${item.id}: ${item.reason || ''}`).join('\n'),
          signature: `retranslate-failed:${retranslate.failed}:${retranslate.rev}`,
        })
      }
      // Event notices are scoped by their meeting; the minutes failure belongs to
      // the minutes tab, which is where it can be acted on.
      for (const event of noticeBoard.events) {
        if (event.key === 'minutesHint' && tab !== 'minutes') continue
        if (event.meetingId && event.meetingId !== onScreenId) continue
        entries.push(event)
      }
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      if (book.confirming && pickedCount > 0) {
        const pickedIds = Object.keys(book.selected).filter(id => book.selected[id])
        const linked = relatedVoiceprintCount(voiceprints.voiceprintProfiles, pickedIds)
        entries.push(
          linked > 0
            ? {
                key: 'confirmDeleteMeetings',
                tone: 'confirm',
                text: t('deleteConfirmVoiceprints', { n: pickedCount, v: linked }),
                actions: [
                  { label: t('deleteMeetingsKeepVoiceprints'), onClick: () => void book.deleteSelected(false) },
                  {
                    label: t('deleteMeetingsAndVoiceprints', { v: linked }),
                    onClick: () => void book.deleteSelected(true),
                  },
                  { label: t('cancel'), onClick: () => book.setConfirming(false) },
                ],
                signature: `confirm-delete:${pickedCount}:${linked}`,
              }
            : {
                key: 'confirmDeleteMeetings',
                tone: 'confirm',
                text: t('deleteConfirm', { n: pickedCount }),
                actions: [
                  { label: t('confirm'), onClick: () => void book.deleteSelected(false) },
                  { label: t('cancel'), onClick: () => book.setConfirming(false) },
                ],
                signature: `confirm-delete:${pickedCount}`,
              },
        )
      }
      if (speakers.confirmDiarizeDelete) {
        entries.push({
          key: 'confirmDiarizeDelete',
          tone: 'confirm',
          text: t('diarizeDeleteConfirm'),
          actions: [
            { label: t('confirm'), onClick: () => void speakers.deleteDiarization() },
            { label: t('cancel'), onClick: () => speakers.setConfirmDiarizeDelete(false) },
          ],
          signature: 'confirm-diarize-delete',
        })
      }
      const noticeView = useNoticeLifecycle(entries, onScreenId)
      const minutesText = book.viewing ? book.viewing.minutes : minutes.minutes
      const hasMinutes = Boolean(minutesText && String(minutesText).trim())

      return {
        tab,
        setTab,
        captions,
        partials,
        recording,
        microphones,
        recutPair,
        hasRecut,
        speakerIds,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        failedTranslations,
        failedDetail,
        pendingTranslations,
        retranslate,
        retranslateActive,
        missingTranslations,
        startMeeting,
        stopMeeting,
        startReason,
        stopReason,
        notices: noticeView.notices,
        dismissNotice: noticeView.dismiss,
        hasMinutes,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        voiceprints,
      }
    }

    // ── page ──
    /** The meeting panel: layout and wiring, everything else lives in a hook or a view. */
    function MeetingPage(props) {
      const t = tr(props)
      const state = useEngineState()
      const session = useMeetingSession(t, state)
      const {
        tab,
        setTab,
        captions,
        partials,
        recording,
        recutPair,
        hasRecut,
        speakerIds,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        retranslate,
        retranslateActive,
        startMeeting,
        stopMeeting,
        startReason,
        stopReason,
        notices,
        dismissNotice,
        microphones,
        hasMinutes,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        voiceprints,
      } = session
      const listRef = React.useRef(null)
      const partialTail = partials.map(partial => partial.text).join('\n')

      React.useEffect(() => {
        const node = listRef.current
        // While a search is active the view follows the matches, not the tail.
        if (node && tab === 'transcript' && !view.query) node.scrollTop = node.scrollHeight
      }, [captions.length, partialTail, tab, view.query])

      // The meeting row exists only when it has an object: a meeting to act on, or
      // a history list to manage. The first row already carries the start button.
      const rowVisible =
        tab === 'history'
          ? (book.history?.length ?? 0) > 0
          : Boolean(book.viewing) || captions.length > 0 || partials.length > 0
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      const historyCount = (book.history || []).length
      const context = []
      if (book.viewing) {
        context.push(
          h(
            'span',
            { key: 'viewing', style: { fontSize: 12, opacity: 0.75 } },
            `${t('viewingHistory')} ${book.viewing.id}`,
          ),
        )
        context.push(actionButton(t('backToCurrent'), () => book.setViewing(null), { key: 'backToCurrent' }))
      }
      if (recutPair) {
        context.push(
          actionButton(recutPair.label, () => void book.loadMeeting(recutPair.id), {
            key: 'recutPair',
            title: t('recutHint'),
          }),
        )
      }
      if (recording && state.remoteMeeting === true) {
        const remote = state.remoteAudio
        const remoteReady = remote ? remote.status === 'ready' : Boolean(state.remoteAudioPort)
        // `tracks` is what the engine actually received from this page: if the
        // helper became ready only after capture began, the meeting is still
        // microphone-only and must not claim two tracks.
        const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
        if (remoteReady && remoteInUse) {
          context.push(h('span', { key: 'remote', style: { fontSize: 12, color: '#38bdf8' } }, t('remoteMeetingOn')))
        } else if (remote && remote.status !== 'off') {
          context.push(
            h('span', { key: 'remote', style: { fontSize: 12, color: '#fbbf24' } }, t('remoteAudioFallback')),
          )
        }
      }
      const minutesPreview = book.viewing
        ? book.viewing.preview
        : state.minutesPreview && state.minutesPreview.dir === state.dir
          ? state.minutesPreview
          : null
      const minutesVerifying = Boolean(
        minutesPreview && typeof minutesPreview.text === 'string' && minutesPreview.text.trim(),
      )
      const actions =
        tab === 'transcript' || tab === 'minutes'
          ? h(MeetingActions, {
              t,
              tab,
              state,
              captions,
              recording,
              hasRecut,
              supportsDiarize,
              speakerIds,
              voiceprintCount: speakers.voiceprintCount,
              retranslate,
              retranslateActive,
              targets: config.targets,
              hasMinutes,
              minutesBusy: minutes.busy,
              minutesVerifying,
              onDiarize: speakers.diarizeNow,
              onMatchVoiceprints: speakers.matchVoiceprints,
              onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
              onRefine: jobs.refineNow,
              onRecut: jobs.recutNow,
              recutting: jobs.recutting,
              onStartRetranslate: jobs.startRetranslate,
              onCopyTranscript: view.copyTranscript,
              onRequestMinutes: minutes.requestMinutes,
              onRefreshMinutes: minutes.refreshMinutes,
              onCopyMinutes: minutes.copyMinutes,
            })
          : [
              actionButton(
                historyCount > 0 && pickedCount === historyCount ? t('selectNone') : t('selectAll'),
                book.toggleAll,
                { key: 'selectAll' },
              ),
              actionButton(t('refreshHistory'), () => void book.loadHistory(), { key: 'refreshHistory' }),
              actionButton(
                `${t('deleteSelected')}${pickedCount > 0 ? ` (${pickedCount})` : ''}`,
                () => book.setConfirming(true),
                {
                  key: 'deleteSelected',
                  disabled: pickedCount === 0,
                  reason: pickedCount === 0 ? t('reasonSelectMeetings') : undefined,
                },
              ),
            ]
      const search = view.showSearch
        ? h(MeetingSearchBox, {
            t,
            search: view.search,
            query: view.query,
            occurrences: view.occurrences,
            safeMatchIndex: view.safeMatchIndex,
            onSearch: view.updateSearch,
            onStep: view.stepMatch,
          })
        : null

      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative' } },
        h(MeetingToolbar, {
          t,
          tab,
          onSelectTab: setTab,
          recording,
          captions,
          showRefined: view.showRefined,
          onSetShowRefined: view.setShowRefined,
          onStart: startMeeting,
          onStop: stopMeeting,
          startReason,
          stopReason,
          onOpenSettings: () => panel.setShowSettings(true),
        }),
        // Second row: the object this tab works on, its actions, and the search.
        rowVisible ? h(MeetingActionBar, { context, actions, search }) : null,
        h(StatusStrip, { t, notices, onDismiss: dismissNotice }),
        microphones.active && microphones.state.promptOpen
          ? h(MicrophoneRecoveryPanel, {
              t,
              ui: microphones,
              onChoose: microphones.chooseDevice,
              onDismiss: microphones.dismissPrompt,
            })
          : null,
        state.models && !modelInstalled('core')
          ? h(
              'div',
              {
                style: {
                  margin: '12px 20px 0',
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: '1px solid rgba(245,158,11,.45)',
                  background: 'rgba(245,158,11,.1)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  fontSize: 13,
                },
              },
              h('span', { style: { fontWeight: 600 } }, t('missingCore')),
              h('span', { style: { opacity: 0.75 } }, t('missingCoreHint')),
            )
          : null,
        h(
          'datalist',
          { id: NAME_LIST_ID },
          speakers.nameBook.map(name => h('option', { key: name, value: name })),
        ),
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: '10px 20px 24px',
              fontSize: 14,
              lineHeight: 1.75,
            },
            ref: listRef,
          },
          tab === 'transcript'
            ? h(TranscriptView, {
                t,
                captions,
                partials,
                status: state.status,
                query: view.query,
                highlight: view.highlight,
                currentMatchId: view.currentMatchId,
                playingId: view.playingId,
                speakerIds,
                renaming: speakers.renaming,
                showRefined: view.showRefined,
                openRefined: view.openRefined,
                onPlay: view.playCaption,
                onRenameInput: speakers.renameInput,
                onRenameCommit: speakers.commitRename,
                onRenameCancel: speakers.cancelRename,
                onOpenSpeakerMenu: speakers.openSpeakerMenu,
                onToggleRefined: view.toggleRefined,
              })
            : tab === 'minutes'
              ? h(MinutesPane, {
                  t,
                  minutes: minutes.minutes,
                  audit: book.viewing ? book.viewing.audit : minutes.audit,
                  viewing: book.viewing,
                  onJump: view.jump,
                  preview: minutesPreview,
                })
              : h(HistoryPane, {
                  t,
                  history: book.history,
                  viewing: book.viewing,
                  selected: book.selected,
                  setSelected: book.setSelected,
                  onOpen: book.openMeeting,
                }),
        ),
        panel.showSettings
          ? h(SettingsDialog, {
              t,
              settings: config.settings,
              settingsTab: panel.settingsTab,
              onSelectTab: panel.setSettingsTab,
              onClose: () => panel.setShowSettings(false),
              state,
              targets: config.targets,
              onToggleTarget: config.toggleTarget,
              onPatch: config.patchSettings,
              downloadNote: panel.downloadNote,
              onDownload: panel.downloadPart,
              nameBook: speakers.nameBook,
              onRemoveName: speakers.removeName,
              speakerIds,
              lookupSpeakerName,
              speakerCountText,
              onMergeSpeaker: speakers.mergeSpeaker,
              onVoiceprintRequest: speakers.voiceprintRequest,
              voiceprintProfiles: speakers.voiceprintProfiles,
              voiceprintLibrary: voiceprints,
              modelInstalled,
            })
          : null,
        h(SpeakerMenu, {
          t,
          menu: speakers.speakerMenu,
          speakerIds,
          lookupSpeakerName,
          onClose: () => speakers.setSpeakerMenu(null),
          onAssign: speakers.assignSpeaker,
          onMerge: speakers.mergeSpeaker,
          onRename: speakers.startRename,
        }),
        h(PageFooter, { t, state, settings: config.settings }),
      )
    }

    // ── wiring ──
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'dsh-meeting-mic',
                order: 60,
              },
              MicrophoneKeeper,
            ),
          'meeting: microphone keeper',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: 'meeting',
                order: 20,
                locale: NS,
                label: () => t('title'),
              },
              MeetingIcon,
            ),
          'meeting: sidebar entry',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'main',
                key: 'meeting',
                locale: NS,
              },
              MeetingPage,
            ),
          'meeting: page',
        )
      },
    }
  },
})
