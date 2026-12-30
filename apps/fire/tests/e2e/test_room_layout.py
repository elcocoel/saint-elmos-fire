"""One answer to "the phone's layout or the tablet's", from the room there is, and asked again on every change of size: today's
iPhones, iPads and desktop windows keep theirs, a folding phone has the phone's closed and the tablet's open, every change from
one size to another keeps the chat and a half-written message, no button lies under a folding phone's clock or camera, and an
opened image stands clear of them whole. In WebKit and Chromium, as a browser and with Fire's app played beside the page (``room_layout_e2e.mjs``),
on the no-Orca engine (test_no_orca.py: the toy apps, no Orca, no tokens).

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_room_layout.py

``ROOM_LAYOUT_SHOTS``: where the pictures go.
"""
import os
import subprocess
from pathlib import Path

from test_no_orca import BASE, ROOT, engine  # noqa: F401  (the engine fixture)


def test_the_layout_follows_the_room(engine):  # noqa: F811
    driver = Path(__file__).with_name("room_layout_e2e.mjs")
    result = subprocess.run(["node", "--max-old-space-size=768", "--import", "tsx", str(driver), BASE, *filter(None, [os.environ.get("ROOM_LAYOUT_SHOTS")])],
                            cwd=ROOT, capture_output=True, text=True, timeout=1200)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "the layout does not follow the room (see the output above)"
