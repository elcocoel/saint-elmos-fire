#!/bin/bash
# Measure the exact files people will download, before they are public: writes run.json and pushes the branch `speed-check`,
# which starts the run. The links must open without signing in (a prerelease's files do).
# usage: candidate.sh <name> <the payload's commit> <link to Fire-Setup-x64.exe> <link to the amd64 .deb>
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 4 && "$2" =~ ^[0-9a-f]{40}$ ]] || { sed -n 4p "$0" >&2; exit 2; }
[[ "$(git branch --show-current)" == speed-check ]] || { echo "Check out the branch speed-check first" >&2; exit 2; }
for link in "$3" "$4"; do curl -fsSLI -o /dev/null "$link" || { echo "This link doesn't open: $link" >&2; exit 1; }; done
node -e 'const [name, version, windows, linux] = process.argv.slice(1);
  require("fs").writeFileSync("tools/speed-check/run.json", JSON.stringify({name, version, windows, linux, repair: false}, null, 2) + "\n")' "$@"
git add tools/speed-check/run.json
git commit -q --allow-empty -m "Speed check: $1"
git push origin HEAD:speed-check
