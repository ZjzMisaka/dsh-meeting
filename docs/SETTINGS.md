# Settings

Stored in `settings.json` in the user data directory (by default `$DSH_HOME/data/dsh-meeting-plugin/settings.json`); the page controls write to it. The file carries an internal `settingsVersion`: an upgrade migrates older settings in order and keeps `settings.json.bak` first; an unreadable file is kept as `settings.json.corrupt` and the engine starts from defaults.

| Key | Default | Meaning |
|---|---|---|
| `refine` | `false` | Allow the Whisper pass; the page triggers it with “Refine” (the live meeting or a saved one) |
| `refineMaxMinutes` | `30` | Length limit for automatic refinement |
| `threads` | `14` | CPU threads for Whisper |
| `translateTo` | `[]` | Translation targets; empty by default, pick them in Settings |
| `translateModel` | `auto` | Model for live translation, selectable in Settings |
| `translateEffort` | `off` | Reasoning level for translation: `auto` / `off` / `low` / `high` / `max`; off is fastest for subtitles |
| `translateContext` | `2` | Preceding raw subtitles sent as context for live translation and AI correction (0-5 lines, `0` disables) |
| `aiCorrect` | `false` | Opt-in live AI correction. Raw captions appear first, then the selected model revises them asynchronously; a failed or late answer never replaces newer text |
| `aiCorrectModel` | `auto` | Model for live AI correction. When correction and translation are both on, this model makes the single combined call |
| `aiCorrectEffort` | `off` | Reasoning level for AI correction: `auto` / `off` / `low` / `high` / `max` |
| `aiCorrectPrompt` | empty | Meeting background, names, terms or general editing instructions sent with each caption; empty fixes only clear recognition errors. Capped at 8000 characters |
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
| `micExpectedSpeakers` | `0` | Expected active speakers on the microphone track; `0` estimates automatically, `1` assigns one speaker group, `2–20` is recorded as a requested count for comparison and no longer forces community-1's automatic count |
| `remoteExpectedSpeakers` | `0` | Expected active speakers on the remote track, same semantics; counts only people actually speaking in the computer audio |
| `voiceprintMatching` | `false` | Optional live matching of new captions against saved voiceprints; enrollment is always manual and this switch does not create profiles |
| `expectedSpeakers` | `0` | Fallback for legacy single-track meetings. On the first upgraded load the old value moves into the microphone count and this field is zero in the effective settings; editing the microphone count retires it too |
| `meetingLanguage` | `auto` | Meeting language: `auto` for multilingual meetings (detected per line), `zh` / `ja` / `en` lock it to one language |
| `overlayEnabled` | `true` | Show the floating captions window; turning it off only hides the overlay — recording, transcription, translation and minutes still run. Takes effect immediately |
| `overlayScale` | `1` | Overlay scale (0.6-1.5); lower it on small screens |
| `overlayDrag` | `false` | Make the overlay draggable; this turns off click-through |
| `overlayLines` | `3` | Number of overlay rows (2-5); more rows keep more captions eligible for live translation |
| `streamingPreview` | `false` | Opt-in streaming provisional captions in the page and overlay. While speaking, a separate worker repeatedly transcribes the current VAD window and refreshes a provisional line; final captions and translation still wait for the VAD endpoint. Off avoids the second SenseVoice copy and preview worker. Takes effect immediately |

`auto` means the first model in the DSH catalogue; pick a concrete model in the dropdown to override it.
