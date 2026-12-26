"""A row of the ACP table earns ``"verified": true`` here: the real program, through the engine's API exactly as the page
uses it. Each step is recorded; the first that fails ends the run and says why.

found → signed in → connected → new chat → a message → a streamed reply → a second turn in the same chat → a second new
chat → a model switch (when the app offers more than one) → a mode switch (when it offers modes) → stop mid-reply (and the chat answers again) → the engine
restarts and the chats are still there, with their turns.

It runs a throwaway engine (``python -m fire_engine``) on its own port, its own Fire folder and its own Fire folder
(the agent starts there, never in the home folder), with no Orca, no voice warm-up and nothing opened on screen. Only the
agent under test is connected; one agent program runs at a time. It sends five or six one-line messages to the real
app, on the account it is signed into, and leaves those chats in the app's own store.

Opt in, one agent at a time (it is skipped otherwise, and when the program isn't installed)::

    FIRE_LIVE_ACP=cursor .venv/bin/python -m pytest engine/tests/live/test_acp_live.py -s
    .venv/bin/python engine/tests/live/test_acp_live.py cursor        # the same, printing each step as JSON

``FIRE_LIVE_MODEL=<id>`` chooses that model in each new chat first (its model chip), for an app whose own default
the account refuses. Variables the app itself reads pass through to it (OpenCode: ``OPENCODE_CONFIG_CONTENT`` to keep
a local default model from loading on this machine). A model switch some apps keep as their own default (Cursor does,
as its own /model does): the check switches back to the first model before it moves on.

Not run: the sign-in step itself (it opens a browser or a terminal). A signed-out app stops at "signed in" and says so.
"""

from __future__ import annotations

import json
import os
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import httpx

HERE = Path(__file__).resolve()
ENGINE = HERE.parents[2]
ROOT = ENGINE.parent
PYTHON = ROOT / ".venv" / "bin" / "python"
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

#: One-line messages: short replies, so a check costs the account almost nothing.
FIRST, SECOND, AGAIN = "Reply with the single word: pong", "Reply with the single word: ping", "Reply with the single word: done"
STREAM = "Count from 1 to 40, one number per line, with nothing else."
LONG = "Count from 1 to 300, one number per line, with nothing else."
REPLY_S, START_S, CONNECT_S = 240.0, 90.0, 90.0
#: A model to choose in each new chat before its first message (the chat's model chip), for an app whose own default
#: model this account can't use; unset: the app's own default.
MODEL = (os.environ.get("FIRE_LIVE_MODEL") or "").strip() or None
#: One of the app's own agents to run the check on (a Hermes profile): its new chats start on that profile's row in the
#: panel (its +, ``<app>~group/<id>``), as a person starts one; unset: the tree's start (the Fire folder).
WORKSPACE = (os.environ.get("FIRE_LIVE_WORKSPACE") or "").strip() or None


