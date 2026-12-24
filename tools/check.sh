#!/usr/bin/env bash
# The one gate. Run it from any folder before you send a change; it ends with "check: all green".
# It needs the setup in AGENTS.md: the venv at .venv (with engine/requirements-test.txt) and npm ci.
# Everything runs headless and offline: no window, no sound, no installed app.
# macOS has no `timeout`, so nothing here uses it.

cd "$(dirname "$0")/.." || exit 1
set -euo pipefail

PY="${CHECK_PYTHON:-.venv/bin/python}"
[[ -x "$PY" ]] || { echo "check: no Python at $PY; set up the venv first (AGENTS.md)" >&2; exit 1; }
PY="$(cd "$(dirname "$PY")" && pwd)/$(basename "$PY")"
[[ -d node_modules ]] || { echo "check: no node_modules; run npm ci first" >&2; exit 1; }

# The base the literal scan compares with: where this branch left main (CHECK_BASE to change it).
base="$(git merge-base HEAD "${CHECK_BASE:-main}" 2>/dev/null || git rev-parse HEAD)"

# Every temp folder the tests make lands in one folder of this run's, removed at the end, failed or not.
check_tmp="$(mktemp -d "${TMPDIR:-/tmp}/fire-check.XXXXXX")"
trap 'rc=$?; chmod -R u+w "$check_tmp" 2>/dev/null; rm -rf "$check_tmp" || true; exit $rc' EXIT
export TMPDIR="$check_tmp"

step() { printf '\n== %s\n' "$1"; }

step "node $(node -v), $("$PY" --version)"
step generic;           node tools/check-generic.mjs
step boundary;          node tools/check-boundary.mjs
step platform-data;     "$PY" -I tools/release/check_platform_data.py
step platform-boundary; "$PY" -I -B tools/release/check_platform_boundary.py "$PWD" --node-modules "$PWD/node_modules"
step tokens;            node packages/tokens/src/emit.ts --check
step literals;          node tools/ui-gate/check-literals.mjs --diff --base "$base"
step spacing;           node tools/check-spacing.mjs
step waste;             node tools/check-waste.mjs
step settings;          node tools/check-settings.mjs
# What Fire does for Orca's chats alone, against its record (an export may leave it out).
if [[ -f tools/check-orca-only.mjs ]]; then step orca-only; node tools/check-orca-only.mjs; fi
# An app's own version of something Fire has a shared part for, against the record of the known ones, which only gets
# shorter (an export may leave it out).
if [[ -f tools/check-one-solution.mjs ]]; then step one-solution; node tools/check-one-solution.mjs; fi
# An app kept outside the public set carries its own checks in tools/gate.sh; each one here runs, in its own folder.
for gate in apps/*/tools/gate.sh; do
    [[ -f "$gate" ]] || continue
    app_dir="$(dirname "$(dirname "$gate")")"
    step "$(basename "$app_dir")"; (cd "$app_dir" && bash tools/gate.sh)
done
# Each Orca package below runs where this checkout has it (an export may leave one out).
# Orca's organizer, copied byte for byte (packages/orca-sidebar/lift): the copy against its manifest, the change
# against its scope (scope.json), the generated module the page loads against its source, and the package's own
# typecheck and tests under its own tsconfig.
if [[ -d packages/orca-sidebar ]]; then
    step orca-sidebar
    node packages/orca-sidebar/tools/check_lift.mjs
    node packages/orca-sidebar/tools/bundle.mjs --check
    node packages/orca-sidebar/tools/check_scope.mjs --base "$base"
    node_modules/.bin/tsc --noEmit -p packages/orca-sidebar/tsconfig.json
    npm run --silent test:orca-sidebar
fi

# Orca's terminal code, copied byte for byte (packages/orca-terminal/lift): the copy against its manifest, the bundle the
# page imports, its typecheck, and the tests that run Orca's functions and Fire's terminal on the same input.
if [[ -d packages/orca-terminal ]]; then
    step orca-terminal
    node packages/orca-terminal/tools/check_lift.mjs
    node packages/orca-terminal/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-terminal/tsconfig.json
    npm run --silent test:orca-terminal
fi

# Orca's window ownership, copied byte for byte (packages/orca-windows/lift): which window holds a workspace or a bot,
# drawn by Fire as groups in its one window. The copy against its manifest, the bundle the page imports, its typecheck and
# the tests that run Orca's claims through Fire's bridge.
if [[ -d packages/orca-windows ]]; then
    step orca-windows
    node packages/orca-windows/tools/check_lift.mjs
    node packages/orca-windows/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-windows/tsconfig.json
    npm run --silent test:orca-windows
fi

# Orca's bot settings, copied byte for byte (packages/orca-bots/lift, its pages as references in lift/ref): the copy
# against its manifest, Orca's words and the generated module against their source, the package's typecheck and tests,
# and the 51 rows of Orca's bot settings and operations against Fire (rows.json, tools/check_rows.mjs).
if [[ -d packages/orca-bots ]]; then
    step orca-bots
    node packages/orca-bots/tools/check_lift.mjs
    node packages/orca-bots/tools/labels.mjs --check
    node packages/orca-bots/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-bots/tsconfig.json
    npm run --silent test:orca-bots
    node packages/orca-bots/tools/check_rows.mjs
fi

# Orca's chat pane logic, copied byte for byte (packages/orca-chat/lift, the worker chip first): the copy against its
# manifest, the generated module the page loads against its source, and the package's typecheck and parity tests
# (Fire's bridge on the inputs Orca's own tests use, against the words they expect).
if [[ -d packages/orca-chat ]]; then
    step orca-chat
    node packages/orca-chat/tools/check_lift.mjs
    node packages/orca-chat/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-chat/tsconfig.json
    npm run --silent test:orca-chat
fi
step web-tests;         npm test --silent
step voice-web-tests;   npm run --silent test:voice-web
# Two engine tests read voice models from this machine's disk; a clean checkout has none, so they are left out here.
step engine-tests
(cd engine && "$PY" -m pytest tests -q -p no:cacheprovider \
  --deselect tests/test_newest_asr.py::test_unavailable_with_a_reason_until_venv_worker_and_model_exist \
  --deselect tests/test_speech_replay.py::test_a_phrase_is_rendered_again_in_the_chats_current_voice)

printf '\ncheck: all green\n'
