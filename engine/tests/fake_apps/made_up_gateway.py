"""A made-up ``hermes`` with a gateway of its own, for the gate: the commands Fire starts, Hermes' socket and its store, with
the turns a real Hermes had (recordings/hermes-gateway.json, made by gateway_tap.py).

    made_up_gateway.py [-p <profile>] gateway attach --json [--start|--recover]     Hermes' answer, and its gateway when asked
    made_up_gateway.py serve                                                        that gateway (started by the line above)
    made_up_gateway.py acp                                                          its ACP, played from recordings/acp

It keeps what Fire relies on: a message is taken once by its id, those that wait together run as one turn, a stop holds
the queue, every event has a number to go on from, a change needs the chat's current revision, and all of it survives the
gateway being killed. A turn nobody recorded fails, and says so. ``MADE_UP_GATEWAY`` names the recording.
"""
import asyncio
import base64
import json
import os
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import uuid
from pathlib import Path

import refused
import runs_on  # noqa: E402

HOME = Path(os.environ["HERMES_HOME"])
STATE = HOME / "gateway_state.json"
PROTOCOL = "hermes-gateway-v1"
COLUMNS = ("id TEXT PRIMARY KEY, source TEXT, created_source TEXT, user_id TEXT, title TEXT, cwd TEXT, model TEXT, model_config TEXT, "
           "message_count INTEGER DEFAULT 0, started_at REAL, last_activity_at REAL, ended_at REAL, end_reason TEXT, "
           "parent_session_id TEXT, archived INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0")
NOBODY_S = 60  # how long it runs with no one connected (Hermes: ten minutes)


def running():
    """What the gateway of this home wrote about itself, while its process is there."""
    try:
        state = json.loads(STATE.read_text(encoding="utf-8"))
        os.kill(state["pid"], 0)
        with socket.create_connection(("127.0.0.1", state["port"]), 1):
            return state
    except (OSError, ValueError, KeyError):
        return None


