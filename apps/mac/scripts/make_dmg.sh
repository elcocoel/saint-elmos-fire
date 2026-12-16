#!/usr/bin/env bash
set -euo pipefail

# The public drag-to-Applications installer. Packaging preserves the signed app.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:-${ROOT}/dist/Fire.app}"
DIST="${FIRE_DIST_DIR:-${ROOT}/dist}"
DMGBUILD="${FIRE_DMGBUILD:-${ROOT}/.dmg-venv/bin/dmgbuild}"
IDENTITY="${FIRE_CODESIGN_IDENTITY:-B8F498CE9A75B6D2B5E0BDF86C5297B118F12370}"
KEYCHAIN="${FIRE_KEYCHAIN:-$(security default-keychain -d user | tr -d '"' | sed 's/^ *//')}"
NOTARY_PROFILE="${FIRE_NOTARY_PROFILE:-constellation-notary}"
die() { printf 'fire-dmg: %s\n' "$*" >&2; exit 1; }

[[ -d "${APP}" ]] || die "missing app: ${APP}"
[[ -x "${DMGBUILD}" ]] || die "install scripts/requirements-dmg.txt into ${ROOT}/.dmg-venv (or set FIRE_DMGBUILD)"
codesign --verify --deep --strict "${APP}"
xcrun stapler validate "${APP}"
syspolicy_check distribution "${APP}"

SHORT="$(plutil -extract CFBundleShortVersionString raw "${APP}/Contents/Info.plist")"
BUILD="$(plutil -extract CFBundleVersion raw "${APP}/Contents/Info.plist")"
DMG="${DIST}/Fire-${SHORT}.dmg"
[[ ! -e "${DMG}" ]] || die "immutable artifact already exists: ${DMG}"
mkdir -p "${DIST}"

# dmgbuild writes Finder's layout directly; no GUI automation or timing sleeps.
"${DMGBUILD}" -s "${ROOT}/scripts/dmg-settings.py" -D app="${APP}" \
  -D background="${ROOT}/scripts/dmg-assets/dmg-background.png" "Fire" "${DMG}"
codesign --sign "${IDENTITY}" --keychain "${KEYCHAIN}" --timestamp "${DMG}"
codesign --verify --strict "${DMG}"
xcrun notarytool submit "${DMG}" --keychain "${KEYCHAIN}" \
  --keychain-profile "${NOTARY_PROFILE}" --wait --output-format json > "${DMG}.notary.json"
[[ "$(plutil -extract status raw "${DMG}.notary.json")" == Accepted ]] || die "DMG notarization failed: ${DMG}.notary.json"
NOTARY_ID="$(plutil -extract id raw "${DMG}.notary.json")"
xcrun notarytool log "${NOTARY_ID}" --keychain "${KEYCHAIN}" \
  --keychain-profile "${NOTARY_PROFILE}" "${DMG}.notary-log.json"
xcrun stapler staple "${DMG}"
xcrun stapler validate "${DMG}"
bash "${ROOT}/scripts/verify_distribution.sh" "${DMG}"
(cd "${DIST}" && shasum -a 256 "$(basename "${DMG}")") > "${DMG}.sha256"
printf 'fire-dmg: verified %s\n' "${DMG}"
