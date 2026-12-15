# Releasing

Releases are prepared from Windows and published to npm and GitHub.

```powershell
$env:NPM_TOKEN = '<npm publish token>'
pwsh tools/release.ps1 -Version 0.4.2 -Notes "release notes"
```

The publishing machine needs Node, pnpm, an authenticated `gh` CLI and `NPM_TOKEN`.

## What `release.ps1` does

1. Rebuilds the Windows sidecars and updates `package.json`.
2. Commits and pushes the version change.
3. Triggers the `macos-sidecars` GitHub Actions workflow. Its `macos-15-intel` runner cross-compiles the universal `.app` bundles, signs them and optionally notarizes them.
4. Waits for the artifact, unpacks it and commits the files under `sidecar/macos/`.
5. Runs `pnpm pack` and applies `tools/fix-pack-modes.mjs`, which restores executable bits on the macOS bundle directories and `Contents/MacOS/*` entries in the tarball.
6. Publishes to npm, creates the GitHub release with versioned and unversioned tarballs, and checks the registry version, registry tarball and release asset URL.

`-Version` defaults to a patch bump. `-DryRun` prints the steps without performing them. `-MacRunId` reuses an existing workflow run and `-SkipBump` resumes without another version bump.

## macOS signing

The workflow is defined in `.github/workflows/macos-sidecars.yml`. Configure these repository secrets only when signed and notarized builds are required:

| Secret | Contents |
|---|---|
| `MACOS_SIGN_IDENTITY` | Developer ID Application identity, for example `Developer ID Application: Name (TEAMID)` |
| `MACOS_CERT_P12` | base64-encoded `.p12` certificate and private key |
| `MACOS_CERT_PASSWORD` | certificate password |
| `MACOS_KEYCHAIN_PASSWORD` | any temporary keychain password |
| `MACOS_NOTARY_KEY_P8` | App Store Connect API `.p8` key, raw or base64 |
| `MACOS_NOTARY_KEY_ID` | API key id |
| `MACOS_NOTARY_ISSUER_ID` | API issuer id |

Without these secrets the workflow produces ad-hoc signed apps and `release.ps1` publishes them with a warning. `-RequireSignedMac` rejects unsigned or un-notarized builds. `-AllowAdHocMac` and `-AllowUnsignedMac` remain accepted as compatibility options.

When an existing workflow run or artifact is reused, the release script checks that its manifest commit matches the current macOS sources and that both app binaries match the SHA-256 hashes in the manifest. A same-version bundle with different contents is rejected.

The macOS helper handshake is manifest `protocol: 2`. Bundles with a lower protocol are disabled by the host until rebuilt by the `macos-sidecars` workflow.

## Other release helpers

- `tools/fix-pack-modes.mjs`: repairs executable modes in an already packed tarball; `tools/test-pack-modes.mjs` covers the rewrite.
- `tools/publish-awesome.ps1`: updates the store entry only when the entry itself changes. The entry points to the unversioned `releases/latest/download/dsh-meeting-plugin.tgz` asset, so normal releases do not need a new tarball PR.
