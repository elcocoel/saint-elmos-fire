"""The chat only ever scrolls up and down (the iPhone's wobble).

Runs ``phone_wobble_e2e.mjs`` in WebKit on the no-Orca engine (test_no_orca.py: the toy app and the contract's
fixture app, no Orca, no tokens): one turn full of what runs wide and a long chat title, at three iPhone sizes, an
iPad, and a 1024 and a 1440 window. The page and the chat stay as wide as the screen, the chat never moves sideways,
nothing sticks out unless a box of its own scrolls it (code, tables), and a long draft stays in the composer. Its
pictures land in ``.gate/phone-wobble/``.
"""
import subprocess
from pathlib import Path

from test_no_orca import BASE, ROOT, engine  # noqa: F401  (the engine fixture)

HERE = Path(__file__).resolve().parent


def test_the_chat_never_scrolls_sideways(engine):
    result = subprocess.run(["node", "--max-old-space-size=768", str(HERE / "phone_wobble_e2e.mjs"), BASE,
                             str(ROOT / ".gate/phone-wobble")], capture_output=True, text=True, timeout=900)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "the chat runs wider than the screen (see the output above)"
