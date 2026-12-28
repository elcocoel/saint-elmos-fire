"""A request waits for the user as long as they take, in every app's bridge: none counts that time against the turn. Each
shipped bridge runs against its stand-in; while the request waits, two hours pass on the bridge's own clock (its timers and
time limits run on it), and the answer still counts. A limit of the app's own is the app's (Hermes', 300 seconds unless the
user sets another): the stand-ins have none. The shared ACP bridge's pace: test_acp_long_turns.py."""
from __future__ import annotations

import asyncio

import pytest

import opencode_worlds
import real_acp_apps
from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_acp_recordings import RISKY
from test_agent_cards import SHIPPED
from test_connections import FAKES, _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

#: On the bridge's Python path: its clock, two hours on once the file is there. The app it starts keeps the ordinary one.
CLOCK = """import os, time
real, later, passed = time.monotonic, os.environ.pop("LATER"), []
def monotonic():
    if not passed and os.path.exists(later):
        passed.append(2 * 3600)
        open(later + "-seen", "w").close()
    return real() + sum(passed)
time.monotonic = monotonic
"""
#: What makes the stand-in ask.
ASK = {"codex": "WAVE2_A_FILE_APPROVAL", "claude-code": "write", "pi": "WAVE2_A_QUESTION"}  # Pi asks no approvals of its own
#: OpenCode over its own server, beside its ACP.
SERVER = "opencode server"


@pytest.mark.parametrize("app", [*SHIPPED, *real_acp_apps.APPS, SERVER])
def test_a_request_waits_for_the_user_in_every_apps_bridge(root, app, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    work, later = root / "work", root / "later"
    (work / "notes").mkdir(parents=True)
    (root / "clock").mkdir()
    (root / "clock" / "sitecustomize.py").write_text(CLOCK)
    env = {"HOME": str(root), "CLAUDE_CONFIG_DIR": str(root / "profile"), "CLAUDE_CODE_OAUTH_TOKEN": "fixture"}
    if app in SHIPPED:
        program = _program(root, app.split("-")[0], SHIPPED[app])
    elif app == SERVER:
        app = "opencode"
        program, env, _ = opencode_worlds.install(opencode_worlds.VERSIONS[-1], root / "app", work, "http://127.0.0.1:9")
    else:
        program, env, _ = real_acp_apps.install(app, root / "app", work, "http://127.0.0.1:9")
    library = Library(root, shipped=_shipped(app, str(program)))
    assert library.connect(app)[0] == 200
    _with_env(root, app, **env, PYTHONPATH=f"{root / 'clock'}:{FAKES}", LATER=str(later))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2, library=library)
        await homes.start()
        try:
            await _until(lambda: homes.connected(app), 60, f"{app} connected")
            chats, chat = HomesChat(object(), homes), await _new_chat(homes, app, work)
            assert (await chats.send(chat, ASK.get(app) or f"Run `{RISKY}`")).ok

            async def waiting():
                page = await chats.history(chat)
                return page, next((i for i in page["items"] if i["itemId"] in page["actionablePromptIds"]), None)
            while (await waiting())[1] is None:
                await asyncio.sleep(0.05)
            later.write_text("")
            for _ in range(20):  # what the clock ends, it ends now
                await asyncio.sleep(0.1)
                await homes.connected(app).link.client.request("ping", {})
                page, still = await waiting()
                assert still and page["working"], page["items"]
            assert (root / "later-seen").exists(), "the bridge's own clock went on"
            while still:
                if (body := still["body"])["kind"] == "approval":
                    once = next(option["id"] for option in body["options"] if option["label"] == "Allow")
                    await chats.respond_approval(chat, still["itemId"], still["revision"], once)
                else:
                    given = [{"questionId": one["id"], "optionIds": [o["id"] for o in one["options"][:1]], "other": None if one["options"] else "Notes"} for one in body["questions"]]
                    await chats.respond_question(chat, still["itemId"], still["revision"], given)
                while (page := (await waiting())[0])["working"] and still["itemId"] in page["actionablePromptIds"]:
                    await asyncio.sleep(0.05)
                while (now := await waiting())[1] is None and now[0]["working"]:
                    await asyncio.sleep(0.05)
                page, still = now
            ended = [i["body"]["state"] for i in page["items"] if i["body"]["kind"] == "turn"]
            assert page["items"][-1]["body"]["kind"] in ("message", "turn") and "interrupted" not in ended and "failed" not in ended, page["items"]
        finally:
            await homes.close()

    try:
        asyncio.run(asyncio.wait_for(run(), 120))
    finally:
        real_acp_apps.close(root / "app")
