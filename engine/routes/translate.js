/**
 * Translation: the automatic queue, the retranslation job, and the LLM route
 * hints the host publishes for the panel.
 *
 * Order matters inside the file: `/translate/queue` and `/translate/retry` are
 * distinct exact paths, and the retranslate sub-paths are registered before the
 * catch-all translation progress post.
 */
import { paginationLimit, readJsonBody, sendJson } from '../http.js'

export const translateRoutes = [
  {
    method: 'POST',
    pattern: '/translations',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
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
        if (state.dir && applied > 0) ctx.translate.saveLive()
        ctx.broadcast({ type: 'translations', items })
        sendJson(req, res, 200, { applied, ids: [...ids] })
      })
    },
  },
  {
    method: 'GET',
    pattern: '/translate/queue',
    handler: (ctx, req, res, params, url) => sendJson(req, res, 200, ctx.translate.autoQueue(url, ctx.caps)),
  },
  {
    method: 'POST',
    pattern: '/translate/retry',
    handler: (ctx, req, res) => {
      // The host watches this token and clears its attempt bookkeeping on the next tick.
      ctx.state.translateRetry = (ctx.state.translateRetry ?? 0) + 1
      ctx.state.translateProgress = null
      return sendJson(req, res, 200, { retry: ctx.state.translateRetry })
    },
  },
  // —— Manual retranslation: the engine owns the job, the host owns the model ——
  {
    method: 'GET',
    pattern: '/translate/retranslate/queue',
    handler: (ctx, req, res, params, url) =>
      sendJson(req, res, 200, ctx.translate.queue(paginationLimit(url, ctx.caps))),
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/start',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
        if (state.retranslate?.active) return sendJson(req, res, 409, { error: 'already-running' })
        const built = ctx.translate.buildJob(payload)
        if (built.error) return sendJson(req, res, built.status ?? 400, { error: built.error })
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
        ctx.broadcast({ type: 'retranslate', rev: 0 })
        return sendJson(req, res, 202, ctx.translate.retranslateView())
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/results',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const applied = ctx.translate.applyResults(payload.items)
        return sendJson(req, res, 200, { ...applied, ...ctx.translate.retranslateView() })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/progress',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const failed = ctx.translate.reportFailures(payload.failed)
        return sendJson(req, res, 200, { failed, ...ctx.translate.retranslateView() })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/finish',
    handler: (ctx, req, res) =>
      sendJson(req, res, 200, { finished: ctx.translate.finish(), ...ctx.translate.retranslateView() }),
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/cancel',
    handler: (ctx, req, res) =>
      sendJson(req, res, 200, {
        canceled: ctx.translate.cancel('canceled by the page'),
        ...ctx.translate.retranslateView(),
      }),
  },
  {
    method: 'POST',
    pattern: '/translate/progress',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const { state } = ctx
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
        return sendJson(req, res, 200, { failed: failed.length })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/llm/routes',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const routes = Array.isArray(payload.routes) ? payload.routes : []
        ctx.state.llmRoutes = routes
          .filter(route => typeof route?.provider === 'string' && typeof route?.model === 'string')
          .map(route => ({ provider: route.provider, model: route.model, name: String(route.name ?? route.model) }))
        sendJson(req, res, 200, { routes: ctx.state.llmRoutes.length })
      })
    },
  },
]
