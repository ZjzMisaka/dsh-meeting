/**
 * Translation and live AI correction: the automatic queue the host drains, the
 * per-meeting display sidecars, and the manual retranslation job.
 *
 * A job keeps its own copy of the captions, so it can run while the page looks
 * at another meeting; a new recording cancels it outright.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  aiSettingsSignature,
  applyAiCorrections,
  diffText,
  normalizeRevisedText,
  saveAiCorrections,
} from './lib/ai-correction.js'
import { BACKFILL_WINDOW_MS, autoMode, autoMissing, epochsFor } from './lib/translate-gate.js'
import {
  MEETING_FILES,
  meetingIdOf,
  readMeetingCaptions,
  validatedMeetingDir,
  withLiveCaptions,
} from './meeting-files.js'
import { normalizeBudget, normalizeContext, normalizeTargets } from './settings-store.js'
import { writeFileAtomic } from './lib/atomic-file.js'

/** Targets one caption still needs; a caption without text is never translatable. */
export function missingTargets(caption, targets) {
  if (!caption || !caption.text) return []
  const existing = caption.translations ?? {}
  return targets.filter(lang => lang !== caption.lang && !existing[lang])
}

/** The bounded slice of preceding captions the translator sends as context. */
export function translationContext(captions, caption, count) {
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

/** The one writer of a meeting's translations.json, live meeting or not. */
export function saveTranslations(dir, captions) {
  if (!dir) return
  let map = {}
  try {
    const previous = JSON.parse(readFileSync(join(dir, MEETING_FILES.translations), 'utf8'))
    if (previous && typeof previous === 'object' && !Array.isArray(previous)) map = previous
  } catch {
    /* first translation */
  }
  for (const caption of captions) {
    if (caption.translations && Object.keys(caption.translations).length > 0) map[caption.id] = caption.translations
  }
  writeFileAtomic(join(dir, MEETING_FILES.translations), JSON.stringify(map, null, 2))
}

/** Merge translations.json back into the given captions. */
export function applyTranslations(dir, captions) {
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

/**
 * Build the translation service for one runtime.
 *
 * @param {object} runtime
 */
export function createTranslate(runtime) {
  const service = {}
  let retryToken = 0
  let translateProgress = null
  let backfillUntil = null
  let translationRev = 0
  let retranslateJob = null
  let retranslateRevision = 0
  /** Captions spoken before correction was switched on are left alone. */
  let aiSince = runtime.settings.aiCorrect === true ? 0 : Infinity

  /** Advance the token watched by the host, clearing the previous failure list. */
  service.retry = () => {
    retryToken += 1
    translateProgress = null
    return retryToken
  }
  /** Store the latest automatic-translation failure summary for the current page. */
  service.recordProgress = ({ dir, failed = [] }) => {
    translateProgress = { dir, failed, at: Date.now() }
    return failed.length
  }
  /** Open the bounded automatic backfill window when a meeting with captions stops. */
  service.markStopped = hasCaptions => {
    backfillUntil = hasCaptions ? Date.now() + BACKFILL_WINDOW_MS : null
  }
  /** Reset live-meeting translation state and cancel a manual job for the previous meeting. */
  service.resetForNewMeeting = () => {
    translationRev = 0
    translateProgress = null
    backfillUntil = null
    if (retranslateJob?.active) service.cancel('a new meeting started')
  }
  /** The revision shown by the caption polling endpoint. */
  service.translationRevision = () => translationRev
  /** Advance the revision and mark the captions whose translations changed. */
  service.recordLiveTranslation = touched => {
    translationRev += 1
    for (const caption of touched) caption.trRev = translationRev
    return translationRev
  }
  /** Whether a manual retranslation is currently running. */
  service.isRetranslating = () => retranslateJob?.active === true
  /** Directory of the current or last manual retranslation, for delete protection. */
  service.retranslateDirectory = () => retranslateJob?.dir ?? null

  /**
   * When each target language was turned on. A line spoken before that never gets
   * the language automatically, which is what keeps "add a language in settings"
   * from turning a finished meeting into a backfill job.
   */
  service.epoch = epochsFor([], runtime.settings.translateTo, new Map(), Date.now())

  /** Advance the epochs after a settings change; a new target or switch starts now. */
  service.retarget = (previousTargets, previousAiCorrect = runtime.settings.aiCorrect) => {
    service.epoch = epochsFor(previousTargets, runtime.settings.translateTo, service.epoch, Date.now())
    if (previousAiCorrect !== true && runtime.settings.aiCorrect === true) aiSince = Date.now()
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
  service.view = () => {
    const { state, settings } = runtime
    const targets = Array.isArray(settings.translateTo) ? settings.translateTo : []
    const progress = translateProgress && translateProgress.dir === state.dir ? translateProgress : null
    const failedById = new Map((progress?.failed ?? []).map(item => [item.id, item]))
    const mode = autoMode({ status: state.status, backfillUntil, now: Date.now() })
    let missing = 0
    let pending = 0
    let waiting = 0
    const failed = []
    if (state.dir && targets.length > 0) {
      for (const caption of state.captions) {
        if (missingTargets(caption, targets).length === 0) continue
        missing++
        if (mode === 'off') continue
        if (autoMissing(caption, targets, service.epoch).length === 0) continue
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
      backfillUntil: backfillUntil ?? null,
      pending,
      waiting,
      missing,
      failed: failed.length,
      failedItems: failed.slice(0, 20),
      retry: retryToken,
    }
  }

  /** The `/translate/queue` body: the automatic work the host may pull right now. */
  service.autoQueue = (url, caps) => {
    const { state, settings } = runtime
    const limit = runtime.paginationLimit(url, caps)
    const newest = Math.max(1, Math.min(40, Number(url.searchParams.get('newest') ?? 8) || 8))
    const targets = Array.isArray(settings.translateTo) ? settings.translateTo : []
    const contextCount = normalizeContext(settings.translateContext, 2)
    const aiEnabled = settings.aiCorrect === true
    const aiSignature = aiSettingsSignature(settings)
    const view = service.view()
    const captions = state.captions
    const pending = []
    // `off` is the whole point of the gate: a finished meeting outside its
    // window, or one restored from disk, hands the host nothing to translate.
    if (view.mode !== 'off') {
      for (const caption of captions) {
        const missing = autoMissing(caption, targets, service.epoch)
        // AI correction is a live-display feature. It starts when the switch was
        // turned on and never runs over an already saved meeting by itself.
        const correct = aiEnabled && view.mode === 'live' && Number(caption.at ?? 0) >= aiSince && !caption.ai
        // A new revision must refresh every eligible translation too: even one
        // already produced from the raw wording belongs to the old text. The
        // empty-translations clone asks "which targets could this line have?"
        // rather than "which ones are still missing?".
        const refresh = correct ? autoMissing({ ...caption, translations: {} }, targets, service.epoch) : []
        if (missing.length > 0 || correct) pending.push({ caption, missing, refresh, correct })
      }
    }
    // Oldest first for the backfill, but always keep the newest ones: those are the
    // captions the overlay is showing while the meeting is recorded.
    const picked = new Map()
    for (const item of pending.slice(0, limit)) picked.set(item.caption.id, item)
    for (const item of pending.slice(-newest)) picked.set(item.caption.id, item)
    return {
      dir: state.dir,
      status: state.status,
      mode: view.mode,
      // The high-water mark comes from the counter, not the retained array: after
      // the memory cap trims old captions, `captions` no longer starts at 1, and
      // the host uses this value to line the queue up with the transcript file.
      maxSeq: state.seq,
      targets,
      translateModel: settings.translateModel ?? 'auto',
      translateEffort: settings.translateEffort ?? 'off',
      aiCorrect: aiEnabled,
      aiCorrectModel: settings.aiCorrectModel ?? 'auto',
      aiCorrectEffort: settings.aiCorrectEffort ?? 'off',
      aiCorrectPrompt: settings.aiCorrectPrompt ?? '',
      aiSignature,
      overlayLines: runtime.overlayLineCount(),
      retry: retryToken,
      counts: { pending: view.pending, waiting: view.waiting, failed: view.failed, missing: view.missing },
      captions: [...picked.values()]
        .sort((a, b) => a.caption.seq - b.caption.seq)
        .map(item => ({
          id: item.caption.id,
          seq: item.caption.seq,
          lang: item.caption.lang,
          // Translation uses the accepted revision when there is one; the raw
          // wording is still carried separately so a correction is always
          // diffed against, and never overwrites, what was actually recognised.
          text: item.caption.ai?.text || item.caption.text,
          rawText: item.caption.text,
          missing: item.missing,
          // Languages to refresh *if* the correction succeeds. `missing` stays
          // the real translation debt, so giving up on correction cannot loop
          // over languages that already have a translation.
          refresh: item.refresh,
          correct: item.correct === true,
          aiRev: item.caption.aiRevision ?? 0,
          context: translationContext(captions, item.caption, contextCount),
        })),
    }
  }

  /** Save the live meeting's translations; a failure here must not stop the meeting. */
  service.saveLive = () => {
    const { state } = runtime
    if (!state.dir) return
    try {
      saveTranslations(state.dir, state.captions)
    } catch (error) {
      console.error('[engine] cannot persist translations:', error.message)
    }
  }

  /** Merge a saved meeting's translations and AI revisions into its captions. */
  service.applyTo = (dir, captions) => {
    applyTranslations(dir, captions)
    applyAiCorrections(dir, captions)
  }

  /**
   * Store one completed live AI revision, optionally together with the
   * translations produced by the same call.
   *
   * The raw caption text is never edited. A response is accepted only for the
   * current settings fingerprint and caption version, so a late answer from a
   * previous model/prompt/target set cannot overwrite newer wording.
   */
  service.applyAiResults = payload => {
    const { state, settings } = runtime
    const signature = typeof payload?.signature === 'string' ? payload.signature : ''
    if (payload?.dir !== state.dir || settings.aiCorrect !== true || signature !== aiSettingsSignature(settings)) {
      return { applied: 0, ids: [], translations: 0, stale: true }
    }
    const entries = Array.isArray(payload?.items) ? payload.items : []
    const byId = new Map(state.captions.map(caption => [caption.id, caption]))
    const allowed = new Set(Array.isArray(settings.translateTo) ? settings.translateTo : [])
    const applied = []
    const touched = []
    let translationCount = 0
    for (const entry of entries) {
      const caption = byId.get(entry?.id)
      if (!caption || typeof entry.baseText !== 'string' || entry.baseText !== caption.text) continue
      const baseRevision = Number(entry.baseAiRevision ?? 0) || 0
      if ((caption.aiRevision ?? 0) !== baseRevision) continue
      const text = normalizeRevisedText(entry.text, caption.text)
      if (!text) continue
      const at = Date.now()
      caption.ai = {
        text,
        diff: diffText(caption.text, text),
        changed: text !== caption.text,
        model: typeof payload.model === 'string' ? payload.model.slice(0, 256) : 'auto',
        signature,
        at,
      }
      caption.aiRevision = baseRevision + 1
      if (entry.translations && typeof entry.translations === 'object' && !Array.isArray(entry.translations)) {
        for (const [lang, value] of Object.entries(entry.translations)) {
          if (!allowed.has(lang) || lang === caption.lang || typeof value !== 'string') continue
          const trimmed = value.trim()
          if (!trimmed) continue
          caption.translations = { ...(caption.translations ?? {}), [lang]: trimmed }
          translationCount += 1
        }
      }
      applied.push(caption.id)
      touched.push(caption)
    }
    if (applied.length > 0) {
      service.recordLiveTranslation(touched)
      if (translationCount > 0) service.saveLive()
      try {
        saveAiCorrections(state.dir, state.captions)
      } catch (error) {
        console.error('[engine] cannot persist AI corrections:', error.message)
      }
      runtime.broadcast({
        type: 'ai',
        items: touched.map(caption => ({
          id: caption.id,
          ai: caption.ai,
          translations: caption.translations ?? {},
        })),
      })
    }
    return { applied: applied.length, ids: applied, translations: translationCount, stale: false }
  }

  service.retranslateView = () => {
    const job = retranslateJob
    if (!job) {
      return { active: false, jobId: null, dir: null, total: 0, done: 0, failed: 0, rev: retranslateRevision }
    }
    return {
      active: job.active === true,
      canceled: job.canceled === true,
      error: job.error ?? null,
      jobId: job.jobId ?? null,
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
  service.buildJob = payload => {
    const { state, settings } = runtime
    const id = typeof payload.id === 'string' && payload.id ? payload.id : null
    const dir = id ? validatedMeetingDir(runtime.root, id) : state.dir
    if (!dir) return { error: 'no-such-meeting', status: 404 }
    if (dir === state.dir && state.status === 'recording') return { error: 'meeting-recording', status: 409 }
    const langs = normalizeTargets(payload.langs ?? settings.translateTo)
    if (langs.length === 0) return { error: 'no-targets', status: 400 }
    const captions = dir === state.dir ? withLiveCaptions(dir, state.captions) : readMeetingCaptions(dir)
    // A bounded live window has no translations/AI revisions for its older rows;
    // both sidecars are authoritative for them even while this meeting is live.
    applyTranslations(dir, captions)
    applyAiCorrections(dir, captions)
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
        jobId: randomUUID(),
        active: true,
        canceled: false,
        error: null,
        dir,
        meetingId: meetingIdOf(runtime.root, dir),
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

  /**
   * Start one manual retranslation, or return the reason it could not start.
   * The service owns the current job so routes never assign job state directly.
   */
  service.beginRetranslation = payload => {
    const { state } = runtime
    if (retranslateJob?.active) return { error: 'already-running', status: 409 }
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) {
      return { error: 'meeting-busy', status: 409 }
    }
    const built = service.buildJob(payload)
    if (built.error) return built
    const lease = runtime.meetingWork.acquire(built.job.dir, 'retranslate')
    if (!lease) return { error: 'meeting-busy', status: 409 }
    built.job.lease = lease
    retranslateJob = built.job
    // A manual pass supersedes automatic backfill for this live meeting.
    if (retranslateJob.dir === state.dir) {
      backfillUntil = null
      translateProgress = null
    }
    retranslateRevision += 1
    console.log(
      `[engine] retranslating ${retranslateJob.meetingId}: ${retranslateJob.total} captions → ${retranslateJob.langs.join(',')}`,
    )
    runtime.broadcast({ type: 'retranslate', rev: 0 })
    return { view: service.retranslateView() }
  }

  /** Apply one batch of model output; a line only leaves the queue once all its languages landed. */
  service.applyResults = payload => {
    const { state } = runtime
    const job = retranslateJob
    const entries = Array.isArray(payload?.items) ? payload.items : []
    if (!job || !job.active || !payload?.jobId || payload.jobId !== job.jobId) {
      return { applied: 0, done: 0, stale: true }
    }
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
    retranslateRevision += 1
    if (job.dir === state.dir) {
      // The live meeting: keep the overlay and the transcript in step.
      const touched = []
      for (const entry of applied) {
        const caption = state.captions.find(item => item.id === entry.id)
        if (caption) touched.push(caption)
      }
      service.recordLiveTranslation(touched)
      service.saveLive()
      runtime.broadcast({ type: 'translations', items: applied })
    } else {
      try {
        saveTranslations(job.dir, job.captions)
      } catch (error) {
        console.error('[engine] cannot save retranslations:', error.message)
        job.error = 'cannot-save'
      }
    }
    runtime.broadcast({ type: 'retranslate', rev: job.rev })
    return { applied: applied.length, done: job.done }
  }

  /** Lines the host gave up on: they leave the queue and stay visible as failures. */
  service.reportFailures = payload => {
    const job = retranslateJob
    const entries = Array.isArray(payload?.failed) ? payload.failed : []
    if (!job || !job.active || !payload?.jobId || payload.jobId !== job.jobId) return 0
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
      runtime.broadcast({ type: 'retranslate', rev: job.rev })
    }
    return count
  }

  service.finish = jobId => {
    const job = retranslateJob
    if (!job || !job.active || !jobId || jobId !== job.jobId) return false
    job.active = false
    job.finishedAt = Date.now()
    runtime.meetingWork.release(job.lease)
    job.rev += 1
    runtime.broadcast({ type: 'retranslate', rev: job.rev })
    console.log(
      `[engine] retranslated ${job.done}/${job.total} captions of ${job.meetingId}` +
        (job.failed.length > 0 ? ` (${job.failed.length} failed)` : ''),
    )
    return true
  }

  service.cancel = (reason, jobId) => {
    const job = retranslateJob
    if (!job || !job.active || (jobId && jobId !== job.jobId)) return false
    job.active = false
    job.canceled = true
    job.error = reason
    job.finishedAt = Date.now()
    runtime.meetingWork.release(job.lease)
    job.rev += 1
    runtime.broadcast({ type: 'retranslate', rev: job.rev })
    console.log(`[engine] retranslation of ${job.meetingId} canceled: ${reason}`)
    return true
  }

  /** The next slice of work, oldest first; `pending` narrows to what the line still owes. */
  service.queue = limit => {
    const { settings } = runtime
    const job = retranslateJob
    if (!job || !job.active) return { ...service.retranslateView(), items: [] }
    // A host that died mid-call leaves the job active forever; stop crediting it.
    if (Date.now() - job.updatedAt > 10 * 60 * 1000) {
      service.cancel('the translator stopped responding')
      return { ...service.retranslateView(), items: [] }
    }
    const view = service.retranslateView()
    const contextCount = normalizeContext(settings.translateContext, 2)
    const items = []
    for (const id of job.order) {
      const item = job.items.get(id)
      if (!item || item.status !== 'open') continue
      items.push({
        id,
        seq: item.seq,
        lang: item.caption.lang,
        text: item.caption.ai?.text || item.caption.text,
        langs: [...item.pending],
        context: translationContext(job.captions, item.caption, contextCount),
      })
      if (items.length >= limit) break
    }
    return { ...view, items }
  }

  return service
}
