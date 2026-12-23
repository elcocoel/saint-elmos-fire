"""A fake ``claude`` CLI for the shipped Claude Code bridge's tests: no account, no tokens. It speaks Claude Code's
stream-json protocol over stdio, as ``claude --input-format stream-json --output-format stream-json`` does: control
requests (initialize, interrupt, set_model, set_permission_mode) answered, and a user message answered "ok: <words>",
streamed as partial-message events, then the whole assistant message and a result. A message "ask" first asks
permission for a Bash call (can_use_tool) and the PreToolUse hook (hook_callback), and says what came back. "question"
asks the user two questions (AskUserQuestion) and says the answers; "write" asks before it writes notes.md, then says it
did (nothing is written); "run" runs a command that printed two lines.

Its command line, its environment's SDK markers and every message it reads go to ``$FAKE_LOG``, one JSON line each."""

import json
import os
import sys
import uuid

LOG = os.environ.get("FAKE_LOG")
SESSION = next((a.split("=", 1)[1] for a in sys.argv if a.startswith(("--session-id=", "--resume="))), "fake-session")
MODELS = [{"value": "default", "displayName": "Default"}, {"value": "haiku", "displayName": "Haiku"},
          {"value": "fake-opus", "displayName": "Fake Opus"}]


def send(message: dict) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def log(message: dict) -> None:
    if LOG:
        with open(LOG, "a") as handle:
            handle.write(json.dumps(message) + "\n")


def read() -> dict | None:
    while True:
        line = sys.stdin.readline()
        if not line:
            return None
        try:
            message = json.loads(line)
        except ValueError:
            continue
        log(message)
        return message


def ask_cli(request: dict) -> dict:
    """A control request of ours; the bridge's answer (other lines meanwhile are only logged)."""
    request_id = "cli_" + uuid.uuid4().hex[:8]
    send({"type": "control_request", "request_id": request_id, "request": request})
    while True:
        message = read()
        if message is None:
            sys.exit(0)
        if message.get("type") == "control_response" and message["response"].get("request_id") == request_id:
            return message["response"]


def reply(text: str, uuids: list[str]) -> None:
    message_id = "msg_" + uuid.uuid4().hex[:8]
    base = {"session_id": SESSION, "parent_tool_use_id": None}
    send({"type": "stream_event", "uuid": str(uuid.uuid4()), **base,
          "event": {"type": "message_start", "message": {"id": message_id}}})
    for word in text.split(" "):
        send({"type": "stream_event", "uuid": str(uuid.uuid4()), **base, "event": {
            "type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": word + " "}}})
    usage = {"input_tokens": 3, "output_tokens": 5, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
    send({"type": "assistant", "uuid": str(uuid.uuid4()), **base, "message": {
        "id": message_id, "model": "fake-opus", "role": "assistant", "stop_reason": "end_turn", "usage": usage,
        "content": [{"type": "text", "text": text}]}})
    send({"type": "result", "subtype": "success", "duration_ms": 10, "duration_api_ms": 5, "is_error": False,
          "num_turns": 1, "session_id": SESSION, "result": text, "usage": usage, "total_cost_usd": 0.0,
          "modelUsage": {"fake-opus": {"contextWindow": 200000}}, "uuid": str(uuid.uuid4()),
          "user_message_uuids": uuids})


def call(name: str, given: dict, *, ask: bool) -> tuple[str, dict]:
    """The model's call of a tool; with ``ask``, the user's answer to it."""
    tool = "tu-" + uuid.uuid4().hex[:8]
    send({"type": "assistant", "uuid": str(uuid.uuid4()), "session_id": SESSION, "parent_tool_use_id": None, "message": {
        "id": "msg_" + uuid.uuid4().hex[:8], "model": "fake-opus", "role": "assistant", "stop_reason": "tool_use",
        "content": [{"type": "tool_use", "id": tool, "name": name, "input": given}]}})
    if not ask:
        return tool, {}
    return tool, ask_cli({"subtype": "can_use_tool", "tool_name": name, "input": given, "tool_use_id": tool,
                          "permission_suggestions": []}).get("response") or {}


def called(tool: str, words: str, detail: dict | None = None) -> None:
    send({"type": "user", "uuid": str(uuid.uuid4()), "session_id": SESSION, "parent_tool_use_id": None, "message": {
        "role": "user", "content": [{"type": "tool_result", "tool_use_id": tool, "content": words}]},
        **({"tool_use_result": detail} if detail else {})})


QUESTIONS = [{"question": "Tea or coffee?", "header": "Drink", "multiSelect": False,
              "options": [{"label": "Tea", "description": "Hot leaves"}, {"label": "Coffee", "description": "Hot beans"}]},
             {"question": "Which extras?", "header": "Extras", "multiSelect": True,
              "options": [{"label": "Milk"}, {"label": "Sugar"}]}]


def main() -> None:
    if sys.argv[1:2] == ["--version"]:
        print("2.1.999 (Claude Code)")
        return
    log({"argv": sys.argv[1:], "env": {k: os.environ.get(k) for k in (
        "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_AGENT_SDK_CLIENT_APP", "CLAUDECODE",
        "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_SESSION_ID")}
        | {"hasOAuth": bool(os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"))}})
    hooks: list[str] = []
    while (message := read()) is not None:
        kind = message.get("type")
        if kind == "control_request":
            request = message["request"]
            response: dict = {}
            if request.get("subtype") == "initialize":
                for matchers in (request.get("hooks") or {}).values():
                    for matcher in matchers:
                        hooks += matcher.get("hookCallbackIds") or []
                response = {"models": MODELS, "claude_code_version": "2.1.999", "commands": []}
            send({"type": "control_response", "response": {
                "subtype": "success", "request_id": message["request_id"], "response": response}})
        elif kind == "user":
            content = message["message"]["content"]
            text = content if isinstance(content, str) else " ".join(
                b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
            uuids = [message["uuid"]] if message.get("uuid") else []
            if text.strip() == "ask":
                said = []
                for hook in hooks:
                    out = ask_cli({"subtype": "hook_callback", "callback_id": hook, "tool_use_id": "tu-1",
                                   "input": {"hook_event_name": "PreToolUse", "tool_name": "Bash",
                                             "tool_input": {"command": "ls"}}})
                    said.append("hook " + json.dumps(out.get("response")))
                out = ask_cli({"subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": "ls"},
                               "tool_use_id": "tu-1", "permission_suggestions": [
                                   {"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "ls"}],
                                    "behavior": "allow", "destination": "session"}]})
                said.append("permission " + json.dumps(out.get("response") or out.get("error")))
                reply("; ".join(said), uuids)
            elif text.strip() == "question":
                tool, out = call("AskUserQuestion", {"questions": QUESTIONS}, ask=True)
                called(tool, "answered")
                reply("answers " + json.dumps((out.get("updatedInput") or {}).get("answers")), uuids)
            elif text.strip() == "write":
                given = {"file_path": os.path.join(os.getcwd(), "notes.md"), "content": "one\ntwo\n"}
                tool, out = call("Write", given, ask=True)
                called(tool, "File written" if out.get("behavior") == "allow" else "refused")
                reply("wrote" if out.get("behavior") == "allow" else "not written", uuids)
            elif text.strip() == "run":
                tool, _ = call("Bash", {"command": "ls notes"}, ask=False)
                called(tool, "first.md\nsecond.md")
                reply("two notes", uuids)
            else:
                reply("ok: " + text.strip(), uuids)


if __name__ == "__main__":
    main()
