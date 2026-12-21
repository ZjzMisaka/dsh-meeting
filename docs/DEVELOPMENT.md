# Development

## Toolchain

- Node.js 24 (the DSH runtime ships a compatible Node).
- pnpm 11.28.5, pinned by `packageManager` and `pnpm-lock.yaml`.
- The quality workflow runs on Windows because the WPF sidecar build and native DSP test require it. Individual browser-free JavaScript tests can run on other platforms; macOS-only native bundles are built by the dedicated workflow.

```powershell
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` is the read-only quality gate: ESLint, Prettier and `pnpm test:offline`. The offline suite never loads local model files. Use `pnpm build:client` after changing anything under `src/client/`; `pnpm test:offline` includes a bundle-freshness test.

## Test entry points

`tools/run-tests.mjs` is the single runner for assertion-based checks:

```powershell
pnpm test:offline                         # deterministic; model checks are skipped
pnpm test                                 # may run checks against models/ when present
node tools/run-tests.mjs --models D:\models
node tools/run-tests.mjs --only contracts
```

Checks needing models declare `needs: ['models']`. Checks needing a Windows native binary declare `needs: ['sidecar']`. Rehearsal scripts such as `tools/test-diarize.js` and `tools/test-refine.js` print model output and are intentionally outside the asserting runner.

Test locations/roles:

| File or pattern | Role |
|---|---|
| `tools/test-contracts.mjs` | shared constants, file names, platform defaults and single-source invariants |
| `tools/test-auth-contract.mjs` | authenticated host capability route, browser token refresh and authenticated host/browser engine clients |
| `tools/test-http-contract.mjs` | engine origin/CORS policy, route matching, paging and JSON body limits |
| `tools/test-meeting-paths.mjs` | meeting-id traversal refusal, re-cut lookup, transcript normalization and target resolution |
| `tools/test-meeting-work.mjs`, `tools/test-persistence-merge.js` | exclusive meeting leases, complete transcript/translation merges and atomic replacement |
| `tools/test-docs.mjs` | README tone guardrails, release-reference link and local Markdown targets/headings |
| `tools/test-awesome-entry.mjs` | marketplace metadata accuracy, stable tarball URL and ASCII-safe PowerShell helper |
| `tools/test-runtime-state.mjs` | per-runtime state independence, service-owned re-cut/separation state, `/state` field contract, bounded captions and fallback settings |
| `tools/test-translate-state.mjs` | retry/progress/backfill bookkeeping and manual retranslation job lifecycle without an engine or model |
| `tools/test-minutes-state.mjs` | minutes request/generation/error handshake, directory scoping and meeting deletion cleanup |
| `tools/test-refine-state.mjs` | refinement reservation, monotonic progress, skip/failure records and revision |
| `tools/test-download-state.mjs` | model-download busy flag, progress, completion and failure |
| `tools/test-system-audio-state.mjs` | sidecar-owned remote-audio handshake, token revocation and helper readiness states |
| `tools/test-client-modules.mjs` | browser-free i18n, formatting, speaker-key and HTTP-boundary contracts |
| `tools/test-client-bundle.mjs` | checked-in `client.js` equals a fresh build from `src/client.js` |
| `tools/test-client.cjs`, `tools/test-client-render.js` | loader/wiring and offline rendered page regression |
| `tools/test-notices.mjs`, `tools/test-resampler.mjs`, `tools/test-remote-mixer.mjs` | extracted client behaviour tested directly |
| `tools/test-settings-version.mjs`, `tools/test-mic-settings.mjs`, `tools/test-overlay-setting.mjs` | settings migrations/defaults/patches |
| `tools/test-minutes-*.js` | minutes structure, verification, linking and writes |
| `tools/test-ai-carry.js` | AI correction token edits projected across re-cut ids, splits, merges and file round-trip |
| `tools/test-ai-loop.js`, `tools/test-ai-giveup.js`, `tools/test-translation-binding.js` | AI correction lifecycle, stopping after a failed correction budget, and meeting/text/ticket binding for late translation results |
| `tools/test-voiceprints.js` | v1→v2 migration, multi-template enroll/merge/replace/cap, profile merge, meeting-origin cleanup, conservative matching and public-vector rules |
| `tools/test-voiceprints-service.js` | service file lifecycle: migration write-back, sample files and cleanup, rename, meeting cleanup and clear |
| `tools/test-voiceprints-model.mjs` | real-model enroll, template update, audition samples, swapped-id meeting rematch and live matching |
| `tools/test-diarize-align.js` | frame-to-caption majority, tie, coverage, confidence and renumbering rules |
| `tools/test-diarize-models.mjs` | all model files plus shared ONNX Runtime required; pinned SHA-256 check |
| `tools/test-fast-ahc.mjs` | optimized centroid-linkage AHC matches the original labels on seeded inputs and reports progress |
| `tools/test-diarize-worker.mjs` | 116 s repeated audio through the real worker; staged progress, event-loop responsiveness, two-speaker parity, idle timeout and cancellation |
| `tools/test-diarize.js` | manual model rehearsal for the accuracy-first pipeline (prints turns and aligned caption labels) |
| `tools/test-restore-speaker-names.js` | restart restore order: final speaker/track fields merged before saved source-local names are applied |
| `tools/benchmark-diarization.js` | manual longer-run benchmark; reports RTF and sampled peak RSS |
| `tools/test-*.mjs` / `tools/test-*.js` | domain, engine, host and protocol checks |

## Test-driven change pattern

1. Add or adjust a test and watch it fail for the intended reason.
2. Make the smallest implementation change that passes it.
3. Rebuild the client when its source changed.
4. Run the focused test, then `pnpm check`.

For a UI bug, first see whether a pure helper can cover the rule; otherwise extend the offline render test. For an endpoint change, add/extend the engine or host contract test rather than testing only a route helper.

## Client source layout

`src/client.js` is the DSH loader entry and the remaining page assembly. Pure modules are in `src/client/`, including `text-view.js` whose React element factory and theme values are injected. New pure logic belongs in its own module with a direct unit test. Component view extraction should preserve the single-argument `require('react')` factory contract and the top-level loader registration; do not introduce native ESM/import maps into the shipped browser bundle.

The generated bundle is intentionally unminified so stack traces and the existing structural checks remain meaningful.

## Native checks and manual work

- `pnpm exec powershell -ExecutionPolicy Bypass -File scripts/build-sidecar.ps1` rebuilds the Windows sidecars.
- The macOS helper bundles are built and signed by `.github/workflows/macos-sidecars.yml`.
- `tools/test-engine-host.mjs`, `tools/test-engine-restart.mjs` and `tools/test-translate-loop.js` exercise real host/engine protocol flows and are part of the offline suite.

See [ARCHITECTURE.md](ARCHITECTURE.md) for ownership rules and [DATA_FORMATS.md](DATA_FORMATS.md) for persistent compatibility constraints.
