/** Documentation guardrails: neutral current-state wording and live local links. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const read = name => readFileSync(join(ROOT, name), 'utf8')
const readmes = ['README.md', 'README.en.md', 'README.ja.md']

// Release mechanics belong in docs/RELEASING.md; READMEs give the current
// overview and link there instead of narrating the state of a past change.
const obsoleteNarration = [
  '纪要现在有',
  '新的 macOS 助手',
  '本次源码更新后',
  '仍作为兼容参数接受',
  'The new macOS helper',
  'not rebuilt after this source update',
  'minutes are one model call',
  '新しい macOS ヘルパー',
  '今回のソース更新後',
  'MACOS_CERT_P12',
  'MACOS_NOTARY_ISSUER_ID',
]
for (const name of readmes) {
  const text = read(name)
  for (const phrase of obsoleteNarration) {
    assert.equal(text.includes(phrase), false, `${name} contains outdated/changelog wording: ${phrase}`)
  }
  assert.match(text, /\[[^\]]+\]\(docs\/RELEASING\.md\)/, `${name} links to the release reference`)
  assert.match(text, /^### Windows$/m, `${name} documents the Windows installation path`)
  assert.match(text, /^### macOS$/m, `${name} documents the macOS installation path`)

  // Check every relative Markdown link target so moving details out of README
  // cannot leave a broken reference in any language.
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]
    if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue
    const [path, anchor] = target.split('#')
    if (!path || !path.endsWith('.md')) continue
    const full = join(ROOT, path)
    assert.equal(existsSync(full), true, `${name} links to missing document: ${target}`)
    if (anchor) {
      const headings = read(path)
        .split('\n')
        .filter(line => line.startsWith('#'))
        .map(line =>
          line
            .replace(/^#+\s*/, '')
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s-]/gu, '')
            .replace(/\s+/g, '-'),
        )
      assert.ok(headings.includes(anchor.toLowerCase()), `${name} links to missing heading: ${target}`)
    }
  }
}

console.log('docs: languages link to live references and READMEs use current-state wording')
