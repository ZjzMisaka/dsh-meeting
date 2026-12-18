/**
 * The meeting directory: its file names, its readers and writers, and the two
 * ways a request may name one.
 *
 * Everything here is a plain function over a path; the live-meeting shortcut
 * (`dir === ctx.state.dir`) stays with the runtime, because only it knows which
 * meeting is being recorded.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, sep, resolve as resolvePath } from 'node:path'
import { MEETING_FILES, TRACKS_FILE } from '../lib/contracts.js'
import { MINUTES_AUDIT_VERSION, correctionsDigest, textDigest, transcriptDigest } from '../lib/minutes-verify.js'
import { writeFileAtomic } from './lib/atomic-file.js'
import { normalizeSource, TRACK_FILES, TRACK_IDS } from './lib/tracks.js'

export { MEETING_FILES }

/** A top-level meeting id is a timestamp; a re-cut is the `recut/` child of one. */
const MEETING_ID = /^[0-9]{8}-[0-9]{6}$/
const MEETING_PATH = /^[0-9]{8}-[0-9]{6}(?:\/recut)?$/

/**
 * Parse a JSONL file into objects, skipping blank lines and a torn tail.
 *
 * A missing file is an empty list: every caller here treats "not written yet"
 * and "empty" the same way.
 *
 * @param {string} path
 * @returns {Array<object>}
 */
export function readJsonl(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  const items = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      items.push(JSON.parse(line))
    } catch {
      /* a torn tail line from a crash mid-append */
    }
  }
  return items
}

/**
 * Saved captions are the union of raw and final transcripts. Final wins for the
 * fields it carries, but it is allowed to be a partial projection; the raw log
 * remains the source of the complete caption sequence.
 */
export function readMeetingCaptions(dir) {
  const captions = new Map()
  for (const name of [MEETING_FILES.transcript, MEETING_FILES.finalTranscript]) {
    for (const caption of readJsonl(join(dir, name))) {
      if (caption && caption.id != null) captions.set(String(caption.id), caption)
    }
  }
  return [...captions.values()]
}

/**
 * The complete saved captions, with the live in-memory objects overlaid where
 * they exist. Only the tail is retained in memory, so callers that rewrite a
 * whole meeting must use this rather than `state.captions`.
 */
export function withLiveCaptions(dir, liveCaptions = []) {
  const captions = new Map(readMeetingCaptions(dir).map(caption => [String(caption.id), caption]))
  for (const caption of liveCaptions ?? []) {
    if (caption && caption.id != null) captions.set(String(caption.id), caption)
  }
  return [...captions.values()]
}

/** The saved transcript the page reads back: the serialized subset of a caption. */
export function writeFinalTranscript(dir, captions) {
  const serialized = caption => ({
    id: caption.id,
    seq: caption.seq,
    t0: caption.t0,
    t1: caption.t1,
    text: caption.text,
    lang: caption.lang,
    ...(normalizeSource(caption.source) ? { source: normalizeSource(caption.source) } : {}),
    speaker: caption.speaker ?? null,
    speakerConfidence: caption.speakerConfidence ?? null,
    refined: caption.refined,
  })
  // A bounded live window or a saved-meeting job may hand us only the rows it
  // touched. Never let that turn a complete final transcript into a tail.
  const merged = new Map(readMeetingCaptions(dir).map(caption => [String(caption.id), serialized(caption)]))
  for (const caption of captions) {
    if (caption && caption.id != null) merged.set(String(caption.id), serialized(caption))
  }
  const lines = [...merged.values()].map(caption => JSON.stringify(caption))
  writeFileAtomic(join(dir, MEETING_FILES.finalTranscript), lines.join('\n') + '\n')
}

/** A meeting id, or `<id>/recut`; reject anything that could escape ROOT. */
export function validatedMeetingDir(root, id) {
  if (typeof id !== 'string' || !MEETING_PATH.test(id)) return null
  const dir = join(root, id)
  return existsSync(dir) ? dir : null
}

/** The id of a meeting directory: `<timestamp>` or `<timestamp>/recut`. */
export function meetingIdOf(root, dir) {
  const rel = relative(root, dir)
  if (!rel || rel.startsWith('..')) return null
  const id = rel.split(sep).join('/')
  return MEETING_PATH.test(id) ? id : null
}

/**
 * The recording a meeting reads: a re-cut reuses its original's recordings.
 *
 * With `source`, return that source track instead of the mixed compatibility
 * `audio.wav`. Legacy meetings have no source tracks and therefore no match.
 *
 * @param {string} dir
 * @param {'mic'|'remote'|null} [source]
 */