class Step(Exception):
    """A step that did not pass: its name and why, in words."""


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Engine:
    """A throwaway engine: its own port, Fire folder, state and Fire folder; started and restarted on the same ones."""

    def __init__(self, agent: str) -> None:
        self.agent = agent
        # A short folder: a bridge's unix socket path must stay under 104 bytes.
        self.folder = Path(tempfile.mkdtemp(prefix="acp-live-", dir="/tmp"))
        os.chmod(self.folder, 0o700)
        self.state = self.folder / "engine-state"
        self.fire = self.folder / "Fire"
        for path in (self.state, self.fire):
            path.mkdir()
        self.port = _free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.log = self.folder / "engine.log"
        self.proc: subprocess.Popen | None = None
        self.http = httpx.Client(base_url=self.base, timeout=60, headers={"Origin": self.base})

    def env(self) -> dict:
        nowhere = self.folder / "no-orca"
        env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_NO_OPEN": "1",
               "FIRE_STATE": str(self.state), "FIRE_DIR": str(self.folder),
               "FIRE_USER_FOLDER": str(self.fire), "FIRE_BOXES_ADOPT": "0",
               "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": "",
               # the row under test is shown although its flag isn't earned yet (fire_engine/acp_agents.py)
               "FIRE_ACP_TRY": self.agent}
        dist = ROOT / "apps" / "fire" / "dist"
        if (dist / "index.html").is_file():
            env["FIRE_WEB_DIST"] = str(dist)
        for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_LIBRARY", "FIRE_SESSION_SECRET"):
            env.pop(key, None)
        return env

    def start(self) -> None:
        sink = open(self.log, "ab")
        self.proc = subprocess.Popen([str(PYTHON), "-m", "fire_engine", "--door", f"fire={self.port}", "--no-warm"],
                                     cwd=ENGINE, stdout=sink, stderr=subprocess.STDOUT, env=self.env(),
                                     stdin=subprocess.DEVNULL, start_new_session=True)
        sink.close()
        deadline = time.monotonic() + 90
        while True:
            try:
                if self.http.get("/api/homes", timeout=5).status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            if self.proc.poll() is not None or time.monotonic() > deadline:
                raise Step(f"the engine did not come up (see {self.log})")
            time.sleep(0.4)

    def stop(self) -> None:
        if self.proc is None:
            return
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            self.proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            os.killpg(self.proc.pid, signal.SIGKILL)
            self.proc.wait()
        self.proc = None
        # The bridge and the agent run in the engine's process group; wait until the agent's process is gone.
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline and _agent_processes(self.folder):
            time.sleep(0.3)
        for pid in _agent_processes(self.folder):
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def close(self) -> None:
        self.stop()
        self.http.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    # ── the page's own calls ──

    def get(self, path: str, **params) -> dict:
        response = self.http.get(path, params=params or None)
        return response.json() if response.content else {}

    def post(self, path: str, body: dict | None = None, headers: dict | None = None) -> tuple[int, dict]:
        response = self.http.post(path, json=body or {}, headers=headers)
        try:
            return response.status_code, response.json()
        except ValueError:
            return response.status_code, {"text": response.text[:300]}

    def row(self, rescan: bool = False) -> dict | None:
        rows = self.http.get("/api/homes", headers={"x-fire-rescan": "1"} if rescan else None).json()["homes"]
        return next((row for row in rows if row["id"] == self.agent), None)


def _agent_processes(folder: Path) -> list[int]:
    """The bridges this engine started (their command names its folder) and their children."""
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True).stdout
    rows = [line.split(None, 2) for line in out.splitlines() if line.strip()]
    ours = {int(pid) for pid, _, command in (r for r in rows if len(r) == 3) if str(folder) in command}
    grew = True
    while grew:
        children = {int(pid) for pid, ppid, *_ in (r for r in rows if len(r) >= 2) if int(ppid) in ours}
        grew = not children <= ours
        ours |= children
    return sorted(ours)


class Events:
    """GET /api/events, as the page reads it: every frame, kept in order, read on a thread."""

    def __init__(self, engine: Engine) -> None:
        self.frames: queue.Queue = queue.Queue()
        self.seen: list[dict] = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._read, args=(engine.base,), daemon=True)
        self.thread.start()

    def _read(self, base: str) -> None:
        try:
            with httpx.Client(base_url=base, timeout=httpx.Timeout(10, read=None)) as client:
                with client.stream("GET", "/api/events") as response:
                    for line in response.iter_lines():
                        if self.stop.is_set():
                            return
                        if line.startswith("data:"):
                            try:
                                self.frames.put(json.loads(line[5:]))
                            except ValueError:
                                continue
        except httpx.HTTPError:
            return  # the engine stopped (a restart step) or the stream was closed: no more frames

    def next(self, timeout: float) -> dict | None:
        try:
            frame = self.frames.get(timeout=timeout)
        except queue.Empty:
            return None
        self.seen.append(frame)
        return frame

    def close(self) -> None:
        self.stop.set()


