"""Concurrent per-caption translation with reasoning disabled when supported."""
import io

path = r'F:\_programming\deepseek\dsh-meeting\index.js'
s = io.open(path, encoding='utf-8').read()


def sub(old, new):
    global s
    assert old in s, old[:80]
    s = s.replace(old, new, 1)


sub("""  let cursor = 0
  let lastDir = null
  let busy = false
  let failures = 0""",
    """  let lastDir = null
  let busy = false
  const inFlight = new Set()
  const attempts = new Map()
  const offEffortCache = new Map()""")

sub("""  const translateTargets = async (text, targets, preferred) => {
    const picked = await resolveRoute(preferred)
    if (!picked) { log('no llm route available; translation skipped'); return null }""",
    """  /** Some providers expose an explicit "off" reasoning effort; use it for subtitles. */
  const offEffortFor = async (provider, model) => {
    const key = `${provider}|${model}`
    if (offEffortCache.has(key)) return offEffortCache.get(key)
    let effort
    try {
      const models = await ctx.llm.listModels(provider)
      const found = models.find(item => item.id === model)
      const efforts = found && found.reasoning && Array.isArray(found.reasoning.efforts)
        ? found.reasoning.efforts.map(item => item.id)
        : []
      effort = efforts.includes('off') ? 'off' : undefined
    } catch {
      effort = undefined
    }
    offEffortCache.set(key, effort)
    return effort
  }

  const translateTargets = async (text, targets, preferred) => {
    const picked = await resolveRoute(preferred)
    if (!picked) { log('no llm route available; translation skipped'); return null }
    const effort = await offEffortFor(picked.provider, picked.model)""")

sub("""    for await (const chunk of ctx.llm.stream({
      provider: picked.provider,
      model: picked.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    })) {""",
    """    for await (const chunk of ctx.llm.stream({
      provider: picked.provider,
      model: picked.model,
      ...(effort ? { reasoningEffort: effort } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    })) {""")

start = s.index('  const translationTick = async () => {')
end = s.index('  const timer = setInterval(() => { void translationTick() }, 1200)')
new_tick = '''  const translateOne = async (caption, missing, preferred) => {
    try {
      const translated = await translateTargets(caption.text, missing, preferred)
      if (!translated || Object.keys(translated).length === 0) {
        attempts.set(caption.id, (attempts.get(caption.id) ?? 0) + 1)
        return
      }
      attempts.delete(caption.id)
      await fetch(`http://127.0.0.1:${PORT}/translations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: Object.entries(translated).map(([lang, text]) => ({ id: caption.id, lang, text })) }),
      })
      log(`translated ${caption.id} → ${Object.keys(translated).join(',')}`)
    } catch (error) {
      attempts.set(caption.id, (attempts.get(caption.id) ?? 0) + 1)
      log(`translation failed for ${caption.id}: ${error.message}`)
    }
  }

  const TRANSLATE_CONCURRENCY = 3

  const translationTick = async () => {
    if (busy) return
    busy = true
    try {
      const state = await (await fetch(`http://127.0.0.1:${PORT}/state`)).json()
      if (state.dir !== lastDir) {
        lastDir = state.dir
        inFlight.clear()
        attempts.clear()
      }
      const targets = Array.isArray(state.translateTo) ? state.translateTo : []
      if (targets.length === 0) return
      for (const caption of state.captions ?? []) {
        if (inFlight.size >= TRANSLATE_CONCURRENCY) break
        if (!caption.text || inFlight.has(caption.id)) continue
        const existing = caption.translations ?? {}
        const missing = targets.filter(lang => lang !== caption.lang && !existing[lang])
        if (missing.length === 0) continue
        if ((attempts.get(caption.id) ?? 0) >= 3) continue
        inFlight.add(caption.id)
        void translateOne(caption, missing, state.translateModel).finally(() => inFlight.delete(caption.id))
      }
    } catch (error) {
      log(`translation tick failed: ${error.message}`)
    } finally {
      busy = false
    }
  }

'''
s = s[:start] + new_tick + s[end:]
io.open(path, 'w', encoding='utf-8', newline='\n').write(s)
print('patched translations')