export function meetingAudioFile(dir, source = null) {
  if (source != null) {
    const id = normalizeSource(source)
    if (!id) return null
    const file = join(meetingSourceDir(dir), TRACK_FILES[id])
    return existsSync(file) ? file : null
  }
  const own = join(dir, MEETING_FILES.audio)
  if (existsSync(own)) return own
  return basename(dir) === 'recut' ? join(dirname(dir), MEETING_FILES.audio) : own
}

/** The directory holding the source recording and its manifest (a re-cut uses its parent). */
export function meetingSourceDir(dir) {
  if (existsSync(join(dir, TRACKS_FILE))) return dir
  if (basename(dir) === 'recut' && existsSync(join(dirname(dir), TRACKS_FILE))) return dirname(dir)
  return dir
}

/**
 * The source-track manifest of a meeting.
 *
 * Older meetings return null. The file is read from the original for a re-cut,
 * because the child carries only the new transcript and reuses the recording.
 *
 * @param {string} dir
 * @returns {{version:number, sampleRate:number, tracks:Array<{source:string, samples:number, droppedSamples?:number}>}|null}
 */
export function readTrackManifest(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(meetingSourceDir(dir), TRACKS_FILE), 'utf8'))
    if (!parsed || !Array.isArray(parsed.tracks)) return null
    return parsed
  } catch {
    return null
  }
}

/** Source ids recorded for a meeting, in channel order; [] means the legacy mixed format. */
export function meetingTrackIds(dir) {
  const manifest = readTrackManifest(dir)
  if (!manifest) return []
  const present = new Set(manifest.tracks.map(track => normalizeSource(track?.source)))
  return TRACK_IDS.filter(id => present.has(id))
}

/**
 * Existing per-source recording files with their saved sample counts.
 *
 * @param {string} dir
 * @returns {Array<{source:string, file:string, path:string, samples:number}>}
 */
export function meetingTracks(dir) {
  const manifest = readTrackManifest(dir)
  if (!manifest) return []
  const base = meetingSourceDir(dir)
  const out = []
  for (const source of meetingTrackIds(dir)) {
    const path = join(base, TRACK_FILES[source])
    if (!existsSync(path)) continue
    const row = manifest.tracks.find(track => track?.source === source)
    out.push({
      source,
      file: TRACK_FILES[source],
      path,
      samples: Number(row?.samples ?? 0) || 0,
    })
  }
  return out
}

/** Every meeting-shaped directory name under ROOT, unsorted. */
export function listMeetingIds(root) {
  let ids = []
  try {
    ids = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && MEETING_ID.test(entry.name))
      .map(entry => entry.name)
  } catch {}
  return ids
}

/**
 * Every directory name under ROOT, sorted.
 *
 * Deliberately unfiltered: restoring the newest meeting takes the last directory
 * whatever it is called, which is how it has always picked one.
 */
export function listDirNames(root) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** One saved meeting, described by the files it owns. */
export function meetingSummary(root, id) {
  const dir = join(root, id)
  const meta = readMeetingMeta(root, id)
  // A re-cut is a subdirectory of its original, so only a top-level meeting can
  // have one; the page uses this id to offer "open re-cut" without a second scan.
  const recutId = MEETING_ID.test(id) && existsSync(join(dir, 'recut', MEETING_FILES.transcript)) ? `${id}/recut` : null
  const hasMinutes = existsSync(join(dir, MEETING_FILES.minutes))
  // Only the original is listed, but its re-cut is the same conversation: when the
  // original has no heading, the re-cut's minutes still name the row. A missing
  // or title-less minutes file falls through to the child.
  const recutMinutesDir = recutId ? join(dir, 'recut') : null
  const recutHasMinutes = recutMinutesDir ? existsSync(join(recutMinutesDir, MEETING_FILES.minutes)) : false
  const title =
    (hasMinutes ? readMinutesTitle(dir) : null) ?? (recutHasMinutes ? readMinutesTitle(recutMinutesDir) : null)
  return {
    id,
    startedAt: meta.startedAt ?? id,
    durationSeconds: meta.durationSeconds ?? null,
    captions: readJsonl(join(dir, MEETING_FILES.transcript)).length,
    minutes: hasMinutes,
    // The re-cut's own minutes: the history badge lights for either version.
    recutMinutes: recutHasMinutes,
    // The minutes' own heading, shown after the timestamp in the history list.
    title,
    refined: existsSync(join(dir, MEETING_FILES.whisperTranscript)),
    diarization: existsSync(join(dir, MEETING_FILES.speakers)),
    tracks: meetingTrackIds(dir),
    // A re-cut is addressed as its own meeting (id `<original>/recut`) and keeps
    // its own transcript, speakers, translations and minutes.
    recutOf: meta.recutOf ?? null,
    recutId,
  }
}

