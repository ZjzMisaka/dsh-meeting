/**
 * Live translation and AI correction: read the engine's pending queue, ask the
 * model for missing languages or a revised subtitle (both in one call when
 * possible), and report captions this half stops retrying.
 *
 * The engine owns the queue — every caption of the meeting, the configured targets
 * and the languages still missing. This module only decides which lines to send
 * now, how many attempts each gets, and when a caption is given up on.
 */
import { LANG_NAME } from './llm.js'
import { buildCorrectionPrompt, parseCorrectionReply } from './ai-correct.js'
import { backoff } from './util.js'
import { ENGINE_HOST } from '../lib/contracts.js'

/** Attempts allowed per caption before it is reported as failed. */
const MAX_ATTEMPTS = 3
const TRANSLATE_CONCURRENCY = 4
const BACKFILL_BATCH = 4
const BACKFILL_CHARS = 700
const QUEUE_LIMIT = 64
const QUEUE_NEWEST = 8

/**
 * @param {{port: number, token?: string, client: *, llm: *, lifecycle: {disposed: boolean},
 *          log: (message: string) => void, logThrottled: (key: string, message: string) => void}} options
 */
export function createTranslateLoop({ port, token = '', client, llm, lifecycle, log, logThrottled }) {
  let lastDir = null
  let lastStatus = null
  let lastTargets = ''
  let lastRetry = 0
  let translateBusy = false
  let translateBatchBusy = false
  let lastAiSignature = ''
  const inFlight = new Map()
  /** Bumped on a meeting change; late completions from an older tick are ignored. */
  let queueGeneration = 0
  /** Attempts per caption, cleared when a new phase or a new target set starts. */
  const retries = new Map()
  /** Captions this half stopped retrying; reported to the engine for the page. */
  const failed = new Map()
  /** Correction has its own small retry budget; a failed one never hides raw. */
  const correctionRetries = new Map()
  const correctionFailed = new Set()
  /** Tokens for AI revisions currently in flight; minutes waits for these before freezing evidence. */
  const correcting = new Set()
  let tickTimer = null
  let progressTimer = null
  let reportedProgress = ''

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
    const parsed = await llm.askJson(prompt, preferred, { effort, label })
    if (!parsed) return null
    const result = {}
    for (const lang of targets) {
      const value = parsed[lang]
      if (typeof value === 'string' && value.trim()) result[lang] = value.trim()
    }
    return Object.keys(result).length > 0 ? result : null
  }

  /** Ask once for a revised subtitle and, when targets are present, its translations. */
  const reviseSubtitle = async (item, targets, queue) => {
    const rawText = item.rawText ?? item.text
    const prompt = buildCorrectionPrompt({
      text: rawText,
      targets,
      context: item.context ?? [],
      instructions: queue.aiCorrectPrompt ?? '',
      lang: item.lang ?? '',
    })
    const parsed = await llm.askJson(prompt, queue.aiCorrectModel ?? 'auto', {
      effort: queue.aiCorrectEffort ?? 'off',
      label: item.id,
    })
    return parseCorrectionReply(parsed, rawText, targets)
  }

  const postAiCorrection = async payload => {
    const response = await client.request('/ai/corrections', { method: 'POST', body: payload, timeoutMs: 15000 })
    if (!response.ok) throw new Error(`engine rejected AI correction (${response.status})`)
    return response.json().catch(() => ({}))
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
    const parsed = await llm.askJson(prompt, preferred, {
      effort,
      label: `batch:${group.map(item => item.id).join(',')}`,
    })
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

  const postTranslations = async (items, dir) => {
    const response = await client.request('/translations', {
      method: 'POST',
      body: { dir, items },
      timeoutMs: 15000,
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
    return { applied, ids, stale: value.stale === true }
  }

  const reportProgress = (delay = 150) => {
    if (lifecycle.disposed || progressTimer) return
    progressTimer = setTimeout(() => {
      progressTimer = null
      const payload = { dir: lastDir, failed: [...failed.values()] }
      const signature = JSON.stringify(payload)
      if (signature === reportedProgress) return
      reportedProgress = signature
      // The page shows this list; a lost push is retried by the next state change,
      // but an endpoint that keeps failing must still leave one line behind.
      void client
        .api('/translate/progress', payload)
        .catch(error => logThrottled('translate-progress', `progress push failed: ${error.message}`))
    }, delay)
  }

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

  /** Back off a failed AI revision; after the budget, raw stays and translation can proceed. */
  const noteCorrectionFailure = (item, reason) => {
    const attempts = (correctionRetries.get(item.id)?.attempts ?? 0) + 1
    if (attempts < MAX_ATTEMPTS) {
      correctionRetries.set(item.id, {
        attempts,
        nextAt: Date.now() + backoff(attempts, { base: 4000, cap: 30000 }),
      })
      return
    }
    correctionRetries.delete(item.id)
    correctionFailed.add(item.id)
    log(`giving up on AI correction for ${item.id} after ${attempts} attempts: ${reason}`)
  }

  const resetCorrectionState = why => {
    if (correctionRetries.size === 0 && correctionFailed.size === 0) return
    correctionRetries.clear()
    correctionFailed.clear()
    log(`AI correction retry budget reset (${why})`)
  }

  const correctOne = async (item, queue, targets, generation) => {
    const signature = queue.aiSignature ?? ''
    try {
      const result = await reviseSubtitle(item, targets, queue)
      if (generation !== queueGeneration) return false
      if (!result) {
        if (signature === lastAiSignature) noteCorrectionFailure(item, 'no revised subtitle in the reply')
        return false
      }
      const stored = await postAiCorrection({
        dir: queue.dir,
        signature,
        model: queue.aiCorrectModel ?? 'auto',
        items: [
          {
            id: item.id,
            baseText: item.rawText ?? item.text,
            baseAiRevision: Number(item.aiRev ?? 0),
            text: result.text,
            translations: result.translations,
          },
        ],
      })
      if (generation !== queueGeneration) return false
      if (signature !== lastAiSignature) return false
      if (!Array.isArray(stored.ids) || !stored.ids.includes(item.id)) {
        noteCorrectionFailure(item, 'the engine did not store it')
        return false
      }
      correctionRetries.delete(item.id)
      correctionFailed.delete(item.id)
      noteSuccess(item.id)
      log(
        `AI corrected ${item.id}${result.text === (item.rawText ?? item.text) ? ' (unchanged)' : ''}` +
          (Object.keys(result.translations).length > 0
            ? ` + translated ${Object.keys(result.translations).join(',')}`
            : ''),
      )
      return true
    } catch (error) {
      if (generation === queueGeneration && signature === lastAiSignature) {
        noteCorrectionFailure(item, error.message)
      }
      log(`AI correction failed for ${item.id}: ${error.message}`)
      return false
    }
  }

  const translateOne = async (item, queue, generation) => {
    try {
      const translated = await translateTargets(
        item.text,
        item.missing,
        queue.translateModel,
        item.id,
        queue.translateEffort ?? 'off',
        item.context ?? [],
      )
      if (generation !== queueGeneration) return false
      if (!translated) {
        noteFailure(item, 'no translation in the reply')
        return false
      }
      const stored = await postTranslations(
        Object.entries(translated).map(([lang, text]) => ({
          id: item.id,
          lang,
          text,
          baseText: item.text,
          aiRevision: Number(item.aiRev ?? 0),
        })),
        queue.dir,
      )
      if (generation !== queueGeneration) return false
      if (stored.stale && stored.applied === 0) return false
      if (stored.applied === 0) {
        noteFailure(item, 'the engine did not store it')
        return false
      }
      noteSuccess(item.id)
      log(`translated ${item.id} → ${Object.keys(translated).join(',')}`)
      return true
    } catch (error) {
      log(`translation failed for ${item.id}: ${error.message}`)
      if (generation === queueGeneration) noteFailure(item, error.message)
      return false
    }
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

  /**
   * Drop budget entries for captions the engine no longer lists. The queue is the
   * only source of truth for what is still pending, so an entry for a caption that
   * left it can never be retried and would otherwise live for the whole session.
   */
  const pruneRetryState = captions => {
    if (captions.length === 0) return
    const live = new Set()
    for (const item of captions) if (item && typeof item.id === 'string') live.add(item.id)
    for (const id of retries.keys()) if (!live.has(id)) retries.delete(id)
    let dropped = false
    for (const id of failed.keys()) {
      if (live.has(id)) continue
      failed.delete(id)
      dropped = true
    }
    // The page renders the list this half pushes, so a pruned entry has to disappear
    // from it too; otherwise the page keeps a failure the host has forgotten.
    if (dropped) reportProgress()
  }

  const scheduleTick = (delay = 80) => {
    // A translation that finishes while the plugin unloads still lands here; without
    // this guard it would re-arm a timer the disposer has already cleared.
    if (lifecycle.disposed) return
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
    if (lifecycle.disposed || translateBusy) return
    translateBusy = true
    try {
      const queue = await client.fetchQueue(QUEUE_LIMIT, QUEUE_NEWEST)
      const now = Date.now()
      const retry = Number(queue.retry ?? 0)
      const targets = Array.isArray(queue.targets) ? queue.targets : []
      const signature = targets.join(',')
      const aiSignature = typeof queue.aiSignature === 'string' ? queue.aiSignature : ''
      const correctionEnabled = queue.aiCorrect === true
      if (queue.dir !== lastDir) {
        queueGeneration += 1
        lastDir = queue.dir ?? null
        lastStatus = queue.status ?? null
        lastTargets = signature
        lastAiSignature = aiSignature
        lastRetry = retry
        inFlight.clear()
        retries.clear()
        failed.clear()
        correctionRetries.clear()
        correctionFailed.clear()
        correcting.clear()
        reportedProgress = ''
        log(
          `translation attached to ${String(lastDir ?? '(no meeting)')
            .split(/[\\/]/)
            .pop()}`,
        )
        reportProgress()
      }
      const generation = queueGeneration
      if (retry !== lastRetry) {
        lastRetry = retry
        resetAttempts('manual retry')
      }
      if (signature !== lastTargets) {
        lastTargets = signature
        resetAttempts('targets changed')
      }
      if (aiSignature !== lastAiSignature) {
        lastAiSignature = aiSignature
        resetCorrectionState('AI correction settings changed')
      }
      const phase = queue.status ?? null
      if (lastStatus === 'recording' && phase !== 'recording') resetAttempts('meeting ended')
      lastStatus = phase
      if (targets.length === 0 && !correctionEnabled) return
      // The engine decides when automatic translation is allowed at all: while a
      // meeting is recorded, and after it ends only inside a bounded window. A
      // restored or already-translated meeting answers `off`, so opening one never
      // spends tokens; an older engine sends no mode and keeps its old behaviour.
      if (queue.mode === 'off') return

      const visibleRows = Math.max(2, Math.min(5, Number(queue.overlayLines) || 3))
      const maxSeq = Number(queue.maxSeq ?? 0)
      // The queue is the only list of live captions: anything that dropped out of it
      // can no longer be retried, so its budget entry must not outlive it.
      const captions = Array.isArray(queue.captions) ? queue.captions : []
      pruneRetryState(captions)
      const pending = []
      for (const item of captions) {
        if (!item || typeof item.id !== 'string' || !item.text) continue
        if (inFlight.has(item.id)) continue
        const needsCorrection = phase === 'recording' && item.correct === true && !correctionFailed.has(item.id)
        const needsTranslation = Array.isArray(item.missing) && item.missing.length > 0 && !failed.has(item.id)
        if (!needsCorrection && !needsTranslation) continue
        const correctionBackoff = correctionRetries.get(item.id)
        if (needsCorrection && correctionBackoff && correctionBackoff.nextAt > now) continue
        const translationBackoff = retries.get(item.id)
        if (!needsCorrection && needsTranslation && translationBackoff && translationBackoff.nextAt > now) continue
        pending.push(item)
      }
      if (pending.length === 0) return

      if (phase === 'recording') {
        const dispatch = item => {
          const token = { id: item.id, generation }
          inFlight.set(item.id, token)
          const correctionDue = item.correct === true && !correctionFailed.has(item.id)
          const requested = correctionDue ? (item.refresh ?? item.missing) : item.missing
          const translationTargets = Array.isArray(requested)
            ? requested.filter(lang => !(failed.get(item.id)?.langs ?? []).includes(lang))
            : []
          const revision = correctionDue
            ? correctOne(item, queue, translationTargets, generation)
            : translateOne(item, queue, generation)
          const correctionToken = correctionDue ? { id: item.id, generation } : null
          if (correctionToken) correcting.add(correctionToken)
          void revision.finally(() => {
            if (inFlight.get(item.id) === token) inFlight.delete(item.id)
            if (correctionToken) correcting.delete(correctionToken)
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
        const token = { id: item.id, generation }
        inFlight.set(item.id, token)
        void translateOne(item, queue, generation).finally(() => {
          if (inFlight.get(item.id) === token) inFlight.delete(item.id)
          scheduleTick(0)
        })
        return
      }
      translateBatchBusy = true
      const tokens = group.map(item => ({ id: item.id, generation }))
      for (const token of tokens) inFlight.set(token.id, token)
      void (async () => {
        try {
          const results = await translateBatch(group, queue.translateModel, queue.translateEffort)
          if (generation !== queueGeneration) return
          if (!results) {
            for (const item of group) {
              if (generation !== queueGeneration) break
              await translateOne(item, queue, generation)
            }
            return
          }
          const byId = new Map(group.map(item => [item.id, item]))
          const items = results.flatMap(result =>
            Object.entries(result.values).map(([lang, text]) => {
              const item = byId.get(result.id)
              return {
                id: result.id,
                lang,
                text,
                baseText: item?.text,
                aiRevision: Number(item?.aiRev ?? 0),
              }
            }),
          )
          const stored = await postTranslations(items, queue.dir)
          if (generation !== queueGeneration) return
          const kept = results.filter(result => stored.ids.has(result.id))
          if (kept.length === 0) {
            if (stored.stale) return
            throw new Error('the engine stored none of the batch')
          }
          for (const result of kept) noteSuccess(result.id)
          for (const result of results) {
            const item = byId.get(result.id)
            if (!item || stored.ids.has(result.id) || stored.stale) continue
            noteFailure(item, 'the engine did not store it')
          }
          log(`translated ${kept.map(result => result.id).join(',')} (backfill)`)
        } catch (error) {
          log(`translation batch failed: ${error.message}`)
          if (generation === queueGeneration) {
            for (const item of group) if (!failed.has(item.id)) noteFailure(item, error.message)
          }
        } finally {
          for (const token of tokens) {
            if (inFlight.get(token.id) === token) inFlight.delete(token.id)
          }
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
      socket = new SocketImpl(`ws://${ENGINE_HOST}:${port}/ingest${token ? `?token=${encodeURIComponent(token)}` : ''}`)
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
        // Provisional ASR lines are display-only. Translation and AI correction
        // stay keyed to final captions from the engine's finished transcript.
        if (message && message.type === 'caption' && message.partial !== true) scheduleTick()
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

  let timer = null

  /** Open the caption stream and start the poll that keeps translation moving. */
  const start = () => {
    connectEvents()
    timer = setInterval(() => {
      void translationTick()
    }, 2000)
  }

  const stopEvents = () => {
    eventClosed = true
    try {
      eventSocket && eventSocket.close()
    } catch {
      // Best-effort close during unload; the socket may already be gone.
    }
  }

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
    if (tickTimer) clearTimeout(tickTimer)
    if (progressTimer) clearTimeout(progressTimer)
  }

  return { start, stop, stopEvents, isCorrecting: () => correcting.size > 0 }
}
