"""OpenCode as it was recorded (engine/tests/recordings/opencode/<version>.json, made by ``record_opencode.py``): its server
with the parts Fire uses, and its ACP. What the app says in a turn is the recording's; around it the server behaves as the
real one was seen to: one run at a time per chat, a queue of its own, steers first, what waits stays after a stop, approvals
and questions that wait for an answer, live events only, and every server of one home works on the same chats.

    recorded_opencode.py serve --stdio --hostname 127.0.0.1 --port 0     ends with its stdin; the password: OPENCODE_PASSWORD
    recorded_opencode.py serve --service [--port N]                      the shared one, written down in service.json
    recorded_opencode.py acp                                             recorded_acp.py, with recordings/acp/opencode.json
"""
import base64
import copy
import json
import os
import re
import secrets
import select
import socket
import signal
import socketserver
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))  # it may be run from another file
import many_chats  # noqa: E402
import refused  # noqa: E402
import runs_on  # noqa: E402

IDS = re.compile(r"\b(?:msg|per|frm|ses)_[0-9A-Za-z]{26}\b|\bcall_[0-9a-f]{8}\b")
ENDS = {"succeeded", "failed", "interrupted"}
#: How much faster than the app the recorded pauses go by.
SPEED = float(os.environ.get("RECORDED_OPENCODE_SPEED", "2"))


def fresh(prefix):
    fresh.last = max(int(time.time() * 1000) * 4096, fresh.last + 1)
    return f"{prefix}_{fresh.last & (1 << 48) - 1:012x}" + secrets.token_hex(7)


fresh.last = 0


def now():
    return int(time.time() * 1000)


def filled(value, names):
    """The recorded words with this machine's folders, this chat's id, and new ids for everything that has one."""
    words = json.dumps(value)
    for name, given in names.items():
        words = words.replace("{" + name + "}", json.dumps(given)[1:-1])
    given = {}
    return json.loads(IDS.sub(lambda found: given.setdefault(found[0], fresh(found[0].partition("_")[0]))
                              if found[0] not in names.values() else found[0], words))


# ── what the events make of the chats: as the real server keeps them (checked when a recording is made) ──


