#!/usr/bin/env python3
"""The self-check's worker for ears that have no stack yet (Nemotron Unified, Whisper turbo): the engine's generic
``tools/mlx_asr_worker.py`` (Fire's JSON-lines protocol) on the Hugging Face repo the recipe names. It runs on the box's
own venv, which has none of the server's packages, so it reads its model from the environment, as the sibling client
starts ``[python, worker]`` with no arguments (voice/nemotron_sibling.py):

    FIRE_CHECK_MODEL   the repo id (from the local cache, offline)
    FIRE_CHECK_LOAD    mlx_audio.stt.load's keyword arguments, as JSON
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))

from mlx_asr_worker import serve  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(serve(os.environ["FIRE_CHECK_MODEL"],
                           load_kwargs=json.loads(os.environ.get("FIRE_CHECK_LOAD") or "{}")))
