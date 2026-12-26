"""A test engine for the voice chip on a fresh install (test_voices_follow_box.py): the real engine, ``python -m fire_engine``, with two stand-ins for what this machine can't be:

* **Fish's model is here and none of its voices** (an install from before the voice packs): ``FIRE_FISH_VOICES`` is
  an empty folder and Fish's box counts as installed, so Fish says its own ``no_voice_line``.
* **VoxCPM2 is still downloading**: its box isn't here (its own download line), and the downloads list holds its entry,
  as ``FIRE_TEST_DOWNLOADS`` gives it (JSON, the shape of ``GET /api/voice-boxes/downloads``). Nothing downloads.

Kitten, the light voice that speaks meanwhile, is this machine's own (its box must be installed).

    .venv/bin/python apps/fire/tests/e2e/voices_follow_box_engine.py --door fire=<port>   (from engine/)
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[4] / "engine"
sys.path.insert(0, str(ENGINE))
sys.path.append(str(Path(__file__).resolve().parents[4] / "tools"))
from engine_env import fence  # noqa: E402
fence()  # live, keep and the installed Orca off before the engine reads them (tools/engine_env.py)

from fire_engine import chat_speech, voice_engines  # noqa: E402
from fire_engine.boxes import receipts  # noqa: E402
from fire_engine.boxes import recipes as rc  # noqa: E402
from fire_engine.boxes.layout import Layout  # noqa: E402

# Fish: installed, no voice (its own line).
type(voice_engines.ENGINES["fish"]).availability = (
    lambda self: (True, None) if self.voice_ids() else (False, self.no_voice_line()))
# VoxCPM2: not here yet (its own download line), its download on its way.
type(voice_engines.ENGINES["voxcpm2"]).availability = (
    lambda self: (False, receipts.not_downloaded(Layout.for_engine(), rc.load("voxcpm2"))))
HELD = json.loads(os.environ.get("FIRE_TEST_DOWNLOADS") or "[]")
chat_speech._box_downloads = lambda: [dict(row) for row in HELD]

if __name__ == "__main__":
    from fire_engine.__main__ import main

    raise SystemExit(main())
