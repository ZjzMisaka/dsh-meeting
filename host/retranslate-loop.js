/**
 * Manual retranslation: a separate, deliberate pass over a finished meeting.
 *
 * It gets its own model and effort (a thinking model is allowed here), and batches
 * sized by the token budget instead of by line count, because a finished meeting can
 * afford one long request per many subtitles. The engine owns the job; this half
 * only builds prompts and posts the results.
 */
import { isCjkChar } from '../lib/cjk.js'
import { LANG_NAME } from './llm.js'

const RETRANSLATE_FETCH_LIMIT = 200
const RETRANSLATE_TICK_MS = 1200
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

/**
 * Rough token cost of one string: a CJK character is about a token, Latin
 * script is a few characters per token. It only has to err in a safe
 * direction, since a batch that does not fit is split and retried. The CJK
 * definition is shared with the engine's transcript filter, so the two cannot
 * disagree about what counts.
 */
const estimateTokens = text => {
  let tokens = 0
  for (const char of String(text ?? '')) tokens += isCjkChar(char) ? 1 : 0.3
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

/**
 * @param {{client: *, llm: *, lifecycle: {disposed: boolean}, log: (message: string) => void,
 *          logThrottled: (key: string, message: string) => void}} options
 */
export function createRetranslateLoop({ client, llm, lifecycle, log, logThrottled }) {
  /** One batch may be a long thinking call; the live 30s budget is far too short. */
  const RETRANSLATE_TIMEOUT_MS = Math.max(30000, Number(process.env.DSH_MEETING_RETRANSLATE_TIMEOUT_MS) || 300000)
  let retranslateBusy = false
  /** Model calls and wall-clock left to the running tick. */
  let retranslateCallsLeft = 0
  let retranslateDeadline = 0
  /** No-progress rounds, kept across ticks so a job that never advances is stopped. */
  let retranslateStall = { key: '', stalled: 0, progress: -1 }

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
    const parsed = await llm.askJson(retranslatePrompt(items), job.model, {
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

  const reportRetranslateFailures = async (entries, job) => {
    if (entries.length === 0) return
    try {
      await client.retranslateRequest('/translate/retranslate/progress', { jobId: job.jobId, failed: entries })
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
        await reportRetranslateFailures(
          items.map(item => ({ id: item.id, reason: 'no translation in the reply' })),
          job,
        )
        return
      }
      const half = Math.ceil(items.length / 2)
      await runRetranslateBatch(items.slice(0, half), job, depth + 1)
      await runRetranslateBatch(items.slice(half), job, depth + 1)
      return
    }
    await client.retranslateRequest('/translate/retranslate/results', { jobId: job.jobId, items: entries })
    const answered = new Set(entries.map(entry => entry.id))
    const rest = items.filter(item => !answered.has(item.id))
    if (rest.length > 0) await runRetranslateBatch(rest, job, depth + 1)
  }

  /**
   * Work through an engine-side retranslation job in budgeted batches until it
   * is finished, canceled, out of tick budget, or stops making progress.
   */
  const retranslateTick = async () => {
    if (lifecycle.disposed || retranslateBusy || client.retranslateMissing) return
    retranslateBusy = true
    retranslateCallsLeft = RETRANSLATE_CALLS_PER_TICK
    retranslateDeadline = Date.now() + RETRANSLATE_TICK_BUDGET_MS
    try {
      for (;;) {
        const queue = await client.retranslateRequest(`/translate/retranslate/queue?limit=${RETRANSLATE_FETCH_LIMIT}`)
        if (!queue) return
        if (!queue.active) {
          retranslateStall = { key: '', stalled: 0, progress: -1 }
          return
        }
        if (queue.items.length === 0) {
          await client
            .retranslateRequest('/translate/retranslate/finish', { jobId: queue.jobId })
            .catch(error => logThrottled('retranslate-finish', `retranslate finish failed: ${error.message}`))
          retranslateStall = { key: '', stalled: 0, progress: -1 }
          return
        }
        if (retranslateCallsLeft <= 0 || Date.now() > retranslateDeadline) return
        const key = String(queue.jobId ?? '')
        if (retranslateStall.key !== key) retranslateStall = { key, stalled: 0, progress: -1 }
        const progress = Number(queue.done ?? 0) + Number(queue.failed ?? 0)
        if (progress <= retranslateStall.progress) {
          retranslateStall.stalled += 1
          if (retranslateStall.stalled >= RETRANSLATE_STALL_ROUNDS) {
            // Stop the job instead of leaving the page on a progress line that
            // will never move again.
            log(`retranslate of ${queue.meetingId} stalled at ${queue.done}/${queue.total}; canceling`)
            await client
              .retranslateRequest('/translate/retranslate/cancel', {
                jobId: queue.jobId,
                reason: 'translator made no progress',
              })
              .catch(error => logThrottled('retranslate-cancel', `retranslate cancel failed: ${error.message}`))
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

  let timer = null

  const start = () => {
    timer = setInterval(() => {
      void retranslateTick()
    }, RETRANSLATE_TICK_MS)
  }

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { start, stop }
}
