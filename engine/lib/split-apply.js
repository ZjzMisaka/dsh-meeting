/**
 * Apply a proposed cut to a caption list.
 *
 * Pure: it decides what the transcript becomes and nothing else, so the rules
 * can be tested without a server, an audio file or a model.
 *
 * The cut itself comes from resegment, which only moves characters between
 * lines — the transcript text is unchanged. Everything derived from the whole
 * merged line is dropped rather than copied to both halves: a speaker label
 * described the merge, a translation no longer corresponds to either half, and
 * the refined text covered both speakers.
 */
import { cutCaption } from './resegment.js'

/**
 * @param {Array<object>} captions
 * @param {string} id
 * @param {number} tokenIndex
 * @returns {{ok: true, captions: object[], ids: string[]} | {ok: false, error: string}}
 */
export function splitCaption(captions, id, tokenIndex) {
  const index = captions.findIndex(caption => caption.id === id)
  if (index < 0) return { ok: false, error: 'caption not found' }
  const caption = captions[index]
  // A half of an earlier cut has already lost its label, translation and
  // refinement; cutting it again would produce ids that no longer say where the
  // line came from.
  if (caption.source || caption.parts) return { ok: false, error: 'already split' }

  const pair = cutCaption(caption, tokenIndex)
  if (!pair) return { ok: false, error: 'that cut would change the text' }

  const halves = pair.map(part => {
    const next = { ...caption, ...part }
    delete next.speaker
    delete next.speakerConfidence
    delete next.speakerName
    delete next.translations
    delete next.refined
    delete next.refTrRev
    return next
  })

  const merged = [...captions.slice(0, index), ...halves, ...captions.slice(index + 1)]
  return {
    ok: true,
    ids: halves.map(item => item.id),
    captions: merged.map((item, at) => ({ ...item, seq: at + 1 })),
  }
}
