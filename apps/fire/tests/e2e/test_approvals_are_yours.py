"""An approval is the user's to answer, never an agent's (approvals_are_yours_e2e.mjs says what it checks), on the
no-Orca fixture engine started as an installed Fire's is: with a session secret, so an agent's calls carry its token
(run_engine fences its environment with tools/engine_env.py)."""
import secrets
import subprocess
from pathlib import Path

import pytest

from test_no_orca import BASE, ROOT, run_engine

SECRET = secrets.token_urlsafe(24)


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    yield from run_engine(tmp_path_factory, ["-m", "fire_engine"], secret=SECRET)


def test_only_the_user_answers_an_approval(engine):
    script = Path(__file__).with_name("approvals_are_yours_e2e.mjs")
    result = subprocess.run(["node", "--max-old-space-size=512", str(script), BASE, str(engine["folder"]), SECRET,
                             str(ROOT / ".venv/bin/python"), str(ROOT / "engine/fire_engine/window_mcp.py")],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "approval checks failed (see output above)"
