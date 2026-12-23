# Architecture

This file describes ownership and dependency direction. Feature details and user-facing behaviour belong in the README files.

## Runtime topology

```text
DSH host process
  index.js ── host/* ── HTTP/JSON + WebSocket ── engine process
     │            │                               engine/server.js
     │            └─ DSH tools + LLM calls           ├─ routes/*
     └─ ctx.effect disposers                         ├─ runtime services
                                                     └─ native sidecars

DSH web page
  client.js (built artifact) ── REST/WS on loopback ── engine
       ▲
  src/client.js + src/client/*
```

- `index.js` is the host entry. It resolves state, cache and meeting paths, mints the per-launch engine capability, serves it to the DSH page from the authenticated same-origin route `/dsh-meeting/token`, starts the engine, wires translation/minutes loops and registers `meeting_*` tools. It contains no domain algorithm. The capability is never stored in plugin files or injected into HTML: an index transform can run before this plugin activates, whereas the route is available to the already-loaded page and can rotate after a reload.
- `client.js` is the browser bundle loaded through `window.__ModuleLoader__.load`. Its module ID must equal the package name. Its source is `src/client.js` plus `src/client/*`; build it with `pnpm build:client`. The bundle must run again on every evaluation because the loader invalidates the old factory for HMR.
- `engine/server.js` is the engine process: argument parsing, HTTP dispatch, the `/ingest` WebSocket and shutdown. It composes `engine/runtime.js`; it does not own meeting formats or job logic.
- `engine/routes/*` are transport adapters. They validate request shape, call runtime services and format responses. New business logic should not be added to a route unless it is genuinely HTTP-specific.
- `engine/runtime.js` is currently the composition root and shared state container for routes. Initial recording state lives in `engine/runtime-state.js`, and the `/state` projection is a pure function in `engine/state-view.js`. Re-cut, speaker separation, translation, minutes, refinement, remote-audio and download job state are owned by their services and exposed through views. Remaining flat fields describe the active recording session, its last speaker summary, and the published LLM route cache; they are shared projections rather than independent job flags. New background work should expose a narrow service API instead of adding more ad-hoc fields.
- Native sidecars (`sidecar/*.cs`, `sidecar/macos/**/*.swift`) capture computer audio and draw the overlay. They are separate processes with their own authenticated protocol.

## Shared contracts

`lib/contracts.js` is the single source for:

- loopback host and default port;
- capture source IDs, per-source WAV names and `tracks.json`;
- meeting directory file names and re-cut-related minutes names;
- fresh-install settings defaults and the macOS platform override.

It is pure data so both Node and the browser bundle can import it. Network response shapes and the full meeting snapshot still rely on documentation and tests rather than a runtime schema. Add a contract test before changing any field that crosses a process or survives on disk.

Other shared modules:

- `lib/minutes-verify.js`: deterministic citation checks, audit/digest helpers, prompts and rendering for verified minutes or the unannotated first-pass preview.
- `lib/ai-correction.js`: pure word/CJK-character diff and revised-text validation shared by the engine and host.
- `lib/cjk.js`: language-neutral CJK text helpers.
- `lib/paths.js` and `lib/platform.js`: Node-only path/platform resolution for the host.

## Engine services

`createRuntime(options)` constructs one runtime for one process. It currently exposes services by name:

| Service | Responsibility |
|---|---|
| `capture` | microphone/remote PCM ingest, live captions, final transcript, optional Whisper refinement; opt-in provisional SenseVoice previews (`streamingPreview`, default off) run in a separate worker so they cannot block final captions or translation queue responses |
| `translate` | translation and live AI-correction queue, retries, automatic backfill window, stale-result guard and manual retranslation job state |
| `diarization` | background pyannote community-1 frame-level separation per source track, owns separation activity/progress, and applies aligned caption speaker reports |
| `voiceprints` | explicitly enrolled local speaker profiles with multiple per-source templates, audition clips, the settings library (rename/merge/delete), WeSpeaker embedding worker, opt-in low-priority newest-first live matching, and a separate match step for speakers already separated by diarization |
| `recut` | whole-meeting re-segmentation in a worker, owns re-cut activity/progress, and atomically replaces `recut/` |
| `minutes` | request/result handshake between the page and the host-owned minutes model call: request directory, generating flag, last error and a transient per-meeting preview of the first model result |
| `refinement` | Whisper pass reservation, progress, skip/failure record and completion revision |
| `download` | model-download busy flag, label, byte progress and result |
| `sidecars` | overlay and system-audio child processes; owns the remote-audio port, per-launch token and readiness object |
| `capabilities` | model/runtime availability reported to the page |
| `meetingWork` | exclusive per-meeting write leases; refine, diarize, re-cut, voiceprints and manual retranslation hold one across awaits, while synchronous edits check it before writing |
| `store`, `names`, `settingsStore` | narrow adapters over meeting files, the speaker name book and settings persistence |

