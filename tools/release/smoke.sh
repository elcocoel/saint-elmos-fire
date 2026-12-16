#!/bin/bash
# The compiled engine boots from the Mac archive in a scratch home (development interpreter).
# usage: smoke.sh <mac payload tar.gz> <engine log> [python]
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
exec "${3:-$repo/.venv/bin/python}" -I "$(dirname "$0")/smoke.py" "$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")" "${3:-$repo/.venv/bin/python}" "$2"
