/** Structural check for client.js: locale dictionaries, slot wiring, component render. */
const fs = require('node:fs')
const path = require('node:path')

const file = path.join(__dirname, '..', 'client.js')
const code = fs.readFileSync(file, 'utf8')
let captured = null
const windowStub = {
  __ModuleLoader__: {
    load: definition => {
      captured = definition
    },
  },
}

const React = {
  createElement: () => null,
  Fragment: 'Fragment',
  useState: value => [value, () => {}],
  useEffect: () => {},
  useMemo: fn => fn(),
  useRef: () => ({ current: null }),
  useCallback: fn => fn,
}

const requireStub = name => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
}

new Function('window', 'require', code)(windowStub, requireStub)
if (!captured) throw new Error('module loader was not invoked')
// The loader keys modules by package name; taking it from the manifest keeps
// this check honest when the package is renamed.
const packageName = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).name
if (captured.id !== packageName) throw new Error(`unexpected id ${captured.id}, want ${packageName}`)

const mod = captured.factory(requireStub)
if (!Array.isArray(mod.inject) || !mod.inject.includes('slots') || !mod.inject.includes('locale')) {
  throw new Error('missing slots/locale injection')
}

let dictionaries = null
const registrations = []
const ctx = {
  effect: factory => {
    const dispose = factory()
    return dispose
  },
  locale: {
    register: (ns, dict) => {
      if (ns !== 'meeting') throw new Error('wrong namespace')
      dictionaries = dict
    },
    bind: () => key => `t:${key}`,
  },
  slots: {
    inject: (owner, callback) => {
      registrations.push({ owner })
      callback()
    },
    register: (options, component) => {
      registrations.push({ options, component })
    },
  },
}
mod.apply(ctx)

if (!dictionaries) throw new Error('no dictionaries registered')
const languages = Object.keys(dictionaries)
if (languages.join(',') !== 'zh,en,ja') throw new Error(`unexpected languages: ${languages.join(',')}`)
const reference = Object.keys(dictionaries.zh).sort().join(',')
for (const language of languages) {
  const keys = Object.keys(dictionaries[language]).sort().join(',')
  if (keys !== reference) throw new Error(`${language} keys differ from zh`)
}
// The two automatic speaker labels should look like a matched pair. Equal
// character counts keep the speaker chips aligned; the number is appended to
// both, so compare the prefixes before the shared {n} placeholder.
for (const language of languages) {
  const prefix = key => dictionaries[language][key].replace(/ \{n\}$/, '')
  const mic = [...prefix('micSpeaker')]
  const remote = [...prefix('remoteSpeaker')]
  if (mic.length !== remote.length) {
    throw new Error(`${language} speaker labels differ in length: ${mic.length} vs ${remote.length}`)
  }
}

// Every literal t('key') must exist; a typo otherwise renders the raw key.
const used = new Set([...code.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map(match => match[1]))
const missing = [...used].filter(key => !(key in dictionaries.zh))
if (missing.length > 0) throw new Error(`missing dictionary keys: ${missing.join(', ')}`)

const byName = name => registrations.find(r => r.options && r.options.name === name)
const page = byName('main')
if (!page || page.options.key !== 'meeting') throw new Error('missing main page registration')

const entry = byName('sidebar.panellist')
if (!entry) throw new Error('missing sidebar entry')
if (entry.options.id !== 'meeting') throw new Error('wrong sidebar id')
if (entry.options.locale !== 'meeting') throw new Error('sidebar locale not bound')
if (typeof entry.options.label !== 'function') throw new Error('sidebar label must be a thunk')
const label = entry.options.label()
if (typeof label !== 'string' || label.length === 0) throw new Error('sidebar label thunk returned nothing')

if (!byName('shell.overlay')) throw new Error('missing microphone keeper')

entry.component({ size: 18, active: false })
page.component({ t: key => key })
console.log(
  `client module ok: ${captured.id} → main#${page.options.key}, sidebar "${label}", ${languages.join('+')} (${Object.keys(dictionaries.en).length} keys)`,
)
