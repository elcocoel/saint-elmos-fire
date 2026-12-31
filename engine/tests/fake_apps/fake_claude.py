"""A fake ``claude`` CLI for the shipped Claude Code bridge's tests: no account, no tokens. It speaks Claude Code's
stream-json protocol over stdio, as ``claude --input-format stream-json --output-format stream-json`` does: control
requests (initialize, interrupt, set_model, set_permission_mode) answered, and a user message answered "ok: <words>",
streamed as partial-message events, then the whole assistant message and a result. A message "ask" first asks
permission for a Bash call (can_use_tool) and the PreToolUse hook (hook_callback), and says what came back. "question"
asks the user two questions (AskUserQuestion) and says the answers; "write" asks before it writes notes.md, then says it
did (nothing is written); "plan" shows a plan and asks for the yes; "clean" asks before it removes a file; "run" runs a command that printed two lines; "Count …" counts until it is stopped.
"SERVER_ASKS {…}" passes on that question of a connected server (elicitation) and says what the server heard; with
"finished" the server then says the user is through with its page, with "withdraw" it takes the question back.
"ASKS_TOOL {"name", "input", "suggestions"}" asks before it uses that tool, with the rules Claude Code suggests for it.

What it runs on it says as Claude Code does: each turn's ``init``, ``get_settings``, and a ``status`` when its permission mode
changes. "/model <name>", "/effort <level>" and ``runs_on.py``'s message change it from inside the chat, and a yes to "plan" ends plan mode.

With ``$FAKE_CLAUDE_TRANSCRIPTS`` it keeps each chat as Claude Code does, in ``$CLAUDE_CONFIG_DIR/projects``.

Its command line, its environment's SDK markers and every message it reads go to ``$FAKE_LOG``, one JSON line each."""

import json
import os
import re
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

LOG = os.environ.get("FAKE_LOG")
SESSION = next((a.split("=", 1)[1] for a in sys.argv if a.startswith(("--session-id=", "--resume="))), "fake-session")
MODELS = [{"value": "default", "displayName": "Default", "resolvedModel": "fake-opus"},
          {"value": "haiku", "displayName": "Haiku", "resolvedModel": "claude-haiku-9-9"},
          {"value": "fake-opus", "displayName": "Fake Opus", "resolvedModel": "fake-opus"}]


def given(flag: str) -> str | None:
    """An option of its command line, as ``--name value`` or ``--name=value``."""
    return next((a.split("=", 1)[1] if "=" in a else b for a, b in zip(sys.argv, [*sys.argv[1:], ""])
                 if a.split("=", 1)[0] == flag), None)


def full(model: str | None) -> str:
    """A model's whole name, which is how Claude Code says what runs."""
    return next((m["resolvedModel"] for m in MODELS if m["value"] == (model or "default")), model)


RUNS = {"model": full(given("--model")), "effort": given("--effort") or "medium", "mode": given("--permission-mode") or "default"}


def mode_is(mode: str) -> None:
    if mode != RUNS["mode"]:
        RUNS["mode"] = mode
        send({"type": "system", "subtype": "status", "status": None, "permissionMode": mode, "session_id": SESSION,
              "uuid": str(uuid.uuid4())})
        keep("permission-mode", {}, permissionMode=mode)

COMMANDS = [{"name": "review", "description": "Review the changes", "argumentHint": "<path>"},
            {"name": "init", "description": "Write a CLAUDE.md", "argumentHint": ""}]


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


def keep(kind: str, message: dict, **more) -> None:
    """One line of the chat's own file, as Claude Code writes it."""
    if not os.environ.get("FAKE_CLAUDE_TRANSCRIPTS"):
        return
    path = Path(os.environ["CLAUDE_CONFIG_DIR"], "projects", re.sub(r"[^A-Za-z0-9]", "-", os.getcwd()), f"{SESSION}.jsonl")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as handle:
        handle.write(json.dumps({"type": kind, "uuid": str(uuid.uuid4()), "timestamp": datetime.now(timezone.utc).isoformat(),
                                 **({"effort": RUNS["effort"]} if kind == "assistant" else {"permissionMode": RUNS["mode"]}),
                                 "entrypoint": "sdk-py", "cwd": os.getcwd(), "sessionId": SESSION, "message": message, **more}) + "\n")


def refuse(uuids: list[str]) -> None:
    """A turn the model refused: Claude Code answers with the error as its own words, and says the turn failed."""
    import refused  # beside this file; a copy of it alone is never asked for this

    words = f"API Error: 400 {refused.ENVELOPE}"
    message = {"id": str(uuid.uuid4()), "model": "<synthetic>", "role": "assistant", "content": [{"type": "text", "text": words}]}
    send({"type": "assistant", "uuid": str(uuid.uuid4()), "session_id": SESSION, "parent_tool_use_id": None, "message": message,
          "error": "invalid_request"})
    keep("assistant", message, isApiErrorMessage=True)
    send({"type": "result", "subtype": "success", "duration_ms": 10, "duration_api_ms": 5, "is_error": True, "num_turns": 1,
          "session_id": SESSION, "result": words, "total_cost_usd": 0.0, "uuid": str(uuid.uuid4()), "user_message_uuids": uuids})


