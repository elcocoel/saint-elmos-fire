"""A connector's scope note accompanies the server-specific question in Fire's first-add prompt."""
from pathlib import Path
import subprocess

from test_no_orca import BASE, engine


def test_mcp_confirmation_question_and_scope(engine):
    driver = Path(__file__).with_name("mcp_confirm_e2e.mjs")
    subprocess.run(["node", str(driver), BASE], check=True, timeout=90)
