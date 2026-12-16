#!/usr/bin/env python3
"""AppleDouble entries must never expand inside the signed application."""
import sys
import zipfile


def check(path):
    with zipfile.ZipFile(path) as archive:
        bad = [name for name in archive.namelist()
               if name.startswith("Fire.app/")
               and any(part.startswith("._") for part in name.split("/"))]
    if bad:
        raise ValueError(f"AppleDouble metadata inside signed app: {bad[0]} (use ditto --sequesterRsrc)")


if __name__ == "__main__":
    check(sys.argv[1])
