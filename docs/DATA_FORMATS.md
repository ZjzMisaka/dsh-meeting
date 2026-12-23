# Data formats

Persistent names and settings defaults are defined in `lib/contracts.js`. The tables below describe their meaning; the contract test in `tools/test-contracts.mjs` pins the exported names and defaults.

## Meeting directory

Each meeting is a local-time directory id, `YYYYMMDD-HHMMSS`, under the configured meetings root. A re-cut lives at `<original-id>/recut/`.

| Path | Purpose |
|---|---|
| `audio.wav` | 16 kHz mono compatibility mix; retained for older readers and tools |
| `mic.wav` | independent microphone track |
| `remote.wav` | independent computer-output track when remote meeting capture is on |
| `tracks.json` | track manifest used to distinguish tracked meetings from the legacy single-stream format |
| `transcript.jsonl` | live captions written while recording |
| `transcript.final.jsonl` | final captions including source, source-local speaker and refinement fields |
| `transcript.whisper.jsonl` | intermediate Whisper refinement output when present |
| `meta.json` | meeting metadata, including the original meeting of a re-cut |
| `translations.json` | persisted translations keyed by caption |
| `ai-corrections.json` | versioned display-only AI revisions keyed by caption, with the raw text kept separately in the transcript |
| `speakers.json` | speaker clustering/quality report |
| `speaker-names.json` | per-source speaker names |
| `minutes.md` | rendered minutes |
| `minutes.audit.json` | structured verification/audit record and content/transcript digests |

Do not rename these files in a cleanup. Add a new format plus a reader fallback, and keep compatibility fixtures in tests.

AI corrections are interpretation metadata, not a replacement of the transcript: `transcript.jsonl` and `transcript.final.jsonl` still keep the original recognised `text`. Later translation requests use the accepted revised text when present. When a meeting is read, `ai-corrections.json` adds `ai: {text, diff, changed, model, signature, at}` and `aiRevision` to the in-memory caption. A carried entry may add `carriedFrom: [old caption ids]`, recording which original corrections contributed to its projected text. Older meetings without this file behave exactly as before.

Minutes generation and its independent verification receive both versions under the same caption id. A citation's `quote` must still be an exact substring of raw `text`; an optional `correctedQuote` must be an exact substring of that caption's AI-corrected text. Evidence also records `correctedText` when a correction exists. The verifier returns a `correction` assessment (`unchanged`, `reasonable`, `unclear` or `distorts`) alongside its support verdict. Safe claims may use corrected wording, while a suspicious or materially meaning-changing correction cannot be marked verified. Audit schema 2 adds `correctionsDigest`, which invalidates the audit when the corrected evidence changes. Schema 3 adds per-claim `references` (real captions cited by the draft or supporting verdict, kept so unverified claims can still link back for listening) and renders pending annotations inline rather than in a separate section; claim-level `speakerKey` is derived from verified evidence only. Captions without speaker labels therefore yield no attribution instead of blocking the claim. Schemas 1 and 2 remain readable and keep checking their original transcript digest.

While the independent verification call is pending, the engine exposes the first model result as `minutesPreview` on `/state` and as `preview` on `/minutes` and `/meetings/<id>`. This is transient engine memory scoped to one meeting directory and one in-flight job; it is never a file in the meeting directory and never an audit record. Its Markdown keeps the same sections and real-caption navigation anchors but has no verification annotations. Successful verification withdraws it after `minutes.md` and `minutes.audit.json` have been written; failure withdraws it without touching the last verified files.

## Tracks and speaker keys

- Capture source IDs are `mic` and `remote`, in that channel order.
- A legacy single-stream caption has no `source`; tracked captions always carry one.
- Speaker numbers are local to a source. The canonical UI/audit key is `<source>:<number>` for tracked captions and `<number>` for legacy captions.
- Names and merges apply only within the same source; `mic:1` and `remote:1` are different speakers.

The key helpers in `src/client/speakers.js` are deliberately mirrored by engine audit helpers; tests cover both sides. Do not normalize a missing source to `mic`.

## Re-cuts

A re-cut reuses the original recording and writes independent transcript, metadata, speaker, translation and minutes files under `recut/`. It projects the original's live AI correction edits onto aligned new captions and writes those to `recut/ai-corrections.json`; unmatched corrections stay only on the original. The directory is replaced only after a successful pass. Routes address it with the composite id `<meeting-id>/recut`.

## Voiceprint profiles

Optional local voiceprints live beside the text name book in the plugin data directory as `voiceprints.json` (document `version: 2`, model `wespeaker-resnet34`). Audition clips are copied to `voiceprints-samples/` in the same directory. Version-1 files are migrated on first read and written back: each old per-source template gets a stable `id`, its `meetingId` becomes an `origins` entry, and it has no audition sample until the speaker is enrolled again. Embeddings never leave the computer and no additional model is downloaded.

