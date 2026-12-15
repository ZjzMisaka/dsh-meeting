/** Canonical marketplace metadata stays accurate, concise and PowerShell-safe. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const meta = JSON.parse(readFileSync(join(ROOT, 'tools', 'awesome-entry.json'), 'utf8'))
assert.equal(meta.tarball, 'https://github.com/ZjzMisaka/dsh-meeting/releases/latest/download/dsh-meeting-plugin.tgz')
assert.deepEqual(Object.keys(meta.description), ['en', 'zh'])
for (const [language, description] of Object.entries(meta.description)) {
  assert.equal(description.includes('\n'), false, `${language} description must be one line`)
  assert.equal(description.trim(), description)
  assert.match(description, language === 'en' ? /\.$/ : /。$/, `${language} description must end with a period`)
  assert.match(description, /Windows/)
  assert.match(description, /macOS/)
}
assert.equal(/windows only|仅支持 windows/i.test(JSON.stringify(meta)), false)
assert.match(meta.description.en, /speech recognition and speaker separation run locally/i)
assert.match(meta.description.zh, /语音识别与说话人区分在本机运行/)

// The publishing helper must remain ASCII so Windows PowerShell reads it without BOM.
const script = readFileSync(join(ROOT, 'tools', 'publish-awesome.ps1'), 'utf8')
assert.equal(/[^\x00-\x7F]/.test(script), false, 'publish-awesome.ps1 must stay ASCII')
assert.match(script, /awesome-entry\.json/)

console.log('awesome entry: bilingual description, stable tarball and script encoding passed')
