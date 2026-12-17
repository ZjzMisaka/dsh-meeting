/** Display constants and pure formatting helpers used across client views. */

/** The three languages the engine speaks; `short` labels the chips and tags. */
export const LANGS = [
  { code: 'zh', short: '中', name: '中文' },
  { code: 'ja', short: '日', name: '日本語' },
  { code: 'en', short: 'EN', name: 'English' },
]
export const LANG_TAGS = Object.fromEntries(LANGS.map(lang => [lang.code, lang.short]))
/** The shared `<datalist>` id behind the speaker rename field. */
export const NAME_LIST_ID = 'speaker-names'

/** React key or DOM id in one `prefix-id` shape. */
export const domKey = (prefix, value) => `${prefix}-${value}`

/** Minutes files carry `<a id="…"></a>` anchors next to their headings. */
export const stripAnchors = text => String(text).replace(/<a\s+id="[^"]*"><\/a>/gi, '')

/** The wording shown to the reader: AI revised text when present, raw ASR otherwise. */
export const displayText = caption =>
  caption && caption.ai && typeof caption.ai.text === 'string' && caption.ai.text
    ? caption.ai.text
    : String(caption?.text ?? '')

export function fmtTime(seconds) {
  const m = Math.floor((seconds || 0) / 60)
  const s = Math.floor((seconds || 0) % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