def apply(state, event):
    kind, data = event["type"].removeprefix("session."), event["data"]
    sid = data.get("sessionID") or (data.get("form") or {}).get("sessionID")
    if kind == "created":
        state["sessions"][sid] = {"id": sid, "title": data.get("title") or f"New session - {sid[-4:]}", "location": data["location"],
                                  "projectID": data.get("projectID"), "cost": 0, "time": {"created": event["created"], "updated": event["created"]},
                                  "tokens": {"input": 0, "output": 0, "reasoning": 0, "cache": {"read": 0, "write": 0}},
                                  **({"parentID": data["parentID"]} if data.get("parentID") else {})}
        state["messages"][sid], state["inbox"][sid] = [], []
        return
    if sid not in state["sessions"]:
        return
    session, messages, inbox = state["sessions"][sid], state["messages"][sid], state["inbox"][sid]
    session["time"]["updated"] = event["created"]
    message = next((m for m in reversed(messages) if m["id"] == data.get("assistantMessageID")), None)
    part = kind.partition(".")[0]
    if kind == "renamed":
        session["title"] = data["title"]
    elif kind in ("model.selected", "agent.selected"):
        session[part] = data[part]
    elif kind == "inbox.enqueued":
        inbox.append({"id": data["inboxID"], "sessionID": sid, "time": {"created": event["created"]}, **data["item"]})
    elif kind == "inbox.delivery.changed":
        next(item for item in inbox if item["id"] == data["inboxID"])["delivery"] = data["delivery"]
    elif kind in ("inbox.cancelled", "inbox.delivered"):
        item = next(item for item in inbox if item["id"] == data["inboxID"])
        inbox.remove(item)
        if kind == "inbox.delivered" and item["type"] != "compaction":
            messages.append({"id": item["id"], "type": item["type"], **item["payload"], "time": {"created": event["created"]}})
    elif kind == "execution.started":
        session["time"]["busy"] = event["created"]
    elif part == "execution":
        session["time"]["idle"], session["outcome"] = event["created"], kind.partition(".")[2]
        messages.append({"id": event["id"].replace("evt_", "msg_", 1), "type": "idle", "outcome": session["outcome"],
                         **({"error": data["error"]} if data.get("error") else {}), "time": {"created": event["created"]}})
    elif kind == "step.started":
        messages.append({"id": data["assistantMessageID"], "type": "assistant", "agent": data["agent"], "model": data["model"],
                         "content": [], "time": {"created": event["created"]}})
    elif kind == "step.ended":
        message.update({key: data[key] for key in ("finish", "rawFinish", "cost", "tokens") if key in data})
    elif kind == "step.failed":
        message.update(finish="error", error=data["error"])
    elif kind in ("compaction.ended", "compaction.failed"):
        messages.append({"id": data.get("inputID") or data.get("messageID"), "type": "compaction", "status": kind.partition(".")[2].replace("ended", "completed"),
                         **{key: data[key] for key in ("reason", "error", "text", "recent", "cost", "tokens") if key in data}, "time": {"created": event["created"]}})
    elif part in ("text", "reasoning"):
        if kind.endswith("started"):
            message["content"].append({"type": part, "text": "", **({"native": data["native"]} if "native" in data else {})})
        else:
            piece = [piece for piece in message["content"] if piece["type"] == part][data["ordinal"]]
            piece["text"] = data["text"] if kind.endswith("ended") else piece["text"] + data["delta"]
    elif kind == "tool.input.started":
        message["content"].append({"type": "tool", "id": data["id"], "name": data["name"], "state": {"status": "streaming", "input": ""}})
    elif part == "tool" and message:
        tool = next(piece for piece in message["content"] if piece.get("id") == data["id"])
        if kind == "tool.called":
            tool["executed"], tool["state"] = data.get("executed", False), {"status": "running", "input": data["input"]}
        elif kind in ("tool.success", "tool.failed"):
            tool["state"].update({"status": "completed" if kind == "tool.success" else "error",
                                  **{key: data[key] for key in ("content", "metadata", "error") if key in data}})


EMPTY = {"sessions": {}, "messages": {}, "inbox": {}, "over_acp": 0}


