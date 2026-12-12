/**
 * Model selection and streaming, shared by the translation loops and the minutes
 * writer: which provider/model a request goes to, which reasoning effort it may
 * use, and one bounded streaming call.
 */
import { TIMED_OUT, withDeadline } from './engine-client.js'

/** Display names for every language a caption can be translated into. */
export const LANG_NAME = { zh: 'Simplified Chinese', ja: 'Japanese', en: 'English' }

/** Accepts the async iterable `ctx.llm.stream` returns, or a sync one. */
const openIterator = source => {
  if (source && typeof source[Symbol.asyncIterator] === 'function') return source[Symbol.asyncIterator]()
  if (source && typeof source[Symbol.iterator] === 'function') return source[Symbol.iterator]()
  throw new Error('llm.stream did not return an iterable')
}

/**
 * @param {{ctx: *, client: *, lifecycle: {disposed: boolean}, log: (message: string) => void,
 *          logThrottled: (key: string, message: string) => void}} options
 */
export function createLlm({ ctx, client, lifecycle, log, logThrottled }) {
  let route = null
  let routes = []
  let routesPublished = false
  /** Only slower-than-usual calls keep a timing line; the rest stay quiet. */
  const SLOW_LLM_MS = 1500
  /** Upper bound for one model call; `ctx.llm.stream` has no timeout of its own. */
  const LLM_TIMEOUT_MS = Math.max(2000, Number(process.env.DSH_MEETING_TRANSLATE_TIMEOUT_MS) || 30000)

  /** Publish the provider/model catalogue to the engine so the page can offer a picker. */
  const publishRoutes = async () => {
    if (routesPublished || lifecycle.disposed) return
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
      pruneEffortCaches()
      // The page only needs this to arrive; `timeoutMs: 0` keeps the call unbounded,
      // as it always was, because a slow catalogue must not mark it published twice.
      await client.request('/llm/routes', { method: 'POST', body: { routes: found }, timeoutMs: 0 })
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
   * Drop per-model caches for routes the catalogue no longer offers. `routes` is the
   * only catalogue the host knows, so a model that vanished from it must not keep an
   * effort list (or a "not offered" warning) alive for the rest of the session.
   */
  const pruneEffortCaches = () => {
    if (routes.length === 0) return
    const live = new Set(routes.map(item => `${item.provider}|${item.model}`))
    for (const key of routeEfforts.keys()) if (!live.has(key)) routeEfforts.delete(key)
    for (const key of effortWarned) {
      // Warned keys are `provider|model|choice`; the last segment is the effort.
      if (!live.has(key.slice(0, key.lastIndexOf('|')))) effortWarned.delete(key)
    }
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

  let routesTimer = null

  /**
   * The publish latch exists so the catalogue — listing every provider and model
   * through DSH, then posting the result to the engine — runs once instead of every
   * 5 seconds. A restarted engine knows nothing about that catalogue, so the
   * supervisor clears the latch and the next tick publishes it again. `routes` and
   * `route` are deliberately kept: a translation already in flight keeps its model
   * while the fresh catalogue is on its way.
   */
  const resetRoutes = () => {
    routesPublished = false
  }

  /** Refresh the catalogue until it is published; the page's picker depends on it. */
  const start = () => {
    routesTimer = setInterval(() => {
      void publishRoutes()
      // `publishRoutes` latches after the first success, so this sweep is what keeps
      // the effort caches tied to the catalogue on a long-lived session.
      pruneEffortCaches()
    }, 5000)
  }

  const stop = () => {
    if (routesTimer) clearInterval(routesTimer)
    routesTimer = null
  }

  return { resolveRoute, effortFor, streamText, askJson, publishRoutes, resetRoutes, start, stop }
}
