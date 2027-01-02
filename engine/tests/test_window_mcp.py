"""Fire's window as MCP tools (fire_engine/window_mcp.py): what each app is given, and the server over stdio against a
stand-in relay (POST /api/surface answering as the page does)."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from fire_engine import window_mcp

ENV = {"FIRE_SURFACE_URL": "http://127.0.0.1:1", "FIRE_DIR": "/data"}


def test_each_app_gets_the_server_for_this_chat_only():
    assert window_mcp.spec({}) is None and window_mcp.claude_args({}) == [] and window_mcp.acp_servers({}) == []
    claude = window_mcp.claude_args(ENV, chat="claude-code~a")
    config = json.loads(claude[0].removeprefix("--mcp-config="))["mcpServers"]["fire_window"]
    assert config["env"] == {**ENV, "FIRE_CHAT": "claude-code~a"}
    assert claude[1] == "--allowedTools=mcp__fire_window__chats_panes_view,mcp__fire_window__chats_panes_act"
    codex = window_mcp.codex_config(ENV, chat="codex~b")
    assert codex["mcp_servers.fire_window.default_tools_approval_mode"] == "approve"
    assert codex["mcp_servers.fire_window.env"]["FIRE_CHAT"] == "codex~b"
    acp, page = window_mcp.acp_servers(ENV, chat="opencode~c")
    assert acp["name"] == "fire_window" and {"name": "FIRE_CHAT", "value": "opencode~c"} in acp["env"]
    # The browser comes to the same chat, and nothing of it is allowed in advance: the app asks as for any tool.
    assert page["name"] == "fire_browser" and {"name": "FIRE_CHAT", "value": "opencode~c"} in page["env"]
    assert "fire_browser" in claude[0] and "fire_browser" not in claude[1]
    assert "mcp_servers.fire_browser.default_tools_approval_mode" not in codex


class Relay(BaseHTTPRequestHandler):
    seen: list = []
    page_open = True

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        Relay.seen.append((body, self.headers.get("Origin")))
        if not Relay.page_open:
            answer, status = {"ok": False, "code": "surface_unavailable", "message": "No fire page is open."}, 503
        elif body["operation"] == "discover":
            answer, status = {"ok": True, "code": "ok", "result": {"actions": [
                {"name": "panes.split", "description": "Open a chat beside another.",
                 "inputSchema": {"properties": {"chat": {}, "pane": {}}, "required": ["chat"]}}]}}, 200
        else:
            answer, status = {"ok": True, "code": "ok", "result": {"said": "Notes opened to the right."}}, 200
        data = json.dumps({**answer, "door": "fire"}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def test_the_server_offers_the_window_and_carries_its_answers():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
             {"jsonrpc": "2.0", "method": "notifications/initialized"},
             {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
             {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "chats_panes_act", "arguments": {
                 "action": "panes.split", "arguments": {"chat": "Notes", "pane": 1}}}}]
    try:
        out = subprocess.run([sys.executable, str(Path(window_mcp.__file__))], input="\n".join(map(json.dumps, lines)),
                             capture_output=True, text=True, timeout=30,
                             env={"FIRE_SURFACE_URL": url, "FIRE_CHAT": "claude-code~me"})
        Relay.page_open = False
        closed = subprocess.run([sys.executable, str(Path(window_mcp.__file__))], input=json.dumps(lines[3]),
                                capture_output=True, text=True, timeout=30, env={"FIRE_SURFACE_URL": url})
    finally:
        server.shutdown()
    hello, listed, called = (json.loads(line) for line in out.stdout.splitlines())
    assert hello["result"]["protocolVersion"] == "2025-06-18" and "claude-code~me" in hello["result"]["instructions"]
    act = next(t for t in listed["result"]["tools"] if t["name"] == "chats_panes_act")
    assert "panes.split(chat, pane?)" in act["description"] and "claude-code~me" in act["description"]
    # An agent learns it wherever its app shows it: how to show a picture that is on the web.
    assert window_mcp.PICTURES in hello["result"]["instructions"] and window_mcp.PICTURES in act["description"]
    assert called["result"]["structuredContent"]["result"]["said"] == "Notes opened to the right."
    assert called["result"]["isError"] is False
    assert Relay.seen[-1] == ({"operation": "invoke", "action": "panes.split", "arguments": {"chat": "Notes", "pane": 1}},
                              url)  # a development engine: its Origin guard, no token
    refused = json.loads(closed.stdout)["result"]
    assert refused["isError"] is True and refused["structuredContent"]["code"] == "surface_unavailable"


class ListRelay(Relay):
    """A window that lists one chat Orca started, under Orca's own id."""
    seen: list = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        ListRelay.seen.append(body)
        data = json.dumps({"ok": True, "code": "ok", "result": {"actions": [], "chats": [{"id": "codex_1"}]}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def test_a_chat_orca_started_is_named_by_the_variable_codexs_entry_passes_on(tmp_path):
    """Codex gives a server only the variables its entry names: with what Fire writes there, the server knows its chat."""
    import tomllib

    from fire_engine.window_tools import Codex

    entry = tomllib.loads(Codex({"HOME": str(tmp_path)})._table(tmp_path / "launcher"))["mcp_servers"]["fire_window"]
    codex = {"ORCA_AGENT_SESSION_ID": "codex_1", "SOMETHING_ELSE": "x"}  # as Orca starts Codex
    server = ThreadingHTTPServer(("127.0.0.1", 0), ListRelay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
             {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "chats_panes_act", "arguments": {
                 "action": "board.add", "arguments": {"kind": "note"}}}}]
    try:
        out = subprocess.run([sys.executable, str(Path(window_mcp.__file__))], input="\n".join(map(json.dumps, lines)),
                             capture_output=True, text=True, timeout=30,
                             env={"FIRE_SURFACE_URL": f"http://127.0.0.1:{server.server_address[1]}",
                                  **{name: codex[name] for name in entry["env_vars"]}})
    finally:
        server.shutdown()
    assert "This chat is codex_1 in Fire's list" in json.loads(out.stdout.splitlines()[0])["result"]["instructions"]
    assert ListRelay.seen[-1]["action"] == "board.add" and ListRelay.seen[-1]["chat"] == "codex_1"


def test_a_server_for_several_chats_says_which_one_calls():
    """OpenCode keeps one server for all chats in a folder, and names the chat in each call."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), ListRelay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    act = {"name": "chats_panes_act", "arguments": {"action": "view.read"}}
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
             *({"jsonrpc": "2.0", "id": i, "method": "tools/call", "params": {**act, "_meta": {"ai.opencode/sessionID": sid}}}
               for i, sid in ((2, "ses_a"), (3, "ses_b"))),
             {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": act}]
    ListRelay.seen.clear()
    try:
        out = subprocess.run([sys.executable, str(Path(window_mcp.__file__))], input="\n".join(map(json.dumps, lines)),
                             capture_output=True, text=True, timeout=30,
                             env={"FIRE_SURFACE_URL": f"http://127.0.0.1:{server.server_address[1]}", "FIRE_CHAT_APP": "opencode"})
    finally:
        server.shutdown()
    assert "names this chat (chat)" in json.loads(out.stdout.splitlines()[0])["result"]["instructions"]
    assert [call.get("chat") for call in ListRelay.seen if call["operation"] == "invoke"] == ["opencode~ses_a", "opencode~ses_b", None]


def test_a_browser_call_acts_on_the_page_of_the_chat_it_names(monkeypatch, tmp_path):
    """One server for several chats (OpenCode) opens the page of the chat that calls; the engine starts the browser and says
    where the helper's sockets go; the agent gets the helper's words once."""
    from fire_engine import browser_mcp

    asked = []
    monkeypatch.setattr(window_mcp, "post", lambda url, body, headers, wait: asked.append(url) or {
        "ok": True, "helper": "helper", "folder": str(tmp_path), "sockets": "/short"})
    monkeypatch.setattr(window_mcp, "_connection", lambda: ("http://127.0.0.1:1", {"Authorization": "x"}))
    monkeypatch.setattr(window_mcp, "_CALLING", ["opencode~ses_a"])
    monkeypatch.setattr(browser_mcp.subprocess, "run", lambda argv, env, stdout, **_: asked.append((argv[-2], env)) or stdout.write(
        json.dumps({"content": [{"type": "text", "text": "Opened"}], "structuredContent": {"command": "helper"}}).encode()))
    assert browser_mcp.call_tool("browser_back", {}) == {"content": [{"type": "text", "text": "Opened"}]}
    ready, (tool, env), said = asked
    assert ready.endswith("/api/browser/ready") and tool == "agent_browser_back"
    assert env["AGENT_BROWSER_CDP"].endswith("?chat=opencode~ses_a") and env["AGENT_BROWSER_SOCKET_DIR"] == "/short"


def test_a_call_answers_while_the_helper_it_started_goes_on_running(monkeypatch, tmp_path):
    from fire_engine import browser_mcp

    helper = tmp_path / "helper"
    helper.write_text("#!/bin/sh\nsleep 8 &\necho '{\"content\": []}'\n")  # what it leaves behind holds the call's own output
    helper.chmod(0o700)
    monkeypatch.setattr(browser_mcp, "_ready", lambda chat: {"helper": str(helper), "folder": str(tmp_path), "sockets": "/short"})
    monkeypatch.setattr(window_mcp, "_connection", lambda: ("http://127.0.0.1:1", {}))
    monkeypatch.setattr(window_mcp, "_CALLING", ["opencode~ses_a"])
    began = time.monotonic()
    assert browser_mcp.call_tool("browser_back", {}) == {"content": []} and time.monotonic() - began < 5


def test_the_window_is_reached_past_a_web_proxy(monkeypatch, tmp_path):
    """A company machine's proxy can't reach this machine's own Fire, and the call carries the agent token."""
    asked: list[str] = []

    class Proxy(BaseHTTPRequestHandler):
        def do_POST(self):
            asked.append(f"{self.path} {self.headers.get('Authorization')}")
            self.send_error(502)

        def log_message(self, *args):
            pass

    servers = [ThreadingHTTPServer(("127.0.0.1", 0), handler) for handler in (Relay, Proxy)]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    fire, proxy = (f"http://127.0.0.1:{server.server_address[1]}" for server in servers)
    (tmp_path / "agent-token").write_text("the-token")
    for name in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.setenv(name, proxy)
    for name in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FIRE_SURFACE_URL", fire)
    monkeypatch.setenv("FIRE_DIR", str(tmp_path))
    monkeypatch.setattr(Relay, "page_open", True)
    try:
        answer = window_mcp.surface({"operation": "invoke", "action": "panes.split", "arguments": {"chat": "Notes"}})
    finally:
        for server in servers:
            server.shutdown()
    assert asked == [] and answer["ok"] is True, (asked, answer)


class WorldRelay(Relay):
    """The relay as an engine with the apps' own commands answers it: world actions after the page's."""

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        WorldRelay.seen.append(body)
        page = [{"name": "panes.split", "description": "Open a chat beside another.", "inputSchema": {"properties": {"chat": {}}}}]
        world = [{"name": "chats.options", "description": "Reads a chat in its app (chats).", "world": True, "family": "chats",
                  "inputSchema": {"type": "object", "properties": {"target": {}}}},
                 {"name": "workspaces.list", "description": "Reads nothing in particular in its app (workspaces).",
                  "world": True, "family": "workspaces", "inputSchema": {"type": "object"}}]
        if body.get("family"):
            actions = page + [a for a in world if a["family"] == body["family"]]
        else:
            actions = page + (world if body.get("world") else [])
        data = json.dumps({"ok": True, "code": "ok", "result": {"actions": actions}, "door": "fire"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def test_the_agent_is_told_of_the_apps_own_commands_and_can_list_a_family():
    WorldRelay.seen = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), WorldRelay)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
             {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
             {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "chats_panes_view", "arguments": {"family": "chats"}}},
             {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "chats_panes_view", "arguments": {"family": "nope"}}}]
    try:
        out = subprocess.run([sys.executable, str(Path(window_mcp.__file__))], input="\n".join(map(json.dumps, lines)),
                             capture_output=True, text=True, timeout=30, env={"FIRE_SURFACE_URL": url})
    finally:
        server.shutdown()
    hello, listed, family, unknown = (json.loads(line) for line in out.stdout.splitlines())
    words = hello["result"]["instructions"]
    assert f"{url}/connect/AGENCY.md" in words and f"{url}/connect/COMMANDS.md" in words
    act = next(t for t in listed["result"]["tools"] if t["name"] == "chats_panes_act")
    assert "panes.split(chat?)" in act["description"], "the window's own actions, listed as before"
    assert "chats.options" not in act["description"] and "chats (1), workspaces (1)." in act["description"]
    view = next(t for t in listed["result"]["tools"] if t["name"] == "chats_panes_view")
    assert "family" in view["inputSchema"]["properties"]
    listing = family["result"]["structuredContent"]["result"]
    assert listing["family"] == "chats" and [a["name"] for a in listing["actions"]] == ["chats.options"]
    assert unknown["result"]["isError"] is True and unknown["result"]["structuredContent"]["code"] == "invalid_arguments"
    assert {"operation": "discover", "world": True} in WorldRelay.seen and {"operation": "discover", "family": "chats"} in WorldRelay.seen


