/**
 * One entry point for the automated checks in tools/.
 *
 * Every test here *asserts*; it exits non-zero when the code is wrong. The two
 * rehearsal scripts — test-diarize.js and test-refine.js — print what a model
 * heard instead of asserting anything, and take a recording and a model
 * directory, so they stay manual:
 *
 *   node tools/test-diarize.js samples/test-two-speakers.wav models
 *   node tools/test-refine.js meetings/<id> models
 *
 *   node tools/run-tests.mjs                   # everything that needs no fixture
 *   node tools/run-tests.mjs --models models    # plus the checks that need a model
 *   node tools/run-tests.mjs --no-models        # deterministic CI run, never load local models
 *   node tools/run-tests.mjs --only diarize-align  # one test, while iterating
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOOLS = dirname(fileURLToPath(import.meta.url))

/** @type {{name: string, file: string, needs?: string[], args?: (fixtures: object) => string[]}[]} */
const TESTS = [
  { name: 'contracts', file: 'test-contracts.mjs' },
  { name: 'auth-contract', file: 'test-auth-contract.mjs' },
  { name: 'http-contract', file: 'test-http-contract.mjs' },
  { name: 'meeting-paths', file: 'test-meeting-paths.mjs' },
  { name: 'meeting-work', file: 'test-meeting-work.mjs' },
  { name: 'persistence-merge', file: 'test-persistence-merge.js' },
  { name: 'docs', file: 'test-docs.mjs' },
  { name: 'awesome-entry', file: 'test-awesome-entry.mjs' },
  { name: 'runtime-state', file: 'test-runtime-state.mjs' },
  { name: 'streaming', file: 'test-streaming.mjs' },
  { name: 'translate-state', file: 'test-translate-state.mjs' },
  { name: 'minutes-state', file: 'test-minutes-state.mjs' },
  { name: 'refine-state', file: 'test-refine-state.mjs' },
  { name: 'download-state', file: 'test-download-state.mjs' },
  { name: 'client-modules', file: 'test-client-modules.mjs' },
  { name: 'client-bundle', file: 'test-client-bundle.mjs' },
  { name: 'filter', file: 'test-filter.js' },
  { name: 'recut-lang', file: 'test-recut-lang.js' },
  { name: 'recut-segments', file: 'test-recut-segments.js' },
  { name: 'fast-ahc', file: 'test-fast-ahc.mjs' },
  {
    name: 'recut-worker',
    file: 'test-recut-worker.mjs',
    needs: ['models'],
    args: ({ models }) => [models],
  },
  { name: 'diarize-align', file: 'test-diarize-align.js' },
  { name: 'diarize-models', file: 'test-diarize-models.mjs' },
  {
    name: 'diarize-worker',
    file: 'test-diarize-worker.mjs',
    needs: ['models'],
    args: ({ models }) => [models],
  },
  {
    name: 'timeline',
    file: 'test-timeline.js',
    needs: ['models', 'samples'],
    args: ({ models, samples }) => [samples, models],
  },
  {
    name: 'streaming-model',
    file: 'test-streaming-model.mjs',
    needs: ['models'],
    args: ({ models }) => [models],
  },
  { name: 'client', file: 'test-client.cjs' },
  { name: 'notices', file: 'test-notices.mjs' },
  { name: 'minutes-title', file: 'test-minutes-title.js' },
  { name: 'minutes-verify', file: 'test-minutes-verify.js' },
  { name: 'client-render', file: 'test-client-render.js' },
  { name: 'mic-settings', file: 'test-mic-settings.mjs' },
  { name: 'mic-recovery', file: 'test-mic-recovery.mjs' },
  { name: 'mic-recovery-client', file: 'test-mic-recovery-client.mjs' },
  { name: 'settings-version', file: 'test-settings-version.mjs' },
  { name: 'overlay-setting', file: 'test-overlay-setting.mjs' },
  { name: 'data-paths', file: 'test-data-paths.mjs' },
  { name: 'system-audio-state', file: 'test-system-audio-state.mjs' },
  { name: 'stale-sidecars', file: 'test-stale-sidecars.mjs' },
  { name: 'ort-runtime', file: 'test-ort-runtime.mjs' },
  { name: 'macos-platform', file: 'test-macos-platform.mjs' },
  { name: 'pack-modes', file: 'test-pack-modes.mjs' },
  { name: 'minutes-target', file: 'test-minutes-target.js' },
  { name: 'minutes-write', file: 'test-minutes-write.js' },
  { name: 'minutes-preview', file: 'test-minutes-preview.js' },
  { name: 'remote-mixer', file: 'test-remote-mixer.mjs' },
  { name: 'tracks-unit', file: 'test-tracks-unit.mjs' },
  { name: 'tracked-speakers', file: 'test-tracked-speakers.mjs' },
  { name: 'restore-speaker-names', file: 'test-restore-speaker-names.js' },
  { name: 'speaker-names-rev', file: 'test-speaker-names-rev.mjs' },
  {
    name: 'tracked-meeting',
    file: 'test-tracked-meeting.mjs',
    needs: ['models'],
    args: ({ models }) => [models],
  },
  { name: 'resampler', file: 'test-resampler.mjs' },
  { name: 'sidecar-dsp', file: 'test-sidecar-dsp.mjs', needs: ['sidecar'] },
  { name: 'ai-correction', file: 'test-ai-correction.js' },
  { name: 'ai-carry', file: 'test-ai-carry.js' },
  { name: 'voiceprints', file: 'test-voiceprints.js' },
  { name: 'voiceprints-service', file: 'test-voiceprints-service.js' },
  {
    name: 'voiceprints-model',
    file: 'test-voiceprints-model.mjs',
    needs: ['models'],
    args: ({ models }) => [models],
  },
  { name: 'ai-loop', file: 'test-ai-loop.js' },
  { name: 'ai-giveup', file: 'test-ai-giveup.js' },
  { name: 'translate-queue', file: 'test-translate-queue.js' },
  { name: 'translate-loop', file: 'test-translate-loop.js' },
  { name: 'translation-binding', file: 'test-translation-binding.js' },
  { name: 'engine-smoke', file: 'smoke-engine.mjs' },
  { name: 'engine-host', file: 'test-engine-host.mjs' },
  { name: 'engine-restart', file: 'test-engine-restart.mjs' },
]

