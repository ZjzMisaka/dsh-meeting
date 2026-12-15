/**
 * The re-cut: re-segment a finished recording over the whole file, transcribe the
 * new segments, and write the result into the original meeting's `recut/` child.
 *
 * The original transcript and recording are never modified, and the child's own
 * transcript, speakers, translations and minutes are independent of it. This
 * module also carries the one-time minutes cleanup that has to run before the
 * engine serves a request.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildSegments,
  findChangePoints,
  segmentationAvailable,
  speechRegions,
  transcribeSegments,
} from './lib/recut.js'
import { readWav } from './lib/wav.js'
import { captionId } from './lib/caption.js'
import { MEETING_FILES, meetingIdOf, meetingTracks } from './meeting-files.js'
import { lockedMeetingLanguage } from './settings-store.js'

/**
 * Older minutes ended with a transcript block the engine appended itself.
 * New minutes are text only, so drop that block where it is provably ours:
 * the legacy heading immediately followed by our `<a id="sNNNN">` lines.
 *
 * @param {string} text
 * @returns {string|null} the cleaned text, or null when there is nothing to strip
 */
export function stripLegacyTranscriptBlock(text) {
  const headings = ['## 全文转写', '## 全文文字起こし', '## Full transcript']
  for (const heading of headings) {
    const marker = `\n${heading}\n`
    const at = text.indexOf(marker)
    if (at < 0) continue
    const rest = text.slice(at + marker.length).replace(/^\s*\n/, '')
    if (!/^<a id="s\d{4}"><\/a>/.test(rest)) continue
    return `${text.slice(0, at).replace(/\s+$/, '')}\n`
  }
  return null
}

/**
 * One-time cleanup of the minutes files written by older versions.
 *
 * @param {string} root
 */
export function migrateMinutes(root) {
  let changed = 0
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9]{8}-[0-9]{6}$/.test(entry.name)) continue
      const file = join(root, entry.name, MEETING_FILES.minutes)
      if (!existsSync(file)) continue
      try {
        const text = readFileSync(file, 'utf8')
        const stripped = stripLegacyTranscriptBlock(text)
        if (stripped === null) continue
        writeFileSync(file, stripped)
        changed += 1
      } catch {}
    }
  } catch {}
  if (changed > 0) console.log(`[engine] removed the legacy transcript block from ${changed} minutes file(s)`)
}

/**
 * The language hint a re-cut recognises with, and whether it is a lock.
 *
 * Mirrors the live pass: a locked meeting language wins over the detected one,
 * and with `auto` the engine's own language hint applies. The re-cut used to
 * ignore the setting and always recognise as `auto`, so a locked meeting came
 * out worse after a re-cut than it did while recording.
 *
 * @param {{settings?: object, runtimeLanguage?: string}} options
 * @returns {{language: string, pinLanguage: boolean}}
 */
export function recutLanguage({ settings, runtimeLanguage = 'auto' }) {
  const locked = lockedMeetingLanguage(settings)
  return { language: locked ?? String(runtimeLanguage || 'auto'), pinLanguage: Boolean(locked) }
}

/**
 * Build the re-cut service for one runtime.
 *
 * @param {object} runtime
 */
