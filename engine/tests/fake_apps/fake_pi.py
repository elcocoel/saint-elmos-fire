"""A fake Pi (``pi --mode rpc``) for the shipped Pi bridge's tests: no account, no tokens. It answers the requests the
bridge makes, sends the events Pi 1.11.0 sends for a turn, and keeps each session's recording as Pi does. The message
picks the turn: ``edit``, ``edit-fails``, ``write``, ``bash``, ``wait`` (until a steer or an abort), ``/ask`` (an
extension's input), ``/edit`` (its editor of several lines), ``fail`` (the model's error), ``no key`` (Pi without an
account), ``shorten`` (Pi shortens the chat after its reply), ``ask twice`` (a tool that asks two things in a row, whatever became of the first).
Every request goes to ``$FAKE_LOG``, one JSON line each."""

import json
import os
import sys
import threading
import time
import uuid
from pathlib import Path

MODELS = [
    {"provider": "fake", "id": "big", "name": "Big", "reasoning": True, "contextWindow": 1000, "input": ["text"],
     "thinkingLevelMap": {"minimal": None, "xhigh": "xhigh"}},
    {"provider": "fake", "id": "plain", "name": "Plain", "reasoning": False, "contextWindow": 500, "input": ["text"]},
]
PATCH = "--- notes.md\n+++ notes.md\n@@ -4 +4 @@\n-old\n+new\n"
CALLS = {"edit": ("edit", {"path": "notes.md", "edits": [{"oldText": "old", "newText": "new"}]}, "Replaced.", {"patch": PATCH}, False),
         "edit-fails": ("edit", {"path": "notes.md", "edits": [{"oldText": "gone", "newText": "new"}]}, "No match.", None, True),
         "write": ("write", {"path": "new.txt", "content": "hello\n"}, "Wrote.", None, False),
         "bash": ("bash", {"command": "printf one"}, "one", None, False)}

DIALOGS = {"/ask": {"method": "input", "title": "Name it?", "placeholder": "fix/login"},
           "/edit": {"method": "editor", "title": "Edit the note", "prefill": "First line\nSecond line"}}


def option(name):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else None


