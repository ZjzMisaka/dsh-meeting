# dsh-meeting

Meeting plugin: real-time transcription and multilingual captions in a floating overlay, voiceprint-based speaker separation with labels, and minutes whose time anchors jump back to the original transcript.

English | [中文](README.md) | [日本語](README.ja.md)

![Floating captions: Japanese source with Chinese and English translations](docs/overlay-multilang.png)

## Features

| Capability | Details |
|---|---|
| Recording | The microphone and optional computer-output tracks are saved as separate 16 kHz mono WAVs on one capture timeline, plus a compatibility mix |
| Remote meeting | On by default on Windows (fresh macOS installs keep it off; enable it in Settings → Audio); records the computer output as its own remote track, transcribed and speaker-separated independently from the microphone; if system audio is not ready, the meeting uses the microphone only and says so |
| Live captions | Silero VAD + SenseVoice-Small for Chinese / Japanese / English / Cantonese / Korean, about 0.8–1.5 s behind on CPU |
| Floating overlay | A separate window: transparent, always on top, click-through; the last three captions, with one translated line per target |
| Translation | One model call per caption, multiple targets (zh / ja / en), each translation tagged by language; gaps are filled automatically only within 30 minutes of the meeting ending, and **Retranslate** redoes the whole meeting with its own (optionally thinking) model; failures can be retried |
| Speaker separation | After the meeting, press **Separate speakers**: each track is embedded and clustered independently and gets “Microphone speaker 1/2” or “Remote-end speaker 1/2”. Each source has its own expected count; a rejected result on one track leaves the other intact; you can re-run or delete it |
| Re-cut | Press **Generate re-cut** when there is none, or **Re-cut** to replace the existing one: the whole recording is segmented again (splitting turns and joining sentences the live pass split) and transcribed again into the original’s `recut/` child; the recording is shared, while translations, minutes, speakers and refinement stay independent |
| Caption playback | Press ▶ at the start of a line to hear that caption; press it again to stop. Only the needed audio span is read |
| Transcript search | Search the transcript from the box above it; matches are highlighted with a 3/17 counter, Enter / Shift+Enter jump between them, Esc clears |
| Refinement | Optional Whisper pass per same-language run so mixed Chinese/Japanese keeps each language; tracked meetings refine each source separately and only attach text to the same source |
| Automatic minutes | A brief (a paragraph, plus a short topic outline for long meetings), then summary, decisions, action items and open questions. Structured candidate claims are checked against real caption ids and exact transcript quotes, then separately checked for semantic support. Only verified claims enter the main minutes with links back to their lines; the transcript stays on its own tab |
| Reading page | A “Meeting” entry in the left sidebar, with Transcript and Minutes tabs; the original text comes first and refinement opens on demand |
| i18n | The UI follows the DSH language (Chinese / English / Japanese) |
| History | Lists saved meetings by time, with the minutes title after the timestamp when the original or its re-cut has minutes (a title-less original falls back to the re-cut's, and the minutes badge lights when either version has minutes; a re-cut lives in its `recut/` child and is not listed separately; open it from **Open re-cut**), reopens their transcript and minutes, and deletes several at once |
| Speaker names | Click a speaker chip to rename it, move that caption to another speaker, or merge a speaker into another; the result is saved with the meeting |
| Name book | Remembers the names you assign and suggests them next time; removable in Settings; no voiceprints are stored |

| Meeting page | Minutes |
|---|---|
| ![Meeting page: transcript, translation and speakers](docs/main.png) | ![Minutes: brief, summary, decisions and actions](docs/minutes.png) |

## Install

### 1. Install the plugin

The plugin is published on npm — one command installs it with the overlay sidecar, the engine and its dependencies:

```powershell
dsh plugin --profile web add dsh-meeting-plugin
```

Installing from a source directory works too:

1. Put this folder anywhere;
2. In DSH open **Plugins → Add plugin** and pick the folder;
3. Refresh the DSH window.

A **Meeting** entry appears in the left sidebar. The engine listens on `127.0.0.1:41871` only.

If you install from a source directory (`dsh plugin add <dir>`, recorded by pnpm as `link:`), dependencies are not installed. DSH ships `ws` and `sherpa-onnx-node`, and the engine falls back to those copies, so hosts that ship them need nothing extra; a host without those packages needs `pnpm install --prod` in that directory. Installing from the release tarball always installs dependencies.

### 2. Download models from Settings

Click **Meeting** in the sidebar, then open **⚙ Settings** at the top right and find “Local models”:

| Part | Size | Required |
|---|---|---|
| Speech recognition (SenseVoice + Silero VAD) | about 232 MB | required |
| Speaker separation (3D-Speaker CAM++) | about 27 MB | optional |
| Re-cut (pyannote segmentation-3.0 + ONNX Runtime) | about 116 MB | optional |
| Whisper refinement (whisper.cpp + large-v3-turbo) | about 570 MB | optional |

Press **Download** on a row; progress is shown in MB and the download runs inside the engine, so closing the page does not interrupt it. Without the recognition model the page tells you to download it in Settings; a missing optional part simply hides that feature.

### 3. Or use the script (optional)

```powershell
# Core only (about 232 MB, required)
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1

# Add speaker separation (about 27 MB)
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithDiarization

# Add re-cut segmentation (about 116 MB, ONNX Runtime included)
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithSegmentation

# Add Whisper refinement (about 570 MB)
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithWhisper

# Everything
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -All
```

The script is idempotent: existing files are skipped. It is handy for offline setups or batch installs.

### macOS

- macOS 12 or later runs microphone meetings and the caption overlay. Remote meeting (system audio) needs macOS 14.2 or later, where it uses a Core Audio tap and asks for the Audio Recording permission. Fresh macOS installs keep Remote meeting off until it is enabled in Settings → Audio; the system-audio helper binds its port only to `127.0.0.1` and checks the per-launch random token, Origin, Host and path on both Windows and macOS.
- Windows keeps its WPF `.exe` sidecars; macOS uses the signed AppKit `MeetingOverlay.app` and Core Audio `SystemAudio.app` under `sidecar/macos/`, with the same protocol and arguments. The first time a remote track is recorded, macOS asks for `DSH Meeting System Audio` to record audio. When permission was denied, the tap failed, or the helper is still starting, Settings shows the state and reason with a retry button, the toolbar marks the meeting as microphone-only, and no all-zero remote track is treated as working; re-enable it in System Settings → Privacy & Security → Audio Recording and retry.
- Whisper refinement is not offered on macOS yet (its download row is hidden). Re-cut is available on Apple Silicon only, because `onnxruntime-node` has no darwin/x64 binding.
- Without a paid Apple Developer account the workflow produces **ad-hoc signed** macOS sidecars (`codesign --sign -`); `release.ps1` publishes them by default with a warning; pass `-RequireSignedMac` to require a Developer ID signature and notarization. Already published ad-hoc packages usually carry no quarantine attribute after an npm/pnpm install, so the plugin may run directly; if macOS still warns or blocks it, open System Settings → Privacy & Security → Open Anyway (macOS 15 and later; on older versions right-click the `.app` → Open), or run `xattr -dr com.apple.quarantine <path>` on `sidecar/macos/MeetingOverlay.app` and `sidecar/macos/SystemAudio.app` and try again.
- Ad-hoc signing identity changes with every build: after a plugin upgrade the microphone/system-audio permissions may need to be granted again, and the apps cannot be notarized.

## Usage

1. Click **Meeting** in the sidebar → **New meeting**; the first time it asks for microphone access.
2. Speak. The overlay scrolls the latest captions, with translated lines underneath.
3. Pick translation targets under **⚙ Settings → Translation targets** (multiple allowed). A language added while recording only covers what is said after it; a language added after the meeting is not backfilled — press **Retranslate** on the transcript tab to cover the whole meeting.
4. Press **Stop**: automatic minutes are generated when enabled. If automatic refinement is enabled and the meeting is within its length limit, the optional Whisper pass runs first (off by default; **Refine** also works manually). Speaker separation is manual.
5. To label speakers, press **Separate speakers** in the transcript action bar. Microphone captions become “Microphone speaker N” and remote-meeting captions become “Remote-end speaker N”; grouping, numbering, names and merges are separate per track. In automatic mode a weak track is rejected with a notice while the other track is still saved. Set “Microphone expected speakers” and “Remote expected speakers” to force counts (1 assigns that whole track to one speaker), press **Delete speakers** to remove results, and **Separate again** to re-run.
6. Open the **Minutes** tab; clicking a timestamp jumps back to that line in the transcript. If automatic minutes are off, press **Generate minutes** there to create or refresh them; the button shows **Generating…** and is disabled while a run is in flight, so one meeting never generates twice at once.
7. For higher accuracy press **Refine**; a saved meeting can be refined the same way. The refined line hides behind a per-row “R” button; “Show refined” expands all of them.
8. If the segmentation looks wrong (one sentence broken across two lines, or two people squeezed into one), press **Generate re-cut** (once a re-cut exists the button becomes **Re-cut** and replaces that version): the whole recording is segmented and transcribed again into the original’s `recut/` child while the original is kept; the toolbar switches between the two, and deleting the original takes the re-cut with it.

### The page

- **Transcript**: time (press ▶ to replay the line), segment id, speaker, original text and translations; a “R” toggle appears when a refined line exists. The search box highlights matches; Enter / Shift+Enter move between them.
- **Minutes**: brief (one paragraph; long meetings add a short per-topic outline), summary, decisions, action items, open questions; anchors jump back to the matching line in the transcript.
- **Toolbar**: the first row is plugin-level: status, caption count, tabs (transcript / minutes / history), show refined, start/stop, settings. The second row is the meeting on screen: while a saved meeting is open it starts with “Back to current” and the original / re-cut switch, then separate speakers / delete speakers / refine / generate re-cut / retranslate, copy transcript and the search box; the minutes tab has generate / refresh / copy minutes, and the history tab has select all / refresh list / delete selected. The third row is the temporary notice line: progress, success, info, warnings and errors. Success and info fade after a few seconds, an error stays until dismissed with ×, and delete confirmations live there too. Progress for separation, refinement, re-cut, translation and retranslation stays on that line only, and the row takes no space when it is empty.
- **Speaker chips**: click one to rename the speaker, move this caption to another speaker on the same track, create a new speaker on that track (split), mark it unknown, or merge the whole speaker into another on the same track. Microphone and remote speakers are not merged across tracks.

## Settings

Stored in `settings.json` in the user data directory (by default `$DSH_HOME/data/dsh-meeting-plugin/settings.json`); the page controls write to it. The file carries an internal `settingsVersion`: an upgrade migrates older settings in order and keeps `settings.json.bak` first; an unreadable file is kept as `settings.json.corrupt` and the engine starts from defaults.

| Key | Default | Meaning |
|---|---|---|
| `refine` | `false` | Allow the Whisper pass; the page triggers it with “Refine” (the live meeting or a saved one) |
| `refineMaxMinutes` | `30` | Length limit for automatic refinement |
| `threads` | `14` | CPU threads for Whisper |
| `translateTo` | `[]` | Translation targets; empty by default, pick them in Settings |
| `translateModel` | `auto` | Model for live translation, selectable in Settings |
| `translateEffort` | `off` | Reasoning level for translation: `auto` / `off` / `low` / `high` / `max`; off is fastest for subtitles |
| `translateContext` | `2` | Preceding subtitles sent as translation context (0-5 lines, `0` disables) |
| `retranslateModel` | `auto` | Model for retranslation, independent of live translation |
| `retranslateEffort` | `auto` | Reasoning level for retranslation: `auto` follows the model |
| `retranslateBudget` | `8000` | Estimated output tokens per retranslation request (500-32000); bigger means more lines at once, and a truncated reply is split and retried |
| `remoteMeeting` | `true` on Windows; `false` on a fresh macOS install | Remote meeting: record the computer output as a separate remote track, transcribed and separated independently from the microphone; needs the sidecar, headphones recommended, applies to the next meeting; macOS must opt in through Settings |
| `micProcessing` | `clean` | Microphone processing: `clean` turns only noise suppression off; `raw` applies nothing; `call` turns everything on |
| `micDeviceId` | empty | Input device id; empty is the system default. Chosen in Settings → Audio |
| `autoMinutes` | `true` | Generate minutes after the meeting |
| `minutesModel` | `auto` | Model for minutes, selectable in Settings |
| `minutesEffort` | `auto` | Reasoning level for minutes: `auto` follows the model; off is faster and cheaper but may reduce quality |
| `minutesLanguage` | `auto` | Language of the minutes: `auto` (meeting language), `zh`, `ja` or `en` |
| `minutesPrompt` | empty | Extra minutes instructions appended to the prompt; use it for aliases, terms and corrections |
| `minRms` | `0.002` | Segments quieter than this RMS are dropped (about -54 dBFS; raise for stricter filtering) |
| `micExpectedSpeakers` | `0` | Expected active speakers on the microphone track; `0` estimates, `1` assigns one speaker group, `2–20` force that count |
| `remoteExpectedSpeakers` | `0` | Expected active speakers on the remote track, same semantics; counts only people actually speaking in the computer audio |
| `expectedSpeakers` | `0` | Fallback for legacy single-track meetings. On the first upgraded load the old value moves into the microphone count and this field is zero in the effective settings; editing the microphone count retires it too |
| `meetingLanguage` | `auto` | Meeting language: `auto` for multilingual meetings (detected per line), `zh` / `ja` / `en` lock it to one language |
| `overlayEnabled` | `true` | Show the floating captions window; turning it off only hides the overlay — recording, transcription, translation and minutes still run. Takes effect immediately |
| `overlayScale` | `1` | Overlay scale (0.6-1.5); lower it on small screens |
| `overlayDrag` | `false` | Make the overlay draggable; this turns off click-through |
| `overlayLines` | `3` | Number of overlay rows (2-5); more rows keep more captions eligible for live translation |

`auto` means the first model in the DSH catalogue; pick a concrete model in the dropdown to override it.

## Data

```
meetings/<timestamp>/
  audio.wav              16 kHz mono compatibility mix (used by legacy-meeting refinement and older tools)
  mic.wav                microphone track: 16 kHz mono, independent recording
  remote.wav             remote track: 16 kHz mono copy of the computer output (when enabled)
  tracks.json            track manifest: source, file, samples, dropped remote samples
  transcript.jsonl       live captions {seq,id,t0,t1,text,lang}
  transcript.final.jsonl final captions: text + source (mic/remote) + source-local speaker + refined
  transcript.whisper.jsonl Whisper refinement: what the Whisper pass heard
  speakers.json          per-track speaker result: count, quality (silhouette, largest share), per-group totals
  speaker-names.json     the names you gave the speakers (written when you rename or merge)
  translations.json      { "s0001": { "zh": "…", "ja": "…" } }
  meta.json              start time, duration, caption count
  minutes.md             brief + summary/decisions/actions/open questions, with #sNNNN anchors
  minutes.audit.json     structured claims, verification results, exact evidence, repairs, transcript and content digests
  recut/                 the re-cut: its own transcript.jsonl / meta.json (recutOf points back) /
                         speakers.json / translations.json / minutes.md / minutes.audit.json;
                         recordings and tracks.json are reused from the parent
```

The plugin directory only holds code and the executables shipped with the bundle; an upgrade replaces it. Meetings, settings and models therefore live under the DSH home (`~/.dsh` when `$DSH_HOME` is unset), split by purpose:

```
$DSH_HOME/
  data/dsh-meeting-plugin/
    meetings/          the meeting directories shown above
    settings.json      this machine's panel settings
    speakers.json      the cross-meeting name book (names only, no voiceprints)
  cache/dsh-meeting-plugin/
    models/            speech models
    ort/               the ONNX Runtime the re-cut loads
  state/dsh-meeting-plugin/
    logs/              run logs
```

`DSH_MEETING_DATA`, `DSH_MEETING_CACHE` and `DSH_MEETING_STATE` override those three roots; the engine receives `--data`, `--models`/`--cache` and `--root`. If the old plugin directory still exists on the first start of this version and a destination item is missing, the legacy data is copied over: the old files stay, existing new data is never replaced, and `.migrated-from-plugin-dir.json` in the data root prevents a second import. An upgrade that already replaced the old plugin directory leaves nothing to copy from, so back up `meetings/`, `settings.json` and `speakers.json` from the old plugin directory before upgrading (include `models/` to keep the models offline).

## Accuracy and limits

- **The original wins.** The reader always shows the SenseVoice line; Whisper sits behind a toggle. Minutes and tool output use the original text too.
- **Hallucination filter.** On silence Whisper can recite adverts or channel plugs; such lines, and lines far longer or shorter than the original, are dropped.
- **Verification checks the transcript, not reality.** Caption ids, exact quotes, times and canonical speaker keys are checked deterministically; an independent model call judges support and can still be wrong. Minutes without a record, or whose transcript, speaker names or Whisper refinement changed afterwards, are shown as unverified or stale. A verified mark holds only for that transcript snapshot; check important decisions, owners and due dates against the original. Only `meeting_write_minutes` writes a verification record; hand-written `minutes.md` stays unverified. If the verifier is unavailable, no all-pending draft overwrites existing minutes: automatic runs retry with backoff, tool calls fail, and the files stay untouched.
- **Microphone and remote tracks**: Settings → Audio picks the device and how the microphone is processed: `clean` (the default) turns only noise suppression off, keeping echo cancellation and automatic gain; `raw` applies nothing; `call` turns everything on. With Remote meeting enabled, everything played through the default computer output (not only the meeting app) enters the remote track. The tracks share an AudioWorklet clock and pad silence while remote audio has not arrived. The remote queue is capped at one second: after a longer stall it drops the oldest queued audio and resynchronises to live instead of staying silent, which loses a remote fragment and may move later remote audio earlier relative to the microphone; lost frames are recorded in `tracks.json`. Normally microphone processing, device latency and the roughly 50 ms prebuffer can still leave offsets of tens of milliseconds. Headphones are recommended: loudspeaker echo also enters the microphone track.
- **Source is not identity**: “Microphone speaker” means a voice cluster captured on the microphone track, not proof that the person is in the room. Loudspeaker bleed, echo cancellation and nearby listeners can cross sources. “Remote-end speaker” is a cluster in the computer-output mix, not a platform participant identity: the meeting app has already mixed all remote participants into one output, and two tracks cannot recover per-participant streams. Notifications and music may also enter the remote track.
- **Speaker separation**: each track is embedded and clustered using only its own audio and caption spans, never a shared embedding space. One person talking at length, several people interrupting, and far-field recordings still reduce accuracy. In automatic mode a weak track is rejected on its own while the other is saved. Giving a track an expected count forces that many groups (`1` assigns one group directly); the low-confidence warning still remains in the report. Manual renames and merges stay within one track.
- **Re-cut**: the live pass cuts on silence alone, so a short pause breaks a sentence and an interruption lands in one line. Generate / re-cut re-decides the turn boundaries over the whole file (both sides must hold for about 0.7 s), joins the short gaps back, and transcribes each new segment again. The text therefore **differs** from the original — it is a fresh recognition, not the same text reflowed. The re-cut is the `recut/` child of the original: the recording is shared while translations, minutes, speakers and refinement are independent; a second run replaces it only after the new result is complete, and deleting the original removes it too.
- **Platform**: Windows 10/11 x64 (the overlay uses .NET Framework 4.8); macOS 12+ for the overlay and microphone, macOS 14.2+ for system audio. Whisper refinement is not available on macOS yet; re-cut needs Apple Silicon.
- Tell the people in the room that the meeting is being recorded.

## Troubleshooting

- **The page says "Engine is not running" and downloading a model fails with `TypeError: Failed to fetch`**: the engine process is down, so the browser cannot reach `127.0.0.1:41871`; this is not a model-source problem. Check today's log under `logs/` (`logs/engine-YYYY-MM-DD.log`); logs rotate daily and only the last three days are kept. The most common cause is a **source-directory install (`link:`) without dependencies**, which logs `Cannot find package 'ws'`; run `pnpm install --prod` in that directory and restart the plugin. Installing from the release tarball avoids this.
- **Downloading the tarball from GitHub times out**: pnpm inherits the DSH process environment; if the machine needs a proxy, set `HTTPS_PROXY` / `HTTP_PROXY` before starting DSH, or configure `https-proxy` in `.npmrc`.
- **Model download fails or stalls**: models are fetched by the engine through PowerShell (system proxy), not by the browser; progress appears in Settings and failures are written to `logs/engine-YYYY-MM-DD.log`.
- **Minutes time out on a long meeting**: minutes are one model call carrying the whole transcript; the budget is 300 s and can be raised with `DSH_MEETING_MINUTES_TIMEOUT_MS`. The page reports a timeout instead of spinning forever. If it happens often, lower "Minutes reasoning" from high to auto/off.

## Development

Run the checks (Node 24 and pnpm 11; the DSH runtime ships both):

```powershell
pnpm build:client   # build the public client.js entry from src/client.js and src/client/*
pnpm check          # eslint + prettier --check + deterministic model-free tests
pnpm test:offline   # model-free tests only
pnpm test           # tools/run-tests.mjs: all asserting checks, model/sidecar-dependent ones skipped when missing
pnpm lint           # eslint
pnpm format         # prettier --write .
pnpm format:check   # prettier --check ., run this before committing
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Data formats](docs/DATA_FORMATS.md) and [Development and tests](docs/DEVELOPMENT.md) for module boundaries, comments and testing conventions. The root `client.js` is generated and must not be edited by hand.

`tools/run-tests.mjs` also takes a different model directory, or one test at a time:

```powershell
node tools/run-tests.mjs                     # defaults to the models/ and samples/ in this repo
node tools/run-tests.mjs --models D:\models  # point it at another model directory
node tools/run-tests.mjs --only cluster      # run a single check
```

`tools/test-diarize.js` and `tools/test-refine.js` are rehearsal scripts: they print what a model heard instead of asserting, so they are not part of that run.

To run one script in isolation:

```powershell
$node = '<path to node.exe>'

# Offline recognition
& $node engine\test-wav.js samples\test-zh.wav models zh

# Speaker separation (optional third argument: a meeting dir to reuse its captions)
& $node tools\test-diarize.js samples\mixed.wav models
& $node tools\test-diarize.js meetings\20261208-144441\audio.wav models meetings\20261208-144441

# Timeline test: every segment's t0/t1 must match the source audio sample for sample (VAD model only)
& $node tools\test-timeline.js samples\test-two-speakers.wav models

# Clustering unit test (no model needed)
& $node tools\test-cluster.js

# Client structure (i18n dictionaries, slot registrations)
& $node tools\test-client.cjs

# Whole-meeting re-cut (writes <meeting>/recut, leaves the original alone)
& $node tools\run-recut.js meetings\20261208-144441 models

# Run the engine directly
& $node engine\server.js --models models --root meetings --port 41871
```

Rebuild the overlay and the remote-meeting sidecar:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-sidecar.ps1
```

The script uses the .NET Framework compiler that ships with Windows (no SDK needed) and writes both `.exe` files into `sidecar\`; `-Only overlay` builds just the overlay and `-OutDir <dir>` writes somewhere else. It always passes `/codepage:65001`, which matters: `Overlay.cs` is UTF-8 without a BOM, so the `中`, `日` and `｜` literals inside it compile to mojibake without it.

### Adding a UI language

1. Add a dictionary to `DICT` in `src/client/i18n.js` with the same keys and `{placeholders}` as `en`;
2. Add `locale/<tag>.json` with `meta.title` and `meta.description`;
3. Add `README.<tag>.md` if you want a translated readme.

Run `pnpm build:client` afterwards. `tools/test-client-modules.mjs` rejects key or placeholder drift, and `tools/test-client-bundle.mjs` rejects a stale bundle.

## Release (maintainers)

```powershell
$env:NPM_TOKEN = '<npm publish token>'
pwsh tools/release.ps1 -Version 0.4.2 -Notes "what changed"
```

- `release.ps1`: rebuilds the Windows sidecars → bumps `package.json` → commits and pushes → triggers the `macos-sidecars` GitHub Actions workflow (a `macos-15-intel` runner cross-compiles, signs and notarizes the two universal `.app` bundles) → downloads the artifact and commits it under `sidecar/macos/` → runs `pnpm pack` (repairing the executable bits of the macOS binaries) → publishes to npm → creates the GitHub release → verifies the registry version, tarball and release asset. Omit `-Version` to bump the patch number; `-DryRun` only prints the steps. The Windows machine still needs no Apple toolchain: the workflow runs on GitHub, and `-MacRunId` / `-SkipBump` let you resume it. Without the optional `MACOS_*` repository secrets the workflow produces ad-hoc signed apps; `release.ps1` publishes them by default with a warning. Pass `-RequireSignedMac` to refuse anything that is not both signed and notarized (`-AllowAdHocMac` / `-AllowUnsignedMac` remain accepted for compatibility). Reusing or downloading a build verifies that the manifest's source commit still matches the current macOS sources and that both app binaries match the SHA-256 hashes recorded in the manifest. The new macOS helper uses the manifest `protocol: 2` handshake; an older `.app` with a lower protocol (including a bundle not rebuilt after this source update) is disabled by the host until the `macos-sidecars` workflow produces a new one. The required secret names and the macOS build notes are in the Chinese README.
- `publish-awesome.ps1`: only needed when the store entry itself changes. The entry points at `releases/latest/download/dsh-meeting-plugin.tgz` (an asset name without a version), so every future release is picked up automatically and no tarball PR is needed.

Requires Node (the DSH runtime node is used by default), pnpm, a logged-in `gh` and `NPM_TOKEN` (an npm publish token).

## License

MIT. Downloaded models keep their own licenses: SenseVoice, Silero VAD, 3D-Speaker CAM++, Whisper.
