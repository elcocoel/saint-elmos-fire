"""The side strips hold one rule for every connected app.

One real engine with every app in it, each made up but declaring the pages its real bridge declares (strips_app.py), and one
more app with forty pages that no line of Fire knows. ``strips_e2e.mjs`` checks each app's window: the logos never move or
get cut off, every page is on the strip or in the Settings its bridge says, and opens there. No app is started, nothing is
sent anywhere. ``STRIPS_SHOTS=<folder>`` keeps pictures.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
from strips_world import World, free_port

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]


def test_every_apps_pages_stand_where_they_belong(tmp_path):
    dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = World(dist, int(os.environ.get("FIRE_STRIPS_PORT") or free_port()), many=True)
    try:
        world.wait()
        pages = tmp_path / "pages.json"
        # What the engine shows, not only what the bridge's file says: a page it drops would fail here.
        shown = {row["id"]: row["sections"] for row in world.homes() if row["id"] in world.pages}
        assert {app: [page["id"] for page in rows if page["id"] != "mcp"] for app, rows in world.pages.items()} == {
            app: [page["id"] for page in shown[app]] for app in world.pages}
        pages.write_text(json.dumps(shown))
        shots = os.environ.get("STRIPS_SHOTS")
        run = subprocess.run(["node", str(HERE / "strips_e2e.mjs"), world.base, str(pages), *([shots] if shots else [])],
                             cwd=APP, capture_output=True, text=True, timeout=900)
        print(run.stdout)
        assert run.returncode == 0, run.stdout[-6000:] + run.stderr[-3000:]
    finally:
        world.close()
