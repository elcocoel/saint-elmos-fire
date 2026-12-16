"""A private copy of Orca.app for tests that run Orca's own code (tools/scratch-orca.sh app, or SCRATCH_ORCA_APP).

No test runs the installed Orca: `scratch_copy` refuses an app, or an app binary, that is or resolves into an
Applications folder."""
import os
from pathlib import Path
import subprocess

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRATCH_ORCA = REPO / "tools" / "scratch-orca.sh"
INSTALLED = (Path("/Applications"), Path("/System/Volumes/Data/Applications"), Path.home() / "Applications")


def scratch_copy(app: Path) -> Path:
    """The app path, when it is a scratch copy: never an installed Orca, nor a link into one."""
    for path in (app, app / "Contents/MacOS/Orca"):
        resolved = path.resolve()
        if any(resolved == root.resolve() or resolved.is_relative_to(root.resolve()) for root in INSTALLED):
            raise ValueError(f"refusing to run an installed Orca: {path} is {resolved}")
    return app


def orca_copy() -> Path:
    """The scratch copy, made on first use; the test is skipped when there is no Orca to copy."""
    raw = os.environ.get("SCRATCH_ORCA_APP")
    if not raw:
        made = subprocess.run([str(SCRATCH_ORCA), "app"], capture_output=True, text=True)
        if made.returncode or not made.stdout.strip():
            pytest.skip("needs a scratch copy of Orca.app (tools/scratch-orca.sh app): " + made.stderr.strip()[-300:])
        raw = made.stdout.strip().splitlines()[-1]
    return scratch_copy(Path(raw))
