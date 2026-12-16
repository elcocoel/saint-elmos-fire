# Lifted from: Saint Elmo Systems
# Mode: shim
# Modifications: 1. only DEFAULT_STATE_ROOT, the one name voice/voice_id.py
#   imports, is kept, with PROJECT_ROOT and the imports it needs,
#   byte-identical; the state layer, HERMES_ROOT and every other name are dropped;
#   2. DEFAULT_STATE_ROOT reads $FIRE_STATE, else state/ at the repo root; 3. new module docstring.
"""Fire's state root: the one place Voice ID keeps its enrolment (state/voice_id/)."""

from __future__ import annotations

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_STATE_ROOT = Path(os.environ.get("FIRE_STATE", "")).expanduser() if os.environ.get("FIRE_STATE", "").strip() else PROJECT_ROOT.parent / "state"
