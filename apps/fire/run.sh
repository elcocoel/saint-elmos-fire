#!/usr/bin/env bash
# Start Fire: one command brings up the server (127.0.0.1 only), its speech
# models and the web page, then opens the page in Chrome.
#   ./run.sh                      -> http://127.0.0.1:8848/
#   ./run.sh --port 8849          -> another port
#   ./run.sh --door fire=8848 --door other=8849   -> one engine, a door per port (every door's port is checked)
#   FIRE_NO_OPEN=1 ./run.sh  -> do not open Chrome
#   FIRE_ALLOWED_CHATS=id1,id2 ./run.sh   -> refuse selecting any other Orca chat (tests)
#   FIRE_STATE=<dir> ./run.sh             -> keep Voice ID state elsewhere (tests); default state/ (repo root)
# Stop with Ctrl-C.
set -euo pipefail

APP="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"   # apps/fire
ROOT="$(cd -- "${APP}/../.." && pwd)"                       # the repo root: venvs, state, setup.sh

PORT="${FIRE_PORT:-8848}"
# With --door NAME=PORT (or --door=NAME=PORT) every door's port must be free, and Fire's door is the
# page to open.
DOOR_PORTS=()
FIRE_DOOR_PORT=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
    if [[ "${args[i]}" == "--port" && $((i + 1)) -lt ${#args[@]} ]]; then PORT="${args[i + 1]}"; fi
    if [[ "${args[i]}" == --port=* ]]; then PORT="${args[i]#--port=}"; fi
    door=""
    if [[ "${args[i]}" == "--door" && $((i + 1)) -lt ${#args[@]} ]]; then door="${args[i + 1]}"; fi
    if [[ "${args[i]}" == --door=* ]]; then door="${args[i]#--door=}"; fi
    if [[ -n "${door}" ]]; then
        DOOR_PORTS+=("${door##*=}")
        if [[ "${door%%=*}" == "fire" ]]; then FIRE_DOOR_PORT="${door##*=}"; fi
    fi
done
if [[ ${#DOOR_PORTS[@]} -gt 0 ]]; then
    PORT="${FIRE_DOOR_PORT:-${DOOR_PORTS[0]}}"
    CHECK_PORTS=("${DOOR_PORTS[@]}")
else
    CHECK_PORTS=("${PORT}")
fi

for check in "${CHECK_PORTS[@]}"; do
    if lsof -nP -iTCP:"${check}" -sTCP:LISTEN >/dev/null 2>&1; then
        echo "Port ${check} is already in use. Is Fire already running? (lsof -nP -iTCP:${check} -sTCP:LISTEN)" >&2
        exit 1
    fi
done
if [[ ! -x "${ROOT}/.venv/bin/python" ]]; then
    echo "Fire is not set up yet. Run: ${ROOT}/setup.sh" >&2
    exit 1
fi
if [[ ! -f "${APP}/dist/index.html" ]]; then
    echo "== building the web page (first run)"
    (cd "${ROOT}" && { [[ -d node_modules ]] || npm ci; } && npm run build)
fi

export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export FIRE_STATE="${FIRE_STATE:-${ROOT}/state}"
export FIRE_PORT="${PORT}"
if [[ -n "${FIRE_ALLOWED_CHATS:-}" ]]; then
    export FIRE_ALLOWED_CHATS
fi
mkdir -p "${FIRE_STATE}"

URL="http://127.0.0.1:${PORT}/"
if [[ -z "${FIRE_NO_OPEN:-}" ]]; then
    # Open the page once the server answers (the speech models keep warming behind it).
    (
        for _ in $(seq 1 120); do
            if curl -fs -o /dev/null "${URL}api/speech-pipelines"; then
                open -a "Google Chrome" "${URL}" 2>/dev/null || open "${URL}"
                exit 0
            fi
            sleep 0.5
        done
    ) &
fi
echo "Fire: ${URL}  (Ctrl-C to stop)"

cd "${ROOT}/engine"
exec ../.venv/bin/python -m fire_engine "$@"
