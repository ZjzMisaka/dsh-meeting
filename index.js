/**
 * Host half of the meeting bundle: owns the engine process and exposes the
 * transcript to the agent.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, appendFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-meeting-plugin'
export const inject = ['tools', 'llm']

const PORT = 41871
const ROOT = dirname(fileURLToPath(import.meta.url))

/** Display names for every language a caption can be translated into. */
const LANG_NAME = { zh: 'Simplified Chinese', ja: 'Japanese', en: 'English' }

/** One log file per prefix per day; `pruneLogs` and `makeLogger` both read this list. */
const LOG_PREFIXES = ['engine', 'translate']
/** Logs rotate daily and only the last three days are kept. */
const LOG_DIR = join(ROOT, 'logs')
const LOG_KEEP_DAYS = 3
const dayStamp = () => {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

let logWriteFailures = 0

/**
 * Append one line to `logs/<prefix>-YYYY-MM-DD.log` and echo it on the console.
 * The first write failure is reported: a read-only or full disk must not look like
 * a working log while every later line is printed and lost.
 */
const makeLogger = prefix => message => {
  console.log('[dsh-meeting] ' + message)
  try {
    appendFileSync(join(LOG_DIR, `${prefix}-${dayStamp()}.log`), `${new Date().toISOString()} ${message}\n`)
  } catch (error) {
    logWriteFailures += 1
    if (logWriteFailures === 1) console.error('[dsh-meeting] log write failed:', error.message)
  }
}

/**
 * Log a child's output one complete line at a time. The decoder keeps a multibyte
 * character that a chunk boundary split, and a half line waits for the rest, so an
 * engine line is one log line instead of one line per pipe chunk.
 */
const pipeLines = (stream, write) => {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  const drain = () => {
    while (pending.includes('\n')) {
      const index = pending.indexOf('\n')
      const line = pending.slice(0, index).trim()
      pending = pending.slice(index + 1)
      if (line) write(line)
    }
  }
  stream.on('data', data => {
    pending += decoder.write(data)
    drain()
  })
  stream.on('end', () => {
    pending += decoder.end()
    drain()
    if (pending.trim()) write(pending.trim())
    pending = ''
  })
}

const pruneLogs = () => {
  try {
    const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000
    const logName = new RegExp(`^(?:${LOG_PREFIXES.join('|')})-(\\d{4})-(\\d{2})-(\\d{2})\\.log$`)
    for (const name of readdirSync(LOG_DIR)) {
      const match = name.match(logName)
      if (!match) continue
      const stamp = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00`)
      if (Number.isFinite(stamp) && stamp < cutoff) rmSync(join(LOG_DIR, name), { force: true })
    }
  } catch {
    // Optional cleanup: a missing or unreadable logs directory must never block the plugin.
  }
}
mkdirSync(LOG_DIR, { recursive: true })
pruneLogs()

/**
 * Wire the meeting bundle into DSH: start and supervise the engine process, run the
 * live-translation, retranslation and minutes loops, and register the three
 * `meeting_*` tools. Every timer, socket and child process it starts is owned by a
 * `ctx.effect` disposer, and a disposer sets `disposed` so no loop can re-arm a
 * timer while the plugin is unloading.
 *
 * @param {*} ctx plugin context; `tools` and `llm` are the capabilities this half needs
 */
export function apply(ctx) {
  const enginePath = join(ROOT, 'engine', 'server.js')
  const models = join(ROOT, 'models')
  const meetings = join(ROOT, 'meetings')
  const overlay = join(ROOT, 'sidecar', 'MeetingOverlay.exe')
  const systemAudio = join(ROOT, 'sidecar', 'SystemAudio.exe')

  /**
   * The DSH install ships the packages the engine borrows, because a `link:` install
   * has no node_modules of its own. Only `ws` is probed: every DSH install has it, and
   * sherpa-onnx-node sits beside it in the same directory.
   */
  const hostModules = (() => {
    const candidates = []
    if (process.env.DSH_INSTALL_DIR) candidates.push(join(process.env.DSH_INSTALL_DIR, 'node_modules'))
    candidates.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules'))
    candidates.push(join(dirname(process.execPath), 'resources', 'app', 'dsh', 'node_modules'))
    return candidates.find(dir => existsSync(join(dir, 'ws', 'package.json')))
  })()
  mkdirSync(meetings, { recursive: true })

  // —— Logging ——
  const log = makeLogger('translate')
  const writeEngineLog = makeLogger('engine')
  /** Last message per key, for `logThrottled`. */
  const throttled = new Map()
  const LOG_THROTTLE_MS = 30000
  /**
   * Log the same message at most once per 30 seconds per key. A different message
   * from the same key is never suppressed, so a new failure still reaches the log.
   */
  const logThrottled = (key, message) => {
    const now = Date.now()
    const last = throttled.get(key)
    if (last && last.message === message && now - last.at < LOG_THROTTLE_MS) return
    throttled.set(key, { message, at: now })
    log(message)
  }

  // —— Engine process ——
  let child = null
  let stopping = false
  /** Set by every disposer: once the plugin unloads, no loop may re-arm a timer. */
  let disposed = false

  const startEngine = () => {
    if (child) return
    if (!existsSync(enginePath)) {
      console.error('[dsh-meeting] engine entry missing:', enginePath)
      return
    }
    mkdirSync(models, { recursive: true })
    child = spawn(
      process.execPath,
      [
        enginePath,
        '--models',
        models,
        '--root',
        meetings,
        '--port',
        String(PORT),
        '--token',
        '',
        '--overlay',
        existsSync(overlay) ? overlay : '',
        '--system-audio',
        existsSync(systemAudio) ? systemAudio : '',
        ...(hostModules ? ['--host-modules', hostModules] : []),
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    pipeLines(child.stdout, writeEngineLog)
    pipeLines(child.stderr, writeEngineLog)
    child.on('exit', code => {
      child = null
      if (!stopping) console.error(`[dsh-meeting] engine exited (${code}); see engine logs above`)
    })
  }

  startEngine()
  ctx.effect(
    () => () => {
      disposed = true
      stopping = true
      child?.kill()
      child = null
    },
    'meeting: engine lifecycle',
  )

  // —— Live translation ——
  // The engine owns the queue: every caption of the meeting, the configured targets
  // and the languages still missing. This half sends work to the model and reports
  // the captions it stops retrying.
  let route = null
  let lastDir = null
  let lastStatus = null
  let lastTargets = ''
  let lastRetry = 0
  let translateBusy = false
  let translateBatchBusy = false
  const inFlight = new Set()
  /** Attempts per caption, cleared when a new phase or a new target set starts. */
  const retries = new Map()
  /** Captions this half stopped retrying; reported to the engine for the page. */
  const failed = new Map()
  let tickTimer = null
  let progressTimer = null
  let reportedProgress = ''
  /** Only slower-than-usual calls keep a timing line; the rest stay quiet. */
  const SLOW_LLM_MS = 1500
  const TRANSLATE_CONCURRENCY = 4
  const BACKFILL_BATCH = 4
  const BACKFILL_CHARS = 700
  const QUEUE_LIMIT = 64
  const QUEUE_NEWEST = 8
  /** Attempts allowed per caption before it is reported as failed. */
  const MAX_ATTEMPTS = 3
  /** Upper bound for one model call; `ctx.llm.stream` has no timeout of its own. */
  const LLM_TIMEOUT_MS = Math.max(2000, Number(process.env.DSH_MEETING_TRANSLATE_TIMEOUT_MS) || 30000)

  /**
   * A signal that aborts after `ms`. `AbortSignal.timeout` is the fast path; the
   * controller fallback keeps the timeout instead of silently dropping it, and the
   * case with neither is reported once rather than left to hang.
   */
  let warnedNoTimeout = false
  const timeoutSignal = ms => {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
    if (typeof AbortController === 'function') {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), ms)
      if (typeof timer.unref === 'function') timer.unref()
      return controller.signal
    }
    if (!warnedNoTimeout) {
      warnedNoTimeout = true
      console.error(
        '[dsh-meeting] AbortSignal.timeout and AbortController are both missing; engine calls have no timeout',
      )
    }
    return undefined
  }

  const api = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: timeoutSignal(15000),
    })
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  const status = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/state`, { signal: timeoutSignal(10000) })
      return await response.json()
    } catch {
      // Best-effort read: "offline" is a state every caller already handles, and a
      // call that must fail loudly uses `api` or `getJson` instead.
      return { status: 'offline', captions: [], count: 0, dir: null }
    }
  }

  /** GET an engine endpoint as JSON; a stalled engine must not hang a timer tick. */
  const getJson = async path => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { signal: timeoutSignal(15000) })
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  /** Resolve after `ms`, or settle a sentinel so a stalled stream cannot hang a call. */
  const TIMED_OUT = Symbol('timed-out')
  const withDeadline = (value, ms) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(TIMED_OUT), ms)
      Promise.resolve(value).then(
        result => {
          clearTimeout(timer)
          resolve(result)
        },
        error => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })

  /** Accepts the async iterable `ctx.llm.stream` returns, or a sync one. */
  const openIterator = source => {
    if (source && typeof source[Symbol.asyncIterator] === 'function') return source[Symbol.asyncIterator]()
    if (source && typeof source[Symbol.iterator] === 'function') return source[Symbol.iterator]()
    throw new Error('llm.stream did not return an iterable')
  }

  let routes = []
  let routesPublished = false

  /** Publish the provider/model catalogue to the engine so the page can offer a picker. */
  const publishRoutes = async () => {
    if (routesPublished || disposed) return
    try {
      const providers = ctx.llm.listProviders()
      log(`providers: ${providers.map(provider => provider.id).join(', ') || '(none)'}`)
      const found = []
      for (const provider of providers) {
        try {
          const catalogue = await ctx.llm.listModels(provider.id)
          for (const model of catalogue) {
            found.push({ provider: provider.id, model: model.id, name: model.name || model.id })
          }
        } catch (error) {
          log(`listModels(${provider.id}) failed: ${error.message}`)
        }
      }
      if (found.length === 0) return
      routes = found
      route = { provider: found[0].provider, model: found[0].model }
      await fetch(`http://127.0.0.1:${PORT}/llm/routes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ routes: found }),
      })
      routesPublished = true
      log(`published ${found.length} model routes`)
    } catch (error) {
      // The 5s timer retries this; one line per distinct failure is enough.
      logThrottled('publish-routes', `publishing routes failed: ${error.message}`)
    }
  }

  const resolveRoute = async preferred => {
    if (preferred && preferred !== 'auto' && preferred.includes('|')) {
      const [provider, model] = preferred.split('|')
      if (routes.some(item => item.provider === provider && item.model === model)) return { provider, model }
    }
    if (route) return route
    await publishRoutes()
    return route
  }

  /**
   * Reasoning efforts offered by one exact route. `listModels()` returns
   * catalog metadata only, so capability lookup has to go through
   * `resolveModelInfo`; without it a caller cannot tell `off` from a default
   * that silently keeps thinking on.
   */
  const routeEfforts = new Map()
  const effortWarned = new Set()

  const effortsFor = async (provider, model) => {
    const key = `${provider}|${model}`
    if (routeEfforts.has(key)) return routeEfforts.get(key)
    try {
      const info =
        typeof ctx.llm.resolveModelInfo === 'function'
          ? await ctx.llm.resolveModelInfo(provider, model)
          : (await ctx.llm.listModels(provider)).find(item => item.id === model)
      const efforts =
        info && info.reasoning && Array.isArray(info.reasoning.efforts)
          ? info.reasoning.efforts.map(item => item.id)
          : []
      routeEfforts.set(key, efforts)
      log(`reasoning efforts for ${key}: ${efforts.length > 0 ? efforts.join('/') : '(none)'}`)
      return efforts
    } catch (error) {
      // A failed lookup is not cached: the next call retries instead of
      // paying the expensive default for the rest of the process.
      log(`resolveModelInfo(${key}) failed: ${error.message}`)
      return null
    }
  }

  /**
   * Map a configured level to a request control. `auto` keeps the provider
   * default, and an unsupported level falls back to it with one warning so a
   * changed model cannot fail every caption.
   */
  const effortFor = async (provider, model, wanted) => {
    const choice = typeof wanted === 'string' && wanted !== '' ? wanted : 'auto'
    if (choice === 'auto') return undefined
    const efforts = await effortsFor(provider, model)
    if (!efforts) return undefined
    if (efforts.includes(choice)) return choice
    const key = `${provider}|${model}|${choice}`
    if (!effortWarned.has(key)) {
      effortWarned.add(key)
      log(`reasoning effort "${choice}" is not offered by ${provider}|${model}; using the provider default`)
    }
    return undefined
  }

  /**
   * One model call over `ctx.llm.stream`, bounded by `timeoutMs`. The deadline is
   * enforced per chunk, so a provider that drips or stalls cannot outlive it.
   *
   * `reasoning` collects the thinking text and keeps the latency line, including the
   * one anomaly worth catching: an explicit "off" that still produced thinking.
   * `json` returns the JSON object the reply contains instead of its text.
   *
   * @param {string} prompt
   * @param {string} preferred `provider|model`, or whatever `resolveRoute` accepts
   * @param {{effort?: string, label?: string, timeoutMs?: number, json?: boolean, reasoning?: boolean}} [options]
   * @returns {Promise<string|object|null>} the reply text, the parsed JSON, or null
   */
  const streamText = async (prompt, preferred, options = {}) => {
    const { effort = 'auto', label = '', timeoutMs = LLM_TIMEOUT_MS, json = false, reasoning = false } = options
    const picked = await resolveRoute(preferred)
    if (!picked) {
      if (reasoning) log('no llm route available; translation skipped')
      return null
    }
    const chosen = await effortFor(picked.provider, picked.model, effort)
    let out = ''
    let reasoningChars = 0
    let firstTextAt = 0
    let usage = null
    const startedAt = Date.now()
    const deadline = startedAt + timeoutMs
    const iterator = openIterator(
      ctx.llm.stream({
        provider: picked.provider,
        model: picked.model,
        ...(chosen ? { reasoningEffort: chosen } : {}),
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      }),
    )
    try {
      while (true) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error(`llm timeout after ${timeoutMs}ms`)
        const step = await withDeadline(iterator.next(), remaining)
        if (step === TIMED_OUT) throw new Error(`llm timeout after ${timeoutMs}ms`)
        if (step.done) break
        const chunk = step.value
        if (!chunk) continue
        if (chunk.type === 'text-delta') {
          if (firstTextAt === 0) firstTextAt = Date.now()
          out += chunk.text
        } else if (reasoning && chunk.type === 'reasoning-delta') {
          reasoningChars += chunk.text.length
        } else if (reasoning && chunk.type === 'usage') {
          usage = chunk.usage
        }
      }
    } finally {
      // Let a timed-out provider stream stop; never await it, it may be the one stuck.
      try {
        const closing = iterator.return?.()
        // Best-effort: the call is over, and a close that rejects must not replace
        // its result or the timeout that ended it.
        if (closing && typeof closing.catch === 'function') closing.catch(() => {})
      } catch {
        // Best-effort close of a stream that is already being abandoned.
      }
    }
    const finishedAt = Date.now()
    const total = finishedAt - startedAt
    // Keep the daily log quiet: a normal caption only records its completion.
    // The latency breakdown stays for slow or empty replies, and for an explicit
    // "off" that still produced thinking.
    if (reasoning && (total >= SLOW_LLM_MS || !firstTextAt || (chosen === 'off' && reasoningChars > 0))) {
      log(
        `llm ${picked.provider}|${picked.model}${label ? ` ${label}` : ''} effort=${chosen ?? 'default'}` +
          ` ttft=${firstTextAt ? firstTextAt - startedAt : -1}ms gen=${firstTextAt ? finishedAt - firstTextAt : -1}ms` +
          ` total=${total}ms reasoning=${reasoningChars}ch chars=${out.length} out=${usage?.outputTokens ?? '?'}tok`,
      )
    }
    if (!json) return out.trim() || null
    const start = out.indexOf('{')
    const end = out.lastIndexOf('}')
    if (start < 0 || end <= start) {
      log(`translate: unparsable reply: ${out.slice(0, 160)}`)
      return null
    }
    try {
      return JSON.parse(out.slice(start, end + 1))
    } catch {
      // A reply without JSON is reported by the caller as "no translation"; the
      // body was already logged above when it had no braces at all.
      return null
    }
  }

  /** One call whose reply must be a JSON object; `null` when it cannot be read. */
  const askJson = async (prompt, preferred, options = {}) =>
    streamText(prompt, preferred, { ...options, json: true, reasoning: true })

  const translateTargets = async (text, targets, preferred, label = '', effort = 'off', context = []) => {
    const prompt = [
      `Translate this meeting subtitle into: ${targets.map(lang => `${lang} (${LANG_NAME[lang] ?? lang})`).join(', ')}.`,
      'Reply with ONLY a JSON object whose keys are exactly those language codes and whose values are the translations.',
      'No commentary. Keep names, numbers and product terms; if the subtitle is already in one of the target languages, repeat it unchanged.',
      'These subtitles are live speech-recognition output and may contain homophone or segmentation errors.',
      'When translating from another language, read the subtitle as the speaker most likely meant; if that is not clear, translate it as written. Never add, omit or explain content, and never guess a name or a technical term.',
      ...(context.length > 0
        ? [
            '',
            'Earlier subtitles from the same meeting are context only. Do not translate or repeat them; use them to resolve references and keep terminology consistent.',
            ...context.map(line => `- ${line}`),
            '',
            'Subtitle to translate:',
          ]
        : ['']),
      text,
    ].join('\n')
    const parsed = await askJson(prompt, preferred, { effort, label })
    if (!parsed) return null
    const result = {}
    for (const lang of targets) {
      const value = parsed[lang]
      if (typeof value === 'string' && value.trim()) result[lang] = value.trim()
    }
    return Object.keys(result).length > 0 ? result : null
  }

  /** Backfill only: several subtitles in one request. */
  const translateBatch = async (group, preferred, effort = 'off') => {
    const lines = group.map(item => `[${item.id}] (targets: ${item.missing.join(', ')}) ${item.text}`)
    const prompt = [
      'Translate these meeting subtitles. Each line starts with the subtitle id and its target languages.',
      'Reply with ONLY a JSON object keyed by subtitle id; each value is an object with exactly those languages.',
      'No commentary. Keep names, numbers and product terms.',
      'These subtitles are live speech-recognition output and may contain homophone or segmentation errors.',
      'Translate the most plausible intended reading in context; if that is not clear, translate the text as written. Never add, omit or explain content, and never guess a name or a technical term.',
      '',
      ...lines,
    ].join('\n')
    const parsed = await askJson(prompt, preferred, { effort, label: `batch:${group.map(item => item.id).join(',')}` })
    if (!parsed) return null
    const results = []
    for (const item of group) {
      const entry = parsed[item.id]
      if (!entry || typeof entry !== 'object') continue
      const values = {}
      for (const lang of item.missing) {
        const value = entry[lang]
        if (typeof value === 'string' && value.trim()) values[lang] = value.trim()
      }
      if (Object.keys(values).length > 0) results.push({ id: item.id, values })
    }
    return results.length > 0 ? results : null
  }

  const postTranslations = async items => {
    const response = await fetch(`http://127.0.0.1:${PORT}/translations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items }),
      signal: timeoutSignal(15000),
    })
    if (!response.ok) throw new Error(`engine rejected translations (${response.status})`)
    // A body-less reply is not a failure of this call: `applied` stays 0 below and
    // the caption is reported as "the engine did not store it".
    const value = await response.json().catch(() => ({}))
    const applied = Number(value.applied ?? 0)
    const ids = Array.isArray(value.ids)
      ? new Set(value.ids)
      : applied >= items.length
        ? new Set(items.map(item => item.id))
        : new Set()
    return { applied, ids }
  }

  const reportProgress = (delay = 150) => {
    if (disposed || progressTimer) return
    progressTimer = setTimeout(() => {
      progressTimer = null
      const payload = { dir: lastDir, failed: [...failed.values()] }
      const signature = JSON.stringify(payload)
      if (signature === reportedProgress) return
      reportedProgress = signature
      // The page shows this list; a lost push is retried by the next state change,
      // but an endpoint that keeps failing must still leave one line behind.
      void api('/translate/progress', payload).catch(error =>
        logThrottled('translate-progress', `progress push failed: ${error.message}`),
      )
    }, delay)
  }

  /**
   * Exponential backoff in milliseconds: `base` doubled per attempt, never above
   * `cap`, and the first attempt waits exactly `base`.
   */
  const backoff = (attempts, { base, cap }) => Math.min(cap, base * Math.pow(2, Math.max(0, attempts - 1)))

  /** Record one failed attempt; the last one moves the caption to the failed list. */
  const noteFailure = (item, reason) => {
    const attempts = (retries.get(item.id)?.attempts ?? 0) + 1
    if (attempts < MAX_ATTEMPTS) {
      // 4s, then 8s: the original formula counted the current attempt into the exponent.
      retries.set(item.id, { attempts, nextAt: Date.now() + backoff(attempts, { base: 4000, cap: 30000 }) })
      return
    }
    retries.delete(item.id)
    failed.set(item.id, { id: item.id, langs: [...item.missing], reason: String(reason).slice(0, 120) })
    log(`giving up on ${item.id} after ${attempts} attempts: ${reason}`)
    reportProgress()
  }

  const noteSuccess = id => {
    retries.delete(id)
    if (failed.delete(id)) reportProgress()
  }

  const translateOne = async (item, preferred, effort = 'off') => {
    try {
      const translated = await translateTargets(item.text, item.missing, preferred, item.id, effort, item.context ?? [])
      if (!translated) {
        noteFailure(item, 'no translation in the reply')
        return false
      }
      const stored = await postTranslations(
        Object.entries(translated).map(([lang, text]) => ({ id: item.id, lang, text })),
      )
      if (stored.applied === 0) {
        noteFailure(item, 'the engine did not store it')
        return false
      }
      noteSuccess(item.id)
      log(`translated ${item.id} → ${Object.keys(translated).join(',')}`)
      return true
    } catch (error) {
      log(`translation failed for ${item.id}: ${error.message}`)
      noteFailure(item, error.message)
      return false
    }
  }

  /** Enough of the old /state shape to build a queue for an engine without /translate/queue. */
  const legacyQueue = async () => {
    const value = await status()
    const targets = Array.isArray(value.translateTo) ? value.translateTo : []
    const captions = []
    for (const caption of value.captions ?? []) {
      if (!caption.text) continue
      const existing = caption.translations ?? {}
      const missing = targets.filter(lang => lang !== caption.lang && !existing[lang])
      if (missing.length === 0) continue
      captions.push({ id: caption.id, seq: caption.seq, lang: caption.lang, text: caption.text, missing, context: [] })
    }
    return {
      dir: value.dir,
      status: value.status,
      maxSeq: (value.captions ?? []).reduce((max, caption) => Math.max(max, Number(caption.seq) || 0), 0),
      targets,
      translateModel: value.translateModel,
      translateEffort: value.translateEffort,
      overlayLines: value.overlayLines,
      retry: value.translateRetry ?? 0,
      captions,
    }
  }

  let legacyQueueWarned = false

  const fetchQueue = async () => {
    const response = await fetch(
      `http://127.0.0.1:${PORT}/translate/queue?limit=${QUEUE_LIMIT}&newest=${QUEUE_NEWEST}`,
      {
        signal: timeoutSignal(10000),
      },
    )
    if (response.ok) return response.json()
    if (response.status !== 404) throw new Error(`queue ${response.status}`)
    // Engine without /translate/queue: build the queue from the /state window.
    if (!legacyQueueWarned) {
      legacyQueueWarned = true
      log('engine has no /translate/queue; falling back to the /state caption window')
    }
    return legacyQueue()
  }

  const attemptsOf = id => retries.get(id)?.attempts ?? 0

  /** Clears the attempt budget for a new phase, a new target set or a manual retry. */
  const resetAttempts = why => {
    if (retries.size === 0 && failed.size === 0) return
    retries.clear()
    failed.clear()
    log(`translation retry budget reset (${why})`)
    reportProgress()
  }

  const scheduleTick = (delay = 80) => {
    // A translation that finishes while the plugin unloads still lands here; without
    // this guard it would re-arm a timer the disposer has already cleared.
    if (disposed) return
    if (tickTimer) clearTimeout(tickTimer)
    tickTimer = setTimeout(() => {
      tickTimer = null
      if (translateBusy) {
        scheduleTick(100)
        return
      }
      void translationTick()
    }, delay)
  }

  const translationTick = async () => {
    if (disposed || translateBusy) return
    translateBusy = true
    try {
      const queue = await fetchQueue()
      const now = Date.now()
      const retry = Number(queue.retry ?? 0)
      const targets = Array.isArray(queue.targets) ? queue.targets : []
      const signature = targets.join(',')
      if (queue.dir !== lastDir) {
        lastDir = queue.dir ?? null
        lastStatus = queue.status ?? null
        lastTargets = signature
        lastRetry = retry
        inFlight.clear()
        retries.clear()
        failed.clear()
        reportedProgress = ''
        log(
          `translation attached to ${String(lastDir ?? '(no meeting)')
            .split(/[\\/]/)
            .pop()}`,
        )
        reportProgress()
      }
      if (retry !== lastRetry) {
        lastRetry = retry
        resetAttempts('manual retry')
      }
      if (signature !== lastTargets) {
        lastTargets = signature
        resetAttempts('targets changed')
      }
      const phase = queue.status ?? null
      if (lastStatus === 'recording' && phase !== 'recording') resetAttempts('meeting ended')
      lastStatus = phase
      if (targets.length === 0) return
      // The engine decides when automatic translation is allowed at all: while a
      // meeting is recorded, and after it ends only inside a bounded window. A
      // restored or already-translated meeting answers `off`, so opening one never
      // spends tokens; an older engine sends no mode and keeps its old behaviour.
      if (queue.mode === 'off') return

      const visibleRows = Math.max(2, Math.min(5, Number(queue.overlayLines) || 3))
      const maxSeq = Number(queue.maxSeq ?? 0)
      const pending = []
      for (const item of queue.captions ?? []) {
        if (!item || typeof item.id !== 'string' || !item.text) continue
        if (inFlight.has(item.id) || failed.has(item.id)) continue
        const backoffState = retries.get(item.id)
        if (backoffState && backoffState.nextAt > now) continue
        pending.push(item)
      }
      if (pending.length === 0) return

      if (phase === 'recording') {
        const dispatch = item => {
          inFlight.add(item.id)
          void translateOne(item, queue.translateModel, queue.translateEffort).finally(() => {
            inFlight.delete(item.id)
            scheduleTick(0)
          })
        }
        const free = TRANSLATE_CONCURRENCY - inFlight.size
        const oldestVisible = maxSeq - visibleRows + 1
        const visible = pending.filter(item => item.seq >= oldestVisible)
        // Captions still on screen fill every free slot immediately.
        if (free > 0 && visible.length > 0) {
          visible.sort((a, b) => attemptsOf(a.id) - attemptsOf(b.id) || b.seq - a.seq)
          const take = Math.min(free, visible.length)
          for (let index = 0; index < take; index++) dispatch(visible[index])
          return
        }
        // Off-screen captions are deferred until the whole pool is idle, then one at a time.
        if (inFlight.size === 0) {
          pending.sort((a, b) => attemptsOf(a.id) - attemptsOf(b.id) || b.seq - a.seq)
          dispatch(pending[0])
        }
        return
      }

      if (translateBatchBusy) return
      // Backfill: oldest first, a few subtitles per request.
      pending.sort((a, b) => a.seq - b.seq)
      const group = []
      let chars = 0
      for (const item of pending) {
        if (group.length >= BACKFILL_BATCH) break
        // A caption longer than the character budget is still sent on its own.
        if (group.length > 0 && chars + item.text.length > BACKFILL_CHARS) break
        group.push(item)
        chars += item.text.length
      }
      if (group.length === 0) return
      if (group.length === 1) {
        const item = group[0]
        inFlight.add(item.id)
        void translateOne(item, queue.translateModel, queue.translateEffort).finally(() => {
          inFlight.delete(item.id)
          scheduleTick(0)
        })
        return
      }
      translateBatchBusy = true
      for (const item of group) inFlight.add(item.id)
      void (async () => {
        try {
          const results = await translateBatch(group, queue.translateModel, queue.translateEffort)
          if (!results) {
            for (const item of group) await translateOne(item, queue.translateModel, queue.translateEffort)
            return
          }
          const items = results.flatMap(result =>
            Object.entries(result.values).map(([lang, text]) => ({ id: result.id, lang, text })),
          )
          const stored = await postTranslations(items)
          const byId = new Map(group.map(item => [item.id, item]))
          const kept = results.filter(result => stored.ids.has(result.id))
          if (kept.length === 0) throw new Error('the engine stored none of the batch')
          for (const result of kept) noteSuccess(result.id)
          for (const result of results) {
            const item = byId.get(result.id)
            if (!item || stored.ids.has(result.id)) continue
            noteFailure(item, 'the engine did not store it')
          }
          log(`translated ${kept.map(result => result.id).join(',')} (backfill)`)
        } catch (error) {
          log(`translation batch failed: ${error.message}`)
          for (const item of group) if (!failed.has(item.id)) noteFailure(item, error.message)
        } finally {
          for (const item of group) inFlight.delete(item.id)
          translateBatchBusy = false
          scheduleTick(0)
        }
      })()
    } catch (error) {
      logThrottled('translate-tick', `translation tick failed: ${error.message}`)
    } finally {
      translateBusy = false
    }
  }

  /** Listen for new captions so a burst is translated immediately, not on the next poll. */
  let eventSocket = null
  let eventClosed = false
  const connectEvents = () => {
    if (eventClosed) return
    const SocketImpl = globalThis.WebSocket
    if (!SocketImpl) return
    let socket
    try {
      socket = new SocketImpl(`ws://127.0.0.1:${PORT}/ingest`)
    } catch {
      // Best-effort: the 2s poll still translates, so a failed handshake only costs
      // latency. Retry once the engine is up.
      setTimeout(connectEvents, 2000)
      return
    }
    eventSocket = socket
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(String(event.data))
        if (message && message.type === 'caption') scheduleTick()
      } catch {
        // Best-effort: a malformed control frame is not a caption; the next one counts.
      }
    })
    socket.addEventListener('error', () => {
      try {
        socket.close()
      } catch {
        // Best-effort close of a socket the error has already killed.
      }
    })
    socket.addEventListener('close', () => {
      if (eventSocket === socket) eventSocket = null
      if (!eventClosed) setTimeout(connectEvents, 2000)
    })
  }
  connectEvents()
  ctx.effect(
    () => () => {
      disposed = true
      eventClosed = true
      try {
        eventSocket && eventSocket.close()
      } catch {
        // Best-effort close during unload; the socket may already be gone.
      }
    },
    'meeting: caption events',
  )

  const timer = setInterval(() => {
    void translationTick()
  }, 2000)
  ctx.effect(
    () => () => {
      disposed = true
      clearInterval(timer)
      if (tickTimer) clearTimeout(tickTimer)
      if (progressTimer) clearTimeout(progressTimer)
    },
    'meeting: translation loop',
  )
  const routesTimer = setInterval(() => {
    void publishRoutes()
  }, 5000)
  ctx.effect(
    () => () => {
      disposed = true
      clearInterval(routesTimer)
    },
    'meeting: model catalogue',
  )

  // —— Manual retranslation ——
  // A separate, deliberate pass: its own model and effort (a thinking model is
  // allowed here), and batches sized by the token budget instead of by line count,
  // because a finished meeting can afford one long request per many subtitles.
  // The engine owns the job; this half only builds prompts and posts the results.
  const RETRANSLATE_FETCH_LIMIT = 200
  const RETRANSLATE_TICK_MS = 1200
  /** One batch may be a long thinking call; the live 30s budget is far too short. */
  const RETRANSLATE_TIMEOUT_MS = Math.max(30000, Number(process.env.DSH_MEETING_RETRANSLATE_TIMEOUT_MS) || 300000)
  /** Rounds in a row without progress before the host stops instead of spinning. */
  const RETRANSLATE_STALL_ROUNDS = 5
  /** How far a reply that keeps failing is split before its lines are reported. */
  const RETRANSLATE_SPLIT_DEPTH = 4
  /** Model calls one tick may spend before handing control back to the timer. */
  const RETRANSLATE_CALLS_PER_TICK = 60
  /**
   * Wall-clock a tick may run. A tick is otherwise unbounded: a huge batch that
   * times out splits and retries, and that could take hours on a dead provider.
   */
  const RETRANSLATE_TICK_BUDGET_MS = 10 * 60 * 1000
  const CJK = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
  /**
   * Rough token cost of one string: a CJK character is about a token, Latin
   * script is a few characters per token. It only has to err in a safe
   * direction, since a batch that does not fit is split and retried.
   */
  const estimateTokens = text => {
    let tokens = 0
    for (const char of String(text ?? '')) tokens += CJK.test(char) ? 1 : 0.3
    return Math.ceil(tokens)
  }
  /**
   * The longest prefix of `items` whose reply is expected to fit `budget`.
   * A translation runs longer than its source and every language is its own
   * line, so one item costs its text times the languages it needs, plus the
   * JSON scaffolding. One item is always returned: an over-budget line still has
   * to be attempted, or the job would stall on it forever.
   */
  const takeBatch = (items, budget) => {
    const group = []
    let tokens = 0
    for (const item of items) {
      const cost = 16 + estimateTokens(item.text) * 1.4 * Math.max(1, item.langs.length)
      if (group.length > 0 && tokens + cost > budget) break
      group.push(item)
      tokens += cost
      if (tokens >= budget) break
    }
    return group
  }

  let retranslateBusy = false
  let retranslateMissing = false
  /** Model calls and wall-clock left to the running tick. */
  let retranslateCallsLeft = 0
  let retranslateDeadline = 0
  /** No-progress rounds, kept across ticks so a job that never advances is stopped. */
  let retranslateStall = { key: '', stalled: 0, progress: -1 }
  /** A 404 on the queue means an engine from before this feature; try once, then stop. */
  const retranslateRequest = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeoutSignal(20000),
    })
    if (response.status === 404) {
      retranslateMissing = true
      return null
    }
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  const retranslatePrompt = items =>
    [
      'Retranslate these finished meeting subtitles, line by line.',
      'Each line starts with its id in brackets and the languages it still needs.',
      'Reply with ONLY a JSON object keyed by line id; each value maps exactly those language codes to the translation.',
      'No commentary, no explanations, no markdown.',
      'This is one meeting: keep names, numbers and product terms exactly as they are, and read every line the way the speaker most likely meant it.',
      'Use the same wording for the same term on every line, so the result reads as one document.',
      'The text is machine transcription and may contain homophone or segmentation errors; never add, omit or guess a name.',
      '',
      ...items.map(
        item =>
          `[${item.id}] (${item.langs.map(lang => `${lang} ${LANG_NAME[lang] ?? lang}`).join(', ')}) ${item.text}`,
      ),
    ].join('\n')

  /** One model call over a batch; `null` means the reply cannot be read at all. */
  const retranslateBatchText = async (items, job) => {
    const parsed = await askJson(retranslatePrompt(items), job.model, {
      effort: job.effort,
      label: `rt:${job.meetingId ?? ''}:${items.length}`,
      timeoutMs: RETRANSLATE_TIMEOUT_MS,
    })
    if (!parsed) return null
    const entries = []
    for (const item of items) {
      const value = parsed[item.id]
      if (!value || typeof value !== 'object') continue
      for (const lang of item.langs) {
        const text = value[lang]
        if (typeof text === 'string' && text.trim()) entries.push({ id: item.id, lang, text: text.trim() })
      }
    }
    return entries
  }

  const reportRetranslateFailures = async entries => {
    if (entries.length === 0) return
    try {
      await retranslateRequest('/translate/retranslate/progress', { failed: entries })
    } catch (error) {
      log(`retranslate progress failed: ${error.message}`)
    }
  }

  /**
   * Translate one batch and store what came back. A reply that covers only part
   * of the batch (or cannot be parsed at all) is split and retried, so one
   * truncated answer costs a smaller request instead of the whole batch — but
   * only down to a point, and only while the tick has calls left.
   */
  const runRetranslateBatch = async (items, job, depth = 0) => {
    if (items.length === 0) return
    if (retranslateCallsLeft <= 0 || Date.now() > retranslateDeadline) return
    retranslateCallsLeft -= 1
    let entries
    try {
      entries = await retranslateBatchText(items, job)
    } catch (error) {
      log(`retranslate batch failed: ${error.message}`)
      entries = null
    }
    if (!entries || entries.length === 0) {
      if (items.length === 1 || depth >= RETRANSLATE_SPLIT_DEPTH) {
        await reportRetranslateFailures(items.map(item => ({ id: item.id, reason: 'no translation in the reply' })))
        return
      }
      const half = Math.ceil(items.length / 2)
      await runRetranslateBatch(items.slice(0, half), job, depth + 1)
      await runRetranslateBatch(items.slice(half), job, depth + 1)
      return
    }
    await retranslateRequest('/translate/retranslate/results', { items: entries })
    const answered = new Set(entries.map(entry => entry.id))
    const rest = items.filter(item => !answered.has(item.id))
    if (rest.length > 0) await runRetranslateBatch(rest, job, depth + 1)
  }

  /**
   * Work through an engine-side retranslation job in budgeted batches until it
   * is finished, canceled, out of tick budget, or stops making progress.
   */
  const retranslateTick = async () => {
    if (disposed || retranslateBusy || retranslateMissing) return
    retranslateBusy = true
    retranslateCallsLeft = RETRANSLATE_CALLS_PER_TICK
    retranslateDeadline = Date.now() + RETRANSLATE_TICK_BUDGET_MS
    try {
      for (;;) {
        const queue = await retranslateRequest(`/translate/retranslate/queue?limit=${RETRANSLATE_FETCH_LIMIT}`)
        if (!queue) return
        if (!queue.active) {
          retranslateStall = { key: '', stalled: 0, progress: -1 }
          return
        }
        if (queue.items.length === 0) {
          await retranslateRequest('/translate/retranslate/finish', {}).catch(error =>
            logThrottled('retranslate-finish', `retranslate finish failed: ${error.message}`),
          )
          retranslateStall = { key: '', stalled: 0, progress: -1 }
          return
        }
        if (retranslateCallsLeft <= 0 || Date.now() > retranslateDeadline) return
        const key = String(queue.startedAt ?? '')
        if (retranslateStall.key !== key) retranslateStall = { key, stalled: 0, progress: -1 }
        const progress = Number(queue.done ?? 0) + Number(queue.failed ?? 0)
        if (progress <= retranslateStall.progress) {
          retranslateStall.stalled += 1
          if (retranslateStall.stalled >= RETRANSLATE_STALL_ROUNDS) {
            // Stop the job instead of leaving the page on a progress line that
            // will never move again.
            log(`retranslate of ${queue.meetingId} stalled at ${queue.done}/${queue.total}; canceling`)
            await retranslateRequest('/translate/retranslate/cancel', {}).catch(error =>
              logThrottled('retranslate-cancel', `retranslate cancel failed: ${error.message}`),
            )
            retranslateStall = { key: '', stalled: 0, progress: -1 }
            return
          }
        } else {
          retranslateStall.stalled = 0
          retranslateStall.progress = progress
        }
        const batch = takeBatch(queue.items, Number(queue.budget) || 8000)
        if (batch.length === 0) return
        await runRetranslateBatch(batch, queue)
      }
    } catch (error) {
      logThrottled('retranslate-tick', `retranslation tick failed: ${error.message}`)
    } finally {
      retranslateBusy = false
    }
  }

  const retranslateTimer = setInterval(() => {
    void retranslateTick()
  }, RETRANSLATE_TICK_MS)
  ctx.effect(
    () => () => {
      disposed = true
      clearInterval(retranslateTimer)
    },
    'meeting: retranslation loop',
  )
  const minutesTimer = setInterval(() => {
    void minutesTick()
  }, 4000)
  ctx.effect(
    () => () => {
      disposed = true
      clearInterval(minutesTimer)
    },
    'meeting: minutes loop',
  )

  // —— Automatic minutes: once a meeting is finalized, summarize it. ——
  // Per meeting: attempts, backoff timestamp and whether minutes exist.
  const minutesState = new Map()

  /**
   * Minutes are one big call over the whole transcript, so they need a far
   * longer budget than a single subtitle translation.
   */
  const MINUTES_TIMEOUT_MS = Math.max(30000, Number(process.env.DSH_MEETING_MINUTES_TIMEOUT_MS) || 300000)

  /** Plain-text call with the minutes budget; `null` means an empty reply. */
  const llmText = (prompt, preferred, effort = 'auto', timeoutMs = MINUTES_TIMEOUT_MS) =>
    streamText(prompt, preferred, { effort, timeoutMs })

  let lastMinutesRequest = 0

  /**
   * One transcript line: `[s0001 00:12] 发言人1: text`, or the speaker's own name
   * when the meeting has one. Shared by the minutes prompt and the transcript tool
   * so both describe a caption the same way.
   */
  const formatCaption = caption => {
    const speaker = caption.speakerName
      ? ` ${caption.speakerName}:`
      : caption.speaker
        ? ` 发言人${caption.speaker}:`
        : ''
    return `[${caption.id} ${fmt(caption.t0)}]${speaker} ${caption.text}`
  }

  const generateMinutes = async (dir, captions, settings) => {
    const lines = captions.map(formatCaption)
    const counts = {}
    for (const caption of captions) counts[caption.lang] = (counts[caption.lang] ?? 0) + 1
    const dominant = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] ?? 'zh'
    const lengthMinutes = captions.length > 0 ? Math.max(1, Math.round(captions[captions.length - 1].t1 / 60)) : 0
    const extraPrompt = String(settings.minutesPrompt ?? '').trim()
    const configured = String(settings.minutesLanguage ?? 'auto')
    const language = configured !== 'auto' && LANG_NAME[configured] ? configured : dominant
    const languageName = LANG_NAME[language] ?? LANG_NAME.zh

    const prompt = [
      'You write meeting minutes from a transcript.',
      'Transcript lines look like: [s0001 00:12] 发言人1: text',
      `The meeting lasted about ${lengthMinutes} minutes.`,
      `Write the minutes in ${languageName}, as Markdown with exactly these sections, in this order:`,
      '# <short descriptive title>',
      '## <Brief> — what the meeting was about, who took part and the context',
      '   Start with one paragraph of 2–4 sentences. For a long or multi-topic meeting, follow it with a',
      '   short bullet list grouping the discussion by topic — as many bullets as the meeting needs, no padding.',
      '## <Summary> — bullets, every bullet ends with one or more [mm:ss](#s0001) links',
      '## <Decisions> — a Markdown table with the decision and its citation links',
      '## <Action items> — a Markdown table: task | owner | due | citation links',
      '## <Open questions> — bullets with citation links',
      'Rules: the brief starts as prose; its topic bullets, when present, are short and add no headings of their own;',
      'cite only segment ids that appear in the transcript; never invent ids or names;',
      'use "—" when an owner or due date was not stated; no sections other than the five above;',
      `write the five section headings in ${languageName} too`,
      'Do not append the transcript itself: the file is the minutes only.',
      'When a line names its speaker, keep that name; do not renumber speakers.',
      ...(extraPrompt
        ? [
            '',
            'Additional instructions from the user. Follow them when writing the minutes,',
            'especially for speaker names, aliases and technical terms:',
            extraPrompt,
            'Correct a listed name or term only when its pronunciation is close and the context is clear;',
            'otherwise keep the transcript wording and mention the doubt in the open questions.',
            'Do not rename people or terms that are not in the list.',
          ]
        : []),
      '',
      'Transcript:',
      ...lines,
    ].join('\n')

    const summary = await llmText(prompt, settings.minutesModel, settings.minutesEffort)
    if (!summary) return false
    writeFileSync(join(dir, 'minutes.md'), `${summary}\n`)
    log(`minutes written for ${dir}`)
    return true
  }

  let minutesBusy = false

  const minutesTick = async () => {
    // A click that arrives while a run is in flight stays pending; the next tick picks it up.
    if (disposed || minutesBusy) return
    minutesBusy = true
    try {
      const state = await status()
      const request = Number(state.minutesRequest ?? 0)
      const manual = request > lastMinutesRequest
      // Do not consume a manual request until the engine is actually idle.
      if (state.status !== 'idle' || state.diarizing || state.refining) return

      const dir = manual ? state.minutesRequestDir || state.dir : state.dir
      if (!dir) return
      const settings = await getJson('/settings')
      if (!manual && settings.autoMinutes === false) return
      const record = minutesState.get(dir) ?? { attempts: 0, retryAt: 0, done: false }
      minutesState.set(dir, record)
      if (!manual) {
        if (record.done) return
        if (record.attempts >= 5) return
        if (record.attempts > 0 && Date.now() < record.retryAt) return
      }

      // /state only carries the newest 300 captions; read the meeting from disk for the full text.
      let captions = state.captions ?? []
      const meetingId = String(dir).split(/[\\/]/).pop()
      try {
        const detail = await getJson(`/meetings/${encodeURIComponent(meetingId)}`)
        if (Array.isArray(detail.captions) && detail.captions.length > 0) captions = detail.captions
      } catch (error) {
        // The /state window below is still usable; log once so a broken detail
        // endpoint is not mistaken for a short meeting.
        logThrottled('minutes-detail', `meeting detail failed: ${error.message}`)
      }
      if (captions.length < 2) {
        // Too short to summarize: answer the click, and consume it so it cannot replay.
        if (manual) {
          lastMinutesRequest = request
          await api('/minutes/generated', { dir })
        }
        return
      }
      if (!manual) {
        const existing = await getJson('/minutes')
        if (existing.minutes && existing.minutes.trim()) {
          // Already summarized: mark it done so every later tick returns early.
          record.done = true
          return
        }
      }

      if (manual) {
        lastMinutesRequest = request
        log(`manual minutes request for ${dir}`)
      }
      await api('/minutes/generating', { generating: true })
      let written = false
      let failure = ''
      try {
        written = await generateMinutes(dir, captions, settings)
        if (!written) failure = 'the model returned nothing'
      } catch (error) {
        failure = String(error && error.message ? error.message : error)
      } finally {
        await api('/minutes/generating', { generating: false })
      }
      if (written) {
        record.done = true
        record.attempts = 0
        record.retryAt = 0
      } else if (manual) {
        log(`manual minutes request failed: ${failure}`)
      } else {
        record.attempts += 1
        record.retryAt = Date.now() + backoff(record.attempts, { base: 30000, cap: 30 * 60 * 1000 })
        log(
          `auto minutes failed for ${dir} (attempt ${record.attempts}), retry in ${Math.round((record.retryAt - Date.now()) / 1000)}s`,
        )
      }
      // The page uses the failure message to stop waiting instead of spinning.
      if (manual) await api('/minutes/generated', { dir, ...(failure ? { error: failure } : {}) })
    } catch (error) {
      logThrottled('minutes-tick', `minutes tick failed: ${error.message}`)
    } finally {
      minutesBusy = false
    }
  }

  // —— Tools ——
  ctx.tools.register(
    defineTool({
      name: 'meeting_status',
      description: 'Report whether a meeting is being recorded and how many captions it has.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'idle, recording or offline.' },
            count: { type: 'number', required: true, description: 'Number of captions so far.' },
            dir: { type: 'string', description: 'Meeting directory, when a meeting exists.' },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `meeting: ${value.status}, ${value.count} captions${value.dir ? `, ${value.dir}` : ''}`,
          },
        ],
      },
      async execute() {
        const state = await status()
        const result = { status: state.status, count: state.count ?? 0 }
        if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'meeting_transcript',
      description:
        'Read the live meeting transcript, one line per caption, formatted as [segment_id mm:ss] 发言人N: text. Use it to write meeting minutes: create them next to the meeting directory as minutes.md with a short brief paragraph, then summary, decisions, action items and open questions, and link every bullet to its segment like [00:12:34](#s0012). Do not paste the transcript into minutes.md.',
      parameters: {
        limit: { type: 'number', description: 'Maximum number of recent captions to return (default 400, max 2000).' },
        id: { type: 'string', description: 'Meeting id (YYYYMMDD-HHMMSS). Omit to read the current meeting.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'idle, recording or offline.' },
            dir: { type: 'string', description: 'Meeting directory.' },
            transcript: { type: 'string', required: true, description: 'Formatted transcript lines.' },
            count: { type: 'number', required: true, description: 'Captions returned.' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.transcript || '(no captions yet)' }],
      },
      async execute(args) {
        const state = await status()
        const limit = Math.max(1, Math.min(2000, Number(args.limit ?? 400)))
        const wanted = args.id ? String(args.id) : null
        const currentId = state.dir ? String(state.dir).split(/[\\/]/).pop() : null
        const targetId = wanted ?? (state.count > (state.captions ?? []).length ? currentId : null)
        let captions = state.captions ?? []
        if (targetId) {
          try {
            const detail = await getJson(`/meetings/${encodeURIComponent(targetId)}`)
            if (Array.isArray(detail.captions)) captions = detail.captions
          } catch (error) {
            // The tool still answers from the /state window; log once so a broken
            // detail endpoint is visible instead of looking like a short meeting.
            logThrottled('transcript-detail', `meeting detail failed: ${error.message}`)
          }
        }
        const lines = captions.slice(-limit).map(formatCaption)
        const result = { status: wanted ? 'idle' : state.status, transcript: lines.join('\n'), count: lines.length }
        if (targetId) result.dir = join(meetings, targetId)
        else if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'meeting_control',
      description:
        'Start or stop meeting recording. Starting creates a new meeting directory and launches the caption overlay.',
      parameters: {
        action: { type: 'string', description: 'start or stop.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'Resulting state.' },
            dir: { type: 'string', description: 'Meeting directory.' },
          },
        },
        render: (_args, value) => [
          { type: 'text', text: `meeting ${value.status}${value.dir ? ` (${value.dir})` : ''}` },
        ],
      },
      async execute(args) {
        const action = String(args.action ?? '')
        if (action === 'start' || action === 'stop') {
          const value = await api(`/${action}`)
          const result = { status: value.status }
          if (value.dir) result.dir = value.dir
          return result
        }
        const state = await status()
        const result = { status: state.status }
        if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )
}

function fmt(seconds) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
