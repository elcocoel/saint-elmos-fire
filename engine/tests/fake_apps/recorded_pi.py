"""Pi's own RPC (``pi --mode rpc``) played from a recording of a real run, as ``recorded_acp.py`` plays the ACP apps.

``RECORDED_PI`` names the recording (engine/tests/recordings/pi.json), written by ``make`` below from what ``acp_tap.py`` passed
on between Fire and the real Pi:

    {"replies": {"<command>": <its answer's data>}, "prompts": {"<first word>": [steps]}, "journal": {"<first word>": [rows]}}

A step is ``{"event": {...}}``, sent as Pi sent it; ``{"wait": "<command>"}``, until Fire sends that command; or ``{"reply": ...}``,
the answer to the prompt itself. After an extension's dialog the turn waits for the user's answer. ``journal`` holds the rows Pi
wrote to its session file for that message; they go to the session file Fire named. ``RECORDED_PI_LOG`` gets what Fire sent.
"""
import json
import os
import sys
import threading
import uuid
from pathlib import Path

import refused
import runs_on

DIALOGS = ("input", "editor", "select", "confirm")


def option(name):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else None


class Pi:
    def __init__(self, script):
        self.script, self.session = script, option("--session-id") or str(uuid.uuid4())
        folder = option("--session-dir")
        self.file = Path(folder) / f"{self.session}.jsonl" if folder else None
        self.state = dict(script["replies"]["get_state"])
        self.heard = threading.Condition()
        self.commands = []

    def names(self, value):
        for name, words in (("{session}", self.session), ("{cwd}", os.getcwd())):
            value = value.replace(name, words)
        return value

    def send(self, frame):
        sys.stdout.write(self.names(json.dumps(frame)) + "\n")
        sys.stdout.flush()

    def answer(self, command, ident, data=None):
        self.send({"type": "response", "id": ident, "command": command, "success": True, "data": data})

    def until(self, kind):
        with self.heard:
            self.heard.wait_for(lambda: any(frame["type"] == kind for frame in self.commands))
            self.commands = [frame for frame in self.commands if frame["type"] != kind]

    def keep(self, rows):
        if self.file is None:
            return
        last = json.loads(self.file.read_text().splitlines()[-1])["id"] if self.file.exists() else None
        with self.file.open("a") as out:
            for row in ([] if last else self.script["header"]) + rows:
                if row["type"] != "session":
                    row = {**row, "id": uuid.uuid4().hex[:8], "parentId": last}
                    last = row["id"]
                out.write(self.names(json.dumps(row)) + "\n")

    def runs(self, chosen):
        """Another model or level, as Pi's own "/model" makes it: in its state and its journal. Pi tells nobody."""
        if "model" in chosen:
            model = next(m for m in self.script["replies"]["get_available_models"]["models"] if f"{m['provider']}/{m['id']}" == chosen["model"])
            self.state["model"] = model
            self.keep([{"type": "model_change", "provider": model["provider"], "modelId": model["id"]}])
        if "effort" in chosen:
            self.state["thinkingLevel"] = chosen["effort"]
            self.keep([{"type": "thinking_level_change", "thinkingLevel": chosen["effort"]}])

    def turn(self, frame):
        word = frame["message"].split(" ")[0]
        if chosen := runs_on.asked(frame["message"]):
            self.runs(chosen)
        steps = self.script["prompts"].get(word) or self.script["prompts"]["Hello"]
        self.state["isStreaming"] = True
        if word == refused.ASKED:
            said = {"role": "assistant", "content": [], "stopReason": "error", "errorMessage": f"400: {refused.ENVELOPE}"}
            steps = [{"reply": {"disposition": "started"}}, *({"event": event} for event in (
                {"type": "agent_start"}, {"type": "message_start", "message": said}, {"type": "message_end", "message": said},
                {"type": "agent_settled", "aborted": False}))]
        model = {"provider": self.state["model"]["provider"], "model": self.state["model"]["id"]}
        self.keep([{**row, "message": {**row["message"], **model}} if (row.get("message") or {}).get("role") == "assistant" else row
                   for row in self.script["journal"].get(word) or ([] if not chosen else self.script["journal"][runs_on.AFTER])])
        for step in steps:
            if "wait" in step:
                self.until(step["wait"])
            elif "reply" in step:
                self.answer("prompt", frame["id"], step["reply"])
            else:
                self.send(step["event"])
                if step["event"]["type"] == "extension_ui_request" and step["event"]["method"] in DIALOGS:
                    self.until("extension_ui_response")
        self.state["isStreaming"] = False

    def hear(self, frame):
        if log := os.environ.get("RECORDED_PI_LOG"):
            with open(log, "a") as out:
                out.write(json.dumps(frame) + "\n")
        kind = frame["type"]
        with self.heard:
            self.commands.append(frame)
            self.heard.notify_all()
        if kind == "prompt":
            threading.Thread(target=self.turn, args=(frame,), daemon=True).start()
        elif kind == "get_state":
            self.answer(kind, frame["id"], self.state)
        elif kind != "extension_ui_response":
            if kind == "set_model":
                self.state["model"] = next(m for m in self.script["replies"]["get_available_models"]["models"] if m["id"] == frame["modelId"])
            elif kind == "set_thinking_level":
                self.state["thinkingLevel"] = frame["level"]
            self.answer(kind, frame["id"], self.state["model"] if kind == "set_model" else self.script["replies"].get(kind))


