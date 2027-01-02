"""Every connected app's agent can help with Fire itself, the same way: through the window tools its chat already has it reads
the facts, with no window open too, and opens the report for its user, filled in. None can send it. Each app's own way of
starting the tools (Claude Code's --mcp-config, Codex's thread config, ACP's mcpServers) runs here against a real engine door."""
from __future__ import annotations

import json
import os
import socket
import subprocess
import threading
import time

import pytest
import uvicorn
from websockets.sync.client import connect

from conftest import THROWAWAY, FakeResources
from fire_engine import window_mcp, world_routes
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.surface import SurfaceRelay


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _claude(env):
    server = json.loads(window_mcp.claude_args(env, chat="claude-code~a")[0].removeprefix("--mcp-config="))["mcpServers"]["fire_window"]
    return [server["command"], *server["args"]], server["env"]


def _codex(env):
    config = window_mcp.codex_config(env, chat="codex~b")
    return [config["mcp_servers.fire_window.command"], *config["mcp_servers.fire_window.args"]], config["mcp_servers.fire_window.env"]


def _acp(env):
    server, _page = window_mcp.acp_servers(env, chat="opencode~c")
    return [server["command"], *server["args"]], {one["name"]: one["value"] for one in server["env"]}


APPS = {"claude-code": _claude, "codex": _codex, "opencode": _acp}


@pytest.fixture(scope="module")
def door(tmp_path_factory):
    root = tmp_path_factory.mktemp("fire")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    guard, _app = create_app(port=port, lane=ChatLane(_NoOrca(), allowed={THROWAWAY}), resources=FakeResources(), warm=False, name="fire",
                             chat_voices=ChatVoices(root / "state"), surface=SurfaceRelay(doors=["fire"]))
    server = uvicorn.Server(uvicorn.Config(guard, host="127.0.0.1", port=port, log_level="error", lifespan="off"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    until = time.monotonic() + 10
    while not server.started and time.monotonic() < until:
        time.sleep(0.02)
    yield f"http://127.0.0.1:{port}", root
    server.should_exit = True
    thread.join(5)


def talk(app: str, door, *calls):
    """One session of the app's own server: what it is told first, its tools, then the answer to each call."""
    url, root = door
    argv, env = APPS[app]({"FIRE_SURFACE_URL": url, "FIRE_DIR": str(root)})
    asked = [("initialize", {"protocolVersion": "2025-06-18"}), ("tools/list", {}),
             *(("tools/call", {"name": "chats_panes_act", "arguments": call}) for call in calls)]
    lines = "\n".join(json.dumps({"jsonrpc": "2.0", "id": at, "method": method, "params": params}) for at, (method, params) in enumerate(asked))
    done = subprocess.run(argv, input=lines, capture_output=True, text=True, timeout=60, env={"PATH": os.environ["PATH"], **env})
    hello, listed, *answers = (json.loads(line)["result"] for line in done.stdout.splitlines())
    return hello["instructions"], listed["tools"], [one["structuredContent"] for one in answers]


@pytest.mark.parametrize("app", APPS)
def test_an_agent_reads_the_facts_with_no_window_open_and_is_told_when(app, door):
    told, tools, (facts, report) = talk(app, door, {"action": "help.facts"}, {"action": "help.report", "arguments": {"happened": "Slow"}})
    act = next(tool for tool in tools if tool["name"] == "chats_panes_act")
    for words in (told, act["description"]):
        assert window_mcp.HELP in words and "you can't send it" in words
    assert facts["ok"] is True, facts
    assert {"computer", "fire", "speech", "apps", "trouble"} <= set(facts["result"]["view"]["facts"])
    assert report["ok"] is False and report["code"] == "surface_unavailable"


@pytest.mark.parametrize("app", APPS)
def test_an_agent_opens_the_report_filled_in_through_the_page(app, door):
    url, _root = door
    asked = []
    with connect(url.replace("http", "ws") + "/api/surface/socket?tab=t1", origin=url) as page:
        def answer():
            for raw in page:
                frame = json.loads(raw)
                if frame.get("event") != "surface_command":
                    continue
                request = frame["request"]
                asked.append(request)
                result = {"actions": [{"name": "help.report", "description": "", "inputSchema": {}}]} if request["operation"] == "discover" else {"said": "The report is open. Only you can send it."}
                page.send(json.dumps({"type": "result", "id": frame["id"], "answer": {"ok": True, "code": "ok", "message": "", "result": result}}))
        threading.Thread(target=answer, daemon=True).start()
        _told, _tools, (opened,) = talk(app, door, {"action": "help.report", "arguments": {"happened": "Speech takes ten seconds"}})
    assert opened["ok"] and opened["result"]["said"].endswith("Only you can send it.")
    ran = [one for one in asked if one.get("action") == "help.report"]
    assert len(ran) == 1 and ran[0]["arguments"] == {"happened": "Speech takes ten seconds"}


@pytest.mark.parametrize("app", APPS)
def test_an_agent_cannot_send(app, door):
    tries = [{"action": name, "arguments": {"message": "x", "id": "x", "confirmed": True}}
             for name in ("help.send", "help.report.send", "report.send", "POST /api/help/report/send")]
    assert all(answer["ok"] is False for answer in talk(app, door, *tries)[2])


def test_no_command_there_is_reaches_the_reports_own_routes():
    routes = {name: entry["engine"] for name, entry in world_routes.load_commands().items() if "/api/help" in str(entry.get("engine"))}
    assert routes == {"help.facts": "GET /api/help/facts"}
