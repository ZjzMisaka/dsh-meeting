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
import { Worker } from 'node:worker_threads'
import { carryAiCorrections } from './lib/ai-carry.js'
import { hostModulesDir } from './lib/deps.js'
import { segmentationAvailable } from './lib/recut.js'
import { MEETING_FILES, meetingIdOf, meetingTracks, readMeetingCaptions } from './meeting-files.js'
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
 * The live pass and the re-cut share the rule: a locked meeting language wins,
 * and with `auto` the engine's own language hint applies.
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
  let active = false
  let progress = null

  /** Whether a worker is currently re-cutting a meeting. */
  service.isActive = () => active
  /** Immutable view of this service's activity and last progress. */
  service.view = () => ({ active, progress })

  /**
   * Re-cut a finished meeting into its own `recut/` child directory.
   *
   * The recording is reused from the original in place; the re-cut's transcript,
   * meta, speakers, translations and minutes live under `recut/` and stay
   * independent of the original's. Live AI revisions are the exception: their
   * token edits are carried onto aligned new captions before the directory is
   * swapped in. A second run replaces that directory only after the new
   * transcript is complete, so a failed run leaves the old one.
   *
   * @param {string} dir the original meeting directory
   * @returns {Promise<{id: string, captions: number, seconds: number,
   *                    aiCorrections: {source: number, carried: number, missed: number}}>}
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
    const lease = runtime.meetingWork.acquire(dir, 'recut')
    if (!lease) throw new Error('meeting-busy')

    active = true
    progress = { phase: 'recut-segmenting', percent: 0 }
    // The page refetches state on every status message, and a meeting has
    // hundreds of segments but only about fifty distinct percentages, so only a
    // change in the number is worth telling it about.
    let lastPercent = -1
    const report = (phase, fraction) => {
      const percent = Math.max(1, Math.min(99, Math.round(fraction * 100)))
      progress = { phase, percent }
      if (percent === lastPercent) return
      lastPercent = percent
      runtime.broadcast({
        type: 'status',
        status: state.status,
        dir: state.dir,
        recutting: true,
        progress,
      })
    }
    const started = Date.now()
    try {
      // Tell the page the job has started before the worker does anything heavy.
      // The yield lets the status frame and a `/state` request leave this event
      // loop before the worker starts loading models.
      report('recut-segmenting', 0)
      await new Promise(resolve => setImmediate(resolve))
      const sourceTracks = meetingTracks(dir)
      const { captions, regionCount, pointCount } = await runRecutWorker({
        models: runtime.models,
        cacheRoot: runtime.cacheRoot,
        tracks: sourceTracks.map(track => ({ source: track.source, path: track.path })),
        audioPath: join(dir, MEETING_FILES.audio),
        language,
        pinLanguage,
        onProgress: report,
      })

      const sourceCaptions = readMeetingCaptions(dir)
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
      const aiCorrections = carryAiCorrections({
        sourceDir: dir,
        targetDir: tmpDir,
        sourceCaptions,
        targetCaptions: captions,
      })
      // Replace the previous re-cut only now that the new one is complete.
      rmSync(outDir, { recursive: true, force: true })
      renameSync(tmpDir, outDir)

      const seconds = Math.round((Date.now() - started) / 1000)
      console.log(
        `[engine] re-cut ${sourceId} -> ${outId}: ${regionCount} regions, ${pointCount} change points, ${captions.length} captions, ${seconds}s` +
          (aiCorrections.carried > 0
            ? `, ${aiCorrections.carried}/${aiCorrections.source} AI corrections carried`
            : ''),
      )
      return { id: outId, captions: captions.length, seconds, aiCorrections }
    } catch (error) {
      rmSync(tmpDir, { recursive: true, force: true })
      throw error
    } finally {
      active = false
      progress = null
      runtime.meetingWork.release(lease)
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir, recutting: false, progress: null })
    }
  }

  return service
}

/**
 * Run a re-cut on a worker thread. The worker sends only coarse progress and the
 * finished captions back, so this thread stays available for `/state`, recording
 * and the rest of the HTTP surface while the VAD and recognisers work.
 */
function runRecutWorker({ models, cacheRoot, tracks, audioPath, language, pinLanguage, onProgress }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./lib/recut-worker.js', import.meta.url), {
      workerData: {
        models,
        cacheRoot,
        tracks,
        audioPath,
        language,
        pinLanguage,
        hostModules: hostModulesDir(),
      },
    })
    let settled = false
    const finish = async (settle, value) => {
      if (settled) return
      settled = true
      // Stop the worker before settling: its native model files must be released
      // before the caller can finish and clean up the job's sandbox.
      try {
        await worker.terminate()
      } catch {}
      settle(value)
    }
    worker.on('message', message => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'progress') {
        onProgress(message.phase, message.fraction)
        return
      }
      if (message.type === 'done') {
        void finish(resolve, message.result)
        return
      }
      if (message.type === 'error') {
        const error = new Error(message.message || 're-cut worker failed')
        if (message.stack) error.stack = message.stack
        void finish(reject, error)
      }
    })
    worker.on('error', error => void finish(reject, error))
    worker.on('exit', code => {
      if (!settled) void finish(reject, new Error(`re-cut worker exited (${code}) without a result`))
    })
  })
}
