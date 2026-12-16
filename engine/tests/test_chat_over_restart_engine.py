"""A chat that is open when Fire stops can be written in after Fire starts again, empty or with an answer in it: a real
engine, Fire's page in a headless window whose storage outlives it, and a stand-in for Claude Code that takes seconds to
connect, as the real one does on a slow machine. The window opens before the app is there, and the engine refuses its
chat until then. The world is test_setup_command_engine.py's: nothing real is touched.

Opt in with ``FIRE_ENGINE_E2E=1`` and a built page (``npm run build``)."""

from __future__ import annotations

import json
import subprocess

import pytest

from test_setup_command_engine import ROOT, SECRET, Outside, pytestmark  # noqa: F401 (the same opt-in)

#: How long each start of the app takes after the restart, in seconds.
SLOW = 3


def window(world: Outside, *what: str) -> dict:
    run = subprocess.run(["node", str(ROOT / "apps/fire/tests/e2e/chat_over_restart_page.mjs"), world.base, SECRET,
                          str(world.home / "window.json"), *what], capture_output=True, text=True, timeout=120, cwd=ROOT)
    assert run.returncode == 0, run.stderr[-2000:] + world.tail()
    return json.loads(run.stdout.splitlines()[-1])


def keep_as_claude_does(world: Outside, words: str) -> None:
    """The chat in Claude Code's own record, where the bridge reads it after a restart (the stand-in keeps none)."""
    log = [json.loads(line) for line in (world.home / "claude.jsonl").read_text().splitlines()]
    session = next(arg.split("=", 1)[1] for row in reversed(log) for arg in row.get("argv", []) if arg.startswith("--session-id="))
    line = {"sessionId": session, "cwd": str(world.home / "Fire"), "isSidechain": False, "timestamp": "2026-01-01T00:00:00.000Z"}
    rows = [{**line, "type": "user", "uuid": "u1", "parentUuid": None, "message": {"role": "user", "content": words}},
            {**line, "type": "assistant", "uuid": "a1", "parentUuid": "u1", "message": {
                "id": "m1", "role": "assistant", "model": "haiku", "stop_reason": "end_turn",
                "content": [{"type": "text", "text": f"ok: {words}"}], "usage": {"input_tokens": 1, "output_tokens": 1}}}]
    folder = world.home / ".claude/projects/fire"
    folder.mkdir(parents=True)
    (folder / f"{session}.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))


@pytest.mark.parametrize("words", [None, "hello there"], ids=["empty", "with an answer"])
def test_a_chat_open_when_fire_stops_has_its_message_box_after_the_next_start(words):
    world = Outside("chat over restart")
    try:
        world.start()
        world.open_window()
        assert world.setup("--app", "claude-code", "--voice", "light", "--no-language-add-on")[0] == 0
        world.close_window()
        before = window(world, "open", *([words] if words else []))
        assert before["box"] and (not words or f"ok: {words}" in before["words"])
        world.stop()
        if words:
            keep_as_claude_does(world, words)

        claude = world.home / "bin/claude"
        claude.write_text(claude.read_text().replace("import os, sys\n", f"import os, sys, time\ntime.sleep({SLOW})\n", 1))
        world.start()
        after = window(world, "back")
        assert world.rows()["claude-code"]["state"] == "connected"
        assert after["box"], f"no message box: {after['words'][:400]}"
        assert after["wrote"] == "and now?" and "no Orca chat" not in after["words"]
        assert not words or f"ok: {words}" in after["words"]
    finally:
        world.finish()