def reply(text: str, uuids: list[str]) -> None:
    message_id = "msg_" + uuid.uuid4().hex[:8]
    base = {"session_id": SESSION, "parent_tool_use_id": None}
    send({"type": "stream_event", "uuid": str(uuid.uuid4()), **base,
          "event": {"type": "message_start", "message": {"id": message_id}}})
    for word in text.split(" "):
        send({"type": "stream_event", "uuid": str(uuid.uuid4()), **base, "event": {
            "type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": word + " "}}})
    usage = {"input_tokens": 3, "output_tokens": 5, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
    message = {"id": message_id, "model": RUNS["model"], "role": "assistant", "stop_reason": "end_turn", "usage": usage,
               "content": [{"type": "text", "text": text}]}
    send({"type": "assistant", "uuid": str(uuid.uuid4()), **base, "message": message})
    keep("assistant", message)
    send({"type": "result", "subtype": "success", "duration_ms": 10, "duration_api_ms": 5, "is_error": False,
          "num_turns": 1, "session_id": SESSION, "result": text, "usage": usage, "total_cost_usd": 0.0,
          "modelUsage": {RUNS["model"]: {"contextWindow": 200000}}, "uuid": str(uuid.uuid4()),
          "user_message_uuids": uuids})


def call(name: str, given: dict, *, ask: bool, suggestions: list | None = None) -> tuple[str, dict]:
    """The model's call of a tool; with ``ask``, the user's answer to it."""
    tool = "tu-" + uuid.uuid4().hex[:8]
    send({"type": "assistant", "uuid": str(uuid.uuid4()), "session_id": SESSION, "parent_tool_use_id": None, "message": {
        "id": "msg_" + uuid.uuid4().hex[:8], "model": RUNS["model"], "role": "assistant", "stop_reason": "tool_use",
        "content": [{"type": "tool_use", "id": tool, "name": name, "input": given}]}})
    if not ask:
        return tool, {}
    return tool, ask_cli({"subtype": "can_use_tool", "tool_name": name, "input": given, "tool_use_id": tool,
                          "permission_suggestions": suggestions or []}).get("response") or {}


def called(tool: str, words: str, detail: dict | None = None) -> None:
    send({"type": "user", "uuid": str(uuid.uuid4()), "session_id": SESSION, "parent_tool_use_id": None, "message": {
        "role": "user", "content": [{"type": "tool_result", "tool_use_id": tool, "content": words}]},
        **({"tool_use_result": detail} if detail else {})})


QUESTIONS = [{"question": "Tea or coffee?", "header": "Drink", "multiSelect": False,
              "options": [{"label": "Tea", "description": "Hot leaves"}, {"label": "Coffee", "description": "Hot beans"}]},
             {"question": "Which extras?", "header": "Extras", "multiSelect": True,
              "options": [{"label": "Milk"}, {"label": "Sugar"}]}]


PLAN = """# Count the notes

The folder `notes` has one file for each note. The number belongs at the end of `notes.md`.

1. List the files in `notes`.
2. Leave out the drafts, whose names begin with an underscore.
3. Write the number at the end of `notes.md`.

**Check:** the number is the same as `ls notes | wc -l`.

Nothing else in the folder changes: the drafts stay where they are, and the notes keep their names and their dates.
"""


def main() -> None:
    if sys.argv[1:2] == ["--version"]:
        print("2.1.999 (Claude Code)")
        return
    log({"argv": sys.argv[1:], "env": {k: os.environ.get(k) for k in (
        "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_AGENT_SDK_CLIENT_APP", "CLAUDECODE",
        "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_SESSION_ID")}
        | {"hasOAuth": bool(os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"))}})
    hooks: list[str] = []
    counting = False
    while (message := read()) is not None:
        kind = message.get("type")
        if kind == "control_request":
            request = message["request"]
            response: dict = {}
            if request.get("subtype") == "initialize":
                for matchers in (request.get("hooks") or {}).values():
                    for matcher in matchers:
                        hooks += matcher.get("hookCallbackIds") or []
                response = {"models": MODELS, "claude_code_version": "2.1.999", "commands": COMMANDS}
            elif request.get("subtype") == "get_settings":
                response = {"applied": {"model": RUNS["model"], "effort": RUNS["effort"]}}
            elif request.get("subtype") == "set_model":
                RUNS["model"] = full(request.get("model"))
            elif request.get("subtype") == "set_permission_mode":
                mode_is(request.get("mode"))
            send({"type": "control_response", "response": {
                "subtype": "success", "request_id": message["request_id"], "response": response}})
            if counting and request.get("subtype") == "interrupt":
                counting = False
                send({"type": "result", "subtype": "error_during_execution", "duration_ms": 10, "duration_api_ms": 5, "is_error": True,
                      "num_turns": 1, "session_id": SESSION, "uuid": str(uuid.uuid4())})
        elif kind == "user":
            content = message["message"]["content"]
            text = content if isinstance(content, str) else " ".join(
                b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
            uuids = [message["uuid"]] if message.get("uuid") else []
            if "--replay-user-messages" in sys.argv:  # before anything of the turn: Orca knows by it which turn a request is of
                send({**message, "session_id": SESSION, "isReplay": True})
            keep("user", {"role": "user", "content": text})
            command, _, picked = text.strip().partition(" ")
            if command in ("/model", "/effort") and picked:
                RUNS[command[1:]] = full(picked) if command == "/model" else picked
            if text.startswith("RUNS_ON "):
                import runs_on  # beside this file; a copy of it alone is never asked for this

                chosen = runs_on.asked(text)
                RUNS.update(model=full(chosen.get("model", RUNS["model"])), effort=chosen.get("effort", RUNS["effort"]))
                mode_is(chosen.get("permissions", RUNS["mode"]))
            send({"type": "system", "subtype": "init", "session_id": SESSION, "uuid": str(uuid.uuid4()), "model": RUNS["model"],
                  "permissionMode": RUNS["mode"]})
            if "MODEL_REFUSES" in text:
                refuse(uuids)
            elif text.strip() == "ask":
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
            elif text.strip() in ("write", "WAVE2_A_FILE_APPROVAL"):
                given = {"file_path": os.path.join(os.getcwd(), "notes.md"), "content": "one\ntwo\n"}
                tool, out = call("Write", given, ask=True)
                called(tool, "File written" if out.get("behavior") == "allow" else "refused")
                reply("wrote" if out.get("behavior") == "allow" else "not written", uuids)
            elif text.strip() == "plan":
                tool, out = call("ExitPlanMode", {"plan": PLAN}, ask=True)
                if out.get("behavior") == "allow" and RUNS["mode"] == "plan":
                    mode_is("default")
                called(tool, "User has approved your plan" if out.get("behavior") == "allow" else out.get("message") or "refused")
                reply("started" if out.get("behavior") == "allow" else f"still planning: {out.get('message')}", uuids)
            elif text.startswith("SERVER_ASKS "):
                asked = json.loads(text.split(" ", 1)[1])
                finished, withdraw = asked.pop("finished", False), asked.pop("withdraw", False)
                tool, _ = call("mcp__notes__ask", {}, ask=False)
                request = {"subtype": "elicitation", "mcp_server_name": "notes", **asked}
                if withdraw:
                    send({"type": "control_request", "request_id": "cli_taken_back", "request": request})
                    time.sleep(1)
                    send({"type": "control_cancel_request", "request_id": "cli_taken_back"})
                    heard = "nothing"
                else:
                    out = ask_cli(request)
                    heard = json.dumps(out.get("response") or out.get("error"))
                if finished:
                    send({"type": "system", "subtype": "elicitation_complete", "session_id": SESSION, "uuid": str(uuid.uuid4()),
                          "mcp_server_name": "notes", "elicitation_id": asked["elicitation_id"]})
                called(tool, "asked")
                reply("server heard " + heard, uuids)
            elif text.startswith("ASKS_TOOL "):
                asked = json.loads(text.split(" ", 1)[1])
                tool, out = call(asked["name"], asked["input"], ask=True, suggestions=asked.get("suggestions"))
                called(tool, "asked" if out.get("behavior") == "allow" else "refused")
                reply("tool heard " + json.dumps(out), uuids)
            elif text.strip() == "clean":
                tool, out = call("Bash", {"command": "rm notes/draft.md"}, ask=True)
                called(tool, "" if out.get("behavior") == "allow" else out.get("message") or "refused")
                reply("cleaned" if out.get("behavior") == "allow" else f"left alone: {out.get('message')}", uuids)
            elif text.strip() == "run":
                tool, _ = call("Bash", {"command": "ls notes"}, ask=False)
                called(tool, "first.md\nsecond.md")
                reply("two notes", uuids)
            elif text.strip() == "WAVE2_A_COMMAND_OUTPUT":
                tool, _ = call("Bash", {"command": "ls notes"}, ask=False)
                called(tool, "first.md\nsecond.md\nthird.md")
                reply("Three notes.", uuids)
            elif text.startswith("Count "):
                counting = True
                base = {"session_id": SESSION, "parent_tool_use_id": None, "uuid": str(uuid.uuid4())}
                send({"type": "stream_event", **base, "event": {"type": "message_start", "message": {"id": "msg_count"}}})
                send({"type": "stream_event", **base, "event": {"type": "content_block_delta", "index": 0,
                                                                "delta": {"type": "text_delta", "text": "One, two, three"}}})
            else:
                reply("ok: " + text.strip(), uuids)


if __name__ == "__main__":
    main()