class Server:
    def __init__(self, recording, home, cwd):
        self.recording, self.home, self.cwd = recording, home, cwd
        self.file = Path(home, ".recorded-opencode.json")
        self.lock = threading.RLock()
        self.listeners = []
        #: chat -> the run on this server, as the real one's: another server of the same home knows nothing of it
        self.runs, self.asked, self.always = {}, {}, set()
        self.refused = {}  # call -> the words of the no to it
        self.said = {}  # message -> how many pieces of its text have been said
        with self.lock:
            self.state = self.read()
            self.bring_acp()

    def read(self):
        try:
            return json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return copy.deepcopy(EMPTY)

    def bring_acp(self):
        """The chats made over its ACP are the same chats: what Fire said there, from the log of recorded_acp.py."""
        try:
            said = [json.loads(line) for line in Path(self.home, ".recorded-acp.jsonl").read_text(encoding="utf-8").splitlines()]
        except OSError:
            return
        new, self.state["over_acp"] = said[self.state["over_acp"]:], len(said)
        self.write()
        for message in new:
            sid = (message.get("params") or {}).get("sessionId")
            if message.get("method") not in ("session/prompt", "session/set_config_option"):
                continue
            if sid not in self.state["sessions"]:
                self.emit("session.created", sessionID=sid, location={"directory": self.cwd}, title="Notes and commands")
            if message["method"] == "session/set_config_option":
                if message["params"]["configId"] == "model":
                    provider, _, model = message["params"]["value"].partition("/")
                    self.emit("session.model.selected", sessionID=sid, model={"id": model, "providerID": provider})
                continue
            item = {"type": "user", "payload": {"text": message["params"]["prompt"][0]["text"]}, "delivery": "steer"}
            self.emit("session.inbox.enqueued", sessionID=sid, inboxID=(ident := fresh("msg")), item=item)
            self.emit("session.inbox.delivered", sessionID=sid, inboxID=ident)
            for step in filled(self.steps(item), {"session": sid, "cwd": self.cwd, "home": self.home}):
                if step["type"].startswith("session.") and step["type"] != "session.renamed":
                    self.emit(step["type"], **step["data"])
            self.emit("session.execution.succeeded", sessionID=sid)

    def write(self):
        written = self.file.with_suffix(f".{os.getpid()}")
        written.write_text(json.dumps(self.state), encoding="utf-8")
        written.replace(self.file)

    def emit(self, kind, **data):
        with self.lock:
            self.state = self.read()
            event = {"id": fresh("evt"), "created": now(), "type": kind, "data": data}
            apply(self.state, event)
            self.write()
            for listener in self.listeners:
                listener.append(event)
            return event

    # ── a run ──

    def steps(self, item):
        if item["type"] == "compaction":
            return self.recording["turns"]["/compact"]
        said = item["payload"].get("text") or ""
        return next((steps for words, steps in self.recording["turns"].items() if words != "Hello" and words in said), self.recording["turns"]["Hello"])

    def wake(self, sid):
        with self.lock:
            if sid not in self.runs and self.state["inbox"].get(sid):
                stop = self.runs[sid] = threading.Event()
                self.note(f"wakes {sid}")
                threading.Thread(target=self.run, args=(sid, stop), daemon=True).start()

    def run(self, sid, stop):
        self.emit("session.execution.started", sessionID=sid)
        outcome, names = "succeeded", {"session": sid, "cwd": self.cwd, "home": self.home}
        while self.held(f"begins {sid}"):
            time.sleep(0.02)
        while True:
            with self.lock:
                waiting = self.state["inbox"][sid]
                item = next((item for item in waiting if item["delivery"] == "steer"), waiting[0] if waiting else None)
                if item is None or stop.is_set():
                    if stop.is_set():
                        outcome = "interrupted"
                    self.runs.pop(sid)
                    break
                self.emit("session.inbox.delivered", sessionID=sid, inboxID=item["id"])
            if refused.ASKED in (item.get("payload") or {}).get("text", ""):
                outcome = "failed"
                continue
            self.runs_on(sid, runs_on.asked((item.get("payload") or {}).get("text") or "") or {})
            for step in filled(self.steps(item), names):
                if not self.play(step, stop):
                    self.cut_short(sid)
                    break
        self.emit(f"session.execution.{outcome}", sessionID=sid, **{
            "interrupted": {"reason": "user"}, "failed": {"error": {"type": "provider", "message": f"Error: {refused.ENVELOPE}"}}}.get(outcome, {}))

    def runs_on(self, sid, chosen):
        """Another model, effort or agent, chosen in the app itself."""
        if "model" in chosen or "effort" in chosen:
            answered = [m["model"] for m in self.state["messages"][sid] if m.get("type") == "assistant"]
            model = dict(self.state["sessions"][sid].get("model") or answered[-1])
            if "model" in chosen:
                provider, _, name = chosen["model"].partition("/")
                model = {"id": name, "providerID": provider}
            self.emit("session.model.selected", sessionID=sid, model={**model, **({"variant": chosen["effort"]} if "effort" in chosen else {})})
        if "mode" in chosen:
            self.emit("session.agent.selected", sessionID=sid, agent=chosen["mode"])

    def play(self, step, stop):
        if stop.wait(step.get("after", 0) / 1000 / SPEED):
            return False
        kind, data = step["type"], step["data"]
        if self.held(what := f"step {kind} {json.dumps(data)}"):
            self.note(f"holds {what}")
        while self.held(what):
            if stop.wait(0.02):
                return False
        if kind == "session.text.delta":
            message = data["assistantMessageID"]
            self.said[message] = self.said.get(message, 0) + 1
            while self.said[message] > self.may_say():
                if stop.wait(0.02):
                    return False
        if kind == "hold":  # the recording was stopped here
            stop.wait()
            return False
        if kind == "session.renamed" and not self.state["sessions"][data["sessionID"]]["title"].startswith("New session"):
            return True  # the app names a chat once, and never one the user named
        if kind == "session.tool.success" and data["id"] in self.refused:  # a no with words: the call fails with them, the turn goes on
            kind, data = "session.tool.failed", {**{key: data[key] for key in ("sessionID", "assistantMessageID", "id")},
                                                 "error": {"type": "permission.rejected", "message": self.refused[data["id"]]}}
        if kind not in ("permission.asked", "form.created"):
            if kind == "session.execution.started":  # a sub-agent's run, or the one it wakes
                self.runs[data["sessionID"]] = stop
            if kind.startswith("session.execution.") and kind.rpartition(".")[2] in ENDS:
                self.runs.pop(data["sessionID"], None)
            self.emit(kind, **data)
            return True
        ask = data.get("form") or data
        if ask.get("action") in self.always:
            return True
        answered = threading.Event()
        self.asked[ask["id"]] = (kind.partition(".")[0], ask, answered, stop)
        self.emit(kind, **data)
        self.note(f"asks {ask['sessionID']}")
        while not answered.wait(0.02):
            if stop.is_set():
                self.asked.pop(ask["id"], None)
                return False
        return True

    def may_say(self):
        """How many pieces of text a message may have by now: a test holds a turn there until it has done what it came for."""
        try:
            return int(Path(self.home, ".recorded-opencode-pieces").read_text())
        except OSError:
            return float("inf")

    def note(self, what):
        with self.lock, Path(self.home, ".recorded-opencode-log").open("a", encoding="utf-8") as log:
            log.write(what + "\n")

    def cut(self, what):
        """Whether the connection of this request breaks before it is taken in."""
        file = Path(self.home, ".recorded-opencode-cut")
        return file.exists() and file.read_text() in what

    def held(self, what):
        """Whether a test holds this back by now: a request before it is taken in, an event before it is told, a run
        before it takes up its first message ("begins"), a step of a turn before it is made. What comes after it on the
        same line waits behind it."""
        try:
            return any(word in what for word in json.loads(Path(self.home, ".recorded-opencode-held").read_text(encoding="utf-8")))
        except OSError:
            return False

    def cut_short(self, sid):
        last = self.state["messages"][sid][-1]
        if last["type"] != "assistant":
            return
        about = {"sessionID": sid, "assistantMessageID": last["id"]}
        for kind in ("text", "reasoning"):
            for number, piece in enumerate(piece for piece in last["content"] if piece["type"] == kind):
                self.emit(f"session.{kind}.ended", **about, ordinal=number, text=piece["text"])
        for piece in last["content"]:
            if piece["type"] == "tool" and piece["state"]["status"] == "running":
                self.emit("session.tool.failed", **about, id=piece["id"], error={"type": "aborted", "message": "Tool execution aborted"})
        self.emit("session.step.failed", **about, error={"type": "aborted", "message": "Step interrupted"})

    # ── what Fire asks: (status, answer) ──

    def answer(self, method, path, query, body):
        with self.lock:
            if self.file.exists():
                self.state = self.read()
        parts = [unquote(part) for part in path.strip("/").split("/")]
        if path == "/openapi.json":
            return 200, {"paths": {route: dict.fromkeys(methods, {}) for route, methods in self.recording["routes"].items()}}
        if path == "/api/info":
            return 200, {"version": self.recording["version"], "pid": os.getpid()}
        if parts[:2] == ["api", "session"]:
            return self.session(method, parts[2:], query, body or {})
        if method == "GET" and path in self.recording["answers"]:
            return 200, filled(self.recording["answers"][path], {"cwd": self.cwd, "home": self.home})
        if method == "PUT" and path.startswith("/api/experimental/mcp/"):
            return 200, {"data": None}
        return 404, {"message": f"Nothing recorded for {method} {path}"}

    def many(self, n):
        at, sid = many_chats.used(n) * 1000, many_chats.ident(n, "ses_many{:09d}")
        return self.state["sessions"].get(sid) or {"id": sid, "projectID": self.recording["project"], "title": many_chats.begins(n),
                **({"parentID": many_chats.ident(many_chats.helpers() + 1, "ses_many{:09d}")} if many_chats.helper(n) else {}),
                "location": {"directory": self.cwd}, "time": {"created": at, "updated": at}}

    def tell_of_started(self):
        """The two chats that start while Fire looks on (many_chats.py), as the app tells of them."""
        while not (begun := many_chats.started()):
            time.sleep(0.1)
        for n in begun:
            row = self.many(n)
            for kind in ("session.created", "session.execution.started"):
                data = {"sessionID": row["id"], **({"location": row["location"], "parentID": row.get("parentID"), "title": row["title"]}
                                                   if kind == "session.created" else {})}
                with self.lock:
                    for listener in self.listeners:
                        listener.append({"id": fresh("evt"), "created": now(), "type": kind, "data": data})

    def session(self, method, parts, query, body):
        state = self.state
        if not parts:
            if method == "POST":
                sid = fresh("ses")
                self.emit("session.created", sessionID=sid, location=body["location"], projectID=self.recording["project"])
                return 200, {"data": self.state["sessions"][sid]}
            if many_chats.asked_for() and "parentID" not in query:
                if many_chats.silent():
                    time.sleep(3600)
                found, below = ([], None) if query.get("archived") == "true" else \
                    many_chats.page(int(query.get("limit") or 50), query.get("cursor"), 200, query.get("search") or "")
                mine = [] if query.get("cursor") or query.get("archived") == "true" or query.get("search") else list(state["sessions"].values())
                old = [row for row in map(self.many, found) if row not in mine]  # one that was used since
                return 200, {"data": [*mine, *old], "cursor": {"next": below} if below else {}}
            rows = sorted(state["sessions"].values(), key=lambda row: -row["time"]["updated"])
            return 200, {"data": [row for row in rows if "parentID" not in query or row.get("parentID") == query["parentID"]], "cursor": {}}
        if parts == ["active"]:
            return 200, {"data": {sid: {"type": "running"} for sid in self.runs}}
        sid, rest = parts[0], parts[1:]
        if many_chats.asked_for() and sid.startswith("ses_many") and sid not in state["sessions"]:
            if method == "GET":
                return (200, {"data": self.many(int(sid[8:]))}) if not rest else (200, {"data": [], "cursor": {}})
            with self.lock:  # something is done with it: from now on it is kept as every other chat
                self.state["sessions"][sid], self.state["messages"][sid], self.state["inbox"][sid] = self.many(int(sid[8:])), [], []
                self.write()
        if sid not in state["sessions"]:
            return 404, {"_tag": "SessionNotFoundError", "message": "Session not found"}
        if not rest:
            if method == "PATCH":
                self.emit("session.renamed", sessionID=sid, title=body["title"])
                return 204, None
            return (200, {"data": state["sessions"][sid]}) if method == "GET" else (405, {})
        if rest[0] in ("prompt", "compact", "command"):  # a "/" command has no id of the client's
            ident = body.get("id") or fresh("msg")
            with self.lock:
                # as it is by now: the real server takes a message once, also when it comes twice at the same moment
                known = next((m for m in [*self.state["inbox"][sid], *self.state["messages"][sid]] if m["id"] == ident), None)
                if known is None:
                    self.emit("session.inbox.enqueued", sessionID=sid, inboxID=ident, item={
                        "type": "compaction" if rest[0] == "compact" else "user", "delivery": body.get("delivery") or "steer",
                        "payload": {} if rest[0] == "compact" else {"text": body["text"], **({"files": body["files"]} if body.get("files") else {})}})
            if body.get("resume") is not False:
                self.wake(sid)
            return (204, None) if rest[0] == "command" else (200, {"data": {"id": ident, "sessionID": sid}})
        if rest == ["interrupt"]:
            if stop := self.runs.get(sid):
                stop.set()
            return 204, None
        if rest[0] in ("model", "agent"):
            self.emit(f"session.{rest[0]}.selected", sessionID=sid, **{rest[0]: body[rest[0]]})
            return 204, None
        if rest[0] == "message":
            found = state["messages"][sid]
            if len(rest) > 1:
                message = next((m for m in found if m["id"] == rest[1]), None)
                return (200, {"data": message}) if message else (404, {"message": "Message not found"})
            at = int(query.get("cursor") or 0)
            page = found[::-1][at:at + int(query.get("limit") or 50)]
            return 200, {"data": page, "cursor": {"next": str(at + len(page))} if at + len(page) < len(found) else {}}
        if rest[0] == "inbox":
            if len(rest) == 1:
                return 200, {"data": state["inbox"][sid]}
            with self.lock:  # looked up and taken out in one go, as the real one does: a run may be about to take it up
                if not any(item["id"] == rest[1] for item in self.state["inbox"][sid]):
                    return 404, {"message": "Inbox item not found"}
                if method == "PATCH" and next(item for item in self.state["inbox"][sid] if item["id"] == rest[1])["delivery"] == body["delivery"] == "steer":
                    return 409, {"message": f"Pending input cannot change to steer: {rest[1]}"}
                if method == "DELETE":
                    self.emit("session.inbox.cancelled", sessionID=sid, inboxID=rest[1])
                else:
                    self.emit("session.inbox.delivery.changed", sessionID=sid, inboxID=rest[1], delivery=body["delivery"])
                    if body["delivery"] == "steer":
                        self.wake(sid)
                return 204, None
        if rest[0] in ("permission", "form"):
            if len(rest) == 1:
                return 200, {"data": [ask for kind, ask, *_ in self.asked.values() if kind == rest[0] and ask["sessionID"] == sid]}
            if (asked := self.asked.pop(rest[1], None)) is None:
                return 404, {"message": "Already answered"}
            about = {"sessionID": sid}
            if rest[0] == "permission":
                self.emit("permission.replied", **about, requestID=rest[1], reply=body["decision"])
            elif method == "DELETE":
                self.emit("form.cancelled", **about, id=rest[1])
            else:
                self.emit("form.replied", **about, id=rest[1], answer=body["answer"])
            body = body or {}
            if body.get("decision") == "always":
                self.always.add(asked[1]["action"])
            if body.get("decision") == "reject" and body.get("message"):
                self.refused[asked[1]["source"]["id"]] = body["message"]
            elif body.get("decision") == "reject":  # that ends the turn
                asked[3].set()
                return 204, None
            asked[2].set()
            return 204, None
        return 404, {"message": f"Nothing recorded for {method} session/{'/'.join(rest)}"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def do_GET(self):
        url = urlsplit(self.path)
        length = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        if self.headers.get("authorization") != "Basic " + base64.b64encode(f"opencode:{self.server.password}".encode()).decode():
            return self.reply(401, {"message": "Unauthorized"})
        if url.path == "/api/event":
            return self.events([value for key, value in parse_qsl(url.query) if key == "types"])
        app, what = self.server.app, f"{self.command} {url.path} {json.dumps(body)}"
        app.note(f"hears {what}")
        while app.held(what) and not self.hung_up(url.path):
            time.sleep(0.02)
        if self.hung_up(url.path):
            return app.note(f"drops {what}")
        if app.cut(what):
            self.close_connection = True
            return app.note(f"cuts {what}")
        answer = app.answer(self.command, url.path, dict(parse_qsl(url.query)), body)
        app.note(f"answers {what}")
        self.reply(*answer)

    def hung_up(self, path):
        """Whether the client gave up a "/" command whose shell line still ran: the real one ends that line, and no turn comes."""
        return path.endswith("/command") and bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)

    do_POST = do_PATCH = do_PUT = do_DELETE = do_GET

    def reply(self, status, body):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        if body is not None:
            self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def events(self, types):
        self.close_connection = True
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        mine = [{"id": fresh("evt"), "type": "server.connected", "data": {}}]
        self.server.app.listeners.append(mine)
        try:
            while True:
                while mine:
                    event = mine.pop(0)
                    while self.server.app.held(f"event {event['type']} {json.dumps(event['data'])}"):
                        time.sleep(0.02)
                    if not types or event["type"] in types:
                        self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
                        self.wfile.flush()
                time.sleep(0.005)
        except OSError:
            self.server.app.listeners.remove(mine)


