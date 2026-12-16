#!/usr/bin/env bash
# Fire one-shot setup. Idempotent: safe to run again.
#   1. server venv  (.venv, CPython 3.12, pinned by engine/constraints.txt)
#   2. web build: npm workspaces at the repo root, then the Fire door's Vite build (npm ci && npm run build)
# It downloads no speech models: Fire does, once the user chooses a voice.
set -euo pipefail

C="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"   # the repo root
SERVER="${C}/engine"
ORIGINAL="${C}/tools/setup-original.sh"   # the maintainers' own steps, where a checkout has them

echo "== server venv"
if [[ ! -x "${C}/.venv/bin/python" ]]; then
    uv venv --python 3.12 "${C}/.venv"
fi
uv pip install --python "${C}/.venv/bin/python" \
    -r "${SERVER}/requirements.txt" -c "${SERVER}/constraints.txt"

mkdir -p "${SERVER}/models" "${C}/state"
if [[ -f "${ORIGINAL}" ]]; then "${ORIGINAL}" models; fi

echo "== web build"
(cd "${C}" && npm ci && npm run build)

if [[ -f "${ORIGINAL}" ]]; then
    echo "== lift checks"
    "${ORIGINAL}" checks
fi
echo "Fire setup complete. Start with: ${C}/apps/fire/run.sh"
