"""The iPad's edges: the usage line in the bottom safe area, clear of the corners and the window's resize grip, and
nothing of the page's own above the panes (the band there is the app's), with the iPad's insets and corner set as
Fire for iPad sets them; a Mac window and the phone keep their own feet.

Runs ``ipad_edges_e2e.mjs`` in headless Chromium (touch, safe-area insets through the DevTools protocol) on the no-Orca
engine (test_no_orca.py: the toy app, no Orca, no tokens). Its pictures land in ``.gate/ipad-edges/e2e/``.
"""
import subprocess
from pathlib import Path

from test_no_orca import BASE, ROOT, engine  # noqa: F401  (the engine fixture)

HERE = Path(__file__).resolve().parent


def test_the_ipad_edges_hold(engine):
    result = subprocess.run(["node", "--max-old-space-size=768", str(HERE / "ipad_edges_e2e.mjs"), BASE,
                             str(ROOT / ".gate/ipad-edges/e2e")], capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "the iPad's foot or top drifted (see the output above)"
