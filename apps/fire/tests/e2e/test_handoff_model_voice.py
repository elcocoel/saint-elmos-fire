"""Exercise the shared hand-off dialog against the isolated full-capability fixture home."""
import subprocess
from pathlib import Path

from test_no_orca import BASE, engine  # noqa: F401 (pytest fixture)


def test_handoff_model_effort_and_voice(engine):
    script = Path(__file__).with_name("handoff_model_voice_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=512", str(script), BASE], check=True, timeout=120)