export function createRecut(runtime) {
  const service = {}

  /**
   * Re-cut a finished meeting into its own `recut/` child directory.
   *
   * The recording is reused from the original in place; the re-cut's transcript,
   * meta, speakers, translations and minutes live under `recut/` and stay
   * independent of the original's. A second run replaces that directory only
   * after the new transcript is complete, so a failed run leaves the old one.
   *
   * @param {string} dir the original meeting directory
   * @returns {Promise<{id: string, captions: number, seconds: number}>}
   */
  service.run = async dir => {
    const { state } = runtime
    const sourceId = meetingIdOf(runtime.root, dir)
    if (!sourceId || sourceId.endsWith('/recut')) throw new Error('the re-cut must start from the original meeting')
    if (!segmentationAvailable(runtime.models)) throw new Error('segmentation model missing')
    const outDir = join(dir, 'recut')
    const tmpDir = join(dir, 'recut.tmp')
    const outId = `${sourceId}/recut`
    // Snapshot the language once: the settings are live and may change mid-run.
    const { language, pinLanguage } = recutLanguage({
      settings: runtime.settings,
      runtimeLanguage: runtime.language,
    })

    state.recutting = true
    state.recutProgress = { phase: 'recut-segmenting', percent: 0 }
    // The page refetches state on every status message, and a meeting has
    // hundreds of segments but only about fifty distinct percentages, so only a
    // change in the number is worth telling it about.
    let lastPercent = -1
    const report = (phase, fraction) => {
      const percent = Math.max(1, Math.min(99, Math.round(fraction * 100)))
      state.recutProgress = { phase, percent }
      if (percent === lastPercent) return
      lastPercent = percent
      runtime.broadcast({
        type: 'status',
        status: state.status,
        dir: state.dir,
        recutting: true,
        progress: state.recutProgress,
      })
    }
    const started = Date.now()
    let regionCount = 0
    let pointCount = 0
    try {
      const sourceTracks = meetingTracks(dir)
      let captions = []
      if (sourceTracks.length > 0) {
        // Re-cut every source on its own timeline. Mixing here would undo the
        // tracking at exactly the stage that is meant to improve recognition.
        const share = 1 / sourceTracks.length
        for (const [index, track] of sourceTracks.entries()) {
          const base = index * share
          const { samples } = readWav(track.path)
          const regions = speechRegions(runtime.models, samples)
          regionCount += regions.length
          // A source with no speech (often a silent remote track) needs no
          // segmentation scan or recognition at all.
          if (regions.length === 0) {
            report('recut-segmenting', base + share * 0.5)
            report('recut-transcribing', base + share * 0.98)
            continue
          }
          report('recut-segmenting', base + share * 0.04)
          const points = await findChangePoints({
            models: runtime.models,
            cacheRoot: runtime.cacheRoot,
            samples,
            onProgress: fraction => report('recut-segmenting', base + share * (0.04 + fraction * 0.46)),
          })
          pointCount += points.length
          const segments = buildSegments(regions, points)
          const own = await transcribeSegments({
            models: runtime.models,
            samples,
            segments,
            language,
            pinLanguage,
            onProgress: fraction => report('recut-transcribing', base + share * (0.5 + fraction * 0.48)),
          })
          for (const caption of own) caption.source = track.source
          captions.push(...own)
        }
        const rank = source => (source === 'mic' ? 0 : 1)
        captions.sort((a, b) => a.t0 - b.t0 || rank(a.source) - rank(b.source) || a.t1 - b.t1)
        captions = captions.map((caption, index) => ({
          ...caption,
          seq: index + 1,
          id: captionId(index + 1),
        }))
      } else {
        const { samples } = readWav(join(dir, MEETING_FILES.audio))
        const regions = speechRegions(runtime.models, samples)
        regionCount = regions.length
        report('recut-segmenting', 0.04)
        const points = await findChangePoints({
          models: runtime.models,
          cacheRoot: runtime.cacheRoot,
          samples,
          onProgress: fraction => report('recut-segmenting', 0.04 + fraction * 0.46),
        })
        pointCount = points.length
        const segments = buildSegments(regions, points)
        captions = await transcribeSegments({
          models: runtime.models,
          samples,
          segments,
          language,
          pinLanguage,
          onProgress: fraction => report('recut-transcribing', 0.5 + fraction * 0.48),
        })
      }
      if (captions.length === 0) throw new Error('the re-cut produced no captions')

      rmSync(tmpDir, { recursive: true, force: true })
      mkdirSync(tmpDir, { recursive: true })
      writeFileSync(
        join(tmpDir, MEETING_FILES.transcript),
        captions.map(caption => JSON.stringify(caption)).join('\n') + '\n',
      )
      writeFileSync(
        join(tmpDir, MEETING_FILES.meta),
        JSON.stringify(
          {
            startedAt: new Date().toISOString(),
            captions: captions.length,
            language,
            note: `Re-cut of ${sourceId}: segmentation redone over the whole recording, then transcribed again.`,
            recutOf: sourceId,
            ...(sourceTracks.length > 0 ? { tracks: sourceTracks.map(track => track.source) } : {}),
          },
          null,
          2,
        ) + '\n',
      )
      // Replace the previous re-cut only now that the new one is complete.
      rmSync(outDir, { recursive: true, force: true })
      renameSync(tmpDir, outDir)

      const seconds = Math.round((Date.now() - started) / 1000)
      console.log(
        `[engine] re-cut ${sourceId} -> ${outId}: ${regionCount} regions, ${pointCount} change points, ${captions.length} captions, ${seconds}s`,
      )
      return { id: outId, captions: captions.length, seconds }
    } catch (error) {
      rmSync(tmpDir, { recursive: true, force: true })
      throw error
    } finally {
      state.recutting = false
      state.recutProgress = null
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir, recutting: false, progress: null })
    }
  }

  return service
}
