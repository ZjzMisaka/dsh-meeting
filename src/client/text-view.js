/**
 * Transcript and minutes text rendering helpers. React and theme values are
 * supplied by the client entry so this module stays browser- and test-friendly.
 */
import { displayText } from './format.js'

export function createTextView({ h, LANGS, LANG_TAGS, domKey, stripAnchors, ACCENT, TRANSLATION_COLOR }) {
  /** Engine skip codes, said in the page's language. */
  const skippedReason = (t, skipped) => {
    if (!skipped) return ''
    if (skipped.code === 'off') return t('reasonOff')
    if (skipped.code === 'no-model') return t('reasonNoModel')
    if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
    return t('reasonFailed')
  }

  /** The translations of one caption, tagged and in a stable language order. */
  const translationLines = caption => {
    const map = caption.translations || {}
    const order = LANGS.map(lang => lang.code)
    return Object.keys(map)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map(lang =>
        h(
          'div',
          {
            key: domKey('t', lang),
            style: { fontSize: 12.5, color: TRANSLATION_COLOR, marginTop: 1 },
          },
          h('span', { style: { fontWeight: 600, marginRight: 4 } }, LANG_TAGS[lang] || lang),
          map[lang],
        ),
      )
  }

  /** Wrap every occurrence of `query` in a highlight, keeping the text intact. */
  const highlightMatches = (text, query) => {
    const value = String(text || '')
    if (!query) return value
    const lower = value.toLowerCase()
    const parts = []
    let last = 0
    let at = lower.indexOf(query)
    let key = 0
    while (at >= 0) {
      if (at > last) parts.push(value.slice(last, at))
      parts.push(
        h(
          'mark',
          {
            key: domKey('m', key++),
            style: { background: 'rgba(250,204,21,.38)', color: 'inherit', borderRadius: 3, padding: '0 1px' },
          },
          value.slice(at, at + query.length),
        ),
      )
      last = at + query.length
      at = lower.indexOf(query, last)
    }
    if (parts.length === 0) return value
    if (last < value.length) parts.push(value.slice(last))
    return parts
  }

  /**
   * Raw plus AI revision as a coloured diff. Deletions are struck-through red
   * and insertions green, so the final wording stays readable without hiding
   * what the recognizer originally produced.
   */
  const renderCaptionText = (caption, query) => {
    const spans = caption?.ai?.diff
    if (!Array.isArray(spans) || spans.length === 0) return highlightMatches(displayText(caption), query)
    const out = []
    for (let index = 0; index < spans.length; index++) {
      const span = spans[index]
      const text = typeof span?.text === 'string' ? span.text : ''
      if (!text) continue
      const content = span.op === 'del' ? text : query ? highlightMatches(text, query) : text
      if (span.op === 'del') {
        out.push(
          h(
            'span',
            {
              key: domKey('d', index),
              style: {
                color: '#f87171',
                background: 'rgba(248,113,113,.12)',
                textDecoration: 'line-through',
              },
            },
            content,
          ),
        )
      } else if (span.op === 'ins') {
        out.push(
          h(
            'span',
            {
              key: domKey('d', index),
              style: { color: '#86efac', background: 'rgba(134,239,172,.14)', fontWeight: 600 },
            },
            content,
          ),
        )
      } else {
        out.push(h('span', { key: domKey('d', index) }, content))
      }
    }
    return out.length > 0 ? out : displayText(caption)
  }

  /**
   * Inline markdown: generated minutes anchors become jump buttons, and
   * generated verification annotations get a warning treatment. Model text is
   * escaped before it reaches this function, so corner brackets here are ours.
   */
  const inline = (text, onJump) => {
    text = stripAnchors(text)
    const parts = []
    const pattern = /\[([^\]]+)\]\(#([^)]+)\)|〔([^〕]+)〕/g
    let last = 0
    let match
    let index = 0
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > last) parts.push(text.slice(last, match.index))
      if (match[1] !== undefined) {
        const label = match[1]
        const target = match[2]
        parts.push(
          h(
            'button',
            {
              key: domKey('a', index++),
              type: 'button',
              onClick: () => onJump(target),
              style: {
                border: 'none',
                background: 'transparent',
                padding: 0,
                cursor: 'pointer',
                color: ACCENT,
                font: 'inherit',
                textDecoration: 'underline',
                textUnderlineOffset: 2,
              },
            },
            label,
          ),
        )
      } else {
        parts.push(
          h(
            'span',
            {
              key: domKey('a', index++),
              style: {
                color: 'inherit',
                background: 'rgba(245,158,11,.14)',
                border: '1px solid rgba(217,119,6,.30)',
                borderRadius: 4,
                padding: '0 3px',
                fontSize: '0.92em',
              },
            },
            match[0],
          ),
        )
      }
      last = pattern.lastIndex
    }
    if (last < text.length) parts.push(text.slice(last))
    return parts.length ? parts : text
  }

  /** Render the markdown subset the engine writes: headings, tables, bullets. */
  const renderMarkdown = (markdown, onJump) => {
    const lines = markdown.split('\n')
    const out = []
    let key = 0
    let table = null
    const flushTable = () => {
      if (!table) return
      const rows = table.filter(row => !/^\|[\s:|-]+\|$/.test(row))
      out.push(
        h(
          'div',
          { key: key++, style: { margin: '6px 0 12px' } },
          rows.map((row, index) => {
            const cells = row
              .replace(/^\||\|$/g, '')
              .split('|')
              .map(cell => cell.trim())
            return h(
              'div',
              {
                key: index,
                style: {
                  display: 'grid',
                  gridTemplateColumns: `repeat(${cells.length}, minmax(0,1fr))`,
                  gap: 10,
                  padding: '5px 8px',
                  borderBottom: '1px solid rgba(127,127,127,.14)',
                  fontWeight: index === 0 ? 600 : 400,
                  fontSize: 13,
                },
              },
              cells.map((cell, cellIndex) => h('span', { key: cellIndex }, inline(cell, onJump))),
            )
          }),
        ),
      )
      table = null
    }
    for (const raw of lines) {
      const line = stripAnchors(raw).replace(/^\s+/, '').trimEnd()
      if (line.startsWith('|')) {
        table = table || []
        table.push(line.trim())
        continue
      }
      flushTable()
      if (!line.trim()) {
        out.push(h('div', { key: key++, style: { height: 6 } }))
        continue
      }
      if (line.startsWith('# '))
        out.push(
          h(
            'div',
            { key: key++, style: { fontSize: 19, fontWeight: 700, margin: '4px 0 10px' } },
            inline(line.slice(2), onJump),
          ),
        )
      else if (line.startsWith('## '))
        out.push(
          h(
            'div',
            { key: key++, style: { fontSize: 15, fontWeight: 600, margin: '14px 0 6px' } },
            inline(line.slice(3), onJump),
          ),
        )
      else if (line.startsWith('### '))
        out.push(
          h(
            'div',
            { key: key++, style: { fontSize: 14, fontWeight: 600, margin: '10px 0 4px' } },
            inline(line.slice(4), onJump),
          ),
        )
      else if (line.startsWith('> '))
        out.push(
          h(
            'div',
            {
              key: key++,
              style: {
                opacity: 0.65,
                fontSize: 12,
                margin: '2px 0 10px',
                paddingLeft: 10,
                borderLeft: '2px solid rgba(127,127,127,.4)',
              },
            },
            inline(line.slice(2), onJump),
          ),
        )
      else if (line.startsWith('- '))
        out.push(
          h(
            'div',
            { key: key++, style: { display: 'flex', gap: 8, margin: '3px 0' } },
            h('span', { style: { opacity: 0.5 } }, '•'),
            h('span', null, inline(line.slice(2), onJump)),
          ),
        )
      else if (line.startsWith('---'))
        out.push(h('div', { key: key++, style: { borderTop: '1px solid rgba(127,127,127,.25)', margin: '14px 0' } }))
      else out.push(h('div', { key: key++, style: { margin: '4px 0' } }, inline(line, onJump)))
    }
    flushTable()
    return out
  }

  return { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown }
}