def make(raw, version, folder, home, fires, program, journal):
    """The recording of one run: ``raw`` as acp_tap.py wrote it, ``journal`` Pi's own file of the chat."""
    from acp_tap import cleaned, pieces

    def read(path):
        """Its lines, without what Pi tells its model about itself: long, and Fire shows none of it."""
        rows = [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines()]
        for row in rows:
            message = row.get("message") or {}
            for said in (message, message.get("message") or {}):
                if isinstance(said, dict) and said.get("role") == "system":
                    said.pop("sections", None)
        return rows
    rows, kept = read(raw), read(journal)
    session = kept[0]["id"]
    replies, prompts = {}, {}
    for at, row in enumerate(rows):
        message = row["message"]
        if row["from"] == "app" and message.get("type") == "response" and message.get("success") and message["command"] != "prompt":
            replies[message["command"]] = message.get("data")
        elif row["from"] == "fire" and message["type"] == "prompt":
            prompts.setdefault(message["message"].split(" ")[0], steps(rows, at, pieces))
    parts, word = {}, None
    header = [kept[0]]
    for row in kept[1:]:
        said = row.get("message") or {}
        text = "".join(block.get("text", "") for block in said["content"]) if said.get("role") == "user" else None
        if text and text.split(" ")[0] in prompts:
            word = text.split(" ")[0]
            if word in parts:
                break  # the chat was opened again
        (header if word is None else parts.setdefault(word, [])).append(row)
    replies["get_state"].update(isStreaming=False)
    for name in ("get_state", "get_session_stats"):
        replies[name]["sessionFile"] = "{cwd}/{session}.jsonl"
    script = {"about": f"pi {version}, a real run against a made-up model (engine/tests/fake_apps/acp_tap.py)", "app": "pi",
              "version": version, "replies": replies, "prompts": prompts, "header": header, "journal": parts}
    return cleaned("pi", script, session, folder, home, fires, program)


def steps(rows, start, pieces):
    """What Pi sent from Fire's prompt until the turn settled, and what it waited for."""
    out, asked = [], rows[start]["message"]
    settled = answered = False
    for row in rows[start + 1:]:
        message = row["message"]
        if row["run"] != rows[start]["run"]:
            continue
        if row["from"] == "fire":
            if message["type"] in ("steer", "abort"):
                out.append({"wait": message["type"]})
        elif message["type"] == "response":
            if message["id"] == asked["id"]:
                out.append({"reply": message.get("data")})
                answered = True
        elif message["type"] not in ("turn_end", "agent_end"):  # the same messages once more: Fire doesn't read them
            out.append({"event": message})
            settled = settled or message["type"] == "agent_settled"
        if answered and settled:
            break

    def text(step):
        event = (step.get("event") or {}).get("assistantMessageEvent") or {}
        return event["delta"] if event.get("type") in ("text_delta", "thinking_delta") else None

    def with_text(step, words):
        return {"event": {**step["event"], "assistantMessageEvent": {**step["event"]["assistantMessageEvent"], "delta": words}}}

    def same(one, other):
        return {**one["event"], "usage": None, "assistantMessageEvent": {**one["event"]["assistantMessageEvent"], "delta": ""}} \
            == {**other["event"], "usage": None, "assistantMessageEvent": {**other["event"]["assistantMessageEvent"], "delta": ""}}
    return pieces(out, text, with_text, same)


if __name__ == "__main__":
    pi = Pi(json.loads(Path(os.environ["RECORDED_PI"]).read_text(encoding="utf-8")))
    for line in sys.stdin:
        pi.hear(json.loads(line))
