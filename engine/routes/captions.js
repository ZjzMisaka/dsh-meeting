/**
 * The caption poll the overlay uses.
 *
 * WebSocket events carry the live lines; this endpoint exists so a viewer that
 * missed a frame (or just started) can catch up, and so a late translation can be
 * picked up without re-reading the whole meeting.
 */
import { sendJson } from '../http.js'
import { captionId } from '../lib/caption.js'

export const captionRoutes = [
  {
    method: 'GET',
    pattern: '/captions',
    handler: (ctx, req, res, params, url) => {
      const { state } = ctx
      // `since` is inclusive (seq >= N), so a poller can pass back the last seq it
      // saw and never miss a line. `rev` is exclusive and re-sends what changed.
      const since = Number(url.searchParams.get('since') ?? 0)
      const rev = Number(url.searchParams.get('rev') ?? -1)
      const updated = rev >= 0 ? state.captions.filter(c => (c.trRev ?? 0) > rev) : []
      const captions = state.captions.filter(c => c.seq >= since).slice(0, 50)
      // A reconnecting overlay used to catch up only on closed segments, so a
      // provisional line would vanish until the speaker paused. Send the
      // current draft as the synthetic next caption; the native overlays already
      // replace a row when a later caption has the same seq.
      const partial = state.status === 'recording' ? state.partials?.[state.partials.length - 1] : null
      if (partial) {
        const seq = state.seq + 1
        captions.push({
          seq,
          id: captionId(seq),
          t0: partial.t0,
          t1: partial.t1,
          text: partial.text,
          lang: partial.lang,
          partial: true,
          ...(partial.source ? { source: partial.source } : {}),
        })
      }
      return sendJson(req, res, 200, {
        status: state.status,
        captions,
        rev: ctx.translate.translationRevision(),
        updated: updated.map(c => ({
          id: c.id,
          translations: c.translations,
          ai: c.ai ?? null,
          aiRevision: c.aiRevision ?? 0,
        })),
      })
    },
  },
]