class Listening(ThreadingHTTPServer):
    daemon_threads = True
    #: How many may wait to be let in: the real server holds a hundred and more. Python's own 5 turns the sixth away, and
    #: Fire asks six things at once for a new chat.
    request_queue_size = 128
    #: Python's own looks its address's name up before it listens. Where that lookup is slow, Fire gives the server up first;
    #: nothing here reads the name.
    server_bind = socketserver.TCPServer.server_bind


def serve(args, recording, home, cwd):
    port = int(args[args.index("--port") + 1]) if "--port" in args else 0
    server = Listening(("127.0.0.1", port), Handler)
    server.app, server.password = Server(recording, home, cwd), os.environ.get("OPENCODE_PASSWORD") or secrets.token_urlsafe(32)
    url = f"http://127.0.0.1:{server.server_address[1]}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if os.environ.get("FIRE_CHATS_START"):
        threading.Thread(target=server.app.tell_of_started, daemon=True).start()
    if "--stdio" in args:
        print(json.dumps({"url": url}), flush=True)
        sys.stdin.read()
        os._exit(0)
    note = Path(os.environ.get("XDG_STATE_HOME") or Path(home, ".local", "state"), "opencode", "service.json")
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(json.dumps({"id": secrets.token_hex(8), "version": recording["version"], "url": url, "pid": os.getpid(), "password": server.password}))
    signal.pause()


