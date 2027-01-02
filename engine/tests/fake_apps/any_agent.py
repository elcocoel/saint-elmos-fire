"""A stand-in for any agent app's own program, signed in: it logs each call, keeps Fire's window tools in a settings
file of its own when asked to (``mcp add``/``mcp remove``), answers a message and speaks ACP. Its name is its argv[0]."""

import json
import os
import sys
from pathlib import Path

name, args, home = Path(sys.argv[0]).name, sys.argv[1:], Path(os.environ["HOME"])
world = Path(sys.argv[0]).resolve().parent.parent


def note(what, detail):
    with open(world / "apps.log", "a") as out:
        out.write(json.dumps({"app": name, "what": what, "detail": detail, "pid": os.getpid()}) + "\n")


note("run", args)
while args[:1] == ["-c"]:
    args = args[2:]
if args == ["mcp", "add", "--help"]:  # OpenCode 2's words: Fire asks whether it knows --global
    print("opencode mcp add <name> [--global] -- <command>")
elif args[:2] in (["mcp", "add"], ["mcp", "remove"]):
    note("settings", args)
    plain = [a for a in args[2:] if not a.startswith("-")]
    if name == "opencode":
        config = home / ".config/opencode/opencode.json"
        data = json.loads(config.read_text()) if config.exists() else {"$schema": "https://opencode.ai/config.json"}
        data.setdefault("mcp", {}).setdefault("servers", {})[args[3]] = {"type": "local", "command": args[5:]}
    elif name == "claude":
        config = home / ".claude.json"
        data = json.loads(config.read_text()) if config.exists() else {}
        servers = data.setdefault("mcpServers", {})
        if args[1] == "add":
            servers[args[4]] = {"type": "stdio", "command": args[6], "args": [], "env": {}}
        else:
            servers.pop(args[4], None)
    else:
        raise SystemExit(f"{name} has no such command here: {plain}")
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(json.dumps(data, indent=2) + "\n")
elif args[:2] == ["auth", "status"] and name == "claude":
    print(json.dumps({"loggedIn": True, "email": "someone@example.com"}))
elif "--print" in args:
    note("message", args[-1])
    print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "OK"}))
elif args[:1] == ["exec"]:
    note("message", args[-1])
    print("Hello")
elif "acp" in args or "--acp" in args:
    def send(message):
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        sys.stdout.flush()

    for line in sys.stdin:
        message = json.loads(line)
        method, request = message.get("method"), message.get("id")
        if method == "initialize":
            send({"id": request, "result": {"protocolVersion": 1, "agentCapabilities": {
                "loadSession": True, "sessionCapabilities": {"close": {}, "list": {}}}}})
        elif method == "session/new":
            send({"id": request, "result": {"sessionId": f"s-{os.getpid()}"}})
        elif method == "session/prompt":
            note("message", message["params"]["prompt"][0].get("text"))
            send({"method": "session/update", "params": {"sessionId": message["params"]["sessionId"], "update": {
                "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Hello"}}}})
            send({"id": request, "result": {"stopReason": "end_turn"}})
        elif method == "session/close":
            note("closed", message["params"])
            send({"id": request, "result": {}})
        elif method == "session/list":
            send({"id": request, "result": {"sessions": []}})
        elif request is not None:
            send({"id": request, "error": {"code": -32601, "message": "Method not found"}})
elif args in (["--version"], ["-v"]):
    print("1.99.0")