def test_the_installed_guide_is_named_where_it_reads_without_the_token(tmp_path, monkeypatch):
    """On the installed app the door asks for the token; the guide's folder the engine installs in the data folder
    doesn't: the instructions name it there when it is, else at Fire's address."""
    monkeypatch.setenv("FIRE_SURFACE_URL", "http://127.0.0.1:1")
    monkeypatch.setenv("FIRE_DIR", str(tmp_path))
    monkeypatch.setattr(window_mcp, "own_chat", lambda: "")
    assert "http://127.0.0.1:1/connect/COMMANDS.md" in window_mcp.instructions()
    (tmp_path / "connect").mkdir()
    (tmp_path / "connect" / "COMMANDS.md").write_text("# Every command")
    words = window_mcp.instructions()
    assert f"{tmp_path}/connect/COMMANDS.md" in words and f"{tmp_path}/connect/AGENCY.md" in words
    assert "a tunnel" in words and f"{tmp_path}/connect/TUNNEL.md" in words
    assert "http://127.0.0.1:1/connect" not in words


def test_a_doors_brief_reaches_every_apps_agent(monkeypatch):
    """A door's own brief (discover's result.brief) goes into the server's instructions and act's description, so an
    agent in that door has it whatever app it runs in; a door with none adds nothing, and a long one is cut."""
    said = {"brief": "Act on the desk; one line back.\nNever ask the user to do what you can."}
    monkeypatch.setattr(window_mcp, "own_chat", lambda: "")
    monkeypatch.setattr(window_mcp, "surface", lambda body, timeout=0: {
        "ok": True, "result": {"actions": [{"name": "chart.read", "description": "The chart."}], **said}})
    assert "how to serve in it:\nAct on the desk; one line back." in window_mcp.instructions()
    act = next(t for t in window_mcp.tools() if t["name"] == "chats_panes_act")["description"]
    assert "- chart.read(): The chart." in act and "Never ask the user to do what you can." in act
    said.clear()
    assert "how to serve in it" not in window_mcp.instructions()
    assert "how to serve in it" not in next(t for t in window_mcp.tools() if t["name"] == "chats_panes_act")["description"]
    long = "\n".join(f"line {n} " + "x" * 90 for n in range(100))
    cut = window_mcp.brief({"ok": True, "result": {"brief": long}})
    assert len(cut) <= window_mcp.MAX_BRIEF + 2 and cut.endswith("\n…") and cut.startswith("line 0 ")
    assert window_mcp.brief({"ok": False, "result": {"brief": "x"}}) == ""
