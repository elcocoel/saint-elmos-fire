#!/bin/bash
# Refuse when the release tooling or lockfiles in this checkout differ from <commit>: they run from here, not from the export.
# usage: committed-sources.sh <commit>
# To release a commit whose tooling differs, run from a checkout of that commit (git worktree add --detach <dir> <commit>).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
paths=(tools/release apps/mac/scripts apps/desktop/scripts apps/desktop/builder.cjs apps/desktop/package.json
       apps/desktop/package-lock.json package.json package-lock.json)
changed="$(git -C "$repo" diff --name-only "$commit" -- "${paths[@]}"; git -C "$repo" ls-files --others --exclude-standard -- "${paths[@]}")"
if [[ -n "$changed" ]]; then
    echo "Release tooling in $repo differs from $commit:" >&2
    printf '  %s\n' $changed >&2
    exit 1
fi
