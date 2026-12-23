# dsh-meeting

A local meeting recorder for DeepSeek Harness. It captures the microphone and optional computer audio, shows live captions and translations in a floating overlay, stores track-aware transcripts with speaker labels, and creates minutes that link back to the source transcript. Speech recognition and speaker separation run locally; translation and minutes use models configured in DSH.

English | [中文](README.md) | [日本語](README.ja.md)

![Floating captions: Japanese source with Chinese and English translations](docs/overlay-multilang.png)

## Features

| Capability | Details |
|---|---|
| Recording | Saves microphone and optional computer-output tracks as separate 16 kHz mono WAVs on one capture timeline; falls back to microphone-only when system audio is unavailable. If the microphone disconnects, recording continues in silence, the original device reconnects automatically when it returns, and a non-blocking prompt offers other devices for this meeting |
| Live captions | Local voice-activity detection and SenseVoice recognition for Chinese, Japanese, English, Cantonese and Korean. Optional streaming provisional captions (off by default): when enabled, a provisional line refreshes while you speak and becomes final and eligible for translation at the pause; the separate overlay shows both drafts and finished lines |
| AI correction (experimental) | Off by default. The raw caption appears first, then the selected model asynchronously revises it using a meeting prompt, with removed and added text shown as a red/green diff. The raw wording is kept; when translation is on, one call does both; minutes use both readings and verify them in context |
| Translation | Per-caption translation into selected languages, with model, reasoning level and context settings |
| Retranslation | Re-translates a whole meeting with a chosen model and reasoning level |
| Speaker separation | Runs pyannote community-1 over each track's full recording, then aligns frame-level turns to captions; labels, renames and merges stay within a track |
| Local voiceprints | Enrolled only through “Listen & remember…” on the Speakers tab: audition and pick clips, then confirm a merge or a new template; a profile can keep several templates per track (close ones merge, five fill a track and one can then be replaced); Settings → Voiceprints auditions, renames, merges and deletes templates or profiles; optional live matching and a separate “Match voiceprints” action after speaker separation; templates and audition clips stay on this computer |
| Replay and search | Plays one caption's audio on demand; keyword search moves between matches |
| Refinement | Optional Whisper final pass, detected per language span and applied independently to each track |
| Re-cut | Re-segments and re-transcribes the whole recording into the original's `recut/` directory while keeping the original; translations, minutes, speakers and refinement are separate, while live AI correction edits are carried to matching re-cut captions by text alignment |
| Minutes | Brief, summary, decisions, action items and open questions, with transcript anchors |
| Verification | Deterministic checks cover segments, quotes and times, and an independent model judges support. Unverified claims stay in place with an annotation and a clickable transcript link; the audit is stored in `minutes.audit.json`. The first model result appears immediately as a clearly marked unverified draft and is replaced after verification; a failed check keeps the last verified minutes |
| History | Opens saved meetings, switches between original and re-cut, deletes in batches, and remembers speaker names |
| Interface | Follows the DSH language: Chinese, English and Japanese |

## Install

DSH desktop and the required local models are needed.

### Install the plugin

```powershell
dsh plugin --profile web add dsh-meeting-plugin
```

For a source checkout, use **Plugins → Add plugin** in DSH and choose the project directory. Install dependencies in that directory first when needed; see [Development](docs/DEVELOPMENT.md).

### Download models

Open **Meeting → ⚙ Settings → Local models** and download the components you need:

| Component | Size | Required |
|---|---|---|
| Speech recognition (SenseVoice + Silero VAD) | about 232 MB | Yes |
| Speaker separation (pyannote community-1 + ONNX Runtime) | about 34 MB (shares the re-cut runtime) | Optional |
| Re-cut (pyannote segmentation + ONNX Runtime) | about 116 MB | Optional |
| Whisper refinement (large-v3-turbo) | about 570 MB | Optional |