All HTTP routes except `/health` and the helper-token `/system-audio/status`
require the engine capability, as a bearer header from the page/host or the
`token` query parameter used by the native overlay. CORS and Origin checks remain
a second boundary; they are not authentication. `host/engine-client.js` and
`src/client/api.js` attach the bearer header, while the overlay and `/ingest`
WebSocket use a query token because browser WebSocket clients cannot set a
header. The browser fetches the capability from the authenticated DSH route,
refreshes it once after a 401, and keeps it out of ordinary HTTP URLs. The token
reaches the engine through its child environment, not argv.

Concurrency rules:

- CPU-heavy ONNX/Whisper work runs in worker threads or separate processes; HTTP handlers should not block on it.
- Long background jobs publish progress through `runtime.broadcast` and `/state`, not through a request held open until completion.
- Engine files use temporary paths and replace/rename for settings, minutes and re-cut output where a crash could otherwise leave a partial result.
- `engine/meeting-files.js` reads raw and final transcripts as a union (final fields win per caption). `withLiveCaptions()` overlays the live objects, and full-file writers use it or the complete stored transcript; the bounded UI window is never the only input to a persistent rewrite. Translation and AI sidecars merge with what is already on disk and replace through `engine/lib/atomic-file.js`.

## Host responsibilities

`host/engine-process.js` spawns, monitors and stops the engine. `host/engine-client.js` is the only HTTP/JSON client used by host loops; its base URL uses the shared host/port contract. `host/llm.js` wraps DSH model discovery and calls. `host/translate-loop.js`, `host/retranslate-loop.js` and `host/minutes.js` run host-side jobs against the engine API. `host/tools.js` exposes transcript/minutes tools to DSH.

Every timer, socket and child process is registered through `ctx.effect`. The disposer sets `lifecycle.disposed`; loops check it before re-arming timers or starting another HTTP request. Do not create import-time side effects in host modules.

## Client responsibilities

`src/client.js` is still the assembly point for the React page, hooks and audio capture. Pure pieces have been extracted under `src/client/`:

- `i18n.js`: three dictionaries and translator fallback;
- `format.js`, `speakers.js`: display and speaker-key helpers;
- `api.js`: the browser HTTP boundary, injectable for tests;
- `notice-policy.js`: notice lifetime/signature rules;
- `mic-recovery.js`: microphone-loss recovery decisions and explicit-choice precedence;
- `resampler.js`, `capture-worklet.js`: audio resampling and the worklet source;
- `text-view.js`: transcript highlights, translation lines, minutes markdown and skip-reason rendering with injected React/theme dependencies;
- `initial-settings.js`: the subset shown before `/settings` answers, derived from shared defaults.

The page receives React from the DSH loader factory through `require('react')`. Extracted modules must not add their own bare runtime imports. The root bundle must remain a self-contained non-module script.

## Compatibility boundaries

These are public contracts and require an explicit migration rather than a cleanup rename:

- DSH bundle metadata in `package.json`, root exports and the client module ID;
- loopback port default and endpoint paths consumed by host tools, tests and the page;
- meeting directory layout, JSONL fields, speaker keys and settings file version;
- native sidecar API and the macOS manifest protocol/hash checks.

See [DATA_FORMATS.md](DATA_FORMATS.md) for persistent formats and [DEVELOPMENT.md](DEVELOPMENT.md) for checks and test layout.
