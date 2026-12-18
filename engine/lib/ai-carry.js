/**
 * Carry live AI revisions into a fresh re-cut transcript.
 *
 * The re-cut re-segments and re-recognises every sentence, so caption ids and
 * boundaries change. Copying the sidecar by id would put old text on the
 * wrong line. Instead, transfer only the edits the AI made: an edit is applied
 * to a new caption only when its old tokens and neighbouring anchors still
 * line up in that caption's freshly recognised raw text. One-to-one lines,
 * splits and merges therefore work without replacing the new raw transcript.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { diffTokens, normalizeRevisedText } from '../../lib/ai-correction.js'
import { MEETING_FILES } from '../../lib/contracts.js'

const MAX_ALIGN_CELLS = 1_000_000
const MIN_ALIGN_SHARE = 0.5
const MIN_OVERLAP_SECONDS = 0.01

const keyOf = token => token.toLocaleLowerCase()
const timeOf = caption => [Number(caption.t0) || 0, Number(caption.t1) || 0]

function overlapDuration(left, right) {
  const [a0, a1] = timeOf(left)
  const [b0, b1] = timeOf(right)
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
}

/** Longest-common-subsequence token positions from old to new. */
function alignTokens(oldTokens, newTokens) {
  const n = oldTokens.length
  const m = newTokens.length
  if (n === 0 || m === 0 || n * m > MAX_ALIGN_CELLS) return new Map()
  const width = m + 1
  const lcs = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        keyOf(oldTokens[i]) === keyOf(newTokens[j])
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    }
  }
  const matches = new Map()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (keyOf(oldTokens[i]) === keyOf(newTokens[j])) {
      matches.set(i, j)
      i += 1
      j += 1
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
      i += 1
    } else {
      j += 1
    }
  }
  return matches
}

/** Token edits that turn oldRaw into oldCorrected, with old token spans. */
function correctionEdits(oldTokens, correctedTokens) {
  const n = oldTokens.length
  const m = correctedTokens.length
  if (n === 0 || n * m > MAX_ALIGN_CELLS) return []
  const width = m + 1
  const lcs = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        oldTokens[i] === correctedTokens[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    }
  }
  const edits = []
  let i = 0
  let j = 0
  let current = null
  const flush = () => {
    if (current) edits.push(current)
    current = null
  }
  while (i < n || j < m) {
    const same = i < n && j < m && oldTokens[i] === correctedTokens[j]
    if (same) {
      flush()
      i += 1
      j += 1
      continue
    }
    if (!current) current = { oldStart: i, oldEnd: i, replacement: [] }
    if (j >= m || (i < n && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      i += 1
      current.oldEnd = i
    } else {
      current.replacement.push(correctedTokens[j])
      j += 1
    }
  }
  flush()
  return edits
}

/** Apply one old caption's corrections to a new raw token sequence. */
function applyEdits(oldTokens, edits, targetTokens) {
  if (edits.length === 0 || targetTokens.length === 0) return targetTokens.join('')
  const matches = alignTokens(oldTokens, targetTokens)
  const share = matches.size / Math.max(1, Math.min(oldTokens.length, targetTokens.length))
  if (share < MIN_ALIGN_SHARE) return targetTokens.join('')

  const replacements = []
  for (const edit of edits) {
    if (edit.oldEnd > edit.oldStart) {
      const mapped = []
      for (let i = edit.oldStart; i < edit.oldEnd; i++) {
        if (!matches.has(i)) break
        mapped.push(matches.get(i))
      }
      if (mapped.length !== edit.oldEnd - edit.oldStart) continue
      const contiguous = mapped.every((value, index) => index === 0 || value === mapped[index - 1] + 1)
      if (!contiguous) continue
      replacements.push({ start: mapped[0], end: mapped[mapped.length - 1] + 1, tokens: edit.replacement })
      continue
    }
    // A pure insertion needs at least one neighbouring unchanged token from
    // the old caption. When both sides survive they must sit next to the same
    // gap. This keeps an edit at the start of a long old caption from being
    // inserted into the half of a split that lacks the old caption's head.
    const left = edit.oldStart > 0 && matches.has(edit.oldStart - 1) ? matches.get(edit.oldStart - 1) : null
    const right = edit.oldStart < oldTokens.length && matches.has(edit.oldStart) ? matches.get(edit.oldStart) : null
    let at = null
    if (left !== null && right !== null) {
      if (right === left + 1) at = right
    } else if (left !== null) {
      // The old caption's final token is still present: its tail falls here.
      at = left + 1
    } else if (right !== null) {
      // The old caption's first token is still present: its head falls here.
      at = right
    }
    if (at !== null) replacements.push({ start: at, end: at, tokens: edit.replacement })
  }
  if (replacements.length === 0) return targetTokens.join('')

  replacements.sort((a, b) => a.start - b.start || a.end - b.end)
  const out = []
  let cursor = 0
  for (const replacement of replacements) {
    if (replacement.start < cursor) continue
    for (let i = cursor; i < replacement.start; i++) out.push(targetTokens[i])
    out.push(...replacement.tokens)
    cursor = replacement.end
  }
  for (let i = cursor; i < targetTokens.length; i++) out.push(targetTokens[i])
  return out.join('')
}

