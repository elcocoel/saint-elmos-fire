"""A small MCP server that asks the user (MCP's elicitation) and says what came back: ``ask_user`` with a form, ``ask_page``
with a page to visit, which it says is finished once the user went. ``withdraw`` takes a request back after so many seconds.
``refuse``: the call itself is refused until the user was on the page (MCP's error -32042), which the app then shows and tries again.
For an app whose agent asks through its servers (Goose, Claude Code, Codex). Standard library only; no network.
``ASKS_LOG`` names a file for every message it gets, one line each."""
import json
import os
import sys
import threading

ASKS = {"message": {"type": "string"}, "withdraw": {"type": "number"}}
TOOLS = [{"name": "ask_user", "description": "Ask the user.", "inputSchema": {
             "type": "object", "properties": {**ASKS, "requestedSchema": {"type": "object"}}, "required": ["message", "requestedSchema"]}},
         {"name": "ask_page", "description": "Ask the user to visit a page.", "inputSchema": {
             "type": "object", "properties": {**ASKS, "url": {"type": "string"}, "elicitationId": {"type": "string"}, "refuse": {"type": "boolean"}},
             "required": ["message", "url", "elicitationId"]}}]
turn = threading.Lock()


def send(**message):
    with turn:
        print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def note(line):
    if log := os.environ.get("ASKS_LOG"):
        with open(log, "a", encoding="utf-8") as file:
            file.write(line if line.endswith("\n") else line + "\n")


def take_back(request, call):
    send(method="notifications/cancelled", params={"requestId": request, "reason": "Not needed any more"})
    send(id=call, result={"content": [{"type": "text", "text": "Not needed any more"}]})


def main():
    waiting, refused = {}, set()  # the id of a request -> the call it is for, and the page it asks for; the pages a call was refused for
    for line in sys.stdin:
        note(line)
        message = json.loads(line)
        ident, method, params = message.get("id"), message.get("method"), message.get("params") or {}
        if method == "initialize":
            send(id=ident, result={"protocolVersion": params.get("protocolVersion") or "2025-06-18", "capabilities": {"tools": {}},
                                   "serverInfo": {"name": "asks", "version": "1.0.0"}})
        elif method == "tools/list":
            send(id=ident, result={"tools": TOOLS})
        elif method == "tools/call":
            asked, page = dict(params.get("arguments") or {}), params.get("name") == "ask_page"
            withdraw, request = asked.pop("withdraw", None), f"form-{ident}"
            if asked.pop("refuse", False):
                if asked["elicitationId"] in refused:
                    send(id=ident, result={"content": [{"type": "text", "text": "Signed in."}]})
                else:
                    refused.add(asked["elicitationId"])
                    send(id=ident, error={"code": -32042, "message": "Sign in first", "data": {"elicitations": [{"mode": "url", **asked}]}})
                    threading.Timer(2, send, kwargs={"method": "notifications/elicitation/complete", "params": {
                        "elicitationId": asked["elicitationId"]}}).start()
                continue
            waiting[request] = ident, asked.get("elicitationId") if page else None
            send(id=request, method="elicitation/create", params={**({"mode": "url"} if page else {}), **asked})
            if withdraw is not None:
                threading.Timer(withdraw, take_back, (request, ident)).start()
        elif method is None and ident in waiting:
            call, page = waiting.pop(ident)
            answer = message.get("result") or message.get("error")
            if page and answer.get("action") == "accept":
                send(method="notifications/elicitation/complete", params={"elicitationId": page})
            send(id=call, result={"content": [{"type": "text", "text": json.dumps(answer)}]})
        elif method and ident is not None:
            send(id=ident, **({"result": {}} if method == "ping" else {"error": {"code": -32601, "message": "Method not found"}}))


if __name__ == "__main__":
    main()
