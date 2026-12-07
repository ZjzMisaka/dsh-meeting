/** Temporary: log what the translation loop dispatches. */
import fs from 'node:fs'

const path = 'F:/_programming/deepseek/dsh-meeting/index.js'
const text = fs.readFileSync(path, 'utf8')
const anchor = '        if ((attempts.get(caption.id) ?? 0) >= 3) continue'
if (!text.includes(anchor)) throw new Error('anchor not found')
const insert = `${anchor}\n        log(\`dispatch \${caption.id} lang=\${caption.lang} missing=\${missing.join(',')} targets=\${targets.join(',')}\`)`
fs.writeFileSync(path, text.replace(anchor, insert), 'utf8')
console.log('debug log added')