def over_acp(recording, home):
    """Its ACP plays an old chat back as it is by now: the recorded replay's turns, those this chat had."""
    turns = {}
    for step in recording["load"]:
        update = step.get("update") or {}
        if update.get("sessionUpdate") == "user_message_chunk":
            turn = turns[update["content"]["text"]] = []
        if update.get("sessionUpdate") not in (None, "available_commands_update"):
            turn.append(step)
    try:
        said = json.loads(Path(home, ".recorded-opencode.json").read_text(encoding="utf-8"))["messages"].get(recording["session"]) or []
    except (OSError, ValueError):
        return recording
    played = []
    for message in said:
        if message["type"] == "user":
            played += turns.get(message["text"]) or [{"update": {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": message["text"]}}}]
        elif message["type"] == "assistant" and played and played[-1]["update"]["sessionUpdate"] == "user_message_chunk":
            played += [{"update": {"sessionUpdate": "agent_thought_chunk" if part["type"] == "reasoning" else "agent_message_chunk",
                                   "content": {"type": "text", "text": part["text"]}}} for part in message["content"] if part["type"] != "tool"]
    return {**recording, "load": [*played, *(step for step in recording["load"] if "update" not in step)]}


if __name__ == "__main__":
    HOME, CWD = os.environ["HOME"], os.environ["RECORDED_OPENCODE_CWD"]
    if sys.argv[1:2] == ["serve"]:
        serve(sys.argv[2:], json.loads(Path(os.environ["RECORDED_OPENCODE"]).read_text(encoding="utf-8")), HOME, CWD)
    here = Path(__file__).resolve().parent
    script = Path(HOME, ".recorded-acp-script.json")
    script.write_text(json.dumps(over_acp(json.loads((here.parent / "recordings" / "acp" / "opencode.json").read_text(encoding="utf-8")), HOME)))
    os.environ.update(RECORDED_ACP=str(script), RECORDED_ACP_CWD=CWD,
                      RECORDED_ACP_LOG=str(Path(HOME, ".recorded-acp.jsonl")))
    os.execv(sys.executable, [sys.executable, str(here / "recorded_acp.py"), *sys.argv[1:]])
