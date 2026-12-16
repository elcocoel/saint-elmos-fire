#!/usr/bin/env bash
set -euo pipefail

# Assess what a customer extracts/copies, not only the build directory.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ARTIFACT="${1:?usage: verify_distribution.sh artifact.zip|artifact.dmg}"
TMP="$(mktemp -d)"
MOUNT=""
cleanup() {
  if [[ -n "${MOUNT}" ]]; then hdiutil detach "${MOUNT}" >/dev/null || return; fi
  rm -rf "${TMP}"
}
trap cleanup EXIT
case "${ARTIFACT}" in
  *.zip)
    python3 "${ROOT}/scripts/check_zip_metadata.py" "${ARTIFACT}"
    ditto -x -k "${ARTIFACT}" "${TMP}/extracted"
    ;;
  *.dmg)
    codesign --verify --strict "${ARTIFACT}"
    xcrun stapler validate "${ARTIFACT}"
    assessment="$(spctl -a -vvv -t open --context context:primary-signature "${ARTIFACT}" 2>&1)"
    printf '%s\n' "$assessment"
    [[ "$assessment" == *"Notarized Developer ID"* ]]
    MOUNT="${TMP}/mounted"
    mkdir "${MOUNT}"
    hdiutil attach -readonly -nobrowse -mountpoint "${MOUNT}" "${ARTIFACT}" >/dev/null
    [[ "$(readlink "${MOUNT}/Applications")" == /Applications ]]
    ditto "${MOUNT}/Fire.app" "${TMP}/extracted/Fire.app"
    ;;
  *) printf 'unsupported artifact: %s\n' "${ARTIFACT}" >&2; exit 1 ;;
esac
APP="${TMP}/extracted/Fire.app"
[[ "$(plutil -extract CFBundleIdentifier raw "${APP}/Contents/Info.plist")" == com.elementarycomplexity.fire ]]
if [[ -n "${2:-}" ]]; then [[ "$(plutil -extract CFBundleShortVersionString raw "${APP}/Contents/Info.plist")" == "$2" ]]; fi
if [[ -n "${3:-}" ]]; then [[ "$(plutil -extract CFBundleVersion raw "${APP}/Contents/Info.plist")" == "$3" ]]; fi
python3 -I "${ROOT}/../../tools/release/check_notices.py" "${ROOT}/../../THIRD-PARTY-NOTICES.md" "${APP}"
codesign --verify --deep --strict "${APP}"
xcrun stapler validate "${APP}"
# Add quarantine to the disposable test copy, as a browser download would.
xattr -w com.apple.quarantine "0081;$(printf '%x' "$(date +%s)");Fire Distribution Verification;" "${APP}"
syspolicy_check distribution "${APP}"
assessment="$(spctl -a -vvv "${APP}" 2>&1)"
printf '%s\n' "$assessment"
[[ "$assessment" == *"Notarized Developer ID"* ]]
printf 'fire-distribution: customer copy accepted: %s\n' "${ARTIFACT}"