class Pi:
    def __init__(self):
        self.model, self.level, self.name = MODELS[0], "medium", None
        self.id = option("--session-id") or str(uuid.uuid4())
        folder = option("--session-dir")
        self.file = Path(folder) / f"{self.id}.jsonl" if folder and "--no-session" not in sys.argv else None
        self.leaf, self.steers, self.busy = None, [], False
        if source := option("--fork"):  # as Pi: a new session with the rows of the other, which stays as it was
            head, *rest = Path(source).read_text().splitlines()
            self.file.write_text("\n".join([json.dumps({**json.loads(head), "id": self.id, "cwd": os.getcwd(), "parentSession": source}), *rest]) + "\n")
        self.stop, self.answered, self.answer, self.idle = threading.Event(), threading.Event(), {}, None
        for row in map(json.loads, self.file.read_text().splitlines()) if self.file and self.file.exists() else []:
            self.leaf = row["id"] if row["type"] != "session" else None
            self.level, self.name = row.get("thinkingLevel", self.level), row.get("name", self.name)

    def send(self, **frame):
        sys.stdout.write(json.dumps(frame) + "\n")
        sys.stdout.flush()

    def record(self, kind, **fields):
        if self.file is None or kind != "message" and not self.file.exists():
            return  # as Pi: an empty session has no recording
        stamp = "2026-12-01T10:00:00.000Z"
        with self.file.open("a") as out:
            if self.leaf is None:
                out.write(json.dumps({"type": "session", "version": 3, "id": self.id, "timestamp": stamp, "cwd": os.getcwd()}) + "\n")
            parent, self.leaf = self.leaf, uuid.uuid4().hex[:8]
            out.write(json.dumps({"type": kind, "id": self.leaf, "parentId": parent, "timestamp": stamp, **fields}) + "\n")

    def message(self, **message):
        self.send(type="message_start", message=message)
        for index, block in enumerate(message["content"] if message["role"] == "assistant" else []):
            if kind := {"text": "text_delta", "thinking": "thinking_delta"}.get(block["type"]):
                self.send(type="message_update", assistantMessageEvent={"type": kind, "contentIndex": index, "delta": block[block["type"]]})
        self.record("message", message=message)
        self.send(type="message_end", message=message)

    def user(self, text):
        self.message(role="user", content=[{"type": "text", "text": text}])

    def reply(self, *blocks, stop="stop", **more):
        self.message(role="assistant", provider="fake", model=self.model["id"], content=list(blocks), stopReason=stop, **more,
                     usage={"input": 100, "output": 20, "cacheRead": 30, "cacheWrite": 0, "totalTokens": 150})

    def turn(self, text):
        self.send(type="agent_start")
        self.user(text)
        if text in CALLS:
            name, args, said, details, failed = CALLS[text]
            call = "call-" + uuid.uuid4().hex[:6]
            self.reply({"type": "thinking", "thinking": "Hmm."}, {"type": "toolCall", "id": call, "name": name, "arguments": args}, stop="toolUse")
            result = {"content": [{"type": "text", "text": said}], **({"details": details} if details else {})}
            self.send(type="tool_execution_start", toolCallId=call, toolName=name, args=args)
            self.send(type="tool_execution_end", toolCallId=call, toolName=name, result=result, isError=failed)
            self.message(role="toolResult", toolCallId=call, toolName=name, isError=failed, **result)
        if text == "wait":
            self.reply({"type": "text", "text": "Working."}, {"type": "toolCall", "id": "slow", "name": "bash", "arguments": {}}, stop="toolUse")
            while not self.steers and not self.stop.is_set():
                time.sleep(0.02)
            if not self.stop.is_set():
                self.user(self.steers.pop(0))
        if text == "ask twice":
            for title in ("First?", "Second?"):
                self.answered.clear()
                self.send(type="extension_ui_request", id=title, method="input", title=title)
                self.answered.wait()
        if self.stop.is_set():
            self.reply({"type": "text", "text": ""}, stop="aborted")
        elif text == "fail":
            self.reply({"type": "text", "text": ""}, stop="error", errorMessage="The model is gone.")
        else:
            self.reply({"type": "text", "text": f"Done at {self.level}."})
        if text == "shorten":
            done = {"summary": "Short.", "firstKeptEntryId": self.leaf, "tokensBefore": 125020}
            self.send(type="compaction_start", reason="threshold")
            self.record("compaction", **done)
            self.send(type="compaction_end", reason="threshold", result=done, aborted=False, willRetry=False)
        self.busy = False
        self.send(type="agent_settled", aborted=self.stop.is_set())
        if self.idle:
            self.send(type="response", id=self.idle, command="abort", success=True)

    def ask(self, ident, dialog):
        self.send(type="extension_ui_request", id="ask-1", **dialog)
        self.answered.wait()
        said = "cancelled" if self.answer.get("cancelled") else repr(self.answer.get("value"))
        self.send(type="extension_ui_request", id="say-1", method="notify", message=f"Got {said}")
        self.send(type="response", id=ident, command="prompt", success=True, data={"disposition": "handled"})

    def handle(self, kind, ident, frame):
        data = None
        if kind == "get_state":
            data = {"sessionId": self.id, "model": self.model, "thinkingLevel": self.level, "sessionName": self.name,
                    "isStreaming": self.busy}
        elif kind == "get_available_models":
            data = {"models": MODELS}
        elif kind == "set_model":
            data = self.model = next(m for m in MODELS if m["id"] == frame["modelId"])
        elif kind == "set_thinking_level":
            self.level = frame["level"]
            self.record("thinking_level_change", thinkingLevel=self.level)
        elif kind == "set_session_name":
            self.name = frame["name"]
            self.record("session_info", name=self.name)
            self.send(type="session_info_changed", name=self.name)
        elif kind == "get_session_stats":
            data = {"contextUsage": {"tokens": 160, "contextWindow": self.model["contextWindow"]}}
        elif kind == "abort":
            self.stop.set()
            if self.busy:  # as Pi: it answers once the run is over
                self.idle = ident
                return None
        elif kind == "steer":
            if frame["message"].startswith("/"):
                return self.send(type="response", id=ident, command=kind, success=False, error="An extension command can't be steered.")
            self.steers.append(frame["message"])
            data = {"disposition": "queued"}
        elif kind == "prompt":
            if frame["message"] in DIALOGS:
                return threading.Thread(target=self.ask, args=(ident, DIALOGS[frame["message"]]), daemon=True).start()
            if frame["message"] == "no key":  # Pi with no account, in its own words (core/auth-guidance.js)
                return self.send(type="response", id=ident, command=kind, success=False, error=(
                    "No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key. See:\n"
                    "  /somewhere/docs/providers.md\n  /somewhere/docs/models.md"))
            self.busy = True
            self.send(type="response", id=ident, command=kind, success=True, data={"disposition": "started"})
            return threading.Thread(target=self.turn, args=(frame["message"],), daemon=True).start()
        self.send(type="response", id=ident, command=kind, success=True, data=data)


def main():
    pi = Pi()
    for line in sys.stdin:
        frame = json.loads(line)
        if os.environ.get("FAKE_LOG"):
            with open(os.environ["FAKE_LOG"], "a") as log:
                log.write(json.dumps(frame) + "\n")
        if frame["type"] == "extension_ui_response":
            pi.answer = frame
            pi.answered.set()
        else:
            pi.handle(frame["type"], frame["id"], frame)


if __name__ == "__main__":
    main()
