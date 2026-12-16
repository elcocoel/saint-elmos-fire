"""The window from a file, driven as an agent drives it (no-Orca fixture home, no tokens):
"put the panel on the right" clones fire, edits the copy and switches; a broken file keeps the last good and says why;
undo and ctrl-alt-shift-escape bring Fire's own layout back."""
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_layouts(engine):
    script = Path(__file__).with_name('layouts_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'layout checks failed (see output above)'
