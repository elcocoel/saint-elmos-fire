"""A small MCP server with one tool, ``ask_user``: it asks the user its form (MCP's elicitation) and says what came back.
For an app whose agent asks through its extensions (Goose). Standard library only; no network."""
import json
import sys

FORM = {"type": "object", "properties": {"message": {"type": "string"}, "requestedSchema": {"type": "object"}},
        "required": ["message", "requestedSchema"]}


def send(**message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def main():
    waiting = {}  # the id of a form -> the call it is for
    for line in sys.stdin:
        message = json.loads(line)
        ident, method, params = message.get("id"), message.get("method"), message.get("params") or {}
        if method == "initialize":
            send(id=ident, result={"protocolVersion": params.get("protocolVersion") or "2025-06-18", "capabilities": {"tools": {}},
                                   "serverInfo": {"name": "asks", "version": "1.0.0"}})
        elif method == "tools/list":
            send(id=ident, result={"tools": [{"name": "ask_user", "description": "Ask the user.", "inputSchema": FORM}]})
        elif method == "tools/call":
            waiting[f"form-{ident}"] = ident
            send(id=f"form-{ident}", method="elicitation/create", params=params.get("arguments") or {})
        elif method is None and ident in waiting:
            send(id=waiting.pop(ident), result={"content": [{"type": "text", "text": json.dumps(message.get("result") or message.get("error"))}]})
        elif method and ident is not None:
            send(id=ident, **({"result": {}} if method == "ping" else {"error": {"code": -32601, "message": "Method not found"}}))


if __name__ == "__main__":
    main()
