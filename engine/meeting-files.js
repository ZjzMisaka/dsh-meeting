/**
 * The meeting directory: its file names, its readers and writers, and the two
 * ways a request may name one.
 *
 * Everything here is a plain function over a path; the live-meeting shortcut
 * (`dir === ctx.state.dir`) stays with the runtime, because only it knows which
 * meeting is being recorded.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'

/**
 * The on-disk contract of one meeting directory, and the only place these names
 * are spelled out. Every writer and reader goes through it, so a rename cannot
 * leave one side reading an old file.
 */
export const MEETING_FILES = {
  audio: 'audio.wav',
  transcript: 'transcript.jsonl',
  finalTranscript: 'transcript.final.jsonl',
  whisperTranscript: 'transcript.whisper.jsonl',
  meta: 'meta.json',
  translations: 'translations.json',
  speakers: 'speakers.json',
  speakerNames: 'speaker-names.json',
  minutes: 'minutes.md',
}

/** Meeting ids are directory names; keep the shape in one place. */
const MEETING_ID = /^[0-9]{8}-[0-9]{6}$/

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

/** Saved captions prefer the final transcript, which carries speaker/refined. */
export function readMeetingCaptions(dir) {
  for (const name of [MEETING_FILES.finalTranscript, MEETING_FILES.transcript]) {
    const captions = readJsonl(join(dir, name))
    if (captions.length > 0) return captions
  }
  return []
}

/** The saved transcript the page reads back: the serialized subset of a caption. */
export function writeFinalTranscript(dir, captions) {
  const lines = captions.map(caption =>
    JSON.stringify({
      id: caption.id,
      t0: caption.t0,
      t1: caption.t1,
      text: caption.text,
      lang: caption.lang,
      speaker: caption.speaker ?? null,
      speakerConfidence: caption.speakerConfidence ?? null,
      refined: caption.refined,
    }),
  )
  writeFileSync(join(dir, MEETING_FILES.finalTranscript), lines.join('\n') + '\n')
}

/** Meeting ids are directory names; reject anything that could escape ROOT. */
export function validatedMeetingDir(root, id) {
  if (typeof id !== 'string' || !MEETING_ID.test(id)) return null
  const dir = join(root, id)
  return existsSync(dir) ? dir : null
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
  let meta = {}
  try {
    meta = JSON.parse(readFileSync(join(dir, MEETING_FILES.meta), 'utf8'))
  } catch {}
  return {
    id,
    startedAt: meta.startedAt ?? id,
    durationSeconds: meta.durationSeconds ?? null,
    captions: readJsonl(join(dir, MEETING_FILES.transcript)).length,
    minutes: existsSync(join(dir, MEETING_FILES.minutes)),
    refined: existsSync(join(dir, MEETING_FILES.whisperTranscript)),
    diarization: existsSync(join(dir, MEETING_FILES.speakers)),
    // A re-cut is an ordinary meeting with a fresh id, so the page needs this to
    // tell it apart and to offer the original or the re-cut as a pair.
    recutOf: meta.recutOf ?? null,
  }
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
    return dirname(target) === resolvePath(origin.root) ? target : null
  }
  return origin.stateDir
}

/** The directory name of a meeting path, for logs and views. */
export function meetingName(dir) {
  return basename(dir)
}