def attach(flags):
    state = running()
    if state is None and {"--start", "--recover"} & set(flags):
        HOME.mkdir(parents=True, exist_ok=True)
        subprocess.Popen([sys.executable, __file__, "serve", "--quiet", "--idle-exit"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=open(HOME / "gateway.log", "a"), start_new_session=True)
        for _ in range(200):
            time.sleep(0.05)
            if state := running():
                break
    if state is None:
        return print(json.dumps({"state": "absent", "reason_code": "not_running", "protocol": PROTOCOL}))
    ticket = uuid.uuid4().hex
    print(json.dumps({"state": "ready", "reason_code": None, "protocol": PROTOCOL, "protocols": [PROTOCOL, f"hermes-gateway-ticket.{ticket}"],
                      "ticket": ticket, "url": f"ws://127.0.0.1:{state['port']}/api/ws",
                      "endpoint": {"api_origin": f"http://127.0.0.1:{state['port']}", "instance_id": state["instance"], "profile_id": str(HOME)}}))


def filled(value, names):
    if isinstance(value, str):
        for name, words in names.items():
            value = value.replace("{" + name + "}", words)
        return value
    if isinstance(value, list):
        return [filled(item, names) for item in value]
    if isinstance(value, dict):
        return {key: filled(item, names) for key, item in value.items()}
    return value


def held(frame):
    """Whether a test holds this message back by now, before it is taken in: what comes after it on the same line waits
    behind it."""
    try:
        return any(word in frame for word in json.loads((HOME / "held").read_text(encoding="utf-8")))
    except OSError:
        return False


class Refused(Exception):
    pass


class Store:
    """``state.db``: the columns Hermes has that Fire reads, and beside them the whole of a chat for this gateway."""

    def __init__(self):
        self.db = sqlite3.connect(HOME / "state.db", timeout=10, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute(f"CREATE TABLE IF NOT EXISTS sessions ({COLUMNS})")
        self.db.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS made_up (id TEXT PRIMARY KEY, chat TEXT)")

    def row(self, ident, **values):
        self.db.execute("INSERT OR IGNORE INTO sessions (id, started_at) VALUES (?, ?)", (ident, time.time()))
        self.db.execute(f"UPDATE sessions SET {', '.join(f'{key} = ?' for key in values)} WHERE id = ?", (*values.values(), ident))

    def message(self, ident, role, content):
        self.db.execute("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)", (ident, role, content, time.time()))


class Chat:
    def __init__(self, gateway, ident, kept):
        self.gateway, self.id, self.kept = gateway, ident, kept
        self.epoch, self.seq, self.events = uuid.uuid4().hex, 0, []
        self.viewers, self.prompts, self.waiting, self.turn = set(), {}, {}, None
        self.notes, self.helped = {}, None  # a turn nobody asked for: its line for the user, and the helper it is about

    def save(self):
        kept = self.kept
        self.gateway.store.db.execute("INSERT OR REPLACE INTO made_up VALUES (?, ?)", (self.id, json.dumps(kept)))
        self.gateway.store.row(self.id, source=kept["source"], created_source=kept["source"], title=kept["title"], cwd=kept["cwd"],
                               model=kept["info"]["model"], message_count=len(kept["rows"]), last_activity_at=time.time(),
                               archived=int(kept["archived"]))

    def snapshot(self, whole):
        rows = self.kept["rows"] if whole else []
        return {"session_id": self.id, "stored_session_id": self.id, "messages": rows, "message_count": len(self.kept["rows"]),
                **({} if whole else {"messages_omitted": True}), "running": self.turn is not None, "authority_epoch": 1,
                "replay_epoch": self.epoch, "last_sequence": self.seq, **self.fences(), "pending": self.pending(),
                "queue_held": self.kept["held"], "prompts": [asked for asked, _ in self.prompts.values()], "info": self.info()}

    def fences(self):
        return {"revision": self.kept["revision"], "execution_generation": self.kept["generation"]}

    def info(self):
        return {**self.kept["info"], "title": self.kept["title"], "archived": self.kept["archived"], "cwd": self.kept["cwd"], "source": self.kept["source"]}

    def pending(self):
        return [dict(row) for row in self.kept["pending"]]

    def say(self, kind, payload, number=None):
        """An event, numbered and kept, to everyone who follows the chat."""
        self.seq += 1
        if usage := payload.get("usage"):
            self.kept["usage"] = usage
        number = number or (self.turn or {}).get("number")
        event = {"type": kind, "session_id": self.id, "payload": payload, "replay_epoch": self.epoch, "seq": self.seq,
                 **({"admission_id": number, "execution_generation": self.kept["generation"], "authority_epoch": 1} if number else {})}
        self.events.append(event)
        for viewer in list(self.viewers):
            viewer.tell(event)

    def queue(self):
        self.save()
        self.say("session.info", {"pending": self.pending(), "queue_held": self.kept["held"], "running": self.turn is not None, **self.fences()})

    # ── the queue and its turns ──

    def take(self, number):
        found = next((row for row in self.kept["pending"] if row["admission_id"] == number), None)
        if found is None:
            raise Refused("not_found")
        if found["status"] != "queued":
            raise Refused("admission_started")
        self.kept["pending"].remove(found)
        self.kept["taken"][found["input_id"]] = number
        return found

    def receipt(self, number, status="queued", outcome=None):
        return {"admission_id": number, "ref": {"profile_id": str(HOME), "session_id": self.id}, "status": status, "outcome": outcome,
                "authority_epoch": 1, "execution_generation": None}

    def submit(self, text, ident, note=None):
        if number := self.kept["taken"].get(ident):
            return self.receipt(number)
        if any(row["status"] == "unknown" for row in self.kept["pending"]):
            raise Refused("unknown_execution")
        number = self.kept["taken"][ident] = uuid.uuid4().hex
        self.kept["pending"].append({"admission_id": number, "input_id": ident, "text": text, "status": "queued", "steering": False,
                                     "automation": note is not None, "display_kind": None, "execution_generation": None})
        self.notes[number] = note
        self.queue()
        self.next()
        return self.receipt(number)

    def next(self):
        together = [row for row in self.kept["pending"] if row["status"] == "queued"]
        if self.turn is None and together and not self.kept["held"]:
            self.kept["generation"] += 1
            for row in together:
                row.update(status="started", execution_generation=self.kept["generation"])
            self.turn = {"number": together[0]["admission_id"], "steered": None, "stop": asyncio.Event()}
            self.turn["task"] = self.gateway.spawn(self.play(together))

    async def play(self, together):
        turn, words = self.turn, "\n\n".join(row["text"] for row in together)
        script = self.gateway.script["turns"]
        found = script.get(words.split(" ")[0]) or (script["Hello"] if not words.startswith("WAVE2_") else None)
        name = uuid.uuid4().hex[:12]
        names = {"turn": name, "cwd": self.kept["cwd"], "home": os.environ.get("HOME", "")}
        first = not self.kept["rows"]
        self.runs(runs_on.asked(words) or {})
        self.kept["title"] = self.kept["title"] or self.gateway.free_title(words)
        self.gateway.working(1)
        note = self.notes.pop(turn["number"], None)
        shown = {"display_kind": "async_delegation_complete", "display_text": note} if note else {}
        self.say("message.start", {"turn_id": name, "text": words, **shown})
        self.queue()
        self.kept["rows"].append({"role": "user", "content": words, "message_id": turn["number"], "row_id": len(self.kept["rows"]) + 1,
                                  **({"display_kind": shown["display_kind"], "display_metadata": {"display_text": note}} if note else {})})
        self.gateway.store.message(self.id, "user", words)
        end = {"outcome": "failed", "error": f"No turn was recorded for {words[:40]!r}"}
        rows = []
        if refused.ASKED in words:  # as Hermes ends one: its sentence is the text, and the reason is a code
            end = {"outcome": "failed", "text": f"Error: {refused.SAYS}", "failure_reason": "billing"}
        elif found:
            end, rows = await self.steps(found["steps"], names), found["rows"]
            if turn["steered"] and end["outcome"] == "completed":
                end, rows = await self.steps(found["steered"]["steps"], names), found["steered"]["rows"]
        for row in filled(rows, {**names, "steer": turn["steered"] or ""}):
            self.kept["rows"].append({**row, "row_id": len(self.kept["rows"]) + 1})
        self.gateway.store.message(self.id, "assistant", end.get("text") or "")
        self.kept["pending"] = [row for row in self.kept["pending"] if row["status"] != "started"]
        for prompt in list(self.prompts):
            self.settle(prompt, None)
        self.say("message.complete", {"content": end.get("text"), **end, "admission_id": turn["number"]})
        self.turn = None
        self.gateway.working(-1)
        self.queue()
        self.gateway.changed(self.id, tree=first)
        self.next()
        if self.helped:
            goal, self.helped = self.helped, None
            self.submit(f"[ASYNC DELEGATION BATCH COMPLETE]\n{goal}", json.dumps(["async_delegation", name, ""]), f"Subagent Task Completed: {goal}")

    def runs(self, chosen):
        """Another model or setting, chosen in Hermes itself: it tells everyone who follows the chat."""
        if not chosen:
            return
        info = self.kept["info"]
        if "model" in chosen:
            info["provider"], _, info["model"] = chosen["model"].rpartition(":")
        info.update({name: chosen[key] for key, name in (("effort", "reasoning_effort"), ("mode", "edit_approval_policy")) if key in chosen})
        self.save()
        self.say("session.info", {**self.info(), **self.fences()})

    async def steps(self, steps, names):
        """Play them; the last says how the turn ended. A stop goes to what was recorded after one, or ends it here."""
        said, stop = "", self.turn["stop"]
        for at, step in enumerate(steps):
            if "pause" in step or "wait" in step:
                try:
                    await asyncio.wait_for(stop.wait(), step.get("pause", 120))
                except TimeoutError:
                    if "wait" in step:
                        return {"text": said, "outcome": "failed", "error": "Nobody stopped the turn."}
            if stop.is_set() and not any("wait" in earlier for earlier in steps[:at + 1]):
                return {"text": said.strip(), "outcome": "cancelled"}
            if "end" in step:
                return filled(step["end"], names)
            if "event" not in step:
                continue
            kind, payload = step["event"], filled(step["payload"], names)
            if kind == "message.delta":
                said += payload["text"]
            if kind.startswith("subagent."):
                self.helper(kind, payload)
            if kind in ("approval.request", "clarify.request"):
                if await self.asks(kind, payload) == "deny" and not stop.is_set():
                    return {"text": said, "outcome": "failed", "error": "Only the allowed way was recorded."}
            else:
                self.say(kind, payload)
                await asyncio.sleep(0.005)
        raise ValueError("a recorded turn without an end")

    async def asks(self, kind, payload):
        if (hurry := HOME / "waits").exists():  # what a test set, as Hermes' settings do
            payload = {**payload, "timeout_s": float(hurry.read_text())}
        payload = {**payload, "execution_generation": self.kept["generation"], "created_at": time.time(), "deadline_at": time.time() + payload["timeout_s"]}
        answered = asyncio.get_running_loop().create_future()
        self.prompts[payload["prompt_id"]] = payload, answered
        self.say(kind, payload)
        stop = asyncio.ensure_future(self.turn["stop"].wait())
        await asyncio.wait({answered, stop}, return_when=asyncio.FIRST_COMPLETED, timeout=payload["timeout_s"])
        stop.cancel()
        self.settle(payload["prompt_id"], "deny")
        return answered.result()

    def settle(self, prompt, answer):
        asked, answered = self.prompts.pop(prompt, (None, None))
        if asked:
            self.say(f"{asked['kind']}.settled", {"prompt_id": prompt, "execution_generation": asked["execution_generation"]})
            if not answered.done():
                answered.set_result(answer)
        return asked

    def helper(self, kind, payload):
        store, child = self.gateway.store, payload["child_session_id"]
        if kind == "subagent.start":
            store.row(child, source="subagent", title=None, parent_session_id=self.id, model=payload["model"],
                      model_config=json.dumps({"_subagent_id": payload["subagent_id"]}), last_activity_at=time.time())
            store.message(child, "user", payload["goal"])
        elif kind == "subagent.complete":
            store.message(child, "assistant", payload["summary"])
            store.row(child, ended_at=time.time(), message_count=2)
            asyncio.get_running_loop().call_later(1, lambda: store.row(child, title=f"Subagent: {payload['goal']}"))  # Hermes can be late
            self.helped = payload["goal"]


class Viewer:
    """One connection."""

    def __init__(self, socket):
        self.out = asyncio.Queue()
        self.socket = socket

    def tell(self, event):
        self.out.put_nowait({"jsonrpc": "2.0", "method": "event", "params": event})

    async def write(self):
        while True:
            await self.socket.send(json.dumps(await self.out.get()))


class Gateway:
    def __init__(self):
        self.script = json.loads(Path(os.environ["MADE_UP_GATEWAY"]).read_text(encoding="utf-8"))
        self.store, self.chats, self.viewers, self.tasks = Store(), {}, set(), set()
        self.created, self.instance, self.work = {}, uuid.uuid4().hex, 0
        for ident, kept in self.store.db.execute("SELECT id, chat FROM made_up").fetchall():
            kept = json.loads(kept)
            for row in kept["pending"]:  # it was killed in the middle of them
                row["status"] = "unknown" if row["status"] == "started" else row["status"]
            self.chats[ident] = Chat(self, ident, kept)
        self.adopt_acp()

    def spawn(self, work):
        task = asyncio.ensure_future(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    def adopt_acp(self):
        """The chat its ACP had: what Fire said there, with the rows a real Hermes keeps of those turns."""
        script, log = json.loads(Path(os.environ["RECORDED_ACP"]).read_text(encoding="utf-8")), Path(os.environ["RECORDED_ACP_LOG"])
        heard = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []
        said = [next(block["text"] for block in message["params"]["prompt"] if block["type"] == "text")
                for message in heard if message.get("method") == "session/prompt"]
        if not said or script["session"] in self.chats:
            return
        folder = next(message["params"]["cwd"] for message in heard if message.get("method") == "session/new")
        chat = self.chats[script["session"]] = Chat(self, script["session"], self.kept({"source": "acp", "cwd": folder}))
        for words in said:
            chat.kept["title"] = chat.kept["title"] or self.free_title(words)
            turn = self.script["turns"].get(words.split(" ")[0]) or self.script["turns"]["Hello"]
            chat.kept["rows"] += [{"role": "user", "content": words}, *filled(turn["rows"], {"turn": uuid.uuid4().hex[:12], "cwd": folder})]
        for number, row in enumerate(chat.kept["rows"], 1):
            row["row_id"] = number
        chat.save()

    def kept(self, asked):
        tools, editor = asked.get("toolsets"), asked.get("editor") or {}
        if any(name.startswith("mcp-editor_") for name in tools or ()):
            raise Refused("invalid_params")
        info = {**self.script["info"], "edit_approval_policy": editor.get("edit_approval_policy") or "ask", "reasoning_effort": ""}
        info["enabled_toolsets"] = sorted(tools or set(info["enabled_toolsets"]) - {"clarify"})
        return {**self.served({"info": info}, editor.get("mcp_servers") or []), "source": asked["source"], "cwd": asked["cwd"], "title": None, "archived": False, "held": False, "revision": 0, "generation": 0,
                "rows": [], "pending": [], "taken": {}}

    @staticmethod
    def served(kept, servers):
        """The chat with an editor's servers: Hermes names each among its tools, and keeps a print of how they are started."""
        own = [name for name in kept["info"]["enabled_toolsets"] if not name.startswith("mcp-editor_")]
        names = [f"mcp-editor_{row['name']}_{uuid.uuid4().hex[:8]}" for row in servers]
        return {**kept, "servers": json.dumps(servers, sort_keys=True), "info": {**kept["info"], "enabled_toolsets": sorted([*own, *names])}}

    def free_title(self, words):
        title, number = words[:60], 1
        while self.taken(title):
            number += 1
            title = f"{words[:60]} #{number}"
        return title

    def taken(self, title, but=None):
        return self.store.db.execute("SELECT 1 FROM sessions WHERE title = ? AND id IS NOT ?", (title, but)).fetchone() is not None

    def changed(self, ident, tree=True):
        for viewer in self.viewers:
            viewer.tell({"type": "sessions.changed", "session_id": "", "payload": {"profiles": ["default"], "changes": [
                {"profile": "default", "full_refresh": False, "tree_changed": tree, "session_ids": [ident]}]}})

    def working(self, more):
        self.work += more
        state = {"pid": os.getpid(), "port": self.port, "instance": self.instance, "argv": sys.argv, "platforms": {}, "active_agents": self.work,
                 "gateway_state": "running"}
        fresh = STATE.with_suffix(".new")
        fresh.write_text(json.dumps(state), encoding="utf-8")
        fresh.replace(STATE)

    # ── what Fire, or another program, asks ──

    def answer(self, viewer, method, asked):
        name = "do_" + method.replace(".", "_")
        if not hasattr(self, name):
            raise Refused("unsupported_command" if method == "slash.exec" else "method_not_found")
        if "session_id" in asked and method != "session.transcript":
            if (chat := self.chats.get(asked["session_id"])) is None:
                raise Refused("not_found")
            return getattr(self, name)(viewer, chat, asked)
        return getattr(self, name)(viewer, asked)

    def do_client_capabilities(self, viewer, asked):
        return self.script["capabilities"]

    def do_runtime_describe(self, viewer, asked):
        return {**self.script["describe"], "instance_id": self.instance, "profile_id": str(HOME)}

    def do_session_create(self, viewer, asked):
        ident = self.created.setdefault(asked["request_id"], "local-" + uuid.uuid4().hex * 2)
        if ident not in self.chats:
            self.chats[ident] = Chat(self, ident, self.kept(asked))
            self.chats[ident].save()
        self.chats[ident].viewers.add(viewer)
        return self.chats[ident].snapshot(True)

    def do_session_resume(self, viewer, chat, asked):
        if servers := (asked.get("editor") or {}).get("mcp_servers"):
            if chat.kept["source"] != "acp":
                raise Refused("invalid_params")
            if json.dumps(servers, sort_keys=True) != chat.kept.get("servers"):
                raise Refused("acp_mcp_policy_conflict")
        chat.viewers.add(viewer)
        return chat.snapshot(not asked.get("omit_messages"))

    def do_session_events_since(self, viewer, chat, asked):
        known = asked.get("replay_epoch") == chat.epoch
        events = [event for event in chat.events if event["seq"] > asked["last_sequence"]] if known else []
        return {"events": events, "last_sequence": chat.seq, "replay_epoch": chat.epoch, "truncated": not known, "snapshot_required": not known}

    def do_session_info(self, viewer, chat, asked):
        return chat.info()

    def do_session_context_breakdown(self, viewer, chat, asked):
        said = {"context_used": 0, "context_max": 128000, **chat.kept.get("usage", {})}
        return {"model": "fake-1", "categories": [{"id": "conversation", "label": "Conversation", "tokens": said["context_used"]}], **said}

    def do_session_mutate(self, viewer, chat, asked):
        kept, operation, payload = chat.kept, asked["operation"], asked["payload"]
        for fence, reason in (("revision", "revision_conflict"), ("generation", "stale_generation")):
            if asked[f"expected_{fence}"] != kept[fence]:
                raise Refused(reason)
        if operation == "rename":
            if self.taken(payload["title"], chat.id):
                raise RuntimeError("two chats with one title")  # Hermes says "internal error"
            kept["title"] = payload["title"]
        elif operation == "archive":
            kept["archived"] = payload["archived"]
        elif operation == "model":
            kept["info"].update(payload)
        elif operation == "reasoning":
            kept["info"]["reasoning_effort"] = payload["effort"] or ""
        elif operation == "edit_policy":
            kept["info"]["edit_approval_policy"] = payload["policy"]
        elif operation == "editor_mcp":
            if chat.turn is not None:
                raise Refused("session_busy")
            kept.update(self.served(kept, payload["mcp_servers"]))
        else:
            raise Refused("unsupported_operation")
        kept["revision"] += 1
        chat.save()
        chat.say("session.updated", {"session_id": chat.id, "operation": operation, **chat.fences()})
        chat.say("session.info", {**chat.info(), **chat.fences()})
        self.changed(chat.id)
        return {"session_id": chat.id, "operation": operation, **chat.fences(), **({} if operation == "editor_mcp" else payload)}

    def do_session_interrupt(self, viewer, chat, asked):
        if chat.turn is None:
            raise Refused("not_running")
        if asked["execution_generation"] != chat.kept["generation"]:
            raise Refused("stale_generation")
        if asked.get("hold_queue") and any(row["status"] == "queued" for row in chat.kept["pending"]):
            chat.kept["held"] = True
            chat.queue()
        chat.turn["stop"].set()
        return {"execution_state": "running", **chat.fences()}

    def do_session_steer(self, viewer, chat, asked):
        if chat.turn is None or asked["execution_generation"] != chat.kept["generation"]:
            raise Refused("stale_generation")
        chat.turn["steered"] = asked["text"]
        return {"status": "queued", "text": asked["text"], **chat.fences()}

    def do_session_transcript(self, viewer, asked):
        ident = asked["session_id"]
        if helper := asked.get("subagent_id"):
            found = self.store.db.execute("SELECT id FROM sessions WHERE parent_session_id = ? AND model_config LIKE ?", (ident, f'%"{helper}"%')).fetchone()
            ident = found and found[0]
        rows = self.store.db.execute("SELECT id, role, content, timestamp FROM messages WHERE session_id = ? AND id > ? ORDER BY id",
                                     (ident, int(asked.get("cursor") or 0))).fetchall()
        return {"session_id": asked["session_id"], "next_cursor": str(rows[-1][0]) if rows else asked.get("cursor"), "rows": [
            {"row_id": row, "role": role, "text": text, "timestamp": at, "row_kind": "message"} for row, role, text, at in rows]}

    def do_prompt_submit(self, viewer, chat, asked):
        return chat.submit(asked["text"], asked["submission_id"])

    def do_prompt_cancel(self, viewer, chat, asked):
        chat.take(asked["admission_id"])
        chat.queue()
        chat.say("message.complete", {"text": "", "admission_id": asked["admission_id"], "outcome": "cancelled"}, asked["admission_id"])
        return chat.receipt(asked["admission_id"], "terminal", "cancelled")

    def do_prompt_replace_queued(self, viewer, chat, asked):
        chat.take(asked["admission_id"])
        receipt = chat.submit(asked["text"], asked["submission_id"])
        chat.say("message.complete", {"text": "", "admission_id": asked["admission_id"], "outcome": "cancelled"}, asked["admission_id"])
        return receipt

    def do_prompt_resume_queue(self, viewer, chat, asked):
        chat.kept["held"] = False
        chat.queue()
        chat.next()
        return {"execution_state": "idle", **chat.fences()}

    def do_prompt_receipt(self, viewer, chat, asked):
        raise Refused("not_found")

    def do_prompt_resolve_unknown(self, viewer, chat, asked):
        chat.kept["pending"] = [row for row in chat.kept["pending"] if (row["admission_id"], row["status"]) != (asked["admission_id"], "unknown")]
        chat.queue()
        chat.next()
        return chat.receipt(asked["admission_id"], "terminal", "interrupted")

    def respond(self, viewer, chat, asked):
        if asked["prompt_id"] not in chat.prompts:
            raise Refused("prompt_settled")
        chat.settle(asked["prompt_id"], asked.get("choice") or asked.get("answer"))
        return {"status": "resolved", "prompt_id": asked["prompt_id"]}

    do_approval_respond = do_clarify_respond = respond

    def do_config_set(self, viewer, chat, asked):
        return {"key": asked["key"], "value": asked["value"], "scope": "session"}

    def do_config_get(self, viewer, chat, asked):
        return self.script["tier"]

    def do_model_options(self, viewer, chat, asked):
        return self.script["models"]

    def do_image_attach_bytes(self, viewer, chat, asked):
        path = HOME / "images" / f"{uuid.uuid4().hex}-{asked['filename']}"
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(base64.b64decode(asked["content_base64"]))
        return {"path": str(path)}

    async def serve(self, socket):
        viewer = Viewer(socket)
        self.viewers.add(viewer)
        writing = asyncio.create_task(viewer.write())
        try:
            async for frame in socket:
                while held(frame):
                    await asyncio.sleep(0.02)
                message = json.loads(frame)
                answer = {"jsonrpc": "2.0", "id": message["id"]}
                try:
                    answer["result"] = self.answer(viewer, message["method"], message["params"])
                except Refused as exc:
                    answer["error"] = {"code": 4001, "message": str(exc), "data": {"reason": str(exc)}}
                except RuntimeError:
                    answer["error"] = {"code": -32603, "message": "internal error"}
                viewer.out.put_nowait(answer)
        finally:
            writing.cancel()
            self.viewers.discard(viewer)
            for chat in self.chats.values():
                chat.viewers.discard(viewer)

    async def main(self):
        import websockets

        async with websockets.serve(self.serve, "127.0.0.1", 0, subprotocols=[PROTOCOL], max_size=64 << 20, ping_interval=None) as server:
            self.port = server.sockets[0].getsockname()[1]
            asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, os._exit, 0)
            self.working(0)
            alone = 0
            while alone < NOBODY_S:
                await asyncio.sleep(1)
                alone = 0 if self.viewers else alone + 1


if __name__ == "__main__":
    arguments = sys.argv[1:]
    if arguments[:1] == ["-p"]:
        arguments = arguments[2:]
    if arguments[:2] == ["gateway", "attach"]:
        attach(arguments[2:])
    elif arguments[:1] == ["serve"]:
        asyncio.run(Gateway().main())
    else:
        player = Path(__file__).with_name("recorded_acp.py")
        os.execv(sys.executable, [sys.executable, str(player), *arguments])