/** Read one meeting's meta.json; a missing or torn file is an empty object. */
export function readMeetingMeta(root, id) {
  try {
    return JSON.parse(readFileSync(join(root, id, MEETING_FILES.meta), 'utf8'))
  } catch {
    return {}
  }
}

/**
 * The title of a saved minutes file: its first Markdown heading, with anchors,
 * link targets and emphasis markers stripped. Fenced code is skipped so a `#`
 * comment cannot become the title. A minutes file without a heading has none.
 *
 * @param {string} dir
 * @returns {string|null}
 */
export function readMinutesTitle(dir) {
  let text
  try {
    text = readFileSync(join(dir, MEETING_FILES.minutes), 'utf8')
  } catch {
    return null
  }
  let fenced = false
  for (const line of text.replace(/^\uFEFF/, '').split('\n')) {
    if (/^\s{0,3}(?:```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const match = /^\s{0,3}#{1,6}\s+(.*\S)\s*$/.exec(line)
    if (!match) continue
    const title = match[1]
      .replace(/\s+#+\s*$/, '')
      .replace(/<a\s+id="[^"]*"><\/a>/gi, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim()
    return title || null
  }
  return null
}

/**
 * The structured verification record beside a minutes file. It is only usable
 * while it describes the current Markdown and evidence revision; an interrupted
 * two-file write, a refined caption or a renamed speaker therefore turns it
 * into an unverified (stale) record instead of a false green check.
 *
 * @param {string} dir
 * @param {{minutes?:string|null, captions?:Array<object>}} [current]
 * @returns {object|null}
 */
export function readMinutesAudit(dir, current = {}) {
  // An audit without its minutes file is an orphan, not a verified document.
  if (Object.hasOwn(current, 'minutes') && current.minutes == null) return null
  let audit
  try {
    audit = JSON.parse(readFileSync(join(dir, MEETING_FILES.minutesAudit), 'utf8'))
  } catch {
    return null
  }
  if (
    !audit ||
    ![1, 2, MINUTES_AUDIT_VERSION].includes(audit.schema) ||
    !['verified', 'partial', 'review'].includes(audit.status) ||
    !Array.isArray(audit.claims) ||
    typeof audit.minutesDigest !== 'string' ||
    typeof audit.transcriptDigest !== 'string' ||
    (audit.schema >= 2 && typeof audit.correctionsDigest !== 'string')
  ) {
    return null
  }
  const staleReasons = []
  if (current.minutes != null && textDigest(current.minutes) !== audit.minutesDigest)
    staleReasons.push('minutes-changed')
  if (Array.isArray(current.captions) && transcriptDigest(current.captions) !== audit.transcriptDigest)
    staleReasons.push('transcript-changed')
  if (
    typeof audit.correctionsDigest === 'string' &&
    Array.isArray(current.captions) &&
    correctionsDigest(current.captions) !== audit.correctionsDigest
  )
    staleReasons.push('corrections-changed')
  return { ...audit, stale: staleReasons.length > 0, staleReasons }
}

/** The saved speaker report (quality + per-speaker totals), when there is one. */
export function readSpeakerReport(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, MEETING_FILES.speakers), 'utf8'))
  } catch {
    return null
  }
}

/** A free meeting directory named with the current local time. */
export function freshMeetingDir(root) {
  const pad = value => String(value).padStart(2, '0')
  const now = new Date()
  const base = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  for (let offset = 0; offset < 120; offset++) {
    const at = new Date(now.getTime() + offset * 1000)
    const id = `${base}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
    const dir = join(root, id)
    if (!existsSync(dir)) return { dir, at }
  }
  throw new Error('could not find a free meeting id')
}

/**
 * Resolve a request's target: a meeting id, a directory directly under ROOT, or
 * the live meeting.
 *
 * Returns an absolute directory path, or null when the payload names something
 * that is not a meeting; a `dir` outside the meetings tree is refused instead of
 * trusted, so a payload cannot point the engine at an arbitrary path.
 *
 * @param {{root: string, stateDir: string|null}} origin
 * @param {{id?: string, dir?: string}} payload
 * @returns {string|null}
 */
export function resolveMeetingTarget(origin, payload = {}) {
  if (typeof payload.id === 'string' && payload.id) return validatedMeetingDir(origin.root, payload.id)
  if (typeof payload.dir === 'string' && payload.dir) {
    const target = resolvePath(payload.dir)
    return meetingIdOf(origin.root, target) ? target : null
  }
  return origin.stateDir
}
