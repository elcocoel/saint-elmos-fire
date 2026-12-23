"""A message to Pi reaches it and its reply shows in the chat, through the shipped bridge and a made-up ``pi --mode rpc``."""

import asyncio
import json
import sys

from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from test_connections import _log, _shipped, _until, _with_env, root  # noqa: F401

PI = '''
import json, os, sys

MODEL = {"provider": "made-up", "id": "one", "name": "One", "reasoning": True, "contextWindow": 1000, "input": ["text", "image"]}
session = sys.argv[sys.argv.index("--session-id") + 1] if "--session-id" in sys.argv else "none"


def send(**frame):
    print(json.dumps(frame), flush=True)


for line in sys.stdin:
    frame = json.loads(line)
    with open(os.environ["FAKE_LOG"], "a") as log:
        log.write(line)
    kind = frame["type"]
    data = {"get_state": {"sessionId": session, "model": MODEL, "thinkingLevel": "medium", "isStreaming": False},
            "get_available_models": {"models": [MODEL]}, "prompt": {"disposition": "started"}}.get(kind)
    send(type="response", id=frame.get("id"), command=kind, success=True, data=data)
    if kind == "prompt":
        said = {"role": "assistant", "content": [{"type": "text", "text": "Pi heard it."}], "stopReason": "stop"}
        send(type="agent_start")
        send(type="message_start", message=said)
        send(type="message_update", assistantMessageEvent={"type": "text_delta", "contentIndex": 0, "delta": "Pi heard it."})
        send(type="message_end", message=said)
        send(type="agent_settled", aborted=False)
'''


def test_a_message_to_pi_is_answered(root, monkeypatch):  # noqa: F811
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(root / "pi"))
    monkeypatch.delenv("PI_CODING_AGENT_SESSION_DIR", raising=False)
    program = root / "bin" / "pi"
    program.parent.mkdir(exist_ok=True)
    program.write_text(f"#!{sys.executable}\n{PI}")
    program.chmod(0o700)
    assert Library(root, shipped=_shipped("pi", str(program))).connect("pi")[0] == 200
    _with_env(root, "pi", HOME=str(root), FAKE_LOG=str(root / "calls.jsonl"))
    homes = Homes(root, root / "engine-state", tick_s=0.2)

    async def run():
        await homes.start()
        try:
            await _until(lambda: homes.connected("pi"), 60, "Pi connected")
            lane, layers = HomesChat(object(), homes), Layers(homes)
            chat = (await layers.start(homes.tree("pi")["start"]["worktreeId"], "pi", model=None, effort=None))["sessionId"]
            assert (await lane.send(chat, "hello there")).ok
            for _ in range(100):
                page = await lane.history(chat)
                if page["items"] and not page["working"]:
                    break
                await asyncio.sleep(0.1)
            assert [m["message"] for m in _log(root / "calls.jsonl") if m["type"] == "prompt"] == ["hello there"]
            assert not page["working"] and "Pi heard it." in json.dumps(page["items"])
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 90))