Each profile has a stable random `id`, a display `name`, timestamps, and a `templates` list. The id is the identity; names are labels and may collide. Each template has its own stable `id`, `source` (`mic` / `remote` / `legacy`), one normalized 256-dimensional vector, accumulated speech `seconds`, timestamps, `origins` (meeting ids whose explicit enrollments contributed), and an optional `sample` pointing at a local audition clip. `GET /voiceprints` returns the public view without vectors or local file names; `GET /voiceprints/sample?id=<templateId>` returns a stored clip as WAV.

Profiles and templates are created or updated only through the explicit preview flow. `POST /voiceprints/preview` extracts one speaker's usable same-source clips (up to 8), keeps their per-clip embeddings in an engine-side preview record with a 10-minute TTL, and returns a `token`, each clip's index, time range, duration and transcript text, the total seconds and `minEnrollSeconds`; vectors never cross the HTTP boundary. `GET /voiceprints/preview/clip?preview=<token>&index=<n>` returns that clip as WAV for audition. `POST /voiceprints/preview/plan` takes the token, the indices to `exclude`, and the target fields (`profileId`, `newProfile`, `name`, `replaceTemplateId`, `newTemplate`); it computes the centroid from the locked clip vectors and returns the predicted `action` (`added` / `merged` / `replaced`), target profile, similarity, and the merge impact (`oldSeconds`, `newSeconds`, `resultSeconds`, weights and `newShare`) without writing. `newTemplate: true` opts out of merging and plans a new slot instead. `POST /voiceprints/preview/commit` with the exact same selection and target fields writes the template: it answers 409 `preview-stale` if the plan changed or the stored library moved since it was shown, 409 `preview-expired` after the TTL, and consumes the token on success. The target is a profile id, an explicit new profile, or a unique same-name profile. A sample whose cosine similarity to an existing same-source template is at least `TEMPLATE_MERGE_THRESHOLD` updates that template in place (a weighted average, not reversible); otherwise it takes a new slot, up to `MAX_TEMPLATES_PER_SOURCE` (5) per source per profile. At the cap the plan answers 409 `template-limit`; the user chooses a candidate and plans/commits again with `replaceTemplateId`. An inherently near-identical sample still merges at the cap unless `newTemplate` is requested. The legacy one-call `POST /voiceprints/learn` still accepts the old fields but runs through the same preview/plan/commit path. `POST /voiceprints/match` matches the already-separated speakers of a meeting against saved profiles; a profile is scored by its best same-source template but still has to clear the absolute threshold and margin. It does not run diarization itself. The `voiceprintMatching` setting only controls asynchronous live matching of new captions. Live `voiceMatch` matches are transient caption metadata and are not written to the raw transcript.

Management routes are `POST /voiceprints/rename`, `/voiceprints/remove-template` (one template; its empty profile is removed too), `/voiceprints/merge` (templates and close same-source templates combine; no template is dropped just to satisfy the enrollment cap), `/voiceprints/remove`, and `/voiceprints/clear`. Any removal also deletes its audition clips. Removing a name from the text registry is independent and does not delete voiceprints. Deleting meetings leaves voiceprints and their clips untouched unless `POST /meetings/delete` carries `deleteVoiceprints: true`; then every template with an origin in a successfully deleted meeting (including a re-cut below a deleted original) is removed whole. Templates and audition clips therefore outlive their source meetings; the cap only limits new enrollment, and its replacement flow or the library can remove old templates.

## Settings

- Defaults live in `DEFAULT_SETTINGS` in `lib/contracts.js`.
- `settingsVersion` is file metadata and is added by `engine/settings-store.js`.
- Version 1 is the unversioned file format. The ordered migration chain runs before normalisation, so unknown/retired keys are dropped and defaults fill missing fields.
- On macOS a fresh install defaults `remoteMeeting` to `false`; other platforms default to `true`. Explicit saved values win on every platform.
- Writes use a temporary file and atomic rename. A migration/normalisation backup is kept as `settings.json.bak`; unreadable JSON is kept as `settings.json.corrupt`.

## Minutes audit

`minutes.audit.json` records verification status, per-claim outcomes, claim/evidence data and digests for the rendered minutes and transcript snapshot. A reader marks the audit stale when either digest no longer matches. Deterministic citation checks live in `lib/minutes-verify.js`; model calls and file writes live in `host/minutes.js`.

## Migration from the plugin directory

Older installations stored meetings, settings, the speaker name book and models inside the plugin directory. At startup the host copies legacy data to the user data roots when the old directory still exists and the destination item is missing. Existing destination files are never overwritten, old files are left in place, and `.migrated-from-plugin-dir.json` in the data root prevents a second import.

An upgrade that replaces the old plugin directory removes the source before migration can run. Back up `meetings/`, `settings.json` and `speakers.json` from that directory before upgrading; include `models/` only when an offline copy is needed.

The engine exposes the corresponding locations with `--data`, `--models`/`--cache` and `--root`. The host reads `DSH_MEETING_DATA`, `DSH_MEETING_CACHE` and `DSH_MEETING_STATE` for its three roots.
