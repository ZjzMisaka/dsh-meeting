/**
 * The CPU-heavy half of a re-cut, kept separate from the job's runtime state so
 * the engine can run it on a worker thread.
 *
 * Reading the recording, running the whole-file VAD, scanning the segmentation
 * model and re-transcribing every segment used to share the engine's only
 * thread. On a slower machine that left `/state` and every other request waiting
 * behind the job. The worker owns all of that here; the engine keeps answering
 * and only receives progress messages and the finished captions.
 */
import { captionId } from './caption.js'
import { buildSegments, findChangePoints, speechRegions, transcribeSegments } from './recut.js'
import { readWav } from './wav.js'

/**
 * @param {{models: string, cacheRoot: string,
 *          tracks: Array<{source: string, path: string}>, audioPath: string,
 *          language?: string, pinLanguage?: boolean,
 *          onProgress?: (phase: string, fraction: number) => void}} options
 * @returns {Promise<{captions: Array<object>, regionCount: number, pointCount: number}>}
 */
export async function runRecutCore({
  models,
  cacheRoot,
  tracks = [],
  audioPath,
  language = 'auto',
  pinLanguage = false,
  onProgress = () => {},
}) {
  let captions = []
  let regionCount = 0
  let pointCount = 0

  if (tracks.length > 0) {
    // Re-cut every source on its own timeline. Mixing here would undo the
    // tracking at exactly the stage that is meant to improve recognition.
    const share = 1 / tracks.length
    for (const [index, track] of tracks.entries()) {
      const base = index * share
      const { samples } = readWav(track.path)
      const regions = speechRegions(models, samples, fraction =>
        onProgress('recut-segmenting', base + share * 0.04 * fraction),
      )
      regionCount += regions.length
      // A source with no speech (often a silent remote track) needs no
      // segmentation scan or recognition at all.
      if (regions.length === 0) {
        onProgress('recut-segmenting', base + share * 0.5)
        onProgress('recut-transcribing', base + share * 0.98)
        continue
      }
      onProgress('recut-segmenting', base + share * 0.04)
      const points = await findChangePoints({
        models,
        cacheRoot,
        samples,
        onProgress: fraction => onProgress('recut-segmenting', base + share * (0.04 + fraction * 0.46)),
      })
      pointCount += points.length
      const segments = buildSegments(regions, points)
      const own = await transcribeSegments({
        models,
        samples,
        segments,
        language,
        pinLanguage,
        onProgress: fraction => onProgress('recut-transcribing', base + share * (0.5 + fraction * 0.48)),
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
    const { samples } = readWav(audioPath)
    const regions = speechRegions(models, samples, fraction => onProgress('recut-segmenting', 0.04 * fraction))
    regionCount = regions.length
    onProgress('recut-segmenting', 0.04)
    const points = await findChangePoints({
      models,
      cacheRoot,
      samples,
      onProgress: fraction => onProgress('recut-segmenting', 0.04 + fraction * 0.46),
    })
    pointCount = points.length
    const segments = buildSegments(regions, points)
    captions = await transcribeSegments({
      models,
      samples,
      segments,
      language,
      pinLanguage,
      onProgress: fraction => onProgress('recut-transcribing', 0.5 + fraction * 0.48),
    })
  }

  if (captions.length === 0) throw new Error('the re-cut produced no captions')
  return { captions, regionCount, pointCount }
}
