"""Expected speaker count: engine setting + diarizer numClusters."""
import io

BASE = r'F:\_programming\deepseek\dsh-meeting'


def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new in pairs:
        assert old in s, f'{path}: {old[:70]}'
        s = s.replace(old, new, 1)
    io.open(path, 'w', encoding='utf-8', newline='\n').write(s)
    print('patched', path)


patch(BASE + r'\engine\lib\diarize.js', [
    ("export function createDiarizer({ models, threshold = 0.5 }) {",
     "export function createDiarizer({ models, threshold = 0.5, numClusters = -1 }) {"),
    ("    clustering: { numClusters: -1, threshold },",
     "    clustering: { numClusters: numClusters > 0 ? numClusters : -1, threshold },"),
])

patch(BASE + r'\engine\server.js', [
    ("  diarizationThreshold: 0.5,", "  diarizationThreshold: 0.5,\n  expectedSpeakers: 0,"),
    ("""let diarizer = null
let diarizerThreshold = null

/** Rebuild the diarizer when the sensitivity setting changes. */
function getDiarizer() {
  const threshold = Number(settings.diarizationThreshold ?? 0.5)
  if (!diarizer || diarizerThreshold !== threshold) {
    diarizer = createDiarizer({ models: MODELS, threshold })
    diarizerThreshold = threshold
  }
  return diarizer
}""",
     """let diarizer = null
let diarizerThreshold = null
let diarizerClusters = null

/** Rebuild the diarizer when the sensitivity or speaker-count setting changes. */
function getDiarizer() {
  const threshold = Number(settings.diarizationThreshold ?? 0.5)
  const clusters = Number(settings.expectedSpeakers ?? 0)
  if (!diarizer || diarizerThreshold !== threshold || diarizerClusters !== clusters) {
    diarizer = createDiarizer({ models: MODELS, threshold, numClusters: clusters })
    diarizerThreshold = threshold
    diarizerClusters = clusters
  }
  return diarizer
}"""),
])
