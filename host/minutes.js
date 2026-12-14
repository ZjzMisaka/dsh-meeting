/**
 * Automatic minutes: once a meeting is finalized, summarize it. A manual request
 * from the page goes through the same path, with its own model and effort.
 */
import { writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { LANG_NAME } from './llm.js'
import { backoff } from './util.js'

/**
 * Timestamp used in every transcript line (`mm:ss`).
 *
 * @param {number} seconds
 * @returns {string}
 */
const fmt = seconds => {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * One transcript line: `[s0001 00:12] 麦克风发言人1: text`, or the speaker's own
 * name when the meeting has one. Shared by the minutes prompt and the transcript
 * tool so both describe a caption the same way.
 *
 * @param {{id: string, t0: number, text: string, source?: string, speaker?: number, speakerName?: string}} caption
 * @returns {string}
 */
export const formatCaption = caption => {
  const prefix = caption.source === 'mic' ? '麦克风' : caption.source === 'remote' ? '远程' : ''
  const speaker = caption.speakerName
    ? ` ${caption.speakerName}:`
    : caption.speaker
      ? ` ${prefix}发言人${caption.speaker}:`
      : ''
  return `[${caption.id} ${fmt(caption.t0)}]${speaker} ${caption.text}`
}

/**
 * @param {{client: *, llm: *, lifecycle: {disposed: boolean}, log: (message: string) => void,
 *          logThrottled: (key: string, message: string) => void, paths: {meetings: string}}} options
 */
export function createMinutes({ client, llm, lifecycle, log, logThrottled, paths }) {
  /**
   * The meeting id for a directory. A re-cut lives at `<id>/recut`, and the
   * detail endpoint understands that composite id; taking the basename would
   * read `recut` and silently fall back to the current meeting's captions.
   */
  const meetingIdFor = dir => {
    const rel = relative(paths.meetings, dir)
    if (!rel || rel.startsWith('..')) return String(dir).split(/[\\/]/).pop()
    return rel.split(sep).join('/')
  }
  /**
   * Minutes are one big call over the whole transcript, so they need a far
   * longer budget than a single subtitle translation.
   */
  const MINUTES_TIMEOUT_MS = Math.max(30000, Number(process.env.DSH_MEETING_MINUTES_TIMEOUT_MS) || 300000)

  /** Plain-text call with the minutes budget; `null` means an empty reply. */
  const llmText = (prompt, preferred, effort = 'auto', timeoutMs = MINUTES_TIMEOUT_MS) =>
    llm.streamText(prompt, preferred, { effort, timeoutMs })

  /** Per meeting: attempts, backoff timestamp and whether minutes exist. */
  const minutesState = new Map()
  /** Meetings worth remembering; the coldest are evicted once there are more. */
  const MINUTES_STATE_LIMIT = 50
  let lastMinutesRequest = 0
  let minutesBusy = false

  /**
   * The record for `dir`, created fresh for a meeting never seen before and moved to
   * the most-recently-used end. Keyed by meeting directory, so one meeting can never
   * inherit another's attempts or retry timestamp.
   */
  const touchMinutesRecord = dir => {
    const record = minutesState.get(dir) ?? { attempts: 0, retryAt: 0, done: false }
    // Re-insert so the Map's insertion order stays least-recently-used first.
    if (minutesState.has(dir)) minutesState.delete(dir)
    minutesState.set(dir, record)
    while (minutesState.size > MINUTES_STATE_LIMIT) minutesState.delete(minutesState.keys().next().value)
    return record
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
      'Transcript lines look like: [s0001 00:12] 麦克风发言人1: text or [s0002 00:15] 远程发言人1: text',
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
      '麦克风发言人N is on the microphone track; 远程发言人N is on the computer-audio track.',
      'These prefixes are separate speaker namespaces: 麦克风发言人1 and 远程发言人1 need not be the same person.',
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

  const minutesTick = async () => {
    // A click that arrives while a run is in flight stays pending; the next tick picks it up.
    if (lifecycle.disposed || minutesBusy) return
    minutesBusy = true
    try {
      const state = await client.status()
      const request = Number(state.minutesRequest ?? 0)
      // The engine sets minutesRequestDir only for a manual request, so its
      // presence is the target signal; the counter alone can reset when the
      // engine restarts without the host.
      const manual = Boolean(state.minutesRequestDir) || request > lastMinutesRequest
      // Do not consume a manual request until the engine is actually idle.
      if (state.status !== 'idle' || state.diarizing || state.refining) return

      const dir = manual ? state.minutesRequestDir : state.dir
      if (!dir) {
        // A manual request must name its target. Falling back to state.dir here
        // would silently write the current meeting's minutes when a re-cut's
        // directory is gone, which is exactly the wrong file.
        if (manual) {
          lastMinutesRequest = request
          await client.api('/minutes/generated', { error: 'no-target' })
        }
        return
      }
      const settings = await client.getJson('/settings')
      if (!manual && settings.autoMinutes === false) return
      const record = touchMinutesRecord(dir)
      if (!manual) {
        if (record.done) return
        if (record.attempts >= 5) return
        if (record.attempts > 0 && Date.now() < record.retryAt) return
      }

      // /state only carries the newest 300 captions; read the meeting from disk for the full text.
      let captions = state.captions ?? []
      const meetingId = meetingIdFor(dir)
      try {
        const detail = await client.getJson(`/meetings/${encodeURIComponent(meetingId)}`)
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
          await client.api('/minutes/generated', { dir })
        }
        return
      }
      if (!manual) {
        const existing = await client.getJson('/minutes')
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
      await client.api('/minutes/generating', { generating: true })
      let written = false
      let failure = ''
      try {
        written = await generateMinutes(dir, captions, settings)
        if (!written) failure = 'the model returned nothing'
      } catch (error) {
        failure = String(error && error.message ? error.message : error)
      } finally {
        await client.api('/minutes/generating', { generating: false })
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
      if (manual) await client.api('/minutes/generated', { dir, ...(failure ? { error: failure } : {}) })
    } catch (error) {
      logThrottled('minutes-tick', `minutes tick failed: ${error.message}`)
    } finally {
      minutesBusy = false
    }
  }

  let timer = null

  const start = () => {
    timer = setInterval(() => {
      void minutesTick()
    }, 4000)
  }

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { start, stop, generateMinutes, minutesTick }
}
