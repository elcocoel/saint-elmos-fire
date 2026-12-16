#!/usr/bin/env python3
"""Read the facts Fire's organizer needs from a running Orca, through shipped read methods only, into one JSON file.

    .venv/bin/python packages/orca-sidebar/tools/read_orca.py --runtime <orca-runtime.json> --out <reads.json>

--runtime is required and has no default: this tool never finds an Orca by itself, so it cannot read the
installed one by accident. Point it at a scratch Orca (tools/scratch-orca.sh env prints FIRE_ORCA_RUNTIME).
Every method it calls is in READS below; each is a list or a get, and none writes.
The output is the reader's input (packages/orca-sidebar/src/organize.ts, OrcaReads).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "engine"))
from fire_engine.orca_rpc import OrcaRpc, OrcaUnavailable  # noqa: E402

# method -> the key of its answer the reader takes (None: the whole answer)
READS = {
    "status.get": None,
    "repo.list": "repos",
    "project.list": "projects",
    "projectHostSetup.list": "setups",
    "projectGroup.list": "groups",
    "folderWorkspace.list": "folderWorkspaces",
    "worktree.list": "worktrees",
    "worktree.lineageList": "lineage",
    "ui.get": "ui",
    "settings.get": "settings",
}
PER_REPO = "worktree.detectedList"
OUT_KEYS = {
    "status.get": "status",
    "repo.list": "repos",
    "project.list": "projects",
    "projectHostSetup.list": "projectHostSetups",
    "projectGroup.list": "projectGroups",
    "folderWorkspace.list": "folderWorkspaces",
    "worktree.list": "worktrees",
    "worktree.lineageList": "lineage",
    "ui.get": "ui",
    "settings.get": "settings",
}


async def call(rpc: OrcaRpc, method: str, params: dict | None = None):
    assert method in READS or method == PER_REPO, method
    frame = await rpc.call(method, params or {}, timeout_s=20)
    if not frame.get("ok"):
        error = frame.get("error") or {}
        raise SystemExit(f"read_orca: {method} answered {error.get('code')}: {error.get('message')}")
    return frame.get("result")


async def read_all(rpc: OrcaRpc) -> dict:
    out: dict = {}
    for method, key in READS.items():
        result = await call(rpc, method)
        out[OUT_KEYS[method]] = result if key is None else (result or {}).get(key)
    # settings.get carries saved environment values (agentDefaultEnv: tokens, keys); never let them reach a file.
    (out.get("settings") or {}).pop("agentDefaultEnv", None)
    # status.get also names the machine (often after a person): keep only the version the reader reports.
    out["status"] = {"appVersion": (out["status"] or {}).get("appVersion")}
    out["detectedByRepo"] = {}
    for repo in out["repos"] or []:
        out["detectedByRepo"][repo["id"]] = await call(rpc, PER_REPO, {"repo": repo["id"], "acceptRepoCatalogKind": True})
    out["lineage"] = out["lineage"] or {}
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--runtime", required=True, type=Path, help="the Orca runtime file to read (a scratch Orca's)")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        reads = asyncio.run(read_all(OrcaRpc(runtime_json=args.runtime)))
    except OrcaUnavailable as exc:
        print(f"read_orca: {exc}", file=sys.stderr)
        return 1
    args.out.write_text(json.dumps(reads, indent=1, sort_keys=True) + "\n")
    print(f"read_orca: Orca {reads['status'].get('appVersion')}: {len(reads['repos'] or [])} repos, "
          f"{len(reads['worktrees'] or [])} worktrees, {len(reads['folderWorkspaces'] or [])} folder workspaces -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
