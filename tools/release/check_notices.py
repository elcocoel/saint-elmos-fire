#!/usr/bin/env python3
"""Every download carries THIRD-PARTY-NOTICES.md, the same bytes as the source's.

    python -I check_notices.py <source's THIRD-PARTY-NOTICES.md> <payload .tar.gz, unpacked app folder or Fire.app> ...

stage.sh runs it on the four payloads, package-desktop.sh on the unpacked Windows and Linux apps its installers hold, and
verify_distribution.sh on the Mac app as a customer gets it. Stdlib only.
"""
from __future__ import annotations

import sys
import tarfile
from pathlib import Path

NAME = "THIRD-PARTY-NOTICES.md"


def carried(download: Path) -> bytes | None:
    """The notices inside one download, or None."""
    if download.is_dir():
        for folder in ("Contents/Resources", "resources"):
            if (download / folder / NAME).is_file():
                return (download / folder / NAME).read_bytes()
        return None
    with tarfile.open(download) as archive:
        for name in (f"./{NAME}", NAME):
            try:
                member = archive.extractfile(name)
            except KeyError:
                continue
            return member.read() if member else None
    return None


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        raise SystemExit(__doc__)
    source = Path(argv[0]).read_bytes()
    if not source.strip():
        raise SystemExit(f"{argv[0]} is empty")
    bad = 0
    for item in argv[1:]:
        found = carried(Path(item))
        state = "missing" if found is None else "ok" if found == source else "not the source's"
        bad += state != "ok"
        print(f"{NAME} {state}: {item}", file=sys.stdout if state == "ok" else sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
