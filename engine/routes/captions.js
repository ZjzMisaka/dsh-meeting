/**
 * The caption poll the overlay uses.
 *
 * WebSocket events carry the live lines; this endpoint exists so a viewer that
 * missed a frame (or just started) can catch up, and so a late translation can be
 * picked up without re-reading the whole meeting.
 */
import { sendJson } from '../http.js'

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
      return sendJson(req, res, 200, {
        status: state.status,
        captions: state.captions.filter(c => c.seq >= since).slice(0, 50),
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
