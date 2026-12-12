/** Language-pinned refinement: transcribe each same-language run with its own language. */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeLang } from './caption.js'
import { WavWriter } from './wav.js'
import { transcribeWithWhisper } from './whisper.js'

const PAD = 0.2
const RUN_GAP = 3.0
const SUPPORTED = new Set(['zh', 'ja', 'en'])

/**
 * Whisper's language is fixed for a whole file, so a mixed zh/ja meeting must be
 * split into same-language runs before refinement. Two full-file passes were
 * slower and compaction merged separate utterances; per-run files map back
 * exactly and never ask Whisper to decode Japanese as Chinese.
 *
 * @param {{models: string, samples: Float32Array, captions: Array<{t0:number,t1:number,lang?:string}>,
 *          dir: string, threads?: number}} options
 * @returns {Promise<Array<{t0:number,t1:number,text:string,lang:string}>>}
 */
export async function transcribeByLanguage({ models, samples, captions, dir, threads = 14, onProgress }) {
  const totalSeconds = samples.length / 16000
  const groups = new Map()
  for (const caption of captions) {
    const lang = (normalizeLang(caption.lang) ?? '').toLowerCase()
    if (!SUPPORTED.has(lang)) continue
    const list = groups.get(lang) ?? []
    list.push([Math.max(0, caption.t0 - PAD), Math.min(totalSeconds, caption.t1 + PAD)])
    groups.set(lang, list)
  }

  const plan = []
  for (const [lang, intervals] of groups) {
    for (const [start, end] of mergeIntervals(intervals, RUN_GAP)) plan.push({ lang, start, end })
  }
  const total = plan.reduce((sum, run) => sum + Math.max(0.001, run.end - run.start), 0)
  let done = 0

  const results = []
  for (const { lang, start, end } of plan) {
    {
      const from = Math.floor(start * 16000)
      const to = Math.min(samples.length, Math.floor(end * 16000))
      if (to - from < 8000) continue

      const wavPath = join(dir, `whisper-${lang}.wav`)
      const writer = new WavWriter(wavPath)
      writer.write(samples.subarray(from, to))
      writer.close()

      try {
        const segments = await transcribeWithWhisper({
          models,
          wavPath,
          outPrefix: join(dir, `whisper-${lang}`),
          threads,
          language: lang,
          onProgress: fraction => {
            if (!onProgress) return
            onProgress(Math.min(1, (done + fraction * (end - start)) / total))
          },
        })
        for (const segment of segments) {
          results.push({
            t0: start + segment.t0,
            t1: Math.min(end, start + segment.t1),
            text: segment.text,
            lang,
          })
        }
      } catch (error) {
        console.error(`[whisper] ${lang} run ${start.toFixed(1)}-${end.toFixed(1)} failed:`, error.message)
      } finally {
        try {
          rmSync(wavPath, { force: true })
        } catch {}
        try {
          rmSync(join(dir, `whisper-${lang}.json`), { force: true })
        } catch {}
      }
    }
    done += Math.max(0.001, end - start)
    if (onProgress) onProgress(Math.min(1, done / total))
  }

  results.sort((a, b) => a.t0 - b.t0)
  return results
}

function mergeIntervals(intervals, tolerance) {
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0])
  const merged = []
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1] + tolerance) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}
