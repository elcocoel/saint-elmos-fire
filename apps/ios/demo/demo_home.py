"""The made-up app behind Fire for iPhone's demo: its chats, with the words in words.json. Only for recording the demo's
answers (record.mjs): an engine starts it like any connected app, and the app itself never runs it.

    python demo_home.py <folder>
"""
import asyncio
import json
import sys
from pathlib import Path

from saint_elmo_kit import fixture_home, registry

folder = Path(sys.argv[1])
said = json.loads((Path(__file__).parent / "words.json").read_text())
fixture_home.MODEL = "demo"
values = fixture_home.CONFIG_SCHEMA["properties"]
values["model"].update(enum=["demo"], default="demo")
plain_profile, plain_add = fixture_home.FixtureHome.profile, fixture_home.FixtureHome.add_chat


def profile(home_id: str = "demo") -> dict:
    kept = plain_profile(home_id)
    return {**kept, "home": {**kept["home"], "name": "Demo", "agent": "demo"}}


def turn(chat: str, index: int, one: dict) -> dict:
    parts = []
    for n, tool in enumerate(one.get("tools", [])):
        parts.append({"kind": "toolCall", "toolCall": {
            "status": "completed", "toolCallId": f"{chat}-{index}-t{n}", "toolName": tool["name"], "displayName": tool["name"],
            "invocationMessage": tool["says"], "pastTenseMessage": tool["says"], "toolInput": json.dumps(tool["input"]),
            "confirmed": "not-needed", "success": True, "content": [{"type": "text", "text": tool.get("result", "")}]}})
    parts.append({"kind": "markdown", "id": f"{chat}-{index}-p", "content": one["demo"]})
    return {"id": f"{chat}-{index}", "startedAt": f"2026-12-01T09:{index:02d}:00.000Z", "duration": 4000,
            "message": {"text": one["you"], "origin": {"kind": "user"}}, "responseParts": parts, "usage": None, "state": "complete"}


def add_chat(self, chat, **_):
    if chat.sid == "fixture-check":
        plain_add(self, chat)
    if chat.sid == "fixture-history":
        shop = folder / said["folder"]
        shop.mkdir(parents=True, exist_ok=True)
        for one in reversed(said["chats"]):
            plain_add(self, fixture_home.Chat(one["id"], one["title"], shop), turns=[turn(one["id"], i, t) for i, t in enumerate(one["turns"])])


fixture_home.FixtureHome.profile = staticmethod(profile)
fixture_home.FixtureHome.add_chat = add_chat
asyncio.run(fixture_home.run(registry.homes_dir(), folder, mode="full", tcp=False, home_id="demo", delta_ms=30))
