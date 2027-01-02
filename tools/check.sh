#!/usr/bin/env bash
# The whole check: the source checks, the typechecks, the page tests and the engine tests, from any folder. It stops at the
# first failure, and ends with "check: all green" when everything passed.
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

# All of it, or a stretch: CHECK_FROM=<step> starts there, CHECK_TO=<step> ends there. A stretch never says "all green".
from="${CHECK_FROM:-}" to="${CHECK_TO:-}" past=""
step() {
    [[ -z "$past" && ( -z "$from" || "$from" == "$1" ) ]] || return 1
    from=""
    [[ "$to" != "$1" ]] || { past=1; to=""; }
    printf '\n== %s\n' "$1"
}

printf '\n== %s\n' "node $(node -v), $("$PY" --version)"
step generic &&          node tools/check-generic.mjs
step boundary &&         node tools/check-boundary.mjs
step platform-data &&    "$PY" -I tools/release/check_platform_data.py
step platform-boundary && "$PY" -I -B tools/release/check_platform_boundary.py "$PWD" --node-modules "$PWD/node_modules"
step tokens &&           node packages/tokens/src/emit.ts --check
step literals &&         node tools/ui-gate/check-literals.mjs --diff --base "$base"
step spacing &&          node tools/check-spacing.mjs
step composer-menu &&     node tools/check-composer-menu.mjs
step waste &&            node tools/check-waste.mjs
step settings &&         node tools/check-settings.mjs
step one-choice &&       node tools/check-one-choice.mjs
# What Fire does for Orca's chats alone, against its record (an export may leave it out).
if [[ -f tools/check-orca-only.mjs ]] && step orca-only; then node tools/check-orca-only.mjs; fi
# An app's own version of something Fire has a shared part for, against the record of the known ones, which only gets
# shorter (an export may leave it out).
if [[ -f tools/check-one-solution.mjs ]] && step one-solution; then node tools/check-one-solution.mjs; fi
# The contract and what every connected app brings to it: its pages, its catalogue, its commands.
if step contract; then
    "$PY" packages/saint-elmo-contract/tools/world_check.py > "$check_tmp/contract.txt" || { sed -n '/^FAIL/,$p' "$check_tmp/contract.txt"; exit 1; }
    # Left out: the test that wants nothing of Orca's put off. The families still list what Fire takes over later.
    "$PY" -m pytest packages/saint-elmo-contract/tools/test_world_check.py packages/saint-elmo-contract/tools/test_section_descriptions.py -q -p no:cacheprovider \
      --deselect packages/saint-elmo-contract/tools/test_world_check.py::test_the_world_check_passes_and_no_family_is_gated
fi
# An app kept outside the public set carries its own checks in tools/gate.sh; each one here runs, in its own folder.
for gate in apps/*/tools/gate.sh; do
    [[ -f "$gate" ]] || continue
    app_dir="$(dirname "$(dirname "$gate")")"
    if step "$(basename "$app_dir")"; then (cd "$app_dir" && bash tools/gate.sh); fi
done
# Each Orca package below runs where this checkout has it (an export may leave one out).
# Orca's organizer, copied byte for byte (packages/orca-sidebar/lift): the copy against its manifest, the change
# against its scope (scope.json), the generated module the page loads against its source, and the package's own
# typecheck and tests under its own tsconfig.
if [[ -d packages/orca-sidebar ]] && step orca-sidebar; then
    node packages/orca-sidebar/tools/check_lift.mjs
    node packages/orca-sidebar/tools/bundle.mjs --check
    node packages/orca-sidebar/tools/check_scope.mjs --base "$base"
    node_modules/.bin/tsc --noEmit -p packages/orca-sidebar/tsconfig.json
    npm run --silent test:orca-sidebar
fi

# Orca's terminal code, copied byte for byte (packages/orca-terminal/lift): the copy against its manifest, the bundle the
# page imports, its typecheck, and the tests that run Orca's functions and Fire's terminal on the same input.
if [[ -d packages/orca-terminal ]] && step orca-terminal; then
    node packages/orca-terminal/tools/check_lift.mjs
    node packages/orca-terminal/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-terminal/tsconfig.json
    npm run --silent test:orca-terminal
fi

# Orca's window ownership, copied byte for byte (packages/orca-windows/lift): which window holds a workspace or a bot,
# drawn by Fire as groups in its one window. The copy against its manifest, the bundle the page imports, its typecheck and
# the tests that run Orca's claims through Fire's bridge.
if [[ -d packages/orca-windows ]] && step orca-windows; then
    node packages/orca-windows/tools/check_lift.mjs
    node packages/orca-windows/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-windows/tsconfig.json
    npm run --silent test:orca-windows
fi

# Orca's browser picker and agent cursor, copied byte for byte (packages/orca-browser/lift): the copy against its manifest,
# the two bundles (the engine's orca_pick.js and the page's cursor), its typecheck and the tests.
if [[ -d packages/orca-browser ]] && step orca-browser; then
    node packages/orca-browser/tools/check_lift.mjs
    node packages/orca-browser/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-browser/tsconfig.json
    npm run --silent test:orca-browser
fi

# Orca's bot settings, copied byte for byte (packages/orca-bots/lift, its pages as references in lift/ref): the copy
# against its manifest, Orca's words and the generated module against their source, the package's typecheck and tests,
# and the 51 rows of Orca's bot settings and operations against Fire (rows.json, tools/check_rows.mjs).
if [[ -d packages/orca-bots ]] && step orca-bots; then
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
if [[ -d packages/orca-chat ]] && step orca-chat; then
    node packages/orca-chat/tools/check_lift.mjs
    node packages/orca-chat/tools/bundle.mjs --check
    node_modules/.bin/tsc --noEmit -p packages/orca-chat/tsconfig.json
    npm run --silent test:orca-chat
fi
step web-tests &&        npm test --silent
step voice-web-tests &&  npm run --silent test:voice-web
# Two engine tests read voice models from this machine's disk; a clean checkout has none, so they are left out here.
step engine-tests && (cd engine && "$PY" -m pytest tests -q -p no:cacheprovider \
  --deselect tests/test_newest_asr.py::test_unavailable_with_a_reason_until_venv_worker_and_model_exist \
  --deselect tests/test_speech_replay.py::test_a_phrase_is_rendered_again_in_the_chats_current_voice)

[[ -z "$from$to" ]] || { echo "check: no step named $from$to" >&2; exit 1; }
if [[ -n "${CHECK_FROM:-}${CHECK_TO:-}" ]]; then
    printf '\ncheck: green, only %s to %s\n' "${CHECK_FROM:-the first step}" "${CHECK_TO:-the last}"
else
    printf '\ncheck: all green\n'
fi
