/** Optional Whisper final pass via whisper.cpp (CPU + BLAS build, model large-v3-turbo q5). */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { CJK_WORD, CJK_WORD_SOURCE } from '../../lib/cjk.js'
import { isMeaningfulText } from './text-filter.js'
import { normalizeSource } from './tracks.js'

/** Whisper separates CJK words with spaces; the reader wants them closed up. */
const CJK_SPACING = new RegExp(`(?<=[${CJK_WORD_SOURCE}])\\s+(?=[${CJK_WORD_SOURCE}])`, 'g')

export function whisperPaths(models) {
  const root = join(models, 'whisper')
  return {
    exe: join(root, 'Release', 'whisper-cli.exe'),
    model: join(root, 'ggml-large-v3-turbo-q5_0.bin'),
    cwd: join(root, 'Release'),
  }
}

/**
 * Whisper refinement is wired to the Windows whisper.cpp CLI build only. The
 * macOS sidecars do not ship a whisper binary yet, so the feature is hidden
 * there instead of downloading a Windows executable that can never run.
 */
export function whisperSupported() {
  return process.platform === 'win32'
}

/** @param {string} models */
export function whisperAvailable(models) {
  if (!whisperSupported()) return false
  const { exe, model } = whisperPaths(models)
  return existsSync(exe) && existsSync(model)
}

/**
 * Whisper memorised subtitle corpora, so it "reads" adverts, channel plugs and
 * thank-you cards on silence or music. Anything matching these is discarded.
 */
const BOILERPLATE = [
  /优优独播剧场/i,
  /独播剧场/,
  /字幕由/,
  /字幕组/,
  /本视频/,
  /请不吝点赞/,
  /点赞.{0,4}订阅/,
  /订阅.{0,4}转发/,
  /打赏/,
  /谢谢观看/,
  /感谢观看/,
  /关注.{0,6}(公众号|频道)/,
  /微信公众号/,
  /哔哩哔哩/,
  /bilibili/i,
  /优酷|腾讯视频|爱奇艺|芒果TV/,
  /ご視聴ありがとうございました/,
  /チャンネル登録/,
  /高評価/,
  /^\s*[[(（]?\s*(音乐|音楽|掌声|applause|music|silence)\s*[\])）]?\s*$/i,
]

/** True when a Whisper segment looks like an inserted advert rather than speech. */
export function isHallucination(text) {
  const value = String(text ?? '').trim()
  if (value === '') return true
  if (BOILERPLATE.some(pattern => pattern.test(value))) return true
  // A bare URL or a line of punctuation is never meeting speech.
  if (/^https?:\/\//i.test(value)) return true
  if (!/[\p{L}\p{N}]/u.test(value)) return true
  return false
}

/**
 * Transcribe a 16 kHz mono WAV; returns [{t0,t1,text}].
 * @param {{models: string, wavPath: string, outPrefix: string, threads?: number, language?: string}} options
 */
export function transcribeWithWhisper({ models, wavPath, outPrefix, threads = 14, language = 'auto', onProgress }) {
  const { exe, model, cwd } = whisperPaths(models)
  return new Promise((resolve, reject) => {
    const args = [
      '-m',
      model,
      '-f',
      wavPath,
      '-oj',
      '-of',
      outPrefix,
      '-l',
      language,
      '-t',
      String(threads),
      '-np',
      '-pp',
    ]
    const child = spawn(exe, args, { cwd, windowsHide: true })
    let stderr = ''
    let progressBuffer = ''
    child.stderr.on('data', data => {
      const text = data.toString()
      stderr += text
      if (!onProgress) return
      progressBuffer += text
      let index = progressBuffer.indexOf('\n')
      while (index >= 0) {
        const line = progressBuffer.slice(0, index)
        progressBuffer = progressBuffer.slice(index + 1)
        const match = line.match(/progress\s*=\s*(\d+)%/)
        if (match) onProgress(Math.min(1, Number(match[1]) / 100))
        index = progressBuffer.indexOf('\n')
      }
    })
    child.on('error', reject)
    child.on('exit', code => {
      if (code !== 0) {
        reject(new Error(`whisper-cli exited ${code}: ${stderr.slice(-300)}`))
        return
      }
      try {
        const json = JSON.parse(readFileSync(outPrefix + '.json', 'utf8'))
        const segments = (json.transcription ?? [])
          .map(item => ({
            t0: (item.offsets?.from ?? 0) / 1000,
            t1: (item.offsets?.to ?? 0) / 1000,
            text: String(item.text ?? '').trim(),
          }))
          .filter(segment => !isHallucination(segment.text))
        resolve(segments)
      } catch (error) {
        reject(error)
      } finally {
        try {
          rmSync(outPrefix + '.json', { force: true })
        } catch {}
      }
    })
  })
}

/** Whisper writes half-width punctuation for CJK; restore the full-width forms. */
function normalizeCjk(text) {
  if (!CJK_WORD.test(text)) return text
  return text
    .replace(/,/g, '，')
    .replace(/;/g, '；')
    .replace(/:/g, '：')
    .replace(/\?/g, '？')
    .replace(/!/g, '！')
    .replace(CJK_SPACING, '')
}

/**
 * Attach Whisper text to captions as `refined`, never replacing the original
 * SenseVoice `text`: the original stays the source of truth and the reader
 * chooses when to look at the refined version.
 *
 * A candidate is dropped when it looks like an advert, is empty, or is wildly
 * longer/shorter than the original line (a typical Whisper hallucination).
 *
 * @returns {{changed: number}}
 */
export function assignRefined(captions, segments) {
  const buckets = new Map()
  for (const segment of segments) {
    const source = normalizeSource(segment.source)
    let target = null
    let best = 0
    for (const caption of captions) {
      // A refined line must come from the same recording it is attached to.
      // Legacy flows have no source on either side (null === null).
      if (normalizeSource(caption.source) !== source) continue
      const overlap = Math.min(segment.t1, caption.t1) - Math.max(segment.t0, caption.t0)
      if (overlap > best) {
        best = overlap
        target = caption
      }
    }
    if (!target || best <= 0) continue
    const list = buckets.get(target.id) ?? []
    list.push(segment.text)
    buckets.set(target.id, list)
  }

  let changed = 0
  for (const caption of captions) {
    const texts = buckets.get(caption.id)
    if (!texts || texts.length === 0) continue
    const merged = normalizeCjk(texts.join('').replace(/\s+/g, ' ').trim())
    if (!isMeaningfulText(merged) || isHallucination(merged)) continue
    const originalLength = Math.max(1, String(caption.text ?? '').length)
    const ratio = merged.length / originalLength
    if (ratio > 3 || ratio < 0.25) continue
    if (merged === caption.text) continue
    caption.refined = merged
    changed++
  }
  return { changed }
}