def _text(item: dict) -> str:
    for key in ("text", "content", "markdown"):
        if isinstance(item.get(key), str):
            return item[key]
    return ""


#: Providers that run on this machine: a switch to one would load a model here (the machine has other work to do).
LOCAL = ("omlx/", "ollama/", "lmstudio/", "lm-studio/", "local/", "mlx/", "llama.cpp/")


def _other_model(models: list[str], current: str | None) -> str | None:
    """The model to switch to: never one that runs on this machine; the current one's provider first (its account
    already answers), then the small fast ones (the switch's one-line turn should cost the least it can)."""
    small = ("mini", "flash", "haiku", "lite", "small", "nano", "free")
    base = lambda m: m.split("[", 1)[0].lower()  # noqa: E731  (Cursor's ids carry their options: name[fast=true,…])
    def provider(model: str) -> str:  # OpenCode's ids: provider/model; Hermes': provider:model
        for mark in ("/", ":"):
            if mark in model.split("[", 1)[0]:
                return model.split(mark, 1)[0]
        return ""

    usable = [m for m in models if m != current and not m.lower().startswith(LOCAL)]
    usable.sort(key=lambda m: (provider(m) != provider(current or ""), not any(w in base(m) for w in small), models.index(m)))
    return usable[0] if usable else None


def old_answer(stopped: str, reply: str, word: str) -> str | None:
    """What is wrong with a reply after the stopped count (``LONG``); None: it is the ``word`` asked for. A count that goes
    on where it stopped can be its words arriving late; one from 1 again is the model answering the old message."""
    count = lambda text: [int(line) for line in text.split() if line.isdigit()]  # noqa: E731
    before, now = count(stopped), count(reply)
    if len(now) > 1:
        how = "began again" if now[0] == 1 else "went on"
        return f"the reply is the stopped answer, which {how}: stopped at {before[-1] if before else 0}, now {now[0]} to {now[-1]}"
    return None if word in re.findall(r"[a-z]+", reply.lower()) else f"the reply is not the word asked for: {reply[:200]!r}"


def _is_reply(item: dict) -> bool:
    return item.get("role") in ("assistant", "agent") or item.get("kind") in ("assistant", "agent_message", "reply")


