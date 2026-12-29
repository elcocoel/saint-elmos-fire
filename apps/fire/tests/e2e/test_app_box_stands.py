"""What the page puts over Fire for iPhone's own message box can be seen and pressed: a question's answers, a permission, a
worker's prompt, the line that says the microphone is refused.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_app_box_stands.py

The real page and one engine without Orca, with the stand-in Claude Code of test_request_card_page.py; the app is played beside
the page (``app_box_app.mjs``), in Chromium and WebKit, on an iPhone and on an iPad. The
microphone's line is looked at in Chromium alone, where the microphone is a made-up one: WebKit has none and leaves the page without an answer.
``APP_BOX_SHOTS``: where the pictures go.
"""
import json
import os
import subprocess
from pathlib import Path

from test_request_card_page import PRESSES, ROOT, _asking, _asks

ASKS = {**PRESSES, "a permission": _asks("Bash", {"command": "touch notes.md", "description": "Make a page"})}


def test_what_stands_over_the_apps_box_is_seen_and_pressed(tmp_path):
    answers = tmp_path / "answers.jsonl"
    answers.touch()
    with _asking(tmp_path, answers) as base:
        plan = tmp_path / "plan.json"
        plan.write_text(json.dumps({"base": base, "app": "claude-code", "answers": str(answers), "asks": ASKS, "shots": os.environ.get("APP_BOX_SHOTS")}))
        driver = Path(__file__).with_name("app_box_stands_e2e.mjs")
        seen = subprocess.run(["node", "--import", "tsx", str(driver), str(plan)], cwd=ROOT, capture_output=True, text=True, timeout=600)
    print(seen.stdout[-20000:])
    assert seen.returncode == 0, f"app_box_stands_e2e.mjs failed: {seen.stderr[-4000:]} The engine's log is in {tmp_path}"
