/**
 * AI correction is a display-only revision of a caption. The recognised `text`
 * stays untouched; a saved sidecar carries the revised wording and a coloured
 * diff. Nothing here sends a request: the host owns the model call.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEETING_FILES } from '../../lib/contracts.js'
import { diffText, normalizeRevisedText } from '../../lib/ai-correction.js'
import { normalizeContext } from '../settings-store.js'
import { writeFileAtomic } from './atomic-file.js'

export { diffText, normalizeRevisedText }

/** A stable fingerprint of every setting that changes an in-flight revision. */
export function aiSettingsSignature(settings) {
  const value = {
    enabled: settings?.aiCorrect === true,
    model: settings?.aiCorrectModel ?? 'auto',
    effort: settings?.aiCorrectEffort ?? 'off',
    prompt: settings?.aiCorrectPrompt ?? '',
    context: normalizeContext(settings?.translateContext, 2),
    targets: Array.isArray(settings?.translateTo) ? settings.translateTo : [],
  }
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Attach saved revisions to captions loaded from disk. */
export function applyAiCorrections(dir, captions) {
  let document
  try {
    document = JSON.parse(readFileSync(join(dir, MEETING_FILES.aiCorrections), 'utf8'))
  } catch {
    return
  }
  if (!document || document.version !== 1 || !document.corrections) return
  for (const caption of captions) {
    const item = document.corrections[caption.id]
    if (!item || typeof item.text !== 'string') continue
    const text = normalizeRevisedText(item.text, caption.text)
    if (!text) continue
    caption.ai = {
      text,
      diff: diffText(caption.text, text),
      changed: text !== caption.text,
      model: typeof item.model === 'string' ? item.model : 'auto',
      signature: typeof item.signature === 'string' ? item.signature : '',
      at: Number(item.at) || 0,
    }
    caption.aiRevision = 1
  }
}

/** Persist only the revision and its provenance; the diff is derived on load. */
export function saveAiCorrections(dir, captions) {
  let corrections = {}
  try {
    const previous = JSON.parse(readFileSync(join(dir, MEETING_FILES.aiCorrections), 'utf8'))
    if (previous?.version === 1 && previous.corrections && typeof previous.corrections === 'object') {
      // `state.captions` is a bounded window. Revisions for older lines must
      // survive a write made after the window has started shifting.
      corrections = { ...previous.corrections }
    }
  } catch {
    /* first revision */
  }
  for (const caption of captions) {
    if (!caption.ai || typeof caption.ai.text !== 'string') continue
    corrections[caption.id] = {
      text: caption.ai.text,
      model: caption.ai.model ?? 'auto',
      signature: caption.ai.signature ?? '',
      at: caption.ai.at ?? 0,
    }
  }
  writeFileAtomic(join(dir, MEETING_FILES.aiCorrections), JSON.stringify({ version: 1, corrections }, null, 2))
}