class Check:
    """One agent's run. ``steps`` is the record: [{step, ok, seconds, detail}]."""

    def __init__(self, agent: str) -> None:
        self.agent = agent
        self.steps: list[dict] = []
        self.engine = Engine(agent)
        self.chats: list[str] = []
        self.said = ""  # the last turn's whole reply: a step's record keeps only its end

    def step(self, name: str, run):
        started = time.monotonic()
        try:
            detail = run()
        except Step as exc:
            self.steps.append({"step": name, "ok": False, "seconds": round(time.monotonic() - started, 1),
                               "detail": str(exc)})
            raise
        except Exception as exc:  # an error of the check itself is a failed step too, with its words
            self.steps.append({"step": name, "ok": False, "seconds": round(time.monotonic() - started, 1),
                               "detail": f"{type(exc).__name__}: {exc}"})
            raise Step(str(exc)) from exc
        self.steps.append({"step": name, "ok": True, "seconds": round(time.monotonic() - started, 1),
                           "detail": detail})
        return detail

    # ── steps ──

    def found(self):
        row = self.engine.row(rescan=True)
        if row is None:
            raise Step("the app's row isn't listed: its program wasn't found")
        return {k: row.get(k) for k in ("state", "action", "reason")}

    def signed_in(self):
        row = self.engine.row()
        if row.get("action") == "sign-in" or row.get("action") not in ("connect", None):
            raise Step(f"not ready to connect: {row.get('action')} ({row.get('reason')}). Sign in to the app, then run again.")
        return row.get("action")

    def connect(self):
        status, body = self.engine.post(f"/api/homes/{self.agent}/action/connect", headers={"x-fire-action": "1"})
        if status != 200:
            raise Step(f"Connect answered {status}: {body}")
        deadline = time.monotonic() + CONNECT_S
        row = None
        while time.monotonic() < deadline:
            row = self.engine.row()
            if row and row["state"] == "connected" and not row.get("action"):
                return {"switchedOn": row.get("switchedOn")}
            if row and row.get("action") in ("sign-in", "access", "quota", "update", "retry") and row["state"] != "starting":
                raise Step(f"Connect ended at {row['action']}: {row.get('reason')}")
            time.sleep(0.5)
        raise Step(f"not connected after {CONNECT_S:.0f} s: {row}")

    def new_chat(self):
        """The page's way for an app with no chat yet: the tree's start (the Fire folder), its agents, models, Start."""
        tree = self.engine.get(f"/api/homes/{self.agent}/tree")
        start = tree.get("start") or {}
        worktree = start.get("worktreeId")
        if WORKSPACE:
            # the profile's row and its +: it must be in the panel, chats or not
            worktree = f"{self.agent}~group/{WORKSPACE}"
            rows = {w["id"]: w for p in tree.get("projects") or [] for w in p["workspaces"]}
            if worktree not in rows:
                raise Step(f"the panel has no row for {WORKSPACE} (it has {sorted(rows)})")
            start = {"path": rows[worktree]["name"]}
        if not worktree:
            raise Step(f"the app's tree offers nowhere to start a chat: {tree}")
        agents = self.engine.get("/api/workspaces/agents", worktree=worktree).get("agents") or []
        if self.agent not in agents:
            raise Step(f"the workspace's agents are {agents}")
        models = self.engine.get("/api/workspaces/models", worktree=worktree, agent=self.agent).get("models") or []
        started = time.monotonic()
        status, body = self.engine.post("/api/workspaces/start", {"worktree": worktree, "agent": self.agent})
        if status != 200 or not body.get("sessionId"):
            raise Step(f"Start answered {status}: {body}")
        chat = body["sessionId"]
        listed = [c["sessionId"] for p in self.engine.get(f"/api/homes/{self.agent}/tree")["projects"]
                  for w in p["workspaces"] for c in w["chats"]]
        if chat not in listed:
            raise Step(f"the new chat {chat} isn't in the app's tree ({listed})")
        self.chats.append(chat)
        picked = None
        if MODEL:
            # As a person does when the app's own default can't answer on their account: the composer's model chip.
            status, answer = self.engine.post(f"/api/chats/{chat}/options", {"key": "model", "value": MODEL})
            if status != 200 or answer.get("ok") is False:
                raise Step(f"choosing {MODEL} answered {status}: {answer}")
            picked = self.engine.get(f"/api/chats/{chat}/options").get("model")
            if picked != MODEL:
                raise Step(f"chose {MODEL}, the chat reads {picked}")
        return {"chat": chat, "folder": start.get("path"), "models offered": len(models),
                "start s": round(time.monotonic() - started, 1), **({"model chosen": picked} if picked else {})}

    def select(self, chat: str) -> dict:
        status, body = self.engine.post("/api/chats/select", {"sessionId": chat})
        if status != 200:
            raise Step(f"select answered {status}: {body}")
        return body

    def turn(self, chat: str, text: str, *, stop_after_first: bool = False, errors_ok: bool = False) -> dict:
        """Select the chat, send ``text`` (POST /api/turn), read the events until the turn ends: its reply's frames.
        Only this turn counts: its user message (by its text, an item the snapshot didn't hold) names the turn, and the
        reply is that turn's assistant items. ``stop_after_first``: Stop (POST /api/cancel) once reply text has come."""
        self.select(chat)
        events = Events(self.engine)
        try:
            # The stream opens with the chat as selected; wait for it so no frame of this turn is missed.
            first = events.next(15)
            if not first or first.get("event") != "chat_selected":
                raise Step(f"the events stream didn't open with the chat ({first})")
            known = {item.get("itemId") for item in first.get("items") or []}
            status, body = self.engine.post("/api/turn", {"text": text})
            if status != 200 or body.get("ok") is False:
                raise Step(f"the send answered {status}: {body}")
            sent = time.monotonic()
            turn_id, replies, outcome, cancelled, first_reply_s = None, {}, None, None, None
            frames, worked = 0, False
            deadline = sent + REPLY_S
            while time.monotonic() < deadline:
                frame = events.next(1.0)
                if frame is None or frame.get("sessionId") != chat:
                    continue
                if frame.get("event") == "chat_item":
                    item = frame.get("item") or {}
                    if item.get("itemId") in known:
                        continue
                    if turn_id is None and item.get("role") == "user" and _text(item).strip() == text:
                        turn_id = item.get("turnItemId")
                    if turn_id is not None and item.get("kind") == "turn" and item.get("itemId") == turn_id:
                        outcome = (item.get("turn") or {}).get("outcome") or outcome  # success, cancellation, error
                        continue
                    if turn_id is None or item.get("turnItemId") != turn_id:
                        continue
                    if _is_reply(item) and _text(item).strip():
                        frames += 1
                        replies[item.get("itemId")] = _text(item)
                        if first_reply_s is None:
                            first_reply_s = round(time.monotonic() - sent, 1)
                            if stop_after_first:
                                status, answer = self.engine.post("/api/cancel", {"conversationId": chat, "turnId": None})
                                cancelled = {"status": status, "answer": answer, "at s": first_reply_s}
                elif frame.get("event") == "chat_state":
                    if frame.get("working"):
                        worked = True
                    elif turn_id is not None and (worked or replies):
                        break
            else:
                raise Step(f"the turn didn't end within {REPLY_S:.0f} s (turn {turn_id}, reply so far: {list(replies.values())[-1:]})")
            reply = self.said = "\n".join(replies.values())
            if not reply and not (stop_after_first or errors_ok):
                raise Step(f"the turn ended with no reply (turn {turn_id}, outcome {outcome})")
            return {"reply": reply[-200:], "reply frames": frames, "first reply s": first_reply_s,
                    "turn s": round(time.monotonic() - sent, 1), **({"outcome": outcome} if outcome else {}),
                    **({"cancel": cancelled} if stop_after_first else {})}
        finally:
            events.close()

    def streamed(self):
        """The first message: its reply must come in more than one frame, growing (the page shows it as it's written)."""
        reply = self.turn(self.chats[0], STREAM)
        if reply["reply frames"] < 2:
            text = reply.get("reply") or ""
            # An app that can't use its own model answers with its error as the reply, in one burst (Hermes' fire
            # profile: "Provider said: HTTP 400 ... model is not supported when using Codex with a ChatGPT
            # account", 11 chunks in 4 ms; first read as a reasoning burst). That is the account refusing the profile's
            # model (Hermes' own setting, which Fire never writes), not a bridge that holds text back: say so.
            if "provider said" in text.lower() or "not supported" in text.lower():
                raise Step(f"the app answered with its own error instead of a reply (the profile's model is refused by this account): {reply}")
            raise Step(f"the reply came in one piece, not streamed: {reply}")
        return reply

    def model_switch(self):
        chat = self.chats[0]
        # The composer's model chip reads GET options ({model: id, models: [{id, label}]}) and writes POST options.
        options = self.engine.get(f"/api/chats/{chat}/options")
        choices = [m["id"] for m in options.get("models") or [] if isinstance(m, dict) and m.get("id")]
        current = options.get("model")
        other = _other_model(choices, current)
        if other is None:
            return {"offered": False, "models": len(choices), "model": current}
        status, body = self.engine.post(f"/api/chats/{chat}/options", {"key": "model", "value": other})
        if status != 200 or body.get("ok") is False:
            raise Step(f"the model switch answered {status}: {body}")
        now = self.engine.get(f"/api/chats/{chat}/options").get("model")
        if now != other:
            raise Step(f"switched to {other}, the chat reads {now}")
        # A turn on the other model: whatever the app answers (a reply, or its own words such as a plan limit) is its
        # answer from that model; then back to the first model, and a turn there must be a plain reply again.
        switched = self.turn(chat, AGAIN, errors_ok=True)
        status, body = self.engine.post(f"/api/chats/{chat}/options", {"key": "model", "value": current})
        if status != 200 or body.get("ok") is False:
            raise Step(f"the switch back answered {status}: {body}")
        if self.engine.get(f"/api/chats/{chat}/options").get("model") != current:
            raise Step(f"switched back to {current}, the chat reads otherwise")
        back = self.turn(chat, FIRST)
        return {"from": current, "to": other, "choices": len(choices), "on the other model": switched["reply"],
                "back on the first": back["reply"]}

    def _settings(self, chat: str) -> list[dict]:
        """The chat's settings. A mode that says when the app asks first is the composer's permission chip."""
        options = self.engine.get(f"/api/chats/{chat}/options")
        return [s for s in (options.get("permission"), *(options.get("settings") or [])) if s]

    def mode_switch(self):
        """The app's mode (Cursor: Agent, Plan, Ask; OpenCode: build, plan), as the composer shows any app setting: to a
        read-only one when there is one, a turn answers there, then back."""
        chat = self.chats[0]
        settings = self._settings(chat)
        mode = next((s for s in settings if s.get("key") == "mode"), None)
        if mode is None or len(mode.get("choices") or []) < 2:
            return {"offered": False, "settings": [s.get("key") for s in settings]}
        current = mode["value"]
        choices = [c["value"] for c in mode["choices"]]
        other = next((c for c in ("ask", "plan") if c in choices and c != current), None) or next(c for c in choices if c != current)
        status, body = self.engine.post(f"/api/chats/{chat}/options", {"key": "mode", "value": other})
        if status != 200 or body.get("ok") is False:
            raise Step(f"the mode switch answered {status}: {body}")
        read = lambda: next((s["value"] for s in self._settings(chat) if s.get("key") == "mode"), None)  # noqa: E731
        if read() != other:
            raise Step(f"switched the mode to {other}, the chat reads {read()}")
        there = self.turn(chat, SECOND)
        status, body = self.engine.post(f"/api/chats/{chat}/options", {"key": "mode", "value": current})
        if status != 200 or body.get("ok") is False or read() != current:
            raise Step(f"switching the mode back answered {status}: {body}")
        return {"from": current, "to": other, "choices": choices, "reply there": there["reply"]}

    def stop_mid_reply(self):
        chat = self.chats[0]
        stopped = self.turn(chat, LONG, stop_after_first=True)
        cancel = stopped.get("cancel") or {}
        if cancel.get("status") != 200 or not (cancel.get("answer") or {}).get("cancelled"):
            raise Step(f"the stop answered {cancel}")
        if "300" in stopped["reply"]:
            raise Step("the reply ran to its end: the stop came too late to tell")
        before = self.said
        if stopped.get("outcome") not in (None, "cancellation"):
            raise Step(f"the stopped turn ended as {stopped.get('outcome')}, not as stopped")
        again = self.turn(chat, AGAIN)
        if wrong := old_answer(before, self.said, "done"):
            raise Step(wrong)
        return {"stopped after s": cancel.get("at s"), "ended s": stopped["turn s"], "outcome": stopped.get("outcome"),
                "answers again": again["reply"]}

    def restart(self):
        before = {chat: self._messages(chat) for chat in self.chats}
        self.engine.stop()
        self.engine.start()
        self.connected_again()
        listed = [c["sessionId"] for p in self.engine.get(f"/api/homes/{self.agent}/tree")["projects"]
                  for w in p["workspaces"] for c in w["chats"]]
        missing = [chat for chat in self.chats if chat not in listed]
        if missing:
            raise Step(f"after the restart the tree lacks {missing} (it lists {listed})")
        after = {chat: self._messages(chat) for chat in self.chats}
        lost = {chat: [m for m in before[chat] if m not in after[chat]] for chat in self.chats}
        lost = {chat: missing for chat, missing in lost.items() if missing}
        if lost:
            raise Step(f"after the restart these messages are gone: {lost} (still there: {after})")
        reply = self.turn(self.chats[0], FIRST)
        if wrong := old_answer("", self.said, "pong"):
            raise Step(wrong)
        return {"chats": len(listed), "messages": {chat: len(m) for chat, m in after.items()},
                "answers again": reply["reply"]}

    def connected_again(self):
        deadline = time.monotonic() + CONNECT_S
        while time.monotonic() < deadline:
            row = self.engine.row()
            if row and row["state"] == "connected":
                return
            time.sleep(0.5)
        raise Step(f"not connected again after the restart: {self.engine.row()}")

    def _messages(self, chat: str) -> list[str]:
        """The chat's messages as the page gets them when it selects the chat: ``user: …`` and ``reply: …``, in order."""
        self.select(chat)
        events = Events(self.engine)
        try:
            first = events.next(30)
            items = (first or {}).get("items") or []
            return [f"{'user' if item.get('role') == 'user' else 'reply'}: {_text(item).strip()[:60]}" for item in items
                    if item.get("kind") == "message" and item.get("role") in ("user", "assistant") and _text(item).strip()]
        finally:
            events.close()

    # ── the run ──

    def run(self) -> list[dict]:
        try:
            self.step("engine", lambda: self.engine.start() or {"port": self.engine.port})
            self.step("found", self.found)
            self.step("signed in", self.signed_in)
            self.step("connected", self.connect)
            self.step("new chat", self.new_chat)
            self.step("message and streamed reply", self.streamed)
            self.step("second turn, same chat", lambda: self.turn(self.chats[0], SECOND))
            self.step("second new chat", lambda: {**self.new_chat(), **self.turn(self.chats[1], FIRST)})
            self.step("model switch", self.model_switch)
            self.step("mode switch", self.mode_switch)
            self.step("stop mid-reply", self.stop_mid_reply)
            self.step("engine restart, chats kept", self.restart)
        except Step:
            pass
        finally:
            self.engine.close()
        return self.steps


