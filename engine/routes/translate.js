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
        if (payload.dir !== state.dir) {
          return sendJson(req, res, 200, { applied: 0, ids: [], stale: true })
        }
        const byId = new Map(state.captions.map(caption => [caption.id, caption]))
        const touched = new Set()
        const ids = new Set()
        const accepted = []
        let applied = 0
        let stale = false
        for (const item of items) {
          const caption = byId.get(item.id)
          const text = typeof item.text === 'string' ? item.text.trim() : ''
          if (!caption || !text) {
            stale = true
            continue
          }
          const lang = String(item.lang ?? item.target ?? '')
          if (!lang) {
            stale = true
            continue
          }
          const currentText = caption.ai?.text || caption.text
          if (
            item.baseText !== currentText ||
            Number(item.aiRevision ?? 0) !== Number(caption.aiRevision ?? 0) ||
            caption.translations?.[lang]
          ) {
            stale = true
            continue
          }
          caption.translations = { ...(caption.translations ?? {}), [lang]: text }
          touched.add(caption)
          ids.add(caption.id)
          applied++
          accepted.push({ id: caption.id, lang, text })
        }
        if (applied > 0) {
          ctx.translate.recordLiveTranslation(touched)
        }
        if (state.dir && applied > 0) ctx.translate.saveLive()
        if (accepted.length > 0) ctx.broadcast({ type: 'translations', items: accepted })
        sendJson(req, res, 200, { applied, ids: [...ids], stale })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/ai/corrections',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        return sendJson(req, res, 200, ctx.translate.applyAiResults(payload))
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
      return sendJson(req, res, 200, { retry: ctx.translate.retry() })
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
        const started = ctx.translate.beginRetranslation(payload)
        if (started.error) return sendJson(req, res, started.status ?? 400, { error: started.error })
        return sendJson(req, res, 202, started.view)
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/results',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const applied = ctx.translate.applyResults(payload)
        return sendJson(req, res, 200, { ...applied, ...ctx.translate.retranslateView() })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/progress',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const failed = ctx.translate.reportFailures(payload)
        return sendJson(req, res, 200, { failed, ...ctx.translate.retranslateView() })
      })
    },
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/finish',
    handler: (ctx, req, res) =>
      readJsonBody(req, res, payload =>
        sendJson(req, res, 200, {
          finished: ctx.translate.finish(payload.jobId),
          ...ctx.translate.retranslateView(),
        }),
      ),
  },
  {
    method: 'POST',
    pattern: '/translate/retranslate/cancel',
    handler: (ctx, req, res) =>
      readJsonBody(req, res, payload =>
        sendJson(req, res, 200, {
          canceled: ctx.translate.cancel(
            typeof payload.reason === 'string' && payload.reason ? payload.reason : 'canceled by the page',
            payload.jobId,
          ),
          ...ctx.translate.retranslateView(),
        }),
      ),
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
        const failedCount = ctx.translate.recordProgress({
          dir: typeof payload.dir === 'string' ? payload.dir : state.dir,
          failed,
        })
        return sendJson(req, res, 200, { failed: failedCount })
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
