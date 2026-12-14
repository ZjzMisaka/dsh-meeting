#!/usr/bin/env bash
# Build the macOS sidecars (MeetingOverlay.app and SystemAudio.app) as universal
# binaries, stamp the package version into their Info.plists, and sign them.
#
# Run on macOS with Xcode / the Command Line Tools:
#   bash scripts/build-macos-sidecars.sh [output-dir]
#
# Without MACOS_SIGN_IDENTITY the bundles get an ad-hoc signature, which is fine
# for local testing. Set MACOS_SIGN_IDENTITY (for example "Developer ID
# Application: Name (TEAMID)") to sign with a real identity for distribution.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${MACOS_SIDECAR_OUT:-$ROOT/sidecar/macos}"
if [[ $# -gt 0 ]]; then OUT="$1"; fi

if [[ -z "${VERSION:-}" ]]; then
  VERSION="$(sed -n 's/^[[:space:]]*"version": "\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -n 1)"
fi
if [[ -z "$VERSION" ]]; then
  echo "build-macos-sidecars: cannot determine the package version" >&2
  exit 1
fi
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "build-macos-sidecars: Xcode Command Line Tools (swiftc) are required" >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/dsh-meeting-macos.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

build_app() {
  local name="$1"
  local minimum_os="$2"
  local source="$ROOT/sidecar/macos/$name/$name.swift"
  local plist="$ROOT/sidecar/macos/$name/Info.plist"
  local app="$OUT/$name.app"
  local binary="$app/Contents/MacOS/$name"

  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS"

  for arch in arm64 x86_64; do
    xcrun --sdk macosx swiftc -O -whole-module-optimization -swift-version 5 -parse-as-library \
      -target "${arch}-apple-macos${minimum_os}" \
      -o "$WORK/${name}-${arch}" "$source"
  done
  lipo -create "$WORK/${name}-arm64" "$WORK/${name}-x86_64" -output "$binary"
  chmod 755 "$binary"

  cp "$plist" "$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${VERSION//[!0-9.]/}" "$app/Contents/Info.plist"

  if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
    codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$app"
  else
    codesign --force --sign - "$app"
  fi
  codesign --verify --strict --verbose=1 "$app"
  echo "built $app ($(lipo -archs "$binary"))"
}

build_app MeetingOverlay 12.0
build_app SystemAudio 14.2
