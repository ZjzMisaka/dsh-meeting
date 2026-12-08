/**
 * Host half of the meeting bundle: owns the engine process and exposes the
 * transcript to the agent.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, appendFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-meeting'
export const inject = ['tools', 'llm']

const PORT = 41871
const ROOT = dirname(fileURLToPath(import.meta.url))

/** Logs rotate daily and only the last three days are kept. */
const LOG_DIR = join(ROOT, 'logs')
const LOG_KEEP_DAYS = 3
const dayStamp = () => {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
const pruneLogs = () => {
  try {
    const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000
    for (const name of readdirSync(LOG_DIR)) {
      const match = name.match(/^(?:engine|translate)-(\d{4})-(\d{2})-(\d{2})\.log$/)
      if (!match) continue
      const stamp = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00`)
      if (Number.isFinite(stamp) && stamp < cutoff) rmSync(join(LOG_DIR, name), { force: true })
    }
  } catch {}
}
mkdirSync(LOG_DIR, { recursive: true })
pruneLogs()

export function apply(ctx) {
  const enginePath = join(ROOT, 'engine', 'server.js')
  const models = join(ROOT, 'models')
  const meetings = join(ROOT, 'meetings')
  const overlay = join(ROOT, 'sidecar', 'MeetingOverlay.exe')
  const systemAudio = join(ROOT, 'sidecar', 'SystemAudio.exe')

/** DSH ships ws and sherpa-onnx-node; a link: install has no node_modules of its own. */
const hostModules = (() => {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) candidates.push(join(process.env.DSH_INSTALL_DIR, 'node_modules'))
  candidates.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules'))
  candidates.push(join(dirname(process.execPath), 'resources', 'app', 'dsh', 'node_modules'))
  return candidates.find(dir => existsSync(join(dir, 'ws', 'package.json')))
})()
  mkdirSync(meetings, { recursive: true })

  let child = null
  let stopping = false

  const startEngine = () => {
    if (child) return
    if (!existsSync(enginePath)) {
      console.error('[dsh-meeting] engine entry missing:', enginePath)
      return
    }
    mkdirSync(models, { recursive: true })
    child = spawn(process.execPath, [
      enginePath,
      '--models', models,
      '--root', meetings,
      '--port', String(PORT),
      '--token', '',
      '--overlay', existsSync(overlay) ? overlay : '',
      '--system-audio', existsSync(systemAudio) ? systemAudio : '',
      ...(hostModules ? ['--host-modules', hostModules] : []),
    ], {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const writeLog = (line) => {
      console.log('[dsh-meeting]', line)
      try {
        appendFileSync(join(LOG_DIR, `engine-${dayStamp()}.log`), `${new Date().toISOString()} ${line}\n`)
      } catch {}
    }
    child.stdout.on('data', (data) => writeLog(data.toString().trim()))
    child.stderr.on('data', (data) => writeLog(data.toString().trim()))
    child.on('exit', (code) => {
      child = null
      if (!stopping) console.error(`[dsh-meeting] engine exited (${code}); see engine logs above`)
    })
  }

  startEngine()
  ctx.effect(() => () => {
    stopping = true
    child?.kill()
    child = null
  }, 'meeting: engine lifecycle')

  // —— Live translation: one caption per tick, every missing target in one call. ——
  let route = null
  let lastDir = null
  let busy = false
  const inFlight = new Set()
  const retries = new Map()
  let lastMaxSeq = 0
  let tickTimer = null
  const LANG_NAME = { zh: 'Simplified Chinese', ja: 'Japanese', en: 'English' }
  const LANG_TAG = { zh: '中', ja: '日', en: 'EN' }
  /** Only slower-than-usual calls keep a timing line; the rest stay quiet. */
  const SLOW_LLM_MS = 1500
  const log = (message) => {
    console.log('[dsh-meeting] ' + message)
    try {
      appendFileSync(join(LOG_DIR, `translate-${dayStamp()}.log`), `${new Date().toISOString()} ${message}\n`)
    } catch {}
  }

  let routes = []
  let routesPublished = false

  /** Publish the available provider/model catalogue to the engine so the page can offer a picker. */
  const publishRoutes = async () => {
    if (routesPublished) return
    const providers = ctx.llm.listProviders()
    log(`providers: ${providers.map(provider => provider.id).join(', ') || '(none)'}`)
    const found = []
    for (const provider of providers) {
      try {
        const models = await ctx.llm.listModels(provider.id)
        for (const model of models) {
          found.push({ provider: provider.id, model: model.id, name: model.name || model.id })
        }
      } catch (error) {
        log(`listModels(${provider.id}) failed: ${error.message}`)
      }
    }
    if (found.length === 0) return
    routes = found
    route = { provider: found[0].provider, model: found[0].model }
    try {
      await fetch(`http://127.0.0.1:${PORT}/llm/routes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ routes: found }),
      })
      routesPublished = true
      log(`published ${found.length} model routes`)
    } catch (error) {
      log(`publishing routes failed: ${error.message}`)
    }
  }

  const resolveRoute = async (preferred) => {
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
      const info = typeof ctx.llm.resolveModelInfo === 'function'
        ? await ctx.llm.resolveModelInfo(provider, model)
        : (await ctx.llm.listModels(provider)).find(item => item.id === model)
      const efforts = info && info.reasoning && Array.isArray(info.reasoning.efforts)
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

  const askJson = async (prompt, preferred, { effort = 'auto', label = '' } = {}) => {
    const picked = await resolveRoute(preferred)
    if (!picked) { log('no llm route available; translation skipped'); return null }
    const chosen = await effortFor(picked.provider, picked.model, effort)
    let out = ''
    let reasoningChars = 0
    let firstTextAt = 0
    let usage = null
    const startedAt = Date.now()
    for await (const chunk of ctx.llm.stream({
      provider: picked.provider,
      model: picked.model,
      ...(chosen ? { reasoningEffort: chosen } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    })) {
      if (chunk.type === 'text-delta') {
        if (firstTextAt === 0) firstTextAt = Date.now()
        out += chunk.text
      } else if (chunk.type === 'reasoning-delta') {
        reasoningChars += chunk.text.length
      } else if (chunk.type === 'usage') {
        usage = chunk.usage
      }
    }
    const finishedAt = Date.now()
    const total = finishedAt - startedAt
    // Keep the daily log quiet: a normal caption only records its completion.
    // The latency breakdown stays for slow or empty replies, and for the one
    // anomaly worth catching: an explicit "off" that still produced thinking.
    if (total >= SLOW_LLM_MS || !firstTextAt || (chosen === 'off' && reasoningChars > 0)) {
      log(`llm ${picked.provider}|${picked.model}${label ? ` ${label}` : ''} effort=${chosen ?? 'default'}`
        + ` ttft=${firstTextAt ? firstTextAt - startedAt : -1}ms gen=${firstTextAt ? finishedAt - firstTextAt : -1}ms`
        + ` total=${total}ms reasoning=${reasoningChars}ch chars=${out.length} out=${usage?.outputTokens ?? '?'}tok`)
    }
    const start = out.indexOf('{')
    const end = out.lastIndexOf('}')
    if (start < 0 || end <= start) { log(`translate: unparsable reply: ${out.slice(0, 160)}`); return null }
    try { return JSON.parse(out.slice(start, end + 1)) } catch { return null }
  }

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
          ...context.map(item => `- ${item.text}`),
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
    const lines = group.map(item => `[${item.caption.id}] (targets: ${item.missing.join(', ')}) ${item.caption.text}`)
    const prompt = [
      'Translate these meeting subtitles. Each line starts with the subtitle id and its target languages.',
      'Reply with ONLY a JSON object keyed by subtitle id; each value is an object with exactly those languages.',
      'No commentary. Keep names, numbers and product terms.',
      'These subtitles are live speech-recognition output and may contain homophone or segmentation errors.',
      'Translate the most plausible intended reading in context; if that is not clear, translate the text as written. Never add, omit or explain content, and never guess a name or a technical term.',
      '',
      ...lines,
    ].join('\n')
    const parsed = await askJson(prompt, preferred, { effort, label: `batch:${group.map(item => item.caption.id).join(',')}` })
    if (!parsed) return null
    const results = []
    for (const item of group) {
      const entry = parsed[item.caption.id]
      if (!entry || typeof entry !== 'object') continue
      const values = {}
      for (const lang of item.missing) {
        const value = entry[lang]
        if (typeof value === 'string' && value.trim()) values[lang] = value.trim()
      }
      if (Object.keys(values).length > 0) results.push({ caption: item.caption, values })
    }
    return results.length > 0 ? results : null
  }

  const postTranslations = async items => {
    await fetch(`http://127.0.0.1:${PORT}/translations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items }),
    })
  }

  const scheduleRetry = (caption, attempts) => {
    retries.set(caption.id, { attempts, nextAt: Date.now() + Math.min(30000, 2000 * Math.pow(2, attempts)) })
  }

  const translateOne = async (caption, missing, preferred, effort = 'off', context = []) => {
    const previous = retries.get(caption.id)?.attempts ?? 0
    try {
      const translated = await translateTargets(caption.text, missing, preferred, caption.id, effort, context)
      if (!translated) { scheduleRetry(caption, previous + 1); return false }
      retries.delete(caption.id)
      await postTranslations(Object.entries(translated).map(([lang, text]) => ({ id: caption.id, lang, text })))
      log(`translated ${caption.id} → ${Object.keys(translated).join(',')}`)
      return true
    } catch (error) {
      scheduleRetry(caption, previous + 1)
      log(`translation failed for ${caption.id}: ${error.message}`)
      return false
    }
  }

  const TRANSLATE_CONCURRENCY = 4
  const BACKFILL_BATCH = 4
  const BACKFILL_CHARS = 700

  const scheduleTick = (delay = 80) => {
    if (tickTimer) clearTimeout(tickTimer)
    tickTimer = setTimeout(() => {
      tickTimer = null
      if (busy) { scheduleTick(100); return }
      void translationTick()
    }, delay)
  }

  const translationTick = async () => {
    if (busy) return
    busy = true
    try {
      const state = await (await fetch(`http://127.0.0.1:${PORT}/state`)).json()
      const now = Date.now()
      if (state.dir !== lastDir) {
        lastDir = state.dir
        inFlight.clear()
        retries.clear()
        lastMaxSeq = 0
      }
      const targets = Array.isArray(state.translateTo) ? state.translateTo : []
      if (targets.length === 0) return
      const effort = state.translateEffort ?? 'off'
      const captions = state.captions ?? []
      const maxSeq = captions.length > 0 ? captions[captions.length - 1].seq : 0
      if (maxSeq > lastMaxSeq) lastMaxSeq = maxSeq
      // Context is a bounded slice of the captions still in /state: newest
      // first, never the caption itself, capped by characters.
      const contextCount = Math.max(0, Math.min(5, Number(state.translateContext ?? 0) || 0))
      const contextFor = caption => {
        if (contextCount === 0) return []
        const picked = []
        let chars = 0
        for (let index = captions.length - 1; index >= 0 && picked.length < contextCount; index--) {
          const item = captions[index]
          if (!item.text || item.seq >= caption.seq) continue
          if (picked.length > 0 && chars + item.text.length > 800) break
          picked.unshift(item)
          chars += item.text.length
        }
        return picked
      }

      const pending = []
      for (const caption of captions) {
        if (!caption.text || inFlight.has(caption.id)) continue
        const existing = caption.translations ?? {}
        const missing = targets.filter(lang => lang !== caption.lang && !existing[lang])
        if (missing.length === 0) continue
        const retry = retries.get(caption.id)
        if (retry && retry.attempts >= 3) continue
        if (retry && retry.nextAt > now) continue
        pending.push({ caption, missing, attempts: retry ? retry.attempts : 0 })
      }
      if (pending.length === 0) return

      if (state.status === 'recording') {
        const dispatch = item => {
          inFlight.add(item.caption.id)
          void translateOne(item.caption, item.missing, state.translateModel, effort, contextFor(item.caption)).finally(() => {
            inFlight.delete(item.caption.id)
            scheduleTick(0)
          })
        }
        const free = TRANSLATE_CONCURRENCY - inFlight.size
        const visibleRows = Math.max(2, Math.min(5, Number(state.overlayLines) || 3))
        const oldestVisible = maxSeq - visibleRows + 1
        const visible = pending.filter(item => item.caption.seq >= oldestVisible)
        // Captions still on screen fill every free slot immediately.
        if (free > 0 && visible.length > 0) {
          visible.sort((a, b) => (a.attempts - b.attempts) || (b.caption.seq - a.caption.seq))
          const take = Math.min(free, visible.length)
          for (let index = 0; index < take; index++) dispatch(visible[index])
          return
        }
        // Off-screen captions are deferred until the whole pool is idle, then one at a time.
        if (inFlight.size === 0 && pending.length > 0) {
          pending.sort((a, b) => (a.attempts - b.attempts) || (b.caption.seq - a.caption.seq))
          dispatch(pending[0])
        }
        return
      }

      if (inFlight.size > 0) return
      // Backfill: oldest first, a few subtitles per request.
      pending.sort((a, b) => a.caption.seq - b.caption.seq)
      const group = []
      let chars = 0
      for (const item of pending) {
        if (group.length >= BACKFILL_BATCH || chars + item.caption.text.length > BACKFILL_CHARS) break
        group.push(item)
        chars += item.caption.text.length
      }
      if (group.length === 0) return
      if (group.length === 1) {
        inFlight.add(group[0].caption.id)
        void translateOne(group[0].caption, group[0].missing, state.translateModel, effort, contextFor(group[0].caption)).finally(() => {
          inFlight.delete(group[0].caption.id)
          scheduleTick(0)
        })
        return
      }
      for (const item of group) inFlight.add(item.caption.id)
      void (async () => {
        try {
          const results = await translateBatch(group, state.translateModel, effort)
          if (results) {
            for (const result of results) retries.delete(result.caption.id)
            await postTranslations(results.flatMap(result => Object.entries(result.values).map(([lang, text]) => ({ id: result.caption.id, lang, text }))))
            log(`translated ${results.map(result => result.caption.id).join(',')} (backfill)`)
          } else {
            for (const item of group) await translateOne(item.caption, item.missing, state.translateModel, effort, contextFor(item.caption))
          }
        } finally {
          for (const item of group) inFlight.delete(item.caption.id)
          scheduleTick(0)
        }
      })()
    } catch (error) {
      log(`translation tick failed: ${error.message}`)
    } finally {
      busy = false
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
      setTimeout(connectEvents, 2000)
      return
    }
    eventSocket = socket
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(String(event.data))
        if (message && message.type === 'caption') scheduleTick()
      } catch {}
    })
    socket.addEventListener('error', () => {
      try { socket.close() } catch {}
    })
    socket.addEventListener('close', () => {
      if (eventSocket === socket) eventSocket = null
      if (!eventClosed) setTimeout(connectEvents, 2000)
    })
  }
  connectEvents()
  ctx.effect(() => () => {
    eventClosed = true
    try { eventSocket && eventSocket.close() } catch {}
  }, 'meeting: caption events')

  const timer = setInterval(() => { void translationTick() }, 2000)
  ctx.effect(() => () => {
    clearInterval(timer)
    if (tickTimer) clearTimeout(tickTimer)
  }, 'meeting: translation loop')
  const routesTimer = setInterval(() => { void publishRoutes() }, 5000)
  ctx.effect(() => () => clearInterval(routesTimer), 'meeting: model catalogue')
  const minutesTimer = setInterval(() => { void minutesTick() }, 4000)
  ctx.effect(() => () => clearInterval(minutesTimer), 'meeting: minutes loop')

  // —— Automatic minutes: once a meeting is finalized, summarize it and append the transcript. ——
  // Per meeting: attempts, backoff timestamp and whether minutes exist.
  const minutesState = new Map()
  const LANGUAGE_NAME = { zh: 'Simplified Chinese', ja: 'Japanese', en: 'English' }
  const SECTION = {
    zh: '## 全文转写',
    ja: '## 全文文字起こし',
    en: '## Full transcript',
  }

  const llmText = async (prompt, preferred, effortChoice = 'auto') => {
    const picked = await resolveRoute(preferred)
    if (!picked) return null
    const chosen = await effortFor(picked.provider, picked.model, effortChoice)
    let out = ''
    for await (const chunk of ctx.llm.stream({
      provider: picked.provider,
      model: picked.model,
      ...(chosen ? { reasoningEffort: chosen } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    })) {
      if (chunk.type === 'text-delta') out += chunk.text
    }
    return out.trim() || null
  }

  let lastMinutesRequest = 0

  const generateMinutes = async (dir, captions, settings) => {
    const lines = captions.map(caption => {
      const speaker = caption.speakerName
        ? ` ${caption.speakerName}:`
        : caption.speaker ? ` 发言人${caption.speaker}:` : ''
      return `[${caption.id} ${fmt(caption.t0)}]${speaker} ${caption.text}`
    })
    const counts = {}
    for (const caption of captions) counts[caption.lang] = (counts[caption.lang] ?? 0) + 1
    const dominant = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] ?? 'zh'
    const extraPrompt = String(settings.minutesPrompt ?? '').trim()
    const configured = String(settings.minutesLanguage ?? 'auto')
    const language = configured !== 'auto' && LANGUAGE_NAME[configured] ? configured : dominant
    const languageName = LANGUAGE_NAME[language] ?? LANGUAGE_NAME.zh

    const prompt = [
      'You write meeting minutes from a transcript.',
      'Transcript lines look like: [s0001 00:12] 发言人1: text',
      `Write the minutes in ${languageName}, as Markdown with exactly these sections:`,
      '# <short descriptive title>',
      '## <Summary> — bullets, every bullet ends with one or more [mm:ss](#s0001) links',
      '## <Decisions> — a Markdown table with the decision and its citation links',
      '## <Action items> — a Markdown table: task | owner | due | citation links',
      '## <Open questions> — bullets with citation links',
      'Rules: cite only segment ids that appear in the transcript; never invent ids or names;',
      'use "—" when an owner or due date was not stated; no sections other than the four above;',
      `write the four section headings in ${languageName} too`,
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
    const heading = SECTION[language] ?? SECTION.zh
    const transcript = captions.map(caption => {
      const speaker = caption.speakerName
        ? ` ${caption.speakerName}：`
        : caption.speaker ? ` 发言人${caption.speaker}：` : ' '
      return `<a id="${caption.id}"></a>[${fmt(caption.t0)}](#${caption.id})${speaker}${caption.text}`
    }).join('\n')
    writeFileSync(join(dir, 'minutes.md'), `${summary}\n\n${heading}\n\n${transcript}\n`)
    log(`minutes written for ${dir}`)
    return true
  }

  let minutesBusy = false

  const minutesTick = async () => {
    // A click that arrives while a run is in flight stays pending; the next tick picks it up.
    if (minutesBusy) return
    minutesBusy = true
    try {
      const state = await status()
      const request = Number(state.minutesRequest ?? 0)
      const manual = request > lastMinutesRequest
      // Do not consume a manual request until the engine is actually idle.
      if (state.status !== 'idle' || state.diarizing || state.refining) return

      const dir = manual ? (state.minutesRequestDir || state.dir) : state.dir
      if (!dir) return
      const settings = await (await fetch(`http://127.0.0.1:${PORT}/settings`)).json()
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
        const detail = await (await fetch(`http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(meetingId)}`)).json()
        if (Array.isArray(detail.captions) && detail.captions.length > 0) captions = detail.captions
      } catch {}
      if (captions.length < 2) {
        if (manual) await api('/minutes/generated', { dir })
        return
      }
      if (!manual) {
        const existing = await (await fetch(`http://127.0.0.1:${PORT}/minutes`)).json()
        if (existing.minutes && existing.minutes.trim()) { minutesDir = dir; return }
      }

      if (manual) { lastMinutesRequest = request; log(`manual minutes request for ${dir}`) }
      await api('/minutes/generating', { generating: true })
      let written = false
      try {
        written = await generateMinutes(dir, captions, settings)
      } finally {
        await api('/minutes/generating', { generating: false })
      }
      if (written) {
        record.done = true
        record.attempts = 0
        record.retryAt = 0
      } else if (manual) {
        log('manual minutes request failed')
      } else {
        record.attempts += 1
        record.retryAt = Date.now() + Math.min(30 * 60 * 1000, 30000 * Math.pow(2, record.attempts - 1))
        log(`auto minutes failed for ${dir} (attempt ${record.attempts}), retry in ${Math.round((record.retryAt - Date.now()) / 1000)}s`)
      }
      if (manual) await api('/minutes/generated', { dir })
    } catch (error) {
      log(`minutes tick failed: ${error.message}`)
    } finally {
      minutesBusy = false
    }
  }

  /** POST a lifecycle command to the engine. */
  const api = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) throw new Error(`engine ${path} failed: ${response.status}`)
    return response.json()
  }

  const status = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/state`)
      return await response.json()
    } catch {
      return { status: 'offline', captions: [], count: 0, dir: null }
    }
  }

  ctx.tools.register(defineTool({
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
      render: (_args, value) => [{ type: 'text', text: `meeting: ${value.status}, ${value.count} captions${value.dir ? `, ${value.dir}` : ''}` }],
    },
    async execute() {
      const state = await status()
      const result = { status: state.status, count: state.count ?? 0 }
      if (state.dir) result.dir = state.dir
      return result
    },
  }))

  ctx.tools.register(defineTool({
    name: 'meeting_transcript',
    description: 'Read the live meeting transcript, one line per caption, formatted as [segment_id mm:ss] 发言人N: text. Use it to write meeting minutes: create them next to the meeting directory as minutes.md with a summary section and a full transcript section, and link every summary bullet to its segment like [00:12:34](#s0012).',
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
          const detail = await (await fetch(`http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(targetId)}`)).json()
          if (Array.isArray(detail.captions)) captions = detail.captions
        } catch {}
      }
      const lines = captions.slice(-limit).map(caption => {
        const speaker = caption.speaker ? ` 发言人${caption.speaker}:` : ''
        return `[${caption.id} ${fmt(caption.t0)}]${speaker} ${caption.text}`
      })
      const result = { status: wanted ? 'idle' : state.status, transcript: lines.join('\n'), count: lines.length }
      if (targetId) result.dir = join(meetings, targetId)
      else if (state.dir) result.dir = state.dir
      return result
    },
  }))

  ctx.tools.register(defineTool({
    name: 'meeting_control',
    description: 'Start or stop meeting recording. Starting creates a new meeting directory and launches the caption overlay.',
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
      render: (_args, value) => [{ type: 'text', text: `meeting ${value.status}${value.dir ? ` (${value.dir})` : ''}` }],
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
  }))
}

function fmt(seconds) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