/**
 * Project saved AI revisions from original captions onto re-cut captions.
 *
 * Pure and exported for model-free tests. Timing selects nearby original
 * sentences of the same capture track; the text-alignment gate above decides
 * whether an edit is safe to transfer.
 *
 * @param {Array<object>} sourceCaptions original captions (raw text + times + source)
 * @param {{version?: number, corrections?: Record<string, object>}} sourceDocument
 * @param {Array<object>} targetCaptions fresh re-cut captions (raw text + times + source)
 * @returns {{corrections: Record<string, object>, stats: {source: number, carried: number, missed: number}}}
 */
export function projectAiCorrections(sourceCaptions, sourceDocument, targetCaptions) {
  const corrections = {}
  const items = []
  if (sourceDocument?.version !== 1 || !sourceDocument.corrections) {
    return { corrections, stats: { source: 0, carried: 0, missed: 0 } }
  }
  for (const caption of sourceCaptions) {
    const item = sourceDocument.corrections[caption.id]
    if (!item || typeof item.text !== 'string') continue
    const revised = normalizeRevisedText(item.text, caption.text)
    if (!revised || revised === caption.text) continue
    items.push({
      id: caption.id,
      source: caption.source ?? '',
      t0: Number(caption.t0) || 0,
      t1: Number(caption.t1) || 0,
      raw: String(caption.text ?? ''),
      revised,
      model: typeof item.model === 'string' ? item.model : 'auto',
      signature: typeof item.signature === 'string' ? item.signature : '',
      at: Number(item.at) || 0,
    })
  }
  items.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1)

  let carried = 0
  const usedSources = new Set()
  for (const caption of targetCaptions) {
    const track = caption.source ?? ''
    let text = String(caption.text ?? '')
    if (!text.trim()) continue
    const from = []
    let provenance = null
    for (const item of items) {
      if (item.source !== track || overlapDuration(item, caption) <= MIN_OVERLAP_SECONDS) continue
      const oldTokens = diffTokens(item.raw)
      const edits = correctionEdits(oldTokens, diffTokens(item.revised))
      if (edits.length === 0) continue
      const next = applyEdits(oldTokens, edits, diffTokens(text))
      if (next === text) continue
      text = next
      from.push(item.id)
      usedSources.add(item.id)
      provenance = item
    }
    if (from.length === 0 || text === caption.text) continue
    const revised = normalizeRevisedText(text, caption.text)
    if (!revised) continue
    corrections[caption.id] = {
      text: revised,
      model: provenance?.model ?? 'auto',
      signature: provenance?.signature ?? '',
      at: provenance?.at ?? 0,
      carriedFrom: from,
    }
    carried += 1
  }
  return { corrections, stats: { source: items.length, carried, missed: items.length - usedSources.size } }
}

/**
 * Read the original's sidecar and write projected revisions beside the fresh
 * re-cut transcript. The original file is never modified.
 */
export function carryAiCorrections({ sourceDir, targetDir, sourceCaptions, targetCaptions }) {
  let document
  try {
    document = JSON.parse(readFileSync(join(sourceDir, MEETING_FILES.aiCorrections), 'utf8'))
  } catch {
    return { source: 0, carried: 0, missed: 0 }
  }
  const { corrections, stats } = projectAiCorrections(sourceCaptions, document, targetCaptions)
  if (stats.carried > 0) {
    writeFileSync(join(targetDir, MEETING_FILES.aiCorrections), JSON.stringify({ version: 1, corrections }, null, 2))
  }
  return stats
}