const argv = process.argv.slice(2)
const option = flag => {
  const index = argv.indexOf(flag)
  return index === -1 ? null : (argv[index + 1] ?? '')
}
const REPO = join(TOOLS, '..')
const fixtures = {
  models: argv.includes('--no-models') ? '' : (option('--models') ?? join(REPO, 'models')),
  samples: option('--samples') ?? join(REPO, 'samples', 'test-two-speakers.wav'),
  sidecar: join(REPO, 'sidecar', 'SystemAudio.exe'),
}
const only = option('--only')

/** The first fixture this test needs that is not on disk, if any. */
const missingFor = test => (test.needs ?? []).find(need => !existsSync(fixtures[need] ?? ''))

const selected = TESTS.filter(test => !only || test.name === only)
const results = []

for (const test of selected) {
  const missing = missingFor(test)
  if (missing) {
    results.push({ ...test, status: 'skipped' })
    console.log(`skip  ${test.name}  (needs ${missing})`)
    continue
  }
  const started = Date.now()
  const child = spawnSync(process.execPath, [join(TOOLS, test.file), ...(test.args?.(fixtures) ?? [])], {
    cwd: join(TOOLS, '..'),
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  const elapsed = Date.now() - started
  const output = `${child.stdout ?? ''}${child.stderr ?? ''}`.trimEnd()
  const ok = child.status === 0
  results.push({ ...test, status: ok ? 'passed' : 'failed', detail: `${elapsed}ms` })
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${test.name}  (${elapsed}ms)`)
  if (!ok)
    console.log(
      output
        .split('\n')
        .map(line => `      ${line}`)
        .join('\n'),
    )
}

const passed = results.filter(result => result.status === 'passed').length
const failed = results.filter(result => result.status === 'failed')
const skipped = results.filter(result => result.status === 'skipped').length

console.log(`\n${passed} passed, ${failed.length} failed, ${skipped} skipped`)
if (failed.length > 0) {
  console.log('failed: ' + failed.map(test => test.name).join(', '))
  process.exit(1)
}
