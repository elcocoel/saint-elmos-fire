"""Make an assembled payload one edition (engine/fire_engine/editions.json): stamp it, and leave every dev-only file out
of an alpha payload. apps/mac/scripts/assemble-payload.sh runs it on every payload, Mac, Windows and Linux alike, before
the payload is compiled and signed.

    python -I apply_edition.py <payload> <edition>      # edition: alpha or dev

Prints the edition. Stdlib only; runs on any Python 3.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def apply(payload: Path, edition: str) -> list[str]:
    """Stamp ``payload`` with ``edition``; for alpha remove the dev-only files. Returns the removed paths."""
    data = json.loads((payload / "engine/fire_engine/editions.json").read_text(encoding="utf-8"))
    if edition not in data["editions"]:
        raise SystemExit(f"unknown edition {edition!r}; Fire's editions are {', '.join(data['editions'])}")
    removed = []
    if edition != "dev":
        for rel in data["devOnly"]["files"]:
            path = payload / rel
            if not path.is_file():
                raise SystemExit(f"editions.json names {rel}, which this payload doesn't have")
            path.unlink()
            removed.append(rel)
    (payload / "engine/fire_engine/edition.stamp").write_text(edition + "\n", encoding="utf-8")
    return removed


def main(argv: list[str]) -> None:
    if len(argv) != 2:
        raise SystemExit(__doc__)
    payload, edition = Path(argv[0]), argv[1]
    apply(payload, edition)
    print(edition)


if __name__ == "__main__":
    main(sys.argv[1:])