def program_for(agent: str) -> str | None:
    from fire_engine import connections

    return connections.find_agent(agent)


def _wanted() -> set[str]:
    raw = (os.environ.get("FIRE_LIVE_ACP") or "").strip()
    return {part.strip() for part in raw.split(",") if part.strip()}


def _agents() -> list[str]:
    from fire_engine import acp_agents

    return list(acp_agents.rows())


try:
    import pytest
except ImportError:  # run as a script
    pytest = None

if pytest is not None:
    @pytest.mark.parametrize("agent", _agents())
    def test_the_real_app_works_end_to_end(agent):
        if agent not in _wanted() and "all" not in _wanted():
            pytest.skip("a live run: opt in with FIRE_LIVE_ACP=<agent>")
        if not program_for(agent):
            pytest.skip(f"{agent}'s program isn't installed here")
        steps = Check(agent).run()
        print(json.dumps(steps, indent=1))
        failed = [s for s in steps if not s["ok"]]
        assert not failed, f"{agent}: {failed[0]['step']}: {failed[0]['detail']}"


if __name__ == "__main__":
    for name in sys.argv[1:] or sorted(_wanted()):
        if not program_for(name):
            print(json.dumps({"agent": name, "skipped": "program not installed"}))
            continue
        record = Check(name).run()
        print(json.dumps({"agent": name, "passed": all(s["ok"] for s in record) and len(record) == 12,
                          "steps": record}, indent=1), flush=True)