Script alternative:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -All
```

The script is repeatable and skips files that already exist. Use `-WithDiarization`, `-WithSegmentation` or `-WithWhisper` to add selected components.

### Windows

- Supports Windows 10/11 x64. The overlay requires .NET Framework 4.8; the release package includes the compiled WPF `.exe` sidecars, so no local build is needed.
- Fresh installs enable Remote meeting by default and save the default computer output as a separate remote track. Notifications, music and other non-meeting audio also enter that track.

### macOS

- macOS 12 or later supports microphone meetings and the overlay; system audio requires macOS 14.2 or later and a Core Audio tap. Fresh installs keep Remote meeting off until it is enabled in Settings → Audio.
- Uses the AppKit overlay `MeetingOverlay.app` and Core Audio helper `SystemAudio.app` under `sidecar/macos/`, with the same protocol as the Windows sidecars.
- The first remote-track recording asks for `DSH Meeting System Audio` permission. If permission is denied or the helper is not ready, that meeting records the microphone only and Settings shows the reason and a retry action. Permission is under System Settings → Privacy & Security → Audio Recording.
- Whisper refinement is not available on macOS; re-cut and speaker separation are limited to Apple Silicon. Live captions, translation and minutes remain available.
- Without a Developer ID, the macOS sidecars are ad-hoc signed. Permissions may need to be granted again after an upgrade. If macOS blocks an app, allow it under System Settings → Privacy & Security or run `xattr -dr com.apple.quarantine <path>` on the affected `.app`. See [Releasing](docs/RELEASING.md) for signing configuration.

## Quick start

1. Choose **Meeting → New meeting** in the sidebar and grant microphone access when asked.
2. Select languages under **Settings → Translation targets**. A language added while recording applies to subsequent captions.
3. Speak while the overlay shows captions. Press **Stop** to run the configured automatic refinement and minutes passes. Manual refinement, retranslation and minutes generation are available on their tabs.
4. Press **Separate speakers** when speaker labels are needed. Click a speaker chip to rename, split or merge within the same track.
5. Search, replay captions or run **Refine / Generate re-cut** on the transcript tab. Open saved meetings from **History**.

See [Usage](docs/USAGE.md) for controls and page details. The Chinese [DETAIL.md](docs/DETAIL.md) gives a feature and limitations overview.

## Settings and data

Settings live in `settings.json` in the user data directory. Keys, defaults and meanings are in the [Settings reference](docs/SETTINGS.md); the authoritative defaults are also defined in [contracts.js](lib/contracts.js).

Meetings, settings, speaker names, model cache and logs use separate directories under DSH home and survive plugin upgrades. See [Data formats](docs/DATA_FORMATS.md) for the meeting layout, settings migrations and legacy data import. Override roots with `DSH_MEETING_DATA`, `DSH_MEETING_CACHE` and `DSH_MEETING_STATE`.

## Notes

- Minutes are an aid derived from the transcript. A verification record says citations match that transcript snapshot, not that the claim is independently true; check important decisions, owners and due dates against the source.
- "Microphone speaker" and "Remote-end speaker" are voice clusters on capture tracks, not participant identities from the meeting platform. Loudspeakers, echo, notifications and music can enter a track; headphones are recommended. Voiceprints and audition clips are optional, stored locally in the plugin data directory, and never uploaded. Deleting a meeting keeps them by default; the confirmation also offers to delete related voiceprints. Removing a name from the name book no longer deletes voiceprints.
- A re-cut is a fresh recognition pass, so its text can differ from the live transcript. Re-cutting replaces the current re-cut, and deleting the original deletes its re-cut too.
- Whisper can produce unrelated text on silence or low-quality audio. Some anomalous results are filtered, but spot checks are still recommended.
- Tell the people in the room that the meeting is being recorded.

See [Usage](docs/USAGE.md) for more limitations and [Troubleshooting](docs/TROUBLESHOOTING.md) for common problems.

## Development

Node 24 and pnpm 11 are required:

```powershell
pnpm install --frozen-lockfile
pnpm build:client   # builds root client.js from src/client.js and src/client/*
pnpm check          # ESLint, formatting and model-free tests
pnpm test:offline   # model-free tests only
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Development](docs/DEVELOPMENT.md) and [Releasing](docs/RELEASING.md). The root `client.js` is generated and must not be edited directly.

## License

MIT. Downloaded models and runtimes keep their own licenses: SenseVoice, Silero VAD, pyannote community-1, WeSpeaker, ONNX Runtime and Whisper; see [third-party notices](docs/THIRD_PARTY.md).
